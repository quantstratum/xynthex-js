// SPDX-License-Identifier: MIT

import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_WS_MAX_QUEUE,
  HeartbeatTimeoutError,
  MAX_WS_CLIENT_FRAME_BYTES,
  ProtocolError,
  SessionError,
  SlowConsumerError,
  WS_CLOSE_HEARTBEAT_TIMEOUT,
  WS_CLOSE_SLOW_CONSUMER,
  WsClient,
  decodeWsFrame,
  encodeWsFrame,
} from "../src/index.js";

class MockWebSocket extends EventTarget {
  public static readonly CONNECTING = 0;
  public static readonly OPEN = 1;
  public static readonly CLOSING = 2;
  public static readonly CLOSED = 3;

  public readyState: number = MockWebSocket.CONNECTING;
  public readonly sent: string[] = [];
  public readonly url: string;

  public constructor(url: string) {
    super();
    this.url = url;
    MockWebSocket.lastInstance = this;
  }

  public static lastInstance: MockWebSocket | undefined;

  public send(data: string): void {
    this.sent.push(data);
  }

  public close(code = 1000, reason = ""): void {
    this.readyState = MockWebSocket.CLOSED;
    this.dispatchEvent(new CloseEvent("close", { code, reason }));
  }

  public triggerOpen(): void {
    this.readyState = MockWebSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  public triggerServerJson(obj: unknown): void {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(obj) }));
  }
}

