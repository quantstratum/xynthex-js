// SPDX-License-Identifier: MIT

import { inspect } from "node:util";
import { AuthError, ProtocolError } from "./errors.js";
import { RestClient, type RestClientOptions } from "./rest.js";
import type { FixClientOptions } from "./fix.js";
import type { SbeMdClientOptions } from "./sbe/md.js";
import type { SbeOeClientOptions } from "./sbe/oe.js";
import type { WsClientOptions } from "./ws.js";
import {
  MAX_DEPOSIT_QUANTA,
  type AccountRole,
  type ApiKeyList,
  type CreateApiKeyBody,
  type CreatedApiKey,
  type DepositAccepted,
  type DepositBody,
  type GatewayToken,
  type HealthAnswer,
  type KeyScope,
  type LoggedOut,
  type PublicConfig,
  type Revoked,
  type UpdateAccountBody,
  type UserView,
} from "./types.js";

export const DEFAULT_AUTH_BASE_URL = "https://xynthex.quantstratum.com";
export const SESSION_COOKIE_NAME = "xynthex_session";

const REDACTED = "[REDACTED]";
const MAX_ERROR_SNIPPET_CHARS = 200;

export interface AuthClientOptions {
  /** Base origin without trailing `/auth` (default: `https://xynthex.quantstratum.com`). */
  readonly baseUrl?: string;
  /** API key with `account` scope sent as `Authorization: Bearer <apiKey>`. */
  readonly apiKey?: string;
  /** Pre-existing `xynthex_session` cookie value stored in memory and sent as `Cookie`. */
  readonly sessionCookie?: string;
  /** Optional custom `fetch` implementation (defaults to Node 26 native `globalThis.fetch`). */
  readonly fetch?: typeof globalThis.fetch;
  /** Optional per-request timeout in milliseconds. */
  readonly timeoutMs?: number;
  /** Additional default headers sent on every request. */
  readonly headers?: Readonly<Record<string, string>>;
}

export interface BootstrapGuestOptions {
  /** Base origin (default: `https://xynthex.quantstratum.com`). */
  readonly baseUrl?: string;
  /** Optional initial trading role (`"retail"` or `"market_maker"`). */
  readonly role?: AccountRole;
  /** Optional initial cancel-on-disconnect preference. */
  readonly cancelOnDisconnect?: boolean;
  /** Optional initial test cash deposit in exact `bigint` quanta (`0n..=10^15n`). */
  readonly cash?: bigint;
  /** Optional initial test base (XYZ) deposit in exact `bigint` quanta (`0n..=10^15n`). */
  readonly base?: bigint;
  /** Label for the minted API key (default: `"client-bootstrap"`). */
  readonly label?: string;
  /** Scopes for the minted API key (default: `["trade", "account"]`). */
  readonly scopes?: readonly KeyScope[];
  /** Optional API key lifetime in days. */
  readonly ttlDays?: number;
  /** Optional custom `fetch` implementation forwarded to `AuthClient` and `RestClient`. */
  readonly fetch?: typeof globalThis.fetch;
  /** Optional per-request timeout in milliseconds forwarded to `AuthClient` and `RestClient`. */
  readonly timeoutMs?: number;
}

export interface GuestSession {
  /**
   * Active `AuthClient` holding the guest session cookie.
   * Call `auth.logout()` when done to delete the temporary guest account and revoke its keys.
   */
  readonly auth: AuthClient;
  /** Guest account details (reflecting any `role` or `cancelOnDisconnect` update). */
  readonly user: UserView;
  /** Newly minted API key (token is redacted in `util.inspect` and `toString()`). */
  readonly apiKey: CreatedApiKey;
  /** Ready-to-use `RestClient` authenticated with the minted API key. */
  readonly rest: RestClient;
  /** Ready-to-use `WsClient` options configured with the minted API key and endpoint. */
  readonly wsOptions: WsClientOptions;
  /** Ready-to-use `FixClient` options configured with the minted API key and endpoint. */
  readonly fixOptions: FixClientOptions;
  /** Ready-to-use `SbeMdClient` options configured with the minted API key and endpoint. */
  readonly sbeMdOptions: SbeMdClientOptions;
  /** Ready-to-use `SbeOeClient` options configured with the minted API key and endpoint. */
  readonly sbeOeOptions: SbeOeClientOptions;
  /** Redacted string representation that never exposes tokens or session cookies. */
  toString(): string;
}

