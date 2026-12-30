// SPDX-License-Identifier: MIT

import { ApiError, ProtocolError } from "./errors.js";
import type {
  AccountAnswer,
  AuthConfig,
  BigIntInput,
  BookAnswer,
  BookQuery,
  CandlesAnswer,
  CandlesQuery,
  EquityAnswer,
  FillsAnswer,
  FillsQuery,
  FundingAnswer,
  IndexAnswer,
  IndexQuery,
  InstrumentAnswer,
  InstrumentsAnswer,
  MarksAnswer,
  MarksQuery,
  MassCancelAnswer,
  MassCancelQuery,
  NewOrderBody,
  OrderAnswer,
  OrderView,
  OrdersAnswer,
  PlaceTriggerBody,
  PositionAnswer,
  PositionMode,
  PositionModeBody,
  PositionsAnswer,
  PositionsQuery,
  ReferenceAnswer,
  ReplaceBody,
  RunAnswer,
  RunsAnswer,
  RunsQuery,
  SessionAnswer,
  StatusAnswer,
  TradesAnswer,
  TradesQuery,
  TriggersAnswer,
} from "./types.js";

export const DEFAULT_REST_BASE_URL = "https://xynthex.quantstratum.com";

const MAX_ERROR_BODY_CHARS = 512;

function truncateErrorBody(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (trimmed.length <= MAX_ERROR_BODY_CHARS) {
    return trimmed;
  }
  return `${trimmed.slice(0, MAX_ERROR_BODY_CHARS)}...`;
}

export interface RestClientOptions {
  /** Base origin without trailing `/api/v1` (default: `https://xynthex.quantstratum.com`). */
  readonly baseUrl?: string;
  /** Ed25519 opaque API key or session token sent as `Authorization: Bearer <token>`. */
  readonly token?: string;
  /** Optional custom `fetch` implementation (defaults to Node 26 native `globalThis.fetch`). */
  readonly fetch?: typeof globalThis.fetch;
  /** Optional per-request timeout in milliseconds. */
  readonly timeoutMs?: number;
  /** Additional default headers sent on every request. */
  readonly headers?: Readonly<Record<string, string>>;
}

function toQueryString(value: BigIntInput): string {
  return typeof value === "bigint" ? value.toString(10) : value;
}

function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (trimmed.endsWith("/api/v1")) {
    return trimmed.slice(0, -"/api/v1".length);
  }
  return trimmed;
}

function extractStringField(body: unknown, field: string): string | undefined {
  if (typeof body === "object" && body !== null && field in body) {
    const val = (body as Record<string, unknown>)[field];
    if (typeof val === "string") {
      return val;
    }
  }
  return undefined;
}

function extractNumberField(body: unknown, field: string): number | undefined {
  if (typeof body === "object" && body !== null && field in body) {
    const val = (body as Record<string, unknown>)[field];
    if (typeof val === "number" && Number.isFinite(val)) {
      return val;
    }
  }
  return undefined;
}

function extractFirstReport(body: unknown): unknown {
  if (typeof body === "object" && body !== null && "reports" in body) {
    const reports = (body as Record<string, unknown>)["reports"];
    if (Array.isArray(reports) && reports.length > 0) {
      return reports[0];
    }
  }
  return undefined;
}

function parseRetryAfterSeconds(headers: Headers): number | undefined {
  const raw = headers.get("retry-after");
  if (raw === null) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return undefined;
  }
  const seconds = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(seconds) ? seconds : undefined;
}

