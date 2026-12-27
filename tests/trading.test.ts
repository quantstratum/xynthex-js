// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import {
  ApiError,
  ProtocolError,
  RestClient,
  RestTrading,
  WsClient,
  WsTrading,
  buildTpSlTickets,
  planCloseAll,
  planClosePosition,
  positionKey,
  type InstrumentMetaInput,
  type PositionInput,
  type TriggerTicket,
} from "../src/index.js";

// ---------------------------------------------------------------------------
// Shared Test Fixtures & Mock Transports
// ---------------------------------------------------------------------------

const PERP_META: InstrumentMetaInput = {
  instrument: 1,
  symbol: "XYZ-PERP",
  kind: "Perpetual",
  minQty: "5",
  maxQty: "100",
};

const FUT_META: InstrumentMetaInput = {
  instrument: 2,
  symbol: "XYZ-FUT",
  kind: "Future",
  minQty: "1",
  maxQty: "50",
};

const SPOT_META: InstrumentMetaInput = {
  instrument: 3,
  symbol: "XYZ-USDC",
  kind: "Spot",
  minQty: "1",
  maxQty: "1000",
};

interface CapturedHttpRequest {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown> | undefined;
}

function createMockRest(
  handler: (req: CapturedHttpRequest) => { status: number; body: unknown },
): { readonly client: RestClient; readonly requests: CapturedHttpRequest[] } {
  const requests: CapturedHttpRequest[] = [];
  const fetchFn: typeof globalThis.fetch = (input, init) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const parsedUrl = new URL(rawUrl);
    const path = `${parsedUrl.pathname}${parsedUrl.search}`;
    const method = init?.method ?? "GET";
    const body =
      typeof init?.body === "string" && init.body.length > 0
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined;
    const req: CapturedHttpRequest = { method, path, body };
    requests.push(req);
    const res = handler(req);
    return Promise.resolve(
      new Response(JSON.stringify(res.body), {
        status: res.status,
        headers: { "Content-Type": "application/json" },
      }),
    );
  };
  const client = new RestClient({
    baseUrl: "https://example.test",
    token: "test-token",
    fetch: fetchFn,
  });
  return { client, requests };
}

class MockWebSocket extends EventTarget {
  public static readonly CONNECTING = 0;
  public static readonly OPEN = 1;
  public static readonly CLOSING = 2;
  public static readonly CLOSED = 3;

  public readyState: number = MockWebSocket.CONNECTING;
  public readonly sent: Record<string, unknown>[] = [];
  public readonly url: string;
  public onClientFrame: ((frame: Record<string, unknown>, sock: MockWebSocket) => void) | undefined;

  public constructor(url: string) {
    super();
    this.url = url;
    MockWebSocket.lastInstance = this;
  }

  public static lastInstance: MockWebSocket | undefined;

  public send(data: string): void {
    const parsed = JSON.parse(data) as Record<string, unknown>;
    this.sent.push(parsed);
    if (this.onClientFrame !== undefined) {
      queueMicrotask(() => {
        this.onClientFrame?.(parsed, this);
      });
    }
  }

  public close(code = 1000, reason = ""): void {
    this.readyState = MockWebSocket.CLOSED;
    this.dispatchEvent(new CloseEvent("close", { code, reason }));
  }

  public triggerOpen(): void {
    this.readyState = MockWebSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  public triggerServerJson(obj: unknown): void {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(obj) }));
  }
}

async function connectMockWs(
  onClientFrame: (frame: Record<string, unknown>, sock: MockWebSocket) => void,
): Promise<{ readonly ws: WsClient; readonly sock: MockWebSocket }> {
  const ws = new WsClient({
    url: "wss://example.test/ws",
    token: "test-token",
    WebSocketImpl: MockWebSocket as unknown as typeof globalThis.WebSocket,
  });
  const connectPromise = ws.connect();
  const sock = MockWebSocket.lastInstance;
  if (sock === undefined) {
    throw new Error("mock socket was not created");
  }
  sock.triggerOpen();
  sock.triggerServerJson({
    type: "welcome",
    protocol: 1,
    feed: 1,
    heartbeatMs: 5000,
    account: 42,
    runId: "run-1",
    cashDecimals: 6,
    xyzQuantum: "0.001",
  });
  await connectPromise;
  sock.onClientFrame = onClientFrame;
  return { ws, sock };
}

function makeReportHeader(session = 10): Record<string, unknown> {
  return {
    acctSeq: "1",
    seq: "1",
    index: 0,
    t: "1000",
    session,
    replayed: false,
  };
}

// ---------------------------------------------------------------------------
// 1. Pure Planners
// ---------------------------------------------------------------------------

describe("planClosePosition & planCloseAll", () => {
  it("plans long and short positions with exact bigint quantities", () => {
    const longPlan = planClosePosition({ instrument: 1, lots: "25" }, PERP_META);
    expect(longPlan.skipped).toBeUndefined();
    expect(longPlan.tickets).toEqual([
      { instrument: 1, side: "sell", qty: 25n, reduceOnly: true },
    ]);

    const shortPlan = planClosePosition({ instrument: 1, lots: -40n }, PERP_META);
    expect(shortPlan.skipped).toBeUndefined();
    expect(shortPlan.tickets).toEqual([
      { instrument: 1, side: "buy", qty: 40n, reduceOnly: true },
    ]);
  });

  it("skips flat, unknown, and spot instruments", () => {
    const flat = planClosePosition({ instrument: 1, lots: 0n }, PERP_META);
    expect(flat.tickets).toEqual([]);
    expect(flat.skipped?.reason).toBe("FlatPosition");

    const unknown = planClosePosition({ instrument: 99, lots: 10n }, undefined);
    expect(unknown.tickets).toEqual([]);
    expect(unknown.skipped?.reason).toBe("UnknownInstrument");
    expect(unknown.skipped?.symbol).toBeUndefined();

    const spot = planClosePosition({ instrument: 3, lots: 50n }, SPOT_META);
    expect(spot.tickets).toEqual([]);
    expect(spot.skipped?.reason).toBe("SpotInstrument");
    expect(spot.skipped?.symbol).toBe("XYZ-USDC");
  });

  it("allows dust closes below minQty", () => {
    const dust = planClosePosition({ instrument: 1, lots: 2n }, PERP_META);
    expect(dust.skipped).toBeUndefined();
    expect(dust.tickets).toEqual([
      { instrument: 1, side: "sell", qty: 2n, reduceOnly: true },
    ]);
  });

  it("skips oversize positions by default and splits when splitOversize=true", () => {
    const skipped = planClosePosition({ instrument: 1, lots: 250n }, PERP_META, false);
    expect(skipped.tickets).toEqual([]);
    expect(skipped.skipped?.reason).toBe("ExceedsMaxQty");
    expect(skipped.skipped?.detail).toContain("exceeds max order size");

    const split = planClosePosition({ instrument: 1, lots: -250n }, PERP_META, true);
    expect(split.skipped).toBeUndefined();
    expect(split.tickets).toEqual([
      { instrument: 1, side: "buy", qty: 100n, reduceOnly: true },
      { instrument: 1, side: "buy", qty: 100n, reduceOnly: true },
      { instrument: 1, side: "buy", qty: 50n, reduceOnly: true },
    ]);

    const exactMultiple = planClosePosition({ instrument: 1, lots: 200n }, PERP_META, true);
    expect(exactMultiple.tickets).toEqual([
      { instrument: 1, side: "sell", qty: 100n, reduceOnly: true },
      { instrument: 1, side: "sell", qty: 100n, reduceOnly: true },
    ]);
  });

  it("plans across multiple positions with optional instrumentFilter", () => {
    const positions: readonly PositionInput[] = [
      { instrument: 1, lots: "120" },
      { instrument: 2, lots: "-10" },
      { instrument: 3, lots: "5" },
      { instrument: 99, lots: "3" },
    ];
    const metas = [PERP_META, FUT_META, SPOT_META];

    const plan = planCloseAll(positions, metas);
    expect(plan.tickets).toEqual([
      { instrument: 2, side: "buy", qty: 10n, reduceOnly: true },
    ]);
    expect(plan.skipped.map((s) => s.reason)).toEqual([
      "ExceedsMaxQty",
      "SpotInstrument",
      "UnknownInstrument",
    ]);

    const filtered = planCloseAll(positions, metas, {
      instrumentFilter: 1,
      splitOversize: true,
    });
    expect(filtered.skipped).toEqual([]);
    expect(filtered.tickets).toEqual([
      { instrument: 1, side: "sell", qty: 100n, reduceOnly: true },
      { instrument: 1, side: "sell", qty: 20n, reduceOnly: true },
    ]);
  });
});

