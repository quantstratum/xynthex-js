// SPDX-License-Identifier: MIT

import * as tls from "node:tls";
import type { Duplex } from "node:stream";
import { CodecError, HeartbeatTimeoutError, ProtocolError, SessionError } from "../errors.js";
import type { Dec128, SbeScopeValue } from "../types.js";
import {
  LenPrefixFrameBuffer,
  SBE_APP_SCHEMA_ID,
  SBE_APP_SCHEMA_VERSION,
  SBE_HEADER_LENGTH,
  encodeLenPrefixFrame,
  encodeUtf8,
  ensureBounds,
  readDec128,
  readFixedAscii,
  readGroupSize,
  readSbeHeader,
  readTicks128,
  readVarString,
  viewOf,
  writeGroupSize,
  writeSbeHeader,
  writeVarBytes,
} from "./codec.js";

export const DEFAULT_SBE_MD_HOST = "xynthex.quantstratum.com";
export const DEFAULT_SBE_MD_PORT = 9880;
export const DEFAULT_SBE_MD_HEARTBEAT_MS = 5_000;

export const SbeMdTemplate = {
  MdLogon: 1,
  MdLogonAck: 2,
  MdLogonReject: 3,
  Subscribe: 4,
  Unsubscribe: 5,
  SubscribeAck: 6,
  SubscribeReject: 7,
  InstrumentDefinition: 8,
  InstrumentStatus: 9,
  BookSnapshot: 10,
  BookDelta: 11,
  Trade: 12,
  Mark: 13,
  FundingRate: 14,
  IndexValue: 15,
  OptionForward: 16,
  Fixing: 17,
  Settlement: 18,
  RefSnapshot: 19,
  ReleaseEnd: 20,
  Heartbeat: 21,
  RunStatus: 22,
  RunEnded: 23,
  DefinitionsEnd: 24,
  BookOrders: 25,
} as const;

export interface SbeBookLevel {
  readonly side: number;
  readonly price: bigint;
  readonly qty: bigint;
}

export interface SbeBookOrder {
  readonly side: number;
  readonly price: bigint;
  readonly orderId: bigint;
  readonly qty: bigint;
}

export interface SbeMdSubscribeOptions {
  /** Request per-level resting order queues (`BookOrders (25)`) after each `BookSnapshot` and `BookDelta`. */
  readonly orders?: boolean;
}

export interface SbeRefForward {
  readonly expiry: bigint;
  readonly eventT: bigint;
  readonly value: Dec128;
}

export interface SbeRefFixing {
  readonly expiry: bigint;
  readonly k: bigint;
  readonly value: Dec128;
}

