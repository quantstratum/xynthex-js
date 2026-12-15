// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import {
  MAX_WS_CLIENT_FRAME_BYTES,
  ProtocolError,
  SessionError,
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
});
