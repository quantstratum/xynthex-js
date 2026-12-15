// SPDX-License-Identifier: MIT

import { CodecError } from "../errors.js";
import type { FixpFlowTypeValue } from "../types.js";
import {
  FIXP_SCHEMA_ID,
  FIXP_SCHEMA_VERSION,
  SBE_HEADER_LENGTH,
  encodeUtf8,
  ensureBounds,
  readSbeHeader,
  readVarBytes,
  readVarString,
  viewOf,
  writeSbeHeader,
  writeVarBytes,
} from "./codec.js";

export const FixpTemplate = {
  Negotiate: 1,
  NegotiationResponse: 2,
  NegotiationReject: 3,
  Establish: 5,
  EstablishmentAck: 6,
  EstablishmentReject: 7,
  Sequence: 8,
  Context: 9,
  UnsequencedHeartbeat: 10,
  RetransmitRequest: 11,
  Retransmission: 12,
  RetransmitReject: 13,
  Terminate: 14,
  FinishedSending: 15,
  FinishedReceiving: 16,
  Applied: 17,
  NotApplied: 18,
} as const;

export type FixpMessage =
  | {
      readonly kind: "negotiate";
      readonly sessionId: Uint8Array;
      readonly timestamp: bigint;
      readonly clientFlow: number;
      readonly credentials: Uint8Array;
    }
  | {
      readonly kind: "negotiationResponse";
      readonly sessionId: Uint8Array;
      readonly requestTimestamp: bigint;
      readonly serverFlow: number;
      readonly credentials: Uint8Array;
    }
  | {
      readonly kind: "negotiationReject";
      readonly sessionId: Uint8Array;
      readonly requestTimestamp: bigint;
      readonly code: number;
      readonly reason: string;
    }
  | {
      readonly kind: "establish";
      readonly sessionId: Uint8Array;
      readonly timestamp: bigint;
      readonly keepaliveInterval: number;
      readonly nextSeqNo: bigint;
      readonly credentials: Uint8Array;
    }
  | {
      readonly kind: "establishmentAck";
      readonly sessionId: Uint8Array;
      readonly requestTimestamp: bigint;
      readonly keepaliveInterval: number;
      readonly nextSeqNo: bigint;
    }
  | {
      readonly kind: "establishmentReject";
      readonly sessionId: Uint8Array;
      readonly requestTimestamp: bigint;
      readonly code: number;
      readonly reason: string;
    }
  | {
      readonly kind: "sequence";
      readonly nextSeqNo: bigint;
    }
  | {
      readonly kind: "context";
      readonly sessionId: Uint8Array;
      readonly nextSeqNo: bigint;
    }
  | {
      readonly kind: "unsequencedHeartbeat";
    }
  | {
      readonly kind: "retransmitRequest";
      readonly sessionId: Uint8Array;
      readonly timestamp: bigint;
      readonly fromSeqNo: bigint;
      readonly count: number;
    }
  | {
      readonly kind: "retransmission";
      readonly sessionId: Uint8Array;
      readonly requestTimestamp: bigint;
      readonly nextSeqNo: bigint;
      readonly count: number;
    }
  | {
      readonly kind: "retransmitReject";
      readonly sessionId: Uint8Array;
      readonly requestTimestamp: bigint;
      readonly code: number;
      readonly reason: string;
    }
  | {
      readonly kind: "terminate";
      readonly sessionId: Uint8Array;
      readonly code: number;
      readonly reason: string;
    }
  | {
      readonly kind: "finishedSending";
      readonly sessionId: Uint8Array;
      readonly lastSeqNo: bigint;
    }
  | {
      readonly kind: "finishedReceiving";
      readonly sessionId: Uint8Array;
    }
  | {
      readonly kind: "applied";
      readonly fromSeqNo: bigint;
      readonly count: number;
    }
  | {
      readonly kind: "notApplied";
      readonly fromSeqNo: bigint;
      readonly count: number;
    };

function assertSessionId(sessionId: Uint8Array, templateId: number): void {
  if (sessionId.byteLength !== 16) {
    throw new CodecError(
      `fixp sessionId must be 16 bytes, got ${sessionId.byteLength}`,
      templateId,
    );
  }
}