function serializeNewOrderBody(body: NewOrderBody): Record<string, unknown> {
  const wire: Record<string, unknown> = {
    clOrdId: toQueryString(body.clOrdId),
    side: body.side,
    qty: toQueryString(body.qty),
    ordType: body.ordType,
  };
  if (body.instrument !== undefined) {
    wire["instrument"] = body.instrument;
  }
  if (body.symbol !== undefined) {
    wire["symbol"] = body.symbol;
  }
  if (body.price !== undefined) {
    wire["price"] = body.price === null ? null : toQueryString(body.price);
  }
  if (body.tif !== undefined) {
    wire["tif"] = body.tif;
  }
  if (body.postOnly !== undefined) {
    wire["postOnly"] = body.postOnly;
  }
  if (body.reduceOnly !== undefined) {
    wire["reduceOnly"] = body.reduceOnly;
  }
  if (body.positionSide !== undefined) {
    wire["positionSide"] = body.positionSide;
  }
  if (body.displayQty !== undefined) {
    wire["displayQty"] = toQueryString(body.displayQty);
  }
  return wire;
}

function serializeReplaceBody(body: ReplaceBody): Record<string, unknown> {
  return {
    price: toQueryString(body.price),
    qty: toQueryString(body.qty),
  };
}

function serializePlaceTriggerBody(body: PlaceTriggerBody): Record<string, unknown> {
  const wire: Record<string, unknown> = {
    clOrdId: toQueryString(body.clOrdId),
    instrument: body.instrument,
    side: body.side,
    qty: toQueryString(body.qty),
    source: body.source,
    op: body.op,
    level: toQueryString(body.level),
    ordType: body.ordType,
  };
  if (body.price !== undefined) {
    wire["price"] = body.price === null ? null : toQueryString(body.price);
  }
  if (body.tif !== undefined) {
    wire["tif"] = body.tif;
  }
  if (body.reduceOnly !== undefined) {
    wire["reduceOnly"] = body.reduceOnly;
  }
  if (body.oco !== undefined) {
    wire["oco"] = body.oco === null ? null : toQueryString(body.oco);
  }
  if (body.positionSide !== undefined) {
    wire["positionSide"] = body.positionSide;
  }
  return wire;
}

/**
 * Zero-dependency REST client for the Xynthex `/api/v1/*` and `/auth/config` endpoints.
 * Uses Node.js 26 native `fetch`.
 */
export class RestClient {
  private readonly origin: string;
  private readonly token: string | undefined;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly timeoutMs: number | undefined;
  private readonly defaultHeaders: Readonly<Record<string, string>>;

  public constructor(options: RestClientOptions = {}) {
    this.origin = normalizeBaseUrl(options.baseUrl ?? DEFAULT_REST_BASE_URL);
    this.token = options.token;
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs;
    this.defaultHeaders = options.headers ?? {};
  }

  /**
   * Public discovery endpoint (`GET /auth/config`).
   */
  public async authConfig(): Promise<AuthConfig> {
    return this.getJson<AuthConfig>("/auth/config", false);
  }

  /**
   * Public exchange status (`GET /api/v1/status`).
   */
  public async status(): Promise<StatusAnswer> {
    return this.getJson<StatusAnswer>("/api/v1/status", false);
  }

  /**
   * Public OpenAPI 3.1.0 specification (`GET /api/v1/openapi.json`).
   */
  public async openapi(): Promise<Record<string, unknown>> {
    return this.getJson<Record<string, unknown>>("/api/v1/openapi.json", false);
  }

  /**
   * Current run metadata and economics (`GET /api/v1/run`).
   */
  public async run(): Promise<RunAnswer> {
    return this.getJson<RunAnswer>("/api/v1/run", true);
  }

  /**
   * List recorded runs (`GET /api/v1/runs`).
   */
  public async runs(query?: RunsQuery): Promise<RunsAnswer> {
    const params = new URLSearchParams();
    if (query?.before !== undefined) {
      params.set("before", toQueryString(query.before));
    }
    if (query?.limit !== undefined) {
      params.set("limit", String(query.limit));
    }
    return this.getJson<RunsAnswer>("/api/v1/runs", true, params);
  }

  /**
   * List instruments (`GET /api/v1/instruments`).
   */
  public async instruments(status?: "active" | "all"): Promise<InstrumentsAnswer> {
    const params = new URLSearchParams();
    if (status !== undefined) {
      params.set("status", status);
    }
    return this.getJson<InstrumentsAnswer>("/api/v1/instruments", true, params);
  }

