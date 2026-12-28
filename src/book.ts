// SPDX-License-Identifier: MIT

import { ProtocolError } from "./errors.js";
import type { SbeBookLevel, SbeBookOrder, SbeMdMessage } from "./sbe/md.js";
import type {
  BigIntInput,
  BookLevel,
  BookSide,
  BookSnapshot,
  WsBookDeltaFrame,
  WsBookSnapshotFrame,
} from "./types.js";

/**
 * Single resting order within a price level's FIFO queue (first to trade first).
 */
export interface LocalBookOrder {
  readonly orderId: bigint;
  readonly qty: bigint;
}

/**
 * Aggregated price level in a {@link LocalBook}, optionally carrying its FIFO order queue.
 */
export interface LocalBookLevel {
  readonly side: BookSide;
  readonly price: bigint;
  readonly qty: bigint;
  readonly orders: readonly LocalBookOrder[];
}

/**
 * Queue position details returned by {@link LocalBook.findOrder}.
 */
export interface OrderQueuePosition {
  readonly side: BookSide;
  readonly price: bigint;
  /** Zero-based position in the price level's FIFO queue (`0` = first to trade). */
  readonly index: number;
  /** Visible resting lots of this order. */
  readonly qty: bigint;
  /** Total visible lots ahead of this order at the same price level. */
  readonly aheadQty: bigint;
  /** Total visible lots at this price level. */
  readonly levelQty: bigint;
}

export type SbeBookSnapshotMessage = Extract<SbeMdMessage, { readonly kind: "bookSnapshot" }>;
export type SbeBookDeltaMessage = Extract<SbeMdMessage, { readonly kind: "bookDelta" }>;
export type SbeBookOrdersMessage = Extract<SbeMdMessage, { readonly kind: "bookOrders" }>;

export type LocalBookInput =
  | BookSnapshot
  | WsBookSnapshotFrame
  | WsBookDeltaFrame
  | SbeBookSnapshotMessage
  | SbeBookDeltaMessage
  | SbeBookOrdersMessage;

interface MutableLevel {
  readonly side: BookSide;
  readonly price: bigint;
  qty: bigint;
  orders: LocalBookOrder[];
}

const UNSIGNED_INT_RE = /^[0-9]+$/;

function parseUnsignedBigInt(value: BigIntInput, field: string): bigint {
  if (typeof value === "bigint") {
    if (value < 0n) {
      throw new ProtocolError(
        `negative unsigned integer for ${field}: ${value.toString(10)}`,
        "book",
      );
    }
    return value;
  }
  if (!UNSIGNED_INT_RE.test(value)) {
    throw new ProtocolError(`invalid unsigned integer for ${field}: ${value}`, "book");
  }
  return BigInt(value);
}

function sbeSideToBookSide(side: number): BookSide {
  if (side === 0) {
    return "bid";
  }
  if (side === 1) {
    return "ask";
  }
  throw new ProtocolError(`invalid sbe book side: ${side}`, "book");
}

function parseWsLevelOrders(level: BookLevel): LocalBookOrder[] {
  if (level.orders === undefined || level.orders === null) {
    return [];
  }
  const out: LocalBookOrder[] = [];
  for (const order of level.orders) {
    out.push({
      orderId: parseUnsignedBigInt(order.orderId, "orderId"),
      qty: parseUnsignedBigInt(order.qty, "qty"),
    });
  }
  return out;
}

function cloneLevel(level: MutableLevel): LocalBookLevel {
  return {
    side: level.side,
    price: level.price,
    qty: level.qty,
    orders: level.orders.slice(),
  };
}

/**
 * Local order book with per-level FIFO order queue tracking (ADR 0032).
 *
 * Applies REST `BookSnapshot`, WebSocket `bookSnapshot`/`bookDelta`, and SBE-MD
 * `BookSnapshot`/`BookDelta`/`BookOrders` (including multi-part messages and
 * `instSeq` ordering), and exposes `findOrder(orderId)` for queue-position lookup.
 */
export class LocalBook {
  private boundInstrument: number | undefined;
  private lastInstSeq: bigint | undefined;
  private readonly bidLevels = new Map<bigint, MutableLevel>();
  private readonly askLevels = new Map<bigint, MutableLevel>();
  private readonly orderIndex = new Map<bigint, { readonly side: BookSide; readonly price: bigint }>();

  // Pending multi-part assembly buffers
  private pendingWsSnapshotSeq: bigint | undefined;
  private pendingWsSnapshotLevels: BookLevel[] = [];

