// SPDX-License-Identifier: MIT

/**
 * Target Xynthex server release that this client version is built and verified against.
 */
export const XYNTHEX_SERVER_VERSION = "1.2.83" as const;

/**
 * Unsigned 64-bit integer encoded as a decimal digit string (`^[0-9]+$`).
 */
export type U64String = string;

/**
 * Unsigned 128-bit integer encoded as a decimal digit string (`^[0-9]+$`).
 */
export type U128String = string;

/**
 * Signed 128-bit integer encoded as a decimal digit string (`^-?[0-9]+$`).
 */
export type I128String = string;

/**
 * Signed 64-bit lot count encoded as a decimal digit string (`^-?[0-9]+$`).
 */
export type SignedLotsString = string;

/**
 * Exact published decimal value encoded as a string (`^-?[0-9]+(\.[0-9]+)?$`).
 */
export type DecimalString = string;

/**
 * Exact integer input accepted by high-level client methods (converted to decimal string on the wire).
 */
export type BigIntInput = bigint | string;

/**
 * SBE 17-byte fixed-point decimal composite (`lo: u64`, `hi: i64`, `scale: u8`).
 * Represents `mantissa * 10^(-scale)` where `mantissa = (hi << 64n) | lo` (signed 128-bit).
 */
export interface Dec128 {
  readonly lo: bigint;
  readonly hi: bigint;
  readonly scale: number;
}

/**
 * Unified Xynthex S1 reason codes (`0..36`) shared across REST, WebSocket, FIX 4.4, and SBE.
 */
export const ReasonCode = {
  UnknownInstrument: 0,
  NotActive: 1,
  DuplicateClOrdId: 2,
  QuantityOutOfRange: 3,
  ZeroPrice: 4,
  ZeroQuantity: 5,
  RateLimited: 6,
  InsufficientCollateral: 7,
  AdmissionOther: 8,
  NoOppositePrice: 9,
  CollarOverflow: 10,
  OrderIdExhausted: 11,
  BookRefused: 12,
  PriceBand: 13,
  LeafRefused: 14,
  UnknownOrder: 15,
  NotOwner: 16,
  SessionNotOpen: 17,
  SessionAccountMismatch: 18,
  IngressFull: 19,
  SessionLimit: 20,
  InvalidClOrdId: 21,
  InvalidPrice: 22,
  InvalidQuantity: 23,
  UnknownOrderRef: 24,
  Unsupported: 25,
  RunEnded: 26,
  NotLoggedOn: 27,
  NotAuthorized: 28,
  UnknownAccount: 29,
  NotExternal: 30,
  ReduceOnly: 31,
  PostOnlyWouldCross: 32,
  ReduceOnlyWouldIncrease: 33,
  UnknownPosition: 34,
  PositionSide: 35,
  InvalidDisplayQty: 36,
} as const;

export type ReasonCodeValue = (typeof ReasonCode)[keyof typeof ReasonCode];

export const REASON_CODE_NAMES: Readonly<Record<number, string>> = {
  [ReasonCode.UnknownInstrument]: "UnknownInstrument",
  [ReasonCode.NotActive]: "NotActive",
  [ReasonCode.DuplicateClOrdId]: "DuplicateClOrdId",
  [ReasonCode.QuantityOutOfRange]: "QuantityOutOfRange",
  [ReasonCode.ZeroPrice]: "ZeroPrice",
  [ReasonCode.ZeroQuantity]: "ZeroQuantity",
  [ReasonCode.RateLimited]: "RateLimited",
  [ReasonCode.InsufficientCollateral]: "InsufficientCollateral",
  [ReasonCode.AdmissionOther]: "AdmissionOther",
  [ReasonCode.NoOppositePrice]: "NoOppositePrice",
  [ReasonCode.CollarOverflow]: "CollarOverflow",
  [ReasonCode.OrderIdExhausted]: "OrderIdExhausted",
  [ReasonCode.BookRefused]: "BookRefused",
  [ReasonCode.PriceBand]: "PriceBand",
  [ReasonCode.LeafRefused]: "LeafRefused",
  [ReasonCode.UnknownOrder]: "UnknownOrder",
  [ReasonCode.NotOwner]: "NotOwner",
  [ReasonCode.SessionNotOpen]: "SessionNotOpen",
  [ReasonCode.SessionAccountMismatch]: "SessionAccountMismatch",
  [ReasonCode.IngressFull]: "IngressFull",
  [ReasonCode.SessionLimit]: "SessionLimit",
  [ReasonCode.InvalidClOrdId]: "InvalidClOrdId",
  [ReasonCode.InvalidPrice]: "InvalidPrice",
  [ReasonCode.InvalidQuantity]: "InvalidQuantity",
  [ReasonCode.UnknownOrderRef]: "UnknownOrderRef",
  [ReasonCode.Unsupported]: "Unsupported",
  [ReasonCode.RunEnded]: "RunEnded",
  [ReasonCode.NotLoggedOn]: "NotLoggedOn",
  [ReasonCode.NotAuthorized]: "NotAuthorized",
  [ReasonCode.UnknownAccount]: "UnknownAccount",
  [ReasonCode.NotExternal]: "NotExternal",
  [ReasonCode.ReduceOnly]: "ReduceOnly",
  [ReasonCode.PostOnlyWouldCross]: "PostOnlyWouldCross",
  [ReasonCode.ReduceOnlyWouldIncrease]: "ReduceOnlyWouldIncrease",
  [ReasonCode.UnknownPosition]: "UnknownPosition",
  [ReasonCode.PositionSide]: "PositionSide",
  [ReasonCode.InvalidDisplayQty]: "InvalidDisplayQty",
};

/**
 * Look up the canonical S1 reason name for a numeric code (`0..36`).
 */
export function reasonCodeName(code: number): string | undefined {
  return REASON_CODE_NAMES[code];
}

// ---------------------------------------------------------------------------
// Hedge Mode Types & Cross-Protocol Helpers
// ---------------------------------------------------------------------------

/**
 * How the account holds derivatives: `oneWay` (one net position per instrument)
 * or `hedge` (separate long and short legs per derivative).
 */
export type PositionMode = "oneWay" | "hedge";

/**
 * Derivative leg in hedge mode: `long` or `short`.
 */
export type PositionSide = "long" | "short";

/**
 * Reasons a `setPositionMode` request can be rejected (`409` on REST or `positionModeRejected` on WS).
 */
export type PositionModeRejectReason =
  | "OpenPosition"
  | "LiveOrder"
  | "OpenTrigger"
  | "UnknownAccount";

/**
 * Request and response body for `GET` and `PUT /api/v1/account/position-mode`.
 */
export interface PositionModeBody {
  readonly mode: PositionMode;
}

const POSITION_MODE_REJECT_REASON_SET: ReadonlySet<string> = new Set<PositionModeRejectReason>([
  "OpenPosition",
  "LiveOrder",
  "OpenTrigger",
  "UnknownAccount",
]);

/**
 * Type guard checking whether a reason string is a known {@link PositionModeRejectReason}.
 */
export function isPositionModeRejectReason(
  value: string | undefined,
): value is PositionModeRejectReason {
  return value !== undefined && POSITION_MODE_REJECT_REASON_SET.has(value);
}

/**
 * FIX 4.4 `PositionEffect (77)` values supported by Xynthex (`O` = open, `C` = close).
 */
export type FixPositionEffect = "O" | "C";

/**
 * Map a side (`"buy"`/`"sell"` or FIX `"1"`/`"2"`) and {@link PositionSide} to FIX `PositionEffect (77)`:
 * `buy + long = "O"`, `buy + short = "C"`, `sell + long = "C"`, `sell + short = "O"`.
 */
