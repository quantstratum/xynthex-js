// SPDX-License-Identifier: MIT

import { HeartbeatTimeoutError, ProtocolError, SessionError, SlowConsumerError } from "./errors.js";
import type {
  BigIntInput,
  PositionMode,
  PositionSide,
  WsCancelBy,
  WsClientFrame,
  WsCod,
  WsOrdType,
  WsServerFrame,
  WsSide,
  WsSubscribeScope,
  WsTif,
  WsTriggerOp,
  WsTriggerSource,
  WsTriggerTif,
  WsUnsubscribeScope,
  WsWelcomeFrame,
} from "./types.js";

export const DEFAULT_WS_URL = "wss://xynthex.quantstratum.com/ws";
export const MAX_WS_CLIENT_FRAME_BYTES = 65_536;
export const WS_PROTOCOL_VERSION = 1;
export const DEFAULT_WS_MAX_QUEUE = 4096;
export const DEFAULT_WS_HEARTBEAT_MS = 5_000;
export const WS_CLOSE_SLOW_CONSUMER = 4008;
export const WS_CLOSE_HEARTBEAT_TIMEOUT = 4001;

export interface WsClientOptions {
  /** WebSocket endpoint (default: `wss://xynthex.quantstratum.com/ws`). */
  readonly url?: string;
  /** Ed25519 API key or session token sent in the `hello` frame. */
  readonly token: string;
  /** Protocol version (default: `1`). */
  readonly protocol?: number;
  /** Handshake timeout waiting for `welcome` in milliseconds (default: `5000`). */
  readonly handshakeTimeoutMs?: number;
  /** Maximum number of unread incoming server frames buffered before closing as a slow consumer (default: `4096`). */
  readonly maxQueueSize?: number;
  /** Optional override for silent-cut detection in milliseconds (default: `3 * welcome.heartbeatMs`, fallback `15000`). */
  readonly livenessTimeoutMs?: number;
  /** Optional custom WebSocket constructor (defaults to Node 26 native `globalThis.WebSocket`). */
  readonly WebSocketImpl?: typeof globalThis.WebSocket;
}

export interface WsSubscribeOptions {
  /**
   * Include option Greeks on `mark` frames (`instruments` / `all` scopes) or
   * `collateral` / `accountSnapshot.collateral` frames (`account` scope).
   * Off by default; `"greeks"` is omitted on the wire unless `true`.
   */
  readonly greeks?: boolean;
  /**
   * Include per-level resting order queues (`orders`) on `bookSnapshot` and
   * `bookDelta` frames (`instruments` / `all` scopes).
   * Off by default; `"orders"` is omitted on the wire unless `true`.
   */
  readonly orders?: boolean;
}

export interface WsNewOrderParams {
  readonly reqId: BigIntInput;
  readonly clOrdId: BigIntInput;
  readonly instrument: number;
  readonly side: WsSide;
  readonly qty: BigIntInput;
  readonly ordType: WsOrdType;
  readonly price: BigIntInput;
  readonly tif: WsTif;
  readonly postOnly?: boolean;
  readonly reduceOnly?: boolean;
  readonly positionSide?: PositionSide;
  readonly displayQty?: BigIntInput;
}

export interface WsMassCancelParams {
  readonly reqId: BigIntInput;
  readonly instrument?: number | null;
  readonly side?: WsSide | null;
  readonly triggers?: boolean;
}

export interface WsCancelOrderParams {
  readonly reqId: BigIntInput;
  readonly by: WsCancelBy;
  readonly orderId: BigIntInput;
  readonly clOrdId: BigIntInput;
}

export interface WsReplaceOrderParams {
  readonly reqId: BigIntInput;
  readonly by: WsCancelBy;
  readonly orderId: BigIntInput;
  readonly clOrdId: BigIntInput;
  readonly price: BigIntInput;
  readonly qty: BigIntInput;
}