  private pendingSbeSnapshotSeq: bigint | undefined;
  private pendingSbeSnapshotLevels: SbeBookLevel[] = [];

  private pendingSbeDeltaSeq: bigint | undefined;
  private pendingSbeDeltaLevels: SbeBookLevel[] = [];

  private pendingSbeOrdersSeq: bigint | undefined;
  private pendingSbeOrders: SbeBookOrder[] = [];

  public constructor(instrument?: number) {
    this.boundInstrument = instrument;
  }

  /** Instrument ID bound to this book, or `undefined` until the first message is applied. */
  public get instrument(): number | undefined {
    return this.boundInstrument;
  }

  /** Last committed instrument sequence number (`instSeq`), or `undefined` before first sync. */
  public get instSeq(): bigint | undefined {
    return this.lastInstSeq;
  }

  /** Whether at least one complete snapshot or delta has been committed. */
  public get synced(): boolean {
    return this.lastInstSeq !== undefined;
  }

  /**
   * Reset all levels, order queues, sequence tracking, and pending multi-part buffers.
   */
  public clear(): void {
    this.lastInstSeq = undefined;
    this.bidLevels.clear();
    this.askLevels.clear();
    this.orderIndex.clear();
    this.pendingWsSnapshotSeq = undefined;
    this.pendingWsSnapshotLevels = [];
    this.pendingSbeSnapshotSeq = undefined;
    this.pendingSbeSnapshotLevels = [];
    this.pendingSbeDeltaSeq = undefined;
    this.pendingSbeDeltaLevels = [];
    this.pendingSbeOrdersSeq = undefined;
    this.pendingSbeOrders = [];
  }

  /**
   * Apply any supported REST, WebSocket, or SBE-MD book message.
   */
  public apply(msg: LocalBookInput): void {
    if ("type" in msg) {
      if (msg.type === "bookSnapshot") {
        this.applyWsSnapshot(msg);
      } else {
        this.applyWsDelta(msg);
      }
      return;
    }
    switch (msg.kind) {
      case "bookSnapshot":
        this.applySbeBookSnapshot(msg);
        break;
      case "bookDelta":
        this.applySbeBookDelta(msg);
        break;
      case "bookOrders":
        this.applySbeBookOrders(msg);
        break;
    }
  }

  /**
   * Apply a WebSocket `bookSnapshot` frame or REST `BookSnapshot` (handling multi-part snapshots).
   */
  public applyWsSnapshot(frame: WsBookSnapshotFrame | BookSnapshot): void {
    this.checkInstrument(frame.instrument);
    const seq = parseUnsignedBigInt(frame.instSeq, "instSeq");
    if (frame.part === 0 || this.pendingWsSnapshotSeq !== seq) {
      this.pendingWsSnapshotSeq = seq;
      this.pendingWsSnapshotLevels = [];
    }
    for (const lvl of frame.levels) {
      this.pendingWsSnapshotLevels.push(lvl);
    }
    if (!frame.lastPart) {
      return;
    }

    const levels = this.pendingWsSnapshotLevels;
    this.pendingWsSnapshotSeq = undefined;
    this.pendingWsSnapshotLevels = [];

    this.bidLevels.clear();
    this.askLevels.clear();
    this.orderIndex.clear();

    for (const lvl of levels) {
      const price = parseUnsignedBigInt(lvl.price, "price");
      const qty = parseUnsignedBigInt(lvl.qty, "qty");
      if (qty === 0n) {
        continue;
      }
      const orders = parseWsLevelOrders(lvl);
      this.setLevel(lvl.side, price, qty, orders);
    }
    this.lastInstSeq = seq;
  }

  /**
   * Apply a WebSocket `bookDelta` frame. Ignores stale deltas with `instSeq <= current`.
   */
  public applyWsDelta(frame: WsBookDeltaFrame): void {
    this.checkInstrument(frame.instrument);
    const seq = parseUnsignedBigInt(frame.instSeq, "instSeq");
    if (this.lastInstSeq !== undefined && seq <= this.lastInstSeq) {
      return;
    }
    for (const lvl of frame.levels) {
      const price = parseUnsignedBigInt(lvl.price, "price");
      const qty = parseUnsignedBigInt(lvl.qty, "qty");
      if (qty === 0n) {
        this.deleteLevel(lvl.side, price);
      } else {
        const orders = parseWsLevelOrders(lvl);
        this.setLevel(lvl.side, price, qty, orders);
      }
    }
    this.lastInstSeq = seq;
  }