export function positionSideToFixEffect(
  side: WsSide | "1" | "2",
  positionSide: PositionSide,
): FixPositionEffect {
  const isBuy = side === "buy" || side === "1";
  if (isBuy) {
    return positionSide === "long" ? "O" : "C";
  }
  return positionSide === "long" ? "C" : "O";
}

/**
 * Derive {@link PositionSide} from FIX `Side (54)` (`"buy"`/`"sell"` or `"1"`/`"2"`)
 * and `PositionEffect (77)` (`"O"` or `"C"`). Returns `undefined` when absent or unknown.
 */
export function positionSideFromFixEffect(
  side: string | undefined,
  positionEffect: string | undefined,
): PositionSide | undefined {
  if (positionEffect !== "O" && positionEffect !== "C") {
    return undefined;
  }
  const isBuy = side === "buy" || side === "1";
  const isSell = side === "sell" || side === "2";
  if (!isBuy && !isSell) {
    return undefined;
  }
  if (isBuy) {
    return positionEffect === "O" ? "long" : "short";
  }
  return positionEffect === "C" ? "long" : "short";
}

// ---------------------------------------------------------------------------
// SBE Wire Enumerations (uint8 values)
// ---------------------------------------------------------------------------

export const SbeScope = {
  Instruments: 0,
  All: 1,
  Reference: 2,
  Definitions: 3,
} as const;
export type SbeScopeValue = (typeof SbeScope)[keyof typeof SbeScope];

export const SbeSide = {
  Buy: 0,
  Sell: 1,
} as const;
export type SbeSideValue = (typeof SbeSide)[keyof typeof SbeSide];

export const SbeOrdType = {
  Limit: 0,
  Market: 1,
} as const;
export type SbeOrdTypeValue = (typeof SbeOrdType)[keyof typeof SbeOrdType];

export const SbeTif = {
  Gtc: 0,
  Ioc: 1,
  Fok: 2,
} as const;
export type SbeTifValue = (typeof SbeTif)[keyof typeof SbeTif];

export const SbeCancelBy = {
  OrderId: 0,
  ClOrdId: 1,
} as const;
export type SbeCancelByValue = (typeof SbeCancelBy)[keyof typeof SbeCancelBy];

export const SbeCod = {
  AccountDefault: 0,
  On: 1,
  Off: 2,
} as const;
export type SbeCodValue = (typeof SbeCod)[keyof typeof SbeCod];

export const SbeTriggerSource = {
  Last: 0,
  Mark: 1,
  Index: 2,
} as const;
export type SbeTriggerSourceValue = (typeof SbeTriggerSource)[keyof typeof SbeTriggerSource];

export const SbeTriggerOp = {
  AtOrAbove: 0,
  AtOrBelow: 1,
} as const;
export type SbeTriggerOpValue = (typeof SbeTriggerOp)[keyof typeof SbeTriggerOp];

export const SbeInstrumentKind = {
  Spot: 0,
  Future: 1,
  Perpetual: 2,
  Option: 3,
} as const;
export type SbeInstrumentKindValue = (typeof SbeInstrumentKind)[keyof typeof SbeInstrumentKind];

export const SbePutCall = {
  None: 0,
  Call: 1,
  Put: 2,
} as const;
export type SbePutCallValue = (typeof SbePutCall)[keyof typeof SbePutCall];

export const SbeInstrumentStatus = {
  Active: 0,
  Halted: 1,
  Settling: 2,
  Expired: 3,
} as const;
export type SbeInstrumentStatusValue =
  (typeof SbeInstrumentStatus)[keyof typeof SbeInstrumentStatus];

export const SbeOrderStatus = {
  New: 0,
  PartiallyFilled: 1,
  Filled: 2,
  Cancelled: 3,
  Rejected: 4,
  Replaced: 5,
} as const;
export type SbeOrderStatusValue = (typeof SbeOrderStatus)[keyof typeof SbeOrderStatus];

export const SbeLiquidity = {
  Maker: 0,
  Taker: 1,
} as const;
export type SbeLiquidityValue = (typeof SbeLiquidity)[keyof typeof SbeLiquidity];

export const SbeTerminal = {
  Filled: 0,
  Cancelled: 1,
} as const;
export type SbeTerminalValue = (typeof SbeTerminal)[keyof typeof SbeTerminal];

export const SbeCancelReason = {
  Requested: 0,
  IocRemainder: 1,
  EngineAbort: 2,
  ResidualRefused: 3,
  SelfTradePrevention: 4,
  MassCancel: 5,
  Liquidation: 6,
  AutoDeleverage: 7,
  ReplaceRejected: 8,
  SessionClose: 9,
  ReduceOnly: 10,
  Expired: 11,
  PriceBand: 12,
} as const;
export type SbeCancelReasonValue = (typeof SbeCancelReason)[keyof typeof SbeCancelReason];

export const EXEC_INST_POST_ONLY = 0x01;
export const EXEC_INST_REDUCE_ONLY = 0x02;
export const EXEC_INST_LONG_LEG = 0x04;
export const EXEC_INST_SHORT_LEG = 0x08;

export const SbePositionSide = {
  None: 0,
  Long: 1,
  Short: 2,
} as const;
export type SbePositionSideValue = (typeof SbePositionSide)[keyof typeof SbePositionSide];

/**
 * Convert an optional {@link PositionSide} to its SBE `uint8` wire value (`0=none, 1=long, 2=short`).
 */
export function positionSideToSbe(side: PositionSide | undefined): SbePositionSideValue {
  if (side === "long") {
    return SbePositionSide.Long;
  }
  if (side === "short") {
    return SbePositionSide.Short;
  }
  return SbePositionSide.None;
}

/**
 * Convert an SBE `uint8` `positionSide` wire value (`0=none, 1=long, 2=short`) to {@link PositionSide} or `undefined`.
 */
export function positionSideFromSbe(code: number): PositionSide | undefined {
  if (code === SbePositionSide.Long) {
    return "long";
  }
  if (code === SbePositionSide.Short) {
    return "short";
  }
  return undefined;
}

export const SbeTriggerRejectReason = {
  UnknownAccount: 0,
  UnknownInstrument: 1,
  Invalid: 2,
  DuplicateClOrdId: 3,
  UnknownTrigger: 4,
  NotOwner: 5,
  Session: 6,
  QuantityOutOfRange: 7,
  PositionSide: 8,
} as const;
export type SbeTriggerRejectReasonValue =
  (typeof SbeTriggerRejectReason)[keyof typeof SbeTriggerRejectReason];

export const SBE_TRIGGER_REJECT_REASON_NAMES: Readonly<Record<number, string>> = {
  [SbeTriggerRejectReason.UnknownAccount]: "UnknownAccount",
  [SbeTriggerRejectReason.UnknownInstrument]: "UnknownInstrument",
  [SbeTriggerRejectReason.Invalid]: "Invalid",
  [SbeTriggerRejectReason.DuplicateClOrdId]: "DuplicateClOrdId",
  [SbeTriggerRejectReason.UnknownTrigger]: "UnknownTrigger",
  [SbeTriggerRejectReason.NotOwner]: "NotOwner",
  [SbeTriggerRejectReason.Session]: "Session",
  [SbeTriggerRejectReason.QuantityOutOfRange]: "QuantityOutOfRange",
  [SbeTriggerRejectReason.PositionSide]: "PositionSide",
};

/**
 * Look up the canonical SBE `TriggerRejected` (template 126) reason name (`0..8`).
 */