type AuthMode = "none" | "session" | "any" | "optionalSession";

function normalizeAuthBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (trimmed.endsWith("/auth")) {
    return trimmed.slice(0, -"/auth".length);
  }
  return trimmed;
}

function normalizeCookieValue(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const prefix = `${SESSION_COOKIE_NAME}=`;
  const value = trimmed.startsWith(prefix) ? trimmed.slice(prefix.length) : trimmed;
  const semi = value.indexOf(";");
  const clean = semi >= 0 ? value.slice(0, semi).trim() : value.trim();
  return clean.length > 0 ? clean : undefined;
}

function getSetCookieHeaders(headers: Headers): string[] {
  if (typeof headers.getSetCookie === "function") {
    return headers.getSetCookie();
  }
  const single = headers.get("set-cookie");
  return single !== null ? [single] : [];
}

function extractSessionCookieFromSetCookies(setCookies: readonly string[]): {
  readonly found: boolean;
  readonly value: string | undefined;
} {
  const prefix = `${SESSION_COOKIE_NAME}=`;
  for (const header of setCookies) {
    const parts = header.split(";").map((part) => part.trim());
    const first = parts[0];
    if (!first?.startsWith(prefix)) {
      continue;
    }
    const rawValue = first.slice(prefix.length).trim();
    const expired = parts.some((part) => {
      const lower = part.toLowerCase();
      return lower === "max-age=0" || lower.startsWith("max-age=-");
    });
    if (expired || rawValue.length === 0) {
      return { found: true, value: undefined };
    }
    return { found: true, value: rawValue };
  }
  return { found: false, value: undefined };
}

function parseRetryAfter(headers: Headers): number | undefined {
  const raw = headers.get("retry-after");
  if (raw === null) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
  }
  const targetMs = Date.parse(trimmed);
  if (!Number.isNaN(targetMs)) {
    return Math.max(0, Math.ceil((targetMs - Date.now()) / 1000));
  }
  return undefined;
}

function extractErrorField(parsed: unknown): string | undefined {
  if (typeof parsed === "object" && parsed !== null && "error" in parsed) {
    const val = (parsed as Record<string, unknown>)["error"];
    if (typeof val === "string" && val.length > 0) {
      return val;
    }
  }
  return undefined;
}

function boundedSnippet(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= MAX_ERROR_SNIPPET_CHARS) {
    return collapsed;
  }
  return `${collapsed.slice(0, MAX_ERROR_SNIPPET_CHARS)}...`;
}

function serializeUpdateAccountBody(body: UpdateAccountBody): string {
  const wire: Record<string, unknown> = {};
  if (body.role !== undefined) {
    wire["role"] = body.role;
  }
  if (body.cancel_on_disconnect !== undefined) {
    wire["cancel_on_disconnect"] = body.cancel_on_disconnect;
  }
  return JSON.stringify(wire);
}

function serializeCreateApiKeyBody(body: CreateApiKeyBody): string {
  const wire: Record<string, unknown> = {
    label: body.label,
  };
  if (body.role !== undefined) {
    wire["role"] = body.role;
  }
  if (body.ttl_days !== undefined) {
    wire["ttl_days"] = body.ttl_days;
  }
  if (body.scopes !== undefined) {
    wire["scopes"] = body.scopes;
  }
  return JSON.stringify(wire);
}

