// SPDX-License-Identifier: MIT

import * as tls from "node:tls";
import type { Duplex } from "node:stream";
import { HeartbeatTimeoutError, ProtocolError, SessionError } from "./errors.js";
import {
  positionSideFromFixEffect,
  positionSideToFixEffect,
  type BigIntInput,
  type PositionSide,
} from "./types.js";

export const FIX_BEGIN_STRING = "FIX.4.4";
export const FIX_SOH = "\x01";
export const FIX_SOH_BYTE = 0x01;
export const DEFAULT_FIX_HOST = "xynthex.quantstratum.com";
export const DEFAULT_FIX_PORT = 9878;
export const DEFAULT_FIX_TARGET_COMP_ID = "XYNTHEX";

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

export interface FixField {
  readonly tag: number;
  readonly value: string;
}

export interface FixHeaderOptions {
  readonly msgType: string;
  readonly msgSeqNum: number;
  readonly senderCompId: string;
  readonly targetCompId: string;
  readonly sendingTime?: string;
}

export interface FixMessage {
  readonly beginString: string;
  readonly msgType: string;
  readonly msgSeqNum: number;
  readonly senderCompId: string;
  readonly targetCompId: string;
  readonly sendingTime: string;
  readonly fields: readonly FixField[];
  readonly raw: string;
  get(tag: number): string | undefined;
  getAll(tag: number): readonly string[];
}

export interface FixSecurityListInstrument {
  readonly symbol: string;
  readonly securityId: string | undefined;
  readonly securityIdSource: string | undefined;
  readonly securityType: string | undefined;
  readonly securitySubType: string | undefined;
  readonly maturityMonthYear: string | undefined;
  readonly maturityDate: string | undefined;
  readonly strikePrice: string | undefined;
  readonly putOrCall: string | undefined;
  readonly contractMultiplier: string | undefined;
  readonly underlyingSymbol: string | undefined;
  readonly currency: string | undefined;
  readonly roundLot: string | undefined;
  readonly minTradeVol: string | undefined;
  readonly minPriceIncrement: string | undefined;
  readonly lotSize: string | undefined;
  readonly maxTradeVol: string | undefined;
  readonly securityTradingStatus: string | undefined;
}

export type ParsedFixMessage =
  | {
      readonly kind: "logon";
      readonly raw: FixMessage;
      readonly heartBtInt: number | undefined;
      readonly cashDecimals: number | undefined;
      readonly xyzQuantum: string | undefined;
    }
  | {
      readonly kind: "logout";
      readonly raw: FixMessage;
      readonly text: string | undefined;
    }
  | {
      readonly kind: "heartbeat";
      readonly raw: FixMessage;
      readonly testReqId: string | undefined;
    }
  | {
      readonly kind: "testRequest";
      readonly raw: FixMessage;
      readonly testReqId: string | undefined;
    }
  | {
      readonly kind: "resendRequest";
      readonly raw: FixMessage;
      readonly beginSeqNo: number | undefined;
      readonly endSeqNo: number | undefined;
    }
  | {
      readonly kind: "reject";
      readonly raw: FixMessage;
      readonly refSeqNum: number | undefined;
      readonly text: string | undefined;
    }
  | {
      readonly kind: "sequenceReset";
      readonly raw: FixMessage;
      readonly newSeqNo: number | undefined;
      readonly gapFillFlag: boolean;
    }
  | {
      readonly kind: "executionReport";
      readonly raw: FixMessage;
      readonly orderId: string | undefined;
      readonly clOrdId: string | undefined;
      readonly execId: string | undefined;
      readonly execType: string | undefined;
      readonly ordStatus: string | undefined;
      readonly symbol: string | undefined;
      readonly securityId: string | undefined;
      readonly side: string | undefined;
      readonly positionEffect: string | undefined;
      readonly positionSide: PositionSide | undefined;
      readonly orderQty: string | undefined;
      readonly maxFloor: string | undefined;
      readonly price: string | undefined;
      readonly lastQty: string | undefined;
      readonly lastPx: string | undefined;
      readonly cumQty: string | undefined;
      readonly leavesQty: string | undefined;
      readonly ocoGroup: string | undefined;
      readonly adlLots: number | undefined;
      readonly adlPosition: number | undefined;
      readonly adlCash: string | undefined;
      readonly adlAtMark: boolean | undefined;
      readonly text: string | undefined;
    }
  | {
      readonly kind: "orderMassCancelReport";
      readonly raw: FixMessage;
      readonly clOrdId: string | undefined;
      readonly orderId: string | undefined;
      readonly massCancelRequestType: string | undefined;
      readonly massCancelResponse: string | undefined;
      readonly totalAffectedOrders: number | undefined;
      readonly massCancelRejectReason: string | undefined;
      readonly symbol: string | undefined;
      readonly securityId: string | undefined;
      readonly side: string | undefined;
      readonly transactTime: string | undefined;
      readonly text: string | undefined;
      readonly accountSeq: string | undefined;
      readonly ownerSession: number | undefined;
      readonly accountReportReqId: string | undefined;
    }
  | {
      readonly kind: "orderCancelReject";
      readonly raw: FixMessage;
      readonly orderId: string | undefined;
      readonly clOrdId: string | undefined;
      readonly origClOrdId: string | undefined;
      readonly ordStatus: string | undefined;
      readonly cxlRejReason: string | undefined;
      readonly text: string | undefined;
    }
  | {
      readonly kind: "businessMessageReject";
      readonly raw: FixMessage;
      readonly refMsgType: string | undefined;
      readonly businessRejectReason: string | undefined;
      readonly text: string | undefined;
    }
  | {
      readonly kind: "securityList";
      readonly raw: FixMessage;
      readonly securityReqId: string | undefined;
      readonly securityResponseId: string | undefined;
      readonly securityRequestResult: string | undefined;
      readonly totNoRelatedSym: number | undefined;
      readonly lastFragment: boolean | undefined;
      readonly text: string | undefined;
      readonly instruments: readonly FixSecurityListInstrument[];
    }
  | {
      readonly kind: "securityStatus";
      readonly raw: FixMessage;
      readonly symbol: string | undefined;
      readonly securityId: string | undefined;
      readonly securityTradingStatus: string | undefined;
    }
  | {
      readonly kind: "accountReportStatus";
      readonly raw: FixMessage;
      readonly reqId: string | undefined;
      readonly status: number | undefined;
      readonly accountSeq: number | undefined;
      readonly latestAccountSeq: number | undefined;
      readonly text: string | undefined;
    }
  | {
      readonly kind: "liquidationReport";
      readonly raw: FixMessage;
      readonly accountSeq: number | undefined;
      readonly status: number | undefined;
      readonly outcome: string | undefined;
      readonly text: string | undefined;
    }
  | {
      readonly kind: "unknown";
      readonly raw: FixMessage;
    };