describe("buildTpSlTickets", () => {
  it("builds TP and SL tickets for long and short positions", () => {
    const longBoth = buildTpSlTickets({
      instrument: 1,
      positionLots: 15n,
      tpLevel: 12000n,
      slLevel: 9500n,
    });
    expect(longBoth).toEqual([
      {
        instrument: 1,
        side: "sell",
        qty: 15n,
        source: "mark",
        op: "atOrAbove",
        level: 12000n,
        ordType: "market",
        price: 0n,
        tif: "",
        reduceOnly: true,
      },
      {
        instrument: 1,
        side: "sell",
        qty: 15n,
        source: "mark",
        op: "atOrBelow",
        level: 9500n,
        ordType: "market",
        price: 0n,
        tif: "",
        reduceOnly: true,
      },
    ]);

    const shortBoth = buildTpSlTickets({
      instrument: 2,
      positionLots: "-20",
      tpLevel: "8000",
      slLevel: "11000",
      source: "last",
      qty: "10",
    });
    expect(shortBoth).toEqual([
      {
        instrument: 2,
        side: "buy",
        qty: 10n,
        source: "last",
        op: "atOrBelow",
        level: 8000n,
        ordType: "market",
        price: 0n,
        tif: "",
        reduceOnly: true,
      },
      {
        instrument: 2,
        side: "buy",
        qty: 10n,
        source: "last",
        op: "atOrAbove",
        level: 11000n,
        ordType: "market",
        price: 0n,
        tif: "",
        reduceOnly: true,
      },
    ]);

    const tpOnly = buildTpSlTickets({ instrument: 1, positionLots: 5n, tpLevel: 10500n });
    expect(tpOnly).toHaveLength(1);
    expect(tpOnly[0]?.op).toBe("atOrAbove");

    const slOnly = buildTpSlTickets({ instrument: 1, positionLots: -5n, slLevel: 10500n });
    expect(slOnly).toHaveLength(1);
    expect(slOnly[0]?.op).toBe("atOrAbove");
  });

  it("rejects invalid TP/SL inputs with ProtocolError", () => {
    expect(() =>
      buildTpSlTickets({ instrument: 1, positionLots: 0n, tpLevel: 100n }),
    ).toThrow(ProtocolError);
    expect(() =>
      buildTpSlTickets({ instrument: 1, positionLots: 10n }),
    ).toThrow(ProtocolError);
    expect(() =>
      buildTpSlTickets({ instrument: 1, positionLots: 10n, tpLevel: 0n }),
    ).toThrow(ProtocolError);
    expect(() =>
      buildTpSlTickets({ instrument: 1, positionLots: 10n, slLevel: 0n }),
    ).toThrow(ProtocolError);
    expect(() =>
      buildTpSlTickets({ instrument: 1, positionLots: 10n, tpLevel: 100n, qty: 0n }),
    ).toThrow(ProtocolError);
    expect(() =>
      buildTpSlTickets({ instrument: 1, positionLots: 10n, tpLevel: 100n, qty: 11n }),
    ).toThrow(ProtocolError);
    expect(() =>
      buildTpSlTickets({
        instrument: 1,
        positionLots: 50n,
        tpLevel: 100n,
        maxQty: 25n,
      }),
    ).toThrow(ProtocolError);
  });
});

// ---------------------------------------------------------------------------
// 2. RestTrading Composite Actions
// ---------------------------------------------------------------------------