describe("WsClient & WebSocket frames", () => {
  it("enforces the 64 KiB client frame limit", () => {
    const hugeToken = "a".repeat(MAX_WS_CLIENT_FRAME_BYTES);
    expect(() => encodeWsFrame({ type: "hello", protocol: 1, token: hugeToken })).toThrow(
      ProtocolError,
    );
  });

  it("rejects malformed server frames", () => {
    expect(() => decodeWsFrame("{invalid")).toThrow(ProtocolError);
    expect(() => decodeWsFrame("{}")).toThrow(ProtocolError);
    expect(() => decodeWsFrame('{"type":123}')).toThrow(ProtocolError);
  });

  it("completes hello/welcome handshake and sends typed order/trigger commands", async () => {
    const client = new WsClient({
      url: "wss://example.test/ws",
      token: "my-ed25519-token",
      WebSocketImpl: MockWebSocket as unknown as typeof globalThis.WebSocket,
    });

    const connectPromise = client.connect();
    const sock = MockWebSocket.lastInstance;
    expect(sock).toBeDefined();
    if (sock === undefined) {
      return;
    }

    sock.triggerOpen();
    expect(sock.sent).toHaveLength(1);
    expect(JSON.parse(sock.sent[0] ?? "{}")).toEqual({
      type: "hello",
      protocol: 1,
      token: "my-ed25519-token",
    });

    sock.triggerServerJson({
      type: "welcome",
      feed: 1,
      protocol: 1,
      heartbeatMs: 5000,
      cashDecimals: 6,
      xyzQuantum: "0.001",
    });

    const welcome = await connectPromise;
    expect(welcome.cashDecimals).toBe(6);
    expect(welcome.xyzQuantum).toBe("0.001");

    client.subscribe(1, "instruments", [1, 2]);
    client.subscribe(2, "reference");
    client.unsubscribe(3, "all");
    client.openSession(4, "on");
    client.newOrder({
      reqId: 10n,
      clOrdId: 1001n,
      instrument: 1,
      side: "buy",
      qty: 5n,
      ordType: "limit",
      price: 10500n,
      tif: "gtc",
    });
    client.cancelOrder({ reqId: 11n, by: "clOrdId", orderId: 0n, clOrdId: 1001n });
    client.replaceOrder({
      reqId: 12n,
      by: "orderId",
      orderId: 9001n,
      clOrdId: 0n,
      price: 10600n,
      qty: 3n,
    });
    client.reportReplayRequest(13n, 1n);
    client.placeTrigger({
      reqId: 14n,
      clOrdId: 2001n,
      instrument: 1,
      side: "sell",
      qty: 2n,
      source: "mark",
      op: "atOrBelow",
      level: 9900n,
      ordType: "limit",
      price: 9850n,
      tif: "gtc",
      reduceOnly: true,
      oco: 0n,
    });
    client.cancelTrigger(15n, 2001n);
    client.closeSession();

    const sentFrames = sock.sent.slice(1).map((s) => JSON.parse(s) as Record<string, unknown>);
    expect(sentFrames[0]).toEqual({
      type: "subscribe",
      id: 1,
      scope: "instruments",
      instruments: [1, 2],
    });
    expect(sentFrames[1]).toEqual({ type: "subscribe", id: 2, scope: "reference" });
    expect("instruments" in (sentFrames[1] ?? {})).toBe(false);
    expect(sentFrames[2]).toEqual({ type: "unsubscribe", id: 3, scope: "all" });
    expect(sentFrames[3]).toEqual({ type: "openSession", id: 4, cod: "on" });
    expect(sentFrames[4]).toEqual({
      type: "newOrder",
      reqId: "10",
      clOrdId: "1001",
      instrument: 1,
      side: "buy",
      qty: "5",
      ordType: "limit",
      price: "10500",
      tif: "gtc",
    });
    expect(sentFrames[8]).toEqual({
      type: "placeTrigger",
      reqId: "14",
      clOrdId: "2001",
      instrument: 1,
      side: "sell",
      qty: "2",
      source: "mark",
      op: "atOrBelow",
      level: "9900",
      ordType: "limit",
      price: "9850",
      tif: "gtc",
      reduceOnly: true,
      oco: "0",
    });

    // Verify async iterable delivers subsequent messages and ends on close
    sock.triggerServerJson({ type: "heartbeat", feedSeq: "42", releaseT: "1000" });
    const iter = client.messages();
    const first = await iter.next();
    expect(first.done).toBe(false);
    if (!first.done) {
      expect(first.value.type).toBe("welcome");
    }
    const second = await iter.next();
    expect(second.done).toBe(false);
    if (!second.done) {
      expect(second.value.type).toBe("heartbeat");
    }

    await client.close();
    const ended = await iter.next();
    expect(ended.done).toBe(true);
  });

  it("decodes live accountSnapshot wire shape", () => {
    const frame = decodeWsFrame(
      JSON.stringify({
        type: "accountSnapshot",
        id: 4,
        seq: "1006544",
        t: "1799104962650499892",
        orders: [],
        positions: [],
        collateral: {
          seq: "1321578",
          t: "1799105241000000000",
          cash: "10000000000000",
          xyz: "100000",
          equity: "10100394766000",
          collateral: "10000000000000",
          im: "0",
          mm: "0",
        },
      }),
    );
    expect(frame.type).toBe("accountSnapshot");
    if (frame.type === "accountSnapshot") {
      expect(frame.id).toBe(4);
      expect(frame.seq).toBe("1006544");
      expect(frame.collateral?.cash).toBe("10000000000000");
    }
  });

  it("sends postOnly/reduceOnly on newOrder only when true and supports massCancel + v1.1.4 server frames", async () => {
    const client = new WsClient({
      url: "wss://example.test/ws",
      token: "tok",
      WebSocketImpl: MockWebSocket as unknown as typeof globalThis.WebSocket,
    });
    const connectPromise = client.connect();
    const sock = MockWebSocket.lastInstance;
    expect(sock).toBeDefined();
    if (sock === undefined) {
      return;
    }
    sock.triggerOpen();
    sock.triggerServerJson({
      type: "welcome",
      feed: 1,
      protocol: 1,
      heartbeatMs: 5000,
      cashDecimals: 6,
      xyzQuantum: "0.001",
    });
    await connectPromise;

    client.newOrder({
      reqId: 1n,
      clOrdId: 101n,
      instrument: 1,
      side: "buy",
      qty: 5n,
      ordType: "limit",
      price: 10000n,
      tif: "gtc",
      postOnly: false,
      reduceOnly: false,
    });
    client.newOrder({
      reqId: 2n,
      clOrdId: 102n,
      instrument: 1,
      side: "sell",
      qty: 5n,
      ordType: "limit",
      price: 10100n,
      tif: "gtc",
      postOnly: true,
      reduceOnly: true,
    });
    client.massCancel({ reqId: 3n, instrument: 1, side: "buy", triggers: true });
    client.massCancel({ reqId: 4n });

    const sent = sock.sent.slice(1).map((s) => JSON.parse(s) as Record<string, unknown>);
    expect("postOnly" in (sent[0] ?? {})).toBe(false);
    expect("reduceOnly" in (sent[0] ?? {})).toBe(false);
    expect(sent[1]).toEqual({
      type: "newOrder",
      reqId: "2",
      clOrdId: "102",
      instrument: 1,
      side: "sell",
      qty: "5",
      ordType: "limit",
      price: "10100",
      tif: "gtc",
      postOnly: true,
      reduceOnly: true,
    });
    expect(sent[2]).toEqual({
      type: "massCancel",
      reqId: "3",
      instrument: 1,
      side: "buy",
      triggers: true,
    });
    expect(sent[3]).toEqual({
      type: "massCancel",
      reqId: "4",
    });

    const report = decodeWsFrame(
      JSON.stringify({
        type: "massCancelReport",
        acctSeq: "20",
        seq: "100",
        index: 0,
        t: "1700000000",
        session: 4,
        replayed: false,
        reqRef: "3",
        reqSession: 4,
        instrument: 1,
        side: "buy",
        triggers: true,
        orders: 2,
        triggersCancelled: 1,
      }),
    );
    expect(report.type).toBe("massCancelReport");
    if (report.type === "massCancelReport") {
      expect(report.orders).toBe(2);
      expect(report.triggersCancelled).toBe(1);
    }

    const rejected = decodeWsFrame(
      JSON.stringify({
        type: "massCancelRejected",
        acctSeq: "21",
        seq: "101",
        index: 0,
        t: "1700000001",
        session: 4,
        replayed: false,
        reqRef: "4",
        reqSession: 4,
        instrument: null,
        side: null,
        triggers: false,
        reason: "NotAuthorized",
      }),
    );
    expect(rejected.type).toBe("massCancelRejected");
    if (rejected.type === "massCancelRejected") {
      expect(rejected.reason).toBe("NotAuthorized");
    }

    const done = decodeWsFrame(
      JSON.stringify({
        type: "orderDone",
        acctSeq: "22",
        seq: "102",
        index: 0,
        t: "1700000002",
        session: 4,
        replayed: false,
        orderId: "9001",
        clOrdId: "102",
        instrument: 1,
        side: "sell",
        cumQty: "0",
        cumCash: "0",
        leaves: "0",
        status: "cancelled",
        terminal: "cancelled",
        cancelReason: "reduceOnly",
      }),
    );
    expect(done.type).toBe("orderDone");
    if (done.type === "orderDone") {
      expect(done.cancelReason).toBe("reduceOnly");
    }

    await client.close();
  });

  it("decodes v1.2.1 collateral and accountSnapshot.collateral positions", () => {
    const wsPosition = {
      positionId: "acc42:inst1",
      instrument: 1,
      lots: "10",
      basis: "1000000",
      realised: "0",
      fees: "-500",
      funding: "120",
      entryPrice: "100.00",
      mark: "101.00",
      upnl: "10000",
    };

    const collateralFrame = decodeWsFrame(
      JSON.stringify({
        type: "collateral",
        cash: "10000000",
        xyz: "500",
        positions: [wsPosition],
      }),
    );
    expect(collateralFrame.type).toBe("collateral");
    if (collateralFrame.type === "collateral") {
      expect(collateralFrame.positions).toHaveLength(1);
      expect(collateralFrame.positions?.[0]?.positionId).toBe("acc42:inst1");
      expect(collateralFrame.positions?.[0]?.im).toBeUndefined();
      expect(collateralFrame.positions?.[0]?.mm).toBeUndefined();
      expect(collateralFrame.positions?.[0]?.greeks).toBeUndefined();
    }

    const snapFrame = decodeWsFrame(
      JSON.stringify({
        type: "accountSnapshot",
        seq: "2000",
        t: "1800000000000000000",
        orders: [],
        positions: [],
        collateral: {
          seq: "2000",
          t: "1800000000000000000",
          cash: "10000000",
          positions: [wsPosition],
        },
      }),
    );
    expect(snapFrame.type).toBe("accountSnapshot");
    if (snapFrame.type === "accountSnapshot") {
      expect(snapFrame.collateral?.positions).toHaveLength(1);
      expect(snapFrame.collateral?.positions?.[0]?.lots).toBe("10");
    }
  });

  it("decodes v1.2.12 expired/priceBand cancelReason and settled.atRunStart", () => {
    const expiredDone = decodeWsFrame(
      JSON.stringify({
        type: "orderDone",
        acctSeq: "30",
        seq: "110",
        index: 0,
        t: "1800000000",
        session: 4,
        replayed: false,
        orderId: "9101",
        clOrdId: "201",
        instrument: 1,
        side: "buy",
        cumQty: "0",
        cumCash: "0",
        leaves: "0",
        status: "cancelled",
        terminal: "cancelled",
        cancelReason: "expired",
      }),
    );
    expect(expiredDone.type).toBe("orderDone");
    if (expiredDone.type === "orderDone") {
      expect(expiredDone.cancelReason).toBe("expired");
    }

    const bandDone = decodeWsFrame(
      JSON.stringify({
        type: "orderDone",
        acctSeq: "31",
        seq: "111",
        index: 0,
        t: "1800000001",
        session: 4,
        replayed: false,
        orderId: "9102",
        clOrdId: "202",
        instrument: 1,
        side: "sell",
        cumQty: "0",
        cumCash: "0",
        leaves: "0",
        status: "cancelled",
        terminal: "cancelled",
        cancelReason: "priceBand",
      }),
    );
    expect(bandDone.type).toBe("orderDone");
    if (bandDone.type === "orderDone") {
      expect(bandDone.cancelReason).toBe("priceBand");
    }

    const settledFrame = decodeWsFrame(
      JSON.stringify({
        type: "settled",
        instrument: 0,
        cash: "12500",
        atRunStart: "XYZ-20270107-1000-C",
      }),
    );
    expect(settledFrame.type).toBe("settled");
    if (settledFrame.type === "settled") {
      expect(settledFrame.atRunStart).toBe("XYZ-20270107-1000-C");
    }
  });

  it("supports v1.2.20 openSession takeover flag and sessionClosed takenOver reason", async () => {
    const client = new WsClient({
      url: "wss://example.test/ws",
      token: "tok",
      WebSocketImpl: MockWebSocket as unknown as typeof globalThis.WebSocket,
    });
    const connectPromise = client.connect();
    const sock = MockWebSocket.lastInstance;
    expect(sock).toBeDefined();
    if (sock === undefined) {
      return;
    }
    sock.triggerOpen();
    sock.triggerServerJson({
      type: "welcome",
      feed: 1,
      protocol: 1,
      heartbeatMs: 5000,
      cashDecimals: 6,
      xyzQuantum: "0.001",
    });
    await connectPromise;

    client.openSession(1);
    client.openSession(2, "on", false);
    client.openSession(3, "off", true);

    const sent = sock.sent.slice(1).map((s) => JSON.parse(s) as Record<string, unknown>);
    expect(sent[0]).toEqual({ type: "openSession", id: 1, cod: "accountDefault" });
    expect("takeover" in (sent[0] ?? {})).toBe(false);
    expect(sent[1]).toEqual({ type: "openSession", id: 2, cod: "on" });
    expect("takeover" in (sent[1] ?? {})).toBe(false);
    expect(sent[2]).toEqual({ type: "openSession", id: 3, cod: "off", takeover: true });

    const closedFrame = decodeWsFrame(
      JSON.stringify({
        type: "sessionClosed",
        acctSeq: "40",
        seq: "120",
        index: 0,
        t: "1800000005",
        session: 1,
        replayed: false,
        closeReason: "takenOver",
        cancelled: 0,
      }),
    );
    expect(closedFrame.type).toBe("sessionClosed");
    if (closedFrame.type === "sessionClosed") {
      expect(closedFrame.closeReason).toBe("takenOver");
      expect(closedFrame.cancelled).toBe(0);
    }

    await client.close();
  });

  it("decodes v1.2.37 collateral.closed (ClosedTotals) on collateral and accountSnapshot frames", () => {
    const closedFixture = {
      realised: "75000",
      fees: "-2500",
      funding: "400",
    };

    const collateralFrame = decodeWsFrame(
      JSON.stringify({
        type: "collateral",
        cash: "10050000",
        xyz: "500",
        closed: closedFixture,
      }),
    );
    expect(collateralFrame.type).toBe("collateral");
    if (collateralFrame.type === "collateral") {
      expect(collateralFrame.closed).toEqual(closedFixture);
    }

    const snapFrame = decodeWsFrame(
      JSON.stringify({
        type: "accountSnapshot",
        seq: "2100",
        t: "1800000050000000000",
        orders: [],
        positions: [],
        collateral: {
          seq: "2100",
          t: "1800000050000000000",
          cash: "10050000",
          closed: closedFixture,
        },
      }),
    );
    expect(snapFrame.type).toBe("accountSnapshot");
    if (snapFrame.type === "accountSnapshot") {
      expect(snapFrame.collateral?.closed).toEqual(closedFixture);
    }
  });

  it("rejects connect with SessionError on server error frame", async () => {
    const client = new WsClient({
      url: "wss://example.test/ws",
      token: "bad-token",
      WebSocketImpl: MockWebSocket as unknown as typeof globalThis.WebSocket,
    });
    const connectPromise = client.connect();
    const sock = MockWebSocket.lastInstance;
    expect(sock).toBeDefined();
    if (sock === undefined) {
      return;
    }
    sock.triggerOpen();
    sock.triggerServerJson({ type: "error", reason: "NotAuthorized" });
    await expect(connectPromise).rejects.toBeInstanceOf(SessionError);
  });

  it("closes and throws SlowConsumerError on next read and every later send when unread queue overflows", async () => {
    expect(DEFAULT_WS_MAX_QUEUE).toBe(4096);

    const maxQueueSize = 8;
    const client = new WsClient({
      url: "wss://example.test/ws",
      token: "tok",
      maxQueueSize,
      WebSocketImpl: MockWebSocket as unknown as typeof globalThis.WebSocket,
    });

    const errors: Error[] = [];
    client.onError((err) => {
      errors.push(err);
    });

    const connectPromise = client.connect();
    const sock = MockWebSocket.lastInstance;
    expect(sock).toBeDefined();
    if (sock === undefined) {
      return;
    }

    sock.triggerOpen();
    sock.triggerServerJson({
      type: "welcome",
      feed: 1,
      protocol: 1,
      heartbeatMs: 5000,
      cashDecimals: 6,
      xyzQuantum: "0.001",
    });
    await connectPromise;
    expect(client.isOpen).toBe(true);

    // Burst more messages than maxQueueSize without reading.
    for (let i = 1; i <= maxQueueSize + 4; i += 1) {
      sock.triggerServerJson({
        type: "heartbeat",
        feedSeq: String(i),
        releaseT: String(1000 + i),
      });
    }

    expect(client.isOpen).toBe(false);
    expect(sock.readyState).toBe(MockWebSocket.CLOSED);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(SlowConsumerError);
    expect(errors[0]).toBeInstanceOf(SessionError);

    const iter = client.messages();
    await expect(iter.next()).rejects.toBeInstanceOf(SlowConsumerError);

    expect(() => {
      client.newOrder({
        reqId: 1n,
        clOrdId: 101n,
        instrument: 1,
        side: "buy",
        qty: 5n,
        ordType: "limit",
        price: 10000n,
        tif: "gtc",
      });
    }).toThrow(SlowConsumerError);

    expect(() => {
      client.closeSession();
    }).toThrow(SlowConsumerError);
  });

  it("delivers all messages without closing when reading continuously past maxQueueSize", async () => {
    const maxQueueSize = 8;
    const totalMessages = maxQueueSize * 4;
    const client = new WsClient({
      url: "wss://example.test/ws",
      token: "tok",
      maxQueueSize,
      WebSocketImpl: MockWebSocket as unknown as typeof globalThis.WebSocket,
    });

    const connectPromise = client.connect();
    const sock = MockWebSocket.lastInstance;
    expect(sock).toBeDefined();
    if (sock === undefined) {
      return;
    }

    sock.triggerOpen();
    sock.triggerServerJson({
      type: "welcome",
      feed: 1,
      protocol: 1,
      heartbeatMs: 5000,
      cashDecimals: 6,
      xyzQuantum: "0.001",
    });
    await connectPromise;

    const iter = client.messages();
    const first = await iter.next();
    expect(first.done).toBe(false);
    if (!first.done) {
      expect(first.value.type).toBe("welcome");
    }

    const receivedSeqs: string[] = [];
    for (let i = 1; i <= totalMessages; i += 1) {
      const nextPromise = iter.next();
      sock.triggerServerJson({
        type: "heartbeat",
        feedSeq: String(i),
        releaseT: String(2000 + i),
      });
      const result = await nextPromise;
      expect(result.done).toBe(false);
      if (!result.done && result.value.type === "heartbeat") {
        receivedSeqs.push(result.value.feedSeq);
      }
    }

    expect(receivedSeqs).toHaveLength(totalMessages);
    expect(receivedSeqs[0]).toBe("1");
    expect(receivedSeqs[totalMessages - 1]).toBe(String(totalMessages));
    expect(client.isOpen).toBe(true);

    await client.close();
  });

  it("closes with HeartbeatTimeoutError on silent cut and fails subsequent reads and sends (#16)", async () => {
    const client = new WsClient({
      url: "wss://example.test/ws",
      token: "tok",
      WebSocketImpl: MockWebSocket as unknown as typeof globalThis.WebSocket,
    });

    const errors: Error[] = [];
    client.onError((err) => {
      errors.push(err);
    });

    const connectPromise = client.connect();
    const sock = MockWebSocket.lastInstance;
    expect(sock).toBeDefined();
    if (sock === undefined) {
      return;
    }

    sock.triggerOpen();
    sock.triggerServerJson({
      type: "welcome",
      feed: 1,
      protocol: 1,
      heartbeatMs: 25,
      cashDecimals: 6,
      xyzQuantum: "0.001",
    });
    await connectPromise;

    const iter = client.messages();
    const first = await iter.next();
    expect(first.done).toBe(false);

    // Server goes completely silent while keeping the socket open.
    // Limit is 3 * 25 = 75ms.
    await expect(iter.next()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof HeartbeatTimeoutError &&
        err instanceof SessionError &&
        err.protocol === "ws" &&
        err.timeoutMs === 75,
    );

    expect(client.isOpen).toBe(false);
    expect(errors.some((e) => e instanceof HeartbeatTimeoutError)).toBe(true);
    await expect(iter.next()).rejects.toThrow(HeartbeatTimeoutError);
    expect(() => {
      client.subscribe(1, "all");
    }).toThrow(HeartbeatTimeoutError);
  });

  it("stays alive when a quiet but healthy server sends periodic heartbeats (#16)", async () => {
    const client = new WsClient({
      url: "wss://example.test/ws",
      token: "tok",
      WebSocketImpl: MockWebSocket as unknown as typeof globalThis.WebSocket,
    });

    const connectPromise = client.connect();
    const sock = MockWebSocket.lastInstance;
    expect(sock).toBeDefined();
    if (sock === undefined) {
      return;
    }

    sock.triggerOpen();
    sock.triggerServerJson({
      type: "welcome",
      feed: 1,
      protocol: 1,
      heartbeatMs: 25,
      cashDecimals: 6,
      xyzQuantum: "0.001",
    });
    await connectPromise;

    const iter = client.messages();
    await iter.next(); // consume welcome

    try {
      // Send 4 heartbeats spaced 30ms apart (total 120ms > 75ms liveness limit)
      for (let i = 1; i <= 4; i += 1) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 30);
        });
        sock.triggerServerJson({ type: "heartbeat", feedSeq: String(i), releaseT: String(i) });
        const res = await iter.next();
        expect(res.done).toBe(false);
        if (!res.done) {
          expect(res.value.type).toBe("heartbeat");
        }
      }
      expect(client.isOpen).toBe(true);
      expect(() => {
        client.subscribe(1, "all");
      }).not.toThrow();
    } finally {
      await client.close();
    }
  });

  it("still transitions cleanly when ws.close throws inside internal abort paths (#19)", async () => {
    class ThrowingCloseWebSocket extends MockWebSocket {
      public override close(_code?: number, _reason?: string): void {
        throw new Error("simulated close failure");
      }
    }

    const slowClient = new WsClient({
      url: "wss://example.test/ws",
      token: "tok",
      maxQueueSize: 2,
      WebSocketImpl: ThrowingCloseWebSocket as unknown as typeof globalThis.WebSocket,
    });
    const slowConnect = slowClient.connect();
    const slowSock = MockWebSocket.lastInstance;
    expect(slowSock).toBeDefined();
    if (slowSock === undefined) {
      return;
    }
    slowSock.triggerOpen();
    slowSock.triggerServerJson({
      type: "welcome",
      feed: 1,
      protocol: 1,
      heartbeatMs: 5000,
      cashDecimals: 6,
      xyzQuantum: "0.001",
    });
    await slowConnect;

    expect(() => {
      for (let i = 1; i <= 4; i += 1) {
        slowSock.triggerServerJson({ type: "heartbeat", feedSeq: String(i), releaseT: String(i) });
      }
    }).not.toThrow();
    expect(slowClient.isOpen).toBe(false);
    await expect(slowClient.messages().next()).rejects.toBeInstanceOf(SlowConsumerError);
    expect(() => {
      slowClient.subscribe(1, "all");
    }).toThrow(SlowConsumerError);

    const silentClient = new WsClient({
      url: "wss://example.test/ws",
      token: "tok",
      WebSocketImpl: ThrowingCloseWebSocket as unknown as typeof globalThis.WebSocket,
    });
    const silentConnect = silentClient.connect();
    const silentSock = MockWebSocket.lastInstance;
    expect(silentSock).toBeDefined();
    if (silentSock === undefined) {
      return;
    }
    silentSock.triggerOpen();
    silentSock.triggerServerJson({
      type: "welcome",
      feed: 1,
      protocol: 1,
      heartbeatMs: 20,
      cashDecimals: 6,
      xyzQuantum: "0.001",
    });
    await silentConnect;

    const iter = silentClient.messages();
    await iter.next(); // consume welcome
    await expect(iter.next()).rejects.toBeInstanceOf(HeartbeatTimeoutError);
    expect(silentClient.isOpen).toBe(false);
    expect(() => {
      silentClient.subscribe(1, "all");
    }).toThrow(HeartbeatTimeoutError);
  });

  it("supports hedge mode setPositionMode, positionSide, and inbound hedge frames (#27)", async () => {
    const client = new WsClient({
      url: "wss://example.test/ws",
      token: "tok",
      WebSocketImpl: MockWebSocket as unknown as typeof globalThis.WebSocket,
    });
    const connectP = client.connect();
    const sock = MockWebSocket.lastInstance;
    expect(sock).toBeDefined();
    if (sock === undefined) {
      return;
    }
    sock.triggerOpen();
    sock.triggerServerJson({
      type: "welcome",
      protocol: 1,
      feed: 1,
      heartbeatMs: 5000,
      account: 42,
      runId: "run-1",
      cashDecimals: 6,
      xyzQuantum: "0.001",
    });
    await connectP;

    client.setPositionMode(10n, "hedge");
    client.newOrder({
      reqId: 11n,
      clOrdId: 1001n,
      instrument: 2,
      side: "buy",
      qty: 3n,
      ordType: "limit",
      price: 10000n,
      tif: "gtc",
      positionSide: "long",
    });
    client.placeTrigger({
      reqId: 12n,
      clOrdId: 1002n,
      instrument: 2,
      side: "sell",
      qty: 3n,
      source: "mark",
      op: "atOrBelow",
      level: 9500n,
      ordType: "market",
      price: 0n,
      tif: "",
      reduceOnly: true,
      oco: 0n,
      positionSide: "long",
    });

    const sentFrames = sock.sent.map((s) => JSON.parse(s) as Record<string, unknown>);
    expect(sentFrames[1]).toEqual({ type: "setPositionMode", reqId: "10", mode: "hedge" });
    expect(sentFrames[2]).toMatchObject({ type: "newOrder", reqId: "11", positionSide: "long" });
    expect(sentFrames[3]).toMatchObject({ type: "placeTrigger", reqId: "12", positionSide: "long" });

    const changed = decodeWsFrame(
      JSON.stringify({
        type: "positionModeChanged",
        acctSeq: "10",
        seq: "100",
        index: 0,
        t: "1800000000000000000",
        session: 0,
        replayed: false,
        reqRef: "10",
        reqSession: 7,
        mode: "hedge",
      }),
    );
    expect(changed.type).toBe("positionModeChanged");
    if (changed.type === "positionModeChanged") {
      expect(changed.mode).toBe("hedge");
      expect(changed.reqRef).toBe("10");
    }

    const rejected = decodeWsFrame(
      JSON.stringify({
        type: "positionModeRejected",
        acctSeq: "11",
        seq: "101",
        index: 0,
        t: "1800000000000000000",
        session: 7,
        replayed: false,
        reqRef: "11",
        reqSession: 7,
        reason: "OpenPosition",
      }),
    );
    expect(rejected.type).toBe("positionModeRejected");
    if (rejected.type === "positionModeRejected") {
      expect(rejected.reason).toBe("OpenPosition");
    }

    const snapshot = decodeWsFrame(
      JSON.stringify({
        type: "accountSnapshot",
        id: 1,
        seq: "102",
        t: "1800000000000000000",
        positionMode: "hedge",
        orders: [
          {
            orderId: "5001",
            clOrdId: "1001",
            session: 7,
            instrument: 2,
            side: "buy",
            positionSide: "long",
            price: "10000",
            leaves: "3",
            cumQty: "0",
            status: "new",
          },
        ],
        positions: [
          { positionId: "2:long", instrument: 2, positionSide: "long", lots: "3" },
          { positionId: "2:short", instrument: 2, positionSide: "short", lots: "-1" },
        ],
        collateral: null,
        liquidation: null,
      }),
    );
    expect(snapshot.type).toBe("accountSnapshot");
    if (snapshot.type === "accountSnapshot") {
      expect(snapshot.positionMode).toBe("hedge");
      expect(snapshot.orders[0]?.positionSide).toBe("long");
      expect(snapshot.positions).toHaveLength(2);
      expect(snapshot.positions[0]?.positionId).toBe("2:long");
      expect(snapshot.positions[1]?.positionSide).toBe("short");
    }

    await client.close();
  });
});

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeServerTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  }
  const header = Buffer.alloc(4);
  header[0] = 0x81;
  header[1] = 126;
  header.writeUInt16BE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