export type SbeMdMessage =
  | { readonly kind: "mdLogon"; readonly token: string }
  | {
      readonly kind: "mdLogonAck";
      readonly feed: number;
      readonly protocolVersion: number;
      readonly heartbeatMs: number;
      readonly snapshotPartLevels: number;
      readonly cashDecimals: number;
      readonly xyzQuantum: Dec128;
    }
  | { readonly kind: "mdLogonReject"; readonly reason: number }
  | {
      readonly kind: "subscribe";
      readonly requestId: number;
      readonly scope: number;
      readonly orders: boolean;
      readonly instruments: readonly number[];
    }
  | {
      readonly kind: "unsubscribe";
      readonly requestId: number;
      readonly scope: number;
      readonly instruments: readonly number[];
    }
  | { readonly kind: "subscribeAck"; readonly requestId: number }
  | {
      readonly kind: "subscribeReject";
      readonly requestId: number;
      readonly reason: number;
      readonly instrument: number;
    }
  | {
      readonly kind: "instrumentDefinition";
      readonly feedSeq: bigint;
      readonly releaseT: bigint;
      readonly defSeq: bigint;
      readonly eventT: bigint;
      readonly instrument: number;
      readonly symbol: string;
      readonly instrumentKind: number;
      readonly underlying: string;
      readonly quote: string;
      readonly settlement: string;
      readonly contractSize: Dec128;
      readonly tick: Dec128;
      readonly lot: Dec128;
      readonly minQty: bigint;
      readonly maxQty: bigint;
      readonly feeSchedule: number;
      readonly expiry: bigint;
      readonly listingTime: bigint;
      readonly strike: Dec128;
      readonly putCall: number;
      readonly status: number;
    }
  | {
      readonly kind: "instrumentStatus";
      readonly feedSeq: bigint;
      readonly releaseT: bigint;
      readonly defSeq: bigint;
      readonly eventT: bigint;
      readonly instrument: number;
      readonly status: number;
    }
  | {
      readonly kind: "bookSnapshot";
      readonly feedSeq: bigint;
      readonly releaseT: bigint;
      readonly instrument: number;
      readonly instSeq: bigint;
      readonly part: number;
      readonly lastPart: boolean;
      readonly levels: readonly SbeBookLevel[];
    }
  | {
      readonly kind: "bookDelta";
      readonly feedSeq: bigint;
      readonly releaseT: bigint;
      readonly instrument: number;
      readonly instSeq: bigint;
      readonly part: number;
      readonly lastPart: boolean;
      readonly levels: readonly SbeBookLevel[];
    }
  | {
      readonly kind: "trade";
      readonly feedSeq: bigint;
      readonly releaseT: bigint;
      readonly instrument: number;
      readonly instSeq: bigint;
      readonly eventT: bigint;
      readonly tradeId: bigint;
      readonly price: bigint;
      readonly qty: bigint;
      readonly takerSide: number;
    }
  | {
      readonly kind: "mark";
      readonly feedSeq: bigint;
      readonly releaseT: bigint;
      readonly instrument: number;
      readonly instSeq: bigint;
      readonly eventT: bigint;
      readonly value: Dec128;
      readonly hasOpenInterest: boolean;
      readonly openInterest: bigint;
    }
  | {
      readonly kind: "fundingRate";
      readonly feedSeq: bigint;
      readonly releaseT: bigint;
      readonly instrument: number;
      readonly instSeq: bigint;
      readonly eventT: bigint;
      readonly rate: Dec128;
      readonly premium: Dec128;
      readonly interest: Dec128;
      readonly mark: Dec128;
    }
  | {
      readonly kind: "indexValue";
      readonly feedSeq: bigint;
      readonly releaseT: bigint;
      readonly refSeq: bigint;
      readonly eventT: bigint;
      readonly value: Dec128;
      readonly stale: boolean;
    }
  | {
      readonly kind: "optionForward";
      readonly feedSeq: bigint;
      readonly releaseT: bigint;
      readonly refSeq: bigint;
      readonly eventT: bigint;
      readonly expiry: bigint;
      readonly value: Dec128;
    }
  | {
      readonly kind: "fixing";
      readonly feedSeq: bigint;
      readonly releaseT: bigint;
      readonly refSeq: bigint;
      readonly eventT: bigint;
      readonly expiry: bigint;
      readonly k: bigint;
      readonly value: Dec128;
    }
  | {
      readonly kind: "settlement";
      readonly feedSeq: bigint;
      readonly releaseT: bigint;
      readonly refSeq: bigint;
      readonly eventT: bigint;
      readonly expiry: bigint;
      readonly price: Dec128;
    }
  | {
      readonly kind: "refSnapshot";
      readonly feedSeq: bigint;
      readonly releaseT: bigint;
      readonly refSeq: bigint;
      readonly indexEventT: bigint;
      readonly indexValue: Dec128;
      readonly indexStale: boolean;
      readonly hasIndex: boolean;
      readonly forwards: readonly SbeRefForward[];
      readonly fixings: readonly SbeRefFixing[];
    }
  | { readonly kind: "releaseEnd"; readonly feedSeq: bigint; readonly releaseT: bigint }
  | { readonly kind: "heartbeat"; readonly feedSeq: bigint; readonly releaseT: bigint }
  | {
      readonly kind: "runStatus";
      readonly k: Dec128;
      readonly lagNs: bigint;
      readonly lateCount: bigint;
      readonly sealed: boolean;
    }
  | { readonly kind: "runEnded"; readonly feedSeq: bigint }
  | { readonly kind: "definitionsEnd"; readonly requestId: number; readonly defSeq: bigint }
  | {
      readonly kind: "bookOrders";
      readonly feedSeq: bigint;
      readonly releaseT: bigint;
      readonly instrument: number;
      readonly instSeq: bigint;
      readonly part: number;
      readonly lastPart: boolean;
      readonly orders: readonly SbeBookOrder[];
    };

export function encodeMdLogon(token: string): Uint8Array {
  const tokenBytes = encodeUtf8(token);
  const buf = new Uint8Array(SBE_HEADER_LENGTH + 2 + tokenBytes.byteLength);
  writeSbeHeader(buf, 0, {
    blockLength: 0,
    templateId: SbeMdTemplate.MdLogon,
    schemaId: SBE_APP_SCHEMA_ID,
    version: SBE_APP_SCHEMA_VERSION,
  });
  writeVarBytes(buf, SBE_HEADER_LENGTH, tokenBytes, SbeMdTemplate.MdLogon);
  return buf;
}