describe("RestTrading", () => {
  it("closePosition omits tif and price on REST market orders", async () => {
    const mock = createMockRest((req) => {
      if (req.method === "GET" && req.path.startsWith("/api/v1/positions")) {
        return {
          status: 200,
          body: {
            seq: "1",
            t: "100",
            positions: [{ positionId: "p1", instrument: 1, lots: "20" }],
            next: null,
          },
        };
      }
      if (req.method === "GET" && req.path === "/api/v1/instruments") {
        return { status: 200, body: { instruments: [PERP_META] } };
      }
      if (req.method === "POST" && req.path === "/api/v1/orders") {
        return {
          status: 200,
          body: { outcome: "accepted", orderId: "501", status: "filled", reports: [] },
        };
      }
      return { status: 404, body: { reason: "notFound" } };
    });

    const trading = new RestTrading(mock.client, { startClOrdId: 100n });
    const res = await trading.closePosition(1);

    expect(res.skipped).toBeUndefined();
    expect(res.failures).toEqual([]);
    expect(res.sent).toHaveLength(1);
    expect(res.sent[0]?.clOrdId).toBe(100n);
    expect(res.sent[0]?.orderId).toBe(501n);

    const orderReq = mock.requests.find((r) => r.method === "POST" && r.path === "/api/v1/orders");
    expect(orderReq?.body).toEqual({
      clOrdId: "100",
      instrument: 1,
      side: "sell",
      qty: "20",
      ordType: "market",
      reduceOnly: true,
    });
    expect(orderReq?.body).not.toHaveProperty("tif");
    expect(orderReq?.body).not.toHaveProperty("price");
  });

  it("closeAllPositions handles pagination, skipped positions, and order failures", async () => {
    const mock = createMockRest((req) => {
      if (req.method === "GET" && req.path === "/api/v1/positions") {
        return {
          status: 200,
          body: {
            seq: "1",
            t: "100",
            positions: [
              { positionId: "p1", instrument: 1, lots: "10" },
              { positionId: "p3", instrument: 3, lots: "50" },
            ],
            next: "cursor-2",
          },
        };
      }
      if (req.method === "GET" && req.path === "/api/v1/positions?cursor=cursor-2") {
        return {
          status: 200,
          body: {
            seq: "2",
            t: "101",
            positions: [{ positionId: "p2", instrument: 2, lots: "-8" }],
            next: null,
          },
        };
      }
      if (req.method === "GET" && req.path === "/api/v1/instruments") {
        return { status: 200, body: { instruments: [PERP_META, FUT_META, SPOT_META] } };
      }
      if (req.method === "POST" && req.path === "/api/v1/orders") {
        if (req.body?.["instrument"] === 2) {
          return { status: 400, body: { reason: "InstrumentHalted", detail: "halted" } };
        }
        return {
          status: 200,
          body: { outcome: "accepted", orderId: "700", status: "filled", reports: [] },
        };
      }
      return { status: 404, body: {} };
    });

    const trading = new RestTrading(mock.client);
    const res = await trading.closeAllPositions();

    expect(res.sent).toHaveLength(1);
    expect(res.sent[0]?.ticket.instrument).toBe(1);
    expect(res.skipped).toHaveLength(1);
    expect(res.skipped[0]?.reason).toBe("SpotInstrument");
    expect(res.failures).toHaveLength(1);
    expect(res.failures[0]?.ticket.instrument).toBe(2);
    expect(res.failures[0]?.reason).toContain("InstrumentHalted");
  });

  it("cancelAllOrders mass-cancels own session and individually cancels other sessions", async () => {
    const mock = createMockRest((req) => {
      if (req.method === "GET" && req.path === "/api/v1/orders") {
        return {
          status: 200,
          body: {
            orders: [
              { orderId: "11", clOrdId: "1", session: 7, instrument: 1, side: "buy", price: "100", leaves: "5", cumQty: "0", status: "new" },
              { orderId: "12", clOrdId: "2", session: 7, instrument: 1, side: "sell", price: "105", leaves: "5", cumQty: "0", status: "new" },
              { orderId: "21", clOrdId: "3", session: 8, instrument: 1, side: "buy", price: "99", leaves: "3", cumQty: "0", status: "new" },
              { orderId: "22", clOrdId: "4", session: 9, instrument: 1, side: "sell", price: "106", leaves: "3", cumQty: "0", status: "new" },
              { orderId: "31", clOrdId: "5", session: 8, instrument: 2, side: "buy", price: "50", leaves: "2", cumQty: "0", status: "new" },
            ],
          },
        };
      }
      if (req.method === "GET" && req.path === "/api/v1/session") {
        return { status: 200, body: { session: 7, cod: "on" } };
      }
      if (req.method === "DELETE" && req.path === "/api/v1/orders?instrument=1&triggers=false") {
        return { status: 200, body: { outcome: "accepted", orders: 2, triggersCancelled: 0, reports: [] } };
      }
      if (req.method === "DELETE" && req.path === "/api/v1/orders/21") {
        return { status: 200, body: { outcome: "accepted", orderId: "21", reports: [] } };
      }
      if (req.method === "DELETE" && req.path === "/api/v1/orders/22") {
        return { status: 404, body: { reason: "UnknownOrder" } };
      }
      return { status: 500, body: { reason: "unexpected" } };
    });

    const trading = new RestTrading(mock.client);
    const res = await trading.cancelAllOrders({ instrumentFilter: 1 });

    expect(res.massCancelledCount).toBe(2);
    expect(res.ownSessionOrders).toEqual([11n, 12n]);
    expect(res.individualCancelled).toEqual([21n]);
    expect(res.failures).toEqual([{ orderId: 22n, reason: "UnknownOrder" }]);
    expect(mock.requests.some((r) => r.path === "/api/v1/orders/31")).toBe(false);
  });

  it("placeTpSl places single-leg without oco and 2-leg OCO pair with shared oco=firstClOrdId", async () => {
    const mock = createMockRest((req) => {
      if (req.method === "POST" && req.path === "/api/v1/triggers") {
        return {
          status: 200,
          body: { outcome: "accepted", triggerId: "900", reports: [] },
        };
      }
      return { status: 404, body: {} };
    });

    const trading = new RestTrading(mock.client, { startClOrdId: 200n });

    const single = await trading.placeTpSl({
      instrument: 1,
      positionLots: 10n,
      tpLevel: 11000n,
    });
    expect(single.ocoGroup).toBe(0n);
    expect(single.placed).toHaveLength(1);
    expect(single.rejectedLeg).toBeUndefined();
    expect(mock.requests[0]?.body).not.toHaveProperty("oco");
    expect(mock.requests[0]?.body).not.toHaveProperty("tif");
    expect(mock.requests[0]?.body).not.toHaveProperty("price");

    const pair = await trading.placeTpSl({
      instrument: 1,
      positionLots: 10n,
      tpLevel: 12000n,
      slLevel: 9000n,
    });
    expect(pair.ocoGroup).toBe(201n);
    expect(pair.placed.map((p) => p.clOrdId)).toEqual([201n, 202n]);
    expect(pair.rolledBack).toEqual([]);
    expect(mock.requests[1]?.body?.["oco"]).toBe("201");
    expect(mock.requests[2]?.body?.["oco"]).toBe("201");
  });

  it("placeTpSl rolls back leg 1 when leg 2 is rejected", async () => {
    let postCount = 0;
    const mock = createMockRest((req) => {
      if (req.method === "POST" && req.path === "/api/v1/triggers") {
        postCount += 1;
        if (postCount === 1) {
          return { status: 200, body: { outcome: "accepted", triggerId: "1", reports: [] } };
        }
        return { status: 200, body: { outcome: "rejected", reason: "TriggerLimitReached", reports: [] } };
      }
      if (req.method === "DELETE" && req.path === "/api/v1/triggers/300") {
        return { status: 200, body: { outcome: "accepted", reports: [] } };
      }
      return { status: 500, body: {} };
    });

    const trading = new RestTrading(mock.client, { startClOrdId: 300n });
    const res = await trading.placeTpSl({
      instrument: 1,
      positionLots: 10n,
      tpLevel: 12000n,
      slLevel: 9000n,
    });

    expect(res.ocoGroup).toBe(300n);
    expect(res.placed).toEqual([]);
    expect(res.rolledBack).toEqual([300n]);
    expect(res.rollbackErrors).toEqual([]);
    expect(res.rejectedLeg?.clOrdId).toBe(301n);
    expect(res.rejectedLeg?.reason).toBe("TriggerLimitReached");
    expect(mock.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "POST /api/v1/triggers",
      "POST /api/v1/triggers",
      "DELETE /api/v1/triggers/300",
    ]);
  });

  it("replaceTriggers places new triggers first, cancels old on success, and keeps old on refusal", async () => {
    const newTickets = buildTpSlTickets({
      instrument: 1,
      positionLots: 10n,
      tpLevel: 12500n,
      slLevel: 9200n,
    });

    // Happy path
    const happyMock = createMockRest((req) => {
      if (req.method === "POST" && req.path === "/api/v1/triggers") {
        return { status: 200, body: { outcome: "accepted", triggerId: "88", reports: [] } };
      }
      if (req.method === "DELETE" && req.path.startsWith("/api/v1/triggers/")) {
        return { status: 200, body: { outcome: "accepted", reports: [] } };
      }
      return { status: 500, body: {} };
    });
    const happyTrading = new RestTrading(happyMock.client, { startClOrdId: 400n });
    const happy = await happyTrading.replaceTriggers([50n, 51n], newTickets);

    expect(happy.oldKept).toBe(false);
    expect(happy.placedNew.map((p) => p.clOrdId)).toEqual([400n, 401n]);
    expect(happy.cancelledOld).toEqual([50n, 51n]);
    expect(happy.cancelOldErrors).toEqual([]);
    expect(happyMock.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "POST /api/v1/triggers",
      "POST /api/v1/triggers",
      "DELETE /api/v1/triggers/50",
      "DELETE /api/v1/triggers/51",
    ]);

    // Rejection path: leg 2 refused -> leg 1 rolled back, old triggers untouched
    let postNum = 0;
    const rejectMock = createMockRest((req) => {
      if (req.method === "POST" && req.path === "/api/v1/triggers") {
        postNum += 1;
        if (postNum === 1) {
          return { status: 200, body: { outcome: "accepted", triggerId: "88", reports: [] } };
        }
        return { status: 400, body: { reason: "BadLevel" } };
      }
      if (req.method === "DELETE" && req.path === "/api/v1/triggers/500") {
        return { status: 200, body: { outcome: "accepted", reports: [] } };
      }
      return { status: 500, body: {} };
    });
    const rejectTrading = new RestTrading(rejectMock.client, { startClOrdId: 500n });
    const rejected = await rejectTrading.replaceTriggers([50n, 51n], newTickets);

    expect(rejected.oldKept).toBe(true);
    expect(rejected.cancelledOld).toEqual([]);
    expect(rejected.placedNew).toEqual([]);
    expect(rejected.rejectedReason).toBe("BadLevel");
    expect(rejectMock.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "POST /api/v1/triggers",
      "POST /api/v1/triggers",
      "DELETE /api/v1/triggers/500",
    ]);

    // Non-reduceOnly rejection
    const badTicket: TriggerTicket = {
      instrument: 1,
      side: "sell",
      qty: 10n,
      source: "mark",
      op: "atOrAbove",
      level: 12000n,
      ordType: "market",
      price: 0n,
      tif: "",
      reduceOnly: false,
    };
    await expect(happyTrading.replaceTriggers([50n], [badTicket])).rejects.toThrow(ProtocolError);
  });

  it("placeTriggersAgain handles 1-leg, 2-leg, invalid group size, and partial rollback", async () => {
    const lone = buildTpSlTickets({ instrument: 1, positionLots: 10n, tpLevel: 12000n });
    const pair = buildTpSlTickets({
      instrument: 1,
      positionLots: 10n,
      tpLevel: 12500n,
      slLevel: 9500n,
    });
    const singleTicket = lone[0];
    if (singleTicket === undefined) {
      throw new Error("expected ticket");
    }

    let postCount = 0;
    const mock = createMockRest((req) => {
      if (req.method === "POST" && req.path === "/api/v1/triggers") {
        postCount += 1;
        // Fail leg 2 of the third group (postCount === 3)
        if (postCount === 3) {
          return { status: 200, body: { outcome: "rejected", reason: "RejectedLeg2", reports: [] } };
        }
        return { status: 200, body: { outcome: "accepted", triggerId: String(postCount), reports: [] } };
      }
      if (req.method === "DELETE" && req.path.startsWith("/api/v1/triggers/")) {
        return { status: 200, body: { outcome: "accepted", reports: [] } };
      }
      return { status: 500, body: {} };
    });

    const trading = new RestTrading(mock.client, { startClOrdId: 600n });
    const results = await trading.placeTriggersAgain([
      lone,
      [],
      pair,
      [singleTicket, singleTicket, singleTicket],
      pair,
    ]);

    expect(results).toHaveLength(5);
    expect(results[0]).toEqual({
      groupIndex: 0,
      ocoGroup: 0n,
      placedClOrdIds: [600n],
      rolledBack: [],
      reason: undefined,
      rollbackErrors: [],
    });
    expect(results[1]?.reason).toBe("not a single trigger or a pair");
    expect(results[2]).toEqual({
      groupIndex: 2,
      ocoGroup: 601n,
      placedClOrdIds: [],
      rolledBack: [601n],
      reason: "RejectedLeg2",
      rollbackErrors: [],
    });
    expect(results[3]?.reason).toBe("not a single trigger or a pair");
    expect(results[4]).toEqual({
      groupIndex: 4,
      ocoGroup: 603n,
      placedClOrdIds: [603n, 604n],
      rolledBack: [],
      reason: undefined,
      rollbackErrors: [],
    });
  });
});

