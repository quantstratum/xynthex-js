// SPDX-License-Identifier: MIT

import { ApiError, ProtocolError } from "./errors.js";
import type {
  AuthConfig,
  BigIntInput,
  BookAnswer,
  CandlesAnswer,
  CandlesQuery,
  EquityAnswer,
  FundingAnswer,
  IndexAnswer,
  IndexQuery,
  InstrumentAnswer,
  InstrumentsAnswer,
  MarksAnswer,
  ReferenceAnswer,
  RunAnswer,
  StatusAnswer,
  TradesAnswer,
  TradesQuery,
  TriggersAnswer,
} from "./types.js";

export const DEFAULT_REST_BASE_URL = "https://xynthex.quantstratum.com";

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

function extractReason(body: unknown): string | undefined {
  if (typeof body === "object" && body !== null && "reason" in body) {
    const val = (body as { readonly reason: unknown }).reason;
    if (typeof val === "string") {
      return val;
    }
  }
  return undefined;
}

/**
 * Zero-dependency REST client for the Xynthex `/api/v1/*` and `/auth/config` endpoints.
 * Uses Node.js 26 native `fetch`. All REST endpoints are read-only `GET` routes.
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
   */
  public async marks(): Promise<MarksAnswer> {
    return this.getJson<MarksAnswer>("/api/v1/marks", true);
  }

  /**
   * Latest and predicted funding rate for an instrument (`GET /api/v1/funding/{id}`).
   */
  public async funding(id: number): Promise<FundingAnswer> {
    return this.getJson<FundingAnswer>(`/api/v1/funding/${encodeURIComponent(String(id))}`, true);
  }

  /**
   * Order book snapshot for an instrument (`GET /api/v1/book/{id}`).
   */
  public async book(id: number): Promise<BookAnswer> {
    return this.getJson<BookAnswer>(`/api/v1/book/${encodeURIComponent(String(id))}`, true);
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

  private async getJson<T>(path: string, auth: boolean, query?: URLSearchParams): Promise<T> {
    const qs = query !== undefined && query.size > 0 ? `?${query.toString()}` : "";
    const fullPath = `${path}${qs}`;
    const url = `${this.origin}${fullPath}`;

    const headers: Record<string, string> = {
      Accept: "application/json",
      ...this.defaultHeaders,
    };
    if (auth && this.token !== undefined && this.token.length > 0) {
      headers["Authorization"] = `Bearer ${this.token}`;
    }

    const init: RequestInit = {
      method: "GET",
      headers,
    };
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

    const text = await response.text();
    let parsed: unknown = undefined;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text) as unknown;
      } catch (err: unknown) {
        if (!response.ok) {
          throw new ApiError(
            `rest request failed with status ${response.status} for ${fullPath}`,
            response.status,
            fullPath,
            undefined,
            { cause: err },
          );
        }
        throw new ProtocolError(`invalid json response from ${fullPath}`, "rest", { cause: err });
      }
    }

    if (!response.ok) {
      const reason = extractReason(parsed);
      const detail = reason !== undefined ? `: ${reason}` : "";
      throw new ApiError(
        `rest status ${response.status} for ${fullPath}${detail}`,
        response.status,
        fullPath,
        reason,
      );
    }

    return parsed as T;
  }
}