export function sbeTriggerRejectReasonName(code: number): string | undefined {
  return SBE_TRIGGER_REJECT_REASON_NAMES[code];
}

export const MassCancelScope = {
  All: 0,
  Instrument: 1,
} as const;
export type MassCancelScopeValue = (typeof MassCancelScope)[keyof typeof MassCancelScope];

export const MassCancelSide = {
  Buy: 0,
  Sell: 1,
  Both: 2,
} as const;
export type MassCancelSideValue = (typeof MassCancelSide)[keyof typeof MassCancelSide];

export const MassCancelOutcome = {
  Applied: 0,
  Rejected: 1,
} as const;
export type MassCancelOutcomeValue = (typeof MassCancelOutcome)[keyof typeof MassCancelOutcome];

export const SbeCloseReason = {
  Logout: 0,
  Disconnect: 1,
  HeartbeatTimeout: 2,
  SlowConsumer: 3,
  Operator: 4,
} as const;
export type SbeCloseReasonValue = (typeof SbeCloseReason)[keyof typeof SbeCloseReason];

export const SbeLiquidationState = {
  Started: 0,
  Finished: 1,
} as const;
export type SbeLiquidationStateValue =
  (typeof SbeLiquidationState)[keyof typeof SbeLiquidationState];

export const SbeLiquidationOutcome = {
  None: 0,
  Recovered: 1,
  Open: 2,
  Uncovered: 3,
  PlanUnavailable: 4,
  ClosedCovered: 5,
  ClosedByAdl: 6,
} as const;
export type SbeLiquidationOutcomeValue =
  (typeof SbeLiquidationOutcome)[keyof typeof SbeLiquidationOutcome];

export const FixpFlowType = {
  Idempotent: 1,
  Unsequenced: 2,
} as const;
export type FixpFlowTypeValue = (typeof FixpFlowType)[keyof typeof FixpFlowType];

// ---------------------------------------------------------------------------
// Account & Auth API Types (/auth/*)
// ---------------------------------------------------------------------------

/**
 * Maximum cash or base deposit per request in quanta (`10^15`).
 */
export const MAX_DEPOSIT_QUANTA = 1_000_000_000_000_000n;

/**
 * Trading role assigned to an account or API key.
 */
export type AccountRole = "retail" | "market_maker" | "admin";

/**
 * Scope controlling which Xynthex APIs an API key may access.
 */
export type KeyScope = "trade" | "account";

/**
 * Account origin type (`google` OIDC or temporary `guest`).
 */
export type UserKind = "google" | "guest";

/**
 * `GET /auth/health` response.
 */
export interface HealthAnswer {
  readonly status: string;
}

/**
 * `GET /auth/config` public discovery response (camelCase).
 */
export interface PublicConfig {
  readonly apiOrigin: string;
  readonly fixEndpoint: string;
  readonly googleEnabled: boolean;
  readonly guestEnabled: boolean;
  readonly sbeMdEndpoint: string;
  readonly sbeOeEndpoint: string;
}

/**
 * Backwards-compatible alias for {@link PublicConfig}.
 */
export type AuthConfig = PublicConfig;

/**
 * Public trading gateway endpoints embedded in `CreatedApiKey` (`snake_case` on wire).
 */
export interface PublicEndpoints {
  readonly api_origin: string;
  readonly fix_endpoint: string;
  readonly sbe_oe_endpoint: string;
  readonly sbe_md_endpoint: string;
}

/**
 * Signed-in user and trading account view (`camelCase` on wire).
 */
export interface UserView {
  readonly id: string;
  readonly accountId: number;
  readonly senderCompId: string;
  readonly kind: UserKind;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly role: AccountRole;
  readonly cancelOnDisconnect: boolean;
  readonly isAdmin: boolean;
  readonly expiresAt: number | null;
}

/**
 * Stored API key metadata (`snake_case` on wire; never contains the secret token).
 */
export interface ApiKeyRecord {
  readonly id: string;
  readonly user_id: string;
  readonly label: string;
  readonly prefix: string;
  readonly suffix: string;
  readonly role: AccountRole;
  readonly scopes?: readonly KeyScope[];
  readonly expires_at: number;
  readonly revoked_at: number | null;
  readonly created_at: number;
}

/**
 * `GET /auth/api-keys` response.
 */
export interface ApiKeyList {
  readonly keys: readonly ApiKeyRecord[];
}

/**
 * `POST /auth/api-keys` response. Top-level fields are `camelCase`; nested
 * `key` and `endpoints` are `snake_case`.
 */
export interface CreatedApiKey {
  readonly key: ApiKeyRecord;
  readonly token: string;
  readonly senderCompId: string;
  readonly endpoints: PublicEndpoints;
  readonly capped: boolean;
  /** Redacted string representation when returned by `AuthClient.createApiKey()`. */
  toString(): string;
}

/**
 * `POST /auth/gateway-token` response (`camelCase` on wire).
 */
export interface GatewayToken {
  readonly token: string;
  readonly accountId: number;
  readonly senderCompId: string;
  readonly expiresAt: number;
  /** Redacted string representation when returned by `AuthClient.gatewayToken()`. */
  toString(): string;
}

/**
 * `POST /auth/deposit` response (`camelCase` on wire; `cash` and `base` are exact `bigint` quanta).
 */
export interface DepositAccepted {
  readonly accepted: boolean;
  readonly accountId: number;
  readonly cash: bigint;
  readonly base: bigint;
}

/**
 * `POST /auth/logout` response.
 */
export interface LoggedOut {
  readonly ok: boolean;
}

/**
 * `DELETE /auth/api-keys/{id}` response.
 */
export interface Revoked {
  readonly revoked: boolean;
}

/**
 * Request body for `PATCH /auth/account` (`snake_case` on wire).
 */
export interface UpdateAccountBody {
  readonly role?: AccountRole;
  readonly cancel_on_disconnect?: boolean;
}

/**
 * Request body for `POST /auth/api-keys` (`snake_case` on wire).
 */
export interface CreateApiKeyBody {
  readonly label: string;
  readonly role?: AccountRole;
  readonly ttl_days?: number;
  readonly scopes?: readonly KeyScope[];
}

/**
 * Request body for `POST /auth/deposit`. Amounts are exact `bigint` quanta in `0n..=10^15n`.
 */
export interface DepositBody {
  readonly cash?: bigint;
  readonly base?: bigint;
}

// ---------------------------------------------------------------------------
// REST API Types (/auth/config & /api/v1/*)
// ---------------------------------------------------------------------------

export type RunPhase = "starting" | "live" | "sealing" | "ended";

export type VerificationStatus = "verifying" | "verified" | "mismatch" | "unverifiable";

export type WaitingFor = "verification";

export type FeeBasis = "notional" | "underlyingCapped" | "premium";

export interface EconomicsFee {
  readonly makerBps: DecimalString;
  readonly takerBps: DecimalString;
  readonly basis: FeeBasis;
  readonly cap?: DecimalString;
}

export interface EconomicsFees {
  readonly linear: EconomicsFee;
  readonly option: EconomicsFee;
}

export interface EconomicsPm {
  readonly imPriceMoves: readonly DecimalString[];
  readonly mmPriceMoves: readonly DecimalString[];
  readonly volMoves: readonly DecimalString[];
  readonly shortOptionFloorIm: DecimalString;
  readonly shortOptionFloorMm: DecimalString;
  readonly linearSpreadFloorIm: DecimalString;
  readonly linearSpreadFloorMm: DecimalString;
}