function serializeDepositBody(body: DepositBody): string {
  const cash = body.cash;
  const base = body.base;

  if (cash !== undefined) {
    if (typeof cash !== "bigint") {
      throw new AuthError(400, "deposit cash must be a bigint", { path: "/auth/deposit" });
    }
    if (cash < 0n || cash > MAX_DEPOSIT_QUANTA) {
      throw new AuthError(
        400,
        `deposit cash must be between 0 and ${MAX_DEPOSIT_QUANTA.toString(10)}`,
        { path: "/auth/deposit" },
      );
    }
  }
  if (base !== undefined) {
    if (typeof base !== "bigint") {
      throw new AuthError(400, "deposit base must be a bigint", { path: "/auth/deposit" });
    }
    if (base < 0n || base > MAX_DEPOSIT_QUANTA) {
      throw new AuthError(
        400,
        `deposit base must be between 0 and ${MAX_DEPOSIT_QUANTA.toString(10)}`,
        { path: "/auth/deposit" },
      );
    }
  }

  const effectiveCash = cash ?? 0n;
  const effectiveBase = base ?? 0n;
  if (effectiveCash === 0n && effectiveBase === 0n) {
    throw new AuthError(400, "deposit must be positive: cash or base must be greater than 0", {
      path: "/auth/deposit",
    });
  }

  const parts: string[] = [];
  if (cash !== undefined) {
    parts.push(`"cash":${cash.toString(10)}`);
  }
  if (base !== undefined) {
    parts.push(`"base":${base.toString(10)}`);
  }
  return `{${parts.join(",")}}`;
}

function extractJsonBigIntField(rawJson: string, field: string, path: string): bigint {
  const pattern = new RegExp(`"${field}"\\s*:\\s*(-?\\d+)`);
  const match = pattern.exec(rawJson);
  const digits = match?.[1];
  if (digits === undefined) {
    throw new ProtocolError(`missing integer field "${field}" in response from ${path}`, "auth");
  }
  return BigInt(digits);
}

function parseDepositAccepted(rawJson: string, parsed: unknown, path: string): DepositAccepted {
  if (typeof parsed !== "object" || parsed === null) {
    throw new ProtocolError(`invalid deposit response from ${path}`, "auth");
  }
  const obj = parsed as Record<string, unknown>;
  const accepted = obj["accepted"];
  const accountId = obj["accountId"];
  if (typeof accepted !== "boolean" || typeof accountId !== "number") {
    throw new ProtocolError(`invalid deposit response fields from ${path}`, "auth");
  }
  const cash = extractJsonBigIntField(rawJson, "cash", path);
  const base = extractJsonBigIntField(rawJson, "base", path);
  return {
    accepted,
    accountId,
    cash,
    base,
  };
}

/**
 * Attach non-enumerable `util.inspect.custom` and `toString()` redaction hooks
 * to a {@link CreatedApiKey} so its `token` is never exposed in debug output.
 */
export function redactCreatedApiKey(created: CreatedApiKey): CreatedApiKey {
  const copy: CreatedApiKey = {
    key: created.key,
    token: created.token,
    senderCompId: created.senderCompId,
    endpoints: created.endpoints,
    capped: created.capped,
  };
  const format = (): string =>
    `CreatedApiKey { id: ${JSON.stringify(copy.key.id)}, label: ${JSON.stringify(copy.key.label)}, senderCompId: ${JSON.stringify(copy.senderCompId)}, capped: ${String(copy.capped)}, token: "${REDACTED}" }`;
  Object.defineProperties(copy, {
    [inspect.custom]: {
      value: format,
      enumerable: false,
    },
    toString: {
      value: format,
      enumerable: false,
    },
  });
  return copy;
}

/**
 * Attach non-enumerable `util.inspect.custom` and `toString()` redaction hooks
 * to a {@link GatewayToken} so its `token` is never exposed in debug output.
 */
export function redactGatewayToken(gateway: GatewayToken): GatewayToken {
  const copy: GatewayToken = {
    token: gateway.token,
    accountId: gateway.accountId,
    senderCompId: gateway.senderCompId,
    expiresAt: gateway.expiresAt,
  };
  const format = (): string =>
    `GatewayToken { accountId: ${copy.accountId}, senderCompId: ${JSON.stringify(copy.senderCompId)}, expiresAt: ${copy.expiresAt}, token: "${REDACTED}" }`;
  Object.defineProperties(copy, {
    [inspect.custom]: {
      value: format,
      enumerable: false,
    },
    toString: {
      value: format,
      enumerable: false,
    },
  });
  return copy;
}