  /**
   * Single instrument definition (`GET /api/v1/instruments/{id}`).
   */
  public async instrument(id: number): Promise<InstrumentAnswer> {
    return this.getJson<InstrumentAnswer>(`/api/v1/instruments/${encodeURIComponent(String(id))}`, true);
  }

  /**
   * Reference snapshot and settlement prices (`GET /api/v1/reference`).
   */
  public async reference(): Promise<ReferenceAnswer> {
    return this.getJson<ReferenceAnswer>("/api/v1/reference", true);
  }

  /**
   * All instrument marks (`GET /api/v1/marks`).
   * Appends `?includeGreeks=true` only when `options?.includeGreeks === true`.
   */
  public async marks(options?: MarksQuery): Promise<MarksAnswer> {
    const params = new URLSearchParams();
    if (options?.includeGreeks === true) {
      params.set("includeGreeks", "true");
    }
    return this.getJson<MarksAnswer>("/api/v1/marks", true, params);
  }

  /**
   * Latest and predicted funding rate for an instrument (`GET /api/v1/funding/{id}`).
   */
  public async funding(id: number): Promise<FundingAnswer> {
    return this.getJson<FundingAnswer>(`/api/v1/funding/${encodeURIComponent(String(id))}`, true);
  }

  /**
   * Order book snapshot for an instrument (`GET /api/v1/book/{id}`).
   * Appends `?orders=true` only when `options?.orders === true`.
   */
  public async book(id: number, options?: BookQuery): Promise<BookAnswer> {
    const params = new URLSearchParams();
    if (options?.orders === true) {
      params.set("orders", "true");
    }
    return this.getJson<BookAnswer>(
      `/api/v1/book/${encodeURIComponent(String(id))}`,
      true,
      params,
    );
  }

  /**
   * Recent trades for an instrument (`GET /api/v1/trades/{id}`).
   */
  public async trades(id: number, query?: TradesQuery): Promise<TradesAnswer> {
    const params = new URLSearchParams();
    if (query?.limit !== undefined) {
      params.set("limit", String(query.limit));
    }
    return this.getJson<TradesAnswer>(`/api/v1/trades/${encodeURIComponent(String(id))}`, true, params);
  }

  /**
   * OHLCV candles for an instrument key (`GET /api/v1/candles/{key}`).
   */
  public async candles(key: string, query?: CandlesQuery): Promise<CandlesAnswer> {
    const params = new URLSearchParams();
    if (query?.tf !== undefined) {
      params.set("tf", query.tf);
    }
    if (query?.from !== undefined) {
      params.set("from", toQueryString(query.from));
    }
    if (query?.to !== undefined) {
      params.set("to", toQueryString(query.to));
    }
    if (query?.limit !== undefined) {
      params.set("limit", String(query.limit));
    }
    if (query?.segment !== undefined) {
      params.set("segment", query.segment);
    }
    return this.getJson<CandlesAnswer>(`/api/v1/candles/${encodeURIComponent(key)}`, true, params);
  }

  /**
   * Index OHLC bars (`GET /api/v1/index`).
   */
  public async index(query?: IndexQuery): Promise<IndexAnswer> {
    const params = new URLSearchParams();
    if (query?.tf !== undefined) {
      params.set("tf", query.tf);
    }
    if (query?.from !== undefined) {
      params.set("from", toQueryString(query.from));
    }
    if (query?.to !== undefined) {
      params.set("to", toQueryString(query.to));
    }
    if (query?.limit !== undefined) {
      params.set("limit", String(query.limit));
    }
    if (query?.segment !== undefined) {
      params.set("segment", query.segment);
    }
    return this.getJson<IndexAnswer>("/api/v1/index", true, params);
  }

  /**
   * Open triggers for the authenticated account (`GET /api/v1/triggers`).
   */
  public async triggers(): Promise<TriggersAnswer> {
    return this.getJson<TriggersAnswer>("/api/v1/triggers", true);
  }

