// SPDX-License-Identifier: MIT

import { CodecError, ProtocolError } from "../errors.js";
import type { Dec128 } from "../types.js";

export const SOFH_LENGTH = 6;
export const SOFH_ENCODING_SBE_LE = 0xeb50;
export const LEN_PREFIX_LENGTH = 4;
export const SBE_HEADER_LENGTH = 8;

export const SBE_APP_SCHEMA_ID = 22617;
export const SBE_APP_SCHEMA_VERSION = 4;
export const FIXP_SCHEMA_ID = 2748;
export const FIXP_SCHEMA_VERSION = 0;

export const SBE_OE_MAX_FRAME = 4096;
export const SBE_MD_MAX_FRAME = 65536;

const U64_MASK = (1n << 64n) - 1n;
const U128_MAX = (1n << 128n) - 1n;
const I128_MIN = -(1n << 127n);
const I128_MAX = (1n << 127n) - 1n;

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

export interface SbeHeader {
  readonly blockLength: number;
  readonly templateId: number;
  readonly schemaId: number;
  readonly version: number;
}

export interface GroupSize {
  readonly blockLength: number;
  readonly numInGroup: number;
}

export interface SofhHeader {
  readonly messageLength: number;
  readonly encodingType: number;
}

/**
 * Create a `DataView` over a `Uint8Array` respecting `byteOffset` and `byteLength`.
 */
export function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/**
 * Ensure `[offset, offset + length)` lies within `buf.byteLength`, or throw `CodecError`.
 */
export function ensureBounds(
  buf: Uint8Array,
  offset: number,
  length: number,
  templateId?: number,
): void {
  if (offset < 0 || length < 0 || offset + length > buf.byteLength) {
    throw new CodecError(
      `buffer truncated: need ${length} bytes at offset ${offset}, have ${buf.byteLength}`,
      templateId,
      offset,
    );
  }
}

// ---------------------------------------------------------------------------
// SOFH (6-byte BE) & 4-byte LE Framing
// ---------------------------------------------------------------------------

/**
 * Wrap an SBE payload in a 6-byte big-endian SOFH header (`Encoding_Type = 0xEB50`).
 */
export function encodeSofhFrame(payload: Uint8Array, maxFrame = SBE_OE_MAX_FRAME): Uint8Array {
  const totalLen = SOFH_LENGTH + payload.byteLength;
  if (totalLen > maxFrame) {
    throw new ProtocolError(
      `sofh frame length ${totalLen} exceeds maximum ${maxFrame} bytes`,
      "sbe-oe",
    );
  }
  const out = new Uint8Array(totalLen);
  const view = viewOf(out);
  view.setUint32(0, totalLen, false);
  view.setUint16(4, SOFH_ENCODING_SBE_LE, false);
  out.set(payload, SOFH_LENGTH);
  return out;
}

/**
 * Decode a 6-byte big-endian SOFH header.
 */
export function decodeSofhHeader(buf: Uint8Array, offset = 0): SofhHeader {
  ensureBounds(buf, offset, SOFH_LENGTH);
  const view = viewOf(buf);
  const messageLength = view.getUint32(offset, false);
  const encodingType = view.getUint16(offset + 4, false);
  if (messageLength < SOFH_LENGTH) {
    throw new ProtocolError(`invalid sofh messageLength ${messageLength} < 6`, "sbe-oe");
  }
  if (encodingType !== SOFH_ENCODING_SBE_LE) {
    throw new ProtocolError(
      `unexpected sofh encodingType 0x${encodingType.toString(16)}, expected 0xeb50`,
      "sbe-oe",
    );
  }
  return { messageLength, encodingType };
}

/**
 * Streaming SOFH frame extractor for SBE-OE over TLS.
 */
export class SofhFrameBuffer {
  private buf: Uint8Array = new Uint8Array(0);
  private readonly maxFrame: number;

  public constructor(maxFrame = SBE_OE_MAX_FRAME) {
    this.maxFrame = maxFrame;
  }

