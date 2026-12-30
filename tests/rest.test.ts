// SPDX-License-Identifier: MIT

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  ApiError,
  ProtocolError,
  ReasonCode,
  RestClient,
  XYNTHEX_SERVER_VERSION,
  positionModeRejectReason,
  reasonCodeName,
} from "../src/index.js";

interface CapturedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string | undefined;
}

function createMockFetch(
  responder: (
    url: string,
    headers: Record<string, string>,
    method: string,
    body: string | undefined,
  ) => { status: number; body: string },
): { fetch: typeof globalThis.fetch; requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = [];
  const fetchFn: typeof globalThis.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : undefined;
    const rawHeaders = init?.headers;
    const headers: Record<string, string> = {};
    if (rawHeaders !== undefined && !(rawHeaders instanceof Headers) && !Array.isArray(rawHeaders)) {
      for (const [k, v] of Object.entries(rawHeaders)) {
        if (v !== undefined) {
          headers[k] = v;
        }
      }
    }
    requests.push({ method, url, headers, body });
    const res = responder(url, headers, method, body);
    return Promise.resolve(
      new Response(res.body, {
        status: res.status,
        headers: { "Content-Type": "application/json" },
      }),
    );
  };
  return { fetch: fetchFn, requests };
}

describe("RestClient", () => {
  it("calls public endpoints without Authorization header", async () => {
    const mock = createMockFetch((url) => {
      if (url.endsWith("/auth/config")) {
        return {
          status: 200,
          body: JSON.stringify({
            apiOrigin: "",
            fixEndpoint: "xynthex.quantstratum.com:9878",
            googleEnabled: true,
            guestEnabled: true,
            sbeMdEndpoint: "xynthex.quantstratum.com:9880",
            sbeOeEndpoint: "xynthex.quantstratum.com:9879",
          }),
        };
      }
      if (url.endsWith("/api/v1/status")) {
        return {
          status: 200,
          body: JSON.stringify({ runId: "run-1", phase: "running", sealed: false }),
        };
      }
      return {
        status: 200,
        body: JSON.stringify({ openapi: "3.1.0" }),
      };
    });

    const client = new RestClient({
      baseUrl: "https://xynthex.quantstratum.com/api/v1/",
      token: "secret-token",
      fetch: mock.fetch,
    });

    const cfg = await client.authConfig();
    expect(cfg.fixEndpoint).toBe("xynthex.quantstratum.com:9878");
    const status = await client.status();
    expect(status.runId).toBe("run-1");
    const spec = await client.openapi();
    expect(spec["openapi"]).toBe("3.1.0");

    expect(mock.requests).toHaveLength(3);
    for (const req of mock.requests) {
      expect(req.headers["Authorization"]).toBeUndefined();
    }
  });

  it("sends Bearer auth and encodes query parameters for all authenticated routes", async () => {
    const mock = createMockFetch(() => ({ status: 200, body: "{}" }));
    const client = new RestClient({
      baseUrl: "https://example.test",
      token: "tok.sig",
      fetch: mock.fetch,
    });

    await client.run();
    await client.instruments("active");
    await client.instrument(7);
    await client.reference();
    await client.marks();
    await client.funding(7);
    await client.book(7);
    await client.trades(7, { limit: 50 });
    await client.candles("XYZ-USDC", { tf: "1m", from: 1000n, to: 2000n, limit: 10, segment: "live" });
    await client.index({ tf: "5m", from: "100", limit: 25 });
    await client.triggers();
    await client.equity();

    expect(mock.requests.map((r) => r.url)).toEqual([
      "https://example.test/api/v1/run",
      "https://example.test/api/v1/instruments?status=active",
      "https://example.test/api/v1/instruments/7",
      "https://example.test/api/v1/reference",
      "https://example.test/api/v1/marks",
      "https://example.test/api/v1/funding/7",
      "https://example.test/api/v1/book/7",
      "https://example.test/api/v1/trades/7?limit=50",
      "https://example.test/api/v1/candles/XYZ-USDC?tf=1m&from=1000&to=2000&limit=10&segment=live",
      "https://example.test/api/v1/index?tf=5m&from=100&limit=25",
      "https://example.test/api/v1/triggers",
      "https://example.test/api/v1/equity",
    ]);

    for (const req of mock.requests) {
      expect(req.headers["Authorization"]).toBe("Bearer tok.sig");
    }
  });

  it("throws ApiError with parsed reason on non-2xx responses", async () => {
    const mock = createMockFetch(() => ({
      status: 404,
      body: JSON.stringify({ reason: "UnknownInstrument:999" }),
    }));
    const client = new RestClient({ baseUrl: "https://example.test", fetch: mock.fetch });

    await expect(client.instrument(999)).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof ApiError &&
        err.status === 404 &&
        err.reason === "UnknownInstrument:999" &&
        err.path === "/api/v1/instruments/999"
      );
    });
  });

  it("throws ProtocolError on invalid JSON 200 responses", async () => {
    const mock = createMockFetch(() => ({ status: 200, body: "not-json" }));
    const client = new RestClient({ baseUrl: "https://example.test", fetch: mock.fetch });
    await expect(client.status()).rejects.toBeInstanceOf(ProtocolError);
  });

  it("maps all 37 unified S1 reason codes", () => {
    expect(XYNTHEX_SERVER_VERSION).toBe("1.2.83");
    expect(reasonCodeName(ReasonCode.UnknownInstrument)).toBe("UnknownInstrument");
    expect(reasonCodeName(ReasonCode.InsufficientCollateral)).toBe("InsufficientCollateral");
    expect(reasonCodeName(ReasonCode.ReduceOnly)).toBe("ReduceOnly");
    expect(reasonCodeName(ReasonCode.PostOnlyWouldCross)).toBe("PostOnlyWouldCross");
    expect(reasonCodeName(ReasonCode.ReduceOnlyWouldIncrease)).toBe("ReduceOnlyWouldIncrease");
    expect(ReasonCode.UnknownPosition).toBe(34);
    expect(reasonCodeName(ReasonCode.UnknownPosition)).toBe("UnknownPosition");
    expect(ReasonCode.PositionSide).toBe(35);
    expect(reasonCodeName(ReasonCode.PositionSide)).toBe("PositionSide");
    expect(ReasonCode.InvalidDisplayQty).toBe(36);
    expect(reasonCodeName(ReasonCode.InvalidDisplayQty)).toBe("InvalidDisplayQty");
    expect(reasonCodeName(37)).toBeUndefined();
  });

  it("supports v1.1.4 REST order entry, trigger, fill, and session endpoints", async () => {
    const mock = createMockFetch((url, _headers, method) => {
      if (method === "POST" && url.endsWith("/api/v1/orders")) {
        return {
          status: 202,
          body: JSON.stringify({
            outcome: "pending",
            clOrdId: "1001",
            reports: [],
          }),
        };
      }
      if (method === "DELETE" && url.includes("/api/v1/orders?")) {
        return {
          status: 200,
          body: JSON.stringify({
            outcome: "accepted",
            orders: 3,
            triggersCancelled: 1,
            reports: [],
          }),
        };
      }
      if (method === "GET" && url.endsWith("/api/v1/orders")) {
        return {
          status: 200,
          body: JSON.stringify({
            orders: [
              {
                orderId: "9001",
                clOrdId: "1001",
                session: 4,
                instrument: 1,
                side: "buy",
                price: "10000",
                leaves: "10",
                cumQty: "0",
                status: "new",
              },
            ],
          }),
        };
      }
      if (method === "GET" && url.includes("/api/v1/fills")) {
        return {
          status: 200,
          body: JSON.stringify({ fills: [], through: "10", latest: "10", oldest: "1" }),
        };
      }
      if (url.endsWith("/api/v1/session")) {
        return {
          status: 200,
          body: JSON.stringify({ session: 4, cod: "on", closed: method === "DELETE" }),
        };
      }
      return {
        status: 200,
        body: JSON.stringify({ outcome: "accepted", reports: [] }),
      };
    });

    const client = new RestClient({
      baseUrl: "https://example.test",
      token: "tok.v114",
      fetch: mock.fetch,
    });

    const open = await client.orders();
    expect(open.orders).toHaveLength(1);
    expect(open.orders[0]?.orderId).toBe("9001");

    const placed = await client.placeOrder({
      clOrdId: 1001n,
      instrument: 1,
      side: "buy",
      qty: 10n,
      ordType: "limit",
      price: 10000n,
      tif: "gtc",
      postOnly: true,
    });
    expect(placed.outcome).toBe("pending");

    const mass = await client.massCancelOrders({ instrument: 1, side: "buy", triggers: true });
    expect(mass.orders).toBe(3);
    expect(mass.triggersCancelled).toBe(1);

    await client.orderById(9001n);
    await client.replaceOrderById(9001n, { price: 10100n, qty: 12n });
    await client.cancelOrderById(9001n);
    await client.orderByClientId(1001n);
    await client.replaceOrderByClientId(1001n, { price: 10200n, qty: 15n });
    await client.cancelOrderByClientId(1001n);
    await client.placeTrigger({
      clOrdId: 2001n,
      instrument: 1,
      side: "sell",
      qty: 5n,
      source: "mark",
      op: "atOrBelow",
      level: 9500n,
      ordType: "market",
      reduceOnly: true,
      oco: 77n,
    });
    await client.cancelTrigger(2001n);
    const fills = await client.fills({ from: 1n, limit: 50 });
    expect(fills.through).toBe("10");
    const sess = await client.session();
    expect(sess.session).toBe(4);
    const closed = await client.closeSession();
    expect(closed.closed).toBe(true);

    expect(mock.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET https://example.test/api/v1/orders",
      "POST https://example.test/api/v1/orders",
      "DELETE https://example.test/api/v1/orders?instrument=1&side=buy&triggers=true",
      "GET https://example.test/api/v1/orders/9001",
      "PUT https://example.test/api/v1/orders/9001",
      "DELETE https://example.test/api/v1/orders/9001",
      "GET https://example.test/api/v1/client-orders/1001",
      "PUT https://example.test/api/v1/client-orders/1001",
      "DELETE https://example.test/api/v1/client-orders/1001",
      "POST https://example.test/api/v1/triggers",
      "DELETE https://example.test/api/v1/triggers/2001",
      "GET https://example.test/api/v1/fills?from=1&limit=50",
      "GET https://example.test/api/v1/session",
      "DELETE https://example.test/api/v1/session",
    ]);

    const placeBody = JSON.parse(mock.requests[1]?.body ?? "{}") as Record<string, unknown>;
    expect(placeBody).toEqual({
      clOrdId: "1001",
      instrument: 1,
      side: "buy",
      qty: "10",
      ordType: "limit",
      price: "10000",
      tif: "gtc",
      postOnly: true,
    });
    expect("reduceOnly" in placeBody).toBe(false);
    expect(mock.requests[1]?.headers["Content-Type"]).toBe("application/json");

    const trigBody = JSON.parse(mock.requests[9]?.body ?? "{}") as Record<string, unknown>;
    expect(trigBody).toEqual({
      clOrdId: "2001",
      instrument: 1,
      side: "sell",
      qty: "5",
      source: "mark",
      op: "atOrBelow",
      level: "9500",
      ordType: "market",
      reduceOnly: true,
      oco: "77",
    });
  });

  it("surfaces 403 MissingScope, 422 PostOnlyWouldCross, and 429 RateLimited in ApiError", async () => {
    const responses = [
      { status: 403, body: JSON.stringify({ reason: "MissingScope" }) },
      { status: 422, body: JSON.stringify({ outcome: "rejected", reason: "PostOnlyWouldCross", reports: [] }) },
      { status: 429, body: JSON.stringify({ reason: "RateLimited" }) },
    ];
    let idx = 0;
    const mock = createMockFetch(() => {
      const next = responses[idx] ?? { status: 500, body: "{}" };
      idx += 1;
      return next;
    });
    const client = new RestClient({ baseUrl: "https://example.test", token: "t", fetch: mock.fetch });

    await expect(client.orders()).rejects.toSatisfy(
      (e: unknown) => e instanceof ApiError && e.status === 403 && e.reason === "MissingScope",
    );
    await expect(
      client.placeOrder({
        clOrdId: 1n,
        instrument: 1,
        side: "buy",
        qty: 1n,
        ordType: "limit",
        price: 100n,
        postOnly: true,
      }),
    ).rejects.toSatisfy(
      (e: unknown) => e instanceof ApiError && e.status === 422 && e.reason === "PostOnlyWouldCross",
    );
    await expect(client.session()).rejects.toSatisfy(
      (e: unknown) => e instanceof ApiError && e.status === 429 && e.reason === "RateLimited",
    );
  });

  it("types live reference.index and book.levels bid/ask wire shapes", async () => {
    const mock = createMockFetch((url) => {
      if (url.endsWith("/api/v1/reference")) {
        return {
          status: 200,
          body: JSON.stringify({
            feedSeq: "10",
            releaseT: "100",
            reference: {
              type: "refSnapshot",
              feedSeq: "10",
              releaseT: "100",
              refSeq: "5",
              index: { eventT: "99", value: "1004.5", stale: false },
              forwards: [],
              fixings: [],
            },
            settlements: [],
          }),
        };
      }
      return {
        status: 200,
        body: JSON.stringify({
          feedSeq: "11",
          releaseT: "101",
          book: {
            type: "bookSnapshot",
            feedSeq: "11",
            releaseT: "101",
            instrument: 0,
            instSeq: "3",
            part: 0,
            lastPart: true,
            levels: [
              { side: "bid", price: "100400", qty: "50" },
              { side: "ask", price: "100410", qty: "40" },
            ],
          },
        }),
      };
    });
    const client = new RestClient({ baseUrl: "https://example.test", fetch: mock.fetch });
    const ref = await client.reference();
    expect(ref.reference.index?.value).toBe("1004.5");
    expect(ref.reference.index?.stale).toBe(false);

    const book = await client.book(0);
    expect(book.book.levels[0]?.side).toBe("bid");
    expect(book.book.levels[1]?.side).toBe("ask");
  });

  it("supports v1.2.1 account, positions, position, and fills adl endpoints", async () => {
    const positionFixture = {
      positionId: "acc42:inst7",
      instrument: 7,
      lots: "-15",
      basis: "-1500000",
      realised: "25000",
      fees: "-1200",
      funding: "300",
      entryPrice: "100.00",
      mark: "99.50",
      upnl: "7500",
      im: "50000",
      mm: "25000",
      greeks: {
        forward: "100.25",
        iv: "0.42",
        unit: { delta: "0.5", gamma: "0.02", vega: "12.5", theta: "-3.1" },
        position: { delta: "-7.5", gamma: "-0.30", vega: "-187.5", theta: "46.5" },
      },
    };

    const mock = createMockFetch((url) => {
      if (url.endsWith("/api/v1/account")) {
        return {
          status: 200,
          body: JSON.stringify({
            seq: "900",
            t: "1800000000000000000",
            positionCount: 2,
            collateral: {
              seq: "899",
              t: "1799999999000000000",
              cash: "10000000",
              xyz: "500",
              equity: "10007500",
              collateral: "10000000",
              im: "50000",
              mm: "25000",
            },
            liquidation: {
              state: "ended",
              outcome: "recovered",
              seq: "850",
              t: "1799999900000000000",
            },
            settled: [
              {
                seq: "800",
                t: "1799999000000000000",
                instrument: 3,
                lots: "10",
                price: "101.25",
                cash: "12500",
              },
            ],
          }),
        };
      }
      if (url.includes("/api/v1/positions/")) {
        return {
          status: 200,
          body: JSON.stringify({
            seq: "902",
            t: "1800000002000000000",
            position: positionFixture,
          }),
        };
      }
      if (url.includes("/api/v1/positions")) {
        return {
          status: 200,
          body: JSON.stringify({
            seq: "901",
            t: "1800000001000000000",
            positions: [positionFixture],
            next: "cursor-2",
            missing: ["acc42:inst99"],
            greeks: [
              {
                underlying: "XYZ",
                delta: "-7.5",
                gamma: "-0.30",
                vega: "-187.5",
                theta: "46.5",
              },
            ],
          }),
        };
      }
      return {
        status: 200,
        body: JSON.stringify({ fills: [], through: "20", latest: "20" }),
      };
    });

    const client = new RestClient({
      baseUrl: "https://example.test",
      token: "tok.v121",
      fetch: mock.fetch,
    });

    const acct = await client.account();
    expect(acct.positionCount).toBe(2);
    expect(acct.collateral?.equity).toBe("10007500");
    expect(acct.liquidation?.state).toBe("ended");
    expect(acct.liquidation?.outcome).toBe("recovered");
    expect(acct.settled).toHaveLength(1);
    expect(acct.settled[0]?.price).toBe("101.25");

    await client.positions();
    const posList = await client.positions({
      instrument: 7,
      underlying: "XYZ",
      kind: "option",
      positionId: ["acc42:inst7", "acc42:inst99"],
      ids: "acc42:inst7,acc42:inst99",
      limit: 50,
      cursor: "cursor-1",
      includeGreeks: true,
    });
    expect(posList.positions[0]?.greeks?.iv).toBe("0.42");
    expect(posList.next).toBe("cursor-2");
    expect(posList.missing).toEqual(["acc42:inst99"]);
    expect(posList.greeks?.[0]?.underlying).toBe("XYZ");

    const single = await client.position("acc42:inst7");
    expect(single.position.positionId).toBe("acc42:inst7");
    await client.position("acc42/inst7", true);
    await client.position("acc42:inst7", false);

    await client.fills({ from: 5n, limit: 25, adl: true });
    await client.fills({ adl: false });

    expect(mock.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET https://example.test/api/v1/account",
      "GET https://example.test/api/v1/positions",
      "GET https://example.test/api/v1/positions?instrument=7&underlying=XYZ&kind=option&positionId=acc42%3Ainst7&positionId=acc42%3Ainst99&ids=acc42%3Ainst7%2Cacc42%3Ainst99&limit=50&cursor=cursor-1&includeGreeks=true",
      "GET https://example.test/api/v1/positions/acc42%3Ainst7",
      "GET https://example.test/api/v1/positions/acc42%2Finst7?includeGreeks=true",
      "GET https://example.test/api/v1/positions/acc42%3Ainst7?includeGreeks=false",
      "GET https://example.test/api/v1/fills?from=5&limit=25&adl=true",
      "GET https://example.test/api/v1/fills?adl=false",
    ]);
  });

  it("parses ApiError param and detail fields from v1.2.1 JSON error bodies", async () => {
    const responses = [
      {
        status: 400,
        body: JSON.stringify({
          reason: "InvalidParameter",
          param: "limit",
          detail: "limit must be between 1 and 1000",
        }),
      },
      {
        status: 404,
        body: JSON.stringify({
          reason: "UnknownPosition",
          param: "positionId",
          detail: "position does not exist",
        }),
      },
    ];
    let idx = 0;
    const mock = createMockFetch(() => {
      const next = responses[idx] ?? { status: 500, body: "{}" };
      idx += 1;
      return next;
    });
    const client = new RestClient({ baseUrl: "https://example.test", token: "t", fetch: mock.fetch });

    await expect(client.positions({ limit: 5000 })).rejects.toSatisfy(
      (e: unknown) =>
        e instanceof ApiError &&
        e.status === 400 &&
        e.reason === "InvalidParameter" &&
        e.param === "limit" &&
        e.detail === "limit must be between 1 and 1000",
    );

    await expect(client.position("missing-pos")).rejects.toSatisfy(
      (e: unknown) =>
        e instanceof ApiError &&
        e.status === 404 &&
        e.reason === "UnknownPosition" &&
        e.param === "positionId" &&
        e.detail === "position does not exist",
    );
  });

  it("supports v1.2.12 runs, symbol orders, fills runId, instruments runId, account previousRun, settled atRunStart, and status history.accountDropped", async () => {
    const mock = createMockFetch((url, _headers, method) => {
      if (method === "GET" && url.includes("/api/v1/runs")) {
        return {
          status: 200,
          body: JSON.stringify({
            runs: [
              {
                runId: "run-2",
                status: "running",
                startWall: "1776000000000000000",
                endWall: null,
                startT: "1800000000000000000",
                endT: null,
              },
              {
                runId: "run-1",
                status: "ended",
                startWall: "1775000000000000000",
                endWall: "1775500000000000000",
                startT: "1799000000000000000",
                endT: "1799500000000000000",
              },
            ],
            next: "1775000000000000000",
          }),
        };
      }
      if (method === "POST" && url.endsWith("/api/v1/orders")) {
        return {
          status: 200,
          body: JSON.stringify({
            outcome: "accepted",
            orderId: "9901",
            clOrdId: "5001",
            reports: [],
          }),
        };
      }
      if (method === "GET" && url.includes("/api/v1/instruments")) {
        return {
          status: 200,
          body: JSON.stringify({
            runId: "run-2",
            defSeq: "10",
            instruments: [],
            feedSeq: "20",
            releaseT: "1800000000000000000",
          }),
        };
      }
      if (method === "GET" && url.includes("/api/v1/fills")) {
        if (url.includes("runId=missing-run")) {
          return {
            status: 404,
            body: JSON.stringify({ reason: "UnknownRun" }),
          };
        }
        return {
          status: 200,
          body: JSON.stringify({
            runId: "run-1",
            fills: [],
            through: "40",
            latest: "40",
            oldest: "1",
          }),
        };
      }
      if (method === "GET" && url.endsWith("/api/v1/account")) {
        return {
          status: 200,
          body: JSON.stringify({
            seq: "910",
            t: "1800000000000000000",
            positionCount: 0,
            collateral: null,
            liquidation: null,
            settled: [
              {
                seq: "905",
                t: "1800000000000000000",
                instrument: 0,
                lots: "5",
                price: "102.50",
                cash: "12500",
                atRunStart: "XYZ-20270107-1000-C",
              },
            ],
            previousRun: {
              runId: "run-1",
              realised: "50000",
              fees: "-1500",
              funding: "250",
            },
          }),
        };
      }
      if (method === "GET" && url.endsWith("/api/v1/status")) {
        return {
          status: 200,
          body: JSON.stringify({
            runId: "run-2",
            phase: "live",
            sealed: false,
            history: {
              state: "ok",
              written: "1000",
              dropped: "0",
              skipped: "0",
              restartStreak: "0",
              failed: null,
              accountDropped: "3",
            },
          }),
        };
      }
      return { status: 200, body: "{}" };
    });

    const client = new RestClient({
      baseUrl: "https://example.test",
      token: "tok.v1212",
      fetch: mock.fetch,
    });

    const runsDefault = await client.runs();
    expect(runsDefault.runs).toHaveLength(2);
    expect(runsDefault.runs[0]?.status).toBe("running");
    expect(runsDefault.runs[0]?.endWall).toBeNull();
    expect(runsDefault.next).toBe("1775000000000000000");

    await client.runs({ before: 1775000000000000000n, limit: 25 });

    await client.placeOrder({
      clOrdId: 5001n,
      symbol: "XYZ-PERP",
      side: "buy",
      qty: 10n,
      ordType: "limit",
      price: 10000n,
      tif: "gtc",
    });

    const insts = await client.instruments("active");
    expect(insts.runId).toBe("run-2");

    const fills = await client.fills({ from: 1n, limit: 50, adl: false, runId: "run-1" });
    expect(fills.runId).toBe("run-1");

    await expect(client.fills({ runId: "missing-run" })).rejects.toSatisfy(
      (e: unknown) => e instanceof ApiError && e.status === 404 && e.reason === "UnknownRun",
    );

    const acct = await client.account();
    expect(acct.previousRun).toEqual({
      runId: "run-1",
      realised: "50000",
      fees: "-1500",
      funding: "250",
    });
    expect(acct.settled[0]?.atRunStart).toBe("XYZ-20270107-1000-C");

    const status = await client.status();
    expect(status.history?.state).toBe("ok");
    expect(status.history?.accountDropped).toBe("3");

    expect(mock.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET https://example.test/api/v1/runs",
      "GET https://example.test/api/v1/runs?before=1775000000000000000&limit=25",
      "POST https://example.test/api/v1/orders",
      "GET https://example.test/api/v1/instruments?status=active",
      "GET https://example.test/api/v1/fills?from=1&limit=50&adl=false&runId=run-1",
      "GET https://example.test/api/v1/fills?runId=missing-run",
      "GET https://example.test/api/v1/account",
      "GET https://example.test/api/v1/status",
    ]);

    const symbolOrderBody = JSON.parse(mock.requests[2]?.body ?? "{}") as Record<string, unknown>;
    expect(symbolOrderBody).toEqual({
      clOrdId: "5001",
      symbol: "XYZ-PERP",
      side: "buy",
      qty: "10",
      ordType: "limit",
      price: "10000",
      tif: "gtc",
    });
    expect("instrument" in symbolOrderBody).toBe(false);
  });

  it("supports v1.2.37 account collateral.closed (ClosedTotals)", async () => {
    const mock = createMockFetch(() => ({
      status: 200,
      body: JSON.stringify({
        seq: "950",
        t: "1800000050000000000",
        positionCount: 1,
        collateral: {
          seq: "950",
          t: "1800000050000000000",
          cash: "10050000",
          xyz: "500",
          equity: "10055000",
          collateral: "10050000",
          im: "20000",
          mm: "10000",
          closed: {
            realised: "75000",
            fees: "-2500",
            funding: "400",
          },
        },
        liquidation: null,
        settled: [],
      }),
    }));

    const client = new RestClient({
      baseUrl: "https://example.test",
      token: "tok.v1237",
      fetch: mock.fetch,
    });

    const acct = await client.account();
    expect(acct.collateral?.closed).toEqual({
      realised: "75000",
      fees: "-2500",
      funding: "400",
    });
  });

  it("extracts text and subCode from reports[0] on 422 BookRefused errors", async () => {
    const responses = [
      {
        status: 422,
        body: JSON.stringify({
          outcome: "rejected",
          reason: "BookRefused",
          reports: [
            {
              type: "orderRejected",
              reason: "BookRefused",
              subCode: 13,
              text: "InsufficientLiquidity",
            },
          ],
        }),
      },
      {
        status: 422,
        body: JSON.stringify({
          outcome: "rejected",
          reason: "BookRefused",
          reports: [
            {
              type: "orderRejected",
              reason: "BookRefused",
              subCode: 12,
              text: "SelfTradePrevention",
            },
          ],
        }),
      },
      {
        status: 404,
        body: JSON.stringify({
          reason: "UnknownInstrument:999",
        }),
      },
    ];
    let idx = 0;
    const mock = createMockFetch(() => {
      const next = responses[idx] ?? { status: 500, body: "{}" };
      idx += 1;
      return next;
    });
    const client = new RestClient({ baseUrl: "https://example.test", token: "t", fetch: mock.fetch });

    await expect(
      client.placeOrder({
        clOrdId: 101n,
        instrument: 1,
        side: "buy",
        qty: 10n,
        ordType: "market",
      }),
    ).rejects.toSatisfy(
      (e: unknown) =>
        e instanceof ApiError &&
        e.status === 422 &&
        e.path === "/api/v1/orders" &&
        e.reason === "BookRefused" &&
        e.text === "InsufficientLiquidity" &&
        e.subCode === 13 &&
        e.message === "rest status 422 for /api/v1/orders: BookRefused (InsufficientLiquidity)",
    );

    await expect(
      client.placeOrder({
        clOrdId: 102n,
        instrument: 1,
        side: "sell",
        qty: 5n,
        ordType: "limit",
        price: 10000n,
        tif: "gtc",
      }),
    ).rejects.toSatisfy(
      (e: unknown) =>
        e instanceof ApiError &&
        e.status === 422 &&
        e.path === "/api/v1/orders" &&
        e.reason === "BookRefused" &&
        e.text === "SelfTradePrevention" &&
        e.subCode === 12 &&
        e.message === "rest status 422 for /api/v1/orders: BookRefused (SelfTradePrevention)",
    );

    await expect(client.instrument(999)).rejects.toSatisfy(
      (e: unknown) =>
        e instanceof ApiError &&
        e.status === 404 &&
        e.path === "/api/v1/instruments/999" &&
        e.reason === "UnknownInstrument:999" &&
        e.text === undefined &&
        e.subCode === undefined &&
        e.message === "rest status 404 for /api/v1/instruments/999: UnknownInstrument:999",
    );
  });

  it("supports hedge mode position-mode routes, 409 reject reasons, and positionSide fields (#27)", async () => {
    let mode: "oneWay" | "hedge" = "oneWay";
    let conflictReason: string | undefined;

    const mock = createMockFetch((url, _headers, method, body) => {
      if (method === "GET" && url.endsWith("/api/v1/account/position-mode")) {
        return { status: 200, body: JSON.stringify({ mode }) };
      }
      if (method === "PUT" && url.endsWith("/api/v1/account/position-mode")) {
        if (conflictReason !== undefined) {
          return { status: 409, body: JSON.stringify({ reason: conflictReason }) };
        }
        const parsed = JSON.parse(body ?? "{}") as { mode: "oneWay" | "hedge" };
        mode = parsed.mode;
        return { status: 200, body: JSON.stringify({ mode }) };
      }
      if (method === "POST" && url.endsWith("/api/v1/orders")) {
        return {
          status: 200,
          body: JSON.stringify({
            outcome: "accepted",
            orderId: "7001",
            clOrdId: "501",
            positionSide: "short",
            status: "filled",
            reports: [],
          }),
        };
      }
      if (method === "POST" && url.endsWith("/api/v1/triggers")) {
        return {
          status: 200,
          body: JSON.stringify({
            outcome: "accepted",
            triggerId: "8001",
            clOrdId: "502",
            positionSide: "long",
            reports: [],
          }),
        };
      }
      if (method === "GET" && url.endsWith("/api/v1/account")) {
        return {
          status: 200,
          body: JSON.stringify({
            seq: "100",
            t: "1800000000000000000",
            positionMode: mode,
            positionCount: 2,
            collateral: null,
            liquidation: null,
            settled: [
              {
                seq: "99",
                t: "1800000000000000000",
                instrument: 4,
                positionSide: "long",
                lots: "2",
                price: "100.00",
                cash: "5000",
              },
            ],
          }),
        };
      }
      return { status: 404, body: JSON.stringify({ reason: "NotFound" }) };
    });

    const client = new RestClient({ baseUrl: "https://example.test", token: "tok", fetch: mock.fetch });

    expect(await client.getPositionMode()).toEqual({ mode: "oneWay" });
    expect(await client.setPositionMode("hedge")).toEqual({ mode: "hedge" });
    expect(await client.getPositionMode()).toEqual({ mode: "hedge" });

    for (const reason of ["OpenPosition", "LiveOrder", "OpenTrigger", "UnknownAccount"] as const) {
      conflictReason = reason;
      let caught: unknown;
      try {
        await client.setPositionMode("oneWay");
      } catch (err: unknown) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ApiError);
      expect(positionModeRejectReason(caught)).toBe(reason);
    }
    conflictReason = undefined;
    expect(positionModeRejectReason(new Error("other"))).toBeUndefined();
    expect(
      positionModeRejectReason(new ApiError("bad", 400, "/api/v1/account/position-mode", "Unsupported")),
    ).toBeUndefined();

    const ord = await client.placeOrder({
      clOrdId: 501n,
      symbol: "XYZ-PERP",
      side: "sell",
      qty: 1n,
      ordType: "market",
      positionSide: "short",
    });
    expect(ord.positionSide).toBe("short");
    const ordReq = mock.requests.find((r) => r.method === "POST" && r.url.endsWith("/api/v1/orders"));
    expect(JSON.parse(ordReq?.body ?? "{}")).toMatchObject({ positionSide: "short" });

    const trig = await client.placeTrigger({
      clOrdId: 502n,
      instrument: 2,
      side: "sell",
      qty: 1n,
      source: "mark",
      op: "atOrBelow",
      level: 9500n,
      ordType: "market",
      reduceOnly: true,
      positionSide: "long",
    });
    expect(trig.positionSide).toBe("long");
    const trigReq = mock.requests.find((r) => r.method === "POST" && r.url.endsWith("/api/v1/triggers"));
    expect(JSON.parse(trigReq?.body ?? "{}")).toMatchObject({ positionSide: "long" });

    const acct = await client.account();
    expect(acct.positionMode).toBe("hedge");
    expect(acct.settled[0]?.positionSide).toBe("long");
  });

  it("supports v1.2.80 marks includeGreeks query and status.arbitrage", async () => {
    const mock = createMockFetch((url) => {
      if (url.endsWith("/api/v1/status")) {
        return {
          status: 200,
          body: JSON.stringify({
            runId: "run-1280",
            phase: "live",
            sealed: false,
            arbitrage: {
              started: "142",
              executed: "138",
            },
          }),
        };
      }
      if (url.endsWith("/api/v1/marks?includeGreeks=true")) {
        return {
          status: 200,
          body: JSON.stringify({
            marks: [
              {
                instrument: 2,
                instSeq: "10",
                value: "100.00",
                openInterest: "50",
                status: "Active",
              },
              {
                instrument: 42,
                instSeq: "10",
                value: "15.96",
                openInterest: "7",
                status: "Active",
                greeks: {
                  forward: "100",
                  iv: "0.80000000001",
                  delta: "0.579259709439",
                  gamma: "0.009776067349",
                  vega: "0.195521346988",
                  theta: "-0.085707987721",
                },
              },
              {
                instrument: 43,
                instSeq: "10",
                value: "0",
                openInterest: "7",
                status: "Active",
                greeks: {
                  forward: "100",
                  delta: "0",
                  gamma: "0",
                  vega: "0",
                  theta: "0",
                },
              },
            ],
            feedSeq: "10",
            releaseT: "10000",
          }),
        };
      }
      if (url.endsWith("/api/v1/marks")) {
        return {
          status: 200,
          body: JSON.stringify({
            marks: [
              {
                instrument: 42,
                instSeq: "10",
                value: "15.96",
                openInterest: "7",
                status: "Active",
              },
            ],
            feedSeq: "10",
            releaseT: "10000",
          }),
        };
      }
      return { status: 404, body: JSON.stringify({ reason: "NotFound" }) };
    });

    const client = new RestClient({ baseUrl: "https://example.test", token: "tok", fetch: mock.fetch });

    const status = await client.status();
    expect(status.arbitrage).toEqual({ started: "142", executed: "138" });

    const plainMarks = await client.marks();
    expect(plainMarks.marks[0]?.greeks).toBeUndefined();

    const offMarks = await client.marks({ includeGreeks: false });
    expect(offMarks.marks[0]?.greeks).toBeUndefined();

    const withGreeks = await client.marks({ includeGreeks: true });
    expect(withGreeks.marks).toHaveLength(3);
    expect(withGreeks.marks[0]?.greeks).toBeUndefined();
    expect(withGreeks.marks[1]?.greeks).toEqual({
      forward: "100",
      iv: "0.80000000001",
      delta: "0.579259709439",
      gamma: "0.009776067349",
      vega: "0.195521346988",
      theta: "-0.085707987721",
    });
    expect(withGreeks.marks[2]?.greeks).toEqual({
      forward: "100",
      delta: "0",
      gamma: "0",
      vega: "0",
      theta: "0",
    });
    expect(withGreeks.marks[2]?.greeks?.iv).toBeUndefined();

    expect(mock.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET https://example.test/api/v1/status",
      "GET https://example.test/api/v1/marks",
      "GET https://example.test/api/v1/marks",
      "GET https://example.test/api/v1/marks?includeGreeks=true",
    ]);
  });

  it("supports v1.2.83 iceberg displayQty and book orders query (#31)", async () => {
    const mock = createMockFetch((url, _headers, method) => {
      if (method === "POST" && url.endsWith("/api/v1/orders")) {
        return {
          status: 200,
          body: JSON.stringify({
            outcome: "accepted",
            orderId: "5001",
            clOrdId: "13",
            status: "new",
            cumQty: "0",
            leaves: "10",
            reports: [
              {
                type: "orderAccepted",
                acctSeq: "1",
                seq: "120",
                index: 0,
                t: "1806048000000000000",
                session: 3,
                replayed: false,
                orderId: "5001",
                clOrdId: "13",
                instrument: 42,
                side: "buy",
                cumQty: "0",
                cumCash: "0",
                leaves: "10",
                status: "new",
                reqRef: "1",
                reqSession: 3,
                limit: "3001",
                displayQty: "2",
              },
            ],
          }),
        };
      }
      if (method === "GET" && url.endsWith("/api/v1/orders")) {
        return {
          status: 200,
          body: JSON.stringify({
            orders: [
              {
                orderId: "5001",
                clOrdId: "13",
                session: 3,
                instrument: 42,
                side: "buy",
                displayQty: "2",
                price: "3001",
                leaves: "6",
                cumQty: "4",
                status: "partiallyFilled",
              },
            ],
          }),
        };
      }
      if (method === "GET" && url.includes("/api/v1/book/42")) {
        const withOrders = url.includes("orders=true");
        return {
          status: 200,
          body: JSON.stringify({
            book: {
              type: "bookSnapshot",
              feedSeq: "100",
              releaseT: "1806048000000000000",
              instrument: 42,
              instSeq: "5",
              part: 0,
              lastPart: true,
              levels: [
                {
                  side: "bid",
                  price: "3001",
                  qty: "5",
                  ...(withOrders
                    ? {
                        orders: [
                          { orderId: "5001", qty: "2" },
                          { orderId: "5002", qty: "3" },
                        ],
                      }
                    : {}),
                },
              ],
            },
            feedSeq: "100",
            releaseT: "1806048000000000000",
          }),
        };
      }
      return { status: 404, body: JSON.stringify({ reason: "NotFound" }) };
    });

    const client = new RestClient({ baseUrl: "https://example.test", token: "tok", fetch: mock.fetch });

    // Plain order omits displayQty
    await client.placeOrder({
      clOrdId: 12n,
      instrument: 42,
      side: "buy",
      qty: 10n,
      ordType: "limit",
      price: 3001n,
      tif: "gtc",
    });
    expect(JSON.parse(mock.requests[0]?.body ?? "{}")).not.toHaveProperty("displayQty");

    // Iceberg order sends displayQty as U64 string and decodes displayQty on report
    const placed = await client.placeOrder({
      clOrdId: 13n,
      instrument: 42,
      side: "buy",
      qty: 10n,
      ordType: "limit",
      price: 3001n,
      tif: "gtc",
      displayQty: 2n,
    });
    expect(JSON.parse(mock.requests[1]?.body ?? "{}")).toMatchObject({ displayQty: "2" });
    const firstReport = placed.reports[0];
    expect(firstReport?.type).toBe("orderAccepted");
    if (firstReport?.type === "orderAccepted") {
      expect(firstReport.displayQty).toBe("2");
    }

    // Open orders include displayQty
    const open = await client.orders();
    expect(open.orders[0]?.displayQty).toBe("2");

    // Book queries: default and orders: false omit ?orders; orders: true appends ?orders=true
    const plainBook = await client.book(42);
    expect(plainBook.book.levels[0]?.orders).toBeUndefined();
    const offBook = await client.book(42, { orders: false });
    expect(offBook.book.levels[0]?.orders).toBeUndefined();
    const l3Book = await client.book(42, { orders: true });
    expect(l3Book.book.levels[0]?.orders).toEqual([
      { orderId: "5001", qty: "2" },
      { orderId: "5002", qty: "3" },
    ]);

    expect(mock.requests.slice(3).map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET https://example.test/api/v1/book/42",
      "GET https://example.test/api/v1/book/42",
      "GET https://example.test/api/v1/book/42?orders=true",
    ]);
  });

  it("exposes ApiError.retryAfter for whole-second Retry-After headers on HTTP 429 responses (#33)", async () => {
    let nextResponse: {
      status: number;
      body: string;
      headers?: Record<string, string>;
    } = { status: 200, body: "{}" };

    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      req.resume();
      req.on("end", () => {
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          ...nextResponse.headers,
        };
        res.writeHead(nextResponse.status, headers);
        res.end(nextResponse.body);
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        resolve();
      });
    });

    try {
      const addr = server.address() as AddressInfo;
      const client = new RestClient({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        token: "tok.retry",
      });

      // 429 with Retry-After: 7 on a read request
      nextResponse = {
        status: 429,
        body: JSON.stringify({ reason: "RateLimited" }),
        headers: { "Retry-After": "7" },
      };
      await expect(client.orders()).rejects.toSatisfy(
        (e: unknown) =>
          e instanceof ApiError &&
          e.status === 429 &&
          e.reason === "RateLimited" &&
          e.retryAfter === 7,
      );

      // 429 with Retry-After: 7 on an order write request (placeOrder)
      nextResponse = {
        status: 429,
        body: JSON.stringify({ reason: "RateLimited" }),
        headers: { "Retry-After": "7" },
      };
      await expect(
        client.placeOrder({
          clOrdId: 3001n,
          instrument: 1,
          side: "buy",
          qty: 1n,
          ordType: "limit",
          price: 10000n,
          tif: "gtc",
        }),
      ).rejects.toSatisfy(
        (e: unknown) =>
          e instanceof ApiError &&
          e.status === 429 &&
          e.path === "/api/v1/orders" &&
          e.reason === "RateLimited" &&
          e.retryAfter === 7,
      );

      // 429 with Retry-After: 0 and non-JSON body
      nextResponse = {
        status: 429,
        body: "Too Many Requests",
        headers: { "Content-Type": "text/plain", "Retry-After": " 0 " },
      };
      await expect(client.status()).rejects.toSatisfy(
        (e: unknown) => e instanceof ApiError && e.status === 429 && e.retryAfter === 0,
      );

      // 429 without Retry-After
      nextResponse = {
        status: 429,
        body: JSON.stringify({ reason: "RateLimited" }),
      };
      await expect(client.orders()).rejects.toSatisfy(
        (e: unknown) => e instanceof ApiError && e.status === 429 && e.retryAfter === undefined,
      );

      // 429 with non-integer Retry-After values (HTTP-date, float, negative, non-numeric)
      for (const badHeader of [
        "Wed, 21 Oct 2026 07:28:00 GMT",
        "1.5",
        "-3",
        "soon",
        "",
      ]) {
        nextResponse = {
          status: 429,
          body: JSON.stringify({ reason: "RateLimited" }),
          headers: { "Retry-After": badHeader },
        };
        await expect(client.orders()).rejects.toSatisfy(
          (e: unknown) => e instanceof ApiError && e.status === 429 && e.retryAfter === undefined,
        );
      }

      // Non-429 error statuses ignore Retry-After
      nextResponse = {
        status: 503,
        body: JSON.stringify({ reason: "IngressFull:hub" }),
        headers: { "Retry-After": "7" },
      };
      await expect(client.orders()).rejects.toSatisfy(
        (e: unknown) => e instanceof ApiError && e.status === 503 && e.retryAfter === undefined,
      );

      nextResponse = {
        status: 400,
        body: JSON.stringify({ reason: "InvalidParameter" }),
        headers: { "Retry-After": "7" },
      };
      await expect(client.orders()).rejects.toSatisfy(
        (e: unknown) => e instanceof ApiError && e.status === 400 && e.retryAfter === undefined,
      );
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err !== undefined) {
            reject(err);
          } else {
            resolve();
          }
        });
      });
    }
  });

  it("preserves JSON error field and non-JSON body text on ApiError when reason is absent (#35)", async () => {
    let nextResponse: {
      status: number;
      body: string;
      headers?: Record<string, string>;
    } = { status: 200, body: "{}" };

    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      req.resume();
      req.on("end", () => {
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          ...nextResponse.headers,
        };
        res.writeHead(nextResponse.status, headers);
        res.end(nextResponse.body);
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        resolve();
      });
    });

    try {
      const addr = server.address() as AddressInfo;
      const client = new RestClient({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        token: "tok.errbody",
      });

      // 502 with JSON {"error":"gateway unavailable"} (no reason)
      nextResponse = {
        status: 502,
        body: JSON.stringify({ error: "gateway unavailable" }),
      };
      await expect(client.book(6)).rejects.toSatisfy(
        (e: unknown) =>
          e instanceof ApiError &&
          e.status === 502 &&
          e.path === "/api/v1/book/6" &&
          e.reason === undefined &&
          e.text === "gateway unavailable" &&
          e.message === "rest status 502 for /api/v1/book/6: gateway unavailable",
      );

      // 502 with plain-text body (non-JSON)
      nextResponse = {
        status: 502,
        body: "  upstream down\n",
        headers: { "Content-Type": "text/plain" },
      };
      await expect(client.book(6)).rejects.toSatisfy(
        (e: unknown) =>
          e instanceof ApiError &&
          e.status === 502 &&
          e.path === "/api/v1/book/6" &&
          e.reason === undefined &&
          e.text === "upstream down" &&
          e.message === "rest status 502 for /api/v1/book/6: upstream down",
      );

      // 502 with oversized HTML/plain-text body is truncated to 512 chars + "..."
      const longBody = `<html>${"x".repeat(600)}</html>`;
      nextResponse = {
        status: 502,
        body: longBody,
        headers: { "Content-Type": "text/html" },
      };
      await expect(client.book(6)).rejects.toSatisfy(
        (e: unknown) =>
          e instanceof ApiError &&
          e.status === 502 &&
          e.reason === undefined &&
          e.text === `${longBody.slice(0, 512)}...` &&
          e.message === `rest status 502 for /api/v1/book/6: ${longBody.slice(0, 512)}...`,
      );

      // 422 with reason keeps exact existing behavior unchanged
      nextResponse = {
        status: 422,
        body: JSON.stringify({ reason: "UnknownInstrument" }),
      };
      await expect(
        client.placeOrder({
          clOrdId: 4001n,
          instrument: 999,
          side: "buy",
          qty: 1n,
          ordType: "limit",
          price: 10000n,
          tif: "gtc",
        }),
      ).rejects.toSatisfy(
        (e: unknown) =>
          e instanceof ApiError &&
          e.status === 422 &&
          e.path === "/api/v1/orders" &&
          e.reason === "UnknownInstrument" &&
          e.text === undefined &&
          e.message === "rest status 422 for /api/v1/orders: UnknownInstrument",
      );
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err !== undefined) {
            reject(err);
          } else {
            resolve();
          }
        });
      });
    }
  });
});
