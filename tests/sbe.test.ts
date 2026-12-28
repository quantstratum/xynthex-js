// SPDX-License-Identifier: MIT

import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  CodecError,
  EXEC_INST_LONG_LEG,
  EXEC_INST_POST_ONLY,
  EXEC_INST_REDUCE_ONLY,
  EXEC_INST_SHORT_LEG,
  FIXP_SCHEMA_ID,
  FIXP_SCHEMA_VERSION,
  FixpFlowType,
  FixpTemplate,
  HeartbeatTimeoutError,
  LenPrefixFrameBuffer,
  MassCancelOutcome,
  MassCancelScope,
  MassCancelSide,
  ProtocolError,
  ReasonCode,
  SBE_APP_SCHEMA_ID,
  SBE_APP_SCHEMA_VERSION,
  SBE_HEADER_LENGTH,
  SOFH_ENCODING_SBE_LE,
  SbeCancelBy,
  SbeCancelReason,
  SbeCod,
  SbeMdClient,
  SbeMdTemplate,
  SbeOeClient,
  SbeOeTemplate,
  SbeOrdType,
  SbePositionSide,
  SbeScope,
  SbeSide,
  SbeTif,
  SbeTriggerOp,
  SbeTriggerRejectReason,
  SbeTriggerSource,
  SessionError,
  SofhFrameBuffer,
  dec128FromString,
  dec128ToString,
  decodeFixpMessage,
  decodeSbeMdMessage,
  decodeSbeOeFrame,
  decodeSbeOeMessage,
  decodeSofhHeader,
  encodeCancelOrder,
  encodeCancelTrigger,
  encodeCredentials,
  encodeFixpApplied,
  encodeFixpContext,
  encodeFixpEstablish,
  encodeFixpFinishedReceiving,
  encodeFixpFinishedSending,
  encodeFixpNegotiate,
  encodeFixpNotApplied,
  encodeFixpRetransmitRequest,
  encodeFixpSequence,
  encodeFixpTerminate,
  encodeFixpUnsequencedHeartbeat,
  encodeLenPrefixFrame,
  encodeMassCancel,
  encodeMdLogon,
  encodeMdSubscribe,
  encodeMdUnsubscribe,
  encodeNewOrder,
  encodePlaceTrigger,
  encodeReplaceOrder,
  encodeReportReplayRequest,
  encodeSofhFrame,
  encodeUtf8,
  establishmentRejectCodeName,
  negotiationRejectCodeName,
  positionSideFromSbe,
  positionSideToSbe,
  readDec128,
  readQuanta128,
  readSbeHeader,
  readTicks128,
  sbeTriggerRejectReasonName,
  viewOf,
  writeDec128,
  writeFixedAscii,
  writeGroupSize,
  writeQuanta128,
  writeSbeHeader,
  writeTicks128,
  writeVarBytes,
} from "../src/index.js";

describe("SBE codec primitives & framing", () => {
  it("encodes and decodes SOFH (6B BE, 0xEB50) and 4B LE length-prefixed streams", () => {
    const payload = new Uint8Array([1, 2, 3, 4, 5]);
    const sofh = encodeSofhFrame(payload);
    expect(sofh.byteLength).toBe(11);
    const hdr = decodeSofhHeader(sofh);
    expect(hdr.messageLength).toBe(11);
    expect(hdr.encodingType).toBe(SOFH_ENCODING_SBE_LE);

    const sofhBuf = new SofhFrameBuffer();
    expect(sofhBuf.push(sofh.subarray(0, 4))).toHaveLength(0);
    const extractedSofh = sofhBuf.push(sofh.subarray(4));
    expect(extractedSofh).toHaveLength(1);
    expect(extractedSofh[0]).toEqual(payload);

    const prefixed = encodeLenPrefixFrame(payload);
    expect(prefixed.byteLength).toBe(9);
    const lenBuf = new LenPrefixFrameBuffer();
    expect(lenBuf.push(prefixed.subarray(0, 5))).toHaveLength(0);
    const extractedLen = lenBuf.push(prefixed.subarray(5));
    expect(extractedLen).toHaveLength(1);
    expect(extractedLen[0]).toEqual(payload);
  });

  it("rejects bad SOFH encoding type and oversized frames", () => {
    const bad = new Uint8Array([0, 0, 0, 10, 0x12, 0x34, 0, 0, 0, 0]);
    expect(() => decodeSofhHeader(bad)).toThrow(ProtocolError);
    expect(() => encodeSofhFrame(new Uint8Array(5000))).toThrow(ProtocolError);
  });

  it("round-trips Ticks128, signed Quanta128 (positive & negative), and Dec128", () => {
    const buf = new Uint8Array(64);
    const bigTick = (1n << 80n) + 123456789n;
    writeTicks128(buf, 0, bigTick);
    expect(readTicks128(buf, 0)).toBe(bigTick);

    const negQuanta = -((1n << 70n) + 999_999n);
    writeQuanta128(buf, 16, negQuanta);
    expect(readQuanta128(buf, 16)).toBe(negQuanta);

    const dec = dec128FromString("-12345.678900");
    writeDec128(buf, 32, dec);
    const decodedDec = readDec128(buf, 32);
    expect(dec128ToString(decodedDec)).toBe("-12345.678900");
    expect(dec128ToString(dec128FromString("0.001"))).toBe("0.001");
  });
});

describe("FIXP session schema 2748 v0 templates", () => {
  const sid = new Uint8Array(16).fill(0xab);

  it("encodes and decodes Negotiate (1) and Establish (5) with embedded Credentials (100)", () => {
    const creds = encodeCredentials({ account: 42, cod: SbeCod.On, secret: "tok-123" });
    const neg = encodeFixpNegotiate({
      sessionId: sid,
      timestamp: 1_700_000_000_000_000_000n,
      clientFlow: FixpFlowType.Idempotent,
      credentials: creds,
    });
    const negHdr = readSbeHeader(neg);
    expect(negHdr).toEqual({
      blockLength: 25,
      templateId: FixpTemplate.Negotiate,
      schemaId: FIXP_SCHEMA_ID,
      version: FIXP_SCHEMA_VERSION,
    });
    const decNeg = decodeFixpMessage(neg);
    expect(decNeg.kind).toBe("negotiate");
    if (decNeg.kind === "negotiate") {
      expect(decNeg.clientFlow).toBe(FixpFlowType.Idempotent);
      const decCreds = decodeSbeOeMessage(decNeg.credentials);
      expect(decCreds).toEqual({ kind: "credentials", account: 42, cod: SbeCod.On, secret: "tok-123" });
    }

    const est = encodeFixpEstablish({
      sessionId: sid,
      timestamp: 2n,
      keepaliveInterval: 5000,
      nextSeqNo: 1n,
      credentials: creds,
    });
    expect(readSbeHeader(est).blockLength).toBe(36);
    const decEst = decodeFixpMessage(est);
    expect(decEst.kind).toBe("establish");
    if (decEst.kind === "establish") {
      expect(decEst.keepaliveInterval).toBe(5000);
      expect(decEst.nextSeqNo).toBe(1n);
    }
  });

  it("encodes and decodes remaining FIXP control templates (8..18)", () => {
    expect(decodeFixpMessage(encodeFixpSequence(99n))).toEqual({ kind: "sequence", nextSeqNo: 99n });
    expect(decodeFixpMessage(encodeFixpContext(sid, 7n))).toEqual({
      kind: "context",
      sessionId: sid,
      nextSeqNo: 7n,
    });
    expect(decodeFixpMessage(encodeFixpUnsequencedHeartbeat())).toEqual({
      kind: "unsequencedHeartbeat",
    });
    expect(
      decodeFixpMessage(
        encodeFixpRetransmitRequest({ sessionId: sid, timestamp: 10n, fromSeqNo: 5n, count: 3 }),
      ),
    ).toEqual({
      kind: "retransmitRequest",
      sessionId: sid,
      timestamp: 10n,
      fromSeqNo: 5n,
      count: 3,
    });
    expect(decodeFixpMessage(encodeFixpTerminate({ sessionId: sid, code: 0, reason: "done" }))).toEqual({
      kind: "terminate",
      sessionId: sid,
      code: 0,
      reason: "done",
    });
    expect(decodeFixpMessage(encodeFixpFinishedSending(sid, 42n))).toEqual({
      kind: "finishedSending",
      sessionId: sid,
      lastSeqNo: 42n,
    });
    expect(decodeFixpMessage(encodeFixpFinishedReceiving(sid))).toEqual({
      kind: "finishedReceiving",
      sessionId: sid,
    });
    expect(decodeFixpMessage(encodeFixpApplied(1n, 10))).toEqual({
      kind: "applied",
      fromSeqNo: 1n,
      count: 10,
    });
    expect(decodeFixpMessage(encodeFixpNotApplied(11n, 2))).toEqual({
      kind: "notApplied",
      fromSeqNo: 11n,
      count: 2,
    });
  });
});