/**
 * Format a UTC Date as a FIX 4.4 `UTCTimestamp` (`YYYYMMDD-HH:MM:SS.sss`).
 */
export function formatFixTimestamp(date: Date = new Date()): string {
  const pad2 = (n: number): string => String(n).padStart(2, "0");
  const pad3 = (n: number): string => String(n).padStart(3, "0");
  const y = date.getUTCFullYear();
  const m = pad2(date.getUTCMonth() + 1);
  const d = pad2(date.getUTCDate());
  const hh = pad2(date.getUTCHours());
  const mm = pad2(date.getUTCMinutes());
  const ss = pad2(date.getUTCSeconds());
  const ms = pad3(date.getUTCMilliseconds());
  return `${y}${m}${d}-${hh}:${mm}:${ss}.${ms}`;
}

/**
 * Compute the 3-digit FIX checksum (sum of bytes mod 256).
 */
export function computeFixChecksum(bytes: Uint8Array): string {
  let sum = 0;
  for (const byte of bytes) {
    sum = (sum + byte) & 0xff;
  }
  return String(sum).padStart(3, "0");
}

/**
 * Encode a complete FIX 4.4 wire message with `8=FIX.4.4`, `9=BodyLength`,
 * standard header (`35`, `34`, `49`, `52`, `56`), body fields, and `10=CheckSum`.
 */
export function encodeFixMessage(
  header: FixHeaderOptions,
  bodyFields: readonly FixField[],
): Uint8Array {
  const sendingTime = header.sendingTime ?? formatFixTimestamp();
  const allBody: FixField[] = [
    { tag: 35, value: header.msgType },
    { tag: 34, value: String(header.msgSeqNum) },
    { tag: 49, value: header.senderCompId },
    { tag: 52, value: sendingTime },
    { tag: 56, value: header.targetCompId },
    ...bodyFields,
  ];

  let bodyStr = "";
  for (const field of allBody) {
    if (field.value.includes(FIX_SOH)) {
      throw new ProtocolError(`fix field ${field.tag} contains SOH delimiter`, "fix");
    }
    bodyStr += `${field.tag}=${field.value}${FIX_SOH}`;
  }

  const bodyBytes = UTF8_ENCODER.encode(bodyStr);
  const prefixStr = `8=${FIX_BEGIN_STRING}${FIX_SOH}9=${bodyBytes.byteLength}${FIX_SOH}`;
  const prefixBytes = UTF8_ENCODER.encode(prefixStr);

  const withoutChecksum = new Uint8Array(prefixBytes.byteLength + bodyBytes.byteLength);
  withoutChecksum.set(prefixBytes, 0);
  withoutChecksum.set(bodyBytes, prefixBytes.byteLength);

  const checksum = computeFixChecksum(withoutChecksum);
  const trailerBytes = UTF8_ENCODER.encode(`10=${checksum}${FIX_SOH}`);

  const full = new Uint8Array(withoutChecksum.byteLength + trailerBytes.byteLength);
  full.set(withoutChecksum, 0);
  full.set(trailerBytes, withoutChecksum.byteLength);
  return full;
}

function parseOptionalInt(value: string | undefined): number | undefined {
  if (value === undefined || value.length === 0) {
    return undefined;
  }
  const n = Number(value);
  return Number.isInteger(n) ? n : undefined;
}

/**
 * Decode a single complete FIX 4.4 wire message, validating `BeginString`,
 * `BodyLength`, and `CheckSum`.
 */