function encodeSubscribeFrame(
  requestId: number,
  scope: SbeScopeValue,
  instruments: readonly number[],
  orders: boolean,
): Uint8Array {
  const blockLength = 6;
  const groupBytes = 4 + instruments.length * 4;
  const buf = new Uint8Array(SBE_HEADER_LENGTH + blockLength + groupBytes);
  writeSbeHeader(buf, 0, {
    blockLength,
    templateId: SbeMdTemplate.Subscribe,
    schemaId: SBE_APP_SCHEMA_ID,
    version: SBE_APP_SCHEMA_VERSION,
  });
  const view = viewOf(buf);
  const base = SBE_HEADER_LENGTH;
  view.setUint32(base, requestId, true);
  view.setUint8(base + 4, scope);
  view.setUint8(base + 5, orders ? 1 : 0);
  let pos = base + blockLength;
  writeGroupSize(buf, pos, { blockLength: 4, numInGroup: instruments.length }, SbeMdTemplate.Subscribe);
  pos += 4;
  for (const inst of instruments) {
    view.setUint32(pos, inst, true);
    pos += 4;
  }
  return buf;
}

function encodeUnsubscribeFrame(
  requestId: number,
  scope: SbeScopeValue,
  instruments: readonly number[],
): Uint8Array {
  const blockLength = 5;
  const groupBytes = 4 + instruments.length * 4;
  const buf = new Uint8Array(SBE_HEADER_LENGTH + blockLength + groupBytes);
  writeSbeHeader(buf, 0, {
    blockLength,
    templateId: SbeMdTemplate.Unsubscribe,
    schemaId: SBE_APP_SCHEMA_ID,
    version: SBE_APP_SCHEMA_VERSION,
  });
  const view = viewOf(buf);
  const base = SBE_HEADER_LENGTH;
  view.setUint32(base, requestId, true);
  view.setUint8(base + 4, scope);
  let pos = base + blockLength;
  writeGroupSize(buf, pos, { blockLength: 4, numInGroup: instruments.length }, SbeMdTemplate.Unsubscribe);
  pos += 4;
  for (const inst of instruments) {
    view.setUint32(pos, inst, true);
    pos += 4;
  }
  return buf;
}

export function encodeMdSubscribe(
  requestId: number,
  scope: SbeScopeValue,
  instrumentsOrOptions?: readonly number[] | SbeMdSubscribeOptions,
  options?: SbeMdSubscribeOptions,
): Uint8Array {
  let instruments: readonly number[] = [];
  let opts: SbeMdSubscribeOptions | undefined = options;
  if (Array.isArray(instrumentsOrOptions)) {
    instruments = instrumentsOrOptions;
  } else if (instrumentsOrOptions !== undefined) {
    opts = instrumentsOrOptions as SbeMdSubscribeOptions;
  }
  return encodeSubscribeFrame(requestId, scope, instruments, opts?.orders === true);
}

export function encodeMdUnsubscribe(
  requestId: number,
  scope: SbeScopeValue,
  instruments: readonly number[] = [],
): Uint8Array {
  return encodeUnsubscribeFrame(requestId, scope, instruments);
}

function decodeBookLevels(
  buf: Uint8Array,
  offset: number,
  templateId: number,
): readonly SbeBookLevel[] {
  const group = readGroupSize(buf, offset, templateId);
  if (group.blockLength < 25) {
    throw new CodecError(
      `book levels group blockLength ${group.blockLength} < 25`,
      templateId,
      offset,
    );
  }
  let pos = offset + 4;
  const levels: SbeBookLevel[] = [];
  const view = viewOf(buf);
  for (let i = 0; i < group.numInGroup; i++) {
    ensureBounds(buf, pos, group.blockLength, templateId);
    levels.push({
      side: view.getUint8(pos),
      price: readTicks128(buf, pos + 1, templateId),
      qty: view.getBigUint64(pos + 17, true),
    });
    pos += group.blockLength;
  }
  return levels;
}

function decodeBookOrders(
  buf: Uint8Array,
  offset: number,
  templateId: number,
): readonly SbeBookOrder[] {
  const group = readGroupSize(buf, offset, templateId);
  if (group.blockLength < 33) {
    throw new CodecError(
      `book orders group blockLength ${group.blockLength} < 33`,
      templateId,
      offset,
    );
  }
  let pos = offset + 4;
  const orders: SbeBookOrder[] = [];
  const view = viewOf(buf);
  for (let i = 0; i < group.numInGroup; i++) {
    ensureBounds(buf, pos, group.blockLength, templateId);
    orders.push({
      side: view.getUint8(pos),
      price: readTicks128(buf, pos + 1, templateId),
      orderId: view.getBigUint64(pos + 17, true),
      qty: view.getBigUint64(pos + 25, true),
    });
    pos += group.blockLength;
  }
  return orders;
}

/**
 * Decode an SBE-MD message (Schema `22617`, Version `6`, backward-compatible with v5/v4, Templates `1`..`25`).
 */