  /**
   * Equity curve for the authenticated account (`GET /api/v1/equity`).
   */
  public async equity(): Promise<EquityAnswer> {
    return this.getJson<EquityAnswer>("/api/v1/equity", true);
  }

  /**
   * List open orders for the authenticated account (`GET /api/v1/orders`).
   */
  public async orders(): Promise<OrdersAnswer> {
    return this.getJson<OrdersAnswer>("/api/v1/orders", true);
  }

  /**
   * Place a new order (`POST /api/v1/orders`). Accepts HTTP `200` and `202`.
   */
  public async placeOrder(body: NewOrderBody): Promise<OrderAnswer> {
    return this.requestJson<OrderAnswer>(
      "POST",
      "/api/v1/orders",
      true,
      undefined,
      serializeNewOrderBody(body),
    );
  }

  /**
   * Mass-cancel open orders and optionally triggers (`DELETE /api/v1/orders`).
   */
  public async massCancelOrders(opts?: MassCancelQuery): Promise<MassCancelAnswer> {
    const params = new URLSearchParams();
    if (opts?.instrument !== undefined) {
      params.set("instrument", String(opts.instrument));
    }
    if (opts?.side !== undefined) {
      params.set("side", opts.side);
    }
    if (opts?.triggers !== undefined) {
      params.set("triggers", String(opts.triggers));
    }
    return this.requestJson<MassCancelAnswer>("DELETE", "/api/v1/orders", true, params);
  }

  /**
   * Fetch a single order and its reports by exchange `orderId` (`GET /api/v1/orders/{orderId}`).
   */
  public async orderById(orderId: BigIntInput): Promise<OrderView> {
    return this.getJson<OrderView>(
      `/api/v1/orders/${encodeURIComponent(toQueryString(orderId))}`,
      true,
    );
  }

  /**
   * Replace an order's price and quantity by exchange `orderId` (`PUT /api/v1/orders/{orderId}`).
   */
  public async replaceOrderById(orderId: BigIntInput, body: ReplaceBody): Promise<OrderAnswer> {
    return this.requestJson<OrderAnswer>(
      "PUT",
      `/api/v1/orders/${encodeURIComponent(toQueryString(orderId))}`,
      true,
      undefined,
      serializeReplaceBody(body),
    );
  }

  /**
   * Cancel an order by exchange `orderId` (`DELETE /api/v1/orders/{orderId}`).
   */
  public async cancelOrderById(orderId: BigIntInput): Promise<OrderAnswer> {
    return this.requestJson<OrderAnswer>(
      "DELETE",
      `/api/v1/orders/${encodeURIComponent(toQueryString(orderId))}`,
      true,
    );
  }

  /**
   * Fetch a single order and its reports by client `clOrdId` (`GET /api/v1/client-orders/{clOrdId}`).
   */
  public async orderByClientId(clOrdId: BigIntInput): Promise<OrderView> {
    return this.getJson<OrderView>(
      `/api/v1/client-orders/${encodeURIComponent(toQueryString(clOrdId))}`,
      true,
    );
  }

  /**
   * Replace an order's price and quantity by client `clOrdId` (`PUT /api/v1/client-orders/{clOrdId}`).
   */
  public async replaceOrderByClientId(
    clOrdId: BigIntInput,
    body: ReplaceBody,
  ): Promise<OrderAnswer> {
    return this.requestJson<OrderAnswer>(
      "PUT",
      `/api/v1/client-orders/${encodeURIComponent(toQueryString(clOrdId))}`,
      true,
      undefined,
      serializeReplaceBody(body),
    );
  }

  /**
   * Cancel an order by client `clOrdId` (`DELETE /api/v1/client-orders/{clOrdId}`).
   */
  public async cancelOrderByClientId(clOrdId: BigIntInput): Promise<OrderAnswer> {
    return this.requestJson<OrderAnswer>(
      "DELETE",
      `/api/v1/client-orders/${encodeURIComponent(toQueryString(clOrdId))}`,
      true,
    );
  }