// ---------------------------------------------------------------------------
// 3. WsTrading Composite Actions
// ---------------------------------------------------------------------------

describe("WsTrading", () => {
  it("closePosition and closeAllPositions send market orders with price='0' and tif='ioc'", async () => {
    const { ws, sock } = await connectMockWs((frame, s) => {
      if (frame["type"] === "newOrder") {
        const reqRef = String(frame["reqId"]);
        if (frame["instrument"] === 2) {
          s.triggerServerJson({
            ...makeReportHeader(),
            type: "orderRejected",
            reqRef,
            reqSession: 10,
            orderId: "0",
            clOrdId: String(frame["clOrdId"]),
            instrument: 2,
            side: frame["side"],
            cumQty: "0",
            cumCash: "0",
            leaves: "0",
            status: "rejected",
            reason: "ReduceOnlyWouldIncrease",
            subCode: 0,
            text: "flat",
          });
        } else {
          s.triggerServerJson({
            ...makeReportHeader(),
            type: "orderAccepted",
            reqRef,
            reqSession: 10,
            orderId: "9001",
            clOrdId: String(frame["clOrdId"]),
            instrument: frame["instrument"],
            side: frame["side"],
            cumQty: "0",
            cumCash: "0",
            leaves: String(frame["qty"]),
            status: "new",
            limit: "0",
          });
        }
      }
    });

    const trading = new WsTrading(ws, { startReqId: 10n, startClOrdId: 100n });
    const single = await trading.closePosition({ instrument: 1, lots: "15" }, PERP_META);
    expect(single.skipped).toBeUndefined();
    expect(single.failures).toEqual([]);
    expect(single.sent).toHaveLength(1);
    expect(single.sent[0]?.orderId).toBe(9001n);

    const sentNewOrder = sock.sent.find((f) => f["type"] === "newOrder");
    expect(sentNewOrder).toEqual({
      type: "newOrder",
      reqId: "10",
      clOrdId: "100",
      instrument: 1,
      side: "sell",
      qty: "15",
      ordType: "market",
      price: "0",
      tif: "ioc",
      reduceOnly: true,
    });

    const allRes = await trading.closeAllPositions(
      [
        { instrument: 1, lots: "5" },
        { instrument: 2, lots: "-5" },
        { instrument: 3, lots: "10" },
      ],
      [PERP_META, FUT_META, SPOT_META],
    );
    expect(allRes.sent).toHaveLength(1);
    expect(allRes.skipped).toHaveLength(1);
    expect(allRes.skipped[0]?.reason).toBe("SpotInstrument");
    expect(allRes.failures).toHaveLength(1);
    expect(allRes.failures[0]?.reason).toContain("ReduceOnlyWouldIncrease");
  });

  it("cancelAllOrders sends massCancel for own session and cancelOrder by orderId for other sessions", async () => {
    const { ws, sock } = await connectMockWs((frame, s) => {
      if (frame["type"] === "massCancel") {
        s.triggerServerJson({
          ...makeReportHeader(10),
          type: "massCancelReport",
          reqRef: String(frame["reqId"]),
          reqSession: 10,
          instrument: frame["instrument"] ?? null,
          side: null,
          triggers: Boolean(frame["triggers"]),
          orders: 2,
          triggersCancelled: 0,
        });
      } else if (frame["type"] === "cancelOrder") {
        const oid = String(frame["orderId"]);
        if (oid === "202") {
          s.triggerServerJson({
            ...makeReportHeader(10),
            type: "cancelRejected",
            reqRef: String(frame["reqId"]),
            reqSession: 10,
            orderId: oid,
            clOrdId: "0",
            instrument: 1,
            side: "buy",
            cumQty: "0",
            cumCash: "0",
            leaves: "0",
            status: "cancelled",
            reason: "UnknownOrder",
          });
        } else {
          s.triggerServerJson({
            ...makeReportHeader(11),
            type: "orderDone",
            orderId: oid,
            clOrdId: "0",
            instrument: 1,
            side: "buy",
            cumQty: "0",
            cumCash: "0",
            leaves: "0",
            status: "cancelled",
            terminal: "cancelled",
            cancelReason: "requested",
          });
        }
      }
    });

    const trading = new WsTrading(ws);
    const res = await trading.cancelAllOrders(
      [
        { orderId: 101n, session: 10, instrument: 1 },
        { orderId: 102n, session: 10, instrument: 1 },
        { orderId: 201n, session: 11, instrument: 1 },
        { orderId: 202n, session: 12, instrument: 1 },
        { orderId: 301n, session: 11, instrument: 2 },
      ],
      10,
      { instrumentFilter: 1 },
    );

    expect(res.massCancelledCount).toBe(2);
    expect(res.ownSessionOrders).toEqual([101n, 102n]);
    expect(res.individualCancelled).toEqual([201n]);
    expect(res.failures).toEqual([{ orderId: 202n, reason: "UnknownOrder" }]);

    const massFrames = sock.sent.filter((f) => f["type"] === "massCancel");
    expect(massFrames).toHaveLength(1);
    expect(massFrames[0]?.["instrument"]).toBe(1);
    const cancelFrames = sock.sent.filter((f) => f["type"] === "cancelOrder");
    expect(cancelFrames.map((f) => f["orderId"])).toEqual(["201", "202"]);
  });

  it("placeTpSl sends tif='' on market child triggers and rolls back leg 1 if leg 2 is rejected", async () => {
    let placeCount = 0;
    const { ws, sock } = await connectMockWs((frame, s) => {
      if (frame["type"] === "placeTrigger") {
        placeCount += 1;
        if (placeCount === 2) {
          s.triggerServerJson({
            ...makeReportHeader(),
            type: "triggerRejected",
            reqRef: String(frame["reqId"]),
            reqSession: 10,
            clOrdId: String(frame["clOrdId"]),
            reason: "TriggerLimitReached",
          });
        } else {
          s.triggerServerJson({
            ...makeReportHeader(),
            type: "triggerAccepted",
            reqRef: String(frame["reqId"]),
            reqSession: 10,
            triggerId: String(placeCount),
            clOrdId: String(frame["clOrdId"]),
            instrument: frame["instrument"],
            side: frame["side"],
            qty: frame["qty"],
            source: frame["source"],
            op: frame["op"],
            level: frame["level"],
            ordType: frame["ordType"],
            price: frame["price"],
            tif: frame["tif"],
            reduceOnly: frame["reduceOnly"],
            oco: frame["oco"],
          });
        }
      } else if (frame["type"] === "cancelTrigger") {
        s.triggerServerJson({
          ...makeReportHeader(),
          type: "triggerCancelled",
          reqRef: String(frame["reqId"]),
          reqSession: 10,
          triggerId: "1",
          reason: "requested",
        });
      }
    });

    const trading = new WsTrading(ws, { startReqId: 1n, startClOrdId: 700n });
    const res = await trading.placeTpSl({
      instrument: 1,
      positionLots: 10n,
      tpLevel: 12000n,
      slLevel: 9000n,
    });

    expect(res.ocoGroup).toBe(700n);
    expect(res.placed).toEqual([]);
    expect(res.rolledBack).toEqual([700n]);
    expect(res.rejectedLeg?.clOrdId).toBe(701n);
    expect(res.rejectedLeg?.reason).toBe("TriggerLimitReached");

    const triggerFrames = sock.sent.filter((f) => f["type"] === "placeTrigger");
    expect(triggerFrames).toHaveLength(2);
    expect(triggerFrames[0]?.["tif"]).toBe("");
    expect(triggerFrames[0]?.["price"]).toBe("0");
    expect(triggerFrames[0]?.["oco"]).toBe("700");
    expect(triggerFrames[1]?.["oco"]).toBe("700");

    const cancelFrames = sock.sent.filter((f) => f["type"] === "cancelTrigger");
    expect(cancelFrames).toHaveLength(1);
    expect(cancelFrames[0]?.["clOrdId"]).toBe("700");
  });

  it("replaceTriggers over WS cancels old only after new accepted and keeps old on refusal", async () => {
    let failSecond = false;
    let placeCount = 0;
    const { ws, sock } = await connectMockWs((frame, s) => {
      if (frame["type"] === "placeTrigger") {
        placeCount += 1;
        if (failSecond && placeCount === 2) {
          s.triggerServerJson({
            type: "edgeReject",
            refTemplate: "placeTrigger",
            reqRef: String(frame["reqId"]),
            clOrdId: String(frame["clOrdId"]),
            orderId: "0",
            reason: "Unsupported",
            text: "bad trigger",
          });
        } else {
          s.triggerServerJson({
            ...makeReportHeader(),
            type: "triggerAccepted",
            reqRef: String(frame["reqId"]),
            reqSession: 10,
            triggerId: String(placeCount),
            clOrdId: String(frame["clOrdId"]),
            instrument: frame["instrument"],
            side: frame["side"],
            qty: frame["qty"],
            source: frame["source"],
            op: frame["op"],
            level: frame["level"],
            ordType: frame["ordType"],
            price: frame["price"],
            tif: frame["tif"],
            reduceOnly: frame["reduceOnly"],
            oco: frame["oco"],
          });
        }
      } else if (frame["type"] === "cancelTrigger") {
        s.triggerServerJson({
          ...makeReportHeader(),
          type: "triggerCancelled",
          reqRef: String(frame["reqId"]),
          reqSession: 10,
          triggerId: "1",
          reason: "requested",
        });
      }
    });

    const tickets = buildTpSlTickets({
      instrument: 1,
      positionLots: 10n,
      tpLevel: 12000n,
      slLevel: 9000n,
    });
    const trading = new WsTrading(ws, { startReqId: 1n, startClOrdId: 800n });

    // Happy path
    const happy = await trading.replaceTriggers([10n, 11n], tickets);
    expect(happy.oldKept).toBe(false);
    expect(happy.placedNew.map((p) => p.clOrdId)).toEqual([800n, 801n]);
    expect(happy.cancelledOld).toEqual([10n, 11n]);

    // Refusal path
    failSecond = true;
    placeCount = 0;
    const beforeLen = sock.sent.length;
    const refused = await trading.replaceTriggers([20n, 21n], tickets);
    expect(refused.oldKept).toBe(true);
    expect(refused.cancelledOld).toEqual([]);
    expect(refused.rejectedReason).toBe("Unsupported: bad trigger");
    const newCancels = sock.sent.slice(beforeLen).filter((f) => f["type"] === "cancelTrigger");
    expect(newCancels.map((f) => f["clOrdId"])).toEqual(["802"]);
  });

  it("placeTriggersAgain over WS reports per-group outcomes with rollback on 2-leg failure", async () => {
    let placeCount = 0;
    const { ws } = await connectMockWs((frame, s) => {
      if (frame["type"] === "placeTrigger") {
        placeCount += 1;
        if (placeCount === 3) {
          s.triggerServerJson({
            ...makeReportHeader(),
            type: "triggerRejected",
            reqRef: String(frame["reqId"]),
            reqSession: 10,
            clOrdId: String(frame["clOrdId"]),
            reason: "Rejected",
          });
        } else {
          s.triggerServerJson({
            ...makeReportHeader(),
            type: "triggerAccepted",
            reqRef: String(frame["reqId"]),
            reqSession: 10,
            triggerId: String(placeCount),
            clOrdId: String(frame["clOrdId"]),
            instrument: frame["instrument"],
            side: frame["side"],
            qty: frame["qty"],
            source: frame["source"],
            op: frame["op"],
            level: frame["level"],
            ordType: frame["ordType"],
            price: frame["price"],
            tif: frame["tif"],
            reduceOnly: frame["reduceOnly"],
            oco: frame["oco"],
          });
        }
      } else if (frame["type"] === "cancelTrigger") {
        s.triggerServerJson({
          ...makeReportHeader(),
          type: "triggerCancelled",
          reqRef: String(frame["reqId"]),
          reqSession: 10,
          triggerId: "2",
          reason: "requested",
        });
      }
    });

    const lone = buildTpSlTickets({ instrument: 1, positionLots: 5n, tpLevel: 11000n });
    const pair = buildTpSlTickets({
      instrument: 1,
      positionLots: 5n,
      tpLevel: 11500n,
      slLevel: 9500n,
    });
    const trading = new WsTrading(ws, { startReqId: 1n, startClOrdId: 900n });

    const results = await trading.placeTriggersAgain([lone, pair, []]);
    expect(results).toHaveLength(3);
    expect(results[0]?.placedClOrdIds).toEqual([900n]);
    expect(results[0]?.ocoGroup).toBe(0n);
    expect(results[1]?.rolledBack).toEqual([901n]);
    expect(results[1]?.reason).toBe("Rejected");
    expect(results[2]?.reason).toBe("not a single trigger or a pair");
  });
});

