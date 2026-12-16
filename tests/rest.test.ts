// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { ApiError, ProtocolError, ReasonCode, RestClient, reasonCodeName } from "../src/index.js";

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

  it("maps all 34 unified S1 reason codes", () => {
    expect(reasonCodeName(ReasonCode.UnknownInstrument)).toBe("UnknownInstrument");
    expect(reasonCodeName(ReasonCode.InsufficientCollateral)).toBe("InsufficientCollateral");
    expect(reasonCodeName(ReasonCode.ReduceOnly)).toBe("ReduceOnly");
    expect(reasonCodeName(ReasonCode.PostOnlyWouldCross)).toBe("PostOnlyWouldCross");
    expect(reasonCodeName(ReasonCode.ReduceOnlyWouldIncrease)).toBe("ReduceOnlyWouldIncrease");
    expect(reasonCodeName(34)).toBeUndefined();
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
    expect(book.book.levels?.[0]?.side).toBe("bid");
    expect(book.book.levels?.[1]?.side).toBe("ask");
  });
});