function encodeServerCloseFrame(code: number): Buffer {
  const frame = Buffer.alloc(4);
  frame[0] = 0x88;
  frame[1] = 2;
  frame.writeUInt16BE(code, 2);
  return frame;
}

interface ParsedClientFrame {
  readonly opcode: number;
  readonly payload: Buffer;
  readonly bytesConsumed: number;
}

function tryParseClientFrame(buf: Buffer): ParsedClientFrame | undefined {
  if (buf.length < 2) {
    return undefined;
  }
  const b0 = buf[0] ?? 0;
  const b1 = buf[1] ?? 0;
  const opcode = b0 & 0x0f;
  const masked = (b1 & 0x80) !== 0;
  let payloadLen = b1 & 0x7f;
  let offset = 2;

  if (payloadLen === 126) {
    if (buf.length < 4) {
      return undefined;
    }
    payloadLen = buf.readUInt16BE(2);
    offset = 4;
  } else if (payloadLen === 127) {
    if (buf.length < 10) {
      return undefined;
    }
    payloadLen = Number(buf.readBigUInt64BE(2));
    offset = 10;
  }

  const maskLen = masked ? 4 : 0;
  if (buf.length < offset + maskLen + payloadLen) {
    return undefined;
  }

  const payload = Buffer.alloc(payloadLen);
  if (masked) {
    const mask = buf.subarray(offset, offset + 4);
    const dataOffset = offset + 4;
    for (let i = 0; i < payloadLen; i += 1) {
      payload[i] = (buf[dataOffset + i] ?? 0) ^ (mask[i % 4] ?? 0);
    }
  } else {
    buf.copy(payload, 0, offset, offset + payloadLen);
  }

  return { opcode, payload, bytesConsumed: offset + maskLen + payloadLen };
}

