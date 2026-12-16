// SPDX-License-Identifier: MIT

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
