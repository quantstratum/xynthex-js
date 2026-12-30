// SPDX-License-Identifier: MIT

import { isPositionModeRejectReason, type PositionModeRejectReason } from "./types.js";

/**
 * Base error class for all errors thrown by `@quantstratum/xynthex`.
 */
export class XynthexError extends Error {
  public readonly code: string;

  public constructor(message: string, code = "XYNTHEX_ERROR", options?: ErrorOptions) {
    super(message, options);
    this.name = "XynthexError";
    this.code = code;
  }
}

/**
 * Options for constructing an {@link ApiError}.
 */
export interface ApiErrorOptions extends ErrorOptions {
  readonly param?: string | undefined;
  readonly detail?: string | undefined;
  readonly text?: string | undefined;
  readonly subCode?: number | undefined;
  readonly retryAfter?: number | undefined;
}

/**
 * Error returned by the Xynthex REST API when an HTTP request fails or
 * returns a non-2xx status code.
 */
export class ApiError extends XynthexError {
  public readonly status: number;
  public readonly path: string;
  public readonly reason: string | undefined;
  public readonly param: string | undefined;
  public readonly detail: string | undefined;
  public readonly text: string | undefined;
  public readonly subCode: number | undefined;
  public readonly retryAfter: number | undefined;

  public constructor(
    message: string,
    status: number,
    path: string,
    reason?: string,
    options?: ApiErrorOptions,
  ) {
    super(message, "API_ERROR", options);
    this.name = "ApiError";
    this.status = status;
    this.path = path;
    this.reason = reason;
    this.param = options?.param;
    this.detail = options?.detail;
    this.text = options?.text;
    this.subCode = options?.subCode;
    this.retryAfter = options?.retryAfter;
  }
}

/**
 * Extract a typed {@link PositionModeRejectReason} from a `409 Conflict` {@link ApiError}
 * returned by `PUT /api/v1/account/position-mode`, or `undefined` otherwise.
 */
export function positionModeRejectReason(err: unknown): PositionModeRejectReason | undefined {
  if (!(err instanceof ApiError) || err.status !== 409 || err.reason === undefined) {
    return undefined;
  }
  const base = err.reason.split(":")[0];
  return isPositionModeRejectReason(base) ? base : undefined;
}

/**
 * Options for constructing an {@link AuthError}.
 */
export interface AuthErrorOptions extends ErrorOptions {
  readonly path?: string | undefined;
  readonly retryAfter?: number | undefined;
}

/**
 * Error returned by the Xynthex account API (`/auth/*`) when an HTTP request
 * fails, returns a non-2xx status code, or fails client-side validation.
 */
export class AuthError extends XynthexError {
  public readonly status: number;
  public readonly path: string | undefined;
  public readonly retryAfter: number | undefined;

  public constructor(status: number, message: string, options?: AuthErrorOptions) {
    super(message, "AUTH_ERROR", options);
    this.name = "AuthError";
    this.status = status;
    this.path = options?.path;
    this.retryAfter = options?.retryAfter;
  }
}

/**
 * Error raised when a wire-level protocol violation occurs (framing,
 * unexpected message type, bad checksum, or frame size limit exceeded).
 */
export class ProtocolError extends XynthexError {
  public readonly protocol: string;

  public constructor(message: string, protocol: string, options?: ErrorOptions) {
    super(message, "PROTOCOL_ERROR", options);
    this.name = "ProtocolError";
    this.protocol = protocol;
  }
}

/**
 * Error raised when session establishment, authentication, handshake,
 * or connection lifecycle fails.
 */
export class SessionError extends XynthexError {
  public readonly reasonCode: number | undefined;

  public constructor(message: string, reasonCode?: number, options?: ErrorOptions) {
    super(message, "SESSION_ERROR", options);
    this.name = "SessionError";
    this.reasonCode = reasonCode;
  }
}

/**
 * Error raised when incoming WebSocket frames fill the unread message queue
 * faster than the application consumes them.
 */
export class SlowConsumerError extends SessionError {
  public override readonly code = "SLOW_CONSUMER";
  public readonly maxQueueSize: number;

  public constructor(maxQueueSize: number, message?: string, options?: ErrorOptions) {
    super(
      message ?? `ws unread message queue exceeded limit of ${maxQueueSize} messages`,
      undefined,
      options,
    );
    this.name = "SlowConsumerError";
    this.maxQueueSize = maxQueueSize;
  }
}

/**
 * Error raised when a streaming session receives no incoming frames for
 * three heartbeat or keepalive intervals, indicating a silent network cut.
 */
export class HeartbeatTimeoutError extends SessionError {
  public override readonly code = "HEARTBEAT_TIMEOUT";
  public readonly protocol: string;
  public readonly timeoutMs: number;

  public constructor(
    protocol: string,
    timeoutMs: number,
    message?: string,
    options?: ErrorOptions,
  ) {
    super(
      message ?? `${protocol} session timed out after ${timeoutMs} ms without incoming frames`,
      undefined,
      options,
    );
    this.name = "HeartbeatTimeoutError";
    this.protocol = protocol;
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Error raised when binary or text encoding/decoding fails (truncated buffer,
 * invalid block length, schema mismatch, or out-of-range integer).
 */
export class CodecError extends XynthexError {
  public readonly templateId: number | undefined;
  public readonly offset: number | undefined;

  public constructor(
    message: string,
    templateId?: number,
    offset?: number,
    options?: ErrorOptions,
  ) {
    super(message, "CODEC_ERROR", options);
    this.name = "CodecError";
    this.templateId = templateId;
    this.offset = offset;
  }
}
