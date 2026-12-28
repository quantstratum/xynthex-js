// SPDX-License-Identifier: MIT

import * as crypto from "node:crypto";
import * as tls from "node:tls";
import type { Duplex } from "node:stream";
import { CodecError, HeartbeatTimeoutError, ProtocolError, SessionError } from "../errors.js";
import type {
  Dec128,
  FixpFlowTypeValue,
  MassCancelScopeValue,
  MassCancelSideValue,
  PositionSide,
  SbeCancelByValue,
  SbeCodValue,
  SbeOrdTypeValue,
  SbePositionSideValue,
  SbeSideValue,
  SbeTifValue,
  SbeTriggerOpValue,
  SbeTriggerSourceValue,
} from "../types.js";
import {
  EXEC_INST_LONG_LEG,
  EXEC_INST_SHORT_LEG,
  FixpFlowType,
  MassCancelSide,
  SbeCod,
} from "../types.js";
import {
  FIXP_SCHEMA_ID,
  SBE_APP_SCHEMA_ID,
  SBE_APP_SCHEMA_VERSION,
  SBE_HEADER_LENGTH,
  SofhFrameBuffer,
  encodeSofhFrame,
  encodeUtf8,
  ensureBounds,
  readDec128,
  readQuanta128,
  readSbeHeader,
  readTicks128,
  readVarString,
  viewOf,
  writeSbeHeader,
  writeTicks128,
  writeVarBytes,
  type SbeHeader,
} from "./codec.js";
import {
  decodeFixpMessage,
  encodeFixpEstablish,
  encodeFixpNegotiate,
  encodeFixpSequence,
  encodeFixpTerminate,
  encodeFixpUnsequencedHeartbeat,
  type FixpMessage,
} from "./fixp.js";

export const DEFAULT_SBE_OE_HOST = "xynthex.quantstratum.com";
export const DEFAULT_SBE_OE_PORT = 9879;

const NEGOTIATION_REJECT_CODES: Readonly<Record<number, string>> = {
  0: "Credentials",
  1: "FlowTypeNotSupported",
  2: "DuplicateId",
  3: "Unspecified",
};

const ESTABLISHMENT_REJECT_CODES: Readonly<Record<number, string>> = {
  0: "Unnegotiated",
  1: "AlreadyEstablished",
  2: "SessionBlocked",
  3: "KeepaliveInterval",
  4: "Credentials",
  5: "Unspecified",
};

/**
 * Look up the FIXP `NegotiationReject` code name (`0..3`), or return the numeric code as a string if unknown.
 */
export function negotiationRejectCodeName(code: number): string {
  return NEGOTIATION_REJECT_CODES[code] ?? String(code);
}

/**
 * Look up the FIXP `EstablishmentReject` code name (`0..5`), or return the numeric code as a string if unknown.
 */
export function establishmentRejectCodeName(code: number): string {
  return ESTABLISHMENT_REJECT_CODES[code] ?? String(code);
}

function formatFixpReject(
  step: "Negotiate" | "Establish",
  code: number,
  reason: string,
): string {
  const names = step === "Negotiate" ? NEGOTIATION_REJECT_CODES : ESTABLISHMENT_REJECT_CODES;
  const known = names[code];
  const label = known !== undefined ? `${known}, code ${code}` : `code ${code}`;
  const trimmed = reason.trim();
  return trimmed.length > 0
    ? `fixp ${step} rejected (${label}): ${trimmed}`
    : `fixp ${step} rejected (${label})`;
}

export const SbeOeTemplate = {
  Credentials: 100,
  NewOrder: 101,
  CancelOrder: 102,
  ReplaceOrder: 103,
  ReportReplayRequest: 104,
  PlaceTrigger: 105,
  CancelTrigger: 106,
  MassCancel: 107,
  SessionInfo: 110,
  OrderAccepted: 111,
  OrderRejected: 112,
  Fill: 113,
  OrderDone: 114,
  OrderReplaced: 115,
  ReplaceRejected: 116,
  CancelRejected: 117,
  EdgeReject: 118,
  ReplayGap: 119,
  ReplayComplete: 120,
  SessionClosed: 121,
  AdlClose: 122,
  LiquidationStatus: 123,
  OrderRunEnded: 124,
  TriggerAccepted: 125,
  TriggerRejected: 126,
  TriggerFired: 127,
  TriggerCancelled: 128,
  TriggerDeferred: 129,
  MassCancelReport: 130,
} as const;

export interface SbeReportHeader {
  readonly acctSeq: bigint;
  readonly seq: bigint;
  readonly index: number;
  readonly t: bigint;
  readonly session: number;
  readonly replayed: boolean;
}

export interface SbeOrderHeader extends SbeReportHeader {
  readonly orderId: bigint;
  readonly clOrdId: bigint;
  readonly instrument: number;
  readonly side: number;
  readonly cumQty: bigint;
  readonly cumCash: bigint;
  readonly leaves: bigint;
  readonly status: number;
}