export interface EconomicsMargin {
  readonly rule: string;
  readonly imRate: DecimalString;
  readonly mmRate: DecimalString;
  readonly optIm: DecimalString;
  readonly optFloor: DecimalString;
  readonly pm?: EconomicsPm;
}

export interface Economics {
  readonly fees: EconomicsFees;
  readonly margin: EconomicsMargin;
}

export interface PreviousRunStatus {
  readonly runId: string;
  readonly verification: VerificationStatus;
  readonly outputHash?: string;
  readonly reason?: string;
}

export interface HistoryStatus {
  readonly state: "ok" | "warning" | "failed";
  readonly written: U64String;
  readonly dropped: U64String;
  readonly skipped: U64String;
  readonly restartStreak: U64String;
  readonly accountDropped: U64String;
  readonly failed: string | null;
}

export interface ArbitragePackages {
  readonly started: U64String;
  readonly executed: U64String;
}

export interface StatusAnswer {
  readonly runId: string;
  readonly phase: RunPhase;
  readonly sealed: boolean;
  readonly k?: DecimalString;
  readonly t?: U64String;
  readonly startT?: U64String;
  readonly endT?: U64String;
  readonly startWall?: U64String;
  readonly endWall?: U64String;
  readonly previous?: PreviousRunStatus;
  readonly verifyMismatch?: number;
  readonly verifyUnverifiable?: number;
  readonly waitingFor?: WaitingFor;
  readonly waitingOn?: string;
  readonly arbitrage?: ArbitragePackages;
  readonly history?: HistoryStatus;
}

export type RunStatus = "running" | "ended" | "interrupted";

export interface RunRow {
  readonly runId: string;
  readonly status: RunStatus;
  readonly startWall: U64String;
  readonly endWall: U64String | null;
  readonly startT: U64String;
  readonly endT: U64String | null;
}

export interface RunsQuery {
  readonly before?: BigIntInput;
  readonly limit?: number;
}

export interface RunsAnswer {
  readonly runs: readonly RunRow[];
  readonly next: U64String | null;
}

export interface RunAnswer {
  readonly runId: string;
  readonly phase: RunPhase;
  readonly sealed: boolean;
  readonly k?: DecimalString;
  readonly t?: U64String;
  readonly startT?: U64String;
  readonly endT?: U64String;
  readonly startWall?: U64String;
  readonly endWall?: U64String;
  readonly previous?: PreviousRunStatus;
  readonly verifyMismatch?: number;
  readonly verifyUnverifiable?: number;
  readonly waitingFor?: WaitingFor;
  readonly waitingOn?: string;
  readonly cashDecimals: number;
  readonly xyzQuantum: DecimalString;
  readonly economics?: Economics;
  readonly lagNs: U64String;
  readonly lateCount: U64String;
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
}

export type InstrumentKind = "Spot" | "Future" | "Perpetual" | "Option";

export type PutCall = "None" | "Call" | "Put";

export type InstrumentStatus = "Active" | "Halted" | "Settling" | "Expired";

export type BookSide = "bid" | "ask";

export type Timeframe = "1s" | "5s" | "15s" | "1m" | "5m" | "15m" | "1h" | "4h" | "1d";

export type GapReason =
  | "overflow"
  | "crash"
  | "shutdown"
  | "resubscribe"
  | "relisted"
  | "retained"
  | "restart"
  | "skipped";

export interface InstrumentDefinition {
  readonly type: "instrumentDefinition";
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
  readonly defSeq: U64String;
  readonly eventT: U64String;
  readonly instrument: number;
  readonly symbol: string;
  readonly kind: InstrumentKind;
  readonly underlying: string;
  readonly quote: string;
  readonly settlement: string;
  readonly contractSize: DecimalString;
  readonly tick: DecimalString;
  readonly lot: DecimalString;
  readonly minQty: U64String;
  readonly maxQty: U64String;
  readonly feeSchedule: number;
  readonly expiry: U64String;
  readonly listingTime: U64String;
  readonly settlementWindow?: U64String;
  readonly strike: DecimalString;
  readonly putCall: PutCall;
  readonly status: InstrumentStatus;
}

export interface PastInstrument {
  readonly symbol: string;
  readonly kind: InstrumentKind;
  readonly underlying: string;
  readonly quote: string;
  readonly settlement: string;
  readonly expiry: U64String;
  readonly strike: DecimalString;
  readonly putCall: PutCall;
  readonly tick: DecimalString;
  readonly lot: DecimalString;
  readonly contractSize: DecimalString;
  readonly status: InstrumentStatus | null;
  readonly statusT: U64String | null;
  readonly lastInstrument: number;
}

export interface InstrumentsAnswer {
  readonly runId: string;
  readonly defSeq: U64String;
  readonly instruments: readonly InstrumentDefinition[];
  readonly past?: readonly PastInstrument[];
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
}

export interface InstrumentAnswer {
  readonly instrument: InstrumentDefinition;
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
}

export interface ForwardPoint {
  readonly expiry: U64String;
  readonly eventT: U64String;
  readonly value: DecimalString;
}

export interface FixingPoint {
  readonly expiry: U64String;
  readonly k: U64String;
  readonly value: DecimalString;
}

export interface RefIndex {
  readonly eventT: U64String;
  readonly value: DecimalString;
  readonly stale: boolean;
}

export interface RefSnapshot {
  readonly type: "refSnapshot";
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
  readonly refSeq: U64String;
  readonly index: RefIndex | null;
  readonly forwards: readonly ForwardPoint[];
  readonly fixings: readonly FixingPoint[];
}

export interface SettlementPrice {
  readonly expiry: U64String;
  readonly price: DecimalString;
}

export interface ReferenceAnswer {
  readonly reference: RefSnapshot;
  readonly settlements: readonly SettlementPrice[];
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
}

export interface MarkGreeks {
  readonly forward: DecimalString;
  readonly iv?: DecimalString;
  readonly delta: DecimalString;
  readonly gamma: DecimalString;
  readonly vega: DecimalString;
  readonly theta: DecimalString;
}

export interface MarksQuery {
  readonly includeGreeks?: boolean;
}

export interface Mark {
  readonly instrument: number;
  readonly instSeq: U64String;
  readonly value: DecimalString;
  readonly openInterest: U64String | null;
  readonly status: InstrumentStatus;
  readonly greeks?: MarkGreeks;
}

export interface MarksAnswer {
  readonly marks: readonly Mark[];
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
}

export interface Funding {
  readonly t: U64String;
  readonly rate: DecimalString;
  readonly premium: DecimalString;
  readonly interest: DecimalString;
  readonly mark: DecimalString;
}

export interface PredictedFunding {
  readonly rate: DecimalString;
  readonly premium: DecimalString;
  readonly interest: DecimalString;
  readonly nextFundingT: U64String;
}

export interface FundingAnswer {
  readonly instrument: number;
  readonly funding: Funding | null;
  readonly predicted: PredictedFunding | null;
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
}

export interface LevelOrder {
  readonly orderId: U64String;
  readonly qty: U64String;
}

export interface BookLevel {
  readonly side: BookSide;
  readonly price: U128String;
  readonly qty: U64String;
  readonly orders?: readonly LevelOrder[] | null;
}

export interface BookQuery {
  readonly orders?: boolean;
}

export interface BookSnapshot {
  readonly type: "bookSnapshot";
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
  readonly instrument: number;
  readonly instSeq: U64String;
  readonly part: number;
  readonly lastPart: boolean;
  readonly levels: readonly BookLevel[];
}

export interface BookAnswer {
  readonly book: BookSnapshot;
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
}