// ---------------------------------------------------------------------------
// 4. Regression Tests: Read Retry on 503 IngressFull (#15) & Option Safety (#17)
// ---------------------------------------------------------------------------

describe("RestTrading read retry on 503 IngressFull (#15)", () => {
  it("retries read calls on 503 IngressFull:hub followed by 200 and succeeds", async () => {
    let positionsAttempts = 0;
    const { client, requests } = createMockRest((req) => {
      if (req.method === "GET" && req.path === "/api/v1/positions") {
        positionsAttempts += 1;
        if (positionsAttempts < 3) {
          return {
            status: 503,
            body: { reason: "IngressFull:hub", detail: "account view not ready yet" },
          };
        }
        return {
          status: 200,
          body: {
            positions: [{ instrument: 1, lots: "10" }],
            next: null,
          },
        };
      }
      if (req.method === "GET" && req.path === "/api/v1/instruments") {
        return { status: 200, body: { instruments: [PERP_META] } };
      }
      if (req.method === "POST" && req.path === "/api/v1/orders") {
        return {
          status: 200,
          body: { outcome: "accepted", orderId: "501", status: "filled" },
        };
      }
      throw new Error(`unexpected ${req.method} ${req.path}`);
    });

    const trading = new RestTrading(client, {
      readRetryTimeoutMs: 500,
      readRetryInitialDelayMs: 5,
      readRetryMaxDelayMs: 10,
    });

    const res = await trading.closeAllPositions();
    expect(positionsAttempts).toBe(3);
    expect(res.sent).toHaveLength(1);
    expect(res.sent[0]?.orderId).toBe(501n);
    expect(res.failures).toEqual([]);
    expect(requests.filter((r) => r.method === "POST" && r.path === "/api/v1/orders")).toHaveLength(1);
  });

  it("exhausts retries on persistent 503 IngressFull:hub and throws original ApiError", async () => {
    let attempts = 0;
    const { client } = createMockRest((req) => {
      if (req.method === "GET" && req.path === "/api/v1/positions") {
        attempts += 1;
        return {
          status: 503,
          body: { reason: "IngressFull:hub", detail: "still warming up" },
        };
      }
      throw new Error(`unexpected ${req.method} ${req.path}`);
    });

    const trading = new RestTrading(client, {
      readRetryTimeoutMs: 30,
      readRetryInitialDelayMs: 5,
      readRetryMaxDelayMs: 10,
    });

    let caught: unknown;
    try {
      await trading.closeAllPositions();
    } catch (err: unknown) {
      caught = err;
    }

    expect(attempts).toBeGreaterThanOrEqual(2);
    expect(caught).toBeInstanceOf(ApiError);
    if (caught instanceof ApiError) {
      expect(caught.status).toBe(503);
      expect(caught.reason).toBe("IngressFull:hub");
    }
  });

  it("never retries POST /api/v1/orders on 503 IngressFull:hub", async () => {
    let postAttempts = 0;
    const { client } = createMockRest((req) => {
      if (req.method === "POST" && req.path === "/api/v1/orders") {
        postAttempts += 1;
        return {
          status: 503,
          body: { reason: "IngressFull:hub", detail: "hub busy" },
        };
      }
      throw new Error(`unexpected ${req.method} ${req.path}`);
    });

    const trading = new RestTrading(client, {
      readRetryTimeoutMs: 500,
      readRetryInitialDelayMs: 5,
      readRetryMaxDelayMs: 10,
    });

    const res = await trading.closePosition(1, {
      position: { instrument: 1, lots: "10" },
      instrumentMeta: PERP_META,
    });

    expect(postAttempts).toBe(1);
    expect(res.sent).toEqual([]);
    expect(res.failures).toHaveLength(1);
    expect(res.failures[0]?.reason).toContain("IngressFull:hub");
  });
});