export type SbeOeMessage =
  | {
      readonly kind: "credentials";
      readonly account: number;
      readonly cod: number;
      readonly secret: string;
    }
  | {
      readonly kind: "newOrder";
      readonly clOrdId: bigint;
      readonly instrument: number;
      readonly side: number;
      readonly qty: bigint;
      readonly ordType: number;
      readonly price: bigint;
      readonly tif: number;
      readonly execInst: number;
      readonly displayQty: bigint;
    }
  | {
      readonly kind: "cancelOrder";
      readonly by: number;
      readonly orderId: bigint;
      readonly clOrdId: bigint;
    }
  | {
      readonly kind: "replaceOrder";
      readonly by: number;
      readonly orderId: bigint;
      readonly clOrdId: bigint;
      readonly price: bigint;
      readonly qty: bigint;
    }
  | { readonly kind: "reportReplayRequest"; readonly from: bigint }
  | {
      readonly kind: "placeTrigger";
      readonly clOrdId: bigint;
      readonly instrument: number;
      readonly side: number;
      readonly qty: bigint;
      readonly source: number;
      readonly op: number;
      readonly level: bigint;
      readonly ordType: number;
      readonly price: bigint;
      readonly tif: number;
      readonly reduceOnly: boolean;
      readonly oco: bigint;
      readonly positionSide: number;
    }
  | { readonly kind: "cancelTrigger"; readonly clOrdId: bigint }
  | {
      readonly kind: "massCancel";
      readonly scope: number;
      readonly instrument: number;
      readonly side: number;
      readonly triggers: boolean;
    }
  | {
      readonly kind: "sessionInfo";
      readonly session: number;
      readonly account: number;
      readonly cod: number;
      readonly cashDecimals: number;
      readonly xyzQuantum: Dec128;
    }
  | (SbeOrderHeader & {
      readonly kind: "orderAccepted";
      readonly reqRef: bigint;
      readonly reqSession: number;
      readonly limit: bigint;
      readonly positionSide: number;
      readonly displayQty: bigint;
    })
  | (SbeOrderHeader & {
      readonly kind: "orderRejected";
      readonly reqRef: bigint;
      readonly reqSession: number;
      readonly reason: number;
      readonly subCode: number;
      readonly positionSide: number;
      readonly text: string;
    })
  | (SbeOrderHeader & {
      readonly kind: "fill";
      readonly tradeId: bigint;
      readonly liquidity: number;
      readonly price: bigint;
      readonly qty: bigint;
      readonly fee: bigint;
      readonly positionSide: number;
    })
  | (SbeOrderHeader & {
      readonly kind: "orderDone";
      readonly terminal: number;
      readonly cancelReason: number;
      readonly reqRef: bigint;
      readonly reqSession: number;
      readonly positionSide: number;
    })
  | (SbeOrderHeader & {
      readonly kind: "orderReplaced";
      readonly reqRef: bigint;
      readonly reqSession: number;
      readonly price: bigint;
      readonly qty: bigint;
      readonly positionSide: number;
    })
  | (SbeOrderHeader & {
      readonly kind: "replaceRejected";
      readonly reqRef: bigint;
      readonly reqSession: number;
      readonly reason: number;
      readonly subCode: number;
      readonly positionSide: number;
    })
  | (SbeOrderHeader & {
      readonly kind: "cancelRejected";
      readonly reqRef: bigint;
      readonly reqSession: number;
      readonly reason: number;
      readonly positionSide: number;
    })
  | {
      readonly kind: "edgeReject";
      readonly refTemplate: number;
      readonly reqRef: bigint;
      readonly clOrdId: bigint;
      readonly orderId: bigint;
      readonly reason: number;
      readonly text: string;
    }
  | { readonly kind: "replayGap"; readonly oldest: bigint }
  | { readonly kind: "replayComplete"; readonly through: bigint; readonly latest: bigint }
  | (SbeReportHeader & {
      readonly kind: "sessionClosed";
      readonly closeReason: number;
      readonly cancelled: number;
    })
  | (SbeReportHeader & {
      readonly kind: "adlClose";
      readonly instrument: number;
      readonly side: number;
      readonly lots: bigint;
      readonly position: bigint;
      readonly cash: bigint;
      readonly atMark: boolean;
      readonly positionSide: number;
    })
  | (SbeReportHeader & {
      readonly kind: "liquidationStatus";
      readonly state: number;
      readonly outcome: number;
    })
  | { readonly kind: "orderRunEnded"; readonly feedSeq: bigint }
  | (SbeReportHeader & {
      readonly kind: "triggerAccepted";
      readonly reqRef: bigint;
      readonly reqSession: number;
      readonly triggerId: bigint;
      readonly clOrdId: bigint;
      readonly instrument: number;
      readonly side: number;
      readonly qty: bigint;
      readonly source: number;
      readonly op: number;
      readonly level: bigint;
      readonly ordType: number;
      readonly price: bigint;
      readonly tif: number;
      readonly reduceOnly: boolean;
      readonly oco: bigint;
      readonly positionSide: number;
    })
  | (SbeReportHeader & {
      readonly kind: "triggerRejected";
      readonly reqRef: bigint;
      readonly reqSession: number;
      readonly clOrdId: bigint;
      readonly reason: number;
    })
  | (SbeReportHeader & {
      readonly kind: "triggerFired";
      readonly triggerId: bigint;
      readonly clOrdId: bigint;
      readonly qty: bigint;
    })
  | (SbeReportHeader & {
      readonly kind: "triggerCancelled";
      readonly reqRef: bigint;
      readonly reqSession: number;
      readonly triggerId: bigint;
      readonly reason: number;
    })
  | (SbeReportHeader & {
      readonly kind: "triggerDeferred";
      readonly triggerId: bigint;
    })
  | (SbeReportHeader & {
      readonly kind: "massCancelReport";
      readonly reqRef: bigint;
      readonly reqSession: number;
      readonly scope: number;
      readonly instrument: number;
      readonly side: number;
      readonly triggers: boolean;
      readonly outcome: number;
      readonly orders: number;
      readonly triggersCancelled: number;
      readonly reason: number;
    });

export type SbeOeEvent =
  | { readonly layer: "fixp"; readonly message: FixpMessage }
  | { readonly layer: "app"; readonly message: SbeOeMessage };

function allocOe(blockLength: number, templateId: number, extraBytes = 0): Uint8Array {
  const buf = new Uint8Array(SBE_HEADER_LENGTH + blockLength + extraBytes);
  writeSbeHeader(buf, 0, {
    blockLength,
    templateId,
    schemaId: SBE_APP_SCHEMA_ID,
    version: SBE_APP_SCHEMA_VERSION,
  });
  return buf;
}