  /**
   * Apply an SBE-MD `BookSnapshot (10)` message (handling multi-part snapshots).
   */
  public applySbeBookSnapshot(msg: SbeBookSnapshotMessage): void {
    this.checkInstrument(msg.instrument);
    if (msg.part === 0 || this.pendingSbeSnapshotSeq !== msg.instSeq) {
      this.pendingSbeSnapshotSeq = msg.instSeq;
      this.pendingSbeSnapshotLevels = [];
    }
    for (const lvl of msg.levels) {
      this.pendingSbeSnapshotLevels.push(lvl);
    }
    if (!msg.lastPart) {
      return;
    }

    const levels = this.pendingSbeSnapshotLevels;
    this.pendingSbeSnapshotSeq = undefined;
    this.pendingSbeSnapshotLevels = [];

    this.bidLevels.clear();
    this.askLevels.clear();
    this.orderIndex.clear();

    for (const lvl of levels) {
      if (lvl.qty === 0n) {
        continue;
      }
      this.setLevel(sbeSideToBookSide(lvl.side), lvl.price, lvl.qty, []);
    }
    this.lastInstSeq = msg.instSeq;
  }

  /**
   * Apply an SBE-MD `BookDelta (11)` message (handling multi-part deltas).
   * Ignores stale deltas with `instSeq <= current`.
   */
  public applySbeBookDelta(msg: SbeBookDeltaMessage): void {
    this.checkInstrument(msg.instrument);
    if (this.lastInstSeq !== undefined && msg.instSeq <= this.lastInstSeq) {
      return;
    }
    if (msg.part === 0 || this.pendingSbeDeltaSeq !== msg.instSeq) {
      this.pendingSbeDeltaSeq = msg.instSeq;
      this.pendingSbeDeltaLevels = [];
    }
    for (const lvl of msg.levels) {
      this.pendingSbeDeltaLevels.push(lvl);
    }
    if (!msg.lastPart) {
      return;
    }

    const levels = this.pendingSbeDeltaLevels;
    this.pendingSbeDeltaSeq = undefined;
    this.pendingSbeDeltaLevels = [];

    for (const lvl of levels) {
      const side = sbeSideToBookSide(lvl.side);
      if (lvl.qty === 0n) {
        this.deleteLevel(side, lvl.price);
      } else {
        this.setLevel(side, lvl.price, lvl.qty, []);
      }
    }
    this.lastInstSeq = msg.instSeq;
  }

  /**
   * Apply an SBE-MD `BookOrders (25)` message (handling multi-part order queues).
   * Arrives after `BookSnapshot` or `BookDelta` under the same `instSeq`.
   */
  public applySbeBookOrders(msg: SbeBookOrdersMessage): void {
    this.checkInstrument(msg.instrument);
    if (this.lastInstSeq !== undefined && msg.instSeq < this.lastInstSeq) {
      return;
    }
    if (msg.part === 0 || this.pendingSbeOrdersSeq !== msg.instSeq) {
      this.pendingSbeOrdersSeq = msg.instSeq;
      this.pendingSbeOrders = [];
    }
    for (const ord of msg.orders) {
      this.pendingSbeOrders.push(ord);
    }
    if (!msg.lastPart) {
      return;
    }

    const orders = this.pendingSbeOrders;
    this.pendingSbeOrdersSeq = undefined;
    this.pendingSbeOrders = [];

    const grouped = new Map<string, { readonly side: BookSide; readonly price: bigint; readonly list: LocalBookOrder[] }>();
    for (const ord of orders) {
      const side = sbeSideToBookSide(ord.side);
      const key = `${side}:${ord.price.toString(10)}`;
      let entry = grouped.get(key);
      if (entry === undefined) {
        entry = { side, price: ord.price, list: [] };
        grouped.set(key, entry);
      }
      entry.list.push({ orderId: ord.orderId, qty: ord.qty });
    }

    for (const { side, price, list } of grouped.values()) {
      const existing = this.sideMap(side).get(price);
      if (existing !== undefined) {
        this.setLevel(side, price, existing.qty, list);
      } else {
        let totalQty = 0n;
        for (const o of list) {
          totalQty += o.qty;
        }
        if (totalQty > 0n) {
          this.setLevel(side, price, totalQty, list);
        }
      }
    }
    if (this.lastInstSeq === undefined || msg.instSeq > this.lastInstSeq) {
      this.lastInstSeq = msg.instSeq;
    }
  }