export interface WsPlaceTriggerParams {
  readonly reqId: BigIntInput;
  readonly clOrdId: BigIntInput;
  readonly instrument: number;
  readonly side: WsSide;
  readonly qty: BigIntInput;
  readonly source: WsTriggerSource;
  readonly op: WsTriggerOp;
  readonly level: BigIntInput;
  readonly ordType: WsOrdType;
  readonly price: BigIntInput;
  readonly tif: WsTriggerTif;
  readonly reduceOnly: boolean;
  /** Shared OCO group identifier (`0n` if none). Manually cancelling one leg does not cancel the other. */
  readonly oco: BigIntInput;
  readonly positionSide?: PositionSide;
}

function toDecimalInt(value: BigIntInput): string {
  return typeof value === "bigint" ? value.toString(10) : value;
}

const UTF8_ENCODER = new TextEncoder();

/**
 * Serialize a WebSocket client frame to JSON and validate the 64 KiB frame limit.
 */
export function encodeWsFrame(frame: WsClientFrame): string {
  const json = JSON.stringify(frame);
  const byteLen = UTF8_ENCODER.encode(json).byteLength;
  if (byteLen > MAX_WS_CLIENT_FRAME_BYTES) {
    throw new ProtocolError(
      `ws client frame size ${byteLen} exceeds maximum ${MAX_WS_CLIENT_FRAME_BYTES} bytes`,
      "ws",
    );
  }
  return json;
}

/**
 * Decode a WebSocket server JSON text frame into a typed `WsServerFrame`.
 */
export function decodeWsFrame(raw: string): WsServerFrame {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (err: unknown) {
    throw new ProtocolError("invalid json in ws server frame", "ws", { cause: err });
  }
  if (typeof parsed !== "object" || parsed === null || !("type" in parsed)) {
    throw new ProtocolError("ws server frame missing discriminator field 'type'", "ws");
  }
  const typeVal = (parsed as { readonly type: unknown }).type;
  if (typeof typeVal !== "string") {
    throw new ProtocolError("ws server frame discriminator 'type' is not a string", "ws");
  }
  return parsed as WsServerFrame;
}

interface PendingWaiter {
  readonly resolve: (result: IteratorResult<WsServerFrame>) => void;
  readonly reject: (err: unknown) => void;
}

/**
 * Zero-dependency WebSocket client for Xynthex (`wss://xynthex.quantstratum.com/ws`)
 * built on Node.js 26 native `WebSocket`.
 */
export class WsClient {
  private readonly url: string;
  private readonly token: string;
  private readonly protocol: number;
  private readonly handshakeTimeoutMs: number;
  private readonly maxQueueSize: number;
  private readonly livenessTimeoutMs: number | undefined;
  private readonly WebSocketImpl: typeof globalThis.WebSocket;

  private ws: WebSocket | undefined;
  private welcomeFrame: WsWelcomeFrame | undefined;
  private closed = false;
  private terminalError: Error | undefined;
  private activeLivenessTimeoutMs: number | undefined;
  private livenessTimer: ReturnType<typeof setTimeout> | undefined;

  private readonly messageListeners = new Set<(frame: WsServerFrame) => void>();
  private readonly errorListeners = new Set<(err: Error) => void>();
  private readonly closeListeners = new Set<(code: number, reason: string) => void>();

  private readonly queue: WsServerFrame[] = [];
  private readonly waiters: PendingWaiter[] = [];

  public constructor(options: WsClientOptions) {
    this.url = options.url ?? DEFAULT_WS_URL;
    this.token = options.token;
    this.protocol = options.protocol ?? WS_PROTOCOL_VERSION;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? 5_000;
    const maxQueueSize = options.maxQueueSize ?? DEFAULT_WS_MAX_QUEUE;
    if (!Number.isInteger(maxQueueSize) || maxQueueSize < 1) {
      throw new SessionError(`ws maxQueueSize must be a positive integer, got ${maxQueueSize}`);
    }
    this.maxQueueSize = maxQueueSize;
    if (
      options.livenessTimeoutMs !== undefined &&
      (!Number.isFinite(options.livenessTimeoutMs) || options.livenessTimeoutMs <= 0)
    ) {
      throw new SessionError(
        `ws livenessTimeoutMs must be a positive finite number, got ${options.livenessTimeoutMs}`,
      );
    }
    this.livenessTimeoutMs = options.livenessTimeoutMs;
    this.WebSocketImpl = options.WebSocketImpl ?? globalThis.WebSocket;
  }