function allocFixp(blockLength: number, templateId: number, extraBytes = 0): Uint8Array {
  const buf = new Uint8Array(SBE_HEADER_LENGTH + blockLength + extraBytes);
  writeSbeHeader(buf, 0, {
    blockLength,
    templateId,
    schemaId: FIXP_SCHEMA_ID,
    version: FIXP_SCHEMA_VERSION,
  });
  return buf;
}

export function encodeFixpNegotiate(params: {
  readonly sessionId: Uint8Array;
  readonly timestamp: bigint;
  readonly clientFlow: FixpFlowTypeValue;
  readonly credentials: Uint8Array;
}): Uint8Array {
  assertSessionId(params.sessionId, FixpTemplate.Negotiate);
  const blockLength = 25;
  const buf = allocFixp(blockLength, FixpTemplate.Negotiate, 2 + params.credentials.byteLength);
  const view = viewOf(buf);
  const base = SBE_HEADER_LENGTH;
  buf.set(params.sessionId, base);
  view.setBigUint64(base + 16, params.timestamp, true);
  view.setUint8(base + 24, params.clientFlow);
  writeVarBytes(buf, base + blockLength, params.credentials, FixpTemplate.Negotiate);
  return buf;
}

export function encodeFixpEstablish(params: {
  readonly sessionId: Uint8Array;
  readonly timestamp: bigint;
  readonly keepaliveInterval: number;
  readonly nextSeqNo: bigint;
  readonly credentials: Uint8Array;
}): Uint8Array {
  assertSessionId(params.sessionId, FixpTemplate.Establish);
  const blockLength = 36;
  const buf = allocFixp(blockLength, FixpTemplate.Establish, 2 + params.credentials.byteLength);
  const view = viewOf(buf);
  const base = SBE_HEADER_LENGTH;
  buf.set(params.sessionId, base);
  view.setBigUint64(base + 16, params.timestamp, true);
  view.setUint32(base + 24, params.keepaliveInterval, true);
  view.setBigUint64(base + 28, params.nextSeqNo, true);
  writeVarBytes(buf, base + blockLength, params.credentials, FixpTemplate.Establish);
  return buf;
}

export function encodeFixpSequence(nextSeqNo: bigint): Uint8Array {
  const buf = allocFixp(8, FixpTemplate.Sequence);
  viewOf(buf).setBigUint64(SBE_HEADER_LENGTH, nextSeqNo, true);
  return buf;
}

export function encodeFixpContext(sessionId: Uint8Array, nextSeqNo: bigint): Uint8Array {
  assertSessionId(sessionId, FixpTemplate.Context);
  const buf = allocFixp(24, FixpTemplate.Context);
  const base = SBE_HEADER_LENGTH;
  buf.set(sessionId, base);
  viewOf(buf).setBigUint64(base + 16, nextSeqNo, true);
  return buf;
}

export function encodeFixpUnsequencedHeartbeat(): Uint8Array {
  return allocFixp(0, FixpTemplate.UnsequencedHeartbeat);
}

export function encodeFixpRetransmitRequest(params: {
  readonly sessionId: Uint8Array;
  readonly timestamp: bigint;
  readonly fromSeqNo: bigint;
  readonly count: number;
}): Uint8Array {
  assertSessionId(params.sessionId, FixpTemplate.RetransmitRequest);
  const buf = allocFixp(36, FixpTemplate.RetransmitRequest);
  const base = SBE_HEADER_LENGTH;
  const view = viewOf(buf);
  buf.set(params.sessionId, base);
  view.setBigUint64(base + 16, params.timestamp, true);
  view.setBigUint64(base + 24, params.fromSeqNo, true);
  view.setUint32(base + 32, params.count, true);
  return buf;
}

export function encodeFixpTerminate(params: {
  readonly sessionId: Uint8Array;
  readonly code: number;
  readonly reason: string;
}): Uint8Array {
  assertSessionId(params.sessionId, FixpTemplate.Terminate);
  const reasonBytes = encodeUtf8(params.reason);
  const blockLength = 17;
  const buf = allocFixp(blockLength, FixpTemplate.Terminate, 2 + reasonBytes.byteLength);
  const base = SBE_HEADER_LENGTH;
  buf.set(params.sessionId, base);
  viewOf(buf).setUint8(base + 16, params.code);
  writeVarBytes(buf, base + blockLength, reasonBytes, FixpTemplate.Terminate);
  return buf;
}

