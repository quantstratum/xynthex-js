// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { LocalBook, ProtocolError } from "../src/index.js";

describe("LocalBook queue tracking (ADR 0032)", () => {
  it("applies multi-part WS bookSnapshot and bookDelta with per-level order queues and findOrder", () => {
    const book = new LocalBook(42);
    expect(book.synced).toBe(false);
    expect(book.instSeq).toBeUndefined();

    // Multi-part snapshot (part 0, lastPart = false -> not committed yet)
    book.apply({
      type: "bookSnapshot",
      feedSeq: "100",
      releaseT: "1806048000000000000",
      instrument: 42,
      instSeq: "10",
      part: 0,
      lastPart: false,
      levels: [
        {
          side: "bid",
          price: "3001",
          qty: "7",
          orders: [
            { orderId: "5001", qty: "2" },
            { orderId: "5002", qty: "5" },
          ],
        },
        {
          side: "bid",
          price: "3000",
          qty: "4",
          orders: [{ orderId: "5003", qty: "4" }],
        },
      ],
    });
    expect(book.synced).toBe(false);

    // Part 1, lastPart = true -> commits full snapshot
    book.apply({
      type: "bookSnapshot",
      feedSeq: "100",
      releaseT: "1806048000000000000",
      instrument: 42,
      instSeq: "10",
      part: 1,
      lastPart: true,
      levels: [
        {
          side: "ask",
          price: "3002",
          qty: "9",
          orders: [
            { orderId: "6001", qty: "3" },
            { orderId: "6002", qty: "6" },
          ],
        },
      ],
    });

    expect(book.synced).toBe(true);
    expect(book.instSeq).toBe(10n);
    expect(book.bids().map((l) => l.price)).toEqual([3001n, 3000n]);
    expect(book.asks().map((l) => l.price)).toEqual([3002n]);
    expect(book.bestBid()?.price).toBe(3001n);
    expect(book.bestAsk()?.price).toBe(3002n);

    expect(book.findOrder(5001n)).toEqual({
      side: "bid",
      price: 3001n,
      index: 0,
      qty: 2n,
      aheadQty: 0n,
      levelQty: 7n,
    });
    expect(book.findOrder("5002")).toEqual({
      side: "bid",
      price: 3001n,
      index: 1,
      qty: 5n,
      aheadQty: 2n,
      levelQty: 7n,
    });
    expect(book.findOrder(6002n)).toEqual({
      side: "ask",
      price: 3002n,
      index: 1,
      qty: 6n,
      aheadQty: 3n,
      levelQty: 9n,
    });

    // Stale delta (instSeq <= 10) is ignored
    book.apply({
      type: "bookDelta",
      feedSeq: "100",
      releaseT: "1806048000000000000",
      instrument: 42,
      instSeq: "10",
      levels: [{ side: "bid", price: "3001", qty: "0", orders: [] }],
    });
    expect(book.findOrder(5001n)).toBeDefined();

    // Delta: iceberg 5001 refills at the back of the queue after 5002, and 3000 empties
    book.apply({
      type: "bookDelta",
      feedSeq: "101",
      releaseT: "1806048000001000000",
      instrument: 42,
      instSeq: "11",
      levels: [
        {
          side: "bid",
          price: "3001",
          qty: "7",
          orders: [
            { orderId: "5002", qty: "5" },
            { orderId: "5001", qty: "2" },
          ],
        },
        {
          side: "bid",
          price: "3000",
          qty: "0",
          orders: [],
        },
      ],
    });

    expect(book.instSeq).toBe(11n);
    expect(book.findOrder(5003n)).toBeUndefined();
    expect(book.level("bid", 3000n)).toBeUndefined();
    expect(book.findOrder(5002n)).toEqual({
      side: "bid",
      price: 3001n,
      index: 0,
      qty: 5n,
      aheadQty: 0n,
      levelQty: 7n,
    });
    expect(book.findOrder(5001n)).toEqual({
      side: "bid",
      price: 3001n,
      index: 1,
      qty: 2n,
      aheadQty: 5n,
      levelQty: 7n,
    });
    // Unchanged ask level remains intact
    expect(book.findOrder(6001n)?.index).toBe(0);
  });

  it("applies multi-part SBE BookSnapshot, BookDelta, and BookOrders under matching instSeq", () => {
    const book = new LocalBook();

    // SBE BookSnapshot (2 parts)
    book.apply({
      kind: "bookSnapshot",
      feedSeq: 200n,
      releaseT: 1000n,
      instrument: 7,
      instSeq: 50n,
      part: 0,
      lastPart: false,
      levels: [{ side: 0, price: 10000n, qty: 15n }],
    });
    book.apply({
      kind: "bookSnapshot",
      feedSeq: 200n,
      releaseT: 1000n,
      instrument: 7,
      instSeq: 50n,
      part: 1,
      lastPart: true,
      levels: [{ side: 1, price: 10010n, qty: 8n }],
    });
    expect(book.instrument).toBe(7);
    expect(book.instSeq).toBe(50n);

    // SBE BookOrders for the same instSeq = 50 (2 parts)
    book.apply({
      kind: "bookOrders",
      feedSeq: 200n,
      releaseT: 1000n,
      instrument: 7,
      instSeq: 50n,
      part: 0,
      lastPart: false,
      orders: [
        { side: 0, price: 10000n, orderId: 101n, qty: 5n },
        { side: 0, price: 10000n, orderId: 102n, qty: 10n },
      ],
    });
    book.apply({
      kind: "bookOrders",
      feedSeq: 200n,
      releaseT: 1000n,
      instrument: 7,
      instSeq: 50n,
      part: 1,
      lastPart: true,
      orders: [{ side: 1, price: 10010n, orderId: 201n, qty: 8n }],
    });

    expect(book.ordersAt("bid", 10000n)).toEqual([
      { orderId: 101n, qty: 5n },
      { orderId: 102n, qty: 10n },
    ]);
    expect(book.findOrder(102n)).toEqual({
      side: "bid",
      price: 10000n,
      index: 1,
      qty: 10n,
      aheadQty: 5n,
      levelQty: 15n,
    });

    // SBE BookDelta (instSeq 51) updates bid 10000 and deletes ask 10010, adds ask 10020
    book.apply({
      kind: "bookDelta",
      feedSeq: 201n,
      releaseT: 2000n,
      instrument: 7,
      instSeq: 51n,
      part: 0,
      lastPart: true,
      levels: [
        { side: 1, price: 10010n, qty: 0n },
        { side: 1, price: 10020n, qty: 12n },
      ],
    });
    // Ask 10010 and its order 201 removed; bid 10000 unchanged
    expect(book.findOrder(201n)).toBeUndefined();
    expect(book.findOrder(101n)?.index).toBe(0);

    // Matching SBE BookOrders for instSeq 51 populates new ask 10020 queue
    book.apply({
      kind: "bookOrders",
      feedSeq: 201n,
      releaseT: 2000n,
      instrument: 7,
      instSeq: 51n,
      part: 0,
      lastPart: true,
      orders: [
        { side: 1, price: 10020n, orderId: 202n, qty: 4n },
        { side: 1, price: 10020n, orderId: 203n, qty: 8n },
      ],
    });
    expect(book.findOrder(203n)).toEqual({
      side: "ask",
      price: 10020n,
      index: 1,
      qty: 8n,
      aheadQty: 4n,
      levelQty: 12n,
    });
    // Bid queue at 10000 still intact
    expect(book.findOrder(102n)?.aheadQty).toBe(5n);

    // Stale BookOrders (instSeq < 51) ignored
    book.apply({
      kind: "bookOrders",
      feedSeq: 200n,
      releaseT: 1000n,
      instrument: 7,
      instSeq: 50n,
      part: 0,
      lastPart: true,
      orders: [{ side: 1, price: 10020n, orderId: 999n, qty: 1n }],
    });
    expect(book.findOrder(999n)).toBeUndefined();
  });

  it("rejects mismatched instrument IDs and supports clear()", () => {
    const book = new LocalBook(42);
    expect(() => {
      book.apply({
        type: "bookDelta",
        feedSeq: "1",
        releaseT: "1",
        instrument: 99,
        instSeq: "1",
        levels: [],
      });
    }).toThrow(ProtocolError);

    book.apply({
      type: "bookSnapshot",
      feedSeq: "1",
      releaseT: "1",
      instrument: 42,
      instSeq: "1",
      part: 0,
      lastPart: true,
      levels: [
        {
          side: "bid",
          price: "100",
          qty: "10",
          orders: [{ orderId: "1", qty: "10" }],
        },
      ],
    });
    expect(book.findOrder(1n)).toBeDefined();

    book.clear();
    expect(book.synced).toBe(false);
    expect(book.instSeq).toBeUndefined();
    expect(book.bids()).toHaveLength(0);
    expect(book.findOrder(1n)).toBeUndefined();
  });
});