export function encodeCredentials(params: {
  readonly account: number;
  readonly cod: SbeCodValue;
  readonly secret: string;
}): Uint8Array {
  const secretBytes = encodeUtf8(params.secret);
  const blockLength = 5;
  const buf = allocOe(blockLength, SbeOeTemplate.Credentials, 2 + secretBytes.byteLength);
  const view = viewOf(buf);
  const base = SBE_HEADER_LENGTH;
  view.setUint32(base, params.account, true);
  view.setUint8(base + 4, params.cod);
  writeVarBytes(buf, base + blockLength, secretBytes, SbeOeTemplate.Credentials);
  return buf;
}

export interface SbeNewOrderParams {
  readonly clOrdId: bigint;
  readonly instrument: number;
  readonly side: SbeSideValue;
  readonly qty: bigint;
  readonly ordType: SbeOrdTypeValue;
  readonly price: bigint;
  readonly tif: SbeTifValue;
  readonly execInst?: number;
  /** Optional hedge-mode leg (`long` sets bit 2 / `0x04`, `short` sets bit 3 / `0x08` in `execInst`). */
  readonly positionSide?: PositionSide;
  /** Optional iceberg display quantity (`0n` or omitted for a plain order that shows whole). */
  readonly displayQty?: bigint;
}

export function encodeNewOrder(params: SbeNewOrderParams): Uint8Array {
  const displayQty = params.displayQty ?? 0n;
  if (displayQty < 0n) {
    throw new CodecError(
      `NewOrder displayQty must be >= 0, got ${displayQty.toString(10)}`,
      SbeOeTemplate.NewOrder,
      40,
    );
  }
  const buf = allocOe(48, SbeOeTemplate.NewOrder);
  const view = viewOf(buf);
  const base = SBE_HEADER_LENGTH;
  let execInst = params.execInst ?? 0;
  if (params.positionSide === "long") {
    execInst |= EXEC_INST_LONG_LEG;
  } else if (params.positionSide === "short") {
    execInst |= EXEC_INST_SHORT_LEG;
  }
  view.setBigUint64(base, params.clOrdId, true);
  view.setUint32(base + 8, params.instrument, true);
  view.setUint8(base + 12, params.side);
  view.setBigUint64(base + 13, params.qty, true);
  view.setUint8(base + 21, params.ordType);
  writeTicks128(buf, base + 22, params.price, SbeOeTemplate.NewOrder);
  view.setUint8(base + 38, params.tif);
  view.setUint8(base + 39, execInst);
  view.setBigUint64(base + 40, displayQty, true);
  return buf;
}

export interface SbeCancelOrderParams {
  readonly by: SbeCancelByValue;
  readonly orderId: bigint;
  readonly clOrdId: bigint;
}

export function encodeCancelOrder(params: SbeCancelOrderParams): Uint8Array {
  const buf = allocOe(17, SbeOeTemplate.CancelOrder);
  const view = viewOf(buf);
  const base = SBE_HEADER_LENGTH;
  view.setUint8(base, params.by);
  view.setBigUint64(base + 1, params.orderId, true);
  view.setBigUint64(base + 9, params.clOrdId, true);
  return buf;
}

export interface SbeReplaceOrderParams {
  readonly by: SbeCancelByValue;
  readonly orderId: bigint;
  readonly clOrdId: bigint;
  readonly price: bigint;
  readonly qty: bigint;
}

export function encodeReplaceOrder(params: SbeReplaceOrderParams): Uint8Array {
  const buf = allocOe(41, SbeOeTemplate.ReplaceOrder);
  const view = viewOf(buf);
  const base = SBE_HEADER_LENGTH;
  view.setUint8(base, params.by);
  view.setBigUint64(base + 1, params.orderId, true);
  view.setBigUint64(base + 9, params.clOrdId, true);
  writeTicks128(buf, base + 17, params.price, SbeOeTemplate.ReplaceOrder);
  view.setBigUint64(base + 33, params.qty, true);
  return buf;
}

export function encodeReportReplayRequest(from: bigint): Uint8Array {
  const buf = allocOe(8, SbeOeTemplate.ReportReplayRequest);
  viewOf(buf).setBigUint64(SBE_HEADER_LENGTH, from, true);
  return buf;
}

export interface SbePlaceTriggerParams {
  readonly clOrdId: bigint;
  readonly instrument: number;
  readonly side: SbeSideValue;
  readonly qty: bigint;
  readonly source: SbeTriggerSourceValue;
  readonly op: SbeTriggerOpValue;
  readonly level: bigint;
  readonly ordType: SbeOrdTypeValue;
  readonly price: bigint;
  readonly tif: SbeTifValue;
  readonly reduceOnly: boolean;
  /** Shared OCO group identifier (`0n` if none). Manually cancelling one leg does not cancel the other. */
  readonly oco: bigint;
  /** Hedge-mode leg (`0 = none`, `1 = long`, `2 = short`; default `0`). */
  readonly positionSide?: SbePositionSideValue;
}

export function encodePlaceTrigger(params: SbePlaceTriggerParams): Uint8Array {
  const buf = allocOe(67, SbeOeTemplate.PlaceTrigger);
  const view = viewOf(buf);
  const base = SBE_HEADER_LENGTH;
  view.setBigUint64(base, params.clOrdId, true);
  view.setUint32(base + 8, params.instrument, true);
  view.setUint8(base + 12, params.side);
  view.setBigUint64(base + 13, params.qty, true);
  view.setUint8(base + 21, params.source);
  view.setUint8(base + 22, params.op);
  writeTicks128(buf, base + 23, params.level, SbeOeTemplate.PlaceTrigger);
  view.setUint8(base + 39, params.ordType);
  writeTicks128(buf, base + 40, params.price, SbeOeTemplate.PlaceTrigger);
  view.setUint8(base + 56, params.tif);
  view.setUint8(base + 57, params.reduceOnly ? 1 : 0);
  view.setBigUint64(base + 58, params.oco, true);
  view.setUint8(base + 66, params.positionSide ?? 0);
  return buf;
}