  public push(chunk: Uint8Array): Uint8Array[] {
    const merged = new Uint8Array(this.buf.byteLength + chunk.byteLength);
    merged.set(this.buf, 0);
    merged.set(chunk, this.buf.byteLength);
    this.buf = merged;

    const frames: Uint8Array[] = [];
    while (this.buf.byteLength >= SOFH_LENGTH) {
      const { messageLength } = decodeSofhHeader(this.buf, 0);
      if (messageLength > this.maxFrame) {
        throw new ProtocolError(
          `sofh frame length ${messageLength} exceeds maximum ${this.maxFrame} bytes`,
          "sbe-oe",
        );
      }
      if (this.buf.byteLength < messageLength) {
        break;
      }
      frames.push(this.buf.slice(SOFH_LENGTH, messageLength));
      this.buf = this.buf.slice(messageLength);
    }
    return frames;
  }
}

/**
 * Wrap an SBE-MD payload with a 4-byte little-endian length prefix (excluding the 4 bytes).
 */
export function encodeLenPrefixFrame(
  payload: Uint8Array,
  maxFrame = SBE_MD_MAX_FRAME,
): Uint8Array {
  if (payload.byteLength > maxFrame) {
    throw new ProtocolError(
      `sbe-md frame length ${payload.byteLength} exceeds maximum ${maxFrame} bytes`,
      "sbe-md",
    );
  }
  const out = new Uint8Array(LEN_PREFIX_LENGTH + payload.byteLength);
  const view = viewOf(out);
  view.setUint32(0, payload.byteLength, true);
  out.set(payload, LEN_PREFIX_LENGTH);
  return out;
}

/**
 * Streaming 4-byte LE length-prefixed frame extractor for SBE-MD over TLS.
 */
export class LenPrefixFrameBuffer {
  private buf: Uint8Array = new Uint8Array(0);
  private readonly maxFrame: number;

  public constructor(maxFrame = SBE_MD_MAX_FRAME) {
    this.maxFrame = maxFrame;
  }

  public push(chunk: Uint8Array): Uint8Array[] {
    const merged = new Uint8Array(this.buf.byteLength + chunk.byteLength);
    merged.set(this.buf, 0);
    merged.set(chunk, this.buf.byteLength);
    this.buf = merged;

    const frames: Uint8Array[] = [];
    while (this.buf.byteLength >= LEN_PREFIX_LENGTH) {
      const view = viewOf(this.buf);
      const payloadLen = view.getUint32(0, true);
      if (payloadLen > this.maxFrame) {
        throw new ProtocolError(
          `sbe-md frame length ${payloadLen} exceeds maximum ${this.maxFrame} bytes`,
          "sbe-md",
        );
      }
      const total = LEN_PREFIX_LENGTH + payloadLen;
      if (this.buf.byteLength < total) {
        break;
      }
      frames.push(this.buf.slice(LEN_PREFIX_LENGTH, total));
      this.buf = this.buf.slice(total);
    }
    return frames;
  }
}

// ---------------------------------------------------------------------------
// SBE Header (8 bytes LE)
// ---------------------------------------------------------------------------

export function writeSbeHeader(buf: Uint8Array, offset: number, header: SbeHeader): void {
  ensureBounds(buf, offset, SBE_HEADER_LENGTH, header.templateId);
  const view = viewOf(buf);
  view.setUint16(offset, header.blockLength, true);
  view.setUint16(offset + 2, header.templateId, true);
  view.setUint16(offset + 4, header.schemaId, true);
  view.setUint16(offset + 6, header.version, true);
}

export function readSbeHeader(buf: Uint8Array, offset = 0): SbeHeader {
  ensureBounds(buf, offset, SBE_HEADER_LENGTH);
  const view = viewOf(buf);
  return {
    blockLength: view.getUint16(offset, true),
    templateId: view.getUint16(offset + 2, true),
    schemaId: view.getUint16(offset + 4, true),
    version: view.getUint16(offset + 6, true),
  };
}

// ---------------------------------------------------------------------------
// Composites: Ticks128, Quanta128, Dec128, groupSizeEncoding, varString, ASCII
// ---------------------------------------------------------------------------

/**
 * Read unsigned 128-bit `Ticks128` (`lo: u64 @0`, `hi: u64 @8`, LE).
 */
export function readTicks128(buf: Uint8Array, offset: number, templateId?: number): bigint {
  ensureBounds(buf, offset, 16, templateId);
  const view = viewOf(buf);
  const lo = view.getBigUint64(offset, true);
  const hi = view.getBigUint64(offset + 8, true);
  return (hi << 64n) | lo;
}