export function decodeFixMessage(frameBytes: Uint8Array): FixMessage {
  const raw = UTF8_DECODER.decode(frameBytes);
  const beginPrefix = `8=${FIX_BEGIN_STRING}${FIX_SOH}9=`;
  if (!raw.startsWith(beginPrefix)) {
    throw new ProtocolError("fix frame does not start with 8=FIX.4.4 and tag 9", "fix");
  }

  const bodyLenEnd = frameBytes.indexOf(FIX_SOH_BYTE, beginPrefix.length);
  if (bodyLenEnd === -1) {
    throw new ProtocolError("fix frame missing SOH after tag 9", "fix");
  }

  const bodyLenStr = UTF8_DECODER.decode(frameBytes.subarray(beginPrefix.length, bodyLenEnd));
  const bodyLength = Number(bodyLenStr);
  if (!Number.isInteger(bodyLength) || bodyLength < 0) {
    throw new ProtocolError(`invalid fix BodyLength: ${bodyLenStr}`, "fix");
  }

  const bodyStart = bodyLenEnd + 1;
  const trailerStart = bodyStart + bodyLength;
  const expectedTrailerLen = 7; // "10=XXX\x01"
  if (frameBytes.byteLength !== trailerStart + expectedTrailerLen) {
    throw new ProtocolError(
      `fix frame length mismatch: got ${frameBytes.byteLength}, expected ${trailerStart + expectedTrailerLen}`,
      "fix",
    );
  }

  const trailer = UTF8_DECODER.decode(frameBytes.subarray(trailerStart));
  if (!trailer.startsWith("10=") || !trailer.endsWith(FIX_SOH)) {
    throw new ProtocolError(`invalid fix trailer: ${trailer}`, "fix");
  }

  const expectedChecksum = computeFixChecksum(frameBytes.subarray(0, trailerStart));
  const actualChecksum = trailer.slice(3, 6);
  if (expectedChecksum !== actualChecksum) {
    throw new ProtocolError(
      `fix checksum mismatch: expected ${expectedChecksum}, got ${actualChecksum}`,
      "fix",
    );
  }

  const fields: FixField[] = [];
  const parts = raw.split(FIX_SOH);
  for (const part of parts) {
    if (part.length === 0) {
      continue;
    }
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) {
      throw new ProtocolError(`malformed fix field: ${part}`, "fix");
    }
    const tag = Number(part.slice(0, eqIdx));
    if (!Number.isInteger(tag) || tag <= 0) {
      throw new ProtocolError(`invalid fix tag: ${part.slice(0, eqIdx)}`, "fix");
    }
    fields.push({ tag, value: part.slice(eqIdx + 1) });
  }

  const get = (tag: number): string | undefined => {
    for (const f of fields) {
      if (f.tag === tag) {
        return f.value;
      }
    }
    return undefined;
  };

  const getAll = (tag: number): readonly string[] => {
    const out: string[] = [];
    for (const f of fields) {
      if (f.tag === tag) {
        out.push(f.value);
      }
    }
    return out;
  };

  const msgType = get(35);
  const seqStr = get(34);
  const senderCompId = get(49) ?? "";
  const targetCompId = get(56) ?? "";
  const sendingTime = get(52) ?? "";
  if (msgType === undefined) {
    throw new ProtocolError("fix message missing MsgType (35)", "fix");
  }
  const msgSeqNum = parseOptionalInt(seqStr) ?? 0;

  return {
    beginString: FIX_BEGIN_STRING,
    msgType,
    msgSeqNum,
    senderCompId,
    targetCompId,
    sendingTime,
    fields,
    raw,
    get,
    getAll,
  };
}

function parseOptionalFixBool(value: string | undefined): boolean | undefined {
  if (value === "Y") {
    return true;
  }
  if (value === "N") {
    return false;
  }
  return undefined;
}

interface MutableSecurityListInstrument {
  symbol: string;
  securityId: string | undefined;
  securityIdSource: string | undefined;
  securityType: string | undefined;
  securitySubType: string | undefined;
  maturityMonthYear: string | undefined;
  maturityDate: string | undefined;
  strikePrice: string | undefined;
  putOrCall: string | undefined;
  contractMultiplier: string | undefined;
  underlyingSymbol: string | undefined;
  currency: string | undefined;
  roundLot: string | undefined;
  minTradeVol: string | undefined;
  minPriceIncrement: string | undefined;
  lotSize: string | undefined;
  maxTradeVol: string | undefined;
  securityTradingStatus: string | undefined;
}

function createSecurityListInstrument(symbol: string): MutableSecurityListInstrument {
  return {
    symbol,
    securityId: undefined,
    securityIdSource: undefined,
    securityType: undefined,
    securitySubType: undefined,
    maturityMonthYear: undefined,
    maturityDate: undefined,
    strikePrice: undefined,
    putOrCall: undefined,
    contractMultiplier: undefined,
    underlyingSymbol: undefined,
    currency: undefined,
    roundLot: undefined,
    minTradeVol: undefined,
    minPriceIncrement: undefined,
    lotSize: undefined,
    maxTradeVol: undefined,
    securityTradingStatus: undefined,
  };
}