function parseHostPort(
  endpoint: string,
  defaultHost: string,
  defaultPort: number,
): { readonly host: string; readonly port: number } {
  const trimmed = endpoint.trim();
  if (trimmed.length === 0) {
    return { host: defaultHost, port: defaultPort };
  }
  const colon = trimmed.lastIndexOf(":");
  if (colon <= 0 || colon === trimmed.length - 1) {
    return { host: trimmed, port: defaultPort };
  }
  const host = trimmed.slice(0, colon);
  const port = Number.parseInt(trimmed.slice(colon + 1), 10);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    return { host: defaultHost, port: defaultPort };
  }
  return { host, port };
}

function originToWsUrl(origin: string): string {
  const clean = origin.replace(/\/+$/, "");
  if (clean.startsWith("https://")) {
    return `wss://${clean.slice("https://".length)}/ws`;
  }
  if (clean.startsWith("http://")) {
    return `ws://${clean.slice("http://".length)}/ws`;
  }
  return `${clean}/ws`;
}

/**
 * Zero-dependency client for the Xynthex account and API key routes (`/auth/*`).
 *
 * Supports two authentication modes:
 * - **Session cookie mode**: captures the `HttpOnly` `xynthex_session` cookie
 *   from `createGuest()` (and refreshes it on `gatewayToken()`), storing it in
 *   memory only and sending `Cookie: xynthex_session=...`.
 * - **API key mode**: sends `Authorization: Bearer <apiKey>` for an API key
 *   with the `account` scope (supports `me`, `updateAccount`, `deposit`,
 *   `listApiKeys`, `createApiKey`, and `revokeApiKey`; `gatewayToken` is
 *   session-only).
 */
export class AuthClient {
  private readonly origin: string;
  private readonly apiKey: string | undefined;
  private sessionCookieValue: string | undefined;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly timeoutMs: number | undefined;
  private readonly defaultHeaders: Readonly<Record<string, string>>;

  public constructor(options: AuthClientOptions = {}) {
    this.origin = normalizeAuthBaseUrl(options.baseUrl ?? DEFAULT_AUTH_BASE_URL);
    this.apiKey =
      options.apiKey !== undefined && options.apiKey.length > 0 ? options.apiKey : undefined;
    this.sessionCookieValue = normalizeCookieValue(options.sessionCookie);
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs;
    this.defaultHeaders = options.headers ?? {};
  }

  /**
   * Returns `true` when this client currently holds an in-memory `xynthex_session` cookie.
   */
  public hasSession(): boolean {
    return this.sessionCookieValue !== undefined && this.sessionCookieValue.length > 0;
  }

  /**
   * Redacted string representation that never exposes API keys or session cookies.
   */
  public toString(): string {
    const authDesc =
      this.apiKey !== undefined && this.hasSession()
        ? `apiKey(${REDACTED}), session(${REDACTED})`
        : this.apiKey !== undefined
          ? `apiKey(${REDACTED})`
          : this.hasSession()
            ? `session(${REDACTED})`
            : "none";
    return `AuthClient { baseUrl: ${JSON.stringify(this.origin)}, auth: ${authDesc} }`;
  }

  /**
   * Custom Node.js `util.inspect` hook that redacts API keys and session cookies.
   */
  public [inspect.custom](): string {
    return this.toString();
  }

  /**
   * Liveness check (`GET /auth/health`). Public; requires no authentication.
   */
  public async health(): Promise<HealthAnswer> {
    const { parsed } = await this.requestJson("GET", "/auth/health", "none");
    return parsed as HealthAnswer;
  }

  /**
   * Public discovery configuration (`GET /auth/config`). Public; requires no authentication.
   */
  public async config(): Promise<PublicConfig> {
    const { parsed } = await this.requestJson("GET", "/auth/config", "none");
    return parsed as PublicConfig;
  }