export function encodeCancelTrigger(clOrdId: bigint): Uint8Array {
  const buf = allocOe(8, SbeOeTemplate.CancelTrigger);
  viewOf(buf).setBigUint64(SBE_HEADER_LENGTH, clOrdId, true);
  return buf;
}

export interface SbeMassCancelParams {
  readonly scope: MassCancelScopeValue;
  readonly instrument?: number;
  readonly side?: MassCancelSideValue;
  readonly triggers?: boolean;
}

export function encodeMassCancel(params: SbeMassCancelParams): Uint8Array {
  const buf = allocOe(7, SbeOeTemplate.MassCancel);
  const view = viewOf(buf);
  const base = SBE_HEADER_LENGTH;
  view.setUint8(base, params.scope);
  view.setUint32(base + 1, params.instrument ?? 0, true);
  view.setUint8(base + 5, params.side ?? MassCancelSide.Both);
  view.setUint8(base + 6, params.triggers === true ? 1 : 0);
  return buf;
}

function readRptHdr(buf: Uint8Array, base: number, templateId: number): SbeReportHeader {
  ensureBounds(buf, base, 33, templateId);
  const view = viewOf(buf);
  return {
    acctSeq: view.getBigUint64(base, true),
    seq: view.getBigUint64(base + 8, true),
    index: view.getUint32(base + 16, true),
    t: view.getBigUint64(base + 20, true),
    session: view.getUint32(base + 28, true),
    replayed: view.getUint8(base + 32) !== 0,
  };
}

function readOrdHdr(buf: Uint8Array, base: number, templateId: number): SbeOrderHeader {
  ensureBounds(buf, base, 87, templateId);
  const rpt = readRptHdr(buf, base, templateId);
  const view = viewOf(buf);
  return {
    ...rpt,
    orderId: view.getBigUint64(base + 33, true),
    clOrdId: view.getBigUint64(base + 41, true),
    instrument: view.getUint32(base + 49, true),
    side: view.getUint8(base + 53),
    cumQty: view.getBigUint64(base + 54, true),
    cumCash: readQuanta128(buf, base + 62, templateId),
    leaves: view.getBigUint64(base + 78, true),
    status: view.getUint8(base + 86),
  };
}

function hasV5Field(hdr: SbeHeader, endOffset: number): boolean {
  return hdr.version >= 5 && hdr.blockLength >= endOffset;
}

function hasV6Field(hdr: SbeHeader, endOffset: number): boolean {
  return hdr.version >= 6 && hdr.blockLength >= endOffset;
}

/**
 * Decode an SBE-OE application message (Schema `22617`, Version `6`, backward-compatible with v5/v4, Templates `100`..`130`).
 */