function parseSecurityListInstruments(fields: readonly FixField[]): readonly FixSecurityListInstrument[] {
  const groupStart = fields.findIndex((field) => field.tag === 146);
  if (groupStart === -1) {
    return [];
  }

  const instruments: FixSecurityListInstrument[] = [];
  let current: MutableSecurityListInstrument | undefined;

  for (let i = groupStart + 1; i < fields.length; i++) {
    const field = fields[i];
    if (field === undefined || field.tag === 10) {
      break;
    }
    if (field.tag === 55) {
      if (current !== undefined) {
        instruments.push(current);
      }
      current = createSecurityListInstrument(field.value);
      continue;
    }
    if (current === undefined) {
      continue;
    }
    switch (field.tag) {
      case 48:
        current.securityId = field.value;
        break;
      case 22:
        current.securityIdSource = field.value;
        break;
      case 167:
        current.securityType = field.value;
        break;
      case 762:
        current.securitySubType = field.value;
        break;
      case 200:
        current.maturityMonthYear = field.value;
        break;
      case 541:
        current.maturityDate = field.value;
        break;
      case 202:
        current.strikePrice = field.value;
        break;
      case 201:
        current.putOrCall = field.value;
        break;
      case 231:
        current.contractMultiplier = field.value;
        break;
      case 311:
        current.underlyingSymbol = field.value;
        break;
      case 15:
        current.currency = field.value;
        break;
      case 561:
        current.roundLot = field.value;
        break;
      case 562:
        current.minTradeVol = field.value;
        break;
      case 969:
        current.minPriceIncrement = field.value;
        break;
      case 20014:
        current.lotSize = field.value;
        break;
      case 20016:
        current.maxTradeVol = field.value;
        break;
      case 326:
        current.securityTradingStatus = field.value;
        break;
      default:
        break;
    }
  }

  if (current !== undefined) {
    instruments.push(current);
  }
  return instruments;
}

/**
 * Parse a decoded `FixMessage` into a typed `ParsedFixMessage` discriminated union.
 */
export function parseFixMessage(msg: FixMessage): ParsedFixMessage {
  switch (msg.msgType) {
    case "A":
      return {
        kind: "logon",
        raw: msg,
        heartBtInt: parseOptionalInt(msg.get(108)),
        cashDecimals: parseOptionalInt(msg.get(20017)),
        xyzQuantum: msg.get(20018),
      };
    case "5":
      return {
        kind: "logout",
        raw: msg,
        text: msg.get(58),
      };
    case "0":
      return {
        kind: "heartbeat",
        raw: msg,
        testReqId: msg.get(112),
      };
    case "1":
      return {
        kind: "testRequest",
        raw: msg,
        testReqId: msg.get(112),
      };
    case "2":
      return {
        kind: "resendRequest",
        raw: msg,
        beginSeqNo: parseOptionalInt(msg.get(7)),
        endSeqNo: parseOptionalInt(msg.get(16)),
      };
    case "3":
      return {
        kind: "reject",
        raw: msg,
        refSeqNum: parseOptionalInt(msg.get(45)),
        text: msg.get(58),
      };
    case "4":
      return {
        kind: "sequenceReset",
        raw: msg,
        newSeqNo: parseOptionalInt(msg.get(36)),
        gapFillFlag: msg.get(123) === "Y",
      };
    case "8": {
      const side = msg.get(54);
      const positionEffect = msg.get(77);
      return {
        kind: "executionReport",
        raw: msg,
        orderId: msg.get(37),
        clOrdId: msg.get(11),
        execId: msg.get(17),
        execType: msg.get(150),
        ordStatus: msg.get(39),
        symbol: msg.get(55),
        securityId: msg.get(48),
        side,
        positionEffect,
        positionSide: positionSideFromFixEffect(side, positionEffect),
        orderQty: msg.get(38),
        maxFloor: msg.get(111),
        price: msg.get(44),
        lastQty: msg.get(32),
        lastPx: msg.get(31),
        cumQty: msg.get(14),
        leavesQty: msg.get(151),
        ocoGroup: msg.get(20021),
        adlLots: parseOptionalInt(msg.get(20010)),
        adlPosition: parseOptionalInt(msg.get(20011)),
        adlCash: msg.get(20012),
        adlAtMark: parseOptionalFixBool(msg.get(20013)),
        text: msg.get(58),
      };
    }
    case "r":
      return {
        kind: "orderMassCancelReport",
        raw: msg,
        clOrdId: msg.get(11),
        orderId: msg.get(37),
        massCancelRequestType: msg.get(530),
        massCancelResponse: msg.get(531),
        totalAffectedOrders: parseOptionalInt(msg.get(533)),
        massCancelRejectReason: msg.get(532),
        symbol: msg.get(55),
        securityId: msg.get(48),
        side: msg.get(54),
        transactTime: msg.get(60),
        text: msg.get(58),
        accountSeq: msg.get(20002),
        ownerSession: parseOptionalInt(msg.get(20006)),
        accountReportReqId: msg.get(20003),
      };
    case "9":
      return {
        kind: "orderCancelReject",
        raw: msg,
        orderId: msg.get(37),
        clOrdId: msg.get(11),
        origClOrdId: msg.get(41),
        ordStatus: msg.get(39),
        cxlRejReason: msg.get(102),
        text: msg.get(58),
      };
    case "j":
      return {
        kind: "businessMessageReject",
        raw: msg,
        refMsgType: msg.get(372),
        businessRejectReason: msg.get(380),
        text: msg.get(58),
      };
    case "y":
      return {
        kind: "securityList",
        raw: msg,
        securityReqId: msg.get(320),
        securityResponseId: msg.get(322),
        securityRequestResult: msg.get(560),
        totNoRelatedSym: parseOptionalInt(msg.get(393)),
        lastFragment: parseOptionalFixBool(msg.get(893)),
        text: msg.get(58),
        instruments: parseSecurityListInstruments(msg.fields),
      };
    case "f":
      return {
        kind: "securityStatus",
        raw: msg,
        symbol: msg.get(55),
        securityId: msg.get(48),
        securityTradingStatus: msg.get(326),
      };
    case "U2":
      return {
        kind: "accountReportStatus",
        raw: msg,
        reqId: msg.get(20003),
        status: parseOptionalInt(msg.get(20005)),
        accountSeq: parseOptionalInt(msg.get(20002)),
        latestAccountSeq: parseOptionalInt(msg.get(20007)),
        text: msg.get(58),
      };
    case "U3":
      return {
        kind: "liquidationReport",
        raw: msg,
        accountSeq: parseOptionalInt(msg.get(20002)),
        status: parseOptionalInt(msg.get(20008)),
        outcome: msg.get(20009),
        text: msg.get(58),
      };
    default:
      return {
        kind: "unknown",
        raw: msg,
      };
  }
}