/**
 * Write unsigned 128-bit `Ticks128` (`lo: u64 @0`, `hi: u64 @8`, LE).
 */
export function writeTicks128(
  buf: Uint8Array,
  offset: number,
  value: bigint,
  templateId?: number,
): void {
  if (value < 0n || value > U128_MAX) {
    throw new CodecError(`Ticks128 out of range: ${value.toString(10)}`, templateId, offset);
  }
  ensureBounds(buf, offset, 16, templateId);
  const view = viewOf(buf);
  view.setBigUint64(offset, value & U64_MASK, true);
  view.setBigUint64(offset + 8, (value >> 64n) & U64_MASK, true);
}

/**
 * Read signed 128-bit `Quanta128` (`lo: u64 @0`, `hi: i64 @8`, LE).
 */
export function readQuanta128(buf: Uint8Array, offset: number, templateId?: number): bigint {
  ensureBounds(buf, offset, 16, templateId);
  const view = viewOf(buf);
  const lo = view.getBigUint64(offset, true);
  const hi = view.getBigInt64(offset + 8, true);
  return (hi << 64n) | lo;
}

/**
 * Write signed 128-bit `Quanta128` (`lo: u64 @0`, `hi: i64 @8`, LE).
 */
export function writeQuanta128(
  buf: Uint8Array,
  offset: number,
  value: bigint,
  templateId?: number,
): void {
  if (value < I128_MIN || value > I128_MAX) {
    throw new CodecError(`Quanta128 out of range: ${value.toString(10)}`, templateId, offset);
  }
  ensureBounds(buf, offset, 16, templateId);
  const view = viewOf(buf);
  view.setBigUint64(offset, value & U64_MASK, true);
  view.setBigInt64(offset + 8, value >> 64n, true);
}

/**
 * Read 17-byte `Dec128` (`lo: u64 @0`, `hi: i64 @8`, `scale: u8 @16`, LE).
 */
export function readDec128(buf: Uint8Array, offset: number, templateId?: number): Dec128 {
  ensureBounds(buf, offset, 17, templateId);
  const view = viewOf(buf);
  const lo = view.getBigUint64(offset, true);
  const hi = view.getBigInt64(offset + 8, true);
  const scale = view.getUint8(offset + 16);
  return { lo, hi, scale };
}

/**
 * Write 17-byte `Dec128` (`lo: u64 @0`, `hi: i64 @8`, `scale: u8 @16`, LE).
 */
export function writeDec128(
  buf: Uint8Array,
  offset: number,
  value: Dec128,
  templateId?: number,
): void {
  if (!Number.isInteger(value.scale) || value.scale < 0 || value.scale > 255) {
    throw new CodecError(`Dec128 scale out of range: ${value.scale}`, templateId, offset);
  }
  ensureBounds(buf, offset, 17, templateId);
  const view = viewOf(buf);
  view.setBigUint64(offset, value.lo & U64_MASK, true);
  view.setBigInt64(offset + 8, value.hi, true);
  view.setUint8(offset + 16, value.scale);
}

/**
 * Convert a `Dec128` to an exact decimal string without floating-point rounding.
 */
export function dec128ToString(dec: Dec128): string {
  const mantissa = (dec.hi << 64n) | (dec.lo & U64_MASK);
  const negative = mantissa < 0n;
  const abs = negative ? -mantissa : mantissa;
  const digits = abs.toString(10);
  const sign = negative ? "-" : "";
  if (dec.scale === 0) {
    return `${sign}${digits}`;
  }
  if (digits.length <= dec.scale) {
    const padded = digits.padStart(dec.scale + 1, "0");
    return `${sign}0.${padded.slice(1)}`;
  }
  const splitIdx = digits.length - dec.scale;
  return `${sign}${digits.slice(0, splitIdx)}.${digits.slice(splitIdx)}`;
}

/**
 * Parse an exact decimal string (`^-?[0-9]+(\.[0-9]+)?$`) into `Dec128`.
 */