export function decodeSbeMdMessage(buf: Uint8Array): SbeMdMessage {
  const hdr = readSbeHeader(buf, 0);
  if (hdr.schemaId !== SBE_APP_SCHEMA_ID) {
    throw new CodecError(
      `unexpected sbe-md schemaId ${hdr.schemaId}, expected ${SBE_APP_SCHEMA_ID}`,
      hdr.templateId,
      4,
    );
  }
  const base = SBE_HEADER_LENGTH;
  ensureBounds(buf, base, hdr.blockLength, hdr.templateId);
  const view = viewOf(buf);
  const tail = base + hdr.blockLength;

  switch (hdr.templateId) {
    case SbeMdTemplate.MdLogon: {
      const { value: token } = readVarString(buf, tail, hdr.templateId);
      return { kind: "mdLogon", token };
    }
    case SbeMdTemplate.MdLogonAck: {
      ensureBounds(buf, base, 37, hdr.templateId);
      return {
        kind: "mdLogonAck",
        feed: view.getUint32(base, true),
        protocolVersion: view.getUint32(base + 4, true),
        heartbeatMs: view.getUint32(base + 8, true),
        snapshotPartLevels: view.getUint32(base + 12, true),
        cashDecimals: view.getUint32(base + 16, true),
        xyzQuantum: readDec128(buf, base + 20, hdr.templateId),
      };
    }
    case SbeMdTemplate.MdLogonReject: {
      ensureBounds(buf, base, 2, hdr.templateId);
      return { kind: "mdLogonReject", reason: view.getUint16(base, true) };
    }
    case SbeMdTemplate.Subscribe: {
      ensureBounds(buf, base, 5, hdr.templateId);
      const requestId = view.getUint32(base, true);
      const scope = view.getUint8(base + 4);
      const orders = hdr.version >= 6 && hdr.blockLength >= 6 ? view.getUint8(base + 5) !== 0 : false;
      const group = readGroupSize(buf, tail, hdr.templateId);
      if (group.blockLength < 4) {
        throw new CodecError(`instruments group blockLength ${group.blockLength} < 4`, hdr.templateId, tail);
      }
      let pos = tail + 4;
      const instruments: number[] = [];
      for (let i = 0; i < group.numInGroup; i++) {
        ensureBounds(buf, pos, group.blockLength, hdr.templateId);
        instruments.push(view.getUint32(pos, true));
        pos += group.blockLength;
      }
      return {
        kind: "subscribe",
        requestId,
        scope,
        orders,
        instruments,
      };
    }
    case SbeMdTemplate.Unsubscribe: {
      ensureBounds(buf, base, 5, hdr.templateId);
      const requestId = view.getUint32(base, true);
      const scope = view.getUint8(base + 4);
      const group = readGroupSize(buf, tail, hdr.templateId);
      if (group.blockLength < 4) {
        throw new CodecError(`instruments group blockLength ${group.blockLength} < 4`, hdr.templateId, tail);
      }
      let pos = tail + 4;
      const instruments: number[] = [];
      for (let i = 0; i < group.numInGroup; i++) {
        ensureBounds(buf, pos, group.blockLength, hdr.templateId);
        instruments.push(view.getUint32(pos, true));
        pos += group.blockLength;
      }
      return {
        kind: "unsubscribe",
        requestId,
        scope,
        instruments,
      };
    }
    case SbeMdTemplate.SubscribeAck: {
      ensureBounds(buf, base, 4, hdr.templateId);
      return { kind: "subscribeAck", requestId: view.getUint32(base, true) };
    }
    case SbeMdTemplate.SubscribeReject: {
      ensureBounds(buf, base, 10, hdr.templateId);
      return {
        kind: "subscribeReject",
        requestId: view.getUint32(base, true),
        reason: view.getUint16(base + 4, true),
        instrument: view.getUint32(base + 6, true),
      };
    }
    case SbeMdTemplate.InstrumentDefinition: {
      ensureBounds(buf, base, 199, hdr.templateId);
      return {
        kind: "instrumentDefinition",
        feedSeq: view.getBigUint64(base, true),
        releaseT: view.getBigUint64(base + 8, true),
        defSeq: view.getBigUint64(base + 16, true),
        eventT: view.getBigUint64(base + 24, true),
        instrument: view.getUint32(base + 32, true),
        symbol: readFixedAscii(buf, base + 36, 32, hdr.templateId),
        instrumentKind: view.getUint8(base + 68),
        underlying: readFixedAscii(buf, base + 69, 8, hdr.templateId),
        quote: readFixedAscii(buf, base + 77, 8, hdr.templateId),
        settlement: readFixedAscii(buf, base + 85, 8, hdr.templateId),
        contractSize: readDec128(buf, base + 93, hdr.templateId),
        tick: readDec128(buf, base + 110, hdr.templateId),
        lot: readDec128(buf, base + 127, hdr.templateId),
        minQty: view.getBigUint64(base + 144, true),
        maxQty: view.getBigUint64(base + 152, true),
        feeSchedule: view.getUint32(base + 160, true),
        expiry: view.getBigUint64(base + 164, true),
        listingTime: view.getBigUint64(base + 172, true),
        strike: readDec128(buf, base + 180, hdr.templateId),
        putCall: view.getUint8(base + 197),
        status: view.getUint8(base + 198),
      };
    }
    case SbeMdTemplate.InstrumentStatus: {
      ensureBounds(buf, base, 37, hdr.templateId);
      return {
        kind: "instrumentStatus",
        feedSeq: view.getBigUint64(base, true),
        releaseT: view.getBigUint64(base + 8, true),
        defSeq: view.getBigUint64(base + 16, true),
        eventT: view.getBigUint64(base + 24, true),
        instrument: view.getUint32(base + 32, true),
        status: view.getUint8(base + 36),
      };
    }
    case SbeMdTemplate.BookSnapshot:
    case SbeMdTemplate.BookDelta: {
      ensureBounds(buf, base, 33, hdr.templateId);
      const levels = decodeBookLevels(buf, tail, hdr.templateId);
      return {
        kind: hdr.templateId === SbeMdTemplate.BookSnapshot ? "bookSnapshot" : "bookDelta",
        feedSeq: view.getBigUint64(base, true),
        releaseT: view.getBigUint64(base + 8, true),
        instrument: view.getUint32(base + 16, true),
        instSeq: view.getBigUint64(base + 20, true),
        part: view.getUint32(base + 28, true),
        lastPart: view.getUint8(base + 32) !== 0,
        levels,
      };
    }
    case SbeMdTemplate.Trade: {
      ensureBounds(buf, base, 69, hdr.templateId);
      return {
        kind: "trade",
        feedSeq: view.getBigUint64(base, true),
        releaseT: view.getBigUint64(base + 8, true),
        instrument: view.getUint32(base + 16, true),
        instSeq: view.getBigUint64(base + 20, true),
        eventT: view.getBigUint64(base + 28, true),
        tradeId: view.getBigUint64(base + 36, true),
        price: readTicks128(buf, base + 44, hdr.templateId),
        qty: view.getBigUint64(base + 60, true),
        takerSide: view.getUint8(base + 68),
      };
    }
    case SbeMdTemplate.Mark: {
      ensureBounds(buf, base, 53, hdr.templateId);
      const hasOiFields = hdr.blockLength >= 62;
      return {
        kind: "mark",
        feedSeq: view.getBigUint64(base, true),
        releaseT: view.getBigUint64(base + 8, true),
        instrument: view.getUint32(base + 16, true),
        instSeq: view.getBigUint64(base + 20, true),
        eventT: view.getBigUint64(base + 28, true),
        value: readDec128(buf, base + 36, hdr.templateId),
        hasOpenInterest: hasOiFields ? view.getUint8(base + 53) !== 0 : false,
        openInterest: hasOiFields ? view.getBigUint64(base + 54, true) : 0n,
      };
    }
    case SbeMdTemplate.FundingRate: {
      ensureBounds(buf, base, 104, hdr.templateId);
      return {
        kind: "fundingRate",
        feedSeq: view.getBigUint64(base, true),
        releaseT: view.getBigUint64(base + 8, true),
        instrument: view.getUint32(base + 16, true),
        instSeq: view.getBigUint64(base + 20, true),
        eventT: view.getBigUint64(base + 28, true),
        rate: readDec128(buf, base + 36, hdr.templateId),
        premium: readDec128(buf, base + 53, hdr.templateId),
        interest: readDec128(buf, base + 70, hdr.templateId),
        mark: readDec128(buf, base + 87, hdr.templateId),
      };
    }
    case SbeMdTemplate.IndexValue: {
      ensureBounds(buf, base, 50, hdr.templateId);
      return {
        kind: "indexValue",
        feedSeq: view.getBigUint64(base, true),
        releaseT: view.getBigUint64(base + 8, true),
        refSeq: view.getBigUint64(base + 16, true),
        eventT: view.getBigUint64(base + 24, true),
        value: readDec128(buf, base + 32, hdr.templateId),
        stale: view.getUint8(base + 49) !== 0,
      };
    }
    case SbeMdTemplate.OptionForward: {
      ensureBounds(buf, base, 57, hdr.templateId);
      return {
        kind: "optionForward",
        feedSeq: view.getBigUint64(base, true),
        releaseT: view.getBigUint64(base + 8, true),
        refSeq: view.getBigUint64(base + 16, true),
        eventT: view.getBigUint64(base + 24, true),
        expiry: view.getBigUint64(base + 32, true),
        value: readDec128(buf, base + 40, hdr.templateId),
      };
    }
    case SbeMdTemplate.Fixing: {
      ensureBounds(buf, base, 65, hdr.templateId);
      return {
        kind: "fixing",
        feedSeq: view.getBigUint64(base, true),
        releaseT: view.getBigUint64(base + 8, true),
        refSeq: view.getBigUint64(base + 16, true),
        eventT: view.getBigUint64(base + 24, true),
        expiry: view.getBigUint64(base + 32, true),
        k: view.getBigUint64(base + 40, true),
        value: readDec128(buf, base + 48, hdr.templateId),
      };
    }
    case SbeMdTemplate.Settlement: {
      ensureBounds(buf, base, 57, hdr.templateId);
      return {
        kind: "settlement",
        feedSeq: view.getBigUint64(base, true),
        releaseT: view.getBigUint64(base + 8, true),
        refSeq: view.getBigUint64(base + 16, true),
        eventT: view.getBigUint64(base + 24, true),
        expiry: view.getBigUint64(base + 32, true),
        price: readDec128(buf, base + 40, hdr.templateId),
      };
    }
    case SbeMdTemplate.RefSnapshot: {
      ensureBounds(buf, base, 51, hdr.templateId);
      let pos = tail;
      const fwdGroup = readGroupSize(buf, pos, hdr.templateId);
      if (fwdGroup.blockLength < 33) {
        throw new CodecError(`forwards group blockLength ${fwdGroup.blockLength} < 33`, hdr.templateId, pos);
      }
      pos += 4;
      const forwards: SbeRefForward[] = [];
      for (let i = 0; i < fwdGroup.numInGroup; i++) {
        ensureBounds(buf, pos, fwdGroup.blockLength, hdr.templateId);
        forwards.push({
          expiry: view.getBigUint64(pos, true),
          eventT: view.getBigUint64(pos + 8, true),
          value: readDec128(buf, pos + 16, hdr.templateId),
        });
        pos += fwdGroup.blockLength;
      }

      const fixGroup = readGroupSize(buf, pos, hdr.templateId);
      if (fixGroup.blockLength < 33) {
        throw new CodecError(`fixings group blockLength ${fixGroup.blockLength} < 33`, hdr.templateId, pos);
      }
      pos += 4;
      const fixings: SbeRefFixing[] = [];
      for (let i = 0; i < fixGroup.numInGroup; i++) {
        ensureBounds(buf, pos, fixGroup.blockLength, hdr.templateId);
        fixings.push({
          expiry: view.getBigUint64(pos, true),
          k: view.getBigUint64(pos + 8, true),
          value: readDec128(buf, pos + 16, hdr.templateId),
        });
        pos += fixGroup.blockLength;
      }

      return {
        kind: "refSnapshot",
        feedSeq: view.getBigUint64(base, true),
        releaseT: view.getBigUint64(base + 8, true),
        refSeq: view.getBigUint64(base + 16, true),
        indexEventT: view.getBigUint64(base + 24, true),
        indexValue: readDec128(buf, base + 32, hdr.templateId),
        indexStale: view.getUint8(base + 49) !== 0,
        hasIndex: view.getUint8(base + 50) !== 0,
        forwards,
        fixings,
      };
    }
    case SbeMdTemplate.ReleaseEnd: {
      ensureBounds(buf, base, 16, hdr.templateId);
      return {
        kind: "releaseEnd",
        feedSeq: view.getBigUint64(base, true),
        releaseT: view.getBigUint64(base + 8, true),
      };
    }
    case SbeMdTemplate.Heartbeat: {
      ensureBounds(buf, base, 16, hdr.templateId);
      return {
        kind: "heartbeat",
        feedSeq: view.getBigUint64(base, true),
        releaseT: view.getBigUint64(base + 8, true),
      };
    }
    case SbeMdTemplate.RunStatus: {
      ensureBounds(buf, base, 34, hdr.templateId);
      return {
        kind: "runStatus",
        k: readDec128(buf, base, hdr.templateId),
        lagNs: view.getBigUint64(base + 17, true),
        lateCount: view.getBigUint64(base + 25, true),
        sealed: view.getUint8(base + 33) !== 0,
      };
    }
    case SbeMdTemplate.RunEnded: {
      ensureBounds(buf, base, 8, hdr.templateId);
      return { kind: "runEnded", feedSeq: view.getBigUint64(base, true) };
    }
    case SbeMdTemplate.DefinitionsEnd: {
      ensureBounds(buf, base, 12, hdr.templateId);
      return {
        kind: "definitionsEnd",
        requestId: view.getUint32(base, true),
        defSeq: view.getBigUint64(base + 4, true),
      };
    }
    case SbeMdTemplate.BookOrders: {
      ensureBounds(buf, base, 33, hdr.templateId);
      const orders = decodeBookOrders(buf, tail, hdr.templateId);
      return {
        kind: "bookOrders",
        feedSeq: view.getBigUint64(base, true),
        releaseT: view.getBigUint64(base + 8, true),
        instrument: view.getUint32(base + 16, true),
        instSeq: view.getBigUint64(base + 20, true),
        part: view.getUint32(base + 28, true),
        lastPart: view.getUint8(base + 32) !== 0,
        orders,
      };
    }
    default:
      throw new CodecError(`unknown sbe-md templateId ${hdr.templateId}`, hdr.templateId, 2);
  }
}