/**
 * Streaming FIX 4.4 frame extractor over arbitrary TCP/TLS byte chunks.
 */
export class FixFrameBuffer {
  private buf: Uint8Array = new Uint8Array(0);
  private readonly maxFrameBytes: number;

  public constructor(maxFrameBytes = 1_048_576) {
    this.maxFrameBytes = maxFrameBytes;
  }

  public push(chunk: Uint8Array): FixMessage[] {
    const merged = new Uint8Array(this.buf.byteLength + chunk.byteLength);
    merged.set(this.buf, 0);
    merged.set(chunk, this.buf.byteLength);
    this.buf = merged;

    const messages: FixMessage[] = [];
    const prefix = UTF8_ENCODER.encode(`8=${FIX_BEGIN_STRING}${FIX_SOH}9=`);

    while (this.buf.byteLength >= prefix.byteLength + 2) {
      for (let i = 0; i < prefix.byteLength; i++) {
        if (this.buf[i] !== prefix[i]) {
          throw new ProtocolError("fix stream desynchronized: invalid BeginString prefix", "fix");
        }
      }
      const sohIdx = this.buf.indexOf(FIX_SOH_BYTE, prefix.byteLength);
      if (sohIdx === -1) {
        if (this.buf.byteLength > prefix.byteLength + 12) {
          throw new ProtocolError("fix BodyLength field exceeds maximum digits", "fix");
        }
        break;
      }

      const lenStr = UTF8_DECODER.decode(this.buf.subarray(prefix.byteLength, sohIdx));
      const bodyLen = Number(lenStr);
      if (!Number.isInteger(bodyLen) || bodyLen < 0) {
        throw new ProtocolError(`invalid fix BodyLength: ${lenStr}`, "fix");
      }

      const totalLen = sohIdx + 1 + bodyLen + 7; // + "10=XXX\x01"
      if (totalLen > this.maxFrameBytes) {
        throw new ProtocolError(
          `fix frame size ${totalLen} exceeds limit ${this.maxFrameBytes}`,
          "fix",
        );
      }
      if (this.buf.byteLength < totalLen) {
        break;
      }

      const frame = this.buf.subarray(0, totalLen);
      messages.push(decodeFixMessage(frame));
      this.buf = this.buf.slice(totalLen);
    }

    return messages;
  }
}

export interface FixClientOptions {
  readonly host?: string;
  readonly port?: number;
  readonly accountId: number;
  readonly token: string;
  readonly senderCompId?: string;
  readonly targetCompId?: string;
  readonly tlsOptions?: tls.ConnectionOptions;
  /** Optional override for silent-cut detection in milliseconds (default: `3 * negotiated HeartBtInt` seconds). */
  readonly livenessTimeoutMs?: number;
  /** Optional custom Duplex stream factory for unit tests. */
  readonly connectTransport?: () => Promise<Duplex>;
}

export interface FixLogonOptions {
  readonly heartBtInt?: number;
  readonly cancelOnDisconnect?: boolean;
  readonly timeoutMs?: number;
}

export interface FixNewOrderParams {
  readonly clOrdId: BigIntInput;
  readonly symbol?: string;
  readonly securityId?: number;
  readonly side: "1" | "2";
  /** Hedge-mode leg (`long` or `short`); emitted as `PositionEffect (77)` (`O`/`C`), omitted when absent. */
  readonly positionSide?: PositionSide;
  readonly orderQty: BigIntInput;
  /** Iceberg display quantity (`MaxFloor`, tag `111`); omitted when absent. */
  readonly maxFloor?: BigIntInput;
  readonly ordType: "1" | "2" | "3" | "4" | "J";
  readonly price?: string;
  readonly stopPx?: string;
  readonly timeInForce?: "1" | "3" | "4";
  readonly account?: number;
  readonly execInst?: "6" | "E" | "6 E";
  readonly triggerSource?: "1" | "2" | "3";
  /** Shared OCO group identifier (`OcoGroup`, tag `20021`; omit if none). Manually cancelling one leg does not cancel the other. */
  readonly ocoGroup?: BigIntInput;
  readonly transactTime?: string;
}