  /**
   * Place a conditional trigger order (`POST /api/v1/triggers`).
   */
  public async placeTrigger(body: PlaceTriggerBody): Promise<OrderAnswer> {
    return this.requestJson<OrderAnswer>(
      "POST",
      "/api/v1/triggers",
      true,
      undefined,
      serializePlaceTriggerBody(body),
    );
  }

  /**
   * Cancel a conditional trigger order by `clOrdId` (`DELETE /api/v1/triggers/{clOrdId}`).
   *
   * A trigger can only be cancelled from the same session that placed it.
   * Manually cancelling one leg of an OCO pair does not cancel the other leg.
   */
  public async cancelTrigger(clOrdId: BigIntInput): Promise<OrderAnswer> {
    return this.requestJson<OrderAnswer>(
      "DELETE",
      `/api/v1/triggers/${encodeURIComponent(toQueryString(clOrdId))}`,
      true,
    );
  }

  /**
   * Fetch account fills (`GET /api/v1/fills`).
   */
  public async fills(opts?: FillsQuery): Promise<FillsAnswer> {
    const params = new URLSearchParams();
    if (opts?.from !== undefined) {
      params.set("from", toQueryString(opts.from));
    }
    if (opts?.limit !== undefined) {
      params.set("limit", String(opts.limit));
    }
    if (opts?.adl !== undefined) {
      params.set("adl", String(opts.adl));
    }
    if (opts?.runId !== undefined) {
      params.set("runId", opts.runId);
    }
    return this.getJson<FillsAnswer>("/api/v1/fills", true, params);
  }

  /**
   * Account snapshot: collateral totals, liquidation status, position count, and settled rows (`GET /api/v1/account`).
   */
  public async account(): Promise<AccountAnswer> {
    return this.getJson<AccountAnswer>("/api/v1/account", true);
  }

  /**
   * Read the account's derivative position mode (`GET /api/v1/account/position-mode`).
   */
  public async getPositionMode(): Promise<PositionModeBody> {
    return this.getJson<PositionModeBody>("/api/v1/account/position-mode", true);
  }

  /**
   * Set the account's derivative position mode (`PUT /api/v1/account/position-mode`).
   * Throws an `ApiError` with status `409` (`OpenPosition`, `LiveOrder`, or `OpenTrigger`)
   * when the account holds derivative positions, live orders, or open triggers.
   * Use `positionModeRejectReason(err)` to inspect the typed 409 reason.
   */
  public async setPositionMode(mode: PositionMode): Promise<PositionModeBody> {
    return this.requestJson<PositionModeBody>(
      "PUT",
      "/api/v1/account/position-mode",
      true,
      undefined,
      { mode },
    );
  }

  /**
   * List open positions for the authenticated account (`GET /api/v1/positions`).
   */
  public async positions(query?: PositionsQuery): Promise<PositionsAnswer> {
    const params = new URLSearchParams();
    if (query?.instrument !== undefined) {
      params.set("instrument", String(query.instrument));
    }
    if (query?.underlying !== undefined) {
      params.set("underlying", query.underlying);
    }
    if (query?.kind !== undefined) {
      params.set("kind", query.kind);
    }
    if (query?.positionId !== undefined) {
      for (const id of query.positionId) {
        params.append("positionId", id);
      }
    }
    if (query?.ids !== undefined) {
      params.set("ids", query.ids);
    }
    if (query?.limit !== undefined) {
      params.set("limit", String(query.limit));
    }
    if (query?.cursor !== undefined) {
      params.set("cursor", query.cursor);
    }
    if (query?.includeGreeks !== undefined) {
      params.set("includeGreeks", String(query.includeGreeks));
    }
    return this.getJson<PositionsAnswer>("/api/v1/positions", true, params);
  }