export interface SbeMdClientOptions {
  readonly host?: string;
  readonly port?: number;
  readonly token: string;
  readonly handshakeTimeoutMs?: number;
  readonly tlsOptions?: tls.ConnectionOptions;
  /** Optional override for silent-cut detection in milliseconds (default: `3 * MdLogonAck.heartbeatMs`, fallback `15000`). */
  readonly livenessTimeoutMs?: number;
  /** Optional custom Duplex stream factory for unit tests. */
  readonly connectTransport?: () => Promise<Duplex>;
}

interface MdWaiter {
  readonly resolve: (result: IteratorResult<SbeMdMessage>) => void;
  readonly reject: (err: unknown) => void;
}

/**
 * Zero-dependency SBE Market Data client over TLS (`xynthex.quantstratum.com:9880`).
 */
export class SbeMdClient {
  private readonly host: string;
  private readonly port: number;
  private readonly token: string;
  private readonly handshakeTimeoutMs: number;
  private readonly tlsOptions: tls.ConnectionOptions;
  private readonly livenessTimeoutMs: number | undefined;
  private readonly connectTransport: (() => Promise<Duplex>) | undefined;

  private socket: Duplex | undefined;
  private closed = false;
  private terminalError: Error | undefined;
  private activeLivenessTimeoutMs: number | undefined;
  private livenessTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly frameBuffer = new LenPrefixFrameBuffer();

