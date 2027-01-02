// SPDX-License-Identifier: MIT

import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  FIX_SOH,
  FixClient,
  FixFrameBuffer,
  HeartbeatTimeoutError,
  ProtocolError,
  SessionError,
  decodeFixMessage,
  encodeFixMessage,
  parseFixMessage,
  positionSideFromFixEffect,
  positionSideToFixEffect,
  type ParsedFixMessage,
} from "../src/index.js";

describe("FIX 4.4 codec and FixClient", () => {
  it("encodes and decodes FIX 4.4 framing with exact BodyLength and CheckSum", () => {
    const encoded = encodeFixMessage(
      {
        msgType: "D",
        msgSeqNum: 2,
        senderCompId: "ACC42",
        targetCompId: "XYNTHEX",
        sendingTime: "20261215-06:00:00.000",
      },
      [
        { tag: 11, value: "1001" },
        { tag: 55, value: "XYZ-USDC" },
        { tag: 54, value: "1" },
        { tag: 60, value: "20261215-06:00:00.000" },
        { tag: 38, value: "10" },
        { tag: 40, value: "2" },
        { tag: 44, value: "100.50" },
        { tag: 59, value: "1" },
      ],
    );

    const decoded = decodeFixMessage(encoded);
    expect(decoded.beginString).toBe("FIX.4.4");
    expect(decoded.msgType).toBe("D");
    expect(decoded.msgSeqNum).toBe(2);
    expect(decoded.senderCompId).toBe("ACC42");
    expect(decoded.targetCompId).toBe("XYNTHEX");
    expect(decoded.get(11)).toBe("1001");
    expect(decoded.get(44)).toBe("100.50");
  });

  it("rejects corrupted checksums", () => {
    const encoded = encodeFixMessage(
      {
        msgType: "0",
        msgSeqNum: 1,
        senderCompId: "ACC1",
        targetCompId: "XYNTHEX",
        sendingTime: "20261215-06:00:00.000",
      },
      [],
    );
    const corrupted = new Uint8Array(encoded);
    // Flip a digit in tag 10
    const idx = corrupted.byteLength - 2;
    corrupted[idx] = corrupted[idx] === 0x30 ? 0x31 : 0x30;
    expect(() => decodeFixMessage(corrupted)).toThrow(ProtocolError);
  });

  it("reassembles split TCP chunks in FixFrameBuffer and parses server message types", () => {
    const execReport = encodeFixMessage(
      {
        msgType: "8",
        msgSeqNum: 2,
        senderCompId: "XYNTHEX",
        targetCompId: "ACC42",
        sendingTime: "20261215-06:00:00.000",
      },
      [
        { tag: 37, value: "9001" },
        { tag: 11, value: "1001" },
        { tag: 17, value: "exec-1" },
        { tag: 150, value: "0" },
        { tag: 39, value: "0" },
        { tag: 55, value: "XYZ-USDC" },
        { tag: 54, value: "1" },
        { tag: 38, value: "10" },
        { tag: 44, value: "100.50" },
      ],
    );

    const cancelRej = encodeFixMessage(
      {
        msgType: "9",
        msgSeqNum: 3,
        senderCompId: "XYNTHEX",
        targetCompId: "ACC42",
        sendingTime: "20261215-06:00:00.001",
      },
      [
        { tag: 11, value: "1002" },
        { tag: 41, value: "1001" },
        { tag: 39, value: "8" },
        { tag: 58, value: "UnknownOrder" },
      ],
    );

    const combined = new Uint8Array(execReport.byteLength + cancelRej.byteLength);
    combined.set(execReport, 0);
    combined.set(cancelRej, execReport.byteLength);

    const buf = new FixFrameBuffer();
    const out1 = buf.push(combined.subarray(0, 20));
    expect(out1).toHaveLength(0);
    const out2 = buf.push(combined.subarray(20));
    expect(out2).toHaveLength(2);

    const [msg0, msg1] = out2;
    expect(msg0).toBeDefined();
    expect(msg1).toBeDefined();
    if (msg0 === undefined || msg1 === undefined) {
      return;
    }

    const parsed0 = parseFixMessage(msg0);
    expect(parsed0.kind).toBe("executionReport");
    if (parsed0.kind === "executionReport") {
      expect(parsed0.orderId).toBe("9001");
      expect(parsed0.price).toBe("100.50");
    }

    const parsed1 = parseFixMessage(msg1);
    expect(parsed1.kind).toBe("orderCancelReject");
    if (parsed1.kind === "orderCancelReject") {
      expect(parsed1.text).toBe("UnknownOrder");
    }
  });

  it("performs logon and emits orders over a duplex transport", async () => {
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const duplex = new PassThrough();

    // Wire duplex writes to clientToServer, and serverToClient reads into duplex
    const written: Uint8Array[] = [];
    duplex._write = (chunk: Buffer, _enc, cb): void => {
      written.push(new Uint8Array(chunk));
      clientToServer.write(chunk);
      cb();
    };
    serverToClient.on("data", (chunk: Buffer) => {
      duplex.push(chunk);
    });

    const client = new FixClient({
      accountId: 42,
      token: "ed25519-tok",
      connectTransport: () => Promise.resolve(duplex),
    });

    await client.connect();

    const logonPromise = client.logon({ heartBtInt: 30, cancelOnDisconnect: true });

    // Server replies with Logon Ack including 20017 & 20018
    serverToClient.write(
      encodeFixMessage(
        {
          msgType: "A",
          msgSeqNum: 1,
          senderCompId: "XYNTHEX",
          targetCompId: "ACC42",
        },
        [
          { tag: 98, value: "0" },
          { tag: 108, value: "30" },
          { tag: 20017, value: "6" },
          { tag: 20018, value: "0.001" },
        ],
      ),
    );

    const ack = await logonPromise;
    expect(ack.cashDecimals).toBe(6);
    expect(ack.xyzQuantum).toBe("0.001");

    client.newOrderSingle({
      clOrdId: 500n,
      securityId: 1,
      side: "1",
      orderQty: 15n,
      ordType: "2",
      price: "100.00",
      timeInForce: "1",
    });
    client.cancelOrder({ clOrdId: 501n, origClOrdId: 500n, side: "1", orderId: 9001n });
    client.replaceOrder({
      clOrdId: 502n,
      origClOrdId: 500n,
      side: "1",
      orderQty: 20n,
      price: "101.00",
    });
    client.securityListRequest({ securityReqId: "req-1", subscriptionRequestType: "0" });
    client.accountReportRequest({ reqId: "acct-1", fromAccountSeq: 1n });
    client.heartbeat("hb-1");
    client.testRequest("tr-1");
    client.logout("bye");

    expect(written).toHaveLength(9);
    const logonText = new TextDecoder().decode(written[0]);
    expect(logonText).toContain(`35=A${FIX_SOH}`);
    expect(logonText).toContain(`49=ACC42${FIX_SOH}`);
    expect(logonText).toContain(`553=42${FIX_SOH}`);
    expect(logonText).toContain(`554=ed25519-tok${FIX_SOH}`);
    expect(logonText).toContain(`20001=Y${FIX_SOH}`);

    const nosBytes = written[1];
    expect(nosBytes).toBeDefined();
    if (nosBytes === undefined) {
      return;
    }
    const nosDecoded = decodeFixMessage(nosBytes);
    expect(nosDecoded.msgType).toBe("D");
    expect(nosDecoded.get(48)).toBe("1");
    expect(nosDecoded.get(22)).toBe("8");
    expect(nosDecoded.get(38)).toBe("15");

    client.close();
  });

  it("supports v1.1.4 ExecInst (6 / E / 6 E), OcoGroup (20021), OrderMassCancelRequest (q), and OrderMassCancelReport (r)", async () => {
    const duplex = new PassThrough();
    const written: Uint8Array[] = [];
    duplex._write = (chunk: Buffer, _enc, cb): void => {
      written.push(new Uint8Array(chunk));
      cb();
    };

    const client = new FixClient({
      accountId: 42,
      token: "ed25519-tok",
      connectTransport: () => Promise.resolve(duplex),
    });
    await client.connect();

    client.newOrderSingle({
      clOrdId: 700n,
      symbol: "XYZ-USDC",
      side: "1",
      orderQty: 10n,
      ordType: "2",
      price: "100.00",
      timeInForce: "1",
      execInst: "6 E",
    });
    client.newOrderSingle({
      clOrdId: 701n,
      securityId: 1,
      side: "2",
      orderQty: 5n,
      ordType: "3",
      stopPx: "95.00",
      triggerSource: "2",
      execInst: "E",
      ocoGroup: 88n,
    });
    client.massCancelRequest({
      clOrdId: 702n,
      massCancelRequestType: "1",
      securityId: 1,
      side: "1",
    });
    client.massCancelRequest({
      clOrdId: 703n,
      massCancelRequestType: "7",
    });

    expect(written).toHaveLength(4);
    const nos1 = decodeFixMessage(written[0] ?? new Uint8Array());
    expect(nos1.get(18)).toBe("6 E");

    const nos2 = decodeFixMessage(written[1] ?? new Uint8Array());
    expect(nos2.get(18)).toBe("E");
    expect(nos2.get(20021)).toBe("88");

    const mc1 = decodeFixMessage(written[2] ?? new Uint8Array());
    expect(mc1.msgType).toBe("q");
    expect(mc1.get(11)).toBe("702");
    expect(mc1.get(530)).toBe("1");
    expect(mc1.get(48)).toBe("1");
    expect(mc1.get(22)).toBe("8");
    expect(mc1.get(54)).toBe("1");

    const mc2 = decodeFixMessage(written[3] ?? new Uint8Array());
    expect(mc2.msgType).toBe("q");
    expect(mc2.get(11)).toBe("703");
    expect(mc2.get(530)).toBe("7");
    expect(mc2.get(54)).toBeUndefined();

    const rptOk = decodeFixMessage(
      encodeFixMessage(
        {
          msgType: "r",
          msgSeqNum: 10,
          senderCompId: "XYNTHEX",
          targetCompId: "ACC42",
        },
        [
          { tag: 11, value: "702" },
          { tag: 37, value: "NONE" },
          { tag: 530, value: "1" },
          { tag: 531, value: "1" },
          { tag: 533, value: "4" },
          { tag: 48, value: "1" },
          { tag: 22, value: "8" },
          { tag: 54, value: "1" },
          { tag: 20002, value: "55" },
          { tag: 20006, value: "9" },
        ],
      ),
    );
    const parsedOk = parseFixMessage(rptOk);
    expect(parsedOk.kind).toBe("orderMassCancelReport");
    if (parsedOk.kind === "orderMassCancelReport") {
      expect(parsedOk.clOrdId).toBe("702");
      expect(parsedOk.orderId).toBe("NONE");
      expect(parsedOk.massCancelRequestType).toBe("1");
      expect(parsedOk.massCancelResponse).toBe("1");
      expect(parsedOk.totalAffectedOrders).toBe(4);
      expect(parsedOk.accountSeq).toBe("55");
      expect(parsedOk.ownerSession).toBe(9);
    }

    const rptRej = decodeFixMessage(
      encodeFixMessage(
        {
          msgType: "r",
          msgSeqNum: 11,
          senderCompId: "XYNTHEX",
          targetCompId: "ACC42",
        },
        [
          { tag: 11, value: "703" },
          { tag: 37, value: "NONE" },
          { tag: 530, value: "7" },
          { tag: 531, value: "0" },
          { tag: 532, value: "99" },
          { tag: 58, value: "NotAuthorized" },
        ],
      ),
    );
    const parsedRej = parseFixMessage(rptRej);
    expect(parsedRej.kind).toBe("orderMassCancelReport");
    if (parsedRej.kind === "orderMassCancelReport") {
      expect(parsedRej.massCancelResponse).toBe("0");
      expect(parsedRej.massCancelRejectReason).toBe("99");
      expect(parsedRej.text).toBe("NotAuthorized");
    }

    const execWithOco = parseFixMessage(
      decodeFixMessage(
        encodeFixMessage(
          {
            msgType: "8",
            msgSeqNum: 12,
            senderCompId: "XYNTHEX",
            targetCompId: "ACC42",
          },
          [
            { tag: 37, value: "9005" },
            { tag: 11, value: "701" },
            { tag: 150, value: "0" },
            { tag: 39, value: "0" },
            { tag: 20021, value: "88" },
          ],
        ),
      ),
    );
    expect(execWithOco.kind).toBe("executionReport");
    if (execWithOco.kind === "executionReport") {
      expect(execWithOco.ocoGroup).toBe("88");
    }

    client.close();
  });

  it("parses SecurityList (35=y) NoRelatedSym repeating group into typed instruments", () => {
    const secListBytes = encodeFixMessage(
      {
        msgType: "y",
        msgSeqNum: 15,
        senderCompId: "XYNTHEX",
        targetCompId: "ACC42",
        sendingTime: "20261226-12:00:00.000",
      },
      [
        { tag: 320, value: "sec-req-1" },
        { tag: 322, value: "1" },
        { tag: 560, value: "0" },
        { tag: 393, value: "3" },
        { tag: 893, value: "Y" },
        { tag: 146, value: "3" },
        // Instrument 1: Spot
        { tag: 55, value: "XYZ-USDC" },
        { tag: 48, value: "1" },
        { tag: 22, value: "8" },
        { tag: 167, value: "FOR" },
        { tag: 762, value: "SPOT" },
        { tag: 231, value: "1" },
        { tag: 15, value: "USDC" },
        { tag: 561, value: "1" },
        { tag: 562, value: "1" },
        { tag: 969, value: "0.01" },
        { tag: 20014, value: "0.001" },
        { tag: 20016, value: "100000" },
        { tag: 326, value: "17" },
        // Instrument 2: Perpetual
        { tag: 55, value: "XYZ-PERP" },
        { tag: 48, value: "2" },
        { tag: 22, value: "8" },
        { tag: 167, value: "FUT" },
        { tag: 762, value: "PERP" },
        { tag: 231, value: "1" },
        { tag: 711, value: "1" },
        { tag: 311, value: "XYZ" },
        { tag: 15, value: "USDC" },
        { tag: 561, value: "1" },
        { tag: 562, value: "1" },
        { tag: 969, value: "0.05" },
        { tag: 20014, value: "0.01" },
        { tag: 20016, value: "50000" },
        { tag: 326, value: "17" },
        // Instrument 3: Dated European Option
        { tag: 55, value: "XYZ-20270107-1000-C" },
        { tag: 48, value: "3" },
        { tag: 22, value: "8" },
        { tag: 167, value: "OPT" },
        { tag: 762, value: "EURO" },
        { tag: 200, value: "202701" },
        { tag: 541, value: "20270107" },
        { tag: 202, value: "1000" },
        { tag: 201, value: "1" },
        { tag: 231, value: "1" },
        { tag: 711, value: "1" },
        { tag: 311, value: "XYZ" },
        { tag: 15, value: "USDC" },
        { tag: 561, value: "1" },
        { tag: 562, value: "1" },
        { tag: 969, value: "0.01" },
        { tag: 20014, value: "0.1" },
        { tag: 20016, value: "10000" },
        { tag: 326, value: "2" },
      ],
    );

    const parsed = parseFixMessage(decodeFixMessage(secListBytes));
    expect(parsed.kind).toBe("securityList");
    if (parsed.kind !== "securityList") {
      return;
    }

    expect(parsed.securityReqId).toBe("sec-req-1");
    expect(parsed.securityResponseId).toBe("1");
    expect(parsed.securityRequestResult).toBe("0");
    expect(parsed.totNoRelatedSym).toBe(3);
    expect(parsed.lastFragment).toBe(true);
    expect(parsed.text).toBeUndefined();
    expect(parsed.instruments).toEqual([
      {
        symbol: "XYZ-USDC",
        securityId: "1",
        securityIdSource: "8",
        securityType: "FOR",
        securitySubType: "SPOT",
        maturityMonthYear: undefined,
        maturityDate: undefined,
        strikePrice: undefined,
        putOrCall: undefined,
        contractMultiplier: "1",
        underlyingSymbol: undefined,
        currency: "USDC",
        roundLot: "1",
        minTradeVol: "1",
        minPriceIncrement: "0.01",
        lotSize: "0.001",
        maxTradeVol: "100000",
        securityTradingStatus: "17",
      },
      {
        symbol: "XYZ-PERP",
        securityId: "2",
        securityIdSource: "8",
        securityType: "FUT",
        securitySubType: "PERP",
        maturityMonthYear: undefined,
        maturityDate: undefined,
        strikePrice: undefined,
        putOrCall: undefined,
        contractMultiplier: "1",
        underlyingSymbol: "XYZ",
        currency: "USDC",
        roundLot: "1",
        minTradeVol: "1",
        minPriceIncrement: "0.05",
        lotSize: "0.01",
        maxTradeVol: "50000",
        securityTradingStatus: "17",
      },
      {
        symbol: "XYZ-20270107-1000-C",
        securityId: "3",
        securityIdSource: "8",
        securityType: "OPT",
        securitySubType: "EURO",
        maturityMonthYear: "202701",
        maturityDate: "20270107",
        strikePrice: "1000",
        putOrCall: "1",
        contractMultiplier: "1",
        underlyingSymbol: "XYZ",
        currency: "USDC",
        roundLot: "1",
        minTradeVol: "1",
        minPriceIncrement: "0.01",
        lotSize: "0.1",
        maxTradeVol: "10000",
        securityTradingStatus: "2",
      },
    ]);

    const refusedBytes = encodeFixMessage(
      {
        msgType: "y",
        msgSeqNum: 16,
        senderCompId: "XYNTHEX",
        targetCompId: "ACC42",
        sendingTime: "20261226-12:00:01.000",
      },
      [
        { tag: 320, value: "sec-req-bad" },
        { tag: 322, value: "2" },
        { tag: 560, value: "1" },
        { tag: 58, value: "Unsupported" },
      ],
    );
    const refused = parseFixMessage(decodeFixMessage(refusedBytes));
    expect(refused.kind).toBe("securityList");
    if (refused.kind === "securityList") {
      expect(refused.securityRequestResult).toBe("1");
      expect(refused.text).toBe("Unsupported");
      expect(refused.instruments).toEqual([]);
    }
  });

  it("closes with HeartbeatTimeoutError on silent cut and fails subsequent reads and sends (#16)", async () => {
    const serverToClient = new PassThrough();
    const duplex = new PassThrough();
    duplex._write = (_chunk: Buffer, _enc, cb): void => {
      cb();
    };
    serverToClient.on("data", (chunk: Buffer) => {
      duplex.push(chunk);
    });

    const client = new FixClient({
      accountId: 42,
      token: "ed25519-tok",
      livenessTimeoutMs: 60,
      connectTransport: () => Promise.resolve(duplex),
    });

    await client.connect();
    const logonPromise = client.logon({ heartBtInt: 30 });

    serverToClient.write(
      encodeFixMessage(
        {
          msgType: "A",
          msgSeqNum: 1,
          senderCompId: "XYNTHEX",
          targetCompId: "ACC42",
        },
        [
          { tag: 98, value: "0" },
          { tag: 108, value: "30" },
        ],
      ),
    );
    await logonPromise;

    const iter = client.messages();
    const logonFrame = await iter.next();
    expect(logonFrame.done).toBe(false);

    // Server stays open and silent past 60ms liveness limit.
    await expect(iter.next()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof HeartbeatTimeoutError &&
        err instanceof SessionError &&
        err.protocol === "fix" &&
        err.timeoutMs === 60,
    );

    await expect(iter.next()).rejects.toThrow(HeartbeatTimeoutError);
    expect(() => {
      client.heartbeat();
    }).toThrow(HeartbeatTimeoutError);
    client.close();
  });

  it("stays alive when a quiet FIX server sends periodic heartbeats (#16)", async () => {
    const serverToClient = new PassThrough();
    const duplex = new PassThrough();
    duplex._write = (_chunk: Buffer, _enc, cb): void => {
      cb();
    };
    serverToClient.on("data", (chunk: Buffer) => {
      duplex.push(chunk);
    });

    const client = new FixClient({
      accountId: 42,
      token: "ed25519-tok",
      livenessTimeoutMs: 75,
      connectTransport: () => Promise.resolve(duplex),
    });

    try {
      await client.connect();
      const logonPromise = client.logon({ heartBtInt: 30 });
      serverToClient.write(
        encodeFixMessage(
          {
            msgType: "A",
            msgSeqNum: 1,
            senderCompId: "XYNTHEX",
            targetCompId: "ACC42",
          },
          [
            { tag: 98, value: "0" },
            { tag: 108, value: "30" },
          ],
        ),
      );
      await logonPromise;

      const iter = client.messages();
      await iter.next(); // consume logon

      // 4 heartbeats spaced 30ms apart = 120ms > 75ms limit
      for (let seq = 2; seq <= 5; seq += 1) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 30);
        });
        serverToClient.write(
          encodeFixMessage(
            {
              msgType: "0",
              msgSeqNum: seq,
              senderCompId: "XYNTHEX",
              targetCompId: "ACC42",
            },
            [],
          ),
        );
        const res = await iter.next();
        expect(res.done).toBe(false);
        if (!res.done) {
          expect(res.value.kind).toBe("heartbeat");
        }
      }

      expect(() => {
        client.heartbeat();
      }).not.toThrow();
    } finally {
      client.close();
    }
  });

  it("encodes and decodes FIX 4.4 PositionEffect (77) for hedge mode orders, triggers, and execution reports (#27)", async () => {
    expect(positionSideToFixEffect("buy", "long")).toBe("O");
    expect(positionSideToFixEffect("buy", "short")).toBe("C");
    expect(positionSideToFixEffect("sell", "long")).toBe("C");
    expect(positionSideToFixEffect("sell", "short")).toBe("O");
    expect(positionSideFromFixEffect("1", "O")).toBe("long");
    expect(positionSideFromFixEffect("1", "C")).toBe("short");
    expect(positionSideFromFixEffect("2", "C")).toBe("long");
    expect(positionSideFromFixEffect("2", "O")).toBe("short");
    expect(positionSideFromFixEffect("1", undefined)).toBeUndefined();
    expect(positionSideFromFixEffect("1", "R")).toBeUndefined();

    const outbound: Uint8Array[] = [];
    const duplex = new PassThrough();
    duplex._write = (chunk: Buffer, _enc, cb): void => {
      outbound.push(new Uint8Array(chunk));
      cb();
    };

    const client = new FixClient({
      accountId: 42,
      token: "tok",
      connectTransport: () => Promise.resolve(duplex),
    });
    await client.connect();

    // 1. One-way order omits tag 77
    client.newOrderSingle({
      clOrdId: 1n,
      symbol: "XYZ-PERP",
      side: "1",
      orderQty: 2n,
      ordType: "2",
      price: "100.00",
      timeInForce: "1",
    });
    // 2. Hedge buy long -> 77=O
    client.newOrderSingle({
      clOrdId: 2n,
      symbol: "XYZ-PERP",
      side: "1",
      positionSide: "long",
      orderQty: 2n,
      ordType: "2",
      price: "100.00",
      timeInForce: "1",
    });
    // 3. Hedge buy short (close short) -> 77=C
    client.newOrderSingle({
      clOrdId: 3n,
      symbol: "XYZ-PERP",
      side: "1",
      positionSide: "short",
      orderQty: 1n,
      ordType: "1",
    });
    // 4. Hedge sell long trigger (close long stop) -> 77=C
    client.newOrderSingle({
      clOrdId: 4n,
      symbol: "XYZ-PERP",
      side: "2",
      positionSide: "long",
      orderQty: 2n,
      ordType: "3",
      stopPx: "95.00",
      execInst: "E",
      triggerSource: "2",
    });
    // 5. Hedge sell short (open short) -> 77=O
    client.newOrderSingle({
      clOrdId: 5n,
      symbol: "XYZ-PERP",
      side: "2",
      positionSide: "short",
      orderQty: 1n,
      ordType: "1",
    });

    const decodedOut = outbound.map((b) => decodeFixMessage(b));
    expect(decodedOut[0]?.get(77)).toBeUndefined();
    expect(decodedOut[1]?.get(77)).toBe("O");
    expect(decodedOut[2]?.get(77)).toBe("C");
    expect(decodedOut[3]?.get(77)).toBe("C");
    expect(decodedOut[4]?.get(77)).toBe("O");

    // ExecutionReport (8) parsing with and without tag 77
    const cases: readonly { side: string; effect?: string; expected?: "long" | "short" }[] = [
      { side: "1", effect: "O", expected: "long" },
      { side: "1", effect: "C", expected: "short" },
      { side: "2", effect: "C", expected: "long" },
      { side: "2", effect: "O", expected: "short" },
      { side: "1" },
    ];
    for (let i = 0; i < cases.length; i += 1) {
      const c = cases[i];
      if (c === undefined) {
        continue;
      }
      const fields = [
        { tag: 37, value: String(9000 + i) },
        { tag: 11, value: String(100 + i) },
        { tag: 17, value: `10.${i}` },
        { tag: 150, value: "0" },
        { tag: 39, value: "0" },
        { tag: 55, value: "XYZ-PERP" },
        { tag: 54, value: c.side },
        ...(c.effect !== undefined ? [{ tag: 77, value: c.effect }] : []),
        { tag: 151, value: "2" },
        { tag: 14, value: "0" },
      ];
      const bytes = encodeFixMessage(
        {
          msgType: "8",
          msgSeqNum: i + 1,
          senderCompId: "XYNTHEX",
          targetCompId: "ACC42",
          sendingTime: "20261227-12:00:00.000",
        },
        fields,
      );
      const parsed = parseFixMessage(decodeFixMessage(bytes));
      expect(parsed.kind).toBe("executionReport");
      if (parsed.kind === "executionReport") {
        expect(parsed.positionEffect).toBe(c.effect);
        expect(parsed.positionSide).toBe(c.expected);
      }
    }

    client.close();
  });

  it("encodes MaxFloor (111) on NewOrderSingle (D) and Replace (G), and parses it on ExecutionReport (8)", async () => {
    const serverRead = new PassThrough();
    const clientRead = new PassThrough();
    const sent: Uint8Array[] = [];
    serverRead.on("data", (chunk: Buffer) => {
      sent.push(new Uint8Array(chunk));
    });

    const duplex = new PassThrough();
    duplex.write = ((chunk: Uint8Array | string) => {
      serverRead.write(chunk);
      return true;
    }) as typeof duplex.write;
    clientRead.on("data", (chunk: Buffer) => {
      duplex.emit("data", chunk);
    });

    const client = new FixClient({
      accountId: 42,
      token: "tok",
      connectTransport: () => Promise.resolve(duplex),
    });
    await client.connect();

    // NewOrderSingle with maxFloor emits tag 111
    client.newOrderSingle({
      clOrdId: 13n,
      symbol: "XYZ-USDC",
      side: "1",
      orderQty: 10n,
      maxFloor: 2n,
      ordType: "2",
      price: "30.01",
      timeInForce: "1",
    });

    // Plain NewOrderSingle omits tag 111
    client.newOrderSingle({
      clOrdId: 14n,
      symbol: "XYZ-USDC",
      side: "1",
      orderQty: 10n,
      ordType: "2",
      price: "30.01",
      timeInForce: "1",
    });

    // ReplaceOrder with optional maxFloor restatement
    client.replaceOrder({
      clOrdId: 15n,
      origClOrdId: 13n,
      symbol: "XYZ-USDC",
      side: "1",
      orderQty: 12n,
      maxFloor: 2n,
      price: "30.01",
    });

    // ReplaceOrder without maxFloor omits tag 111
    client.replaceOrder({
      clOrdId: 16n,
      origClOrdId: 14n,
      symbol: "XYZ-USDC",
      side: "1",
      orderQty: 8n,
      price: "30.00",
    });

    const buf = new FixFrameBuffer();
    const allBytes = Buffer.concat(sent);
    const msgs = buf.push(new Uint8Array(allBytes));
    expect(msgs).toHaveLength(4);
    expect(msgs[0]?.get(111)).toBe("2");
    expect(msgs[1]?.get(111)).toBeUndefined();
    expect(msgs[2]?.get(111)).toBe("2");
    expect(msgs[3]?.get(111)).toBeUndefined();

    // ExecutionReport (8) with and without tag 111
    const erWithFloor = parseFixMessage(
      decodeFixMessage(
        encodeFixMessage(
          {
            msgType: "8",
            msgSeqNum: 1,
            senderCompId: "XYNTHEX",
            targetCompId: "ACC42",
            sendingTime: "20261228-12:00:00.000",
          },
          [
            { tag: 37, value: "5001" },
            { tag: 11, value: "13" },
            { tag: 17, value: "1.0" },
            { tag: 150, value: "0" },
            { tag: 39, value: "0" },
            { tag: 55, value: "XYZ-USDC" },
            { tag: 54, value: "1" },
            { tag: 38, value: "10" },
            { tag: 111, value: "2" },
            { tag: 44, value: "30.01" },
            { tag: 151, value: "10" },
            { tag: 14, value: "0" },
          ],
        ),
      ),
    );
    expect(erWithFloor.kind).toBe("executionReport");
    if (erWithFloor.kind === "executionReport") {
      expect(erWithFloor.maxFloor).toBe("2");
    }

    const erPlain = parseFixMessage(
      decodeFixMessage(
        encodeFixMessage(
          {
            msgType: "8",
            msgSeqNum: 2,
            senderCompId: "XYNTHEX",
            targetCompId: "ACC42",
            sendingTime: "20261228-12:00:00.000",
          },
          [
            { tag: 37, value: "5002" },
            { tag: 11, value: "14" },
            { tag: 17, value: "2.0" },
            { tag: 150, value: "0" },
            { tag: 39, value: "0" },
            { tag: 55, value: "XYZ-USDC" },
            { tag: 54, value: "1" },
            { tag: 38, value: "10" },
            { tag: 44, value: "30.01" },
            { tag: 151, value: "10" },
            { tag: 14, value: "0" },
          ],
        ),
      ),
    );
    expect(erPlain.kind).toBe("executionReport");
    if (erPlain.kind === "executionReport") {
      expect(erPlain.maxFloor).toBeUndefined();
    }

    client.close();
  });

  it("parses LiquidationReport (U3) status, outcome, and accountSeq (#37)", () => {
    const parseU3 = (
      fields: readonly { tag: number; value: string }[],
      seq: number,
    ): ParsedFixMessage =>
      parseFixMessage(
        decodeFixMessage(
          encodeFixMessage(
            {
              msgType: "U3",
              msgSeqNum: seq,
              senderCompId: "XYNTHEX",
              targetCompId: "ACC42",
              sendingTime: "20270102-07:00:00.000",
            },
            fields,
          ),
        ),
      );

    // Status 0 without outcome (pass started)
    const started = parseU3(
      [
        { tag: 1, value: "42" },
        { tag: 20002, value: "11" },
        { tag: 20006, value: "0" },
        { tag: 20008, value: "0" },
        { tag: 60, value: "20270102-07:00:00.000" },
      ],
      1,
    );
    expect(started.kind).toBe("liquidationReport");
    if (started.kind === "liquidationReport") {
      expect(started.accountSeq).toBe(11);
      expect(started.status).toBe(0);
      expect(started.outcome).toBeUndefined();
      expect(started.raw.get(20008)).toBe("0");
    }

    // Status 0 with outcome "Open" (pass going on)
    const ongoing = parseU3(
      [
        { tag: 1, value: "42" },
        { tag: 20002, value: "12" },
        { tag: 20006, value: "0" },
        { tag: 20008, value: "0" },
        { tag: 20009, value: "Open" },
        { tag: 60, value: "20270102-07:00:01.000" },
      ],
      2,
    );
    expect(ongoing.kind).toBe("liquidationReport");
    if (ongoing.kind === "liquidationReport") {
      expect(ongoing.accountSeq).toBe(12);
      expect(ongoing.status).toBe(0);
      expect(ongoing.outcome).toBe("Open");
      expect(ongoing.raw.get(20009)).toBe("Open");
    }

    // Status 1 with outcome "Uncovered" (ended)
    const ended = parseU3(
      [
        { tag: 1, value: "42" },
        { tag: 20002, value: "13" },
        { tag: 20006, value: "0" },
        { tag: 20008, value: "1" },
        { tag: 20009, value: "Uncovered" },
        { tag: 60, value: "20270102-07:00:02.000" },
      ],
      3,
    );
    expect(ended.kind).toBe("liquidationReport");
    if (ended.kind === "liquidationReport") {
      expect(ended.accountSeq).toBe(13);
      expect(ended.status).toBe(1);
      expect(ended.outcome).toBe("Uncovered");
      expect(ended.raw.get(20008)).toBe("1");
      expect(ended.raw.get(20009)).toBe("Uncovered");
    }
  });

  it("parses AccountReportStatus (U2) gap and end markers (#37)", () => {
    const parseU2 = (
      fields: readonly { tag: number; value: string }[],
      seq: number,
    ): ParsedFixMessage =>
      parseFixMessage(
        decodeFixMessage(
          encodeFixMessage(
            {
              msgType: "U2",
              msgSeqNum: seq,
              senderCompId: "XYNTHEX",
              targetCompId: "ACC42",
              sendingTime: "20270102-07:00:00.000",
            },
            fields,
          ),
        ),
      );

    // Gap marker (status 0)
    const gap = parseU2(
      [
        { tag: 20003, value: "rep-1" },
        { tag: 20005, value: "0" },
        { tag: 20002, value: "5" },
      ],
      1,
    );
    expect(gap.kind).toBe("accountReportStatus");
    if (gap.kind === "accountReportStatus") {
      expect(gap.reqId).toBe("rep-1");
      expect(gap.status).toBe(0);
      expect(gap.accountSeq).toBe(5);
      expect(gap.latestAccountSeq).toBeUndefined();
      expect(gap.raw.get(20005)).toBe("0");
    }

    // End marker (status 1)
    const end = parseU2(
      [
        { tag: 20003, value: "rep-1" },
        { tag: 20005, value: "1" },
        { tag: 20002, value: "9" },
        { tag: 20007, value: "9" },
      ],
      2,
    );
    expect(end.kind).toBe("accountReportStatus");
    if (end.kind === "accountReportStatus") {
      expect(end.reqId).toBe("rep-1");
      expect(end.status).toBe(1);
      expect(end.accountSeq).toBe(9);
      expect(end.latestAccountSeq).toBe(9);
      expect(end.raw.get(20007)).toBe("9");
    }
  });

  it("parses ExecutionReport (8) ADL fields and leaves them undefined on ordinary reports (#37)", () => {
    const parseEr = (
      fields: readonly { tag: number; value: string }[],
      seq: number,
    ): ParsedFixMessage =>
      parseFixMessage(
        decodeFixMessage(
          encodeFixMessage(
            {
              msgType: "8",
              msgSeqNum: seq,
              senderCompId: "XYNTHEX",
              targetCompId: "ACC42",
              sendingTime: "20270102-07:00:00.000",
            },
            fields,
          ),
        ),
      );

    // ADL execution report at mark (Y), negative remaining position and negative cash quanta
    const adlAtMark = parseEr(
      [
        { tag: 37, value: "NONE" },
        { tag: 17, value: "adl-1" },
        { tag: 150, value: "F" },
        { tag: 39, value: "2" },
        { tag: 55, value: "XYZ-PERP" },
        { tag: 54, value: "2" },
        { tag: 32, value: "4" },
        { tag: 14, value: "0" },
        { tag: 151, value: "0" },
        { tag: 20010, value: "4" },
        { tag: 20011, value: "-6" },
        { tag: 20012, value: "-1250000" },
        { tag: 20013, value: "Y" },
        { tag: 58, value: "AutoDeleverage" },
      ],
      1,
    );
    expect(adlAtMark.kind).toBe("executionReport");
    if (adlAtMark.kind === "executionReport") {
      expect(adlAtMark.adlLots).toBe(4);
      expect(adlAtMark.adlPosition).toBe(-6);
      expect(adlAtMark.adlCash).toBe("-1250000");
      expect(adlAtMark.adlAtMark).toBe(true);
      expect(adlAtMark.text).toBe("AutoDeleverage");
      expect(adlAtMark.raw.get(20010)).toBe("4");
      expect(adlAtMark.raw.get(20013)).toBe("Y");
    }

    // ADL execution report not at mark (N), zero remaining position and positive cash quanta
    const adlNotAtMark = parseEr(
      [
        { tag: 37, value: "NONE" },
        { tag: 17, value: "adl-2" },
        { tag: 150, value: "F" },
        { tag: 39, value: "2" },
        { tag: 55, value: "XYZ-PERP" },
        { tag: 54, value: "1" },
        { tag: 32, value: "3" },
        { tag: 14, value: "0" },
        { tag: 151, value: "0" },
        { tag: 20010, value: "3" },
        { tag: 20011, value: "0" },
        { tag: 20012, value: "900000" },
        { tag: 20013, value: "N" },
        { tag: 58, value: "AutoDeleverage" },
      ],
      2,
    );
    expect(adlNotAtMark.kind).toBe("executionReport");
    if (adlNotAtMark.kind === "executionReport") {
      expect(adlNotAtMark.adlLots).toBe(3);
      expect(adlNotAtMark.adlPosition).toBe(0);
      expect(adlNotAtMark.adlCash).toBe("900000");
      expect(adlNotAtMark.adlAtMark).toBe(false);
    }

    // Ordinary execution report has all four ADL fields undefined
    const ordinary = parseEr(
      [
        { tag: 37, value: "9001" },
        { tag: 11, value: "1001" },
        { tag: 17, value: "exec-1" },
        { tag: 150, value: "F" },
        { tag: 39, value: "2" },
        { tag: 55, value: "XYZ-PERP" },
        { tag: 54, value: "1" },
        { tag: 32, value: "2" },
        { tag: 31, value: "100.00" },
        { tag: 14, value: "2" },
        { tag: 151, value: "0" },
      ],
      3,
    );
    expect(ordinary.kind).toBe("executionReport");
    if (ordinary.kind === "executionReport") {
      expect(ordinary.adlLots).toBeUndefined();
      expect(ordinary.adlPosition).toBeUndefined();
      expect(ordinary.adlCash).toBeUndefined();
      expect(ordinary.adlAtMark).toBeUndefined();
    }
  });
});