export function encodeFixpFinishedSending(sessionId: Uint8Array, lastSeqNo: bigint): Uint8Array {
  assertSessionId(sessionId, FixpTemplate.FinishedSending);
  const buf = allocFixp(24, FixpTemplate.FinishedSending);
  const base = SBE_HEADER_LENGTH;
  buf.set(sessionId, base);
  viewOf(buf).setBigUint64(base + 16, lastSeqNo, true);
  return buf;
}

export function encodeFixpFinishedReceiving(sessionId: Uint8Array): Uint8Array {
  assertSessionId(sessionId, FixpTemplate.FinishedReceiving);
  const buf = allocFixp(16, FixpTemplate.FinishedReceiving);
  buf.set(sessionId, SBE_HEADER_LENGTH);
  return buf;
}

export function encodeFixpApplied(fromSeqNo: bigint, count: number): Uint8Array {
  const buf = allocFixp(12, FixpTemplate.Applied);
  const view = viewOf(buf);
  view.setBigUint64(SBE_HEADER_LENGTH, fromSeqNo, true);
  view.setUint32(SBE_HEADER_LENGTH + 8, count, true);
  return buf;
}

export function encodeFixpNotApplied(fromSeqNo: bigint, count: number): Uint8Array {
  const buf = allocFixp(12, FixpTemplate.NotApplied);
  const view = viewOf(buf);
  view.setBigUint64(SBE_HEADER_LENGTH, fromSeqNo, true);
  view.setUint32(SBE_HEADER_LENGTH + 8, count, true);
  return buf;
}

/**
 * Decode any FIXP session message (Schema `2748`, Version `0`, Templates `1`..`18`).
 */