export interface Trade {
  readonly tradeId: U64String;
  readonly price: U128String;
  readonly qty: U64String;
  readonly takerSide: BookSide;
}

export interface TradesAnswer {
  readonly instrument: number;
  readonly trades: readonly Trade[];
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
}

export interface Bar {
  readonly t: U64String;
  readonly open: U128String;
  readonly high: U128String;
  readonly low: U128String;
  readonly close: U128String;
  readonly volume: U64String;
  readonly pq: U128String;
  readonly trades: number;
}

export interface Gap {
  readonly from: U64String;
  readonly to: U64String;
  readonly reason: GapReason;
  readonly releases: U64String;
}

export interface CandlesAnswer {
  readonly instrument: number | null;
  readonly symbol?: string;
  readonly tf: Timeframe;
  readonly bars: readonly Bar[];
  readonly older: boolean;
  readonly instSeq: U64String;
  readonly tradeId: U64String;
  readonly sinceT: U64String;
  readonly totalVolume: U64String;
  readonly totalPq: U128String;
  readonly viewSeq?: U64String;
  readonly complete?: boolean;
  readonly dropped?: U64String;
  readonly runId?: string;
  readonly runStart?: U64String;
  readonly gaps: readonly Gap[];
  readonly segment?: string;
  readonly feedSeq?: U64String;
  readonly releaseT?: U64String;
}

export interface IndexBar {
  readonly t: U64String;
  readonly open: DecimalString;
  readonly high: DecimalString;
  readonly low: DecimalString;
  readonly close: DecimalString;
}

export interface IndexAnswer {
  readonly tf: Timeframe;
  readonly bars: readonly IndexBar[];
  readonly older: boolean;
  readonly gaps: readonly Gap[];
}

export interface TriggerRow {
  readonly triggerId: U64String;
  readonly clOrdId: U64String;
  readonly session: number;
  readonly instrument: number;
  readonly side: "buy" | "sell";
  readonly positionSide?: PositionSide;
  readonly qty: U64String;
  readonly source: "last" | "mark" | "index";
  readonly op: "atOrAbove" | "atOrBelow";
  readonly level: U128String;
  readonly ordType: "limit" | "market";
  readonly price: U128String;
  readonly tif: "gtc" | "ioc" | "fok" | "";
  readonly reduceOnly: boolean;
  /** Shared OCO group identifier (`"0"` if none). Manually cancelling one leg does not cancel the other. */
  readonly oco: U64String;
}

export interface TriggersAnswer {
  readonly triggers: readonly TriggerRow[];
}

export interface EquityPoint {
  readonly t: U64String;
  readonly equity: I128String;
}

export interface EquityAnswer {
  readonly equity: readonly EquityPoint[];
}

export interface TradesQuery {
  readonly limit?: number;
}

export interface CandlesQuery {
  readonly tf?: string;
  readonly from?: BigIntInput;
  readonly to?: BigIntInput;
  readonly limit?: number;
  readonly segment?: string;
}

export interface IndexQuery {
  readonly tf?: string;
  readonly from?: BigIntInput;
  readonly to?: BigIntInput;
  readonly limit?: number;
  readonly segment?: string;
}

export interface NewOrderBody {
  readonly clOrdId: BigIntInput;
  readonly instrument?: number;
  readonly symbol?: string;
  readonly side: WsSide;
  readonly qty: BigIntInput;
  readonly ordType: WsOrdType;
  readonly price?: BigIntInput | null;
  readonly tif?: WsTif | null;
  readonly postOnly?: boolean;
  readonly reduceOnly?: boolean;
  readonly positionSide?: PositionSide;
  readonly displayQty?: BigIntInput;
}

export interface ReplaceBody {
  readonly price: BigIntInput;
  readonly qty: BigIntInput;
}

export interface PlaceTriggerBody {
  readonly clOrdId: BigIntInput;
  readonly instrument: number;
  readonly side: WsSide;
  readonly qty: BigIntInput;
  readonly source: WsTriggerSource;
  readonly op: WsTriggerOp;
  readonly level: BigIntInput;
  readonly ordType: WsOrdType;
  readonly price?: BigIntInput | null;
  readonly tif?: WsTif | null;
  readonly reduceOnly?: boolean;
  /** Shared OCO group identifier (omit or `null` if none). Manually cancelling one leg does not cancel the other. */
  readonly oco?: BigIntInput | null;
  readonly positionSide?: PositionSide;
}

export interface MassCancelQuery {
  readonly instrument?: number;
  readonly side?: WsSide;
  readonly triggers?: boolean;
}

export interface FillsQuery {
  readonly from?: BigIntInput;
  readonly limit?: number;
  readonly adl?: boolean;
  readonly runId?: string;
}

export interface OpenOrder {
  readonly orderId: U64String;
  readonly clOrdId: U64String;
  readonly session: number;
  readonly instrument: number;
  readonly side: WsSide;
  readonly positionSide?: PositionSide;
  readonly displayQty?: U64String;
  readonly price: U128String;
  readonly leaves: U64String;
  readonly cumQty: U64String;
  readonly status: "new" | "partiallyFilled";
}

export interface OrdersAnswer {
  readonly orders: readonly OpenOrder[];
}

export interface OrderView {
  readonly order: OpenOrder | null;
  readonly reports: readonly OrderReport[];
}

export interface OrderAnswer {
  readonly outcome: "accepted" | "rejected" | "pending";
  readonly reason?: string;
  readonly param?: string;
  readonly detail?: string;
  readonly orderId?: U64String;
  readonly clOrdId?: U64String;
  readonly triggerId?: U64String;
  readonly positionSide?: PositionSide;
  readonly status?: string;
  readonly cumQty?: U64String;
  readonly leaves?: U64String;
  readonly reports: readonly OrderReport[];
}

export interface MassCancelAnswer {
  readonly outcome: "accepted" | "rejected" | "pending";
  readonly reason?: string;
  readonly param?: string;
  readonly detail?: string;
  readonly orders?: number;
  readonly triggersCancelled?: number;
  readonly reports: readonly OrderReport[];
}

export interface FillsAnswer {
  readonly runId?: string;
  readonly fills: readonly FillRow[];
  readonly through: U64String;
  readonly latest: U64String;
  readonly oldest?: U64String;
}

export interface SessionAnswer {
  readonly session: number | null;
  readonly cod: string | null;
  readonly closed?: boolean;
}

export interface ClosedTotals {
  readonly realised: I128String;
  readonly fees: I128String;
  readonly funding: I128String;
}

export interface CollateralTotals {
  readonly seq: U64String;
  readonly t: U64String;
  readonly cash: I128String;
  readonly xyz: I128String;
  readonly equity: I128String;
  readonly collateral: I128String;
  readonly im: I128String;
  readonly mm: I128String;
  readonly closed?: ClosedTotals;
}

export type LiquidationState = "started" | "ended";

export type LiquidationOutcome =
  | "none"
  | "recovered"
  | "open"
  | "uncovered"
  | "planUnavailable"
  | "closedCovered"
  | "closedByAdl";

export interface Liquidation {
  readonly state: LiquidationState;
  readonly outcome: LiquidationOutcome;
  readonly seq: U64String;
  readonly t: U64String;
}

export interface SettledRow {
  readonly seq: U64String;
  readonly t: U64String;
  readonly instrument: number;
  readonly positionSide?: PositionSide;
  readonly lots: SignedLotsString;
  readonly price: DecimalString;
  readonly cash: I128String;
  readonly atRunStart?: string;
}

export interface Greeks {
  readonly delta: DecimalString;
  readonly gamma: DecimalString;
  readonly vega: DecimalString;
  readonly theta: DecimalString;
}

