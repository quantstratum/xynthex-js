// SPDX-License-Identifier: MIT

import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import {
  AuthClient,
  AuthError,
  MAX_DEPOSIT_QUANTA,
  ProtocolError,
  bootstrapGuest,
  type CreatedApiKey,
  type PublicConfig,
  type UserView,
} from "../src/index.js";

interface CapturedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string | undefined;
}

interface MockResponse {
  readonly status: number;
  readonly body: string;
  readonly headers?: Record<string, string>;
}

function createMockFetch(
  responder: (
    url: string,
    headers: Record<string, string>,
    method: string,
    body: string | undefined,
  ) => MockResponse,
): { fetch: typeof globalThis.fetch; requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = [];
  const fetchFn: typeof globalThis.fetch = (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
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
    const resHeaders = new Headers({ "Content-Type": "application/json", ...res.headers });
    return Promise.resolve(
      new Response(res.body, {
        status: res.status,
        headers: resHeaders,
      }),
    );
  };
  return { fetch: fetchFn, requests };
}

const SAMPLE_GUEST_USER: UserView = {
  id: "usr-guest-1",
  accountId: 100042,
  senderCompId: "ACC100042",
  kind: "guest",
  email: null,
  displayName: "Guest 100042",
  role: "retail",
  cancelOnDisconnect: true,
  isAdmin: false,
  expiresAt: 1767000000,
};

const SAMPLE_CREATED_KEY: CreatedApiKey = {
  key: {
    id: "key-abc-123",
    user_id: "usr-guest-1",
    label: "bot-1",
    prefix: "xyn_eyJ",
    suffix: "9zQ1",
    role: "retail",
    scopes: ["trade", "account"],
    expires_at: 1767000000,
    revoked_at: null,
    created_at: 1766913600,
  },
  token: "xyn_SUPER_SECRET_API_KEY_TOKEN_9zQ1",
  senderCompId: "ACC100042",
  endpoints: {
    api_origin: "https://xynthex.quantstratum.com",
    fix_endpoint: "xynthex.quantstratum.com:9878",
    sbe_oe_endpoint: "xynthex.quantstratum.com:9879",
    sbe_md_endpoint: "xynthex.quantstratum.com:9880",
  },
  capped: true,
};