export interface FixMassCancelRequestParams {
  readonly clOrdId: BigIntInput;
  readonly massCancelRequestType: "1" | "7";
  readonly symbol?: string;
  readonly securityId?: number;
  readonly side?: "1" | "2";
  readonly transactTime?: string;
}

export interface FixCancelOrderParams {
  readonly clOrdId: BigIntInput;
  readonly origClOrdId: BigIntInput;
  readonly side: "1" | "2";
  readonly orderId?: BigIntInput;
  readonly account?: number;
  readonly symbol?: string;
  readonly securityId?: number;
  readonly orderQty?: BigIntInput;
  readonly transactTime?: string;
}

export interface FixReplaceOrderParams {
  readonly clOrdId: BigIntInput;
  readonly origClOrdId: BigIntInput;
  readonly side: "1" | "2";
  /** Hedge-mode leg (`long` or `short`); emitted as `PositionEffect (77)` (`O`/`C`), omitted when absent. */
  readonly positionSide?: PositionSide;
  readonly orderQty: BigIntInput;
  /** Optional iceberg display quantity restatement (`MaxFloor`, tag `111`); omitted when absent. */
  readonly maxFloor?: BigIntInput;
  readonly price: string;
  readonly symbol?: string;
  readonly securityId?: number;
  readonly orderId?: BigIntInput;
  readonly account?: number;
  readonly timeInForce?: "1";
  readonly transactTime?: string;
}

export interface FixSecurityListRequestParams {
  readonly securityReqId: string;
  readonly subscriptionRequestType?: "0" | "1";
}

export interface FixAccountReportRequestParams {
  readonly reqId: string;
  readonly fromAccountSeq: BigIntInput;
}

function toIntStr(value: BigIntInput): string {
  return typeof value === "bigint" ? value.toString(10) : value;
}

interface FixWaiter {
  readonly resolve: (result: IteratorResult<ParsedFixMessage>) => void;
  readonly reject: (err: unknown) => void;
}

/**
 * Zero-dependency FIX 4.4 over TLS client for Xynthex (`xynthex.quantstratum.com:9878`).
 */
export class FixClient {
  private readonly host: string;
  private readonly port: number;
  private readonly accountId: number;
  private readonly token: string;
  private readonly senderCompId: string;
  private readonly targetCompId: string;
  private readonly tlsOptions: tls.ConnectionOptions;
  private readonly livenessTimeoutMs: number | undefined;
  private readonly connectTransport: (() => Promise<Duplex>) | undefined;

  private socket: Duplex | undefined;
  private seqNum = 1;
  private closed = false;
  private terminalError: Error | undefined;
  private activeLivenessTimeoutMs: number | undefined;
  private livenessTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly frameBuffer = new FixFrameBuffer();

  private readonly messageListeners = new Set<(msg: ParsedFixMessage) => void>();
  private readonly errorListeners = new Set<(err: Error) => void>();
  private readonly queue: ParsedFixMessage[] = [];
  private readonly waiters: FixWaiter[] = [];

  public constructor(options: FixClientOptions) {
    this.host = options.host ?? DEFAULT_FIX_HOST;
    this.port = options.port ?? DEFAULT_FIX_PORT;
    this.accountId = options.accountId;
    this.token = options.token;
    this.senderCompId = options.senderCompId ?? `ACC${options.accountId}`;
    this.targetCompId = options.targetCompId ?? DEFAULT_FIX_TARGET_COMP_ID;
    this.tlsOptions = options.tlsOptions ?? {};
    if (
      options.livenessTimeoutMs !== undefined &&
      (!Number.isFinite(options.livenessTimeoutMs) || options.livenessTimeoutMs <= 0)
    ) {
      throw new SessionError(
        `fix livenessTimeoutMs must be a positive finite number, got ${options.livenessTimeoutMs}`,
      );
    }
    this.livenessTimeoutMs = options.livenessTimeoutMs;
    this.connectTransport = options.connectTransport;
  }