  /**
   * Account API OpenAPI 3.1 document (`GET /auth/openapi.json`). Public; requires no authentication.
   */
  public async openapi(): Promise<Record<string, unknown>> {
    const { parsed } = await this.requestJson("GET", "/auth/openapi.json", "none");
    return parsed as Record<string, unknown>;
  }

  /**
   * Create a temporary 24-hour guest account (`POST /auth/guest`) and capture
   * the `xynthex_session` cookie in memory.
   */
  public async createGuest(): Promise<UserView> {
    const { parsed, response } = await this.requestJson("POST", "/auth/guest", "none");
    this.captureSessionCookie(response.headers);
    return parsed as UserView;
  }

  /**
   * End the current session (`POST /auth/logout`) and clear the stored
   * `xynthex_session` cookie.
   *
   * **Warning:** Logging out a guest account permanently deletes the guest
   * account and revokes all of its API keys and tokens.
   */
  public async logout(): Promise<LoggedOut> {
    const { parsed } = await this.requestJson("POST", "/auth/logout", "optionalSession");
    this.sessionCookieValue = undefined;
    return parsed as LoggedOut;
  }

  /**
   * Read the signed-in account (`GET /auth/me`). Requires a session cookie or
   * an API key with the `account` scope.
   */
  public async me(): Promise<UserView> {
    const { parsed } = await this.requestJson("GET", "/auth/me", "any");
    return parsed as UserView;
  }

  /**
   * Update account preferences (`PATCH /auth/account`). Omitted fields remain
   * unchanged. Requires a session cookie or an API key with the `account` scope.
   */
  public async updateAccount(body: UpdateAccountBody): Promise<UserView> {
    const rawBody = serializeUpdateAccountBody(body);
    const { parsed } = await this.requestJson("PATCH", "/auth/account", "any", undefined, rawBody);
    return parsed as UserView;
  }

  /**
   * Deposit test cash and/or base (XYZ) funds in exact `bigint` quanta
   * (`POST /auth/deposit`).
   *
   * Validates `0n <= amount <= 1_000_000_000_000_000n` (`10^15`) and at least
   * one amount `> 0n` before sending, and serializes raw JSON integers without
   * passing through JavaScript `number`.
   */
  public async deposit(body: DepositBody): Promise<DepositAccepted> {
    const rawBody = serializeDepositBody(body);
    const { parsed, text } = await this.requestJson(
      "POST",
      "/auth/deposit",
      "any",
      undefined,
      rawBody,
    );
    return parseDepositAccepted(text, parsed, "/auth/deposit");
  }

  /**
   * List the user's API keys (`GET /auth/api-keys`). Records use `snake_case`
   * wire field names and never contain secret tokens.
   */
  public async listApiKeys(): Promise<ApiKeyList> {
    const { parsed } = await this.requestJson("GET", "/auth/api-keys", "any");
    return parsed as ApiKeyList;
  }

  /**
   * Mint a new Ed25519 API key (`POST /auth/api-keys`).
   *
   * The returned `token` is shown only once and is redacted from `util.inspect`
   * and `toString()`. Check `capped` to see if the server shortened the key's
   * lifetime (above 365 days, past the minting key's expiry, or past a guest
   * account's expiry).
   */
  public async createApiKey(body: CreateApiKeyBody): Promise<CreatedApiKey> {
    const rawBody = serializeCreateApiKeyBody(body);
    const { parsed } = await this.requestJson("POST", "/auth/api-keys", "any", undefined, rawBody);
    return redactCreatedApiKey(parsed as CreatedApiKey);
  }

  /**
   * Revoke an API key by id (`DELETE /auth/api-keys/{id}`).
   *
   * Set `allowSelf` to `true` when revoking the same API key used to
   * authenticate this request; otherwise the server responds with `409`.
   */
  public async revokeApiKey(id: string, allowSelf?: boolean): Promise<Revoked> {
    const params = new URLSearchParams();
    if (allowSelf === true) {
      params.set("allow_self", "true");
    }
    const { parsed } = await this.requestJson(
      "DELETE",
      `/auth/api-keys/${encodeURIComponent(id)}`,
      "any",
      params,
    );
    return parsed as Revoked;
  }