describe("Unified instrumentFilter and strict option validation (#17)", () => {
  it("filters by { instrumentFilter: 1 } identically on REST and WS cancelAllOrders", async () => {
    const { client, requests } = createMockRest((req) => {
      if (req.method === "GET" && req.path === "/api/v1/orders") {
        return {
          status: 200,
          body: {
            orders: [
              { orderId: "10", session: 7, instrument: 1 },
              { orderId: "11", session: 99, instrument: 1 },
              { orderId: "12", session: 7, instrument: 2 },
              { orderId: "13", session: 99, instrument: 2 },
            ],
          },
        };
      }
      if (req.method === "GET" && req.path === "/api/v1/session") {
        return { status: 200, body: { session: 7 } };
      }
      if (req.method === "DELETE" && req.path.startsWith("/api/v1/orders?")) {
        return { status: 200, body: { outcome: "accepted", orders: 1 } };
      }
      if (req.method === "DELETE" && req.path === "/api/v1/orders/11") {
        return { status: 200, body: { outcome: "accepted" } };
      }
      throw new Error(`unexpected ${req.method} ${req.path}`);
    });

    const restTrading = new RestTrading(client);
    const restRes = await restTrading.cancelAllOrders({ instrumentFilter: 1 });
    expect(restRes.ownSessionOrders).toEqual([10n]);
    expect(restRes.massCancelledCount).toBe(1);
    expect(restRes.individualCancelled).toEqual([11n]);
    expect(restRes.failures).toEqual([]);
    expect(requests.some((r) => r.method === "DELETE" && r.path.includes("instrument=1"))).toBe(true);
    expect(requests.some((r) => r.path === "/api/v1/orders/13")).toBe(false);

    const { ws, sock } = await connectMockWs((frame, s) => {
      if (frame["type"] === "massCancel") {
        s.triggerServerJson({
          ...makeReportHeader(7),
          type: "massCancelReport",
          reqRef: String(frame["reqId"]),
          reqSession: 7,
          scope: "instrument",
          instrument: 1,
          side: "both",
          triggers: false,
          outcome: "ok",
          orders: 1,
          triggersCancelled: 0,
        });
      } else if (frame["type"] === "cancelOrder") {
        s.triggerServerJson({
          ...makeReportHeader(99),
          type: "orderDone",
          orderId: String(frame["orderId"]),
          clOrdId: "0",
          instrument: 1,
          side: "buy",
          cumQty: "0",
          cumCash: "0",
          leaves: "0",
          status: "cancelled",
          terminal: "cancelled",
          cancelReason: "requested",
        });
      }
    });

    const wsTrading = new WsTrading(ws);
    const wsRes = await wsTrading.cancelAllOrders(
      [
        { orderId: "10", session: 7, instrument: 1 },
        { orderId: "11", session: 99, instrument: 1 },
        { orderId: "12", session: 7, instrument: 2 },
        { orderId: "13", session: 99, instrument: 2 },
      ],
      7,
      { instrumentFilter: 1 },
    );
    expect(wsRes.ownSessionOrders).toEqual([10n]);
    expect(wsRes.massCancelledCount).toBe(1);
    expect(wsRes.individualCancelled).toEqual([11n]);
    expect(wsRes.failures).toEqual([]);
    const massCancelFrame = sock.sent.find((f) => f["type"] === "massCancel");
    expect(massCancelFrame?.["instrument"]).toBe(1);
    await ws.close();
  });

  it("keeps deprecated instrument alias on RestTrading.cancelAllOrders and rejects conflicting values", async () => {
    const { client, requests } = createMockRest((req) => {
      if (req.method === "GET" && req.path === "/api/v1/orders") {
        return {
          status: 200,
          body: {
            orders: [
              { orderId: "10", session: 7, instrument: 1 },
              { orderId: "12", session: 7, instrument: 2 },
            ],
          },
        };
      }
      if (req.method === "GET" && req.path === "/api/v1/session") {
        return { status: 200, body: { session: 7 } };
      }
      if (req.method === "DELETE" && req.path.startsWith("/api/v1/orders?")) {
        return { status: 200, body: { outcome: "accepted", orders: 1 } };
      }
      throw new Error(`unexpected ${req.method} ${req.path}`);
    });

    const trading = new RestTrading(client);
    const conflictingOpts: Record<string, unknown> = { instrumentFilter: 1, instrument: 2 };
    await expect(trading.cancelAllOrders(conflictingOpts)).rejects.toThrow(TypeError);
    expect(requests).toHaveLength(0);

    const legacyOpts: Record<string, unknown> = { instrument: 1 };
    const res = await trading.cancelAllOrders(legacyOpts);
    expect(res.ownSessionOrders).toEqual([10n]);
    expect(res.massCancelledCount).toBe(1);
  });

  it("throws TypeError and sends zero requests when an unknown option key is passed", async () => {
    const { client, requests } = createMockRest(() => {
      throw new Error("no HTTP request should be sent for unknown options");
    });
    const restTrading = new RestTrading(client);

    await expect(
      restTrading.cancelAllOrders({ unknownFilter: 1 } as unknown as Record<string, unknown>),
    ).rejects.toThrow(TypeError);
    await expect(
      restTrading.closePosition(1, { bogus: true } as unknown as Record<string, unknown>),
    ).rejects.toThrow(TypeError);
    await expect(
      restTrading.closeAllPositions({ instrument: 1 } as unknown as Record<string, unknown>),
    ).rejects.toThrow(TypeError);
    expect(requests).toHaveLength(0);

    const { ws, sock } = await connectMockWs(() => {
      throw new Error("no WS frame should be sent for unknown options");
    });
    const sentBefore = sock.sent.length;
    const wsTrading = new WsTrading(ws);

    await expect(
      wsTrading.cancelAllOrders(
        [{ orderId: "10", session: 7, instrument: 1 }],
        7,
        { instrument: 1 } as unknown as Record<string, unknown>,
      ),
    ).rejects.toThrow(TypeError);
    await expect(
      wsTrading.closePosition(
        { instrument: 1, lots: 5n },
        PERP_META,
        { unknownKey: true } as unknown as Record<string, unknown>,
      ),
    ).rejects.toThrow(TypeError);
    await expect(
      wsTrading.closeAllPositions(
        [{ instrument: 1, lots: 5n }],
        [PERP_META],
        { instrument: 1 } as unknown as Record<string, unknown>,
      ),
    ).rejects.toThrow(TypeError);

    expect(sock.sent).toHaveLength(sentBefore);
    await ws.close();
  });

  it("plans and executes hedge-mode closes and TP/SL triggers for both legs on one instrument (#27)", async () => {
    const longLeg: PositionInput = {
      positionId: "1:long",
      instrument: 1,
      positionSide: "long",
      lots: "10",
    };
    const shortLeg: PositionInput = {
      positionId: "1:short",
      instrument: 1,
      positionSide: "short",
      lots: "-4",
    };

    expect(positionKey(longLeg)).toBe("1:long");
    expect(positionKey({ instrument: 1, positionSide: "short" })).toBe("1:short");
    expect(positionKey({ instrument: 1 })).toBe("1");

    const allPlan = planCloseAll([longLeg, shortLeg], [PERP_META]);
    expect(allPlan.skipped).toEqual([]);
    expect(allPlan.tickets).toEqual([
      { instrument: 1, side: "sell", qty: 10n, reduceOnly: true, positionSide: "long" },
      { instrument: 1, side: "buy", qty: 4n, reduceOnly: true, positionSide: "short" },
    ]);

    const shortOnly = planCloseAll([longLeg, shortLeg], [PERP_META], { positionSide: "short" });
    expect(shortOnly.tickets).toEqual([
      { instrument: 1, side: "buy", qty: 4n, reduceOnly: true, positionSide: "short" },
    ]);

    const tpSlLong = buildTpSlTickets({
      instrument: 1,
      positionLots: 10n,
      positionSide: "long",
      tpLevel: 12000n,
      slLevel: 9000n,
    });
    expect(tpSlLong).toHaveLength(2);
    expect(tpSlLong[0]?.positionSide).toBe("long");
    expect(tpSlLong[1]?.positionSide).toBe("long");

    // RestTrading: selects specific leg by positionSide, rejects ambiguous multi-leg lookup, propagates positionSide
    const { client, requests } = createMockRest((req) => {
      if (req.method === "GET" && req.path.startsWith("/api/v1/positions")) {
        return {
          status: 200,
          body: {
            seq: "10",
            t: "1",
            next: null,
            positions: [
              {
                positionId: "1:long",
                instrument: 1,
                positionSide: "long",
                lots: "10",
                basis: "0",
                realised: "0",
                fees: "0",
                funding: "0",
              },
              {
                positionId: "1:short",
                instrument: 1,
                positionSide: "short",
                lots: "-4",
                basis: "0",
                realised: "0",
                fees: "0",
                funding: "0",
              },
            ],
          },
        };
      }
      if (req.method === "GET" && req.path === "/api/v1/instruments") {
        return { status: 200, body: { instruments: [PERP_META] } };
      }
      if (req.method === "POST" && req.path === "/api/v1/orders") {
        return { status: 200, body: { outcome: "accepted", orderId: "501", status: "filled", reports: [] } };
      }
      if (req.method === "POST" && req.path === "/api/v1/triggers") {
        return { status: 200, body: { outcome: "accepted", triggerId: "601", reports: [] } };
      }
      throw new Error(`unexpected ${req.method} ${req.path}`);
    });

    const restTrading = new RestTrading(client, { startClOrdId: 100n });
    await expect(restTrading.closePosition(1)).rejects.toBeInstanceOf(ProtocolError);

    const closedShort = await restTrading.closePosition(1, { positionSide: "short" });
    expect(closedShort.failures).toEqual([]);
    expect(closedShort.sent).toHaveLength(1);
    expect(closedShort.sent[0]?.ticket.positionSide).toBe("short");
    const postOrder = requests.find((r) => r.method === "POST" && r.path === "/api/v1/orders");
    expect(postOrder?.body).toMatchObject({ side: "buy", qty: "4", positionSide: "short" });

    const restTpSl = await restTrading.placeTpSl({
      instrument: 1,
      positionLots: -4n,
      positionSide: "short",
      tpLevel: 8500n,
    });
    expect(restTpSl.placed).toHaveLength(1);
    const postTrigger = requests.find((r) => r.method === "POST" && r.path === "/api/v1/triggers");
    expect(postTrigger?.body).toMatchObject({ side: "buy", positionSide: "short" });

    // WsTrading: propagates positionSide on closeAllPositions and placeTpSl
    const { ws, sock } = await connectMockWs((frame, wsSock) => {
      if (frame["type"] === "newOrder") {
        wsSock.triggerServerJson({
          ...makeReportHeader(1),
          type: "orderAccepted",
          reqRef: String(frame["reqId"]),
          reqSession: 1,
          orderId: "701",
          clOrdId: String(frame["clOrdId"]),
          instrument: 1,
          side: String(frame["side"]),
          positionSide: frame["positionSide"],
          cumQty: "0",
          cumCash: "0",
          leaves: String(frame["qty"]),
          status: "new",
          limit: "0",
        });
      } else if (frame["type"] === "placeTrigger") {
        wsSock.triggerServerJson({
          ...makeReportHeader(2),
          type: "triggerAccepted",
          reqRef: String(frame["reqId"]),
          reqSession: 1,
          triggerId: "801",
          clOrdId: String(frame["clOrdId"]),
          instrument: 1,
          side: String(frame["side"]),
          positionSide: frame["positionSide"],
          qty: String(frame["qty"]),
          source: "mark",
          op: String(frame["op"]),
          level: String(frame["level"]),
          ordType: "market",
          price: "0",
          tif: "",
          reduceOnly: true,
          oco: "0",
        });
      }
    });

    const wsTrading = new WsTrading(ws, { startReqId: 1n, startClOrdId: 200n });
    const wsCloseAll = await wsTrading.closeAllPositions([longLeg, shortLeg], [PERP_META]);
    expect(wsCloseAll.sent).toHaveLength(2);
    expect(wsCloseAll.sent.map((s) => s.ticket.positionSide)).toEqual(["long", "short"]);

    const wsTpSl = await wsTrading.placeTpSl({
      instrument: 1,
      positionLots: 10n,
      positionSide: "long",
      slLevel: 9000n,
    });
    expect(wsTpSl.placed).toHaveLength(1);

    const wsOrders = sock.sent.filter((f) => f["type"] === "newOrder");
    expect(wsOrders.map((f) => f["positionSide"])).toEqual(["long", "short"]);
    const wsTrigs = sock.sent.filter((f) => f["type"] === "placeTrigger");
    expect(wsTrigs[0]?.["positionSide"]).toBe("long");

    await ws.close();
  });
});