export interface PositionGreeks {
  readonly forward: DecimalString;
  readonly iv?: DecimalString;
  readonly unit: Greeks;
  readonly position: Greeks;
}

export interface UnderlyingGreeks {
  readonly underlying: string;
  readonly delta: DecimalString;
  readonly gamma: DecimalString;
  readonly vega: DecimalString;
  readonly theta: DecimalString;
}

export interface PositionView {
  readonly positionId: string;
  readonly instrument: number;
  readonly positionSide?: PositionSide;
  readonly lots: SignedLotsString;
  readonly basis: I128String;
  readonly realised: I128String;
  readonly fees: I128String;
  readonly funding: I128String;
  readonly entryPrice?: DecimalString;
  readonly mark?: DecimalString;
  readonly upnl?: I128String;
  readonly im?: I128String;
  readonly mm?: I128String;
  readonly greeks?: PositionGreeks;
}

export interface AccountPreviousRun {
  readonly runId: string;
  readonly realised: I128String;
  readonly fees: I128String;
  readonly funding: I128String;
}

export interface AccountAnswer {
  readonly seq: U64String;
  readonly t: U64String;
  readonly positionMode?: PositionMode;
  readonly positionCount: number;
  readonly collateral: CollateralTotals | null;
  readonly liquidation: Liquidation | null;
  readonly settled: readonly SettledRow[];
  readonly previousRun?: AccountPreviousRun;
}

export interface PositionsQuery {
  readonly instrument?: number;
  readonly underlying?: string;
  readonly kind?: string;
  readonly positionId?: readonly string[];
  readonly ids?: string;
  readonly limit?: number;
  readonly cursor?: string;
  readonly includeGreeks?: boolean;
}

export interface PositionsAnswer {
  readonly seq: U64String;
  readonly t: U64String;
  readonly positions: readonly PositionView[];
  readonly next: string | null;
  readonly missing?: readonly string[];
  readonly greeks?: readonly UnderlyingGreeks[];
}

export interface PositionAnswer {
  readonly seq: U64String;
  readonly t: U64String;
  readonly position: PositionView;
}

// ---------------------------------------------------------------------------
// WebSocket Wire Types (Client -> Server & Server -> Client)
// ---------------------------------------------------------------------------

export type WsSubscribeScope = "instruments" | "all" | "reference" | "definitions" | "account";
export type WsUnsubscribeScope = "instruments" | "all" | "reference" | "definitions";
export type WsCod = "accountDefault" | "on" | "off";
export type WsSide = "buy" | "sell";
export type WsOrdType = "limit" | "market";
export type WsTif = "gtc" | "ioc" | "fok";
export type WsTriggerTif = WsTif | "";
export type WsCancelBy = "orderId" | "clOrdId";
export type WsTriggerSource = "last" | "mark" | "index";
export type WsTriggerOp = "atOrAbove" | "atOrBelow";
export type WsCancelReason =
  | "requested"
  | "iocRemainder"
  | "engineAbort"
  | "residualRefused"
  | "selfTradePrevention"
  | "massCancel"
  | "liquidation"
  | "autoDeleverage"
  | "replaceRejected"
  | "sessionClose"
  | "reduceOnly"
  | "expired"
  | "priceBand";

export interface WsHelloFrame {
  readonly type: "hello";
  readonly protocol: number;
  readonly token: string;
}

export interface WsSubscribeFrame {
  readonly type: "subscribe";
  readonly id: number;
  readonly scope: WsSubscribeScope;
  readonly instruments?: readonly number[];
  readonly greeks?: boolean;
  readonly orders?: boolean;
}

export interface WsUnsubscribeFrame {
  readonly type: "unsubscribe";
  readonly id: number;
  readonly scope: WsUnsubscribeScope;
  readonly instruments?: readonly number[];
}

export interface WsOpenSessionFrame {
  readonly type: "openSession";
  readonly id: number;
  readonly cod: WsCod;
  readonly takeover?: boolean;
}

export interface WsCloseSessionFrame {
  readonly type: "closeSession";
}

export interface WsNewOrderFrame {
  readonly type: "newOrder";
  readonly reqId: U64String;
  readonly clOrdId: U64String;
  readonly instrument: number;
  readonly side: WsSide;
  readonly qty: U64String;
  readonly ordType: WsOrdType;
  readonly price: U128String;
  readonly tif: WsTif;
  readonly postOnly?: boolean;
  readonly reduceOnly?: boolean;
  readonly positionSide?: PositionSide;
  readonly displayQty?: U64String;
}

export interface WsCancelOrderFrame {
  readonly type: "cancelOrder";
  readonly reqId: U64String;
  readonly by: WsCancelBy;
  readonly orderId: U64String;
  readonly clOrdId: U64String;
}

export interface WsReplaceOrderFrame {
  readonly type: "replaceOrder";
  readonly reqId: U64String;
  readonly by: WsCancelBy;
  readonly orderId: U64String;
  readonly clOrdId: U64String;
  readonly price: U128String;
  readonly qty: U64String;
}

export interface WsReportReplayRequestFrame {
  readonly type: "reportReplayRequest";
  readonly reqId: U64String;
  readonly from: U64String;
}

export interface WsPlaceTriggerFrame {
  readonly type: "placeTrigger";
  readonly reqId: U64String;
  readonly clOrdId: U64String;
  readonly instrument: number;
  readonly side: WsSide;
  readonly qty: U64String;
  readonly source: WsTriggerSource;
  readonly op: WsTriggerOp;
  readonly level: U128String;
  readonly ordType: WsOrdType;
  readonly price: U128String;
  readonly tif: WsTriggerTif;
  readonly reduceOnly: boolean;
  /** Shared OCO group identifier (`"0"` if none). Manually cancelling one leg does not cancel the other. */
  readonly oco: U64String;
  readonly positionSide?: PositionSide;
}

export interface WsCancelTriggerFrame {
  readonly type: "cancelTrigger";
  readonly reqId: U64String;
  readonly clOrdId: U64String;
}

export interface WsMassCancelFrame {
  readonly type: "massCancel";
  readonly reqId: U64String;
  readonly instrument?: number | null;
  readonly side?: WsSide | null;
  readonly triggers?: boolean;
}

export interface WsSetPositionModeFrame {
  readonly type: "setPositionMode";
  readonly reqId: U64String;
  readonly mode: PositionMode;
}

export type WsClientFrame =
  | WsHelloFrame
  | WsSubscribeFrame
  | WsUnsubscribeFrame
  | WsOpenSessionFrame
  | WsCloseSessionFrame
  | WsNewOrderFrame
  | WsCancelOrderFrame
  | WsReplaceOrderFrame
  | WsReportReplayRequestFrame
  | WsPlaceTriggerFrame
  | WsCancelTriggerFrame
  | WsMassCancelFrame
  | WsSetPositionModeFrame;

export interface PositionMargin {
  readonly instrument: number;
  readonly im: I128String;
  readonly mm: I128String;
}

export interface WsAccountPosition {
  readonly positionId?: string;
  readonly instrument: number;
  readonly positionSide?: PositionSide;
  readonly lots: SignedLotsString;
}

export interface WsWelcomeFrame {
  readonly type: "welcome";
  readonly protocol: number;
  readonly feed: number;
  readonly heartbeatMs: number;
  readonly account: number | null;
  readonly runId: string;
  readonly cashDecimals: number;
  readonly xyzQuantum: DecimalString;
  readonly startT?: U64String;
  readonly endT?: U64String;
  readonly economics?: Economics;
}

