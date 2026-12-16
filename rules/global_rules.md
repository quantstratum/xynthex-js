<!-- SPDX-License-Identifier: MIT -->

# Global rules for xynthex-js

Rules for writing TypeScript in `xynthex-js` (`@quantstratum/xynthex`): the
zero-dependency Node.js client library for the Xynthex exchange covering REST,
WebSocket, FIX 4.4, SBE Order Entry (FIXP), and SBE Market Data. `make pre-push`
enforces what tooling can check; review enforces the rest.

---

## Language and writing

- Everything in English: code, comments, documentation, commit messages, PR
  descriptions, and issue text.
- No em dashes or en dashes in prose, and no hyphen joining two clauses. Use a
  period, a colon, or a semicolon. Hyphens stay valid in code, paths, CLI flags,
  compound words, and Markdown list markers.
- Every file starts with its MIT SPDX header:
  - `// SPDX-License-Identifier: MIT` in `.ts` and `.mjs` files.
  - `# SPDX-License-Identifier: MIT` in `Makefile`, `.gitignore`, shell scripts,
    and `.yml` files.
  - `<!-- SPDX-License-Identifier: MIT -->` in `.md` files.

---

## Zero runtime dependencies

- `dependencies` in `package.json` MUST remain empty (`{}`).
- Use Node.js 26+ built-in APIs exclusively: native `fetch`, native `WebSocket`,
  `node:tls`, `node:crypto`, `DataView`, `Uint8Array`, `TextEncoder`,
  `TextDecoder`, and `BigInt`.
- Never import third-party packages from `src/`. Dev dependencies (`typescript`,
  `@types/node`, `vitest`, `eslint`, `@eslint/js`, `typescript-eslint`) are
  permitted only for typechecking, linting, building, and testing.

---

## Numeric precision and wire safety

- Never represent 64-bit or 128-bit wire integers (`U64`, `U128`, `I128`,
  `SignedLots`, `Ticks128`, `Quanta128`, sequence numbers, order IDs, client
  order IDs, nanosecond timestamps, quantities) as JavaScript `number`. Use
  `bigint` or exact decimal strings (`string`).
- Never use floating-point arithmetic (`number`) for prices, quantities,
  notional values, margins, fees, or cash balances.
- Published decimal values (`Decimal` in REST/WS JSON) remain exact decimal
  strings (`string`). SBE `Dec128` values decode to `{ lo: bigint, hi: bigint,
  scale: number }` with lossless conversion helpers to decimal strings.
- Only 32-bit unsigned identifiers and bounded small integers (`instrument`,
  `session`, `account`, `id`, `part`, `feeSchedule`, `cashDecimals`,
  `heartbeatMs`, `protocol`, `feed`, `scale`, `reason` codes) use `number`.

---

## TypeScript strictness

- `tsconfig.json` enforces `strict: true`, `noUncheckedIndexedAccess: true`,
  `exactOptionalPropertyTypes: true`, `noImplicitOverride: true`,
  `noImplicitReturns: true`, `noFallthroughCasesInSwitch: true`,
  `useUnknownInCatchVariables: true`, and `verbatimModuleSyntax: true`.
- Forbidden in `src/` and `tests/`:
  - `any` (`@typescript-eslint/no-explicit-any: "error"`).
  - Non-null assertions `!` (`@typescript-eslint/no-non-null-assertion: "error"`).
  - `console.log` / `console.error` / `console.warn` (`no-console: "error"`).
  - Untyped `catch (e)` assumptions; always narrow `unknown`.
- Every exported function and method declares an explicit return type.
- Use `import type` for type-only imports (`verbatimModuleSyntax`).

---

## Error handling

- All library failures throw typed subclasses of `XynthexError` defined in
  `src/errors.ts`: `ApiError`, `ProtocolError`, `SessionError`, and
  `CodecError`.
- Never throw bare strings or untyped `Error` instances from library code.
- Validate all untrusted wire lengths, block lengths, offsets, checksums, and
  frame ceilings before reading or slicing buffers. A truncated or malformed
  frame throws `CodecError` or `ProtocolError`, never an uncaught `RangeError`.
- Error messages are concise, lowercase, and include the offending value or
  bounds without leaking authentication tokens or secrets.

---

## Security and secrets

- Never log, serialize into error messages, or include in stack traces any
  Ed25519 API key, bearer token, FIX password (`554`), or SBE credential secret.
- All production gateways use TLS (`https://`, `wss://`, `node:tls`). Certificate
  verification (`rejectUnauthorized`) defaults to `true` and may only be
  overridden explicitly by caller-provided TLS options for local testing.

---

## Wire protocol fidelity

- REST & WebSocket: preserve exact camelCase JSON field names and `"type"`
  discriminators. Omit optional fields rather than sending `undefined` or
  unknown keys (the server enforces `deny_unknown_fields`).
- FIX 4.4: compute `BodyLength (9)` as the exact UTF-8 byte length between the
  SOH after tag `9` and the start of tag `10`, and `CheckSum (10)` as the sum of
  all preceding bytes modulo 256 formatted as 3 zero-padded ASCII digits.
- SBE: enforce exact little-endian field offsets, block lengths, `schemaId`
  (`22617` v4 for app, `2748` v0 for FIXP), SOFH big-endian 6-byte header
  (`0xEB50`) for SBE-OE, and 4-byte little-endian length prefix for SBE-MD.

---

## Testing

- Tests live under `tests/` and run with Vitest (`npm test`).
- Unit tests run completely offline using mocked `fetch`, mock sockets, and
  deterministic binary/text fixtures.
- Every protocol encoder and decoder must have round-trip tests and malformed
  frame rejection tests covering exact byte offsets, block lengths, checksums,
  and boundary values (`0n`, `u64` max, signed 128-bit negatives).
- Every bug fix includes a regression test that fails without the fix.

---

## Pre-submission checklist

All checks in `make pre-push` must pass with zero warnings and zero errors:

- `make lint`: ESLint strict type-checked rules across `src/` and `tests/`.
- `make typecheck`: `tsc --noEmit` with strict compiler flags.
- `make build`: `tsc -p tsconfig.build.json` emitting ESM + `.d.ts` declarations.
- `make test`: `vitest run` passing all unit and protocol tests.

---

## DO NOT

- Add any runtime dependency to `package.json`.
- Use `number` for 64-bit or 128-bit prices, quantities, cash, or IDs.
- Use `any`, `!` non-null assertions, or `console.*` in library code.
- Disable ESLint rules with `eslint-disable` in `src/` without documented review.
- Log or expose bearer tokens, passwords, or SBE secrets.
- Use em dashes or en dashes in prose.
- Commit secrets, build artifacts (`dist/`), or `node_modules/`.