describe("SBE-MD schema 22617 v4 templates & SbeMdClient", () => {
  it("encodes/decodes MdLogon (1), Subscribe (4), Unsubscribe (5) with exact offsets", () => {
    const logon = encodeMdLogon("my-md-token");
    expect(readSbeHeader(logon)).toEqual({
      blockLength: 0,
      templateId: SbeMdTemplate.MdLogon,
      schemaId: SBE_APP_SCHEMA_ID,
      version: SBE_APP_SCHEMA_VERSION,
    });
    expect(decodeSbeMdMessage(logon)).toEqual({ kind: "mdLogon", token: "my-md-token" });

    const sub = encodeMdSubscribe(7, SbeScope.Instruments, [1, 2, 3]);
    expect(readSbeHeader(sub).blockLength).toBe(6);
    expect(readSbeHeader(sub).version).toBe(6);
    expect(decodeSbeMdMessage(sub)).toEqual({
      kind: "subscribe",
      requestId: 7,
      scope: SbeScope.Instruments,
      orders: false,
      instruments: [1, 2, 3],
    });

    const unsub = encodeMdUnsubscribe(8, SbeScope.All);
    expect(decodeSbeMdMessage(unsub)).toEqual({
      kind: "unsubscribe",
      requestId: 8,
      scope: SbeScope.All,
      instruments: [],
    });
  });

  it("decodes InstrumentDefinition (8), BookSnapshot (10), Trade (12), and RefSnapshot (19)", () => {
    // InstrumentDefinition (199B block)
    const defBuf = new Uint8Array(SBE_HEADER_LENGTH + 199);
    writeSbeHeader(defBuf, 0, {
      blockLength: 199,
      templateId: SbeMdTemplate.InstrumentDefinition,
      schemaId: SBE_APP_SCHEMA_ID,
      version: SBE_APP_SCHEMA_VERSION,
    });
    const defView = viewOf(defBuf);
    const b = SBE_HEADER_LENGTH;
    defView.setBigUint64(b, 100n, true);
    defView.setUint32(b + 32, 1, true);
    writeFixedAscii(defBuf, b + 36, 32, "XYZ-USDC");
    defView.setUint8(b + 68, 0);
    writeFixedAscii(defBuf, b + 69, 8, "XYZ");
    writeFixedAscii(defBuf, b + 77, 8, "USDC");
    writeFixedAscii(defBuf, b + 85, 8, "USDC");
    writeDec128(defBuf, b + 93, dec128FromString("1"));
    writeDec128(defBuf, b + 110, dec128FromString("0.01"));
    writeDec128(defBuf, b + 127, dec128FromString("0.001"));
    defView.setBigUint64(b + 144, 1n, true);
    defView.setBigUint64(b + 152, 100000n, true);
    defView.setUint8(b + 198, 0);

    const decDef = decodeSbeMdMessage(defBuf);
    expect(decDef.kind).toBe("instrumentDefinition");
    if (decDef.kind === "instrumentDefinition") {
      expect(decDef.symbol).toBe("XYZ-USDC");
      expect(decDef.underlying).toBe("XYZ");
      expect(dec128ToString(decDef.tick)).toBe("0.01");
      expect(decDef.maxQty).toBe(100000n);
    }

    // BookSnapshot (33B block + 4B group header + 1 * 25B level)
    const snapBuf = new Uint8Array(SBE_HEADER_LENGTH + 33 + 4 + 25);
    writeSbeHeader(snapBuf, 0, {
      blockLength: 33,
      templateId: SbeMdTemplate.BookSnapshot,
      schemaId: SBE_APP_SCHEMA_ID,
      version: SBE_APP_SCHEMA_VERSION,
    });
    const sv = viewOf(snapBuf);
    sv.setBigUint64(b, 55n, true);
    sv.setUint32(b + 16, 1, true);
    sv.setBigUint64(b + 20, 9n, true);
    sv.setUint8(b + 32, 1);
    writeGroupSize(snapBuf, b + 33, { blockLength: 25, numInGroup: 1 });
    sv.setUint8(b + 37, SbeSide.Buy);
    writeTicks128(snapBuf, b + 38, 10050n);
    sv.setBigUint64(b + 54, 250n, true);

    const decSnap = decodeSbeMdMessage(snapBuf);
    expect(decSnap.kind).toBe("bookSnapshot");
    if (decSnap.kind === "bookSnapshot") {
      expect(decSnap.lastPart).toBe(true);
      expect(decSnap.levels).toEqual([{ side: SbeSide.Buy, price: 10050n, qty: 250n }]);
    }

    // RefSnapshot (51B block + forwards group + fixings group)
    const refBuf = new Uint8Array(SBE_HEADER_LENGTH + 51 + 4 + 33 + 4);
    writeSbeHeader(refBuf, 0, {
      blockLength: 51,
      templateId: SbeMdTemplate.RefSnapshot,
      schemaId: SBE_APP_SCHEMA_ID,
      version: SBE_APP_SCHEMA_VERSION,
    });
    const rv = viewOf(refBuf);
    rv.setBigUint64(b, 77n, true);
    writeDec128(refBuf, b + 32, dec128FromString("100.25"));
    rv.setUint8(b + 50, 1);
    writeGroupSize(refBuf, b + 51, { blockLength: 33, numInGroup: 1 });
    rv.setBigUint64(b + 55, 999999n, true);
    writeDec128(refBuf, b + 71, dec128FromString("101.00"));
    writeGroupSize(refBuf, b + 88, { blockLength: 33, numInGroup: 0 });

    const decRef = decodeSbeMdMessage(refBuf);
    expect(decRef.kind).toBe("refSnapshot");
    if (decRef.kind === "refSnapshot") {
      expect(decRef.hasIndex).toBe(true);
      expect(dec128ToString(decRef.indexValue)).toBe("100.25");
      expect(decRef.forwards).toHaveLength(1);
      expect(decRef.fixings).toHaveLength(0);
    }
  });

  it("performs SbeMdClient logon handshake over mock Duplex transport", async () => {
    const duplex = new PassThrough();
    const sent: Uint8Array[] = [];
    duplex._write = (chunk: Buffer, _enc, cb): void => {
      sent.push(new Uint8Array(chunk));
      cb();
    };

    const client = new SbeMdClient({
      token: "md-secret",
      connectTransport: () => Promise.resolve(duplex),
    });
    const connectPromise = client.connect();

    // Server sends MdLogonAck (2)
    const ack = new Uint8Array(SBE_HEADER_LENGTH + 37);
    writeSbeHeader(ack, 0, {
      blockLength: 37,
      templateId: SbeMdTemplate.MdLogonAck,
      schemaId: SBE_APP_SCHEMA_ID,
      version: SBE_APP_SCHEMA_VERSION,
    });
    const av = viewOf(ack);
    av.setUint32(SBE_HEADER_LENGTH, 1, true);
    av.setUint32(SBE_HEADER_LENGTH + 4, 3, true);
    av.setUint32(SBE_HEADER_LENGTH + 8, 5000, true);
    av.setUint32(SBE_HEADER_LENGTH + 12, 50, true);
    av.setUint32(SBE_HEADER_LENGTH + 16, 6, true);
    writeDec128(ack, SBE_HEADER_LENGTH + 20, dec128FromString("0.001"));

    duplex.push(encodeLenPrefixFrame(ack));
    const result = await connectPromise;
    expect(result.cashDecimals).toBe(6);
    expect(dec128ToString(result.xyzQuantum)).toBe("0.001");
    expect(sent).toHaveLength(1);
    client.close();
  });
});