export interface WsErrorFrame {
  readonly type: "error";
  readonly reason: string;
  readonly id?: number;
  readonly instrument?: number;
  readonly reqId?: U64String;
  readonly clOrdId?: U64String;
}

export interface WsSubscribedFrame {
  readonly type: "subscribed";
  readonly id: number;
}

export interface WsDefinitionsEndFrame {
  readonly type: "definitionsEnd";
  readonly id: number;
  readonly defSeq: U64String;
}

export interface WsInstrumentStatusFrame {
  readonly type: "instrumentStatus";
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
  readonly defSeq: U64String;
  readonly eventT: U64String;
  readonly instrument: number;
  readonly status: InstrumentStatus;
}

export interface WsBookSnapshotFrame {
  readonly type: "bookSnapshot";
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
  readonly instrument: number;
  readonly instSeq: U64String;
  readonly part: number;
  readonly lastPart: boolean;
  readonly levels: readonly BookLevel[];
}

export interface WsBookDeltaFrame {
  readonly type: "bookDelta";
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
  readonly instrument: number;
  readonly instSeq: U64String;
  readonly levels: readonly BookLevel[];
}

export interface WsTradeFrame {
  readonly type: "trade";
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
  readonly instrument: number;
  readonly instSeq: U64String;
  readonly eventT: U64String;
  readonly tradeId: U64String;
  readonly price: U128String;
  readonly qty: U64String;
  readonly takerSide: BookSide;
}

export interface WsMarkFrame {
  readonly type: "mark";
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
  readonly instrument: number;
  readonly instSeq: U64String;
  readonly eventT: U64String;
  readonly value: DecimalString;
  readonly openInterest?: U64String;
  readonly predictedFunding?: PredictedFunding;
  readonly greeks?: MarkGreeks;
}

export interface WsFundingRateFrame {
  readonly type: "fundingRate";
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
  readonly instrument: number;
  readonly instSeq: U64String;
  readonly eventT: U64String;
  readonly rate: DecimalString;
  readonly premium: DecimalString;
  readonly interest: DecimalString;
  readonly mark: DecimalString;
}

export interface WsIndexValueFrame {
  readonly type: "indexValue";
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
  readonly refSeq: U64String;
  readonly eventT: U64String;
  readonly value: DecimalString;
  readonly stale: boolean;
}

export interface WsOptionForwardFrame {
  readonly type: "optionForward";
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
  readonly refSeq: U64String;
  readonly eventT: U64String;
  readonly expiry: U64String;
  readonly value: DecimalString;
}

export interface WsFixingFrame {
  readonly type: "fixing";
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
  readonly refSeq: U64String;
  readonly eventT: U64String;
  readonly expiry: U64String;
  readonly k: U64String;
  readonly value: DecimalString;
}

export interface WsSettlementFrame {
  readonly type: "settlement";
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
  readonly refSeq: U64String;
  readonly eventT: U64String;
  readonly expiry: U64String;
  readonly price: DecimalString;
}

export interface WsRefSnapshotFrame extends RefSnapshot {
  readonly type: "refSnapshot";
}

export interface WsReleaseEndFrame {
  readonly type: "releaseEnd";
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
}

export interface WsHeartbeatFrame {
  readonly type: "heartbeat";
  readonly feedSeq: U64String;
  readonly releaseT: U64String;
}

export interface WsRunStatusFrame {
  readonly type: "runStatus";
  readonly k: DecimalString;
  readonly lagNs: U64String;
  readonly lateCount: U64String;
  readonly sealed: boolean;
  readonly phase?: RunPhase;
  readonly t?: U64String;
  readonly startT?: U64String;
  readonly endT?: U64String;
  readonly startWall?: U64String;
  readonly endWall?: U64String;
  readonly previous?: PreviousRunStatus;
  readonly verifyMismatch?: number;
  readonly verifyUnverifiable?: number;
}

export interface WsRunEndedFrame {
  readonly type: "runEnded";
  readonly feedSeq: U64String;
}

export interface WsSessionInfoFrame {
  readonly type: "sessionInfo";
  readonly session: number;
  readonly account: number;
  readonly cod: WsCod;
  readonly cashDecimals: number;
  readonly xyzQuantum: DecimalString;
}

export interface WsReportHeader {
  readonly acctSeq: U64String;
  readonly seq: U64String;
  readonly index: number;
  readonly t: U64String;
  readonly session: number;
  readonly replayed: boolean;
}

export interface WsOrderHeader extends WsReportHeader {
  readonly orderId: U64String;
  readonly clOrdId: U64String;
  readonly instrument: number;
  readonly side: WsSide;
  readonly positionSide?: PositionSide;
  readonly cumQty: U64String;
  readonly cumCash: I128String;
  readonly leaves: U64String;
  readonly status: string;
}

export interface WsOrderAcceptedFrame extends WsOrderHeader {
  readonly type: "orderAccepted";
  readonly reqRef: U64String;
  readonly reqSession: number;
  readonly limit: U128String;
  readonly displayQty?: U64String;
}

export interface WsOrderRejectedFrame extends WsOrderHeader {
  readonly type: "orderRejected";
  readonly reqRef: U64String;
  readonly reqSession: number;
  readonly reason: string;
  readonly subCode: number;
  readonly text: string;
}

export interface WsFillFrame extends WsOrderHeader {
  readonly type: "fill";
  readonly tradeId: U64String;
  readonly liquidity: "maker" | "taker";
  readonly price: U128String;
  readonly qty: U64String;
  readonly fee?: I128String;
}

export interface WsOrderDoneFrame extends WsOrderHeader {
  readonly type: "orderDone";
  readonly terminal: "filled" | "cancelled";
  readonly cancelReason: WsCancelReason | null;
  readonly reqRef?: U64String;
  readonly reqSession?: number;
}

export interface WsOrderReplacedFrame extends WsOrderHeader {
  readonly type: "orderReplaced";
  readonly reqRef: U64String;
  readonly reqSession: number;
  readonly price: U128String;
  readonly qty: U64String;
}

export interface WsReplaceRejectedFrame extends WsOrderHeader {
  readonly type: "replaceRejected";
  readonly reqRef: U64String;
  readonly reqSession: number;
  readonly reason: string;
  readonly subCode: number;
}

export interface WsCancelRejectedFrame extends WsOrderHeader {
  readonly type: "cancelRejected";
  readonly reqRef: U64String;
  readonly reqSession: number;
  readonly reason: string;
}

export interface WsEdgeRejectFrame {
  readonly type: "edgeReject";
  readonly refTemplate: string;
  readonly reqRef: U64String;
  readonly clOrdId: U64String;
  readonly orderId: U64String;
  readonly reason: string;
  readonly text: string;
}

export interface WsReplayGapFrame {
  readonly type: "replayGap";
  readonly oldest: U64String;
}

export interface WsReplayCompleteFrame {
  readonly type: "replayComplete";
  readonly through: U64String;
  readonly latest: U64String;
}

export interface WsSessionClosedFrame extends WsReportHeader {
  readonly type: "sessionClosed";
  readonly closeReason: string;
  readonly cancelled: number;
}

export interface WsTriggerAcceptedFrame extends WsReportHeader {
  readonly type: "triggerAccepted";
  readonly reqRef: U64String;
  readonly reqSession: number;
  readonly triggerId: U64String;
  readonly clOrdId: U64String;
  readonly instrument: number;
  readonly side: WsSide;
  readonly positionSide?: PositionSide;
  readonly qty: U64String;
  readonly source: WsTriggerSource;
  readonly op: WsTriggerOp;
  readonly level: U128String;
  readonly ordType: WsOrdType;
  readonly price: U128String;
  readonly tif: WsTriggerTif;
  readonly reduceOnly: boolean;
  /** Shared OCO group identifier (`"0"` if none). Manually cancelling one leg does not cancel the other. */
  readonly oco: U64String;
}