  /**
   * Mint a short-lived (15-minute) gateway bearer token (`POST /auth/gateway-token`).
   *
   * Requires an active session cookie (API keys are not accepted on this route).
   * For guest accounts, refreshes the in-memory `xynthex_session` cookie when a
   * `Set-Cookie` header is returned.
   */
  public async gatewayToken(): Promise<GatewayToken> {
    const { parsed, response } = await this.requestJson("POST", "/auth/gateway-token", "session");
    this.captureSessionCookie(response.headers);
    return redactGatewayToken(parsed as GatewayToken);
  }

  private captureSessionCookie(headers: Headers): void {
    const result = extractSessionCookieFromSetCookies(getSetCookieHeaders(headers));
    if (result.found) {
      this.sessionCookieValue = result.value;
    }
  }

  private async requestJson(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    authMode: AuthMode,
    query?: URLSearchParams,
    rawBody?: string,
  ): Promise<{ readonly parsed: unknown; readonly text: string; readonly response: Response }> {
    const qs = query !== undefined && query.size > 0 ? `?${query.toString()}` : "";
    const fullPath = `${path}${qs}`;
    const url = `${this.origin}${fullPath}`;

    const headers: Record<string, string> = {
      Accept: "application/json",
      ...this.defaultHeaders,
    };
    if (rawBody !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    if (authMode === "any") {
      if (this.apiKey !== undefined) {
        headers["Authorization"] = `Bearer ${this.apiKey}`;
      }
      if (this.sessionCookieValue !== undefined) {
        headers["Cookie"] = `${SESSION_COOKIE_NAME}=${this.sessionCookieValue}`;
      }
    } else if (authMode === "session" || authMode === "optionalSession") {
      if (this.sessionCookieValue !== undefined) {
        headers["Cookie"] = `${SESSION_COOKIE_NAME}=${this.sessionCookieValue}`;
      }
    }

    const init: RequestInit = {
      method,
      headers,
    };
    if (rawBody !== undefined) {
      init.body = rawBody;
    }
    if (this.timeoutMs !== undefined) {
      init.signal = AbortSignal.timeout(this.timeoutMs);
    }

    let response: Response;
    try {
      response = await this.fetchImpl(url, init);
    } catch (err: unknown) {
      throw new AuthError(0, `auth request failed for ${fullPath}`, {
        path: fullPath,
        cause: err,
      });
    }

    const text = await response.text();
    let parsed: unknown = undefined;
    let parseError: unknown = undefined;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text) as unknown;
      } catch (err: unknown) {
        parseError = err;
      }
    }

    if (!response.ok) {
      const retryAfter = parseRetryAfter(response.headers);
      const serverMessage = extractErrorField(parsed);
      if (serverMessage !== undefined) {
        throw new AuthError(response.status, serverMessage, {
          path: fullPath,
          retryAfter,
        });
      }
      const snippet = boundedSnippet(text);
      const msg =
        snippet.length > 0
          ? `auth status ${response.status} for ${fullPath}: ${snippet}`
          : `auth status ${response.status} for ${fullPath}`;
      throw new AuthError(response.status, msg, {
        path: fullPath,
        retryAfter,
        cause: parseError,
      });
    }

    if (parseError !== undefined) {
      throw new ProtocolError(`invalid json response from ${fullPath}`, "auth", {
        cause: parseError,
      });
    }

    return { parsed, text, response };
  }
}