export function decodeSbeOeMessage(buf: Uint8Array): SbeOeMessage {
  const hdr = readSbeHeader(buf, 0);
  if (hdr.schemaId !== SBE_APP_SCHEMA_ID) {
    throw new CodecError(
      `unexpected sbe-oe schemaId ${hdr.schemaId}, expected ${SBE_APP_SCHEMA_ID}`,
      hdr.templateId,
      4,
    );
  }
  const base = SBE_HEADER_LENGTH;
  ensureBounds(buf, base, hdr.blockLength, hdr.templateId);
  const view = viewOf(buf);
  const tail = base + hdr.blockLength;

  switch (hdr.templateId) {
    case SbeOeTemplate.Credentials: {
      ensureBounds(buf, base, 5, hdr.templateId);
      const { value: secret } = readVarString(buf, tail, hdr.templateId);
      return {
        kind: "credentials",
        account: view.getUint32(base, true),
        cod: view.getUint8(base + 4),
        secret,
      };
    }
    case SbeOeTemplate.NewOrder: {
      ensureBounds(buf, base, 39, hdr.templateId);
      const execInst = hdr.blockLength >= 40 ? view.getUint8(base + 39) : 0;
      const displayQty = hasV6Field(hdr, 48) ? view.getBigUint64(base + 40, true) : 0n;
      return {
        kind: "newOrder",
        clOrdId: view.getBigUint64(base, true),
        instrument: view.getUint32(base + 8, true),
        side: view.getUint8(base + 12),
        qty: view.getBigUint64(base + 13, true),
        ordType: view.getUint8(base + 21),
        price: readTicks128(buf, base + 22, hdr.templateId),
        tif: view.getUint8(base + 38),
        execInst,
        displayQty,
      };
    }
    case SbeOeTemplate.CancelOrder: {
      ensureBounds(buf, base, 17, hdr.templateId);
      return {
        kind: "cancelOrder",
        by: view.getUint8(base),
        orderId: view.getBigUint64(base + 1, true),
        clOrdId: view.getBigUint64(base + 9, true),
      };
    }
    case SbeOeTemplate.ReplaceOrder: {
      ensureBounds(buf, base, 41, hdr.templateId);
      return {
        kind: "replaceOrder",
        by: view.getUint8(base),
        orderId: view.getBigUint64(base + 1, true),
        clOrdId: view.getBigUint64(base + 9, true),
        price: readTicks128(buf, base + 17, hdr.templateId),
        qty: view.getBigUint64(base + 33, true),
      };
    }
    case SbeOeTemplate.ReportReplayRequest: {
      ensureBounds(buf, base, 8, hdr.templateId);
      return { kind: "reportReplayRequest", from: view.getBigUint64(base, true) };
    }
    case SbeOeTemplate.PlaceTrigger: {
      ensureBounds(buf, base, 66, hdr.templateId);
      return {
        kind: "placeTrigger",
        clOrdId: view.getBigUint64(base, true),
        instrument: view.getUint32(base + 8, true),
        side: view.getUint8(base + 12),
        qty: view.getBigUint64(base + 13, true),
        source: view.getUint8(base + 21),
        op: view.getUint8(base + 22),
        level: readTicks128(buf, base + 23, hdr.templateId),
        ordType: view.getUint8(base + 39),
        price: readTicks128(buf, base + 40, hdr.templateId),
        tif: view.getUint8(base + 56),
        reduceOnly: view.getUint8(base + 57) !== 0,
        oco: view.getBigUint64(base + 58, true),
        positionSide: hasV5Field(hdr, 67) ? view.getUint8(base + 66) : 0,
      };
    }
    case SbeOeTemplate.CancelTrigger: {
      ensureBounds(buf, base, 8, hdr.templateId);
      return { kind: "cancelTrigger", clOrdId: view.getBigUint64(base, true) };
    }
    case SbeOeTemplate.MassCancel: {
      ensureBounds(buf, base, 7, hdr.templateId);
      return {
        kind: "massCancel",
        scope: view.getUint8(base),
        instrument: view.getUint32(base + 1, true),
        side: view.getUint8(base + 5),
        triggers: view.getUint8(base + 6) !== 0,
      };
    }
    case SbeOeTemplate.SessionInfo: {
      ensureBounds(buf, base, 30, hdr.templateId);
      return {
        kind: "sessionInfo",
        session: view.getUint32(base, true),
        account: view.getUint32(base + 4, true),
        cod: view.getUint8(base + 8),
        cashDecimals: view.getUint32(base + 9, true),
        xyzQuantum: readDec128(buf, base + 13, hdr.templateId),
      };
    }
    case SbeOeTemplate.OrderAccepted: {
      ensureBounds(buf, base, 115, hdr.templateId);
      const ord = readOrdHdr(buf, base, hdr.templateId);
      return {
        ...ord,
        kind: "orderAccepted",
        reqRef: view.getBigUint64(base + 87, true),
        reqSession: view.getUint32(base + 95, true),
        limit: readTicks128(buf, base + 99, hdr.templateId),
        positionSide: hasV5Field(hdr, 116) ? view.getUint8(base + 115) : 0,
        displayQty: hasV6Field(hdr, 124) ? view.getBigUint64(base + 116, true) : 0n,
      };
    }
    case SbeOeTemplate.OrderRejected: {
      ensureBounds(buf, base, 103, hdr.templateId);
      const ord = readOrdHdr(buf, base, hdr.templateId);
      const positionSide = hasV5Field(hdr, 104) ? view.getUint8(base + 103) : 0;
      const { value: text } = readVarString(buf, tail, hdr.templateId);
      return {
        ...ord,
        kind: "orderRejected",
        reqRef: view.getBigUint64(base + 87, true),
        reqSession: view.getUint32(base + 95, true),
        reason: view.getUint16(base + 99, true),
        subCode: view.getUint16(base + 101, true),
        positionSide,
        text,
      };
    }
    case SbeOeTemplate.Fill: {
      ensureBounds(buf, base, 136, hdr.templateId);
      const ord = readOrdHdr(buf, base, hdr.templateId);
      return {
        ...ord,
        kind: "fill",
        tradeId: view.getBigUint64(base + 87, true),
        liquidity: view.getUint8(base + 95),
        price: readTicks128(buf, base + 96, hdr.templateId),
        qty: view.getBigUint64(base + 112, true),
        fee: readQuanta128(buf, base + 120, hdr.templateId),
        positionSide: hasV5Field(hdr, 137) ? view.getUint8(base + 136) : 0,
      };
    }
    case SbeOeTemplate.OrderDone: {
      ensureBounds(buf, base, 89, hdr.templateId);
      const ord = readOrdHdr(buf, base, hdr.templateId);
      return {
        ...ord,
        kind: "orderDone",
        terminal: view.getUint8(base + 87),
        cancelReason: view.getUint8(base + 88),
        reqRef: hasV5Field(hdr, 97) ? view.getBigUint64(base + 89, true) : 0n,
        reqSession: hasV5Field(hdr, 101) ? view.getUint32(base + 97, true) : 0,
        positionSide: hasV5Field(hdr, 102) ? view.getUint8(base + 101) : 0,
      };
    }
    case SbeOeTemplate.OrderReplaced: {
      ensureBounds(buf, base, 123, hdr.templateId);
      const ord = readOrdHdr(buf, base, hdr.templateId);
      return {
        ...ord,
        kind: "orderReplaced",
        reqRef: view.getBigUint64(base + 87, true),
        reqSession: view.getUint32(base + 95, true),
        price: readTicks128(buf, base + 99, hdr.templateId),
        qty: view.getBigUint64(base + 115, true),
        positionSide: hasV5Field(hdr, 124) ? view.getUint8(base + 123) : 0,
      };
    }
    case SbeOeTemplate.ReplaceRejected: {
      ensureBounds(buf, base, 103, hdr.templateId);
      const ord = readOrdHdr(buf, base, hdr.templateId);
      return {
        ...ord,
        kind: "replaceRejected",
        reqRef: view.getBigUint64(base + 87, true),
        reqSession: view.getUint32(base + 95, true),
        reason: view.getUint16(base + 99, true),
        subCode: view.getUint16(base + 101, true),
        positionSide: hasV5Field(hdr, 104) ? view.getUint8(base + 103) : 0,
      };
    }
    case SbeOeTemplate.CancelRejected: {
      ensureBounds(buf, base, 101, hdr.templateId);
      const ord = readOrdHdr(buf, base, hdr.templateId);
      return {
        ...ord,
        kind: "cancelRejected",
        reqRef: view.getBigUint64(base + 87, true),
        reqSession: view.getUint32(base + 95, true),
        reason: view.getUint16(base + 99, true),
        positionSide: hasV5Field(hdr, 102) ? view.getUint8(base + 101) : 0,
      };
    }
    case SbeOeTemplate.EdgeReject: {
      ensureBounds(buf, base, 28, hdr.templateId);
      const { value: text } = readVarString(buf, tail, hdr.templateId);
      return {
        kind: "edgeReject",
        refTemplate: view.getUint16(base, true),
        reqRef: view.getBigUint64(base + 2, true),
        clOrdId: view.getBigUint64(base + 10, true),
        orderId: view.getBigUint64(base + 18, true),
        reason: view.getUint16(base + 26, true),
        text,
      };
    }
    case SbeOeTemplate.ReplayGap: {
      ensureBounds(buf, base, 8, hdr.templateId);
      return { kind: "replayGap", oldest: view.getBigUint64(base, true) };
    }
    case SbeOeTemplate.ReplayComplete: {
      ensureBounds(buf, base, 16, hdr.templateId);
      return {
        kind: "replayComplete",
        through: view.getBigUint64(base, true),
        latest: view.getBigUint64(base + 8, true),
      };
    }
    case SbeOeTemplate.SessionClosed: {
      ensureBounds(buf, base, 38, hdr.templateId);
      const rpt = readRptHdr(buf, base, hdr.templateId);
      return {
        ...rpt,
        kind: "sessionClosed",
        closeReason: view.getUint8(base + 33),
        cancelled: view.getUint32(base + 34, true),
      };
    }
    case SbeOeTemplate.AdlClose: {
      ensureBounds(buf, base, 71, hdr.templateId);
      const rpt = readRptHdr(buf, base, hdr.templateId);
      return {
        ...rpt,
        kind: "adlClose",
        instrument: view.getUint32(base + 33, true),
        side: view.getUint8(base + 37),
        lots: view.getBigUint64(base + 38, true),
        position: view.getBigInt64(base + 46, true),
        cash: readQuanta128(buf, base + 54, hdr.templateId),
        atMark: view.getUint8(base + 70) !== 0,
        positionSide: hasV5Field(hdr, 72) ? view.getUint8(base + 71) : 0,
      };
    }
    case SbeOeTemplate.LiquidationStatus: {
      ensureBounds(buf, base, 35, hdr.templateId);
      const rpt = readRptHdr(buf, base, hdr.templateId);
      return {
        ...rpt,
        kind: "liquidationStatus",
        state: view.getUint8(base + 33),
        outcome: view.getUint8(base + 34),
      };
    }
    case SbeOeTemplate.OrderRunEnded: {
      ensureBounds(buf, base, 8, hdr.templateId);
      return { kind: "orderRunEnded", feedSeq: view.getBigUint64(base, true) };
    }
    case SbeOeTemplate.TriggerAccepted: {
      ensureBounds(buf, base, 119, hdr.templateId);
      const rpt = readRptHdr(buf, base, hdr.templateId);
      return {
        ...rpt,
        kind: "triggerAccepted",
        reqRef: view.getBigUint64(base + 33, true),
        reqSession: view.getUint32(base + 41, true),
        triggerId: view.getBigUint64(base + 45, true),
        clOrdId: view.getBigUint64(base + 53, true),
        instrument: view.getUint32(base + 61, true),
        side: view.getUint8(base + 65),
        qty: view.getBigUint64(base + 66, true),
        source: view.getUint8(base + 74),
        op: view.getUint8(base + 75),
        level: readTicks128(buf, base + 76, hdr.templateId),
        ordType: view.getUint8(base + 92),
        price: readTicks128(buf, base + 93, hdr.templateId),
        tif: view.getUint8(base + 109),
        reduceOnly: view.getUint8(base + 110) !== 0,
        oco: view.getBigUint64(base + 111, true),
        positionSide: hasV5Field(hdr, 120) ? view.getUint8(base + 119) : 0,
      };
    }
    case SbeOeTemplate.TriggerRejected: {
      ensureBounds(buf, base, 54, hdr.templateId);
      const rpt = readRptHdr(buf, base, hdr.templateId);
      return {
        ...rpt,
        kind: "triggerRejected",
        reqRef: view.getBigUint64(base + 33, true),
        reqSession: view.getUint32(base + 41, true),
        clOrdId: view.getBigUint64(base + 45, true),
        reason: view.getUint8(base + 53),
      };
    }
    case SbeOeTemplate.TriggerFired: {
      ensureBounds(buf, base, 57, hdr.templateId);
      const rpt = readRptHdr(buf, base, hdr.templateId);
      return {
        ...rpt,
        kind: "triggerFired",
        triggerId: view.getBigUint64(base + 33, true),
        clOrdId: view.getBigUint64(base + 41, true),
        qty: view.getBigUint64(base + 49, true),
      };
    }
    case SbeOeTemplate.TriggerCancelled: {
      ensureBounds(buf, base, 54, hdr.templateId);
      const rpt = readRptHdr(buf, base, hdr.templateId);
      return {
        ...rpt,
        kind: "triggerCancelled",
        reqRef: view.getBigUint64(base + 33, true),
        reqSession: view.getUint32(base + 41, true),
        triggerId: view.getBigUint64(base + 45, true),
        reason: view.getUint8(base + 53),
      };
    }
    case SbeOeTemplate.TriggerDeferred: {
      ensureBounds(buf, base, 41, hdr.templateId);
      const rpt = readRptHdr(buf, base, hdr.templateId);
      return {
        ...rpt,
        kind: "triggerDeferred",
        triggerId: view.getBigUint64(base + 33, true),
      };
    }
    case SbeOeTemplate.MassCancelReport: {
      ensureBounds(buf, base, 63, hdr.templateId);
      const rpt = readRptHdr(buf, base, hdr.templateId);
      return {
        ...rpt,
        kind: "massCancelReport",
        reqRef: view.getBigUint64(base + 33, true),
        reqSession: view.getUint32(base + 41, true),
        scope: view.getUint8(base + 45),
        instrument: view.getUint32(base + 46, true),
        side: view.getUint8(base + 50),
        triggers: view.getUint8(base + 51) !== 0,
        outcome: view.getUint8(base + 52),
        orders: view.getUint32(base + 53, true),
        triggersCancelled: view.getUint32(base + 57, true),
        reason: view.getUint16(base + 61, true),
      };
    }
    default:
      throw new CodecError(`unknown sbe-oe templateId ${hdr.templateId}`, hdr.templateId, 2);
  }
}