export function dec128FromString(input: string): Dec128 {
  const match = /^(-?)([0-9]+)(?:\.([0-9]+))?$/.exec(input);
  if (match === null) {
    throw new CodecError(`invalid decimal string: ${input}`);
  }
  const sign = match[1] === "-";
  const intPart = match[2] ?? "0";
  const fracPart = match[3] ?? "";
  const scale = fracPart.length;
  if (scale > 255) {
    throw new CodecError(`decimal scale exceeds 255: ${scale}`);
  }
  const abs = BigInt(`${intPart}${fracPart}`);
  const mantissa = sign ? -abs : abs;
  if (mantissa < I128_MIN || mantissa > I128_MAX) {
    throw new CodecError(`Dec128 mantissa out of range: ${input}`);
  }
  return {
    lo: mantissa & U64_MASK,
    hi: mantissa >> 64n,
    scale,
  };
}

/**
 * Read 4-byte `groupSizeEncoding` (`blockLength: u16 @0`, `numInGroup: u16 @2`, LE).
 */
export function readGroupSize(buf: Uint8Array, offset: number, templateId?: number): GroupSize {
  ensureBounds(buf, offset, 4, templateId);
  const view = viewOf(buf);
  return {
    blockLength: view.getUint16(offset, true),
    numInGroup: view.getUint16(offset + 2, true),
  };
}

/**
 * Write 4-byte `groupSizeEncoding` (`blockLength: u16 @0`, `numInGroup: u16 @2`, LE).
 */
export function writeGroupSize(
  buf: Uint8Array,
  offset: number,
  group: GroupSize,
  templateId?: number,
): void {
  ensureBounds(buf, offset, 4, templateId);
  const view = viewOf(buf);
  view.setUint16(offset, group.blockLength, true);
  view.setUint16(offset + 2, group.numInGroup, true);
}

/**
 * Read raw bytes of a `varStringEncoding` (`length: u16 @0`, `varData: u8[length] @2`, LE).
 */
export function readVarBytes(
  buf: Uint8Array,
  offset: number,
  templateId?: number,
): { readonly bytes: Uint8Array; readonly nextOffset: number } {
  ensureBounds(buf, offset, 2, templateId);
  const view = viewOf(buf);
  const length = view.getUint16(offset, true);
  ensureBounds(buf, offset + 2, length, templateId);
  const bytes = buf.slice(offset + 2, offset + 2 + length);
  return { bytes, nextOffset: offset + 2 + length };
}

/**
 * Read a UTF-8 string from a `varStringEncoding`.
 */
export function readVarString(
  buf: Uint8Array,
  offset: number,
  templateId?: number,
): { readonly value: string; readonly nextOffset: number } {
  const { bytes, nextOffset } = readVarBytes(buf, offset, templateId);
  return { value: UTF8_DECODER.decode(bytes), nextOffset };
}

/**
 * Write raw bytes as a `varStringEncoding` (`length: u16 @0`, `varData @2`, LE).
 */
export function writeVarBytes(
  buf: Uint8Array,
  offset: number,
  data: Uint8Array,
  templateId?: number,
): number {
  if (data.byteLength > 0xffff) {
    throw new CodecError(`varString length ${data.byteLength} exceeds u16 max`, templateId, offset);
  }
  ensureBounds(buf, offset, 2 + data.byteLength, templateId);
  const view = viewOf(buf);
  view.setUint16(offset, data.byteLength, true);
  buf.set(data, offset + 2);
  return offset + 2 + data.byteLength;
}

/**
 * Encode a UTF-8 string into bytes for `varStringEncoding`.
 */
export function encodeUtf8(value: string): Uint8Array {
  return UTF8_ENCODER.encode(value);
}

/**
 * Read a fixed-length NUL-padded ASCII/UTF-8 string.
 */
export function readFixedAscii(
  buf: Uint8Array,
  offset: number,
  length: number,
  templateId?: number,
): string {
  ensureBounds(buf, offset, length, templateId);
  let end = offset + length;
  while (end > offset && buf[end - 1] === 0) {
    end -= 1;
  }
  return UTF8_DECODER.decode(buf.subarray(offset, end));
}

/**
 * Write a fixed-length NUL-padded ASCII/UTF-8 string.
 */
export function writeFixedAscii(
  buf: Uint8Array,
  offset: number,
  length: number,
  value: string,
  templateId?: number,
): void {
  ensureBounds(buf, offset, length, templateId);
  const encoded = UTF8_ENCODER.encode(value);
  if (encoded.byteLength > length) {
    throw new CodecError(
      `fixed string length ${encoded.byteLength} exceeds field length ${length}`,
      templateId,
      offset,
    );
  }
  buf.fill(0, offset, offset + length);
  buf.set(encoded, offset);
}
