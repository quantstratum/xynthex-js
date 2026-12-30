<!-- SPDX-License-Identifier: MIT -->

[![License](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)
[![npm](https://img.shields.io/npm/v/%40quantstratum%2Fxynthex)](https://www.npmjs.com/package/@quantstratum/xynthex)
[![Release](https://img.shields.io/github/v/release/quantstratum/xynthex-js)](https://github.com/quantstratum/xynthex-js/releases)
[![Xynthex Server](https://img.shields.io/badge/xynthex%20server-v1.2.83-purple)](https://github.com/quantstratum/xynthex/releases/tag/v1.2.83)
[![Node.js](https://img.shields.io/badge/node-26%2B-brightgreen.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue.svg)](./tsconfig.json)
[![Stars](https://img.shields.io/github/stars/quantstratum/xynthex-js.svg)](https://github.com/quantstratum/xynthex-js/stargazers)
[![Issues](https://img.shields.io/github/issues/quantstratum/xynthex-js.svg)](https://github.com/quantstratum/xynthex-js/issues)
[![PRs](https://img.shields.io/github/issues-pr/quantstratum/xynthex-js.svg)](https://github.com/quantstratum/xynthex-js/pulls)
[![Live Exchange](https://img.shields.io/badge/live-xynthex.quantstratum.com-brightgreen)](https://xynthex.quantstratum.com)

# xynthex-js

Official zero-dependency TypeScript and JavaScript client library (`@quantstratum/xynthex`) for the [Xynthex](https://github.com/quantstratum/xynthex) multi-instrument exchange simulator and live trading laboratory.

Built for Node.js 26+ using only platform-native primitives (`fetch`, `WebSocket`, `node:tls`, `node:crypto`, `DataView`, and `BigInt`), `@quantstratum/xynthex` provides wire-accurate, strictly typed clients for all five TLS gateways exposed by Xynthex without floating-point precision loss or third-party runtime dependencies.

## Server Compatibility

The target Xynthex server version is pinned in [`XYNTHEX_VERSION`](./XYNTHEX_VERSION) and exported as `XYNTHEX_SERVER_VERSION`.

| `@quantstratum/xynthex` | Xynthex Server | OpenAPI | SBE Schema | FIX 4.4 |
|---|---|---|---|---|
| `0.11.x` | `1.2.83` | `1.2.83` (25 trading + 11 auth paths) | `22617` v6 / FIXP `2748` v0 | `FIX.4.4` + `77`/`111`/`q`/`r`/`20021` |
| `0.10.x` | `1.2.80` | `1.2.80` (25 trading + 11 auth paths) | `22617` v5 / FIXP `2748` v0 | `FIX.4.4` + `77`/`q`/`r`/`20021` |
| `0.9.x` | `1.2.76` | `1.2.76` (25 trading + 11 auth paths) | `22617` v5 / FIXP `2748` v0 | `FIX.4.4` + `77`/`q`/`r`/`20021` |
| `0.8.x` | `1.2.62` | `1.2.62` (24 trading + 11 auth paths) | `22617` v4 / FIXP `2748` v0 | `FIX.4.4` + `q`/`r`/`20021` |
| `0.7.x` | `1.2.61` | `1.2.61` (24 trading + 11 auth paths) | `22617` v4 / FIXP `2748` v0 | `FIX.4.4` + `q`/`r`/`20021` |
| `0.6.x` | `1.2.37` | `1.2.37` (24 paths) | `22617` v4 / FIXP `2748` v0 | `FIX.4.4` + `q`/`r`/`20021` |
| `0.5.x` | `1.2.20` | `1.2.20` (24 paths) | `22617` v4 / FIXP `2748` v0 | `FIX.4.4` + `q`/`r`/`20021` |
| `0.4.x` | `1.2.12` | `1.2.12` (24 paths) | `22617` v4 / FIXP `2748` v0 | `FIX.4.4` + `q`/`r`/`20021` |
| `0.3.x` | `1.2.1` | `1.2.1` (23 paths) | `22617` v4 / FIXP `2748` v0 | `FIX.4.4` + `q`/`r`/`20021` |
| `0.2.x` | `1.1.4` | `1.1.4` (20 paths) | `22617` v4 / FIXP `2748` v0 | `FIX.4.4` + `q`/`r`/`20021` |
| `0.1.x` | `1.0.12` to `1.0.13` | `1.0.12` (14 paths) | `22617` v3 / FIXP `2748` v0 | `FIX.4.4` |

## Key Features

- **Account Management & Zero-Browser Bootstrap (`AuthClient` & `bootstrapGuest`)**:
  - Full coverage of `/auth/*` routes (`health`, `config`, `openapi`, `createGuest`, `logout`, `me`, `updateAccount`, `deposit`, `listApiKeys`, `createApiKey`, `revokeApiKey`, `gatewayToken`) with both in-memory `xynthex_session` cookie mode and `account`-scoped `Authorization: Bearer` API key mode.
  - Exact `bigint` deposit serialization (`0n..=10^15n`) without passing through JavaScript `number`, `Retry-After` parsing on `429`, resilient non-JSON `5xx` handling, and automatic secret redaction in `util.inspect` and `toString()`.
  - `bootstrapGuest()` chains guest creation, optional role/COD update, optional test fund deposit, and API key minting in one call, returning pre-wired `RestClient` and WS/FIX/SBE option presets.
- **Composite Trading Actions (`RestTrading`, `WsTrading`, & Pure Planners)**:
  - Protocol-agnostic `bigint` planners (`planClosePosition`, `planCloseAll`, `buildTpSlTickets`) plus full REST (`RestTrading`) and WebSocket (`WsTrading`) implementations for `closePosition`, `closeAllPositions`, `cancelAllOrders` (mass cancel own session + individual cancel for other sessions), `placeTpSl` (1 or 2 legs with shared `oco = firstClOrdId` and automatic rollback if leg 2 is refused), `replaceTriggers` (place new `reduceOnly: true` triggers first; cancel old only if all new are accepted), and opt-in `placeTriggersAgain`.
  - Respects venue wire rules: REST market orders and market child triggers omit `tif` and `price`, while WS market orders send `tif: "ioc"` and WS market child triggers send `tif: ""`.
- **All Five Xynthex TLS Gateways in One Package**:
  - **REST API (`RestClient`)**: Full access to `/auth/config` and every `/api/v1/*` route (exchange status with `HistoryStatus.accountDropped`, OpenAPI 3.1.0 spec, current run metadata, paginated run history (`runs()`), instruments with `runId`, reference snapshot, marks, funding, L2 books, trades, OHLCV candles, index bars, open orders, order placement by `instrument` or `symbol`, replace/cancel/mass-cancel, triggers, fills with optional `adl` and `runId` filtering, session lifecycle, account snapshot (`account()`, including `collateral.closed` (`ClosedTotals`), `previousRun`, and `settled[].atRunStart`), paginated/filtered positions with optional Greeks (`positions()`, `position()`), and account equity).
  - **WebSocket (`WsClient`)**: Real-time market data subscriptions (`instruments`, `all`, `reference`, `definitions`) and full order-entry session lifecycle (`openSession` with optional session `takeover`, `closeSession`, `newOrder` with optional `postOnly`/`reduceOnly`, `cancelOrder`, `replaceOrder`, `massCancel`, `reportReplayRequest`, `placeTrigger`, `cancelTrigger`), including `collateral.closed` (`ClosedTotals`) on `collateral` and `accountSnapshot` frames, `expired` and `priceBand` cancel reasons, `takenOver` session close reason, and `settled.atRunStart`, with async iteration and listener hooks.
  - **FIX 4.4 (`FixClient`)**: Complete tag-value encoder, streaming checksum-verified decoder, and TLS session client supporting `Logon (35=A)`, `Logout (35=5)`, `Heartbeat (35=0)`, `TestRequest (35=1)`, `NewOrderSingle (35=D)` (with `ExecInst (18)` for post-only/reduce-only, `MaxFloor (111)` for iceberg display quantity, and `OcoGroup (20021)`), `OrderCancelRequest (35=F)`, `OrderCancelReplaceRequest (35=G)`, `OrderMassCancelRequest (35=q)` / `OrderMassCancelReport (35=r)`, `SecurityListRequest (35=x)`, and `AccountReportRequest (35=U1)`.
  - **SBE Market Data (`SbeMdClient`)**: Binary SBE 1.0 (schema `22617` v6, backward-compatible with v5/v4) feed client with 4-byte little-endian framing covering all 25 market-data templates (`MdLogon`, `MdSubscribe` with optional `orders`, book snapshots/deltas, `BookOrders (25)`, trades, marks, funding, index, option forwards, fixings, settlements, and definitions).
  - **SBE Order Entry / FIXP (`SbeOeClient`)**: Low-latency binary order entry over SBE 1.0 (schema `22617` v6, backward-compatible with v5/v4, templates `100..130`, including `NewOrder.displayQty`, `OrderAccepted.displayQty`, `NewOrder.execInst` long/short leg bits, `PlaceTrigger.positionSide`, `MassCancel (107)`, and `MassCancelReport (130)`) wrapped in FIXP session framing (schema `2748` v0, templates `1..18`) and 6-byte big-endian SOFH (`0xEB50`).
  - **Local Order Book (`LocalBook`)**: Maintains price levels and per-level FIFO resting order queues across REST `BookSnapshot`, WebSocket `bookSnapshot`/`bookDelta`, and SBE-MD `BookSnapshot`/`BookDelta`/`BookOrders` (with multi-part assembly and `instSeq` ordering), exposing `findOrder(orderId)` for queue-position and lots-ahead lookup.
- **Zero Runtime Dependencies**:
  - Relies exclusively on Node.js 26+ built-in `fetch`, `WebSocket`, `node:tls`, `node:crypto`, `DataView`, and `BigInt`. No `ws`, `axios`, `undici`, or binary-codec packages to audit or bundle.
- **Exact Numeric & Financial Wire Fidelity**:
  - Preserves exact 64-bit and 128-bit integer units (`Ticks`, `Lots`, `CashQ`, `BaseQ`) and fixed-point decimals (`Dec128`, `DecimalString`) using `bigint` and decimal digit strings, avoiding IEEE-754 `number` rounding on prices, quantities, and ledger balances.
- **Strict TypeScript ESM + Declarations**:
  - Compiled with `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, and strict type-checked ESLint rules, shipping clean ESM modules and `.d.ts` declarations (`@quantstratum/xynthex` and `@quantstratum/xynthex/sbe`).
- **Unified S1 Reason Codes (`0..36`) & Typed Error Hierarchy**:
  - Exports the canonical `ReasonCode` map (`0..36`, including `PostOnlyWouldCross`, `ReduceOnlyWouldIncrease`, `UnknownPosition`, `PositionSide`, and `InvalidDisplayQty`), `reasonCodeName()` lookup, `positionModeRejectReason()` helper for 409 conflicts, and structured `XynthexError` subclasses (`ApiError` with optional `param`/`detail`/`text`/`subCode`/`retryAfter`, `AuthError` with `status` and `retryAfter`, `ProtocolError`, `SessionError`, `SlowConsumerError`, `HeartbeatTimeoutError`, `CodecError`).

## Architecture

```mermaid
flowchart LR
    App["Trading Bot / Application\n(@quantstratum/xynthex)"] --> REST["RestClient\n(native fetch)"]
    App --> WS["WsClient\n(native WebSocket)"]
    App --> FIX["FixClient\n(node:tls, FIX 4.4)"]
    App --> SBEMD["SbeMdClient\n(node:tls, SBE 22617 v6)"]
    App --> SBEOE["SbeOeClient\n(node:tls, FIXP 2748 + SOFH)"]

    REST -->|"HTTPS :443 /api/v1/* & /auth/config"| Venue["Xynthex Exchange\nxynthex.quantstratum.com"]
    WS -->|"WSS :443 /ws"| Venue
    FIX -->|"TLS :9878"| Venue
    SBEMD -->|"TLS :9880 (4B LE)"| Venue
    SBEOE -->|"TLS :9879 (SOFH 0xEB50)"| Venue
```

## Modules

| Module | Role | Key Exports |
|---|---|---|
| `src/types.ts` | Exact wire types, REST/WS frame unions, SBE wire enums, and S1 `ReasonCode` (`0..36`) | `BigIntInput`, `Dec128`, `ReasonCode`, `reasonCodeName`, `LevelOrder`, `BookQuery`, `PositionMode`, `PositionSide`, `PositionModeBody`, `positionSideToSbe`, `positionSideFromSbe`, `positionSideToFixEffect`, `positionSideFromFixEffect`, `EXEC_INST_LONG_LEG`, `EXEC_INST_SHORT_LEG`, `SbeTriggerRejectReason`, `RunsAnswer`, `AccountAnswer`, `PositionView`, `WsServerFrame` |
| `src/errors.ts` | Structured error hierarchy for HTTP, auth, framing, session, slow-consumer, heartbeat-timeout, and binary codec failures | `XynthexError`, `ApiError`, `AuthError`, `ProtocolError`, `SessionError`, `SlowConsumerError`, `HeartbeatTimeoutError`, `CodecError` |
| `src/auth.ts` | Native `fetch` account & API key client (`/auth/*`) and `bootstrapGuest` helper | `AuthClient`, `AuthClientOptions`, `bootstrapGuest`, `BootstrapGuestOptions`, `GuestSession`, `redactCreatedApiKey`, `redactGatewayToken` |
| `src/rest.ts` | Native `fetch` REST client for `/auth/config` and all `/api/v1/*` endpoints | `RestClient`, `RestClientOptions`, `DEFAULT_REST_BASE_URL` |
| `src/ws.ts` | Native `WebSocket` client, 64 KiB frame guard, bounded unread queue, handshake, and async iterator | `WsClient`, `WsClientOptions`, `WsSubscribeOptions`, `encodeWsFrame`, `decodeWsFrame`, `MAX_WS_CLIENT_FRAME_BYTES`, `DEFAULT_WS_MAX_QUEUE` |
| `src/book.ts` | Local order book with per-level FIFO order queue tracking across REST, WS, and SBE-MD | `LocalBook`, `LocalBookLevel`, `LocalBookOrder`, `OrderQueuePosition` |
| `src/trading.ts` | Pure close/TP-SL planners and composite trading actions over REST and WebSocket | `planClosePosition`, `planCloseAll`, `buildTpSlTickets`, `RestTrading`, `WsTrading`, `ClosePositionResult`, `CloseAllResult`, `CancelAllResult`, `TpSlResult`, `ReplaceTriggersResult`, `PlaceAgainGroupResult` |
| `src/fix.ts` | FIX 4.4 tag-value encoder, streaming checksum decoder, and TLS session client | `FixClient`, `FixClientOptions`, `encodeFixMessage`, `decodeFixMessage`, `parseFixMessage`, `FixFrameBuffer` |
| `src/sbe/codec.ts` | SOFH (`0xEB50`) and 4-byte LE framing, SBE headers, 128-bit integers, and `Dec128` codecs | `SofhFrameBuffer`, `LenPrefixFrameBuffer`, `encodeSofhFrame`, `readDec128`, `writeTicks128`, `SBE_APP_SCHEMA_ID`, `SBE_APP_SCHEMA_VERSION`, `FIXP_SCHEMA_ID` |
| `src/sbe/fixp.ts` | FIXP session layer (schema `2748` v0, templates `1..18`) encoders and decoders | `FixpTemplate`, `encodeFixpNegotiate`, `encodeFixpEstablish`, `encodeFixpTerminate`, `decodeFixpMessage` |
| `src/sbe/md.ts` | SBE Market Data (schema `22617` v6, templates `1..25`) codecs and TLS streaming client | `SbeMdClient`, `SbeMdTemplate`, `SbeBookOrder`, `encodeMdLogon`, `encodeMdSubscribe`, `decodeSbeMdMessage` |
| `src/sbe/oe.ts` | SBE Order Entry (schema `22617` v6, templates `100..130`) codecs and FIXP TLS client | `SbeOeClient`, `SbeOeTemplate`, `encodeNewOrder`, `encodeCancelOrder`, `encodeMassCancel`, `decodeSbeOeFrame` |

## Live Public Instance & Endpoints

A public Xynthex venue is hosted at **[https://xynthex.quantstratum.com](https://xynthex.quantstratum.com)**. Sign in with Google OIDC or create a 24-hour guest account in the web terminal to issue a unified Ed25519 API key that works across all five gateways.

| Gateway | Default Endpoint | Transport & Framing | Authentication | Frame Limit |
|---|---|---|---|---|
| **Auth Discovery** | `https://xynthex.quantstratum.com/auth/config` | HTTPS JSON (`GET`) | Public (no token required) | HTTP |
| **REST API** | `https://xynthex.quantstratum.com/api/v1/*` | HTTPS JSON (`GET`/`POST`/`PUT`/`DELETE`, native `fetch`) | `Authorization: Bearer <token>` (public for `/status`, `/openapi.json`) | HTTP |
| **WebSocket** | `wss://xynthex.quantstratum.com/ws` | WSS JSON text frames (native `WebSocket`) | `token` field in `hello` frame | `65,536` bytes (`MAX_WS_CLIENT_FRAME_BYTES`) |
| **FIX 4.4 Order Entry** | `xynthex.quantstratum.com:9878` | FIX 4.4 tag-value over `node:tls` | `SenderCompID=ACC<id>`, `Username(553)=<id>`, `Password(554)=<token>` | Checksum-verified FIX stream |
| **SBE Order Entry / FIXP** | `xynthex.quantstratum.com:9879` | SBE 1.0 (`22617` v6) + FIXP (`2748` v0), 6B BE SOFH `0xEB50` over `node:tls` | `Credentials (100)` in FIXP Negotiate and Establish | `4,096` bytes (`SBE_OE_MAX_FRAME`) |
| **SBE Market Data** | `xynthex.quantstratum.com:9880` | SBE 1.0 (`22617` v6), 4B LE length prefix over `node:tls` | `token` in `MdLogon (1)` | `65,536` bytes (`SBE_MD_MAX_FRAME`) |

## Exact Units & Wire Numeric Model

Xynthex never uses binary floating-point (`f64`) arithmetic in its matching core, ledger, or margin engine. `@quantstratum/xynthex` mirrors this guarantee end-to-end across all transports:

- **Integer Engine Units (`bigint` / Decimal Digit Strings)**:
  - Prices (`Ticks`, unsigned 128-bit), order quantities (`Lots`, unsigned 64-bit), signed positions (`SignedLotsString`), cash quanta (`CashQ`, signed 128-bit), base quanta (`BaseQ`, signed 128-bit), sequence numbers, and timestamps (`ns`) are represented as `bigint` in SBE codecs and as decimal strings (`U64String`, `U128String`, `I128String`) in JSON REST and WebSocket payloads.
  - High-level client methods accept `BigIntInput` (`bigint | string`) and serialize exact base-10 integers on the wire.
- **Fixed-Point Decimals (`Dec128` / `DecimalString`)**:
  - Published prices, marks, funding rates, and Greeks use exact decimal strings (`DecimalString`) in REST, WebSocket, and FIX 4.4, and 17-byte `Dec128` composites (`{ lo: bigint, hi: bigint, scale: number }`, representing `mantissa * 10^(-scale)`) in SBE binary frames.
- **Account Identifiers & Unified Auth**:
  - Every Ed25519 API key is bound to a monotonic `accountId`. FIX 4.4 automatically derives `SenderCompID` as `ACC<accountId>` unless overridden, and SBE-OE packs `{ account, cod, secret }` into the `Credentials (100)` template.

## Installation

Requires **Node.js >= 26.0.0** (ESM only, zero runtime dependencies).

```sh
# npm
npm install @quantstratum/xynthex

# pnpm
pnpm add @quantstratum/xynthex

# GitHub (builds dist/ automatically via the prepare script)
npm install github:quantstratum/xynthex-js
npm install github:quantstratum/xynthex-js#v0.11.2
```

You can also import SBE codecs and clients directly from the dedicated subpath export:

```ts
import { SbeOeClient, SbeMdClient, encodeSofhFrame } from "@quantstratum/xynthex/sbe";
```

## Quick Start

### 0. Zero-Browser Guest Bootstrap & Account Management (`AuthClient` / `bootstrapGuest`)

You can start trading against `https://xynthex.quantstratum.com` without opening a browser by bootstrapping a temporary 24-hour guest account:

```ts
import { setTimeout as delay } from "node:timers/promises";
import { AuthClient, bootstrapGuest } from "@quantstratum/xynthex";

// 1. Create a guest account, deposit 10,000 USDC (10^10 quanta), and mint an API key
const session = await bootstrapGuest({
  baseUrl: "https://xynthex.quantstratum.com",
  role: "retail",
  cancelOnDisconnect: true,
  cash: 10_000_000_000n,
  label: "quickstart-bot",
  scopes: ["trade", "account"],
});

try {
  console.log("guest account:", session.user.accountId, session.user.senderCompId);
  console.log("key capped:", session.apiKey.capped);

  // 2. Poll the pre-wired RestClient until the first collateral view is published
  let account = await session.rest.account();
  for (let attempt = 0; attempt < 10 && account.collateral === null; attempt += 1) {
    await delay(500);
    account = await session.rest.account();
  }
  console.log("cash balance (quanta):", account.collateral?.cash ?? "pending");

  // 3. Manage the account with an account-scoped API key
  const authed = new AuthClient({
    baseUrl: "https://xynthex.quantstratum.com",
    apiKey: session.apiKey.token,
  });
  const { keys } = await authed.listApiKeys();
  console.log("active keys:", keys.length);
} finally {
  // 4. Always clean up (WARNING: logging out a guest deletes the guest account and revokes its keys)
  await session.auth.logout();
}
```

#### Google Sign-In Flow

Google OIDC sign-in (`/auth/google/login` and `/auth/google/callback`) is browser-only by design and is not automated in the client. To use a persistent Google account from Node.js:

1. Sign in with Google at **[https://xynthex.quantstratum.com](https://xynthex.quantstratum.com)**.
2. Open **API Keys** and create a key with the `account` scope (plus `trade` if you also want to place orders with the same key).
3. Pass that key to `AuthClient` and trading clients:

```ts
import { AuthClient } from "@quantstratum/xynthex";

const auth = new AuthClient({
  baseUrl: "https://xynthex.quantstratum.com",
  apiKey: process.env["XYNTHEX_ACCOUNT_KEY"] ?? "",
});

const me = await auth.me();
await auth.deposit({ cash: 5_000_000_000n });
console.log("signed in as:", me.email, "account:", me.accountId);
```

## Web Action Parity

Every Phase 1 account action and Phase 2 composite trading action available in the Xynthex web terminal maps directly to client functions:

| Phase | Web Terminal Action | Route / Transport | Client Method(s) |
|---|---|---|---|
| Phase 1 | Continue with temporary account | `POST /auth/guest` | `AuthClient.createGuest()`, `bootstrapGuest()` |
| Phase 1 | Log out (deletes guest account & revokes keys) | `POST /auth/logout` | `AuthClient.logout()` |
| Phase 1 | Profile & Funds: view account | `GET /auth/me` | `AuthClient.me()` |
| Phase 1 | Profile & Funds: change role / cancel on disconnect | `PATCH /auth/account` | `AuthClient.updateAccount()` |
| Phase 1 | Deposit test funds (cash / XYZ quanta) | `POST /auth/deposit` | `AuthClient.deposit()` |
| Phase 1 | API Keys: list / create / revoke keys | `/auth/api-keys` | `AuthClient.listApiKeys()`, `createApiKey()`, `revokeApiKey()` |
| Phase 1 | Mint 15-minute web gateway token | `POST /auth/gateway-token` | `AuthClient.gatewayToken()` |
| Phase 1 | Discovery & health | `GET /auth/config`, `GET /auth/health` | `AuthClient.config()`, `AuthClient.health()` |
| Phase 2 | Close single position (dust allowed; optional oversize split) | REST `/api/v1/orders`, WS `newOrder` | `planClosePosition()`, `RestTrading.closePosition()`, `WsTrading.closePosition()` |
| Phase 2 | Close all positions (excludes Spot; skips oversize unless split) | REST `/api/v1/orders`, WS `newOrder` | `planCloseAll()`, `RestTrading.closeAllPositions()`, `WsTrading.closeAllPositions()` |
| Phase 2 | Cancel all account orders (own mass-cancel + other-session cancels) | REST `/api/v1/orders`, WS `massCancel` + `cancelOrder` | `RestTrading.cancelAllOrders()`, `WsTrading.cancelAllOrders()` |
| Phase 2 | Place TP/SL (1 leg or 2-leg OCO with automatic rollback on leg 2 refusal) | REST `/api/v1/triggers`, WS `placeTrigger` | `buildTpSlTickets()`, `RestTrading.placeTpSl()`, `WsTrading.placeTpSl()` |
| Phase 2 | Replace TP/SL triggers (new `reduceOnly` first; old kept on refusal) | REST `/api/v1/triggers`, WS `placeTrigger` + `cancelTrigger` | `RestTrading.replaceTriggers()`, `WsTrading.replaceTriggers()` |
| Phase 2 | Re-place lost triggers (opt-in explicit user action only) | REST `/api/v1/triggers`, WS `placeTrigger` | `RestTrading.placeTriggersAgain()`, `WsTrading.placeTriggersAgain()` |
| Core | Place / replace / cancel / mass-cancel raw orders | REST `/api/v1/orders`, WS, FIX, SBE-OE | `RestClient.placeOrder()`, `WsClient.newOrder()`, `FixClient.newOrderSingle()`, `SbeOeClient.newOrder()` |
| Core | Balances, positions, fills, equity | REST `/api/v1/account`, `/positions`, `/fills`, `/equity` | `RestClient.account()`, `RestClient.positions()`, `RestClient.fills()`, `RestClient.equity()` |
| Core | Live order book, trades, marks, candles | REST + WS + SBE-MD | `RestClient.book()`, `WsClient.subscribe()`, `SbeMdClient.subscribe()` |

### Important Trigger & OCO Rules

- **Session-bound trigger cancellation**: A conditional trigger can only be cancelled from the same session that placed it (the WS session that placed it, or the REST session if placed via REST).
- **OCO manual cancellation**: `oco` is a shared OCO group identifier (`0n` when unused; `firstClOrdId` for a 2-leg TP/SL pair). Only a firing leg causes the venue to cancel the rest of the OCO group; manually cancelling one leg does **not** cancel the other leg.
- **Opt-in trigger re-placement**: `placeTriggersAgain()` is strictly opt-in and never runs automatically.

### Composite Trading Actions (Quick Start)

When a new account has just been created (for about 1 second) or immediately after a run change (for about 3 seconds), read endpoints such as `GET /api/v1/positions` may return HTTP `503` with reason `IngressFull:hub` until the account's first view is published. `RestTrading` automatically retries only read calls (`positions`, `instruments`, `orders`, `session`) on `503` `IngressFull*` with exponential backoff up to `readRetryTimeoutMs` (default `5000` ms, with `readRetryInitialDelayMs` default `200` ms and `readRetryMaxDelayMs` default `1000` ms). Write calls (order placement, cancels, and triggers) are never retried; if retries are exhausted, the original `ApiError` (preserving status `503` and `reason`) is rethrown.

```ts
import {
  RestTrading,
  bootstrapGuest,
  buildTpSlTickets,
} from "@quantstratum/xynthex";

const session = await bootstrapGuest({
  baseUrl: "https://xynthex.quantstratum.com",
  role: "retail",
  cancelOnDisconnect: true,
  cash: 10_000_000_000n,
  label: "composite-trading-demo",
  scopes: ["trade", "account"],
});

try {
  const trading = new RestTrading(session.rest, { startClOrdId: 1000n });

  // 1. Cancel all open orders across own and other sessions
  const cancelled = await trading.cancelAllOrders();
  console.log("mass cancelled:", cancelled.massCancelledCount, "individual:", cancelled.individualCancelled.length);

  // 2. Place a 2-leg OCO TP/SL for a long position on instrument 1 (rolls back leg 1 if leg 2 is refused)
  const tpSl = await trading.placeTpSl({
    instrument: 1,
    positionLots: 10n,
    tpLevel: 120_000n,
    slLevel: 90_000n,
  });
  console.log("ocoGroup:", tpSl.ocoGroup, "placed:", tpSl.placed.length, "rolledBack:", tpSl.rolledBack.length);

  // 3. Replace existing triggers safely (places new reduceOnly legs first; keeps old legs if refused)
  if (tpSl.placed.length > 0) {
    const updatedTickets = buildTpSlTickets({
      instrument: 1,
      positionLots: 10n,
      tpLevel: 125_000n,
      slLevel: 92_000n,
    });
    const replaced = await trading.replaceTriggers(
      tpSl.placed.map((leg) => leg.clOrdId),
      updatedTickets,
    );
    console.log("oldKept:", replaced.oldKept, "cancelledOld:", replaced.cancelledOld.length);
  }

  // 4. Close all non-spot positions at market (skips oversize unless splitOversize: true)
  const closed = await trading.closeAllPositions({ splitOversize: true });
  console.log("close orders sent:", closed.sent.length, "skipped:", closed.skipped.length);
} finally {
  // Always clean up temporary guest accounts
  await session.auth.logout();
}
```

Export your unified Xynthex API key before running the trading examples below:

```sh
export XYNTHEX_TOKEN="xyn_..."
```

### 1. REST API

When a REST endpoint returns HTTP `429` with a whole-second `Retry-After` header, `RestClient` parses the delay in seconds onto `ApiError.retryAfter` (and leaves `retryAfter` as `undefined` when the header is absent, not a non-negative whole number, or on non-429 status codes).

```ts
import { RestClient } from "@quantstratum/xynthex";

const rest = new RestClient({
  baseUrl: "https://xynthex.quantstratum.com",
  token: process.env["XYNTHEX_TOKEN"] ?? "",
  timeoutMs: 10_000,
});

const auth = await rest.authConfig();
const status = await rest.status();
const { runs } = await rest.runs({ limit: 10 });
const { instruments } = await rest.instruments("active");
const { book } = await rest.book(1);
const { trades } = await rest.trades(1, { limit: 20 });
const account = await rest.account();
const { positions } = await rest.positions({ includeGreeks: true, limit: 50 });
const { fills } = await rest.fills({ adl: false, limit: 20, runId: status.runId });
if (positions[0] !== undefined) {
  const { position } = await rest.position(positions[0].positionId, true);
  console.log("position mark", position.mark);
}

console.log({
  guestEnabled: auth.guestEnabled,
  runId: status.runId,
  recentRuns: runs.length,
  activeInstruments: instruments.length,
  bestBid: book.levels.find((level) => level.side === "bid"),
  recentTrades: trades.length,
  positionCount: account.positionCount,
  fills: fills.length,
});
```

### 2. WebSocket (Market Data + Order Entry)

`WsClient` buffers incoming server frames in an unread queue bounded by `maxQueueSize` (default `4096`, exported as `DEFAULT_WS_MAX_QUEUE`). If the application reads more slowly than messages arrive and the queue reaches `maxQueueSize`, the client clears the unread queue to bound memory, closes the WebSocket connection, and fails the next read (`ws.messages()`) as well as every later send (`send()`, `newOrder()`, and all other command methods) with `SlowConsumerError` (a subclass of `SessionError`). Consume `ws.messages()` continuously while subscribed to high-volume market data streams such as `all`.

`WsClient` also detects silent network cuts after three server-announced heartbeat intervals (`3 * welcome.heartbeatMs`, falling back to `15000` ms if `heartbeatMs` is not positive; overrideable via `livenessTimeoutMs`). With the current venue this is about 3 seconds, because the venue announces `1000` ms even when the client asks for `5000` or `30000` ms. If no incoming frame arrives within that limit, the client closes the socket with application close code `4001`, marks the session closed, rejects any pending read on `ws.messages()`, and throws `HeartbeatTimeoutError` (a subclass of `SessionError`) on the next read and every subsequent send.

```ts
import { WsClient } from "@quantstratum/xynthex";

const ws = new WsClient({
  url: "wss://xynthex.quantstratum.com/ws",
  token: process.env["XYNTHEX_TOKEN"] ?? "",
  maxQueueSize: 4096,
});

const welcome = await ws.connect();
console.log("connected to feed", welcome.feed, "account", welcome.account);

let orderSent = false;
let answered = false;
const deadline = setTimeout(() => {
  void ws.close();
}, 15_000);

try {
  ws.subscribe(1, "instruments", [1]);
  ws.openSession(2, "on");

  // Wait for sessionInfo before sending orders, handle edgeReject/error,
  // and bound the wait with a timeout so the loop never hangs.
  for await (const msg of ws.messages()) {
    if (msg.type === "sessionInfo" && !orderSent) {
      orderSent = true;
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
    } else if (msg.type === "orderAccepted") {
      answered = true;
      console.log("accepted orderId", msg.orderId);
      break;
    } else if (msg.type === "orderRejected") {
      throw new Error(`order rejected: ${msg.reason}${msg.text ? ` (${msg.text})` : ""}`);
    } else if (msg.type === "edgeReject") {
      throw new Error(`edge reject: ${msg.reason}${msg.text ? ` (${msg.text})` : ""}`);
    } else if (msg.type === "error") {
      throw new Error(`ws error: ${msg.reason}`);
    } else if (msg.type === "sessionClosed") {
      throw new Error(`session closed: ${msg.reason}`);
    }
  }
  if (!orderSent) {
    throw new Error("timed out waiting for sessionInfo");
  }
  if (!answered) {
    throw new Error("timed out waiting for order response");
  }
} finally {
  clearTimeout(deadline);
  ws.closeSession();
  await ws.close();
}
```

#### Observing Server Close Codes (`onClose`)

When the server closes a WebSocket session, `for await (const msg of ws.messages())` ends cleanly (`done: true`) without throwing an error. Registering a listener with `ws.onClose((code, reason) => ...)` (which returns an unsubscribe callback) is the only way to read the server's close code and reason. In a reconnect loop, inspect the recorded close code and stop reconnecting on permanent authorization closures such as `4003` (`NotAuthorized:revoked` or `NotAuthorized:expired`):

```ts
import { setTimeout as delay } from "node:timers/promises";
import { SessionError, WsClient } from "@quantstratum/xynthex";

const WS_CLOSE_NOT_AUTHORIZED = 4003;

function isAuthRejection(err: unknown): boolean {
  return (
    err instanceof SessionError &&
    /ws handshake rejected:\s*NotAuthorized\b/.test(err.message)
  );
}

async function runWithReconnect(token: string): Promise<void> {
  for (;;) {
    const ws = new WsClient({
      url: "wss://xynthex.quantstratum.com/ws",
      token,
    });

    let closeInfo: { code: number; reason: string } | undefined;
    const offClose = ws.onClose((code, reason) => {
      closeInfo = { code, reason };
    });

    try {
      await ws.connect();
      ws.subscribe(1, "instruments", [1]);

      for await (const msg of ws.messages()) {
        if (msg.type === "error") {
          console.error("ws error:", msg.reason);
        }
      }
    } catch (err: unknown) {
      console.error("ws session failed:", err);
      if (isAuthRejection(err)) {
        // Stop reconnecting when the server rejects the API key during hello.
        return;
      }
    } finally {
      offClose();
    }

    if (closeInfo !== undefined) {
      console.warn("ws closed:", closeInfo.code, closeInfo.reason);
      if (closeInfo.code === WS_CLOSE_NOT_AUTHORIZED) {
        // Stop reconnecting on permanent auth closes such as
        // NotAuthorized:revoked or NotAuthorized:expired.
        return;
      }
    }

    await delay(1_000);
  }
}

await runWithReconnect(process.env["XYNTHEX_TOKEN"] ?? "");
```

### 3. FIX 4.4 Order Entry

Keeping a FIX session alive is the application's responsibility: `FixClient` does not run a background heartbeat timer. Call `fix.heartbeat()` at least once every `HeartBtInt` seconds (default `30` s, confirmed in `logon.heartBtInt`), and reply to any incoming `testRequest` message with `fix.heartbeat(msg.testReqId)`.

`FixClient` detects silent network cuts after `3 * HeartBtInt` seconds (default `90` s, using the `HeartBtInt` confirmed in the `Logon` acknowledgement; overrideable via `livenessTimeoutMs`). If no incoming FIX frame arrives within that limit, the client destroys the socket, marks the session closed, and fails reads and subsequent sends with `HeartbeatTimeoutError`. The application must actively read (`fix.messages()` or `fix.onError()`) to notice the error promptly.

```ts
import { FixClient } from "@quantstratum/xynthex";

const fix = new FixClient({
  host: "xynthex.quantstratum.com",
  port: 9878,
  accountId: 42,
  token: process.env["XYNTHEX_TOKEN"] ?? "",
});

await fix.connect();
const logon = await fix.logon({ heartBtInt: 30, cancelOnDisconnect: true });
console.log("fix logon accepted, cashDecimals =", logon.cashDecimals);

const heartBtMs = (logon.heartBtInt ?? 30) * 1_000;
const heartbeatTimer = setInterval(() => {
  fix.heartbeat();
}, heartBtMs);

try {
  fix.newOrderSingle({
    clOrdId: 1001n,
    symbol: "XYZ-USDC",
    side: "1",
    orderQty: 10n,
    ordType: "2",
    price: "100.00",
    timeInForce: "1",
  });

  for await (const msg of fix.messages()) {
    if (msg.kind === "testRequest") {
      fix.heartbeat(msg.testReqId);
    } else if (msg.kind === "executionReport") {
      console.log("execReport", msg.orderId, msg.execType, msg.ordStatus);
      break;
    }
  }

  fix.logout("normal shutdown");
} finally {
  clearInterval(heartbeatTimer);
  fix.close();
}
```

### 4. SBE Market Data

`SbeMdClient` detects silent network cuts after three server-announced heartbeat intervals (`3 * MdLogonAck.heartbeatMs`, falling back to `15000` ms if `heartbeatMs` is not positive; overrideable via `livenessTimeoutMs`). With the current venue this is about 3 seconds, because the venue announces `1000` ms even when the client asks for `5000` or `30000` ms. If no incoming SBE-MD frame arrives within that limit, the client destroys the socket, marks the session closed, and fails reads and subsequent sends with `HeartbeatTimeoutError`. The application must actively read (`md.messages()` or `md.onError()`) to notice the error promptly.

```ts
import { SbeMdClient, SbeScope } from "@quantstratum/xynthex";

const md = new SbeMdClient({
  host: "xynthex.quantstratum.com",
  port: 9880,
  token: process.env["XYNTHEX_TOKEN"] ?? "",
});

const ack = await md.connect();
console.log("sbe-md logon ack, protocolVersion =", ack.protocolVersion, "cashDecimals =", ack.cashDecimals);

md.subscribe(1, SbeScope.Instruments, [1]);

for await (const msg of md.messages()) {
  if (msg.kind === "bookSnapshot") {
    console.log("snapshot instrument", msg.instrument, "levels", msg.levels.length, "lastPart", msg.lastPart);
    break;
  }
}

md.close();
```

### 5. SBE Order Entry (FIXP + SOFH)

Keeping an SBE Order Entry session alive is the application's responsibility: `SbeOeClient` does not run a background keepalive timer. Call `oe.sendHeartbeat()` at least once every `session.keepaliveInterval` milliseconds (default `5000` ms, configured via `keepaliveIntervalMs` and confirmed in `EstablishmentAck`). Depending on the negotiated `clientFlow`, `sendHeartbeat()` sends a FIXP `Sequence` (`Idempotent`) or `UnsequencedHeartbeat` (`Unsequenced`) frame.

`SbeOeClient` detects silent network cuts after three server-announced keepalive intervals (`3 * keepaliveInterval`, falling back to `15000` ms if `keepaliveInterval` is not positive; overrideable via `livenessTimeoutMs`). With the current venue this is about 3 seconds, because the venue announces `1000` ms even when the client asks for `5000` or `30000` ms. If no incoming FIXP or application frame arrives within that limit, the client destroys the socket, marks the session closed, and fails reads and subsequent sends with `HeartbeatTimeoutError`. The application must actively read (`oe.events()` or `oe.onError()`) to notice the error promptly.

```ts
import { SbeOeClient, SbeCod, SbeSide, SbeOrdType, SbeTif } from "@quantstratum/xynthex";

const oe = new SbeOeClient({
  host: "xynthex.quantstratum.com",
  port: 9879,
  account: 42,
  secret: process.env["XYNTHEX_TOKEN"] ?? "",
  cod: SbeCod.On,
  keepaliveIntervalMs: 5_000,
});

const session = await oe.connect();
console.log("fixp established, nextSeqNo =", session.nextSeqNo);

const keepaliveTimer = setInterval(
  () => {
    oe.sendHeartbeat();
  },
  Math.max(1_000, Math.floor(session.keepaliveInterval / 2)),
);

try {
  oe.newOrder({
    clOrdId: 1001n,
    instrument: 1,
    side: SbeSide.Buy,
    qty: 10n,
    ordType: SbeOrdType.Limit,
    price: 10000n,
    tif: SbeTif.Gtc,
  });

  for await (const ev of oe.events()) {
    if (ev.layer === "app" && ev.message.kind === "orderAccepted") {
      console.log("accepted orderId =", ev.message.orderId);
      break;
    }
  }

  oe.terminate();
} finally {
  clearInterval(keepaliveTimer);
  oe.close();
}
```

## Option Greeks

Xynthex exposes undiscounted Black-76 option Greeks (`forward`, optional `iv` — absent at the intrinsic limit — `delta`, `gamma`, `vega`, `theta` as exact decimal strings) through three opt-in surfaces (all off by default so callers that do not request Greeks pay zero overhead):

1. **REST marks snapshot (`GET /api/v1/marks?includeGreeks=true`)**:
   ```ts
   const { marks } = await rest.marks({ includeGreeks: true });
   for (const m of marks) {
     if (m.greeks !== undefined) {
       console.log(m.instrument, m.value, m.greeks.iv ?? "intrinsic", m.greeks.delta);
     }
   }
   ```
   Option marks carry `greeks: MarkGreeks`; linear instruments (spot, perpetuals, futures) omit `greeks`.

2. **REST positions (`GET /api/v1/positions?includeGreeks=true` & `GET /api/v1/positions/{positionId}?includeGreeks=true`)**:
   ```ts
   const { positions, greeks } = await rest.positions({ includeGreeks: true });
   // Each option position carries `position.greeks` (`PositionGreeks`: `forward`, optional `iv`, `unit`, `position`).
   // `greeks` (`UnderlyingGreeks[]`) sums portfolio delta/gamma/vega/theta per underlying.
   ```

3. **WebSocket live streams (`WsClient.subscribe(..., { greeks: true })`)**:
   ```ts
   // Market data marks (`instruments` or `all` scope): option `mark` frames carry `greeks: MarkGreeks`
   ws.subscribe(1, "instruments", [42], { greeks: true });
   ws.subscribe(2, "all", { greeks: true });

   // Account collateral & positions (`account` scope): `collateral` and `accountSnapshot.collateral`
   // carry `positions[].greeks` (`PositionGreeks`) and portfolio `greeks` (`UnderlyingGreeks[]`)
   ws.subscribe(3, "account", { greeks: true });
   ```
   When `greeks` is omitted or `false`, `"greeks"` is not sent on the wire so pre-1.2.80 servers receive the exact legacy `subscribe` frame.

## Hedge Mode

Xynthex accounts default to `oneWay` mode (one net position per instrument). Switching to `hedge` mode lets an account hold independent `long` and `short` legs on the same derivative (perpetual, future, or option), with net margining and per-leg PnL, fees, funding, and triggers. Spot instruments have no legs.

```ts
import {
  RestClient,
  RestTrading,
  positionModeRejectReason,
} from "@quantstratum/xynthex";

const rest = new RestClient({ token: process.env.XYNTHEX_API_KEY });

// 1. Read and switch the account position mode (requires no open derivative positions, orders, or triggers)
const current = await rest.getPositionMode();
if (current.mode !== "hedge") {
  try {
    await rest.setPositionMode("hedge");
  } catch (err: unknown) {
    const reject = positionModeRejectReason(err); // "OpenPosition" | "LiveOrder" | "OpenTrigger" | "UnknownAccount"
    throw new Error(`cannot switch to hedge mode: ${reject ?? String(err)}`);
  }
}

// 2. Open both legs on the same derivative by setting positionSide
await rest.placeOrder({
  clOrdId: 1001n,
  symbol: "XYZ-PERP",
  side: "buy",
  qty: 2n,
  ordType: "market",
  positionSide: "long",
});
await rest.placeOrder({
  clOrdId: 1002n,
  symbol: "XYZ-PERP",
  side: "sell",
  qty: 1n,
  ordType: "market",
  positionSide: "short",
});

// 3. Close a specific leg (or all legs) using RestTrading
const trading = new RestTrading(rest, { startClOrdId: 2000n });
await trading.closePosition(2, { positionSide: "short" });
```

Across protocols:
- **REST & WebSocket**: pass `positionSide: "long" | "short"` on derivative orders and triggers; switch modes via `RestClient.setPositionMode()` or `WsClient.setPositionMode()`.
- **FIX 4.4**: pass `positionSide` to `FixClient.newOrderSingle()` to emit `PositionEffect (77)` (`O` opens, `C` closes); `parseFixMessage()` exposes both `positionEffect` and derived `positionSide` on `ExecutionReport (8)`.
- **SBE (schema `22617` v6)**: set `EXEC_INST_LONG_LEG` (`4`) or `EXEC_INST_SHORT_LEG` (`8`) (or `positionSide`) on `encodeNewOrder`, and `positionSide` (`SbePositionSide`) on `encodePlaceTrigger`. Decoders remain backward-compatible with v5 and v4 frames.

## Iceberg Orders

A resting `limit` `gtc` order can specify a display quantity (`displayQty` in REST/WS/SBE, `MaxFloor (111)` in FIX) so only that many lots show in the public book at a time. When the visible tranche fills, the venue replenishes the same quantity at the back of the price level's queue until the order is filled. Invalid display quantities (zero, below `minQty`, above `qty`, below `qty / 100`, or on non-resting orders) are rejected with `InvalidDisplayQty` (S1 code `36`).

Across protocols:
- **REST**: pass `displayQty` on `RestClient.placeOrder()`. Returned on `orderAccepted`, `GET /api/v1/orders`, and `GET /api/v1/orders/{orderId}`.
- **WebSocket**: pass `displayQty` on `WsClient.newOrder()`. Returned on `orderAccepted`, `openOrder`, and `accountSnapshot.orders`.
- **FIX 4.4**: pass `maxFloor` on `FixClient.newOrderSingle()` (emits `MaxFloor (111)`), optionally restate on `FixClient.replaceOrder()`, and read `maxFloor` on parsed `ExecutionReport (8)`.
- **SBE (schema `22617` v6)**: pass `displayQty` (`bigint`) on `encodeNewOrder()` / `SbeOeClient.newOrder()` (`0n` for a plain order), and read `displayQty` on `OrderAccepted (111)`.

```ts
await rest.placeOrder({
  clOrdId: 2001n,
  symbol: "XYZ-USDC",
  side: "buy",
  qty: 100n,
  ordType: "limit",
  price: 100_000n,
  tif: "gtc",
  displayQty: 10n,
});
```

## Book by Orders & Local Queue Tracking (`LocalBook`)

Clients can opt in to receive each price level's resting FIFO order queue (first to trade first, each with `orderId` and visible `qty`) alongside aggregated levels:

- **REST**: `await rest.book(instrumentId, { orders: true })` appends `?orders=true` so each `BookLevel` includes `orders: LevelOrder[]`.
- **WebSocket**: `ws.subscribe(1, "instruments", [instrumentId], { orders: true })` (or scope `"all"`) omits `"orders"` unless `true`.
- **SBE-MD (schema `22617` v6)**: `md.subscribe(1, SbeScope.Instruments, [instrumentId], { orders: true })` sets `Subscribe.orders = 1` and delivers `BookOrders (25)` after each `BookSnapshot (10)` and `BookDelta (11)` under the same `instSeq`.
- **Local Book (`LocalBook`)**: tracks price levels and per-level order queues across REST, WebSocket, and SBE-MD (including multi-part frames and `instSeq` ordering), and locates any resting order with `findOrder(orderId)`:

```ts
import { LocalBook } from "@quantstratum/xynthex";

const book = new LocalBook(42);
const { book: snapshot } = await rest.book(42, { orders: true });
book.apply(snapshot);

// Later, apply live WS bookSnapshot/bookDelta or SBE BookSnapshot/BookDelta/BookOrders:
// book.apply(frame);

const pos = book.findOrder(5001n);
if (pos !== undefined) {
  console.log(pos.side, pos.price, "index:", pos.index, "ahead:", pos.aheadQty, "qty:", pos.qty);
}
```

## Repository Layout

```text
xynthex-js/
├── src/
│   ├── index.ts          # Public barrel exports (@quantstratum/xynthex)
│   ├── types.ts          # Exact wire types, enums, and ReasonCode (0..36)
│   ├── errors.ts         # Typed XynthexError hierarchy (incl. AuthError)
│   ├── auth.ts           # Native fetch account & API key client (/auth/*) + bootstrapGuest
│   ├── rest.ts           # Native fetch REST client (/api/v1/* + /auth/config)
│   ├── ws.ts             # Native WebSocket client (/ws)
│   ├── book.ts           # Local order book & FIFO queue tracker (LocalBook)
│   ├── trading.ts        # Pure close/TP-SL planners and RestTrading / WsTrading actions
│   ├── fix.ts            # FIX 4.4 encoder, decoder, and TLS client
│   └── sbe/
│       ├── index.ts      # SBE subpath barrel exports (@quantstratum/xynthex/sbe)
│       ├── codec.ts      # SOFH, 4B LE framing, SBE header, 128-bit & Dec128 codecs
│       ├── fixp.ts       # FIXP session schema 2748 v0 templates (1..18)
│       ├── md.ts         # SBE-MD schema 22617 v6 templates (1..25) & TLS client
│       └── oe.ts         # SBE-OE schema 22617 v6 templates (100..130) & FIXP TLS client
├── tests/
│   ├── auth.test.ts      # AuthClient, bigint deposit, cookie, redaction, and bootstrapGuest tests
│   ├── rest.test.ts      # REST client unit and error-handling tests
│   ├── ws.test.ts        # WebSocket framing, handshake, and order-entry tests
│   ├── trading.test.ts   # Pure planners and REST/WS composite trading action tests
│   ├── fix.test.ts       # FIX 4.4 wire encoding, checksum, and session tests
│   └── sbe.test.ts       # SOFH, FIXP, Dec128, SBE-MD, and SBE-OE wire-fidelity tests
├── rules/
│   └── global_rules.md   # Engineering and code quality rules
├── Makefile              # lint, typecheck, build, test, and pre-push targets
├── package.json          # Zero-dependency ESM package configuration
├── tsconfig.json         # Strict TypeScript compiler configuration
├── tsconfig.build.json   # Declaration and ESM emission build configuration
├── eslint.config.mjs     # Strict type-checked ESLint configuration
└── vitest.config.ts      # Vitest test runner configuration
```

## Building & Verification

```sh
make pre-push
```

`make pre-push` runs the complete local quality gate in order:

1. `npm run lint` (strict type-checked ESLint)
2. `npm run typecheck` (`tsc --noEmit`)
3. `npm run build` (`tsc -p tsconfig.build.json`, emitting ESM + `.d.ts` into `dist/`)
4. `npm test` (Vitest unit and wire-fidelity test suite)

## Documentation

- [Xynthex Exchange Repository](https://github.com/quantstratum/xynthex)
- [Live Xynthex Trading Terminal](https://xynthex.quantstratum.com)
- [Live OpenAPI 3.1.0 Specification](https://xynthex.quantstratum.com/api/v1/openapi.json)
- [Engineering Rules](./rules/global_rules.md)
- [npm Package (`@quantstratum/xynthex`)](https://www.npmjs.com/package/@quantstratum/xynthex)

## License

MIT; see [LICENSE](./LICENSE).

## Contact Information

- **Author:** Joaquín Béjar García
- **Email:** joaquin.bejar@quantstratum.com
- **Telegram:** `@joaquin_bejar`
- **Repository:** https://github.com/quantstratum/xynthex-js
- **npm:** https://www.npmjs.com/package/@quantstratum/xynthex
- **Web:** https://quantstratum.com
