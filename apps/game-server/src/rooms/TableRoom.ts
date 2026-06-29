import { Room, type Client } from '@colyseus/core';
import { recordHand } from '@pixelpoker/db';
import type { ClientIntent, ServerEvent } from '@pixelpoker/contract';
import { chipsToUnits } from '@pixelpoker/ledger';
import { TableEngine, type EngineSinks } from '../engine/TableEngine.js';
import { findTableConfig, type TableConfig } from '../engine/tableScripts.js';
import { ledger } from '../ledger.js';

// ─────────────────────────────────────────────────────────────────────────────
// TableRoom — one Colyseus room == one poker table. Owns a TableEngine and routes its
// events to the right clients (hidden-info safe). Maps client.sessionId <-> seat, and
// reserves/cashes buy-ins through the shared ledger. The client's SocketTransport joins
// this room and exchanges { intent } in / { event } out — mirroring the GameTransport seam.
// ─────────────────────────────────────────────────────────────────────────────

interface JoinOptions {
  tableId?: string;
  /** Stable player id — the wallet address from the client's account.ts. Falls back to sessionId. */
  userId?: string;
}

// Dev convenience: let players sit without a real on-chain deposit. NEVER set in production.
const DEV_FREE_CHIPS = process.env.DEV_FREE_CHIPS === '1';

export class TableRoom extends Room {
  private engine!: TableEngine;
  private cfg!: TableConfig;
  private clientBySeat = new Map<number, Client>();
  private seatByClient = new Map<string, number>();
  private userByClient = new Map<string, string>();

  override onCreate(options: JoinOptions): void {
    const cfg = findTableConfig(options.tableId ?? '');
    if (!cfg) {
      throw new Error(`TableRoom: unknown tableId "${options.tableId}"`);
    }
    this.cfg = cfg;
    this.maxClients = cfg.maxSeats;
    this.setMetadata({ tableId: cfg.id, name: cfg.name });

    const sinks: EngineSinks = {
      emitPublic: (event) => this.onPublicEvent(event),
      emitToSeat: (seat, event) => this.clientBySeat.get(seat)?.send('event', event),
      emitToOthers: (exceptSeat, event) => {
        for (const c of this.clients) {
          if (this.seatByClient.get(c.sessionId) !== exceptSeat) c.send('event', event);
        }
      },
      pushSnapshots: () => this.pushSnapshots(),
    };

    this.engine = new TableEngine(cfg, sinks);
    this.engine.start();

    this.onMessage('intent', (client, intent: ClientIntent) => {
      void this.handleIntent(client, intent);
    });
  }

  override onJoin(client: Client, options: JoinOptions): void {
    this.userByClient.set(client.sessionId, options.userId ?? client.sessionId);
    // Spectator until they SIT — send a viewer snapshot (no seat yet).
    client.send('event', { type: 'STATE_SNAPSHOT', state: this.engine.snapshotFor(null) } satisfies ServerEvent);
  }

  override async onLeave(client: Client): Promise<void> {
    const seat = this.seatByClient.get(client.sessionId);
    if (seat !== undefined) {
      await this.cashOut(client, seat);
      this.engine.leave(seat);
      this.clientBySeat.delete(seat);
      this.seatByClient.delete(client.sessionId);
    }
    this.userByClient.delete(client.sessionId);
  }

  private async handleIntent(client: Client, intent: ClientIntent): Promise<void> {
    const seat = this.seatByClient.get(client.sessionId);
    switch (intent.type) {
      case 'SIT':
        await this.handleSit(client, intent.seat, intent.name, intent.avatarId, intent.buyIn);
        break;
      case 'LEAVE':
        if (seat !== undefined) {
          await this.cashOut(client, seat);
          this.engine.leave(seat);
          this.clientBySeat.delete(seat);
          this.seatByClient.delete(client.sessionId);
        }
        break;
      case 'BUY_IN':
        if (seat !== undefined) await this.handleBuyIn(client, seat, intent.amount);
        break;
      case 'ACTION':
        if (seat !== undefined) this.engine.action(seat, intent.action, intent.amount);
        break;
      case 'SET_AUTO_ACTION':
        if (seat !== undefined) this.engine.setAuto(seat, intent.auto);
        break;
      case 'CHAT':
        if (seat !== undefined) this.engine.chat(seat, intent.text);
        break;
      case 'EMOTE':
        if (seat !== undefined) this.engine.emote(seat, intent.emote);
        break;
      case 'SHOW_CARDS':
        if (seat !== undefined) this.engine.showCards(seat);
        break;
      case 'SIT_OUT':
        if (seat !== undefined) this.engine.sitOut(seat);
        break;
      case 'RETURN':
        if (seat !== undefined) this.engine.returnToPlay(seat);
        break;
      case 'SET_CLIENT_SEED':
        this.engine.setClientSeed(intent.clientSeed);
        break;
      case 'REPORT_PLAYER':
        this.engine.report(intent.seat, intent.reason);
        break;
    }
  }