  /** The `welcome` frame received during `connect()`, if connected. */
  public get welcome(): WsWelcomeFrame | undefined {
    return this.welcomeFrame;
  }

  /** Whether the underlying WebSocket is currently open. */
  public get isOpen(): boolean {
    return this.ws?.readyState === this.WebSocketImpl.OPEN;
  }

  /**
   * Connect to the WebSocket gateway, send `hello`, and wait for `welcome`.
   */
  public async connect(): Promise<WsWelcomeFrame> {
    if (this.ws !== undefined) {
      throw new SessionError("ws client is already connected or connecting");
    }
    this.closed = false;
    this.terminalError = undefined;
    this.clearLivenessTimer();
    this.activeLivenessTimeoutMs = undefined;
    this.queue.length = 0;

    return new Promise<WsWelcomeFrame>((resolve, reject) => {
      const ws = new this.WebSocketImpl(this.url);
      this.ws = ws;
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            ws.close();
          } catch {
            // Ignore close errors during handshake timeout.
          }
          reject(new SessionError(`ws handshake timed out after ${this.handshakeTimeoutMs} ms`));
        }
      }, this.handshakeTimeoutMs);

      const finishReject = (err: Error): void => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      };

      ws.addEventListener("open", () => {
        try {
          this.send({
            type: "hello",
            protocol: this.protocol,
            token: this.token,
          });
        } catch (err: unknown) {
          finishReject(
            err instanceof Error
              ? err
              : new SessionError("failed to send ws hello frame", undefined, { cause: err }),
          );
        }
      });

      ws.addEventListener("pong", () => {
        this.resetLivenessTimer();
      });

      ws.addEventListener("message", (event: MessageEvent) => {
        this.resetLivenessTimer();
        const data: unknown = event.data;
        if (typeof data !== "string") {
          const err = new ProtocolError("expected utf-8 text ws frame", "ws");
          this.emitError(err);
          if (!settled) {
            finishReject(err);
          }
          return;
        }

        let frame: WsServerFrame;
        try {
          frame = decodeWsFrame(data);
        } catch (err: unknown) {
          const wrapped =
            err instanceof Error
              ? err
              : new ProtocolError("failed to decode ws frame", "ws", { cause: err });
          this.emitError(wrapped);
          if (!settled) {
            finishReject(wrapped);
          }
          return;
        }

        if (!settled) {
          if (frame.type === "welcome") {
            settled = true;
            clearTimeout(timer);
            this.welcomeFrame = frame;
            const heartbeatMs =
              frame.heartbeatMs > 0 ? frame.heartbeatMs : DEFAULT_WS_HEARTBEAT_MS;
            this.activeLivenessTimeoutMs = this.livenessTimeoutMs ?? 3 * heartbeatMs;
            this.resetLivenessTimer();
            this.dispatchMessage(frame);
            resolve(frame);
            return;
          }
          if (frame.type === "error") {
            finishReject(new SessionError(`ws handshake rejected: ${frame.reason}`));
            return;
          }
        }

        this.dispatchMessage(frame);
      });

      ws.addEventListener("error", () => {
        const err = new SessionError("ws transport error");
        this.emitError(err);
        finishReject(err);
      });

      ws.addEventListener("close", (event: CloseEvent) => {
        this.clearLivenessTimer();
        this.closed = true;
        this.ws = undefined;
        finishReject(new SessionError(`ws closed during handshake (code ${event.code})`));
        for (const listener of this.closeListeners) {
          listener(event.code, event.reason);
        }
        while (this.waiters.length > 0) {
          const waiter = this.waiters.shift();
          if (waiter !== undefined) {
            if (this.terminalError !== undefined) {
              waiter.reject(this.terminalError);
            } else {
              waiter.resolve({ value: undefined, done: true });
            }
          }
        }
      });
    });
  }

  /**
   * Send any typed client frame over the active WebSocket connection.
   */
  public send(frame: WsClientFrame): void {
    if (this.terminalError !== undefined) {
      throw this.terminalError;
    }
    if (this.ws?.readyState !== this.WebSocketImpl.OPEN) {
      throw new SessionError("ws connection is not open");
    }
    this.ws.send(encodeWsFrame(frame));
  }

  /**
   * Subscribe to a market data or account stream.
   * `instruments` is omitted on the wire for non-`instruments` scopes.
   * `greeks` and `orders` are omitted on the wire unless explicitly `true`.
   */
  public subscribe(
    id: number,
    scope: "instruments",
    instruments?: readonly number[],
    options?: WsSubscribeOptions,
  ): void;
  public subscribe(
    id: number,
    scope: Exclude<WsSubscribeScope, "instruments">,
    options?: WsSubscribeOptions,
  ): void;
  public subscribe(
    id: number,
    scope: WsSubscribeScope,
    instruments?: readonly number[] | WsSubscribeOptions,
    options?: WsSubscribeOptions,
  ): void;
  public subscribe(
    id: number,
    scope: WsSubscribeScope,
    instrumentsOrOptions?: readonly number[] | WsSubscribeOptions,
    options?: WsSubscribeOptions,
  ): void {
    let instruments: readonly number[] | undefined;
    let opts: WsSubscribeOptions | undefined = options;
    if (Array.isArray(instrumentsOrOptions)) {
      instruments = instrumentsOrOptions;
    } else if (instrumentsOrOptions !== undefined) {
      opts = instrumentsOrOptions as WsSubscribeOptions;
    }
    const greeksField = opts?.greeks === true ? { greeks: true as const } : {};
    const ordersField = opts?.orders === true ? { orders: true as const } : {};
    if (scope === "instruments") {
      this.send({
        type: "subscribe",
        id,
        scope,
        instruments: instruments ?? [],
        ...greeksField,
        ...ordersField,
      });
    } else {
      this.send({ type: "subscribe", id, scope, ...greeksField, ...ordersField });
    }
  }

  /**
   * Unsubscribe from a market data stream.
   */
  public unsubscribe(id: number, scope: WsUnsubscribeScope, instruments?: readonly number[]): void {
    if (scope === "instruments") {
      this.send({ type: "unsubscribe", id, scope, instruments: instruments ?? [] });
    } else {
      this.send({ type: "unsubscribe", id, scope });
    }
  }

  /**
   * Open an order entry session over this WebSocket connection.
   * `takeover` is omitted on the wire when false or undefined.
   */
  public openSession(id: number, cod: WsCod = "accountDefault", takeover?: boolean): void {
    this.send({
      type: "openSession",
      id,
      cod,
      ...(takeover === true ? { takeover: true } : {}),
    });
  }

  /**
   * Close the active order entry session.
   */
  public closeSession(): void {
    this.send({ type: "closeSession" });
  }

  /**
   * Submit a new order. `postOnly` and `reduceOnly` are omitted on the wire when false or undefined.
   */
  public newOrder(params: WsNewOrderParams): void {
    this.send({
      type: "newOrder",
      reqId: toDecimalInt(params.reqId),
      clOrdId: toDecimalInt(params.clOrdId),
      instrument: params.instrument,
      side: params.side,
      qty: toDecimalInt(params.qty),
      ordType: params.ordType,
      price: toDecimalInt(params.price),
      tif: params.tif,
      ...(params.postOnly === true ? { postOnly: true } : {}),
      ...(params.reduceOnly === true ? { reduceOnly: true } : {}),
      ...(params.positionSide !== undefined ? { positionSide: params.positionSide } : {}),
      ...(params.displayQty !== undefined ? { displayQty: toDecimalInt(params.displayQty) } : {}),
    });
  }

  /**
   * Mass-cancel open orders and optionally triggers.
   */
  public massCancel(params: WsMassCancelParams): void {
    this.send({
      type: "massCancel",
      reqId: toDecimalInt(params.reqId),
      ...(params.instrument !== undefined ? { instrument: params.instrument } : {}),
      ...(params.side !== undefined ? { side: params.side } : {}),
      ...(params.triggers !== undefined ? { triggers: params.triggers } : {}),
    });
  }

  /**
   * Cancel an existing order by `orderId` or `clOrdId`.
   */
  public cancelOrder(params: WsCancelOrderParams): void {
    this.send({
      type: "cancelOrder",
      reqId: toDecimalInt(params.reqId),
      by: params.by,
      orderId: toDecimalInt(params.orderId),
      clOrdId: toDecimalInt(params.clOrdId),
    });
  }

  /**
   * Replace an existing order's price and quantity.
   */
  public replaceOrder(params: WsReplaceOrderParams): void {
    this.send({
      type: "replaceOrder",
      reqId: toDecimalInt(params.reqId),
      by: params.by,
      orderId: toDecimalInt(params.orderId),
      clOrdId: toDecimalInt(params.clOrdId),
      price: toDecimalInt(params.price),
      qty: toDecimalInt(params.qty),
    });
  }

  /**
   * Request report replay starting from account sequence `from`.
   */
  public reportReplayRequest(reqId: BigIntInput, from: BigIntInput): void {
    this.send({
      type: "reportReplayRequest",
      reqId: toDecimalInt(reqId),
      from: toDecimalInt(from),
    });
  }

  /**
   * Place a conditional trigger order.
   */
  public placeTrigger(params: WsPlaceTriggerParams): void {
    this.send({
      type: "placeTrigger",
      reqId: toDecimalInt(params.reqId),
      clOrdId: toDecimalInt(params.clOrdId),
      instrument: params.instrument,
      side: params.side,
      qty: toDecimalInt(params.qty),
      source: params.source,
      op: params.op,
      level: toDecimalInt(params.level),
      ordType: params.ordType,
      price: toDecimalInt(params.price),
      tif: params.tif,
      reduceOnly: params.reduceOnly,
      oco: toDecimalInt(params.oco),
      ...(params.positionSide !== undefined ? { positionSide: params.positionSide } : {}),
    });
  }

  /**
   * Change the account's derivative position mode (`oneWay` or `hedge`).
   */
  public setPositionMode(reqId: BigIntInput, mode: PositionMode): void {
    this.send({
      type: "setPositionMode",
      reqId: toDecimalInt(reqId),
      mode,
    });
  }

  /**
   * Cancel a conditional trigger order by `clOrdId`.
   *
   * A trigger can only be cancelled from the same session that placed it.
   * Manually cancelling one leg of an OCO pair does not cancel the other leg.
   */
  public cancelTrigger(reqId: BigIntInput, clOrdId: BigIntInput): void {
    this.send({
      type: "cancelTrigger",
      reqId: toDecimalInt(reqId),
      clOrdId: toDecimalInt(clOrdId),
    });
  }

  /**
   * Register a message listener. Returns an unsubscribe callback.
   */
  public onMessage(listener: (frame: WsServerFrame) => void): () => void {
    this.messageListeners.add(listener);
    return () => {
      this.messageListeners.delete(listener);
    };
  }

  /**
   * Register an error listener. Returns an unsubscribe callback.
   */
  public onError(listener: (err: Error) => void): () => void {
    this.errorListeners.add(listener);
    return () => {
      this.errorListeners.delete(listener);
    };
  }

  /**
   * Register a close listener. Returns an unsubscribe callback.
   */
  public onClose(listener: (code: number, reason: string) => void): () => void {
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  /**
   * Async iterable over incoming server frames until the connection closes.
   */
  public messages(): AsyncIterableIterator<WsServerFrame> {
    const iterator: AsyncIterableIterator<WsServerFrame> = {
      next: (): Promise<IteratorResult<WsServerFrame>> => {
        if (this.terminalError !== undefined) {
          return Promise.reject(this.terminalError);
        }
        const queued = this.queue.shift();
        if (queued !== undefined) {
          return Promise.resolve({ value: queued, done: false });
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise<IteratorResult<WsServerFrame>>((resolve, reject) => {
          this.waiters.push({ resolve, reject });
        });
      },
      [Symbol.asyncIterator](): AsyncIterableIterator<WsServerFrame> {
        return iterator;
      },
    };
    return iterator;
  }

  /**
   * Close the WebSocket connection cleanly.
   */
  public async close(code = 1000, reason = ""): Promise<void> {
    this.clearLivenessTimer();
    const ws = this.ws;
    if (ws === undefined || ws.readyState === this.WebSocketImpl.CLOSED) {
      this.closed = true;
      return;
    }
    return new Promise<void>((resolve, reject) => {
      const onClose = (): void => {
        resolve();
      };
      ws.addEventListener("close", onClose, { once: true });
      try {
        ws.close(code, reason);
      } catch (err: unknown) {
        ws.removeEventListener("close", onClose);
        reject(
          err instanceof Error
            ? err
            : new SessionError("failed to close ws connection", undefined, { cause: err }),
        );
      }
    });
  }

  private dispatchMessage(frame: WsServerFrame): void {
    if (this.terminalError !== undefined) {
      return;
    }
    const waiter = this.waiters.shift();
    if (waiter !== undefined) {
      for (const listener of this.messageListeners) {
        listener(frame);
      }
      waiter.resolve({ value: frame, done: false });
      return;
    }
    if (this.queue.length >= this.maxQueueSize) {
      this.abortSlowConsumer();
      return;
    }
    for (const listener of this.messageListeners) {
      listener(frame);
    }
    this.queue.push(frame);
  }

  private abortSlowConsumer(): void {
    this.clearLivenessTimer();
    const err = new SlowConsumerError(this.maxQueueSize);
    this.queue.length = 0;
    this.terminalError = err;
    this.closed = true;
    this.emitError(err);
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      if (waiter !== undefined) {
        waiter.reject(err);
      }
    }
    const ws = this.ws;
    this.ws = undefined;
    if (ws !== undefined && ws.readyState !== this.WebSocketImpl.CLOSED) {
      try {
        ws.close(WS_CLOSE_SLOW_CONSUMER, "slow consumer");
      } catch {
        // Ignore close errors so the slow-consumer transition cannot escape an event handler.
      }
    }
  }

  private clearLivenessTimer(): void {
    if (this.livenessTimer !== undefined) {
      clearTimeout(this.livenessTimer);
      this.livenessTimer = undefined;
    }
  }

  private resetLivenessTimer(): void {
    if (
      this.closed ||
      this.terminalError !== undefined ||
      this.activeLivenessTimeoutMs === undefined
    ) {
      return;
    }
    this.clearLivenessTimer();
    const timeoutMs = this.activeLivenessTimeoutMs;
    const timer = setTimeout(() => {
      this.abortHeartbeatTimeout(timeoutMs);
    }, timeoutMs);
    timer.unref();
    this.livenessTimer = timer;
  }

  private abortHeartbeatTimeout(timeoutMs: number): void {
    if (this.closed || this.terminalError !== undefined) {
      return;
    }
    this.clearLivenessTimer();
    const err = new HeartbeatTimeoutError("ws", timeoutMs);
    this.terminalError = err;
    this.closed = true;
    this.emitError(err);
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      if (waiter !== undefined) {
        waiter.reject(err);
      }
    }
    const ws = this.ws;
    this.ws = undefined;
    if (ws !== undefined && ws.readyState !== this.WebSocketImpl.CLOSED) {
      try {
        ws.close(WS_CLOSE_HEARTBEAT_TIMEOUT, "heartbeat timeout");
      } catch {
        // Ignore close errors so the liveness timeout cannot escape a timer callback.
      }
    }
  }

  private emitError(err: Error): void {
    for (const listener of this.errorListeners) {
      listener(err);
    }
  }
}