  /**
   * Return all bid levels sorted best (highest price) first.
   */
  public bids(): readonly LocalBookLevel[] {
    return [...this.bidLevels.values()]
      .sort((a, b) => (a.price > b.price ? -1 : a.price < b.price ? 1 : 0))
      .map(cloneLevel);
  }

  /**
   * Return all ask levels sorted best (lowest price) first.
   */
  public asks(): readonly LocalBookLevel[] {
    return [...this.askLevels.values()]
      .sort((a, b) => (a.price < b.price ? -1 : a.price > b.price ? 1 : 0))
      .map(cloneLevel);
  }

  /**
   * Return the highest bid level, or `undefined` if the bid side is empty.
   */
  public bestBid(): LocalBookLevel | undefined {
    let best: MutableLevel | undefined;
    for (const lvl of this.bidLevels.values()) {
      if (best === undefined || lvl.price > best.price) {
        best = lvl;
      }
    }
    return best !== undefined ? cloneLevel(best) : undefined;
  }

  /**
   * Return the lowest ask level, or `undefined` if the ask side is empty.
   */
  public bestAsk(): LocalBookLevel | undefined {
    let best: MutableLevel | undefined;
    for (const lvl of this.askLevels.values()) {
      if (best === undefined || lvl.price < best.price) {
        best = lvl;
      }
    }
    return best !== undefined ? cloneLevel(best) : undefined;
  }

  /**
   * Look up a single price level by side and price (ticks).
   */
  public level(side: BookSide, price: BigIntInput): LocalBookLevel | undefined {
    const p = parseUnsignedBigInt(price, "price");
    const lvl = this.sideMap(side).get(p);
    return lvl !== undefined ? cloneLevel(lvl) : undefined;
  }

  /**
   * Return the FIFO order queue at a given side and price (empty if level or queue is absent).
   */
  public ordersAt(side: BookSide, price: BigIntInput): readonly LocalBookOrder[] {
    const p = parseUnsignedBigInt(price, "price");
    const lvl = this.sideMap(side).get(p);
    return lvl !== undefined ? lvl.orders.slice() : [];
  }

  /**
   * Locate a resting order by `orderId` and return its side, price, 0-based queue index,
   * visible quantity, lots ahead of it, and total level quantity.
   */
  public findOrder(orderId: BigIntInput): OrderQueuePosition | undefined {
    const targetId = parseUnsignedBigInt(orderId, "orderId");
    const loc = this.orderIndex.get(targetId);
    if (loc === undefined) {
      return undefined;
    }
    const lvl = this.sideMap(loc.side).get(loc.price);
    if (lvl === undefined) {
      return undefined;
    }
    let aheadQty = 0n;
    for (let i = 0; i < lvl.orders.length; i++) {
      const ord = lvl.orders[i];
      if (ord === undefined) {
        continue;
      }
      if (ord.orderId === targetId) {
        return {
          side: lvl.side,
          price: lvl.price,
          index: i,
          qty: ord.qty,
          aheadQty,
          levelQty: lvl.qty,
        };
      }
      aheadQty += ord.qty;
    }
    return undefined;
  }

  private checkInstrument(instrument: number): void {
    if (this.boundInstrument === undefined) {
      this.boundInstrument = instrument;
      return;
    }
    if (this.boundInstrument !== instrument) {
      throw new ProtocolError(
        `local book instrument mismatch: expected ${this.boundInstrument}, got ${instrument}`,
        "book",
      );
    }
  }

  private sideMap(side: BookSide): Map<bigint, MutableLevel> {
    return side === "bid" ? this.bidLevels : this.askLevels;
  }

  private removeIndexedOrders(level: MutableLevel): void {
    for (const ord of level.orders) {
      const indexed = this.orderIndex.get(ord.orderId);
      if (indexed?.side === level.side && indexed.price === level.price) {
        this.orderIndex.delete(ord.orderId);
      }
    }
  }

  private deleteLevel(side: BookSide, price: bigint): void {
    const map = this.sideMap(side);
    const existing = map.get(price);
    if (existing !== undefined) {
      this.removeIndexedOrders(existing);
      map.delete(price);
    }
  }

  private setLevel(side: BookSide, price: bigint, qty: bigint, orders: LocalBookOrder[]): void {
    const map = this.sideMap(side);
    const existing = map.get(price);
    if (existing !== undefined) {
      this.removeIndexedOrders(existing);
    }
    const next: MutableLevel = { side, price, qty, orders };
    map.set(price, next);
    for (const ord of orders) {
      this.orderIndex.set(ord.orderId, { side, price });
    }
  }
}