export interface WsTriggerRejectedFrame extends WsReportHeader {
  readonly type: "triggerRejected";
  readonly reqRef: U64String;
  readonly reqSession: number;
  readonly clOrdId: U64String;
  readonly reason: string;
}

export interface WsTriggerFiredFrame extends WsReportHeader {
  readonly type: "triggerFired";
  readonly triggerId: U64String;
  readonly clOrdId: U64String;
  readonly qty: U64String;
}

export interface WsTriggerCancelledFrame extends WsReportHeader {
  readonly type: "triggerCancelled";
  readonly reqRef: U64String;
  readonly reqSession: number;
  readonly triggerId: U64String;
  readonly reason: string;
}

export interface WsTriggerDeferredFrame extends WsReportHeader {
  readonly type: "triggerDeferred";
  readonly triggerId: U64String;
}

export interface WsMassCancelReportFrame extends WsReportHeader {
  readonly type: "massCancelReport";
  readonly reqRef: U64String;
  readonly reqSession: number;
  readonly instrument: number | null;
  readonly side: WsSide | null;
  readonly triggers: boolean;
  readonly orders: number;
  readonly triggersCancelled: number;
}

export interface WsMassCancelRejectedFrame extends WsReportHeader {
  readonly type: "massCancelRejected";
  readonly reqRef: U64String;
  readonly reqSession: number;
  readonly instrument: number | null;
  readonly side: WsSide | null;
  readonly triggers: boolean;
  readonly reason: string;
}

export interface WsAdlCloseFrame extends WsReportHeader {
  readonly type: "adlClose";
  readonly instrument: number;
  readonly side: WsSide;
  readonly positionSide?: PositionSide;
  readonly lots: U64String;
  readonly position: SignedLotsString;
  readonly cash: I128String;
  readonly atMark: boolean;
}

export interface WsPositionModeChangedFrame extends WsReportHeader {
  readonly type: "positionModeChanged";
  readonly reqRef: U64String;
  readonly reqSession: number;
  readonly mode: PositionMode;
}

export interface WsPositionModeRejectedFrame extends WsReportHeader {
  readonly type: "positionModeRejected";
  readonly reqRef: U64String;
  readonly reqSession: number;
  readonly reason: PositionModeRejectReason;
}

export interface WsLiquidationStatusFrame extends WsReportHeader {
  readonly type: "liquidationStatus";
  readonly state: LiquidationState;
  readonly outcome: LiquidationOutcome;
}

export type OrderReport =
  | WsOrderAcceptedFrame
  | WsOrderRejectedFrame
  | WsFillFrame
  | WsOrderDoneFrame
  | WsOrderReplacedFrame
  | WsReplaceRejectedFrame
  | WsCancelRejectedFrame
  | WsMassCancelReportFrame
  | WsMassCancelRejectedFrame
  | WsEdgeRejectFrame
  | WsTriggerAcceptedFrame
  | WsTriggerRejectedFrame
  | WsTriggerFiredFrame
  | WsTriggerCancelledFrame
  | WsTriggerDeferredFrame
  | WsSessionClosedFrame
  | WsAdlCloseFrame
  | WsLiquidationStatusFrame
  | WsPositionModeChangedFrame
  | WsPositionModeRejectedFrame;

export type FillRow = WsFillFrame | WsAdlCloseFrame;

export interface WsAccountCollateralSnapshot {
  readonly seq: U64String;
  readonly t: U64String;
  readonly cash: I128String;
  readonly xyz: I128String;
  readonly equity: I128String;
  readonly collateral: I128String;
  readonly im: I128String;
  readonly mm: I128String;
  readonly margins?: readonly PositionMargin[];
  readonly positions?: readonly PositionView[];
  readonly closed?: ClosedTotals;
  readonly greeks?: readonly UnderlyingGreeks[];
}

export interface WsAccountSnapshotFrame {
  readonly type: "accountSnapshot";
  readonly id: number;
  readonly seq: U64String;
  readonly t: U64String;
  readonly positionMode?: PositionMode;
  readonly orders: readonly OpenOrder[];
  readonly triggers?: readonly TriggerRow[];
  readonly positions: readonly WsAccountPosition[];
  readonly collateral: WsAccountCollateralSnapshot | null;
  readonly liquidation: Liquidation | null;
  readonly equityHistory?: readonly EquityPoint[];
  readonly settled?: readonly SettledRow[];
}

export interface WsOpenOrderFrame {
  readonly type: "openOrder";
  readonly seq: U64String;
  readonly t: U64String;
  readonly orderId: U64String;
  readonly clOrdId: U64String;
  readonly session: number;
  readonly instrument: number;
  readonly side: WsSide;
  readonly positionSide?: PositionSide;
  readonly displayQty?: U64String;
  readonly price: U128String;
  readonly leaves: U64String;
  readonly cumQty: U64String;
  readonly status: string;
}

export type WsTriggerStatus = "open" | "fired" | "cancelled";

export interface WsOpenTriggerFrame extends TriggerRow {
  readonly type: "openTrigger";
  readonly seq: U64String;
  readonly t: U64String;
  readonly status: WsTriggerStatus;
}

export interface WsPositionFrame {
  readonly type: "position";
  readonly seq: U64String;
  readonly t: U64String;
  readonly positionId?: string;
  readonly instrument: number;
  readonly positionSide?: PositionSide;
  readonly lots: SignedLotsString;
}

export interface WsSettledFrame extends SettledRow {
  readonly type: "settled";
}

export interface WsCollateralFrame extends WsAccountCollateralSnapshot {
  readonly type: "collateral";
}

export type WsServerFrame =
  | WsWelcomeFrame
  | WsErrorFrame
  | WsSubscribedFrame
  | WsDefinitionsEndFrame
  | InstrumentDefinition
  | WsInstrumentStatusFrame
  | WsBookSnapshotFrame
  | WsBookDeltaFrame
  | WsTradeFrame
  | WsMarkFrame
  | WsFundingRateFrame
  | WsIndexValueFrame
  | WsOptionForwardFrame
  | WsFixingFrame
  | WsSettlementFrame
  | WsRefSnapshotFrame
  | WsReleaseEndFrame
  | WsHeartbeatFrame
  | WsRunStatusFrame
  | WsRunEndedFrame
  | WsSessionInfoFrame
  | WsOrderAcceptedFrame
  | WsOrderRejectedFrame
  | WsFillFrame
  | WsOrderDoneFrame
  | WsOrderReplacedFrame
  | WsReplaceRejectedFrame
  | WsCancelRejectedFrame
  | WsEdgeRejectFrame
  | WsReplayGapFrame
  | WsReplayCompleteFrame
  | WsSessionClosedFrame
  | WsTriggerAcceptedFrame
  | WsTriggerRejectedFrame
  | WsTriggerFiredFrame
  | WsTriggerCancelledFrame
  | WsTriggerDeferredFrame
  | WsMassCancelReportFrame
  | WsMassCancelRejectedFrame
  | WsAdlCloseFrame
  | WsPositionModeChangedFrame
  | WsPositionModeRejectedFrame
  | WsLiquidationStatusFrame
  | WsAccountSnapshotFrame
  | WsOpenOrderFrame
  | WsOpenTriggerFrame
  | WsPositionFrame
  | WsSettledFrame
  | WsCollateralFrame;