  private async handleSit(
    client: Client,
    seat: number,
    name: string,
    avatarId: string,
    buyIn: number,
  ): Promise<void> {
    if (this.seatByClient.has(client.sessionId)) return; // already seated
    const playerId = this.userByClient.get(client.sessionId)!;
    const ref = `buyin:${this.cfg.id}:${playerId}:${Date.now()}`;
    const units = chipsToUnits(buyIn);

    let ok = await ledger.reserveBuyIn({ playerId, tableId: this.cfg.id, units, ref });
    if (!ok && DEV_FREE_CHIPS) {
      await ledger.creditDeposit({ playerId, units, ref: `dev:${ref}` });
      ok = await ledger.reserveBuyIn({ playerId, tableId: this.cfg.id, units, ref });
    }
    if (!ok) {
      client.send('event', { type: 'ERROR', code: 'INSUFFICIENT_FUNDS', message: 'Not enough chips to buy in.' } satisfies ServerEvent);
      return;
    }

    const idx = this.engine.sit(seat, playerId, name, avatarId, buyIn);
    if (idx < 0) {
      // No seat — refund the reservation.
      await ledger.cashOut({ playerId, tableId: this.cfg.id, units, ref: `${ref}:refund` });
      return;
    }
    this.clientBySeat.set(idx, client);
    this.seatByClient.set(client.sessionId, idx);

    // Now that the mapping exists, announce the join with per-recipient isHero so the joining
    // client marks this as ITS seat (heroSeat) and everyone else sees it as an opponent.
    const player = { playerId, name, avatarId, stack: buyIn, isBot: false };
    client.send('event', { type: 'PLAYER_JOINED', seat: idx, isHero: true, player } satisfies ServerEvent);
    for (const c of this.clients) {
      if (c !== client) c.send('event', { type: 'PLAYER_JOINED', seat: idx, isHero: false, player } satisfies ServerEvent);
    }
    this.pushSnapshots();
  }

  private async handleBuyIn(client: Client, seat: number, amount: number): Promise<void> {
    const playerId = this.userByClient.get(client.sessionId)!;
    const ref = `rebuy:${this.cfg.id}:${playerId}:${Date.now()}`;
    const units = chipsToUnits(amount);
    let ok = await ledger.reserveBuyIn({ playerId, tableId: this.cfg.id, units, ref });
    if (!ok && DEV_FREE_CHIPS) {
      await ledger.creditDeposit({ playerId, units, ref: `dev:${ref}` });
      ok = await ledger.reserveBuyIn({ playerId, tableId: this.cfg.id, units, ref });
    }
    if (ok) this.engine.buyIn(seat, amount);
  }

  /** Move a seat's remaining chips back to the player's off-table balance. */
  private async cashOut(client: Client, seat: number): Promise<void> {
    const playerId = this.userByClient.get(client.sessionId);
    if (!playerId) return;
    const chips = this.engine.seatStack(seat);
    if (chips > 0) {
      await ledger.cashOut({
        playerId,
        tableId: this.cfg.id,
        units: chipsToUnits(chips),
        ref: `cashout:${this.cfg.id}:${playerId}:${Date.now()}`,
      });
    }
  }

  /** Public events go to everyone; money events are mirrored to the ledger. */
  private onPublicEvent(event: ServerEvent): void {
    if (event.type === 'RAKE_TAKEN' && event.amount > 0) {
      void ledger.recordRake({
        tableId: this.cfg.id,
        units: chipsToUnits(event.amount),
        ref: `rake:${this.cfg.id}:${Date.now()}:${Math.random()}`,
      });
    }
    if (event.type === 'HAND_RESULT' && process.env.DATABASE_URL) {
      void recordHand({
        handId: event.result.handId,
        tableId: this.cfg.id,
        handNumber: event.result.handNumber,
        result: event.result,
        serverSeed: event.result.serverSeed ?? null,
      }).catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[TableRoom] hand history write failed', err);
      });
    }
    this.broadcast('event', event);
  }

  private pushSnapshots(): void {
    for (const c of this.clients) {
      const seat = this.seatByClient.get(c.sessionId) ?? null;
      c.send('event', { type: 'STATE_SNAPSHOT', state: this.engine.snapshotFor(seat) } satisfies ServerEvent);
    }
  }

  override onDispose(): void {
    this.engine.stop();
  }
}
