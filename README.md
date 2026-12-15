<!-- SPDX-License-Identifier: MIT -->

[![License](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D26.0.0-brightgreen.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue.svg)](./tsconfig.json)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-success.svg)](./package.json)
[![Live Venue](https://img.shields.io/badge/live-xynthex.quantstratum.com-brightgreen)](https://xynthex.quantstratum.com)

# xynthex-js

Zero-dependency TypeScript and JavaScript client library (`@quantstratum/xynthex`) for the [Xynthex](https://github.com/quantstratum/xynthex) multi-instrument exchange simulator and live trading laboratory.

Built for Node.js 26+ using native `fetch`, native `WebSocket`, `node:tls`, `node:crypto`, `DataView`, and `BigInt`, `xynthex-js` provides wire-accurate, strictly typed clients for all five Xynthex gateways with zero floating-point precision loss.

## Architecture

```mermaid
flowchart LR
    App["Trading Bot / App\n(@quantstratum/xynthex)"] --> REST["RestClient\n(native fetch)"]
    App --> WS["WsClient\n(native WebSocket)"]
    App --> FIX["FixClient\n(node:tls, FIX 4.4)"]
    App --> SBEOE["SbeOeClient\n(node:tls, FIXP + SOFH)"]
    App --> SBEMD["SbeMdClient\n(node:tls, 4B LE)"]

    REST -->|"HTTPS :443 /api/v1/*"| Venue["Xynthex Exchange\nxynthex.quantstratum.com"]
    WS -->|"WSS :443 /ws"| Venue
    FIX -->|"TLS :9878"| Venue
    SBEOE -->|"TLS :9879"| Venue
    SBEMD -->|"TLS :9880"| Venue
```

## Supported Protocols

| Gateway | Client Class | Default Endpoint | Transport | Auth |
|---|---|---|---|---|
| **REST API** | `RestClient` | `https://xynthex.quantstratum.com/api/v1` | HTTPS (native `fetch`) | `Authorization: Bearer <token>` |
| **WebSocket** | `WsClient` | `wss://xynthex.quantstratum.com/ws` | WSS (native `WebSocket`) | `token` in `hello` frame |
| **FIX 4.4** | `FixClient` | `xynthex.quantstratum.com:9878` | FIX 4.4 over `node:tls` | `Username (553)` + `Password (554)` |
| **SBE Order Entry** | `SbeOeClient` | `xynthex.quantstratum.com:9879` | SBE 1.0 (Schema `22617` v3) + FIXP (`2748` v0), SOFH `0xEB50`, TLS | `Credentials (100)` in FIXP Negotiate & Establish |
| **SBE Market Data** | `SbeMdClient` | `xynthex.quantstratum.com:9880` | SBE 1.0 (Schema `22617` v3), 4-byte LE prefix, TLS | `token` in `MdLogon (1)` |

## Installation

Requires **Node.js >= 26.0.0** (ESM only, zero runtime dependencies).

```sh
npm install @quantstratum/xynthex
```

## Quick Start

### REST API

```ts
import { RestClient } from "@quantstratum/xynthex";

const rest = new RestClient({
  baseUrl: "https://xynthex.quantstratum.com",
  token: process.env["XYNTHEX_TOKEN"],
});

const status = await rest.status();
const { instruments } = await rest.instruments("active");
const { book } = await rest.book(1);
```

### WebSocket

```ts
import { WsClient } from "@quantstratum/xynthex";

const ws = new WsClient({
  url: "wss://xynthex.quantstratum.com/ws",
  token: process.env["XYNTHEX_TOKEN"] ?? "",
});

const welcome = await ws.connect();
ws.subscribe(1, "instruments", [1]);
ws.openSession(2, "on");

ws.newOrder({
  reqId: 1n,
  clOrdId: 1001n,
  instrument: 1,
  side: "buy",
  qty: 10n,
  ordType: "limit",
  price: 10000n,
  tif: "gtc",
});

for await (const msg of ws.messages()) {
  if (msg.type === "orderAccepted") {
    break;
  }
}
await ws.close();
```

### FIX 4.4

```ts
import { FixClient } from "@quantstratum/xynthex";

const fix = new FixClient({
  host: "xynthex.quantstratum.com",
  port: 9878,
  accountId: 42,
  token: process.env["XYNTHEX_TOKEN"] ?? "",
});

await fix.connect();
await fix.logon({ heartBtInt: 30, cancelOnDisconnect: true });
fix.newOrderSingle({
  clOrdId: 1001n,
  symbol: "XYZ-USDC",
  side: "1",
  orderQty: 10n,
  ordType: "2",
  price: "100.00",
  timeInForce: "1",
});
await fix.logout();
```

### SBE Order Entry (FIXP)

```ts
import { SbeOeClient, SbeSide, SbeOrdType, SbeTif } from "@quantstratum/xynthex";

const oe = new SbeOeClient({
  host: "xynthex.quantstratum.com",
  port: 9879,
  account: 42,
  secret: process.env["XYNTHEX_TOKEN"] ?? "",
  cod: 1,
});

await oe.connect();
oe.newOrder({
  clOrdId: 1001n,
  instrument: 1,
  side: SbeSide.Buy,
  qty: 10n,
  ordType: SbeOrdType.Limit,
  price: 10000n,
  tif: SbeTif.Gtc,
});
await oe.terminate();
```

### SBE Market Data

```ts
import { SbeMdClient, SbeScope } from "@quantstratum/xynthex";

const md = new SbeMdClient({
  host: "xynthex.quantstratum.com",
  port: 9880,
  token: process.env["XYNTHEX_TOKEN"] ?? "",
});

const ack = await md.connect();
md.subscribe(1, SbeScope.Instruments, [1]);

for await (const msg of md.messages()) {
  if (msg.kind === "bookSnapshot") {
    break;
  }
}
await md.close();
```

## Repository Layout

```text
xynthex-js/
├── src/
│   ├── index.ts          # Public barrel exports
│   ├── types.ts          # Exact wire types, enums, and ReasonCode (0..31)
│   ├── errors.ts         # Typed XynthexError hierarchy
│   ├── rest.ts           # Native fetch REST client (/api/v1/* + /auth/config)
│   ├── ws.ts             # Native WebSocket client (/ws)
│   ├── fix.ts            # FIX 4.4 encoder, decoder, and TLS client
│   └── sbe/
│       ├── index.ts      # SBE barrel exports
│       ├── codec.ts      # SOFH, 4B LE framing, SBE header, 128-bit & Dec128 codecs
│       ├── fixp.ts       # FIXP session schema 2748 v0 templates (1..18)
│       ├── md.ts         # SBE-MD schema 22617 v3 templates (1..24) & TLS client
│       └── oe.ts         # SBE-OE schema 22617 v3 templates (100..129) & FIXP TLS client
├── tests/                # Comprehensive Vitest unit and wire-fidelity suite
├── rules/
│   └── global_rules.md   # Engineering and code quality rules
├── Makefile              # lint, typecheck, build, test, and pre-push targets
├── package.json          # Zero-dependency ESM package configuration
├── tsconfig.json         # Strict TypeScript compiler configuration
└── eslint.config.mjs     # Strict type-checked ESLint configuration
```

## Building & Verification

```sh
make pre-push
```

`make pre-push` runs ESLint (`npm run lint`), TypeScript typechecking (`npm run typecheck`), ESM + declaration build (`npm run build`), and the Vitest suite (`npm test`).

## License

MIT; see [LICENSE](./LICENSE).

## Contact Information

- **Author:** Joaquín Béjar García
- **Email:** joaquin.bejar@quantstratum.com
- **Telegram:** `@joaquin_bejar`
- **Repository:** https://github.com/quantstratum/xynthex-js
- **Exchange:** https://xynthex.quantstratum.com
- **Web:** https://quantstratum.com