describe("AuthClient", () => {
  it("calls public endpoints without Authorization or Cookie headers", async () => {
    const publicConfig: PublicConfig = {
      googleEnabled: true,
      guestEnabled: true,
      apiOrigin: "",
      fixEndpoint: "xynthex.quantstratum.com:9878",
      sbeOeEndpoint: "xynthex.quantstratum.com:9879",
      sbeMdEndpoint: "xynthex.quantstratum.com:9880",
    };

    const mock = createMockFetch((url) => {
      if (url.endsWith("/auth/health")) {
        return { status: 200, body: JSON.stringify({ status: "ok" }) };
      }
      if (url.endsWith("/auth/config")) {
        return { status: 200, body: JSON.stringify(publicConfig) };
      }
      return { status: 200, body: JSON.stringify({ openapi: "3.1.0", info: { version: "1.2.60" } }) };
    });

    const client = new AuthClient({
      baseUrl: "https://xynthex.quantstratum.com/auth/",
      apiKey: "xyn_should_not_be_sent_on_public",
      sessionCookie: "sess_should_not_be_sent_on_public",
      fetch: mock.fetch,
    });

    const health = await client.health();
    expect(health.status).toBe("ok");

    const cfg = await client.config();
    expect(cfg.googleEnabled).toBe(true);
    expect(cfg.guestEnabled).toBe(true);
    expect(cfg.fixEndpoint).toBe("xynthex.quantstratum.com:9878");

    const spec = await client.openapi();
    expect(spec["openapi"]).toBe("3.1.0");

    expect(mock.requests).toHaveLength(3);
    for (const req of mock.requests) {
      expect(req.headers["Authorization"]).toBeUndefined();
      expect(req.headers["Cookie"]).toBeUndefined();
    }
  });

  it("captures xynthex_session on createGuest, refreshes on gatewayToken, and clears on logout", async () => {
    const mock = createMockFetch((url, _headers, method) => {
      if (method === "POST" && url.endsWith("/auth/guest")) {
        return {
          status: 201,
          body: JSON.stringify(SAMPLE_GUEST_USER),
          headers: {
            "Set-Cookie": "xynthex_session=sess_initial_123; HttpOnly; SameSite=Lax; Path=/; Secure",
          },
        };
      }
      if (method === "GET" && url.endsWith("/auth/me")) {
        return { status: 200, body: JSON.stringify(SAMPLE_GUEST_USER) };
      }
      if (method === "POST" && url.endsWith("/auth/gateway-token")) {
        return {
          status: 200,
          body: JSON.stringify({
            token: "xyn_SHORT_LIVED_GATEWAY_TOKEN_SECRET",
            accountId: 100042,
            senderCompId: "ACC100042",
            expiresAt: 1766914500,
          }),
          headers: {
            "Set-Cookie": "xynthex_session=sess_refreshed_456; HttpOnly; Max-Age=86400; Path=/",
          },
        };
      }
      if (method === "POST" && url.endsWith("/auth/logout")) {
        return {
          status: 200,
          body: JSON.stringify({ ok: true }),
          headers: {
            "Set-Cookie": "xynthex_session=; HttpOnly; Max-Age=0; Path=/",
          },
        };
      }
      return { status: 404, body: JSON.stringify({ error: "not found" }) };
    });

    const client = new AuthClient({ fetch: mock.fetch });
    expect(client.hasSession()).toBe(false);

    const guest = await client.createGuest();
    expect(guest.accountId).toBe(100042);
    expect(guest.senderCompId).toBe("ACC100042");
    expect(guest.kind).toBe("guest");
    expect(guest.cancelOnDisconnect).toBe(true);
    expect(client.hasSession()).toBe(true);

    await client.me();
    expect(mock.requests[1]?.headers["Cookie"]).toBe("xynthex_session=sess_initial_123");

    const gt = await client.gatewayToken();
    expect(gt.accountId).toBe(100042);
    expect(gt.senderCompId).toBe("ACC100042");
    expect(gt.expiresAt).toBe(1766914500);
    expect(gt.token).toBe("xyn_SHORT_LIVED_GATEWAY_TOKEN_SECRET");
    expect(mock.requests[2]?.headers["Cookie"]).toBe("xynthex_session=sess_initial_123");
    expect(mock.requests[2]?.headers["Authorization"]).toBeUndefined();

    // Subsequent call uses the refreshed session cookie
    await client.me();
    expect(mock.requests[3]?.headers["Cookie"]).toBe("xynthex_session=sess_refreshed_456");

    const out = await client.logout();
    expect(out.ok).toBe(true);
    expect(mock.requests[4]?.headers["Cookie"]).toBe("xynthex_session=sess_refreshed_456");
    expect(client.hasSession()).toBe(false);

    // Subsequent call sends no cookie
    await client.me();
    expect(mock.requests[5]?.headers["Cookie"]).toBeUndefined();
  });

  it("authenticates account routes with Bearer API key and omits Bearer on gatewayToken", async () => {
    const mock = createMockFetch((url, _headers, method) => {
      if (method === "GET" && url.endsWith("/auth/me")) {
        return { status: 200, body: JSON.stringify(SAMPLE_GUEST_USER) };
      }
      if (method === "POST" && url.endsWith("/auth/gateway-token")) {
        return { status: 401, body: JSON.stringify({ error: "not signed in" }) };
      }
      return { status: 404, body: JSON.stringify({ error: "not found" }) };
    });

    const client = new AuthClient({
      apiKey: "xyn_account_scoped_key",
      fetch: mock.fetch,
    });

    const me = await client.me();
    expect(me.id).toBe("usr-guest-1");
    expect(mock.requests[0]?.headers["Authorization"]).toBe("Bearer xyn_account_scoped_key");
    expect(mock.requests[0]?.headers["Cookie"]).toBeUndefined();

    await expect(client.gatewayToken()).rejects.toMatchObject({
      name: "AuthError",
      status: 401,
      message: "not signed in",
    });
    expect(mock.requests[1]?.headers["Authorization"]).toBeUndefined();
  });

  it("sends strict snake_case body on updateAccount and omits unset fields", async () => {
    const updatedUser: UserView = {
      ...SAMPLE_GUEST_USER,
      role: "market_maker",
      cancelOnDisconnect: false,
    };
    const mock = createMockFetch(() => ({
      status: 200,
      body: JSON.stringify(updatedUser),
    }));

    const client = new AuthClient({ apiKey: "xyn_key", fetch: mock.fetch });
    const res1 = await client.updateAccount({ role: "market_maker" });
    expect(res1.role).toBe("market_maker");
    expect(mock.requests[0]?.method).toBe("PATCH");
    expect(mock.requests[0]?.headers["Content-Type"]).toBe("application/json");
    expect(mock.requests[0]?.body).toBe('{"role":"market_maker"}');

    await client.updateAccount({ cancel_on_disconnect: false });
    expect(mock.requests[1]?.body).toBe('{"cancel_on_disconnect":false}');

    await client.updateAccount({ role: "market_maker", cancel_on_disconnect: false });
    expect(mock.requests[2]?.body).toBe('{"role":"market_maker","cancel_on_disconnect":false}');
  });

  it("serializes deposit bigint directly as raw JSON integers without number conversion and validates bounds", async () => {
    const mock = createMockFetch((_url, _headers, _method, body) => {
      if (body === '{"cash":1000000000000000}') {
        return {
          status: 200,
          body: '{"accepted":true,"accountId":100042,"cash":1000000000000000,"base":0}',
        };
      }
      return {
        status: 200,
        body: '{"accepted":true,"accountId":100042,"cash":500000,"base":250000}',
      };
    });

    const client = new AuthClient({ apiKey: "xyn_key", fetch: mock.fetch });

    const maxRes = await client.deposit({ cash: MAX_DEPOSIT_QUANTA });
    expect(mock.requests[0]?.body).toBe('{"cash":1000000000000000}');
    expect(mock.requests[0]?.headers["Content-Type"]).toBe("application/json");
    expect(maxRes).toEqual({
      accepted: true,
      accountId: 100042,
      cash: 1_000_000_000_000_000n,
      base: 0n,
    });

    const bothRes = await client.deposit({ cash: 500_000n, base: 250_000n });
    expect(mock.requests[1]?.body).toBe('{"cash":500000,"base":250000}');
    expect(bothRes.cash).toBe(500_000n);
    expect(bothRes.base).toBe(250_000n);

    // Client-side validation rejects invalid amounts before sending any HTTP request
    await expect(client.deposit({})).rejects.toBeInstanceOf(AuthError);
    await expect(client.deposit({ cash: 0n, base: 0n })).rejects.toBeInstanceOf(AuthError);
    await expect(client.deposit({ cash: -1n })).rejects.toBeInstanceOf(AuthError);
    await expect(client.deposit({ base: -5n })).rejects.toBeInstanceOf(AuthError);
    await expect(client.deposit({ cash: MAX_DEPOSIT_QUANTA + 1n })).rejects.toBeInstanceOf(
      AuthError,
    );
    await expect(client.deposit({ base: MAX_DEPOSIT_QUANTA + 1n })).rejects.toBeInstanceOf(
      AuthError,
    );
    expect(mock.requests).toHaveLength(2);
  });

  it("preserves snake_case on listApiKeys and mixed casing + capped on createApiKey", async () => {
    const mock = createMockFetch((url, _headers, method) => {
      if (method === "GET" && url.endsWith("/auth/api-keys")) {
        return {
          status: 200,
          body: JSON.stringify({ keys: [SAMPLE_CREATED_KEY.key] }),
        };
      }
      if (method === "POST" && url.endsWith("/auth/api-keys")) {
        return {
          status: 201,
          body: JSON.stringify(SAMPLE_CREATED_KEY),
        };
      }
      return { status: 404, body: JSON.stringify({ error: "not found" }) };
    });

    const client = new AuthClient({ apiKey: "xyn_key", fetch: mock.fetch });

    const list = await client.listApiKeys();
    expect(list.keys).toHaveLength(1);
    const rec = list.keys[0];
    expect(rec?.user_id).toBe("usr-guest-1");
    expect(rec?.expires_at).toBe(1767000000);
    expect(rec?.revoked_at).toBeNull();
    expect(rec?.created_at).toBe(1766913600);
    expect(rec?.scopes).toEqual(["trade", "account"]);

    const created = await client.createApiKey({
      label: "bot-1",
      role: "retail",
      ttl_days: 365,
      scopes: ["trade", "account"],
    });
    expect(mock.requests[1]?.body).toBe(
      '{"label":"bot-1","role":"retail","ttl_days":365,"scopes":["trade","account"]}',
    );
    expect(created.capped).toBe(true);
    expect(created.senderCompId).toBe("ACC100042");
    expect(created.key.user_id).toBe("usr-guest-1");
    expect(created.endpoints.fix_endpoint).toBe("xynthex.quantstratum.com:9878");
    expect(created.endpoints.sbe_oe_endpoint).toBe("xynthex.quantstratum.com:9879");
    expect(created.endpoints.sbe_md_endpoint).toBe("xynthex.quantstratum.com:9880");
    expect(created.token).toBe("xyn_SUPER_SECRET_API_KEY_TOKEN_9zQ1");
  });

  it("handles revokeApiKey with and without allow_self and surfaces 409 self-revoke", async () => {
    const mock = createMockFetch((url) => {
      if (url.includes("allow_self=true")) {
        return { status: 200, body: JSON.stringify({ revoked: true }) };
      }
      return {
        status: 409,
        body: JSON.stringify({
          error: "this request is authenticated with that key; pass allow_self=true to revoke it",
        }),
      };
    });

    const client = new AuthClient({ apiKey: "xyn_key", fetch: mock.fetch });

    await expect(client.revokeApiKey("key-abc-123")).rejects.toMatchObject({
      name: "AuthError",
      status: 409,
      message: "this request is authenticated with that key; pass allow_self=true to revoke it",
    });
    expect(mock.requests[0]?.url).toBe(
      "https://xynthex.quantstratum.com/auth/api-keys/key-abc-123",
    );

    const revoked = await client.revokeApiKey("key-abc-123", true);
    expect(revoked.revoked).toBe(true);
    expect(mock.requests[1]?.url).toBe(
      "https://xynthex.quantstratum.com/auth/api-keys/key-abc-123?allow_self=true",
    );
  });

  it("parses 403, 429 Retry-After, non-JSON 502/503 HTML, and invalid 200 JSON cleanly", async () => {
    let call = 0;
    const mock = createMockFetch(() => {
      call += 1;
      if (call === 1) {
        return {
          status: 403,
          body: JSON.stringify({ error: "api key lacks the account scope" }),
        };
      }
      if (call === 2) {
        return {
          status: 429,
          body: JSON.stringify({ error: "rate limited" }),
          headers: { "Retry-After": "42" },
        };
      }
      if (call === 3) {
        return {
          status: 502,
          body: "<html><head><title>502 Bad Gateway</title></head><body>nginx</body></html>",
          headers: { "Content-Type": "text/html" },
        };
      }
      if (call === 4) {
        return {
          status: 503,
          body: "Service Unavailable during deploy",
          headers: { "Content-Type": "text/plain" },
        };
      }
      return {
        status: 200,
        body: "not-valid-json",
      };
    });

    const client = new AuthClient({ apiKey: "xyn_trade_only", fetch: mock.fetch });

    await expect(client.me()).rejects.toMatchObject({
      name: "AuthError",
      status: 403,
      message: "api key lacks the account scope",
    });

    let rateErr: unknown;
    try {
      await client.me();
    } catch (err: unknown) {
      rateErr = err;
    }
    expect(rateErr).toBeInstanceOf(AuthError);
    if (rateErr instanceof AuthError) {
      expect(rateErr.status).toBe(429);
      expect(rateErr.retryAfter).toBe(42);
      expect(rateErr.message).toBe("rate limited");
    }

    let err502: unknown;
    try {
      await client.me();
    } catch (err: unknown) {
      err502 = err;
    }
    expect(err502).toBeInstanceOf(AuthError);
    if (err502 instanceof AuthError) {
      expect(err502.status).toBe(502);
      expect(err502.message).toContain("502 Bad Gateway");
    }

    let err503: unknown;
    try {
      await client.me();
    } catch (err: unknown) {
      err503 = err;
    }
    expect(err503).toBeInstanceOf(AuthError);
    if (err503 instanceof AuthError) {
      expect(err503.status).toBe(503);
      expect(err503.message).toContain("Service Unavailable during deploy");
    }

    await expect(client.health()).rejects.toBeInstanceOf(ProtocolError);
  });

  it("redacts secrets in util.inspect and toString on AuthClient, CreatedApiKey, GatewayToken, and GuestSession", async () => {
    const secretApiKey = "xyn_SECRET_BEARER_KEY_DO_NOT_LEAK";
    const secretCookie = "sess_SECRET_COOKIE_DO_NOT_LEAK";
    const secretGateway = "xyn_SECRET_GATEWAY_TOKEN_DO_NOT_LEAK";

    const mock = createMockFetch((url, _headers, method) => {
      if (method === "POST" && url.endsWith("/auth/guest")) {
        return {
          status: 201,
          body: JSON.stringify(SAMPLE_GUEST_USER),
          headers: { "Set-Cookie": `xynthex_session=${secretCookie}; HttpOnly` },
        };
      }
      if (method === "POST" && url.endsWith("/auth/api-keys")) {
        return { status: 201, body: JSON.stringify(SAMPLE_CREATED_KEY) };
      }
      if (method === "POST" && url.endsWith("/auth/gateway-token")) {
        return {
          status: 200,
          body: JSON.stringify({
            token: secretGateway,
            accountId: 100042,
            senderCompId: "ACC100042",
            expiresAt: 1766914500,
          }),
        };
      }
      return { status: 404, body: JSON.stringify({ error: "not found" }) };
    });

    const client = new AuthClient({
      apiKey: secretApiKey,
      sessionCookie: secretCookie,
      fetch: mock.fetch,
    });

    const inspectedClient = inspect(client);
    const stringClient = client.toString();
    expect(inspectedClient).not.toContain(secretApiKey);
    expect(inspectedClient).not.toContain(secretCookie);
    expect(inspectedClient).toContain("[REDACTED]");
    expect(stringClient).not.toContain(secretApiKey);
    expect(stringClient).not.toContain(secretCookie);

    const created = await client.createApiKey({ label: "bot-1" });
    expect(inspect(created)).not.toContain(SAMPLE_CREATED_KEY.token);
    expect(inspect(created)).toContain("[REDACTED]");
    expect(created.toString()).not.toContain(SAMPLE_CREATED_KEY.token);
    expect(created.toString()).toContain("[REDACTED]");

    const gt = await client.gatewayToken();
    expect(inspect(gt)).not.toContain(secretGateway);
    expect(inspect(gt)).toContain("[REDACTED]");
    expect(gt.toString()).not.toContain(secretGateway);
    expect(gt.toString()).toContain("[REDACTED]");

    const session = await bootstrapGuest({ fetch: mock.fetch });
    expect(inspect(session)).not.toContain(SAMPLE_CREATED_KEY.token);
    expect(inspect(session)).not.toContain(secretCookie);
    expect(inspect(session)).toContain("[REDACTED]");
    expect(session.toString()).not.toContain(SAMPLE_CREATED_KEY.token);
    expect(session.toString()).toContain("[REDACTED]");
  });

  it("bootstrapGuest chains guest creation, account update, deposit, key minting, and wires clients", async () => {
    const updatedUser: UserView = {
      ...SAMPLE_GUEST_USER,
      role: "market_maker",
      cancelOnDisconnect: false,
    };

    const mock = createMockFetch((url, _headers, method) => {
      if (method === "POST" && url.endsWith("/auth/guest")) {
        return {
          status: 201,
          body: JSON.stringify(SAMPLE_GUEST_USER),
          headers: { "Set-Cookie": "xynthex_session=sess_boot_789; HttpOnly" },
        };
      }
      if (method === "PATCH" && url.endsWith("/auth/account")) {
        return { status: 200, body: JSON.stringify(updatedUser) };
      }
      if (method === "POST" && url.endsWith("/auth/deposit")) {
        return {
          status: 200,
          body: '{"accepted":true,"accountId":100042,"cash":50000000000,"base":10000000}',
        };
      }
      if (method === "POST" && url.endsWith("/auth/api-keys")) {
        return { status: 201, body: JSON.stringify(SAMPLE_CREATED_KEY) };
      }
      if (method === "GET" && url.endsWith("/api/v1/account")) {
        return {
          status: 200,
          body: JSON.stringify({
            account: 100042,
            collateral: { cash: "50000000000", xyz: "10000000" },
            positionCount: 0,
            settled: [],
          }),
        };
      }
      if (method === "POST" && url.endsWith("/auth/logout")) {
        return { status: 200, body: JSON.stringify({ ok: true }) };
      }
      return { status: 404, body: JSON.stringify({ error: "not found" }) };
    });

    const session = await bootstrapGuest({
      baseUrl: "https://xynthex.quantstratum.com",
      role: "market_maker",
      cancelOnDisconnect: false,
      cash: 50_000_000_000n,
      base: 10_000_000n,
      label: "integration-bot",
      scopes: ["trade", "account"],
      ttlDays: 1,
      fetch: mock.fetch,
    });

    expect(session.user.role).toBe("market_maker");
    expect(session.user.cancelOnDisconnect).toBe(false);
    expect(session.apiKey.token).toBe(SAMPLE_CREATED_KEY.token);
    expect(session.auth.hasSession()).toBe(true);

    // Verify wire call order and exact payloads
    expect(mock.requests.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
      "POST /auth/guest",
      "PATCH /auth/account",
      "POST /auth/deposit",
      "POST /auth/api-keys",
    ]);
    expect(mock.requests[1]?.body).toBe('{"role":"market_maker","cancel_on_disconnect":false}');
    expect(mock.requests[2]?.body).toBe('{"cash":50000000000,"base":10000000}');
    expect(mock.requests[3]?.body).toBe(
      '{"label":"integration-bot","ttl_days":1,"scopes":["trade","account"]}',
    );

    // Verify wired client options
    expect(session.wsOptions).toEqual({
      url: "wss://xynthex.quantstratum.com/ws",
      token: SAMPLE_CREATED_KEY.token,
    });
    expect(session.fixOptions).toEqual({
      host: "xynthex.quantstratum.com",
      port: 9878,
      accountId: 100042,
      senderCompId: "ACC100042",
      token: SAMPLE_CREATED_KEY.token,
    });
    expect(session.sbeMdOptions).toEqual({
      host: "xynthex.quantstratum.com",
      port: 9880,
      token: SAMPLE_CREATED_KEY.token,
    });
    expect(session.sbeOeOptions).toEqual({
      host: "xynthex.quantstratum.com",
      port: 9879,
      account: 100042,
      secret: SAMPLE_CREATED_KEY.token,
    });

    // Verify wired RestClient uses the minted API key
    await session.rest.account();
    expect(mock.requests[4]?.headers["Authorization"]).toBe(`Bearer ${SAMPLE_CREATED_KEY.token}`);

    // Clean up guest account
    const out = await session.auth.logout();
    expect(out.ok).toBe(true);
    expect(session.auth.hasSession()).toBe(false);
  });
});