/**
 * Decode an SBE-OE SOFH payload, dispatching automatically between FIXP (`2748`) and App (`22617`).
 */
export function decodeSbeOeFrame(payload: Uint8Array): SbeOeEvent {
  const hdr = readSbeHeader(payload, 0);
  if (hdr.schemaId === FIXP_SCHEMA_ID) {
    return { layer: "fixp", message: decodeFixpMessage(payload) };
  }
  if (hdr.schemaId === SBE_APP_SCHEMA_ID) {
    return { layer: "app", message: decodeSbeOeMessage(payload) };
  }
  throw new CodecError(`unexpected sbe-oe schemaId ${hdr.schemaId}`, hdr.templateId, 4);
}

export interface SbeOeClientOptions {
  readonly host?: string;
  readonly port?: number;
  readonly account: number;
  readonly secret: string;
  readonly cod?: SbeCodValue;
  readonly clientFlow?: FixpFlowTypeValue;
  readonly keepaliveIntervalMs?: number;
  readonly handshakeTimeoutMs?: number;
  readonly sessionId?: Uint8Array;
  readonly tlsOptions?: tls.ConnectionOptions;
  /** Optional override for silent-cut detection in milliseconds (default: `3 * EstablishmentAck.keepaliveInterval`, fallback `15000`). */
  readonly livenessTimeoutMs?: number;
  /** Optional custom Duplex stream factory for unit tests. */
  readonly connectTransport?: () => Promise<Duplex>;
}