interface LocalWsTestServer {
  readonly url: string;
  readonly receivedCloseCodes: number[];
  close(): Promise<void>;
}

async function startLocalWsServer(
  onHello: (socket: Duplex) => void,
): Promise<LocalWsTestServer> {
  const sockets = new Set<Duplex>();
  const receivedCloseCodes: number[] = [];

  const server: Server = createServer();
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    sockets.add(socket);
    socket.on("close", () => {
      sockets.delete(socket);
    });
    socket.on("error", () => {
      // Ignore socket reset errors during test teardown.
    });

    const keyHeader = req.headers["sec-websocket-key"];
    const key = typeof keyHeader === "string" ? keyHeader : "";
    const accept = createHash("sha1")
      .update(key + WS_GUID)
      .digest("base64");

    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );

    let buffer: Buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
    let greeted = false;

    const processBuffer = (): void => {
      for (;;) {
        const frame = tryParseClientFrame(buffer);
        if (frame === undefined) {
          return;
        }
        buffer = buffer.subarray(frame.bytesConsumed);

        if (frame.opcode === 0x1 && !greeted) {
          const parsed = JSON.parse(frame.payload.toString("utf8")) as { readonly type?: string };
          if (parsed.type === "hello") {
            greeted = true;
            onHello(socket);
          }
        } else if (frame.opcode === 0x8) {
          const code = frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 1005;
          receivedCloseCodes.push(code);
          if (!socket.destroyed) {
            socket.write(encodeServerCloseFrame(code));
            socket.end();
          }
        }
      }
    };

    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      processBuffer();
    });
    if (buffer.length > 0) {
      processBuffer();
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  if (addr === null || typeof addr === "string") {
    throw new Error("expected tcp address for local ws test server");
  }

  return {
    url: `ws://127.0.0.1:${addr.port}/ws`,
    receivedCloseCodes,
    close: async (): Promise<void> => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}

describe("WsClient with Node native WebSocket (#19)", () => {
  it("closes cleanly with SlowConsumerError without crashing Node when server floods beyond maxQueueSize", async () => {
    const maxQueueSize = 8;
    const server = await startLocalWsServer((socket) => {
      socket.write(
        encodeServerTextFrame(
          JSON.stringify({
            type: "welcome",
            feed: 1,
            protocol: 1,
            heartbeatMs: 5000,
            cashDecimals: 6,
            xyzQuantum: "0.001",
          }),
        ),
      );
      for (let i = 1; i <= maxQueueSize + 16; i += 1) {
        socket.write(
          encodeServerTextFrame(
            JSON.stringify({
              type: "heartbeat",
              feedSeq: String(i),
              releaseT: String(1000 + i),
            }),
          ),
        );
      }
    });

    const uncaught: unknown[] = [];
    const onUncaught = (err: unknown): void => {
      uncaught.push(err);
    };
    process.on("uncaughtException", onUncaught);

    try {
      const client = new WsClient({
        url: server.url,
        token: "tok",
        maxQueueSize,
      });

      const errors: Error[] = [];
      let resolveSlowError: (() => void) | undefined;
      const slowErrorSeen = new Promise<void>((resolve) => {
        resolveSlowError = resolve;
      });
      client.onError((err) => {
        errors.push(err);
        if (err instanceof SlowConsumerError) {
          resolveSlowError?.();
        }
      });

      await client.connect();
      await slowErrorSeen;

      expect(uncaught).toHaveLength(0);
      expect(client.isOpen).toBe(false);
      expect(errors.some((e) => e instanceof SlowConsumerError)).toBe(true);

      const iter = client.messages();
      await expect(iter.next()).rejects.toBeInstanceOf(SlowConsumerError);
      expect(() => {
        client.subscribe(1, "all");
      }).toThrow(SlowConsumerError);

      // Give the close frame a brief moment to arrive at the local server.
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 25);
      });
      expect(server.receivedCloseCodes).toContain(WS_CLOSE_SLOW_CONSUMER);
    } finally {
      process.off("uncaughtException", onUncaught);
      await server.close();
    }
  });

  it("closes cleanly with HeartbeatTimeoutError without crashing Node on a silent network cut", async () => {
    const server = await startLocalWsServer((socket) => {
      socket.write(
        encodeServerTextFrame(
          JSON.stringify({
            type: "welcome",
            feed: 1,
            protocol: 1,
            heartbeatMs: 30,
            cashDecimals: 6,
            xyzQuantum: "0.001",
          }),
        ),
      );
      // Stay completely silent after welcome.
    });

    const uncaught: unknown[] = [];
    const onUncaught = (err: unknown): void => {
      uncaught.push(err);
    };
    process.on("uncaughtException", onUncaught);

    try {
      const client = new WsClient({
        url: server.url,
        token: "tok",
      });

      const errors: Error[] = [];
      client.onError((err) => {
        errors.push(err);
      });

      await client.connect();
      const iter = client.messages();
      const first = await iter.next();
      expect(first.done).toBe(false);
      if (!first.done) {
        expect(first.value.type).toBe("welcome");
      }

      // Limit is 3 * 30 = 90 ms.
      await expect(iter.next()).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof HeartbeatTimeoutError &&
          err instanceof SessionError &&
          err.protocol === "ws" &&
          err.timeoutMs === 90,
      );

      expect(uncaught).toHaveLength(0);
      expect(client.isOpen).toBe(false);
      expect(errors.some((e) => e instanceof HeartbeatTimeoutError)).toBe(true);

      await expect(iter.next()).rejects.toBeInstanceOf(HeartbeatTimeoutError);
      expect(() => {
        client.subscribe(1, "all");
      }).toThrow(HeartbeatTimeoutError);

      await new Promise<void>((resolve) => {
        setTimeout(resolve, 25);
      });
      expect(server.receivedCloseCodes).toContain(WS_CLOSE_HEARTBEAT_TIMEOUT);
    } finally {
      process.off("uncaughtException", onUncaught);
      await server.close();
    }
  });

  it("supports v1.2.80 subscribe greeks flag (omitted unless true) and golden greeks frames (#29)", async () => {
    const client = new WsClient({
      url: "wss://example.test/ws",
      token: "tok",
      WebSocketImpl: MockWebSocket as unknown as typeof globalThis.WebSocket,
    });
    const connectPromise = client.connect();
    const sock = MockWebSocket.lastInstance;
    expect(sock).toBeDefined();
    if (sock === undefined) {
      return;
    }
    sock.triggerOpen();
    sock.triggerServerJson({
      type: "welcome",
      feed: 1,
      protocol: 1,
      heartbeatMs: 5000,
      cashDecimals: 6,
      xyzQuantum: "0.001",
    });
    await connectPromise;

    // Golden vector: subscribe_account_greeks
    client.subscribe(2, "account", { greeks: true });
    // Option on for market data scopes
    client.subscribe(3, "instruments", [42], { greeks: true });
    client.subscribe(4, "all", { greeks: true });
    // Option omitted or false MUST omit "greeks" on the wire
    client.subscribe(5, "account");
    client.subscribe(6, "account", { greeks: false });
    client.subscribe(7, "instruments", [42]);
    client.subscribe(8, "instruments", [42], { greeks: false });
    client.subscribe(9, "all");
    client.subscribe(10, "all", { greeks: false });

    const sent = sock.sent.slice(1).map((s) => JSON.parse(s) as Record<string, unknown>);
    expect(sent[0]).toEqual({ type: "subscribe", id: 2, scope: "account", greeks: true });
    expect(sent[1]).toEqual({
      type: "subscribe",
      id: 3,
      scope: "instruments",
      instruments: [42],
      greeks: true,
    });
    expect(sent[2]).toEqual({ type: "subscribe", id: 4, scope: "all", greeks: true });

    expect(sent[3]).toEqual({ type: "subscribe", id: 5, scope: "account" });
    expect("greeks" in (sent[3] ?? {})).toBe(false);
    expect(sent[4]).toEqual({ type: "subscribe", id: 6, scope: "account" });
    expect("greeks" in (sent[4] ?? {})).toBe(false);
    expect(sent[5]).toEqual({ type: "subscribe", id: 7, scope: "instruments", instruments: [42] });
    expect("greeks" in (sent[5] ?? {})).toBe(false);
    expect(sent[6]).toEqual({ type: "subscribe", id: 8, scope: "instruments", instruments: [42] });
    expect("greeks" in (sent[6] ?? {})).toBe(false);
    expect(sent[7]).toEqual({ type: "subscribe", id: 9, scope: "all" });
    expect("greeks" in (sent[7] ?? {})).toBe(false);
    expect(sent[8]).toEqual({ type: "subscribe", id: 10, scope: "all" });
    expect("greeks" in (sent[8] ?? {})).toBe(false);

    // Golden vector: mark_with_greeks
    const markWithGreeks = decodeWsFrame(
      JSON.stringify({
        feedSeq: "10",
        releaseT: "10000",
        type: "mark",
        instrument: 42,
        instSeq: "10",
        eventT: "8",
        value: "15.96",
        openInterest: "7",
        greeks: {
          forward: "100",
          iv: "0.80000000001",
          delta: "0.579259709439",
          gamma: "0.009776067349",
          vega: "0.195521346988",
          theta: "-0.085707987721",
        },
      }),
    );
    expect(markWithGreeks.type).toBe("mark");
    if (markWithGreeks.type === "mark") {
      expect(markWithGreeks.greeks).toEqual({
        forward: "100",
        iv: "0.80000000001",
        delta: "0.579259709439",
        gamma: "0.009776067349",
        vega: "0.195521346988",
        theta: "-0.085707987721",
      });
    }

    // Golden vector: mark_with_intrinsic_greeks (no iv)
    const markIntrinsic = decodeWsFrame(
      JSON.stringify({
        feedSeq: "10",
        releaseT: "10000",
        type: "mark",
        instrument: 42,
        instSeq: "10",
        eventT: "8",
        value: "0",
        openInterest: "7",
        greeks: {
          forward: "100",
          delta: "0",
          gamma: "0",
          vega: "0",
          theta: "0",
        },
      }),
    );
    expect(markIntrinsic.type).toBe("mark");
    if (markIntrinsic.type === "mark") {
      expect(markIntrinsic.greeks).toEqual({
        forward: "100",
        delta: "0",
        gamma: "0",
        vega: "0",
        theta: "0",
      });
      expect(markIntrinsic.greeks?.iv).toBeUndefined();
    }

    // Mark without greeks
    const markPlain = decodeWsFrame(
      JSON.stringify({
        feedSeq: "10",
        releaseT: "10000",
        type: "mark",
        instrument: 42,
        instSeq: "10",
        eventT: "8",
        value: "1500.123400",
      }),
    );
    expect(markPlain.type).toBe("mark");
    if (markPlain.type === "mark") {
      expect(markPlain.greeks).toBeUndefined();
    }

    // Golden vector: collateral_with_greeks
    const collateralPayload = {
      type: "collateral",
      seq: "130",
      t: "1806048000000000000",
      cash: "1000000",
      xyz: "0",
      equity: "1000500",
      collateral: "1000500",
      im: "0",
      mm: "0",
      positions: [
        {
          positionId: "9",
          instrument: 9,
          lots: "30",
          basis: "45000000",
          entryPrice: "15",
          mark: "15.96",
          upnl: "2880000",
          realised: "0",
          fees: "3000",
          funding: "0",
          greeks: {
            forward: "100",
            iv: "0.8",
            unit: {
              delta: "0.579259709439",
              gamma: "0.009776067349",
              vega: "0.195521346988",
              theta: "-0.085707987721",
            },
            position: {
              delta: "1.737779128317",
              gamma: "0.029328202047",
              vega: "0.586564040964",
              theta: "-0.257123963163",
            },
          },
        },
      ],
      closed: {
        realised: "0",
        fees: "0",
        funding: "0",
      },
      greeks: [
        {
          underlying: "XYZ",
          delta: "1.737779128317",
          gamma: "0.029328202047",
          vega: "0.586564040964",
          theta: "-0.257123963163",
        },
      ],
    };

    const collateralWithGreeks = decodeWsFrame(JSON.stringify(collateralPayload));
    expect(collateralWithGreeks.type).toBe("collateral");
    if (collateralWithGreeks.type === "collateral") {
      expect(collateralWithGreeks.positions?.[0]?.greeks?.iv).toBe("0.8");
      expect(collateralWithGreeks.positions?.[0]?.greeks?.unit.delta).toBe("0.579259709439");
      expect(collateralWithGreeks.positions?.[0]?.greeks?.position.theta).toBe("-0.257123963163");
      expect(collateralWithGreeks.greeks).toEqual([
        {
          underlying: "XYZ",
          delta: "1.737779128317",
          gamma: "0.029328202047",
          vega: "0.586564040964",
          theta: "-0.257123963163",
        },
      ]);
    }

    // AccountSnapshot.collateral with greeks
    const collateralSnap = {
      seq: collateralPayload.seq,
      t: collateralPayload.t,
      cash: collateralPayload.cash,
      xyz: collateralPayload.xyz,
      equity: collateralPayload.equity,
      collateral: collateralPayload.collateral,
      im: collateralPayload.im,
      mm: collateralPayload.mm,
      positions: collateralPayload.positions,
      closed: collateralPayload.closed,
      greeks: collateralPayload.greeks,
    };
    const accountSnapWithGreeks = decodeWsFrame(
      JSON.stringify({
        type: "accountSnapshot",
        id: 2,
        seq: "130",
        t: "1806048000000000000",
        orders: [],
        positions: [{ positionId: "9", instrument: 9, lots: "30" }],
        collateral: collateralSnap,
        liquidation: null,
      }),
    );
    expect(accountSnapWithGreeks.type).toBe("accountSnapshot");
    if (accountSnapWithGreeks.type === "accountSnapshot") {
      expect(accountSnapWithGreeks.collateral?.positions?.[0]?.greeks?.forward).toBe("100");
      expect(accountSnapWithGreeks.collateral?.greeks?.[0]?.underlying).toBe("XYZ");
    }

    await client.close();
  });

  it("supports v1.2.83 iceberg golden vectors and subscribe orders flag (#31)", async () => {
    const client = new WsClient({
      url: "wss://example.test/ws",
      token: "tok",
      WebSocketImpl: MockWebSocket as unknown as typeof globalThis.WebSocket,
    });

    const connectPromise = client.connect();
    const sock = MockWebSocket.lastInstance;
    expect(sock).toBeDefined();
    if (sock === undefined) {
      return;
    }
    sock.triggerOpen();
    sock.triggerServerJson({
      type: "welcome",
      protocol: 1,
      feed: 1,
      heartbeatMs: 5000,
      account: 7,
      runId: "run-1",
      cashDecimals: 6,
      xyzQuantum: "0.001",
    });
    await connectPromise;
    sock.sent.length = 0;

    // 1. Golden vector: new_order_iceberg (frontend/test/vectors/ws-orders.json)
    client.newOrder({
      reqId: 13n,
      clOrdId: 13n,
      instrument: 42,
      side: "buy",
      qty: 10n,
      ordType: "limit",
      price: 3001n,
      tif: "gtc",
      displayQty: 2n,
    });
    expect(JSON.parse(sock.sent[0] ?? "{}")).toEqual({
      type: "newOrder",
      reqId: "13",
      clOrdId: "13",
      instrument: 42,
      side: "buy",
      qty: "10",
      ordType: "limit",
      price: "3001",
      tif: "gtc",
      displayQty: "2",
    });

    // Plain newOrder omits displayQty
    client.newOrder({
      reqId: 14n,
      clOrdId: 14n,
      instrument: 42,
      side: "buy",
      qty: 10n,
      ordType: "limit",
      price: 3001n,
      tif: "gtc",
    });
    expect(JSON.parse(sock.sent[1] ?? "{}")).not.toHaveProperty("displayQty");

    // 2. Subscribe orders flag: omitted unless orders === true
    client.subscribe(1, "instruments", [42]);
    client.subscribe(2, "instruments", [42], { orders: false });
    client.subscribe(3, "instruments", [42], { orders: true });
    client.subscribe(4, "all", { orders: true, greeks: true });
    expect(JSON.parse(sock.sent[2] ?? "{}")).toEqual({
      type: "subscribe",
      id: 1,
      scope: "instruments",
      instruments: [42],
    });
    expect(JSON.parse(sock.sent[3] ?? "{}")).toEqual({
      type: "subscribe",
      id: 2,
      scope: "instruments",
      instruments: [42],
    });
    expect(JSON.parse(sock.sent[4] ?? "{}")).toEqual({
      type: "subscribe",
      id: 3,
      scope: "instruments",
      instruments: [42],
      orders: true,
    });
    expect(JSON.parse(sock.sent[5] ?? "{}")).toEqual({
      type: "subscribe",
      id: 4,
      scope: "all",
      greeks: true,
      orders: true,
    });

    // 3. Golden vector: open_order_iceberg
    const openOrderIceberg = decodeWsFrame(
      JSON.stringify({
        type: "openOrder",
        seq: "121",
        t: "1806048000000000000",
        orderId: "5001",
        clOrdId: "12",
        session: 2,
        instrument: 42,
        side: "buy",
        displayQty: "2",
        price: "3001",
        leaves: "6",
        cumQty: "4",
        status: "partiallyFilled",
      }),
    );
    expect(openOrderIceberg.type).toBe("openOrder");
    if (openOrderIceberg.type === "openOrder") {
      expect(openOrderIceberg.displayQty).toBe("2");
      expect(openOrderIceberg.orderId).toBe("5001");
    }

    // 4. orderAccepted with displayQty and bookDelta with LevelOrder[]
    const accepted = decodeWsFrame(
      JSON.stringify({
        type: "orderAccepted",
        acctSeq: "10",
        seq: "121",
        index: 0,
        t: "1806048000000000000",
        session: 2,
        replayed: false,
        orderId: "5001",
        clOrdId: "13",
        instrument: 42,
        side: "buy",
        cumQty: "0",
        cumCash: "0",
        leaves: "10",
        status: "new",
        reqRef: "13",
        reqSession: 2,
        limit: "3001",
        displayQty: "2",
      }),
    );
    expect(accepted.type).toBe("orderAccepted");
    if (accepted.type === "orderAccepted") {
      expect(accepted.displayQty).toBe("2");
    }

    const delta = decodeWsFrame(
      JSON.stringify({
        type: "bookDelta",
        feedSeq: "101",
        releaseT: "1806048000000000000",
        instrument: 42,
        instSeq: "8",
        levels: [
          {
            side: "bid",
            price: "3001",
            qty: "5",
            orders: [
              { orderId: "5001", qty: "2" },
              { orderId: "5002", qty: "3" },
            ],
          },
        ],
      }),
    );
    expect(delta.type).toBe("bookDelta");
    if (delta.type === "bookDelta") {
      expect(delta.levels[0]?.orders).toEqual([
        { orderId: "5001", qty: "2" },
        { orderId: "5002", qty: "3" },
      ]);
    }

    await client.close();
  });
});