  private readonly messageListeners = new Set<(msg: SbeMdMessage) => void>();
  private readonly errorListeners = new Set<(err: Error) => void>();
  private readonly queue: SbeMdMessage[] = [];
  private readonly waiters: MdWaiter[] = [];

  public constructor(options: SbeMdClientOptions) {
    this.host = options.host ?? DEFAULT_SBE_MD_HOST;
    this.port = options.port ?? DEFAULT_SBE_MD_PORT;
    this.token = options.token;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? 5_000;
    this.tlsOptions = options.tlsOptions ?? {};
    if (
      options.livenessTimeoutMs !== undefined &&
      (!Number.isFinite(options.livenessTimeoutMs) || options.livenessTimeoutMs <= 0)
    ) {
      throw new SessionError(
        `sbe-md livenessTimeoutMs must be a positive finite number, got ${options.livenessTimeoutMs}`,
      );
    }
    this.livenessTimeoutMs = options.livenessTimeoutMs;
    this.connectTransport = options.connectTransport;
  }

  /**
   * Connect over TLS, send `MdLogon (1)`, and wait for `MdLogonAck (2)`.
   */
  public async connect(): Promise<Extract<SbeMdMessage, { readonly kind: "mdLogonAck" }>> {
    if (this.socket !== undefined) {
      throw new SessionError("sbe-md client is already connected");
    }
    this.closed = false;
    this.terminalError = undefined;
    this.clearLivenessTimer();
    this.activeLivenessTimeoutMs = undefined;
    this.queue.length = 0;

    const sock =
      this.connectTransport !== undefined
        ? await this.connectTransport()
        : await new Promise<tls.TLSSocket>((resolve, reject) => {
            const s = tls.connect({
              host: this.host,
              port: this.port,
              servername: this.host,
              rejectUnauthorized: true,
              ...this.tlsOptions,
            });
            const onError = (err: Error): void => {
              reject(new SessionError(`sbe-md tls connect failed: ${err.message}`, undefined, { cause: err }));
            };
            s.once("error", onError);
            s.once("secureConnect", () => {
              s.off("error", onError);
              resolve(s);
            });
          });

    this.socket = sock;

    sock.on("data", (chunk: Buffer | Uint8Array) => {
      try {
        const frames = this.frameBuffer.push(chunk);
        for (const frame of frames) {
          this.dispatch(decodeSbeMdMessage(frame));
        }
      } catch (err: unknown) {
        const wrapped =
          err instanceof Error
            ? err
            : new ProtocolError("sbe-md decode error", "sbe-md", { cause: err });
        this.emitError(wrapped);
      }
    });

    sock.on("error", (err: Error) => {
      this.emitError(new SessionError(`sbe-md transport error: ${err.message}`, undefined, { cause: err }));
    });

    sock.on("close", () => {
      this.clearLivenessTimer();
      this.closed = true;
      this.socket = undefined;
      while (this.waiters.length > 0) {
        const w = this.waiters.shift();
        if (w !== undefined) {
          if (this.terminalError !== undefined) {
            w.reject(this.terminalError);
          } else {
            w.resolve({ value: undefined, done: true });
          }
        }
      }
    });

    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          unsub();
          this.close();
          reject(new SessionError(`sbe-md logon timed out after ${this.handshakeTimeoutMs} ms`));
        }
      }, this.handshakeTimeoutMs);

      const unsub = this.onMessage((msg) => {
        if (settled) {
          return;
        }
        if (msg.kind === "mdLogonAck") {
          settled = true;
          clearTimeout(timer);
          unsub();
          const heartbeatMs =
            msg.heartbeatMs > 0 ? msg.heartbeatMs : DEFAULT_SBE_MD_HEARTBEAT_MS;
          this.activeLivenessTimeoutMs = this.livenessTimeoutMs ?? 3 * heartbeatMs;
          this.resetLivenessTimer();
          resolve(msg);
        } else if (msg.kind === "mdLogonReject") {
          settled = true;
          clearTimeout(timer);
          unsub();
          reject(new SessionError(`sbe-md logon rejected (reason ${msg.reason})`, msg.reason));
        }
      });

      this.writePayload(encodeMdLogon(this.token));
    });
  }

  public subscribe(
    requestId: number,
    scope: SbeScopeValue,
    instrumentsOrOptions?: readonly number[] | SbeMdSubscribeOptions,
    options?: SbeMdSubscribeOptions,
  ): void {
    this.writePayload(encodeMdSubscribe(requestId, scope, instrumentsOrOptions, options));
  }

  public unsubscribe(
    requestId: number,
    scope: SbeScopeValue,
    instruments: readonly number[] = [],
  ): void {
    this.writePayload(encodeMdUnsubscribe(requestId, scope, instruments));
  }

  public onMessage(listener: (msg: SbeMdMessage) => void): () => void {
    this.messageListeners.add(listener);
    return () => {
      this.messageListeners.delete(listener);
    };
  }

  public onError(listener: (err: Error) => void): () => void {
    this.errorListeners.add(listener);
    return () => {
      this.errorListeners.delete(listener);
    };
  }

  public messages(): AsyncIterableIterator<SbeMdMessage> {
    const iterator: AsyncIterableIterator<SbeMdMessage> = {
      next: (): Promise<IteratorResult<SbeMdMessage>> => {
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
        return new Promise<IteratorResult<SbeMdMessage>>((resolve, reject) => {
          this.waiters.push({ resolve, reject });
        });
      },
      [Symbol.asyncIterator](): AsyncIterableIterator<SbeMdMessage> {
        return iterator;
      },
    };
    return iterator;
  }

  public close(): void {
    this.clearLivenessTimer();
    this.closed = true;
    if (this.socket !== undefined) {
      this.socket.end();
      this.socket.destroy();
      this.socket = undefined;
    }
  }

  private writePayload(payload: Uint8Array): void {
    if (this.terminalError !== undefined) {
      throw this.terminalError;
    }
    if (this.socket === undefined || this.closed) {
      throw new SessionError("sbe-md transport is not connected");
    }
    this.socket.write(encodeLenPrefixFrame(payload));
  }

  private dispatch(msg: SbeMdMessage): void {
    if (this.terminalError !== undefined) {
      return;
    }
    this.resetLivenessTimer();
    for (const listener of this.messageListeners) {
      listener(msg);
    }
    const waiter = this.waiters.shift();
    if (waiter !== undefined) {
      waiter.resolve({ value: msg, done: false });
    } else {
      this.queue.push(msg);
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
    const err = new HeartbeatTimeoutError("sbe-md", timeoutMs);
    this.terminalError = err;
    this.closed = true;
    this.emitError(err);
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      if (waiter !== undefined) {
        waiter.reject(err);
      }
    }
    const sock = this.socket;
    this.socket = undefined;
    if (sock !== undefined) {
      sock.destroy();
    }
  }

  private emitError(err: Error): void {
    for (const listener of this.errorListeners) {
      listener(err);
    }
  }
}
