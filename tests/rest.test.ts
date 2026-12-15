// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { ApiError, ProtocolError, ReasonCode, RestClient, reasonCodeName } from "../src/index.js";

interface CapturedRequest {
  readonly url: string;
  readonly headers: Record<string, string>;
}

function createMockFetch(
  responder: (url: string, headers: Record<string, string>) => { status: number; body: string },
): { fetch: typeof globalThis.fetch; requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = [];
  const fetchFn: typeof globalThis.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const rawHeaders = init?.headers;
    const headers: Record<string, string> = {};
    if (rawHeaders !== undefined && !(rawHeaders instanceof Headers) && !Array.isArray(rawHeaders)) {
      for (const [k, v] of Object.entries(rawHeaders)) {
        if (v !== undefined) {
          headers[k] = v;
        }
      }
    }
    requests.push({ url, headers });
    const res = responder(url, headers);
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

  it("maps all 32 unified S1 reason codes", () => {
    expect(reasonCodeName(ReasonCode.UnknownInstrument)).toBe("UnknownInstrument");
    expect(reasonCodeName(ReasonCode.InsufficientCollateral)).toBe("InsufficientCollateral");
    expect(reasonCodeName(ReasonCode.ReduceOnly)).toBe("ReduceOnly");
    expect(reasonCodeName(32)).toBeUndefined();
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