  /**
   * Establish the underlying TLS transport connection.
   */
  public async connect(): Promise<void> {
    if (this.socket !== undefined) {
      throw new SessionError("fix client is already connected");
    }
    this.closed = false;
    this.terminalError = undefined;
    this.clearLivenessTimer();
    this.activeLivenessTimeoutMs = undefined;
    this.queue.length = 0;
    this.seqNum = 1;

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
              reject(new SessionError(`fix tls connect failed: ${err.message}`, undefined, { cause: err }));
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
          const parsed = parseFixMessage(frame);
          this.dispatch(parsed);
        }
      } catch (err: unknown) {
        const wrapped =
          err instanceof Error
            ? err
            : new ProtocolError("fix stream decode error", "fix", { cause: err });
        this.emitError(wrapped);
      }
    });

    sock.on("error", (err: Error) => {
      this.emitError(new SessionError(`fix transport error: ${err.message}`, undefined, { cause: err }));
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
  }

  /**
   * Send FIX Logon (`35=A`) and await Logon acknowledgement (`35=A`) or Logout rejection (`35=5`).
   */
  public async logon(
    options: FixLogonOptions = {},
  ): Promise<Extract<ParsedFixMessage, { readonly kind: "logon" }>> {
    const heartBtInt = options.heartBtInt ?? 30;
    const timeoutMs = options.timeoutMs ?? 5_000;
    if (!Number.isInteger(heartBtInt) || heartBtInt < 1 || heartBtInt > 120) {
      throw new ProtocolError(`fix HeartBtInt must be in 1..120, got ${heartBtInt}`, "fix");
    }

    const fields: FixField[] = [
      { tag: 98, value: "0" },
      { tag: 108, value: String(heartBtInt) },
      { tag: 141, value: "Y" },
      { tag: 553, value: String(this.accountId) },
      { tag: 554, value: this.token },
    ];
    if (options.cancelOnDisconnect !== undefined) {
      fields.push({ tag: 20001, value: options.cancelOnDisconnect ? "Y" : "N" });
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          unsub();
          reject(new SessionError(`fix logon timed out after ${timeoutMs} ms`));
        }
      }, timeoutMs);

      const unsub = this.onMessage((msg) => {
        if (settled) {
          return;
        }
        if (msg.kind === "logon") {
          settled = true;
          clearTimeout(timer);
          unsub();
          const negotiatedSec =
            msg.heartBtInt !== undefined && msg.heartBtInt > 0 ? msg.heartBtInt : heartBtInt;
          this.activeLivenessTimeoutMs = this.livenessTimeoutMs ?? 3 * negotiatedSec * 1_000;
          this.resetLivenessTimer();
          resolve(msg);
        } else if (msg.kind === "logout") {
          settled = true;
          clearTimeout(timer);
          unsub();
          reject(new SessionError(`fix logon rejected: ${msg.text ?? "logout"}`));
        }
      });

      try {
        this.sendRaw("A", fields);
      } catch (err: unknown) {
        settled = true;
        clearTimeout(timer);
        unsub();
        reject(err instanceof Error ? err : new SessionError("failed to send fix logon"));
      }
    });
  }

  /**
   * Send FIX Logout (`35=5`) and close the socket.
   */
  public logout(text?: string): void {
    const fields: FixField[] = text !== undefined ? [{ tag: 58, value: text }] : [];
    this.sendRaw("5", fields);
  }

  /**
   * Send FIX Heartbeat (`35=0`), optionally echoing `TestReqID (112)`.
   */
  public heartbeat(testReqId?: string): void {
    const fields: FixField[] = testReqId !== undefined ? [{ tag: 112, value: testReqId }] : [];
    this.sendRaw("0", fields);
  }

  /**
   * Send FIX TestRequest (`35=1`).
   */
  public testRequest(testReqId: string): void {
    this.sendRaw("1", [{ tag: 112, value: testReqId }]);
  }

  /**
   * Send NewOrderSingle (`35=D`).
   */
  public newOrderSingle(params: FixNewOrderParams): void {
    const fields: FixField[] = [{ tag: 11, value: toIntStr(params.clOrdId) }];
    if (params.account !== undefined) {
      fields.push({ tag: 1, value: String(params.account) });
    }
    if (params.symbol !== undefined) {
      fields.push({ tag: 55, value: params.symbol });
    }
    if (params.securityId !== undefined) {
      fields.push({ tag: 48, value: String(params.securityId) });
      fields.push({ tag: 22, value: "8" });
    }
    fields.push({ tag: 54, value: params.side });
    if (params.positionSide !== undefined) {
      fields.push({ tag: 77, value: positionSideToFixEffect(params.side, params.positionSide) });
    }
    fields.push(
      { tag: 60, value: params.transactTime ?? formatFixTimestamp() },
      { tag: 38, value: toIntStr(params.orderQty) },
      { tag: 40, value: params.ordType },
    );
    if (params.price !== undefined) {
      fields.push({ tag: 44, value: params.price });
    }
    if (params.stopPx !== undefined) {
      fields.push({ tag: 99, value: params.stopPx });
    }
    if (params.timeInForce !== undefined) {
      fields.push({ tag: 59, value: params.timeInForce });
    }
    if (params.execInst !== undefined) {
      fields.push({ tag: 18, value: params.execInst });
    }
    if (params.maxFloor !== undefined) {
      fields.push({ tag: 111, value: toIntStr(params.maxFloor) });
    }
    if (params.triggerSource !== undefined) {
      fields.push({ tag: 20019, value: params.triggerSource });
    }
    if (params.ocoGroup !== undefined) {
      fields.push({ tag: 20021, value: toIntStr(params.ocoGroup) });
    }
    this.sendRaw("D", fields);
  }

  /**
   * Send OrderMassCancelRequest (`35=q`).
   */
  public massCancelRequest(params: FixMassCancelRequestParams): void {
    const fields: FixField[] = [
      { tag: 11, value: toIntStr(params.clOrdId) },
      { tag: 530, value: params.massCancelRequestType },
    ];
    if (params.symbol !== undefined) {
      fields.push({ tag: 55, value: params.symbol });
    }
    if (params.securityId !== undefined) {
      fields.push({ tag: 48, value: String(params.securityId) });
      fields.push({ tag: 22, value: "8" });
    }
    if (params.side !== undefined) {
      fields.push({ tag: 54, value: params.side });
    }
    fields.push({ tag: 60, value: params.transactTime ?? formatFixTimestamp() });
    this.sendRaw("q", fields);
  }

  /**
   * Send OrderCancelRequest (`35=F`).
   */
  public cancelOrder(params: FixCancelOrderParams): void {
    const fields: FixField[] = [
      { tag: 11, value: toIntStr(params.clOrdId) },
      { tag: 41, value: toIntStr(params.origClOrdId) },
    ];
    if (params.orderId !== undefined) {
      fields.push({ tag: 37, value: toIntStr(params.orderId) });
    }
    if (params.account !== undefined) {
      fields.push({ tag: 1, value: String(params.account) });
    }
    if (params.symbol !== undefined) {
      fields.push({ tag: 55, value: params.symbol });
    }
    if (params.securityId !== undefined) {
      fields.push({ tag: 48, value: String(params.securityId) });
      fields.push({ tag: 22, value: "8" });
    }
    fields.push(
      { tag: 54, value: params.side },
      { tag: 60, value: params.transactTime ?? formatFixTimestamp() },
    );
    if (params.orderQty !== undefined) {
      fields.push({ tag: 38, value: toIntStr(params.orderQty) });
    }
    this.sendRaw("F", fields);
  }

  /**
   * Send OrderCancelReplaceRequest (`35=G`).
   */
  public replaceOrder(params: FixReplaceOrderParams): void {
    const fields: FixField[] = [
      { tag: 11, value: toIntStr(params.clOrdId) },
      { tag: 41, value: toIntStr(params.origClOrdId) },
    ];
    if (params.orderId !== undefined) {
      fields.push({ tag: 37, value: toIntStr(params.orderId) });
    }
    if (params.account !== undefined) {
      fields.push({ tag: 1, value: String(params.account) });
    }
    if (params.symbol !== undefined) {
      fields.push({ tag: 55, value: params.symbol });
    }
    if (params.securityId !== undefined) {
      fields.push({ tag: 48, value: String(params.securityId) });
      fields.push({ tag: 22, value: "8" });
    }
    fields.push(
      { tag: 54, value: params.side },
      { tag: 60, value: params.transactTime ?? formatFixTimestamp() },
      { tag: 38, value: toIntStr(params.orderQty) },
      { tag: 40, value: "2" },
      { tag: 44, value: params.price },
    );
    if (params.timeInForce !== undefined) {
      fields.push({ tag: 59, value: params.timeInForce });
    }
    if (params.maxFloor !== undefined) {
      fields.push({ tag: 111, value: toIntStr(params.maxFloor) });
    }
    this.sendRaw("G", fields);
  }

  /**
   * Send SecurityListRequest (`35=x`).
   */
  public securityListRequest(params: FixSecurityListRequestParams): void {
    const fields: FixField[] = [
      { tag: 320, value: params.securityReqId },
      { tag: 559, value: "4" },
    ];
    if (params.subscriptionRequestType !== undefined) {
      fields.push({ tag: 263, value: params.subscriptionRequestType });
    }
    this.sendRaw("x", fields);
  }

  /**
   * Send AccountReportRequest (`35=U1`).
   */
  public accountReportRequest(params: FixAccountReportRequestParams): void {
    this.sendRaw("U1", [
      { tag: 20003, value: params.reqId },
      { tag: 20004, value: toIntStr(params.fromAccountSeq) },
    ]);
  }

  /**
   * Encode and write an arbitrary FIX 4.4 message, incrementing `MsgSeqNum (34)`.
   */
  public sendRaw(msgType: string, bodyFields: readonly FixField[]): void {
    if (this.terminalError !== undefined) {
      throw this.terminalError;
    }
    if (this.socket === undefined || this.closed) {
      throw new SessionError("fix transport is not connected");
    }
    const bytes = encodeFixMessage(
      {
        msgType,
        msgSeqNum: this.seqNum,
        senderCompId: this.senderCompId,
        targetCompId: this.targetCompId,
      },
      bodyFields,
    );
    this.seqNum += 1;
    this.socket.write(bytes);
  }

  public onMessage(listener: (msg: ParsedFixMessage) => void): () => void {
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

  public messages(): AsyncIterableIterator<ParsedFixMessage> {
    const iterator: AsyncIterableIterator<ParsedFixMessage> = {
      next: (): Promise<IteratorResult<ParsedFixMessage>> => {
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
        return new Promise<IteratorResult<ParsedFixMessage>>((resolve, reject) => {
          this.waiters.push({ resolve, reject });
        });
      },
      [Symbol.asyncIterator](): AsyncIterableIterator<ParsedFixMessage> {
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

  private dispatch(msg: ParsedFixMessage): void {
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
    const err = new HeartbeatTimeoutError("fix", timeoutMs);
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