export interface SbeOeHandshakeResult {
  readonly sessionId: Uint8Array;
  readonly serverFlow: number;
  readonly keepaliveInterval: number;
  readonly nextSeqNo: bigint;
}

interface OeWaiter {
  readonly resolve: (result: IteratorResult<SbeOeEvent>) => void;
  readonly reject: (err: unknown) => void;
}

/**
 * Zero-dependency SBE Order Entry (FIXP + SOFH) client over TLS (`xynthex.quantstratum.com:9879`).
 */
export class SbeOeClient {
  private readonly host: string;
  private readonly port: number;
  private readonly account: number;
  private readonly secret: string;
  private readonly cod: SbeCodValue;
  private readonly clientFlow: FixpFlowTypeValue;
  private readonly keepaliveIntervalMs: number;
  private readonly handshakeTimeoutMs: number;
  private readonly sessionId: Uint8Array;
  private readonly tlsOptions: tls.ConnectionOptions;
  private readonly livenessTimeoutMs: number | undefined;
  private readonly connectTransport: (() => Promise<Duplex>) | undefined;

  private socket: Duplex | undefined;
  private closed = false;
  private terminalError: Error | undefined;
  private activeLivenessTimeoutMs: number | undefined;
  private livenessTimer: ReturnType<typeof setTimeout> | undefined;
  private nextOutboundSeq = 1n;
  private readonly frameBuffer = new SofhFrameBuffer();

  private readonly eventListeners = new Set<(ev: SbeOeEvent) => void>();
  private readonly errorListeners = new Set<(err: Error) => void>();
  private readonly queue: SbeOeEvent[] = [];
  private readonly waiters: OeWaiter[] = [];

  public constructor(options: SbeOeClientOptions) {
    this.host = options.host ?? DEFAULT_SBE_OE_HOST;
    this.port = options.port ?? DEFAULT_SBE_OE_PORT;
    this.account = options.account;
    this.secret = options.secret;
    this.cod = options.cod ?? SbeCod.AccountDefault;
    this.clientFlow = options.clientFlow ?? FixpFlowType.Idempotent;
    this.keepaliveIntervalMs = options.keepaliveIntervalMs ?? 5_000;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? 10_000;
    this.sessionId = options.sessionId ?? new Uint8Array(crypto.randomBytes(16));
    this.tlsOptions = options.tlsOptions ?? {};
    if (
      options.livenessTimeoutMs !== undefined &&
      (!Number.isFinite(options.livenessTimeoutMs) || options.livenessTimeoutMs <= 0)
    ) {
      throw new SessionError(
        `sbe-oe livenessTimeoutMs must be a positive finite number, got ${options.livenessTimeoutMs}`,
      );
    }
    this.livenessTimeoutMs = options.livenessTimeoutMs;
    this.connectTransport = options.connectTransport;
  }