export function decodeFixpMessage(buf: Uint8Array): FixpMessage {
  const hdr = readSbeHeader(buf, 0);
  if (hdr.schemaId !== FIXP_SCHEMA_ID) {
    throw new CodecError(
      `unexpected fixp schemaId ${hdr.schemaId}, expected ${FIXP_SCHEMA_ID}`,
      hdr.templateId,
      4,
    );
  }
  const base = SBE_HEADER_LENGTH;
  ensureBounds(buf, base, hdr.blockLength, hdr.templateId);
  const view = viewOf(buf);
  const varStart = base + hdr.blockLength;

  switch (hdr.templateId) {
    case FixpTemplate.Negotiate: {
      ensureBounds(buf, base, 25, hdr.templateId);
      const { bytes: credentials } = readVarBytes(buf, varStart, hdr.templateId);
      return {
        kind: "negotiate",
        sessionId: buf.slice(base, base + 16),
        timestamp: view.getBigUint64(base + 16, true),
        clientFlow: view.getUint8(base + 24),
        credentials,
      };
    }
    case FixpTemplate.NegotiationResponse: {
      ensureBounds(buf, base, 25, hdr.templateId);
      const { bytes: credentials } = readVarBytes(buf, varStart, hdr.templateId);
      return {
        kind: "negotiationResponse",
        sessionId: buf.slice(base, base + 16),
        requestTimestamp: view.getBigUint64(base + 16, true),
        serverFlow: view.getUint8(base + 24),
        credentials,
      };
    }
    case FixpTemplate.NegotiationReject: {
      ensureBounds(buf, base, 25, hdr.templateId);
      const { value: reason } = readVarString(buf, varStart, hdr.templateId);
      return {
        kind: "negotiationReject",
        sessionId: buf.slice(base, base + 16),
        requestTimestamp: view.getBigUint64(base + 16, true),
        code: view.getUint8(base + 24),
        reason,
      };
    }
    case FixpTemplate.Establish: {
      ensureBounds(buf, base, 36, hdr.templateId);
      const { bytes: credentials } = readVarBytes(buf, varStart, hdr.templateId);
      return {
        kind: "establish",
        sessionId: buf.slice(base, base + 16),
        timestamp: view.getBigUint64(base + 16, true),
        keepaliveInterval: view.getUint32(base + 24, true),
        nextSeqNo: view.getBigUint64(base + 28, true),
        credentials,
      };
    }
    case FixpTemplate.EstablishmentAck: {
      ensureBounds(buf, base, 36, hdr.templateId);
      return {
        kind: "establishmentAck",
        sessionId: buf.slice(base, base + 16),
        requestTimestamp: view.getBigUint64(base + 16, true),
        keepaliveInterval: view.getUint32(base + 24, true),
        nextSeqNo: view.getBigUint64(base + 28, true),
      };
    }
    case FixpTemplate.EstablishmentReject: {
      ensureBounds(buf, base, 25, hdr.templateId);
      const { value: reason } = readVarString(buf, varStart, hdr.templateId);
      return {
        kind: "establishmentReject",
        sessionId: buf.slice(base, base + 16),
        requestTimestamp: view.getBigUint64(base + 16, true),
        code: view.getUint8(base + 24),
        reason,
      };
    }
    case FixpTemplate.Sequence: {
      ensureBounds(buf, base, 8, hdr.templateId);
      return {
        kind: "sequence",
        nextSeqNo: view.getBigUint64(base, true),
      };
    }
    case FixpTemplate.Context: {
      ensureBounds(buf, base, 24, hdr.templateId);
      return {
        kind: "context",
        sessionId: buf.slice(base, base + 16),
        nextSeqNo: view.getBigUint64(base + 16, true),
      };
    }
    case FixpTemplate.UnsequencedHeartbeat: {
      return { kind: "unsequencedHeartbeat" };
    }
    case FixpTemplate.RetransmitRequest: {
      ensureBounds(buf, base, 36, hdr.templateId);
      return {
        kind: "retransmitRequest",
        sessionId: buf.slice(base, base + 16),
        timestamp: view.getBigUint64(base + 16, true),
        fromSeqNo: view.getBigUint64(base + 24, true),
        count: view.getUint32(base + 32, true),
      };
    }
    case FixpTemplate.Retransmission: {
      ensureBounds(buf, base, 36, hdr.templateId);
      return {
        kind: "retransmission",
        sessionId: buf.slice(base, base + 16),
        requestTimestamp: view.getBigUint64(base + 16, true),
        nextSeqNo: view.getBigUint64(base + 24, true),
        count: view.getUint32(base + 32, true),
      };
    }
    case FixpTemplate.RetransmitReject: {
      ensureBounds(buf, base, 25, hdr.templateId);
      const { value: reason } = readVarString(buf, varStart, hdr.templateId);
      return {
        kind: "retransmitReject",
        sessionId: buf.slice(base, base + 16),
        requestTimestamp: view.getBigUint64(base + 16, true),
        code: view.getUint8(base + 24),
        reason,
      };
    }
    case FixpTemplate.Terminate: {
      ensureBounds(buf, base, 17, hdr.templateId);
      const { value: reason } = readVarString(buf, varStart, hdr.templateId);
      return {
        kind: "terminate",
        sessionId: buf.slice(base, base + 16),
        code: view.getUint8(base + 16),
        reason,
      };
    }
    case FixpTemplate.FinishedSending: {
      ensureBounds(buf, base, 24, hdr.templateId);
      return {
        kind: "finishedSending",
        sessionId: buf.slice(base, base + 16),
        lastSeqNo: view.getBigUint64(base + 16, true),
      };
    }
    case FixpTemplate.FinishedReceiving: {
      ensureBounds(buf, base, 16, hdr.templateId);
      return {
        kind: "finishedReceiving",
        sessionId: buf.slice(base, base + 16),
      };
    }
    case FixpTemplate.Applied: {
      ensureBounds(buf, base, 12, hdr.templateId);
      return {
        kind: "applied",
        fromSeqNo: view.getBigUint64(base, true),
        count: view.getUint32(base + 8, true),
      };
    }
    case FixpTemplate.NotApplied: {
      ensureBounds(buf, base, 12, hdr.templateId);
      return {
        kind: "notApplied",
        fromSeqNo: view.getBigUint64(base, true),
        count: view.getUint32(base + 8, true),
      };
    }
    default:
      throw new CodecError(`unknown fixp templateId ${hdr.templateId}`, hdr.templateId, 2);
  }
}