describe("SBE-OE schema 22617 v6 templates & SbeOeClient", () => {
  it("encodes and decodes client order/trigger/mass-cancel templates (100..107) with exact block lengths", () => {
    expect(SBE_APP_SCHEMA_VERSION).toBe(6);
    const no = encodeNewOrder({
      clOrdId: 1001n,
      instrument: 1,
      side: SbeSide.Buy,
      qty: 10n,
      ordType: SbeOrdType.Limit,
      price: 10000n,
      tif: SbeTif.Gtc,
    });
    expect(readSbeHeader(no).blockLength).toBe(48);
    expect(readSbeHeader(no).version).toBe(6);
    expect(decodeSbeOeMessage(no)).toEqual({
      kind: "newOrder",
      clOrdId: 1001n,
      instrument: 1,
      side: SbeSide.Buy,
      qty: 10n,
      ordType: SbeOrdType.Limit,
      price: 10000n,
      tif: SbeTif.Gtc,
      execInst: 0,
      displayQty: 0n,
    });

    const noExec = encodeNewOrder({
      clOrdId: 1002n,
      instrument: 1,
      side: SbeSide.Sell,
      qty: 5n,
      ordType: SbeOrdType.Limit,
      price: 10200n,
      tif: SbeTif.Gtc,
      execInst: EXEC_INST_POST_ONLY | EXEC_INST_REDUCE_ONLY,
    });
    expect(decodeSbeOeMessage(noExec)).toEqual({
      kind: "newOrder",
      clOrdId: 1002n,
      instrument: 1,
      side: SbeSide.Sell,
      qty: 5n,
      ordType: SbeOrdType.Limit,
      price: 10200n,
      tif: SbeTif.Gtc,
      execInst: 0x03,
      displayQty: 0n,
    });

    // Backwards-compatible v3 NewOrder (blockLength = 39) decodes with execInst = 0
    const v3No = new Uint8Array(SBE_HEADER_LENGTH + 39);
    writeSbeHeader(v3No, 0, {
      blockLength: 39,
      templateId: SbeOeTemplate.NewOrder,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 3,
    });
    v3No.set(no.subarray(SBE_HEADER_LENGTH, SBE_HEADER_LENGTH + 39), SBE_HEADER_LENGTH);
    expect(decodeSbeOeMessage(v3No)).toEqual({
      kind: "newOrder",
      clOrdId: 1001n,
      instrument: 1,
      side: SbeSide.Buy,
      qty: 10n,
      ordType: SbeOrdType.Limit,
      price: 10000n,
      tif: SbeTif.Gtc,
      execInst: 0,
      displayQty: 0n,
    });

    const mc = encodeMassCancel({
      scope: MassCancelScope.Instrument,
      instrument: 7,
      side: MassCancelSide.Buy,
      triggers: true,
    });
    expect(readSbeHeader(mc)).toEqual({
      blockLength: 7,
      templateId: SbeOeTemplate.MassCancel,
      schemaId: SBE_APP_SCHEMA_ID,
      version: SBE_APP_SCHEMA_VERSION,
    });
    expect(decodeSbeOeMessage(mc)).toEqual({
      kind: "massCancel",
      scope: MassCancelScope.Instrument,
      instrument: 7,
      side: MassCancelSide.Buy,
      triggers: true,
    });

    const cxl = encodeCancelOrder({ by: SbeCancelBy.OrderId, orderId: 9001n, clOrdId: 0n });
    expect(readSbeHeader(cxl).blockLength).toBe(17);
    expect(decodeSbeOeMessage(cxl)).toEqual({
      kind: "cancelOrder",
      by: SbeCancelBy.OrderId,
      orderId: 9001n,
      clOrdId: 0n,
    });

    const rep = encodeReplaceOrder({
      by: SbeCancelBy.ClOrdId,
      orderId: 0n,
      clOrdId: 1001n,
      price: 10100n,
      qty: 20n,
    });
    expect(readSbeHeader(rep).blockLength).toBe(41);
    expect(decodeSbeOeMessage(rep).kind).toBe("replaceOrder");

    const replay = encodeReportReplayRequest(5n);
    expect(readSbeHeader(replay).blockLength).toBe(8);
    expect(decodeSbeOeMessage(replay)).toEqual({ kind: "reportReplayRequest", from: 5n });

    const trig = encodePlaceTrigger({
      clOrdId: 2001n,
      instrument: 1,
      side: SbeSide.Sell,
      qty: 5n,
      source: SbeTriggerSource.Mark,
      op: SbeTriggerOp.AtOrBelow,
      level: 9500n,
      ordType: SbeOrdType.Limit,
      price: 9450n,
      tif: SbeTif.Gtc,
      reduceOnly: true,
      oco: 0n,
    });
    expect(readSbeHeader(trig).blockLength).toBe(67);
    expect(decodeSbeOeMessage(trig)).toEqual({
      kind: "placeTrigger",
      clOrdId: 2001n,
      instrument: 1,
      side: SbeSide.Sell,
      qty: 5n,
      source: SbeTriggerSource.Mark,
      op: SbeTriggerOp.AtOrBelow,
      level: 9500n,
      ordType: SbeOrdType.Limit,
      price: 9450n,
      tif: SbeTif.Gtc,
      reduceOnly: true,
      oco: 0n,
      positionSide: 0,
    });

    const cxlTrig = encodeCancelTrigger(2001n);
    expect(readSbeHeader(cxlTrig).blockLength).toBe(8);
    expect(decodeSbeOeMessage(cxlTrig)).toEqual({ kind: "cancelTrigger", clOrdId: 2001n });
  });

  it("decodes Fill (113) with signed negative fee and rejects truncated frames", () => {
    const fillBuf = new Uint8Array(SBE_HEADER_LENGTH + 136);
    writeSbeHeader(fillBuf, 0, {
      blockLength: 136,
      templateId: SbeOeTemplate.Fill,
      schemaId: SBE_APP_SCHEMA_ID,
      version: SBE_APP_SCHEMA_VERSION,
    });
    const fv = viewOf(fillBuf);
    const b = SBE_HEADER_LENGTH;
    fv.setBigUint64(b, 12n, true); // acctSeq
    fv.setBigUint64(b + 33, 9001n, true); // orderId
    fv.setBigUint64(b + 41, 1001n, true); // clOrdId
    fv.setUint32(b + 49, 1, true); // instrument
    writeQuanta128(fillBuf, b + 62, 500_000n); // cumCash
    fv.setBigUint64(b + 87, 777n, true); // tradeId
    fv.setUint8(b + 95, 0); // maker
    writeTicks128(fillBuf, b + 96, 10000n); // price
    fv.setBigUint64(b + 112, 5n, true); // qty
    writeQuanta128(fillBuf, b + 120, -250n); // maker rebate

    const ev = decodeSbeOeFrame(fillBuf);
    expect(ev.layer).toBe("app");
    if (ev.layer === "app" && ev.message.kind === "fill") {
      expect(ev.message.tradeId).toBe(777n);
      expect(ev.message.price).toBe(10000n);
      expect(ev.message.fee).toBe(-250n);
    }

    expect(() => decodeSbeOeMessage(fillBuf.subarray(0, 20))).toThrow(CodecError);
  });

  it("decodes MassCancelReport (130) and OrderDone (114) with ReduceOnly cancelReason", () => {
    const mcr = new Uint8Array(SBE_HEADER_LENGTH + 63);
    writeSbeHeader(mcr, 0, {
      blockLength: 63,
      templateId: SbeOeTemplate.MassCancelReport,
      schemaId: SBE_APP_SCHEMA_ID,
      version: SBE_APP_SCHEMA_VERSION,
    });
    const mv = viewOf(mcr);
    const b = SBE_HEADER_LENGTH;
    mv.setBigUint64(b, 50n, true); // acctSeq
    mv.setBigUint64(b + 8, 500n, true); // seq
    mv.setUint32(b + 16, 1, true); // index
    mv.setBigUint64(b + 20, 1700000000n, true); // t
    mv.setUint32(b + 28, 4, true); // session
    mv.setUint8(b + 32, 0); // replayed
    mv.setBigUint64(b + 33, 9n, true); // reqRef
    mv.setUint32(b + 41, 4, true); // reqSession
    mv.setUint8(b + 45, MassCancelScope.Instrument);
    mv.setUint32(b + 46, 7, true); // instrument
    mv.setUint8(b + 50, MassCancelSide.Sell);
    mv.setUint8(b + 51, 1); // triggers
    mv.setUint8(b + 52, MassCancelOutcome.Applied);
    mv.setUint32(b + 53, 3, true); // orders
    mv.setUint32(b + 57, 2, true); // triggersCancelled
    mv.setUint16(b + 61, ReasonCode.PostOnlyWouldCross, true); // reason

    const decoded = decodeSbeOeMessage(mcr);
    expect(decoded).toEqual({
      kind: "massCancelReport",
      acctSeq: 50n,
      seq: 500n,
      index: 1,
      t: 1700000000n,
      session: 4,
      replayed: false,
      reqRef: 9n,
      reqSession: 4,
      scope: MassCancelScope.Instrument,
      instrument: 7,
      side: MassCancelSide.Sell,
      triggers: true,
      outcome: MassCancelOutcome.Applied,
      orders: 3,
      triggersCancelled: 2,
      reason: ReasonCode.PostOnlyWouldCross,
    });
    expect(() => decodeSbeOeMessage(mcr.subarray(0, SBE_HEADER_LENGTH + 62))).toThrow(CodecError);

    // OrderDone (114) with cancelReason = ReduceOnly (10), Expired (11), PriceBand (12)
    const done = new Uint8Array(SBE_HEADER_LENGTH + 89);
    writeSbeHeader(done, 0, {
      blockLength: 89,
      templateId: SbeOeTemplate.OrderDone,
      schemaId: SBE_APP_SCHEMA_ID,
      version: SBE_APP_SCHEMA_VERSION,
    });
    const dv = viewOf(done);
    dv.setUint8(b + 87, 1); // Cancelled
    for (const expected of [
      SbeCancelReason.ReduceOnly,
      SbeCancelReason.Expired,
      SbeCancelReason.PriceBand,
    ]) {
      dv.setUint8(b + 88, expected);
      const decDone = decodeSbeOeMessage(done);
      expect(decDone.kind).toBe("orderDone");
      if (decDone.kind === "orderDone") {
        expect(decDone.cancelReason).toBe(expected);
      }
    }
    expect(SbeCancelReason.Expired).toBe(11);
    expect(SbeCancelReason.PriceBand).toBe(12);
  });

  it("completes SbeOeClient FIXP Negotiate -> Establish handshake over mock Duplex", async () => {
    const sid = new Uint8Array(16).fill(0x33);
    const duplex = new PassThrough();
    const sentFrames: Uint8Array[] = [];
    const serverSofh = new SofhFrameBuffer();

    duplex._write = (chunk: Buffer, _enc, cb): void => {
      const payloads = serverSofh.push(new Uint8Array(chunk));
      for (const p of payloads) {
        sentFrames.push(p);
        const ev = decodeSbeOeFrame(p);
        if (ev.layer === "fixp" && ev.message.kind === "negotiate") {
          // Reply NegotiationResponse (2)
          const resp = new Uint8Array(SBE_HEADER_LENGTH + 25 + 2);
          writeSbeHeader(resp, 0, {
            blockLength: 25,
            templateId: FixpTemplate.NegotiationResponse,
            schemaId: FIXP_SCHEMA_ID,
            version: FIXP_SCHEMA_VERSION,
          });
          resp.set(sid, SBE_HEADER_LENGTH);
          viewOf(resp).setUint8(SBE_HEADER_LENGTH + 24, FixpFlowType.Idempotent);
          duplex.push(encodeSofhFrame(resp));
        } else if (ev.layer === "fixp" && ev.message.kind === "establish") {
          // Reply EstablishmentAck (6)
          const ack = new Uint8Array(SBE_HEADER_LENGTH + 36);
          writeSbeHeader(ack, 0, {
            blockLength: 36,
            templateId: FixpTemplate.EstablishmentAck,
            schemaId: FIXP_SCHEMA_ID,
            version: FIXP_SCHEMA_VERSION,
          });
          ack.set(sid, SBE_HEADER_LENGTH);
          viewOf(ack).setUint32(SBE_HEADER_LENGTH + 24, 5000, true);
          viewOf(ack).setBigUint64(SBE_HEADER_LENGTH + 28, 1n, true);
          duplex.push(encodeSofhFrame(ack));
        }
      }
      cb();
    };

    const client = new SbeOeClient({
      account: 42,
      secret: "sbe-secret",
      cod: SbeCod.On,
      sessionId: sid,
      connectTransport: () => Promise.resolve(duplex),
    });

    const hs = await client.connect();
    expect(hs.keepaliveInterval).toBe(5000);
    expect(hs.nextSeqNo).toBe(1n);

    const seq = client.newOrder({
      clOrdId: 1001n,
      instrument: 1,
      side: SbeSide.Buy,
      qty: 10n,
      ordType: SbeOrdType.Limit,
      price: 10000n,
      tif: SbeTif.Gtc,
      execInst: EXEC_INST_POST_ONLY,
    });
    expect(seq).toBe(1n);
    const mcSeq = client.massCancel({
      scope: MassCancelScope.All,
      side: MassCancelSide.Both,
      triggers: true,
    });
    expect(mcSeq).toBe(2n);
    client.terminate(0, "done");

    expect(sentFrames).toHaveLength(5); // Negotiate, Establish, NewOrder, MassCancel, Terminate
  });

  it("names FIXP NegotiationReject and EstablishmentReject codes and steps on handshake rejection", async () => {
    const sid = new Uint8Array(16).fill(0x44);

    const buildRejectFrame = (templateId: number, code: number, reason: string): Uint8Array => {
      const reasonBytes = new TextEncoder().encode(reason);
      const buf = new Uint8Array(SBE_HEADER_LENGTH + 25 + 2 + reasonBytes.byteLength);
      writeSbeHeader(buf, 0, {
        blockLength: 25,
        templateId,
        schemaId: FIXP_SCHEMA_ID,
        version: FIXP_SCHEMA_VERSION,
      });
      buf.set(sid, SBE_HEADER_LENGTH);
      const v = viewOf(buf);
      v.setBigUint64(SBE_HEADER_LENGTH + 16, 1n, true);
      v.setUint8(SBE_HEADER_LENGTH + 24, code);
      v.setUint16(SBE_HEADER_LENGTH + 25, reasonBytes.byteLength, true);
      buf.set(reasonBytes, SBE_HEADER_LENGTH + 27);
      return encodeSofhFrame(buf);
    };

    expect(negotiationRejectCodeName(0)).toBe("Credentials");
    expect(negotiationRejectCodeName(1)).toBe("FlowTypeNotSupported");
    expect(negotiationRejectCodeName(2)).toBe("DuplicateId");
    expect(negotiationRejectCodeName(3)).toBe("Unspecified");
    expect(negotiationRejectCodeName(99)).toBe("99");

    expect(establishmentRejectCodeName(0)).toBe("Unnegotiated");
    expect(establishmentRejectCodeName(1)).toBe("AlreadyEstablished");
    expect(establishmentRejectCodeName(2)).toBe("SessionBlocked");
    expect(establishmentRejectCodeName(3)).toBe("KeepaliveInterval");
    expect(establishmentRejectCodeName(4)).toBe("Credentials");
    expect(establishmentRejectCodeName(5)).toBe("Unspecified");
    expect(establishmentRejectCodeName(99)).toBe("99");

    // 1. NegotiationReject code 0 (Credentials) with empty reason text
    {
      const duplex = new PassThrough();
      const serverSofh = new SofhFrameBuffer();
      duplex._write = (chunk: Buffer, _enc, cb): void => {
        for (const p of serverSofh.push(new Uint8Array(chunk))) {
          const ev = decodeSbeOeFrame(p);
          if (ev.layer === "fixp" && ev.message.kind === "negotiate") {
            duplex.push(buildRejectFrame(FixpTemplate.NegotiationReject, 0, ""));
          }
        }
        cb();
      };
      const client = new SbeOeClient({
        account: 42,
        secret: "bad-key",
        sessionId: sid,
        connectTransport: () => Promise.resolve(duplex),
      });
      await expect(client.connect()).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof SessionError &&
          err.reasonCode === 0 &&
          err.message === "fixp Negotiate rejected (Credentials, code 0)",
      );
      client.close();
    }

    // 2. EstablishmentReject code 0 (Unnegotiated) with reason text
    {
      const duplex = new PassThrough();
      const serverSofh = new SofhFrameBuffer();
      duplex._write = (chunk: Buffer, _enc, cb): void => {
        for (const p of serverSofh.push(new Uint8Array(chunk))) {
          const ev = decodeSbeOeFrame(p);
          if (ev.layer === "fixp" && ev.message.kind === "negotiate") {
            const resp = new Uint8Array(SBE_HEADER_LENGTH + 25 + 2);
            writeSbeHeader(resp, 0, {
              blockLength: 25,
              templateId: FixpTemplate.NegotiationResponse,
              schemaId: FIXP_SCHEMA_ID,
              version: FIXP_SCHEMA_VERSION,
            });
            resp.set(sid, SBE_HEADER_LENGTH);
            viewOf(resp).setUint8(SBE_HEADER_LENGTH + 24, FixpFlowType.Idempotent);
            duplex.push(encodeSofhFrame(resp));
          } else if (ev.layer === "fixp" && ev.message.kind === "establish") {
            duplex.push(buildRejectFrame(FixpTemplate.EstablishmentReject, 0, "not negotiated"));
          }
        }
        cb();
      };
      const client = new SbeOeClient({
        account: 42,
        secret: "sbe-secret",
        sessionId: sid,
        connectTransport: () => Promise.resolve(duplex),
      });
      await expect(client.connect()).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof SessionError &&
          err.reasonCode === 0 &&
          err.message === "fixp Establish rejected (Unnegotiated, code 0): not negotiated",
      );
      client.close();
    }

    // 3. Unknown reject code shown as a number
    {
      const duplex = new PassThrough();
      const serverSofh = new SofhFrameBuffer();
      duplex._write = (chunk: Buffer, _enc, cb): void => {
        for (const p of serverSofh.push(new Uint8Array(chunk))) {
          const ev = decodeSbeOeFrame(p);
          if (ev.layer === "fixp" && ev.message.kind === "negotiate") {
            duplex.push(buildRejectFrame(FixpTemplate.NegotiationReject, 99, ""));
          }
        }
        cb();
      };
      const client = new SbeOeClient({
        account: 42,
        secret: "sbe-secret",
        sessionId: sid,
        connectTransport: () => Promise.resolve(duplex),
      });
      await expect(client.connect()).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof SessionError &&
          err.reasonCode === 99 &&
          err.message === "fixp Negotiate rejected (code 99)",
      );
      client.close();
    }
  });

  it("SbeMdClient detects silent network cut via 3x MdLogonAck.heartbeatMs and keeps healthy sessions alive (#16)", async () => {
    const buildMdAck = (heartbeatMs: number): Uint8Array => {
      const ack = new Uint8Array(SBE_HEADER_LENGTH + 37);
      writeSbeHeader(ack, 0, {
        blockLength: 37,
        templateId: SbeMdTemplate.MdLogonAck,
        schemaId: SBE_APP_SCHEMA_ID,
        version: SBE_APP_SCHEMA_VERSION,
      });
      const v = viewOf(ack);
      v.setUint32(SBE_HEADER_LENGTH, 1, true);
      v.setUint32(SBE_HEADER_LENGTH + 4, 1, true);
      v.setUint32(SBE_HEADER_LENGTH + 8, heartbeatMs, true);
      v.setUint32(SBE_HEADER_LENGTH + 12, 100, true);
      v.setUint32(SBE_HEADER_LENGTH + 16, 6, true);
      writeDec128(ack, SBE_HEADER_LENGTH + 20, dec128FromString("0.001"));
      return encodeLenPrefixFrame(ack);
    };

    const buildMdHeartbeat = (feedSeq: bigint): Uint8Array => {
      const hb = new Uint8Array(SBE_HEADER_LENGTH + 16);
      writeSbeHeader(hb, 0, {
        blockLength: 16,
        templateId: SbeMdTemplate.Heartbeat,
        schemaId: SBE_APP_SCHEMA_ID,
        version: SBE_APP_SCHEMA_VERSION,
      });
      const v = viewOf(hb);
      v.setBigUint64(SBE_HEADER_LENGTH, feedSeq, true);
      v.setBigUint64(SBE_HEADER_LENGTH + 8, 1000n, true);
      return encodeLenPrefixFrame(hb);
    };

    // 1. Silent cut triggers HeartbeatTimeoutError after 3 * 25ms = 75ms
    {
      const duplex = new PassThrough();
      duplex._write = (_chunk: Buffer, _enc, cb): void => {
        duplex.push(buildMdAck(25));
        cb();
      };
      const client = new SbeMdClient({
        token: "tok",
        connectTransport: () => Promise.resolve(duplex),
      });
      const ack = await client.connect();
      expect(ack.heartbeatMs).toBe(25);

      const iter = client.messages();
      await iter.next(); // consume mdLogonAck

      await expect(iter.next()).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof HeartbeatTimeoutError &&
          err instanceof SessionError &&
          err.protocol === "sbe-md" &&
          err.timeoutMs === 75,
      );
      await expect(iter.next()).rejects.toThrow(HeartbeatTimeoutError);
      expect(() => {
        client.subscribe(1, SbeScope.All);
      }).toThrow(HeartbeatTimeoutError);
      client.close();
    }

    // 2. Quiet-but-healthy server sending periodic heartbeats stays alive
    {
      const duplex = new PassThrough();
      let sentAck = false;
      duplex._write = (_chunk: Buffer, _enc, cb): void => {
        if (!sentAck) {
          sentAck = true;
          duplex.push(buildMdAck(25));
        }
        cb();
      };
      const client = new SbeMdClient({
        token: "tok",
        connectTransport: () => Promise.resolve(duplex),
      });
      try {
        await client.connect();
        const iter = client.messages();
        await iter.next(); // consume mdLogonAck

        for (let i = 1n; i <= 4n; i += 1n) {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 30);
          });
          duplex.push(buildMdHeartbeat(i));
          const res = await iter.next();
          expect(res.done).toBe(false);
          if (!res.done) {
            expect(res.value.kind).toBe("heartbeat");
          }
        }
        expect(() => {
          client.subscribe(1, SbeScope.All);
        }).not.toThrow();
      } finally {
        client.close();
      }
    }
  });

  it("SbeOeClient detects silent network cut via 3x keepaliveInterval and keeps healthy sessions alive (#16)", async () => {
    const sid = new Uint8Array(16).fill(0x55);

    const wireHandshake = (duplex: PassThrough, keepaliveInterval: number): void => {
      const serverSofh = new SofhFrameBuffer();
      duplex._write = (chunk: Buffer, _enc, cb): void => {
        for (const p of serverSofh.push(new Uint8Array(chunk))) {
          const ev = decodeSbeOeFrame(p);
          if (ev.layer === "fixp" && ev.message.kind === "negotiate") {
            const resp = new Uint8Array(SBE_HEADER_LENGTH + 25 + 2);
            writeSbeHeader(resp, 0, {
              blockLength: 25,
              templateId: FixpTemplate.NegotiationResponse,
              schemaId: FIXP_SCHEMA_ID,
              version: FIXP_SCHEMA_VERSION,
            });
            resp.set(sid, SBE_HEADER_LENGTH);
            viewOf(resp).setUint8(SBE_HEADER_LENGTH + 24, FixpFlowType.Idempotent);
            duplex.push(encodeSofhFrame(resp));
          } else if (ev.layer === "fixp" && ev.message.kind === "establish") {
            const ack = new Uint8Array(SBE_HEADER_LENGTH + 36);
            writeSbeHeader(ack, 0, {
              blockLength: 36,
              templateId: FixpTemplate.EstablishmentAck,
              schemaId: FIXP_SCHEMA_ID,
              version: FIXP_SCHEMA_VERSION,
            });
            ack.set(sid, SBE_HEADER_LENGTH);
            const v = viewOf(ack);
            v.setUint32(SBE_HEADER_LENGTH + 24, keepaliveInterval, true);
            v.setBigUint64(SBE_HEADER_LENGTH + 28, 1n, true);
            duplex.push(encodeSofhFrame(ack));
          }
        }
        cb();
      };
    };

    // 1. Silent cut triggers HeartbeatTimeoutError after 3 * 25ms = 75ms
    {
      const duplex = new PassThrough();
      wireHandshake(duplex, 25);
      const client = new SbeOeClient({
        account: 42,
        secret: "tok",
        sessionId: sid,
        keepaliveIntervalMs: 25,
        connectTransport: () => Promise.resolve(duplex),
      });
      const res = await client.connect();
      expect(res.keepaliveInterval).toBe(25);

      const iter = client.events();
      await iter.next(); // negotiationResponse
      await iter.next(); // establishmentAck

      await expect(iter.next()).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof HeartbeatTimeoutError &&
          err instanceof SessionError &&
          err.protocol === "sbe-oe" &&
          err.timeoutMs === 75,
      );
      await expect(iter.next()).rejects.toThrow(HeartbeatTimeoutError);
      expect(() => {
        client.sendHeartbeat();
      }).toThrow(HeartbeatTimeoutError);
      client.close();
    }

    // 2. Quiet-but-healthy server sending periodic FIXP Sequence heartbeats stays alive
    {
      const duplex = new PassThrough();
      wireHandshake(duplex, 25);
      const client = new SbeOeClient({
        account: 42,
        secret: "tok",
        sessionId: sid,
        keepaliveIntervalMs: 25,
        connectTransport: () => Promise.resolve(duplex),
      });
      try {
        await client.connect();
        const iter = client.events();
        await iter.next(); // negotiationResponse
        await iter.next(); // establishmentAck

        for (let i = 1n; i <= 4n; i += 1n) {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 30);
          });
          duplex.push(encodeSofhFrame(encodeFixpSequence(i)));
          const ev = await iter.next();
          expect(ev.done).toBe(false);
          if (!ev.done) {
            expect(ev.value.layer).toBe("fixp");
          }
        }
        expect(() => {
          client.sendHeartbeat();
        }).not.toThrow();
      } finally {
        client.close();
      }
    }
  });

  it("encodes and decodes all SBE schema v5 hedge-mode fields and preserves v4 backward compatibility (#27)", () => {
    expect(EXEC_INST_LONG_LEG).toBe(4);
    expect(EXEC_INST_SHORT_LEG).toBe(8);
    expect(positionSideToSbe(undefined)).toBe(0);
    expect(positionSideToSbe("long")).toBe(1);
    expect(positionSideToSbe("short")).toBe(2);
    expect(positionSideFromSbe(0)).toBeUndefined();
    expect(positionSideFromSbe(1)).toBe("long");
    expect(positionSideFromSbe(2)).toBe("short");
    expect(SbeTriggerRejectReason.PositionSide).toBe(8);
    expect(sbeTriggerRejectReasonName(8)).toBe("PositionSide");

    // 101 NewOrder: execInst bits 4 (long) and 8 (short)
    const longOrder = encodeNewOrder({
      clOrdId: 10n,
      instrument: 2,
      side: SbeSide.Buy,
      qty: 5n,
      ordType: SbeOrdType.Limit,
      price: 10000n,
      tif: SbeTif.Gtc,
      execInst: EXEC_INST_POST_ONLY,
      positionSide: "long",
    });
    expect(decodeSbeOeMessage(longOrder)).toMatchObject({
      kind: "newOrder",
      execInst: EXEC_INST_POST_ONLY | EXEC_INST_LONG_LEG,
    });

    const shortOrder = encodeNewOrder({
      clOrdId: 11n,
      instrument: 2,
      side: SbeSide.Sell,
      qty: 3n,
      ordType: SbeOrdType.Market,
      price: 0n,
      tif: SbeTif.Ioc,
      positionSide: "short",
    });
    expect(decodeSbeOeMessage(shortOrder)).toMatchObject({
      kind: "newOrder",
      execInst: EXEC_INST_SHORT_LEG,
    });

    // 105 PlaceTrigger: v5 (67 bytes, positionSide @66) and v4 (66 bytes -> positionSide=0)
    const trigV5 = encodePlaceTrigger({
      clOrdId: 20n,
      instrument: 2,
      side: SbeSide.Sell,
      qty: 5n,
      source: SbeTriggerSource.Mark,
      op: SbeTriggerOp.AtOrBelow,
      level: 9500n,
      ordType: SbeOrdType.Market,
      price: 0n,
      tif: SbeTif.Gtc,
      reduceOnly: true,
      oco: 0n,
      positionSide: SbePositionSide.Long,
    });
    expect(readSbeHeader(trigV5).blockLength).toBe(67);
    expect(decodeSbeOeMessage(trigV5)).toMatchObject({
      kind: "placeTrigger",
      positionSide: SbePositionSide.Long,
    });

    const trigV4 = new Uint8Array(SBE_HEADER_LENGTH + 66);
    writeSbeHeader(trigV4, 0, {
      blockLength: 66,
      templateId: SbeOeTemplate.PlaceTrigger,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 4,
    });
    trigV4.set(trigV5.subarray(SBE_HEADER_LENGTH, SBE_HEADER_LENGTH + 66), SBE_HEADER_LENGTH);
    expect(decodeSbeOeMessage(trigV4)).toMatchObject({ kind: "placeTrigger", positionSide: 0 });

    const b = SBE_HEADER_LENGTH;

    // 111 OrderAccepted: v5 (116, @115) and v4 (115)
    const accV5 = new Uint8Array(b + 116);
    writeSbeHeader(accV5, 0, {
      blockLength: 116,
      templateId: SbeOeTemplate.OrderAccepted,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 5,
    });
    viewOf(accV5).setUint8(b + 115, SbePositionSide.Long);
    expect(decodeSbeOeMessage(accV5)).toMatchObject({ kind: "orderAccepted", positionSide: 1 });

    const accV4 = new Uint8Array(b + 115);
    writeSbeHeader(accV4, 0, {
      blockLength: 115,
      templateId: SbeOeTemplate.OrderAccepted,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 4,
    });
    expect(decodeSbeOeMessage(accV4)).toMatchObject({ kind: "orderAccepted", positionSide: 0 });

    // 112 OrderRejected: CRITICAL v5 (blockLength 104, positionSide @103, text @104)
    // vs v4 (blockLength 103, positionSide 0, text @103)
    const rejTextBytes = encodeUtf8("PositionSide");
    const rejV5 = new Uint8Array(b + 104 + 2 + rejTextBytes.byteLength);
    writeSbeHeader(rejV5, 0, {
      blockLength: 104,
      templateId: SbeOeTemplate.OrderRejected,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 5,
    });
    viewOf(rejV5).setUint16(b + 99, ReasonCode.PositionSide, true);
    viewOf(rejV5).setUint8(b + 103, SbePositionSide.Short);
    writeVarBytes(rejV5, b + 104, rejTextBytes, SbeOeTemplate.OrderRejected);
    expect(decodeSbeOeMessage(rejV5)).toMatchObject({
      kind: "orderRejected",
      reason: ReasonCode.PositionSide,
      positionSide: SbePositionSide.Short,
      text: "PositionSide",
    });

    const v4TextBytes = encodeUtf8("InsufficientLiquidity");
    const rejV4 = new Uint8Array(b + 103 + 2 + v4TextBytes.byteLength);
    writeSbeHeader(rejV4, 0, {
      blockLength: 103,
      templateId: SbeOeTemplate.OrderRejected,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 4,
    });
    viewOf(rejV4).setUint16(b + 99, ReasonCode.BookRefused, true);
    writeVarBytes(rejV4, b + 103, v4TextBytes, SbeOeTemplate.OrderRejected);
    expect(decodeSbeOeMessage(rejV4)).toMatchObject({
      kind: "orderRejected",
      reason: ReasonCode.BookRefused,
      positionSide: 0,
      text: "InsufficientLiquidity",
    });

    // 113 Fill: v5 (137, @136) and v4 (136)
    const fillV5 = new Uint8Array(b + 137);
    writeSbeHeader(fillV5, 0, {
      blockLength: 137,
      templateId: SbeOeTemplate.Fill,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 5,
    });
    viewOf(fillV5).setUint8(b + 136, SbePositionSide.Short);
    expect(decodeSbeOeMessage(fillV5)).toMatchObject({ kind: "fill", positionSide: 2 });

    // 114 OrderDone: v5 (102: reqRef @89, reqSession @97, positionSide @101) and v4 (89)
    const doneV5 = new Uint8Array(b + 102);
    writeSbeHeader(doneV5, 0, {
      blockLength: 102,
      templateId: SbeOeTemplate.OrderDone,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 5,
    });
    const dv5 = viewOf(doneV5);
    dv5.setUint8(b + 87, 1); // Cancelled
    dv5.setUint8(b + 88, SbeCancelReason.Requested);
    dv5.setBigUint64(b + 89, 777n, true);
    dv5.setUint32(b + 97, 9, true);
    dv5.setUint8(b + 101, SbePositionSide.Long);
    expect(decodeSbeOeMessage(doneV5)).toMatchObject({
      kind: "orderDone",
      terminal: 1,
      cancelReason: SbeCancelReason.Requested,
      reqRef: 777n,
      reqSession: 9,
      positionSide: 1,
    });

    const doneV4 = new Uint8Array(b + 89);
    writeSbeHeader(doneV4, 0, {
      blockLength: 89,
      templateId: SbeOeTemplate.OrderDone,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 4,
    });
    expect(decodeSbeOeMessage(doneV4)).toMatchObject({
      kind: "orderDone",
      reqRef: 0n,
      reqSession: 0,
      positionSide: 0,
    });

    // 115 OrderReplaced (124, @123), 116 ReplaceRejected (104, @103), 117 CancelRejected (102, @101)
    const repV5 = new Uint8Array(b + 124);
    writeSbeHeader(repV5, 0, {
      blockLength: 124,
      templateId: SbeOeTemplate.OrderReplaced,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 5,
    });
    viewOf(repV5).setUint8(b + 123, SbePositionSide.Long);
    expect(decodeSbeOeMessage(repV5)).toMatchObject({ kind: "orderReplaced", positionSide: 1 });

    const repRejV5 = new Uint8Array(b + 104);
    writeSbeHeader(repRejV5, 0, {
      blockLength: 104,
      templateId: SbeOeTemplate.ReplaceRejected,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 5,
    });
    viewOf(repRejV5).setUint8(b + 103, SbePositionSide.Short);
    expect(decodeSbeOeMessage(repRejV5)).toMatchObject({ kind: "replaceRejected", positionSide: 2 });

    const cxlRejV5 = new Uint8Array(b + 102);
    writeSbeHeader(cxlRejV5, 0, {
      blockLength: 102,
      templateId: SbeOeTemplate.CancelRejected,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 5,
    });
    viewOf(cxlRejV5).setUint8(b + 101, SbePositionSide.Long);
    expect(decodeSbeOeMessage(cxlRejV5)).toMatchObject({ kind: "cancelRejected", positionSide: 1 });

    // 122 AdlClose (72, @71), 125 TriggerAccepted (120, @119), 126 TriggerRejected (reason 8)
    const adlV5 = new Uint8Array(b + 72);
    writeSbeHeader(adlV5, 0, {
      blockLength: 72,
      templateId: SbeOeTemplate.AdlClose,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 5,
    });
    viewOf(adlV5).setUint8(b + 71, SbePositionSide.Short);
    expect(decodeSbeOeMessage(adlV5)).toMatchObject({ kind: "adlClose", positionSide: 2 });

    const trigAccV5 = new Uint8Array(b + 120);
    writeSbeHeader(trigAccV5, 0, {
      blockLength: 120,
      templateId: SbeOeTemplate.TriggerAccepted,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 5,
    });
    viewOf(trigAccV5).setUint8(b + 119, SbePositionSide.Long);
    expect(decodeSbeOeMessage(trigAccV5)).toMatchObject({ kind: "triggerAccepted", positionSide: 1 });

    const trigRejV5 = new Uint8Array(b + 54);
    writeSbeHeader(trigRejV5, 0, {
      blockLength: 54,
      templateId: SbeOeTemplate.TriggerRejected,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 5,
    });
    viewOf(trigRejV5).setUint8(b + 53, SbeTriggerRejectReason.PositionSide);
    expect(decodeSbeOeMessage(trigRejV5)).toMatchObject({
      kind: "triggerRejected",
      reason: SbeTriggerRejectReason.PositionSide,
    });
  });

  it("supports schema v6 Subscribe.orders, BookOrders (25), NewOrder.displayQty, OrderAccepted.displayQty, and v5 backward compatibility", () => {
    const b = SBE_HEADER_LENGTH;

    // 1. Subscribe (4) with orders: true (blockLength 6, orders @5)
    const subOrders = encodeMdSubscribe(11, SbeScope.Instruments, [42, 43], { orders: true });
    expect(readSbeHeader(subOrders)).toEqual({
      blockLength: 6,
      templateId: SbeMdTemplate.Subscribe,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 6,
    });
    expect(viewOf(subOrders).getUint8(b + 5)).toBe(1);
    expect(decodeSbeMdMessage(subOrders)).toEqual({
      kind: "subscribe",
      requestId: 11,
      scope: SbeScope.Instruments,
      orders: true,
      instruments: [42, 43],
    });

    // Subscribe with All scope + options as 3rd arg
    const subAllOrders = encodeMdSubscribe(12, SbeScope.All, { orders: true });
    expect(decodeSbeMdMessage(subAllOrders)).toEqual({
      kind: "subscribe",
      requestId: 12,
      scope: SbeScope.All,
      orders: true,
      instruments: [],
    });

    // Backward-compatible v5 Subscribe (blockLength 5, version 5) decodes with orders = false
    const subV5 = new Uint8Array(b + 5 + 4 + 4);
    writeSbeHeader(subV5, 0, {
      blockLength: 5,
      templateId: SbeMdTemplate.Subscribe,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 5,
    });
    viewOf(subV5).setUint32(b, 99, true);
    viewOf(subV5).setUint8(b + 4, SbeScope.Instruments);
    writeGroupSize(subV5, b + 5, { blockLength: 4, numInGroup: 1 });
    viewOf(subV5).setUint32(b + 9, 7, true);
    expect(decodeSbeMdMessage(subV5)).toEqual({
      kind: "subscribe",
      requestId: 99,
      scope: SbeScope.Instruments,
      orders: false,
      instruments: [7],
    });

    // 2. BookOrders (25): blockLength 33 + repeating group orders (blockLength 33)
    const boBuf = new Uint8Array(b + 33 + 4 + 2 * 33);
    writeSbeHeader(boBuf, 0, {
      blockLength: 33,
      templateId: SbeMdTemplate.BookOrders,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 6,
    });
    const boView = viewOf(boBuf);
    boView.setBigUint64(b, 500n, true); // feedSeq
    boView.setBigUint64(b + 8, 1806048000000000000n, true); // releaseT
    boView.setUint32(b + 16, 42, true); // instrument
    boView.setBigUint64(b + 20, 77n, true); // instSeq
    boView.setUint32(b + 28, 0, true); // part
    boView.setUint8(b + 32, 1); // lastPart = true
    writeGroupSize(boBuf, b + 33, { blockLength: 33, numInGroup: 2 });
    let pos = b + 37;
    // Order 1: bid @ 3001, orderId 5001, qty 2
    boView.setUint8(pos, 0);
    writeTicks128(boBuf, pos + 1, 3001n);
    boView.setBigUint64(pos + 17, 5001n, true);
    boView.setBigUint64(pos + 25, 2n, true);
    pos += 33;
    // Order 2: ask @ (1n << 70n) + 9n, orderId 18446744073709551615n, qty 15
    boView.setUint8(pos, 1);
    writeTicks128(boBuf, pos + 1, (1n << 70n) + 9n);
    boView.setBigUint64(pos + 17, 18446744073709551615n, true);
    boView.setBigUint64(pos + 25, 15n, true);

    expect(decodeSbeMdMessage(boBuf)).toEqual({
      kind: "bookOrders",
      feedSeq: 500n,
      releaseT: 1806048000000000000n,
      instrument: 42,
      instSeq: 77n,
      part: 0,
      lastPart: true,
      orders: [
        { side: 0, price: 3001n, orderId: 5001n, qty: 2n },
        { side: 1, price: (1n << 70n) + 9n, orderId: 18446744073709551615n, qty: 15n },
      ],
    });

    // Reject BookOrders with group blockLength < 33
    const badBo = new Uint8Array(b + 33 + 4);
    writeSbeHeader(badBo, 0, {
      blockLength: 33,
      templateId: SbeMdTemplate.BookOrders,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 6,
    });
    writeGroupSize(badBo, b + 33, { blockLength: 32, numInGroup: 0 });
    expect(() => decodeSbeMdMessage(badBo)).toThrow(CodecError);

    // 3. NewOrder (101) with displayQty (blockLength 48, offset 40)
    const icebergNewOrder = encodeNewOrder({
      clOrdId: 13n,
      instrument: 42,
      side: SbeSide.Buy,
      qty: 10n,
      ordType: SbeOrdType.Limit,
      price: 3001n,
      tif: SbeTif.Gtc,
      displayQty: 2n,
    });
    expect(readSbeHeader(icebergNewOrder).blockLength).toBe(48);
    expect(readSbeHeader(icebergNewOrder).version).toBe(6);
    expect(viewOf(icebergNewOrder).getBigUint64(b + 40, true)).toBe(2n);
    expect(decodeSbeOeMessage(icebergNewOrder)).toMatchObject({
      kind: "newOrder",
      clOrdId: 13n,
      qty: 10n,
      displayQty: 2n,
    });

    // Backward-compatible v5 NewOrder (blockLength 40, version 5) decodes with displayQty = 0n
    const noV5 = new Uint8Array(b + 40);
    writeSbeHeader(noV5, 0, {
      blockLength: 40,
      templateId: SbeOeTemplate.NewOrder,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 5,
    });
    viewOf(noV5).setBigUint64(b, 55n, true);
    viewOf(noV5).setUint8(b + 39, EXEC_INST_POST_ONLY);
    expect(decodeSbeOeMessage(noV5)).toMatchObject({
      kind: "newOrder",
      clOrdId: 55n,
      execInst: EXEC_INST_POST_ONLY,
      displayQty: 0n,
    });

    // 4. OrderAccepted (111): v6 (blockLength 124, displayQty @116) vs v5 (blockLength 116 -> 0n)
    const accV6 = new Uint8Array(b + 124);
    writeSbeHeader(accV6, 0, {
      blockLength: 124,
      templateId: SbeOeTemplate.OrderAccepted,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 6,
    });
    viewOf(accV6).setBigUint64(b + 33, 5001n, true);
    viewOf(accV6).setUint8(b + 115, SbePositionSide.Long);
    viewOf(accV6).setBigUint64(b + 116, 2n, true);
    expect(decodeSbeOeMessage(accV6)).toMatchObject({
      kind: "orderAccepted",
      orderId: 5001n,
      positionSide: SbePositionSide.Long,
      displayQty: 2n,
    });

    const accV5 = new Uint8Array(b + 116);
    writeSbeHeader(accV5, 0, {
      blockLength: 116,
      templateId: SbeOeTemplate.OrderAccepted,
      schemaId: SBE_APP_SCHEMA_ID,
      version: 5,
    });
    viewOf(accV5).setUint8(b + 115, SbePositionSide.Short);
    expect(decodeSbeOeMessage(accV5)).toMatchObject({
      kind: "orderAccepted",
      positionSide: SbePositionSide.Short,
      displayQty: 0n,
    });

    // 5. InvalidDisplayQty reason code (36)
    expect(ReasonCode.InvalidDisplayQty).toBe(36);
  });
});