  /**
   * Connect over TLS and perform the FIXP Negotiate -> Establish handshake.
   */
  public async connect(): Promise<SbeOeHandshakeResult> {
    if (this.socket !== undefined) {
      throw new SessionError("sbe-oe client is already connected");
    }
    this.closed = false;
    this.terminalError = undefined;
    this.clearLivenessTimer();
    this.activeLivenessTimeoutMs = undefined;
    this.queue.length = 0;
    this.nextOutboundSeq = 1n;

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
              reject(new SessionError(`sbe-oe tls connect failed: ${err.message}`, undefined, { cause: err }));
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
          this.dispatch(decodeSbeOeFrame(frame));
        }
      } catch (err: unknown) {
        const wrapped =
          err instanceof Error
            ? err
            : new ProtocolError("sbe-oe decode error", "sbe-oe", { cause: err });
        this.emitError(wrapped);
      }
    });

    sock.on("error", (err: Error) => {
      this.emitError(new SessionError(`sbe-oe transport error: ${err.message}`, undefined, { cause: err }));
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

    const credentials = encodeCredentials({
      account: this.account,
      cod: this.cod,
      secret: this.secret,
    });

    return new Promise<SbeOeHandshakeResult>((resolve, reject) => {
      let settled = false;
      let serverFlow = 0;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          unsub();
          this.close();
          reject(new SessionError(`sbe-oe fixp handshake timed out after ${this.handshakeTimeoutMs} ms`));
        }
      }, this.handshakeTimeoutMs);

      const fail = (err: Error): void => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          unsub();
          reject(err);
        }
      };

      const unsub = this.onEvent((ev) => {
        if (settled || ev.layer !== "fixp") {
          return;
        }
        const m = ev.message;
        if (m.kind === "negotiationResponse") {
          serverFlow = m.serverFlow;
          this.writePayload(
            encodeFixpEstablish({
              sessionId: this.sessionId,
              timestamp: BigInt(Date.now()) * 1_000_000n,
              keepaliveInterval: this.keepaliveIntervalMs,
              nextSeqNo: 1n,
              credentials,
            }),
          );
        } else if (m.kind === "negotiationReject") {
          fail(new SessionError(formatFixpReject("Negotiate", m.code, m.reason), m.code));
        } else if (m.kind === "establishmentAck") {
          settled = true;
          clearTimeout(timer);
          unsub();
          const intervalMs =
            m.keepaliveInterval > 0 ? m.keepaliveInterval : this.keepaliveIntervalMs;
          this.activeLivenessTimeoutMs = this.livenessTimeoutMs ?? 3 * intervalMs;
          this.resetLivenessTimer();
          resolve({
            sessionId: m.sessionId,
            serverFlow,
            keepaliveInterval: m.keepaliveInterval,
            nextSeqNo: m.nextSeqNo,
          });
        } else if (m.kind === "establishmentReject") {
          fail(new SessionError(formatFixpReject("Establish", m.code, m.reason), m.code));
        }
      });

      this.writePayload(
        encodeFixpNegotiate({
          sessionId: this.sessionId,
          timestamp: BigInt(Date.now()) * 1_000_000n,
          clientFlow: this.clientFlow,
          credentials,
        }),
      );
    });
  }

  public newOrder(params: SbeNewOrderParams): bigint {
    const seq = this.nextOutboundSeq;
    this.nextOutboundSeq += 1n;
    this.writePayload(encodeNewOrder(params));
    return seq;
  }

  public cancelOrder(params: SbeCancelOrderParams): bigint {
    const seq = this.nextOutboundSeq;
    this.nextOutboundSeq += 1n;
    this.writePayload(encodeCancelOrder(params));
    return seq;
  }

  public replaceOrder(params: SbeReplaceOrderParams): bigint {
    const seq = this.nextOutboundSeq;
    this.nextOutboundSeq += 1n;
    this.writePayload(encodeReplaceOrder(params));
    return seq;
  }

  public reportReplayRequest(from: bigint): void {
    this.writePayload(encodeReportReplayRequest(from));
  }

  public placeTrigger(params: SbePlaceTriggerParams): bigint {
    const seq = this.nextOutboundSeq;
    this.nextOutboundSeq += 1n;
    this.writePayload(encodePlaceTrigger(params));
    return seq;
  }

  public cancelTrigger(clOrdId: bigint): bigint {
    const seq = this.nextOutboundSeq;
    this.nextOutboundSeq += 1n;
    this.writePayload(encodeCancelTrigger(clOrdId));
    return seq;
  }

  public massCancel(params: SbeMassCancelParams): bigint {
    const seq = this.nextOutboundSeq;
    this.nextOutboundSeq += 1n;
    this.writePayload(encodeMassCancel(params));
    return seq;
  }

  public sendHeartbeat(): void {
    if (this.clientFlow === FixpFlowType.Idempotent) {
      this.writePayload(encodeFixpSequence(this.nextOutboundSeq));
    } else {
      this.writePayload(encodeFixpUnsequencedHeartbeat());
    }
  }

  public terminate(code = 0, reason = ""): void {
    this.writePayload(encodeFixpTerminate({ sessionId: this.sessionId, code, reason }));
    this.close();
  }

  public onEvent(listener: (ev: SbeOeEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  public onError(listener: (err: Error) => void): () => void {
    this.errorListeners.add(listener);
    return () => {
      this.errorListeners.delete(listener);
    };
  }

  public events(): AsyncIterableIterator<SbeOeEvent> {
    const iterator: AsyncIterableIterator<SbeOeEvent> = {
      next: (): Promise<IteratorResult<SbeOeEvent>> => {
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
        return new Promise<IteratorResult<SbeOeEvent>>((resolve, reject) => {
          this.waiters.push({ resolve, reject });
        });
      },
      [Symbol.asyncIterator](): AsyncIterableIterator<SbeOeEvent> {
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
      throw new SessionError("sbe-oe transport is not connected");
    }
    this.socket.write(encodeSofhFrame(payload));
  }

  private dispatch(ev: SbeOeEvent): void {
    if (this.terminalError !== undefined) {
      return;
    }
    this.resetLivenessTimer();
    for (const listener of this.eventListeners) {
      listener(ev);
    }
    const waiter = this.waiters.shift();
    if (waiter !== undefined) {
      waiter.resolve({ value: ev, done: false });
    } else {
      this.queue.push(ev);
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
    const err = new HeartbeatTimeoutError("sbe-oe", timeoutMs);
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