/**
 * Bootstrap a temporary guest session in one call without opening the web app:
 *
 * 1. Creates a temporary guest account (`POST /auth/guest`).
 * 2. Optionally updates `role` and/or `cancel_on_disconnect` (`PATCH /auth/account`).
 * 3. Optionally deposits test `cash` and/or `base` funds (`POST /auth/deposit`).
 * 4. Mints an API key (`POST /auth/api-keys`, default label `"client-bootstrap"`,
 *    default scopes `["trade", "account"]`).
 * 5. Returns `{ auth, user, apiKey, rest, wsOptions, fixOptions, sbeMdOptions, sbeOeOptions }`.
 *
 * Call `await session.auth.logout()` when finished to delete the temporary guest
 * account and revoke its API keys.
 */
export async function bootstrapGuest(options: BootstrapGuestOptions = {}): Promise<GuestSession> {
  const baseUrl = normalizeAuthBaseUrl(options.baseUrl ?? DEFAULT_AUTH_BASE_URL);
  const authOptions: AuthClientOptions = {
    baseUrl,
    ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  };
  const auth = new AuthClient(authOptions);

  let user = await auth.createGuest();

  if (options.role !== undefined || options.cancelOnDisconnect !== undefined) {
    const updateBody: UpdateAccountBody = {
      ...(options.role !== undefined ? { role: options.role } : {}),
      ...(options.cancelOnDisconnect !== undefined
        ? { cancel_on_disconnect: options.cancelOnDisconnect }
        : {}),
    };
    user = await auth.updateAccount(updateBody);
  }

  const wantsDeposit =
    (options.cash !== undefined && options.cash > 0n) ||
    (options.base !== undefined && options.base > 0n);
  if (wantsDeposit) {
    const depositBody: DepositBody = {
      ...(options.cash !== undefined ? { cash: options.cash } : {}),
      ...(options.base !== undefined ? { base: options.base } : {}),
    };
    await auth.deposit(depositBody);
  }

  const createKeyBody: CreateApiKeyBody = {
    label: options.label ?? "client-bootstrap",
    scopes: options.scopes ?? ["trade", "account"],
    ...(options.ttlDays !== undefined ? { ttl_days: options.ttlDays } : {}),
  };
  const apiKey = await auth.createApiKey(createKeyBody);

  const apiOrigin =
    apiKey.endpoints.api_origin.length > 0 ? apiKey.endpoints.api_origin : baseUrl;

  const restOptions: RestClientOptions = {
    baseUrl: apiOrigin,
    token: apiKey.token,
    ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  };
  const rest = new RestClient(restOptions);

  const defaultHost = new URL(baseUrl).hostname;
  const fixAddr = parseHostPort(apiKey.endpoints.fix_endpoint, defaultHost, 9878);
  const sbeMdAddr = parseHostPort(apiKey.endpoints.sbe_md_endpoint, defaultHost, 9880);
  const sbeOeAddr = parseHostPort(apiKey.endpoints.sbe_oe_endpoint, defaultHost, 9879);

  const wsOptions: WsClientOptions = {
    url: originToWsUrl(apiOrigin),
    token: apiKey.token,
  };
  const fixOptions: FixClientOptions = {
    host: fixAddr.host,
    port: fixAddr.port,
    accountId: user.accountId,
    senderCompId: apiKey.senderCompId,
    token: apiKey.token,
  };
  const sbeMdOptions: SbeMdClientOptions = {
    host: sbeMdAddr.host,
    port: sbeMdAddr.port,
    token: apiKey.token,
  };
  const sbeOeOptions: SbeOeClientOptions = {
    host: sbeOeAddr.host,
    port: sbeOeAddr.port,
    account: user.accountId,
    secret: apiKey.token,
  };

  const session: GuestSession = {
    auth,
    user,
    apiKey,
    rest,
    wsOptions,
    fixOptions,
    sbeMdOptions,
    sbeOeOptions,
  };

  const format = (): string =>
    `GuestSession { accountId: ${user.accountId}, senderCompId: ${JSON.stringify(user.senderCompId)}, keyId: ${JSON.stringify(apiKey.key.id)}, token: "${REDACTED}" }`;
  Object.defineProperties(session, {
    [inspect.custom]: {
      value: format,
      enumerable: false,
    },
    toString: {
      value: format,
      enumerable: false,
    },
  });

  return session;
}