  /**
   * Fetch a single open position by `positionId` (`GET /api/v1/positions/{positionId}`).
   */
  public async position(positionId: string, includeGreeks?: boolean): Promise<PositionAnswer> {
    const params = new URLSearchParams();
    if (includeGreeks !== undefined) {
      params.set("includeGreeks", String(includeGreeks));
    }
    return this.getJson<PositionAnswer>(
      `/api/v1/positions/${encodeURIComponent(positionId)}`,
      true,
      params,
    );
  }

  /**
   * Query the current REST order-entry session (`GET /api/v1/session`).
   */
  public async session(): Promise<SessionAnswer> {
    return this.getJson<SessionAnswer>("/api/v1/session", true);
  }

  /**
   * Close the current REST order-entry session (`DELETE /api/v1/session`).
   */
  public async closeSession(): Promise<SessionAnswer> {
    return this.requestJson<SessionAnswer>("DELETE", "/api/v1/session", true);
  }

  private async getJson<T>(path: string, auth: boolean, query?: URLSearchParams): Promise<T> {
    return this.requestJson<T>("GET", path, auth, query);
  }

  private async requestJson<T>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    auth: boolean,
    query?: URLSearchParams,
    body?: unknown,
  ): Promise<T> {
    const qs = query !== undefined && query.size > 0 ? `?${query.toString()}` : "";
    const fullPath = `${path}${qs}`;
    const url = `${this.origin}${fullPath}`;

    const headers: Record<string, string> = {
      Accept: "application/json",
      ...this.defaultHeaders,
    };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (auth && this.token !== undefined && this.token.length > 0) {
      headers["Authorization"] = `Bearer ${this.token}`;
    }

    const init: RequestInit = {
      method,
      headers,
    };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
    }
    if (this.timeoutMs !== undefined) {
      init.signal = AbortSignal.timeout(this.timeoutMs);
    }

    let response: Response;
    try {
      response = await this.fetchImpl(url, init);
    } catch (err: unknown) {
      throw new ApiError(`rest request failed for ${fullPath}`, 0, fullPath, undefined, {
        cause: err,
      });
    }

    const retryAfter = response.status === 429 ? parseRetryAfterSeconds(response.headers) : undefined;
    const text = await response.text();
    let parsed: unknown = undefined;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text) as unknown;
      } catch (err: unknown) {
        if (!response.ok) {
          const bodyText = truncateErrorBody(text);
          const suffix = bodyText !== undefined ? `: ${bodyText}` : "";
          throw new ApiError(
            `rest status ${response.status} for ${fullPath}${suffix}`,
            response.status,
            fullPath,
            undefined,
            { text: bodyText, cause: err, retryAfter },
          );
        }
        throw new ProtocolError(`invalid json response from ${fullPath}`, "rest", { cause: err });
      }
    }

    if (!response.ok) {
      const reason = extractStringField(parsed, "reason");
      const param = extractStringField(parsed, "param");
      const detail = extractStringField(parsed, "detail");
      const firstReport = extractFirstReport(parsed);
      const reportText = extractStringField(firstReport, "text");
      const subCode = extractNumberField(firstReport, "subCode");
      const errorField =
        reason === undefined
          ? truncateErrorBody(extractStringField(parsed, "error") ?? "")
          : undefined;
      const apiText = reportText ?? errorField;
      const suffixParts: string[] = [];
      if (reason !== undefined) {
        suffixParts.push(reason);
      } else if (errorField !== undefined) {
        suffixParts.push(errorField);
      }
      if (reportText !== undefined && reportText.length > 0) {
        suffixParts.push(`(${reportText})`);
      }
      if (param !== undefined) {
        suffixParts.push(`param=${param}`);
      }
      if (detail !== undefined) {
        suffixParts.push(detail);
      }
      const suffix = suffixParts.length > 0 ? `: ${suffixParts.join(" ")}` : "";
      throw new ApiError(
        `rest status ${response.status} for ${fullPath}${suffix}`,
        response.status,
        fullPath,
        reason,
        { param, detail, text: apiText, subCode, retryAfter },
      );
    }

    return parsed as T;
  }
}
