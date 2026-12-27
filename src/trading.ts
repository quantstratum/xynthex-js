// SPDX-License-Identifier: MIT

import { ApiError, ProtocolError, SessionError } from "./errors.js";
import type { RestClient } from "./rest.js";
import type {
  BigIntInput,
  InstrumentKind,
  NewOrderBody,
  OpenOrder,
  OrderAnswer,
  PlaceTriggerBody,
  PositionSide,
  PositionsAnswer,
  WsOrdType,
  WsServerFrame,
  WsSide,
  WsTriggerOp,
  WsTriggerSource,
  WsTriggerTif,
} from "./types.js";
import type { WsClient } from "./ws.js";

// ---------------------------------------------------------------------------
// Planning Types & Pure Helpers (Protocol-Agnostic)
// ---------------------------------------------------------------------------

/** Reason a position was skipped during close planning. */
export type CloseSkipReason =
  | "FlatPosition"
  | "UnknownInstrument"
  | "SpotInstrument"
  | "ExceedsMaxQty";

/** Minimal position shape accepted by close planners (compatible with `PositionView` and `WsAccountPosition`). */
export interface PositionInput {
  readonly instrument: number;
  readonly lots: bigint | string;
  readonly positionId?: string;
  readonly positionSide?: PositionSide;
}

/**
 * Canonical lookup key for a position: `positionId` when present, otherwise
 * `"<instrument>:<positionSide>"` in hedge mode or `"<instrument>"` in one-way mode.
 */
export function positionKey(
  position: Pick<PositionInput, "instrument" | "positionId" | "positionSide">,
): string {
  if (position.positionId !== undefined && position.positionId.length > 0) {
    return position.positionId;
  }
  return position.positionSide !== undefined
    ? `${position.instrument}:${position.positionSide}`
    : String(position.instrument);
}

/** Minimal instrument metadata shape accepted by close planners (compatible with `InstrumentDefinition`). */
export interface InstrumentMetaInput {
  readonly instrument: number;
  readonly symbol: string;
  readonly kind: InstrumentKind;
  readonly minQty: bigint | string;
  readonly maxQty: bigint | string;
}

/** Planned market close order ticket. */
export interface CloseOrderTicket {
  readonly instrument: number;
  readonly side: WsSide;
  readonly qty: bigint;
  readonly reduceOnly: true;
  readonly positionSide?: PositionSide;
}

/** Position skipped by close planning with structured reason and human-readable detail. */
export interface SkippedPosition {
  readonly instrument: number;
  readonly symbol: string | undefined;
  readonly lots: bigint;
  readonly reason: CloseSkipReason;
  readonly detail: string;
  readonly positionSide?: PositionSide;
}

/** Output of {@link planClosePosition}. */
export interface ClosePositionPlan {
  readonly tickets: readonly CloseOrderTicket[];
  readonly skipped: SkippedPosition | undefined;
}

/** Output of {@link planCloseAll}. */
export interface CloseAllPlan {
  readonly tickets: readonly CloseOrderTicket[];
  readonly skipped: readonly SkippedPosition[];
}

/** Options for {@link planCloseAll}. */
export interface PlanCloseAllOptions {
  readonly instrumentFilter?: number;
  readonly positionSide?: PositionSide;
  readonly splitOversize?: boolean;
}

/** Protocol-agnostic conditional trigger ticket. */
export interface TriggerTicket {
  readonly instrument: number;
  readonly side: WsSide;
  readonly qty: bigint;
  readonly source: WsTriggerSource;
  readonly op: WsTriggerOp;
  readonly level: bigint;
  readonly ordType: WsOrdType;
  readonly price: bigint;
  readonly tif: WsTriggerTif;
  readonly reduceOnly: boolean;
  readonly positionSide?: PositionSide;
}

/** Input parameters for {@link buildTpSlTickets} and `placeTpSl`. */
export interface TpSlRequest {
  readonly instrument: number;
  readonly positionLots: bigint | string;
  readonly positionSide?: PositionSide;
  readonly tpLevel?: bigint | string;
  readonly slLevel?: bigint | string;
  readonly source?: WsTriggerSource;
  readonly qty?: bigint | string;
  readonly maxQty?: bigint | string;
}

// ---------------------------------------------------------------------------
// Composite Action Result Types
// ---------------------------------------------------------------------------

/** Market close order accepted or submitted by a composite close action. */
export interface SentCloseOrder {
  readonly clOrdId: bigint;
  readonly orderId: bigint | undefined;
  readonly ticket: CloseOrderTicket;
  readonly status: string | undefined;
}

/** Per-order failure reported by a composite close action. */
export interface CloseOrderFailure {
  readonly clOrdId: bigint;
  readonly ticket: CloseOrderTicket;
  readonly reason: string;
}

/** Result of `closePosition`. */
export interface ClosePositionResult {
  readonly sent: readonly SentCloseOrder[];
  readonly skipped: SkippedPosition | undefined;
  readonly failures: readonly CloseOrderFailure[];
}

/** Result of `closeAllPositions`. */
export interface CloseAllResult {
  readonly sent: readonly SentCloseOrder[];
  readonly skipped: readonly SkippedPosition[];
  readonly failures: readonly CloseOrderFailure[];
}

/** Per-order failure reported by `cancelAllOrders`. */
export interface CancelOrderFailure {
  readonly orderId: bigint;
  readonly reason: string;
}

/** Result of `cancelAllOrders`. */
export interface CancelAllResult {
  readonly massCancelledCount: number;
  readonly ownSessionOrders: readonly bigint[];
  readonly individualCancelled: readonly bigint[];
  readonly failures: readonly CancelOrderFailure[];
}

/** Accepted conditional trigger leg. */
export interface PlacedTriggerLeg {
  readonly clOrdId: bigint;
  readonly triggerId: bigint | undefined;
  readonly ticket: TriggerTicket;
}

/** Refused conditional trigger leg. */
export interface RejectedTriggerLeg {
  readonly clOrdId: bigint;
  readonly ticket: TriggerTicket;
  readonly reason: string;
}

/** Failure cancelling a conditional trigger during rollback or replacement. */
export interface TriggerCancelError {
  readonly clOrdId: bigint;
  readonly reason: string;
}

/**
 * Result of `placeTpSl`.
 *
 * `ocoGroup` is the shared OCO group identifier (`0n` for a single-leg trigger;
 * the first leg's `clOrdId` for a 2-leg OCO pair). `placed` contains the
 * surviving accepted legs; if leg 2 is rejected and leg 1 is rolled back
 * successfully, `rolledBack` contains leg 1's `clOrdId` and `placed` is empty.
 */
export interface TpSlResult {
  readonly ocoGroup: bigint;
  readonly placed: readonly PlacedTriggerLeg[];
  readonly rolledBack: readonly bigint[];
  readonly rejectedLeg: RejectedTriggerLeg | undefined;
  readonly rollbackErrors: readonly TriggerCancelError[];
}

/**
 * Result of `replaceTriggers`.
 *
 * When any new leg is refused, any accepted new sibling leg is rolled back and
 * all old triggers remain untouched (`oldKept: true`).
 */
export interface ReplaceTriggersResult {
  readonly ocoGroup: bigint;
  readonly placedNew: readonly PlacedTriggerLeg[];
  readonly cancelledOld: readonly bigint[];
  readonly oldKept: boolean;
  readonly rejectedReason: string | undefined;
  readonly rollbackErrors: readonly TriggerCancelError[];
  readonly cancelOldErrors: readonly TriggerCancelError[];
}

/** Per-group outcome returned by `placeTriggersAgain`. */
export interface PlaceAgainGroupResult {
  readonly groupIndex: number;
  readonly ocoGroup: bigint;
  readonly placedClOrdIds: readonly bigint[];
  readonly rolledBack: readonly bigint[];
  readonly reason: string | undefined;
  readonly rollbackErrors: readonly TriggerCancelError[];
}

// ---------------------------------------------------------------------------
// Options Types
// ---------------------------------------------------------------------------

/** Options for {@link RestTrading}. */
export interface RestTradingOptions {
  /** Starting monotonic `clOrdId` (default: `1n`). Must be `>= 1n`. */
  readonly startClOrdId?: bigint;
  /** Maximum total time in milliseconds to retry read calls on `503 IngressFull` (default: `5000`). */
  readonly readRetryTimeoutMs?: number;
  /** Initial backoff delay in milliseconds between read retries (default: `200`). */
  readonly readRetryInitialDelayMs?: number;
  /** Maximum backoff delay in milliseconds between read retries (default: `1000`). */
  readonly readRetryMaxDelayMs?: number;
}

/** Options for {@link RestTrading.closePosition}. */
export interface RestClosePositionOptions {
  readonly splitOversize?: boolean;
  readonly positionSide?: PositionSide;
  readonly positionId?: string;
  readonly position?: PositionInput;
  readonly instrumentMeta?: InstrumentMetaInput;
}

/** Options for {@link RestTrading.closeAllPositions}. */
export interface RestCloseAllOptions {
  readonly instrumentFilter?: number;
  readonly positionSide?: PositionSide;
  readonly splitOversize?: boolean;
  readonly positions?: readonly PositionInput[];
  readonly instruments?: ReadonlyMap<number, InstrumentMetaInput> | readonly InstrumentMetaInput[];
}

/** Options for {@link RestTrading.cancelAllOrders}. */
export interface RestCancelAllOptions {
  readonly instrumentFilter?: number;
  /** @deprecated Use `instrumentFilter` instead. */
  readonly instrument?: number;
  readonly triggers?: boolean;
}

/** Options for {@link WsTrading}. */
export interface WsTradingOptions {
  /** Starting monotonic `reqId` (default: `1n`). Must be `>= 1n`. */
  readonly startReqId?: bigint;
  /** Starting monotonic `clOrdId` (default: `1n`). Must be `>= 1n`. */
  readonly startClOrdId?: bigint;
  /** Timeout in milliseconds waiting for each WS report frame (default: `10000`). */
  readonly responseTimeoutMs?: number;
}

/** Options for {@link WsTrading.closePosition}. */
export interface WsClosePositionOptions {
  readonly splitOversize?: boolean;
}

/** Options for {@link WsTrading.closeAllPositions}. */
export interface WsCloseAllOptions {
  readonly instrumentFilter?: number;
  readonly positionSide?: PositionSide;
  readonly splitOversize?: boolean;
}

/** Minimal open order shape required by {@link WsTrading.cancelAllOrders}. */
export interface WsCancelAllOrderInput {
  readonly orderId: bigint | string;
  readonly session: number;
  readonly instrument: number;
}

/** Options for {@link WsTrading.cancelAllOrders}. */
export interface WsCancelAllOptions {
  readonly instrumentFilter?: number;
  readonly triggers?: boolean;
}

// ---------------------------------------------------------------------------
// Internal Parsing & Formatting Helpers
// ---------------------------------------------------------------------------

const SIGNED_INT_RE = /^-?[0-9]+$/;
const UNSIGNED_INT_RE = /^[0-9]+$/;

function parseSignedBigInt(value: bigint | string, field: string): bigint {
  if (typeof value === "bigint") {
    return value;
  }
  if (!SIGNED_INT_RE.test(value)) {
    throw new ProtocolError(`invalid signed integer for ${field}: ${value}`, "trading");
  }
  return BigInt(value);
}

function parseUnsignedBigInt(value: bigint | string, field: string): bigint {
  if (typeof value === "bigint") {
    if (value < 0n) {
      throw new ProtocolError(`negative unsigned integer for ${field}: ${value.toString(10)}`, "trading");
    }
    return value;
  }
  if (!UNSIGNED_INT_RE.test(value)) {
    throw new ProtocolError(`invalid unsigned integer for ${field}: ${value}`, "trading");
  }
  return BigInt(value);
}

function parseOptionalUnsignedBigInt(value: string | undefined): bigint | undefined {
  if (value === undefined || !UNSIGNED_INT_RE.test(value)) {
    return undefined;
  }
  return BigInt(value);
}

function toInstrumentMap(
  instruments: ReadonlyMap<number, InstrumentMetaInput> | readonly InstrumentMetaInput[],
): ReadonlyMap<number, InstrumentMetaInput> {
  if (instruments instanceof Map) {
    return instruments;
  }
  const map = new Map<number, InstrumentMetaInput>();
  for (const item of instruments as readonly InstrumentMetaInput[]) {
    map.set(item.instrument, item);
  }
  return map;
}

function formatErrorReason(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.reason !== undefined && err.detail !== undefined) {
      return `${err.reason}: ${err.detail}`;
    }
    if (err.reason !== undefined) {
      return err.reason;
    }
    return err.message;
  }
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

function formatOrderAnswerRejection(answer: OrderAnswer): string {
  if (answer.reason !== undefined && answer.detail !== undefined) {
    return `${answer.reason}: ${answer.detail}`;
  }
  if (answer.reason !== undefined) {
    return answer.reason;
  }
  if (answer.detail !== undefined) {
    return answer.detail;
  }
  return "rejected";
}

function formatEdgeReject(reason: string, text: string): string {
  if (text.length > 0 && text !== reason) {
    return `${reason}: ${text}`;
  }
  return reason;
}

function validatePositiveStartId(value: bigint, name: string): bigint {
  if (value < 1n) {
    throw new ProtocolError(`${name} must be >= 1, got ${value.toString(10)}`, "trading");
  }
  return value;
}

function validateNonNegativeMs(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new ProtocolError(`${name} must be a non-negative finite number, got ${value}`, "trading");
  }
  return value;
}

function isRetryableIngressFullError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 503 && err.reason?.startsWith("IngressFull") === true;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function assertAllowedKeys(
  options: unknown,
  allowed: ReadonlySet<string>,
  methodName: string,
): void {
  if (typeof options !== "object" || options === null || Array.isArray(options)) {
    throw new TypeError(`${methodName} options must be an object`);
  }
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) {
      const expected = [...allowed].join(", ");
      throw new TypeError(`unknown option '${key}' in ${methodName} (allowed: ${expected})`);
    }
  }
}

const REST_CLOSE_POSITION_KEYS: ReadonlySet<string> = new Set([
  "splitOversize",
  "positionSide",
  "positionId",
  "position",
  "instrumentMeta",
]);

const REST_CLOSE_ALL_KEYS: ReadonlySet<string> = new Set([
  "instrumentFilter",
  "positionSide",
  "splitOversize",
  "positions",
  "instruments",
]);

const REST_CANCEL_ALL_KEYS: ReadonlySet<string> = new Set([
  "instrumentFilter",
  "instrument",
  "triggers",
]);

const WS_CLOSE_POSITION_KEYS: ReadonlySet<string> = new Set(["splitOversize"]);

const WS_CLOSE_ALL_KEYS: ReadonlySet<string> = new Set([
  "instrumentFilter",
  "positionSide",
  "splitOversize",
]);

const WS_CANCEL_ALL_KEYS: ReadonlySet<string> = new Set([
  "instrumentFilter",
  "triggers",
]);

const DEFAULT_READ_RETRY_TIMEOUT_MS = 5_000;
const DEFAULT_READ_RETRY_INITIAL_DELAY_MS = 200;
const DEFAULT_READ_RETRY_MAX_DELAY_MS = 1_000;

// ---------------------------------------------------------------------------
// Pure Planning Functions
// ---------------------------------------------------------------------------

/**
 * Plan market reduce-only close order(s) for a single position using exact `bigint` arithmetic.
 *
 * Rules:
 * - Flat positions (`lots === 0n`) are skipped with `FlatPosition`.
 * - Missing instrument metadata is skipped with `UnknownInstrument`.
 * - Spot instruments (`kind === "Spot"`) are skipped with `SpotInstrument`.
 * - Dust positions (`|lots| < minQty`) are allowed (venue admits dust closes at market).
 * - Oversize positions (`maxQty > 0n && |lots| > maxQty`) are skipped with `ExceedsMaxQty`
 *   unless `splitOversize` is `true`, in which case the size is split into chunks of `maxQty`
 *   plus any positive remainder.
 */
export function planClosePosition(
  position: PositionInput,
  instrumentMeta: InstrumentMetaInput | undefined,
  splitOversize = false,
): ClosePositionPlan {
  const lots = parseSignedBigInt(position.lots, "lots");
  const legField =
    position.positionSide !== undefined ? { positionSide: position.positionSide } : {};

  if (lots === 0n) {
    return {
      tickets: [],
      skipped: {
        instrument: position.instrument,
        symbol: instrumentMeta?.symbol,
        lots,
        reason: "FlatPosition",
        detail: "position is flat",
        ...legField,
      },
    };
  }

  if (instrumentMeta === undefined) {
    return {
      tickets: [],
      skipped: {
        instrument: position.instrument,
        symbol: undefined,
        lots,
        reason: "UnknownInstrument",
        detail: "instrument metadata not found",
        ...legField,
      },
    };
  }

  if (instrumentMeta.kind === "Spot") {
    return {
      tickets: [],
      skipped: {
        instrument: position.instrument,
        symbol: instrumentMeta.symbol,
        lots,
        reason: "SpotInstrument",
        detail: "spot instruments are excluded from position close",
        ...legField,
      },
    };
  }

  const side: WsSide = lots > 0n ? "sell" : "buy";
  const size = lots > 0n ? lots : -lots;
  const maxQty = parseUnsignedBigInt(instrumentMeta.maxQty, "maxQty");

  if (maxQty > 0n && size > maxQty) {
    if (!splitOversize) {
      return {
        tickets: [],
        skipped: {
          instrument: position.instrument,
          symbol: instrumentMeta.symbol,
          lots,
          reason: "ExceedsMaxQty",
          detail: "position exceeds max order size; close from ticket or enable splitOversize",
          ...legField,
        },
      };
    }

    const tickets: CloseOrderTicket[] = [];
    let remaining = size;
    while (remaining > 0n) {
      const chunk = remaining > maxQty ? maxQty : remaining;
      tickets.push({
        instrument: position.instrument,
        side,
        qty: chunk,
        reduceOnly: true,
        ...legField,
      });
      remaining -= chunk;
    }
    return { tickets, skipped: undefined };
  }

  return {
    tickets: [
      {
        instrument: position.instrument,
        side,
        qty: size,
        reduceOnly: true,
        ...legField,
      },
    ],
    skipped: undefined,
  };
}

/**
 * Plan market reduce-only close orders across a set of positions.
 */
export function planCloseAll(
  positions: readonly PositionInput[],
  instruments: ReadonlyMap<number, InstrumentMetaInput> | readonly InstrumentMetaInput[],
  options?: PlanCloseAllOptions,
): CloseAllPlan {
  const metaMap = toInstrumentMap(instruments);
  const splitOversize = options?.splitOversize ?? false;
  const filter = options?.instrumentFilter;
  const sideFilter = options?.positionSide;

  const tickets: CloseOrderTicket[] = [];
  const skipped: SkippedPosition[] = [];

  for (const pos of positions) {
    if (filter !== undefined && pos.instrument !== filter) {
      continue;
    }
    if (sideFilter !== undefined && pos.positionSide !== sideFilter) {
      continue;
    }
    const plan = planClosePosition(pos, metaMap.get(pos.instrument), splitOversize);
    for (const ticket of plan.tickets) {
      tickets.push(ticket);
    }
    if (plan.skipped !== undefined) {
      skipped.push(plan.skipped);
    }
  }

  return { tickets, skipped };
}

/**
 * Build 1 or 2 reduce-only market TP/SL trigger tickets for an open position.
 *
 * Direction rules:
 * - Long (`positionLots > 0n`): closing `side = "sell"`, TP `op = "atOrAbove"`, SL `op = "atOrBelow"`.
 * - Short (`positionLots < 0n`): closing `side = "buy"`, TP `op = "atOrBelow"`, SL `op = "atOrAbove"`.
 *
 * Returns TP first (if provided), then SL (if provided). Throws {@link ProtocolError}
 * if `positionLots` is zero, neither `tpLevel` nor `slLevel` is provided, any level
 * is non-positive, or `qty` is out of bounds.
 */
export function buildTpSlTickets(request: TpSlRequest): readonly TriggerTicket[] {
  const positionLots = parseSignedBigInt(request.positionLots, "positionLots");
  if (positionLots === 0n) {
    throw new ProtocolError("no position to protect", "trading");
  }

  const tpLevel =
    request.tpLevel !== undefined ? parseUnsignedBigInt(request.tpLevel, "tpLevel") : undefined;
  const slLevel =
    request.slLevel !== undefined ? parseUnsignedBigInt(request.slLevel, "slLevel") : undefined;

  if (tpLevel === undefined && slLevel === undefined) {
    throw new ProtocolError("at least one of tpLevel or slLevel must be provided", "trading");
  }
  if (tpLevel !== undefined && tpLevel <= 0n) {
    throw new ProtocolError("tpLevel must be > 0", "trading");
  }
  if (slLevel !== undefined && slLevel <= 0n) {
    throw new ProtocolError("slLevel must be > 0", "trading");
  }

  const absLots = positionLots > 0n ? positionLots : -positionLots;
  const qty = request.qty !== undefined ? parseUnsignedBigInt(request.qty, "qty") : absLots;
  if (qty <= 0n || qty > absLots) {
    throw new ProtocolError("qty must be > 0 and <= |positionLots|", "trading");
  }

  if (request.maxQty !== undefined) {
    const maxQty = parseUnsignedBigInt(request.maxQty, "maxQty");
    if (maxQty > 0n && qty > maxQty) {
      throw new ProtocolError("qty exceeds instrument maxQty", "trading");
    }
  }

  const source: WsTriggerSource = request.source ?? "mark";
  const isLong = positionLots > 0n;
  const side: WsSide = isLong ? "sell" : "buy";
  const legField = request.positionSide !== undefined ? { positionSide: request.positionSide } : {};

  const tickets: TriggerTicket[] = [];
  if (tpLevel !== undefined) {
    tickets.push({
      instrument: request.instrument,
      side,
      qty,
      source,
      op: isLong ? "atOrAbove" : "atOrBelow",
      level: tpLevel,
      ordType: "market",
      price: 0n,
      tif: "",
      reduceOnly: true,
      ...legField,
    });
  }
  if (slLevel !== undefined) {
    tickets.push({
      instrument: request.instrument,
      side,
      qty,
      source,
      op: isLong ? "atOrBelow" : "atOrAbove",
      level: slLevel,
      ordType: "market",
      price: 0n,
      tif: "",
      reduceOnly: true,
      ...legField,
    });
  }
  return tickets;
}

// ---------------------------------------------------------------------------
// Shared Protocol-Agnostic Trigger Orchestration
// ---------------------------------------------------------------------------

type TriggerSubmitOutcome =
  | { readonly ok: true; readonly triggerId: bigint | undefined }
  | { readonly ok: false; readonly reason: string };

type TriggerCancelOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

interface TriggerTransport {
  readonly nextClOrdId: () => bigint;
  readonly placeTrigger: (
    clOrdId: bigint,
    oco: bigint,
    ticket: TriggerTicket,
  ) => Promise<TriggerSubmitOutcome>;
  readonly cancelTrigger: (clOrdId: bigint) => Promise<TriggerCancelOutcome>;
}

async function executeTriggerGroup(
  transport: TriggerTransport,
  tickets: readonly TriggerTicket[],
): Promise<TpSlResult> {
  if (tickets.length !== 1 && tickets.length !== 2) {
    throw new ProtocolError(
      `trigger group must contain 1 or 2 tickets, got ${tickets.length}`,
      "trading",
    );
  }

  const leg1Ticket = tickets[0];
  if (leg1Ticket === undefined) {
    throw new ProtocolError("trigger group is empty", "trading");
  }

  const clOrdId1 = transport.nextClOrdId();
  if (tickets.length === 1) {
    const res1 = await transport.placeTrigger(clOrdId1, 0n, leg1Ticket);
    if (!res1.ok) {
      return {
        ocoGroup: 0n,
        placed: [],
        rolledBack: [],
        rejectedLeg: { clOrdId: clOrdId1, ticket: leg1Ticket, reason: res1.reason },
        rollbackErrors: [],
      };
    }
    return {
      ocoGroup: 0n,
      placed: [{ clOrdId: clOrdId1, triggerId: res1.triggerId, ticket: leg1Ticket }],
      rolledBack: [],
      rejectedLeg: undefined,
      rollbackErrors: [],
    };
  }

  const leg2Ticket = tickets[1];
  if (leg2Ticket === undefined) {
    throw new ProtocolError("missing second trigger leg", "trading");
  }

  const clOrdId2 = transport.nextClOrdId();
  const ocoGroup = clOrdId1;

  const res1 = await transport.placeTrigger(clOrdId1, ocoGroup, leg1Ticket);
  if (!res1.ok) {
    return {
      ocoGroup,
      placed: [],
      rolledBack: [],
      rejectedLeg: { clOrdId: clOrdId1, ticket: leg1Ticket, reason: res1.reason },
      rollbackErrors: [],
    };
  }

  const placedLeg1: PlacedTriggerLeg = {
    clOrdId: clOrdId1,
    triggerId: res1.triggerId,
    ticket: leg1Ticket,
  };

  const res2 = await transport.placeTrigger(clOrdId2, ocoGroup, leg2Ticket);
  if (!res2.ok) {
    const rolledBack: bigint[] = [];
    const rollbackErrors: TriggerCancelError[] = [];
    const cancelRes = await transport.cancelTrigger(clOrdId1);
    if (cancelRes.ok) {
      rolledBack.push(clOrdId1);
    } else {
      rollbackErrors.push({ clOrdId: clOrdId1, reason: cancelRes.reason });
    }
    return {
      ocoGroup,
      placed: cancelRes.ok ? [] : [placedLeg1],
      rolledBack,
      rejectedLeg: { clOrdId: clOrdId2, ticket: leg2Ticket, reason: res2.reason },
      rollbackErrors,
    };
  }

  const placedLeg2: PlacedTriggerLeg = {
    clOrdId: clOrdId2,
    triggerId: res2.triggerId,
    ticket: leg2Ticket,
  };

  return {
    ocoGroup,
    placed: [placedLeg1, placedLeg2],
    rolledBack: [],
    rejectedLeg: undefined,
    rollbackErrors: [],
  };
}

async function executeReplaceTriggers(
  transport: TriggerTransport,
  oldClOrdIds: readonly BigIntInput[],
  newTickets: readonly TriggerTicket[],
): Promise<ReplaceTriggersResult> {
  if (newTickets.length !== 1 && newTickets.length !== 2) {
    throw new ProtocolError(
      `replaceTriggers requires 1 or 2 new trigger tickets, got ${newTickets.length}`,
      "trading",
    );
  }
  for (const ticket of newTickets) {
    if (!ticket.reduceOnly) {
      throw new ProtocolError(
        "replaceTriggers requires all new triggers to have reduceOnly=true",
        "trading",
      );
    }
  }

  const parsedOldIds = oldClOrdIds.map((id) => parseUnsignedBigInt(id, "oldClOrdId"));

  const placedResult = await executeTriggerGroup(transport, newTickets);
  if (placedResult.rejectedLeg !== undefined) {
    return {
      ocoGroup: placedResult.ocoGroup,
      placedNew: placedResult.placed,
      cancelledOld: [],
      oldKept: true,
      rejectedReason: placedResult.rejectedLeg.reason,
      rollbackErrors: placedResult.rollbackErrors,
      cancelOldErrors: [],
    };
  }

  const cancelledOld: bigint[] = [];
  const cancelOldErrors: TriggerCancelError[] = [];
  for (const oldId of parsedOldIds) {
    const cancelRes = await transport.cancelTrigger(oldId);
    if (cancelRes.ok) {
      cancelledOld.push(oldId);
    } else {
      cancelOldErrors.push({ clOrdId: oldId, reason: cancelRes.reason });
    }
  }

  return {
    ocoGroup: placedResult.ocoGroup,
    placedNew: placedResult.placed,
    cancelledOld,
    oldKept: false,
    rejectedReason: undefined,
    rollbackErrors: [],
    cancelOldErrors,
  };
}

async function executePlaceTriggersAgain(
  transport: TriggerTransport,
  groups: readonly (readonly TriggerTicket[])[],
): Promise<readonly PlaceAgainGroupResult[]> {
  const results: PlaceAgainGroupResult[] = [];
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i];
    if (group === undefined || (group.length !== 1 && group.length !== 2)) {
      results.push({
        groupIndex: i,
        ocoGroup: 0n,
        placedClOrdIds: [],
        rolledBack: [],
        reason: "not a single trigger or a pair",
        rollbackErrors: [],
      });
      continue;
    }

    const res = await executeTriggerGroup(transport, group);
    if (res.rejectedLeg !== undefined) {
      results.push({
        groupIndex: i,
        ocoGroup: res.ocoGroup,
        placedClOrdIds: res.placed.map((leg) => leg.clOrdId),
        rolledBack: res.rolledBack,
        reason: res.rejectedLeg.reason,
        rollbackErrors: res.rollbackErrors,
      });
    } else {
      results.push({
        groupIndex: i,
        ocoGroup: res.ocoGroup,
        placedClOrdIds: res.placed.map((leg) => leg.clOrdId),
        rolledBack: [],
        reason: undefined,
        rollbackErrors: [],
      });
    }
  }
  return results;
}

// ---------------------------------------------------------------------------
// RestTrading (Composite Trading Actions over REST)
// ---------------------------------------------------------------------------

/**
 * Composite trading actions over {@link RestClient} with a monotonic `clOrdId` generator.
 *
 * Important venue rules:
 * - REST market orders (`POST /api/v1/orders`) omit `tif` and `price`.
 * - REST market child triggers (`POST /api/v1/triggers`) omit `tif` and `price`.
 * - Triggers can only be cancelled from the same session that placed them.
 * - Manually cancelling one leg of an OCO pair does not cancel the other leg.
 * - {@link placeTriggersAgain} is strictly opt-in and never runs automatically.
 */
export class RestTrading {
  private readonly rest: RestClient;
  private clOrdIdCounter: bigint;
  private readonly readRetryTimeoutMs: number;
  private readonly readRetryInitialDelayMs: number;
  private readonly readRetryMaxDelayMs: number;

  public constructor(rest: RestClient, options: RestTradingOptions = {}) {
    this.rest = rest;
    this.clOrdIdCounter = validatePositiveStartId(options.startClOrdId ?? 1n, "startClOrdId");
    this.readRetryTimeoutMs = validateNonNegativeMs(
      options.readRetryTimeoutMs ?? DEFAULT_READ_RETRY_TIMEOUT_MS,
      "readRetryTimeoutMs",
    );
    this.readRetryInitialDelayMs = validateNonNegativeMs(
      options.readRetryInitialDelayMs ?? DEFAULT_READ_RETRY_INITIAL_DELAY_MS,
      "readRetryInitialDelayMs",
    );
    this.readRetryMaxDelayMs = validateNonNegativeMs(
      options.readRetryMaxDelayMs ?? DEFAULT_READ_RETRY_MAX_DELAY_MS,
      "readRetryMaxDelayMs",
    );
  }

  /** Allocate and return the next monotonic `clOrdId`. */
  public nextClOrdId(): bigint {
    const id = this.clOrdIdCounter;
    this.clOrdIdCounter += 1n;
    return id;
  }

  /**
   * Close a single position at market (`ordType: "market"`, `reduceOnly: true`, `tif` omitted).
   * Fetches positions and instruments from REST unless provided in `options`.
   */
  public async closePosition(
    instrument: number,
    options: RestClosePositionOptions = {},
  ): Promise<ClosePositionResult> {
    assertAllowedKeys(options, REST_CLOSE_POSITION_KEYS, "RestTrading.closePosition");

    let position: PositionInput;
    if (options.position !== undefined) {
      position = options.position;
    } else {
      const posAnswer = await this.retryRead(() => this.rest.positions({ instrument }));
      const matching = posAnswer.positions.filter((p) => {
        if (options.positionId !== undefined) {
          return p.positionId === options.positionId;
        }
        if (options.positionSide !== undefined) {
          return p.instrument === instrument && p.positionSide === options.positionSide;
        }
        return p.instrument === instrument;
      });
      if (matching.length > 1) {
        throw new ProtocolError(
          `multiple hedge legs open for instrument ${instrument}; specify positionSide or positionId`,
          "trading",
        );
      }
      const found = matching[0];
      position = found ?? {
        instrument,
        lots: 0n,
        ...(options.positionSide !== undefined ? { positionSide: options.positionSide } : {}),
        ...(options.positionId !== undefined ? { positionId: options.positionId } : {}),
      };
    }

    let instrumentMeta = options.instrumentMeta;
    if (instrumentMeta === undefined) {
      const instAnswer = await this.retryRead(() => this.rest.instruments());
      instrumentMeta = instAnswer.instruments.find((i) => i.instrument === instrument);
    }

    const plan = planClosePosition(position, instrumentMeta, options.splitOversize ?? false);
    if (plan.skipped !== undefined) {
      return { sent: [], skipped: plan.skipped, failures: [] };
    }

    const { sent, failures } = await this.submitCloseTickets(plan.tickets);
    return { sent, skipped: undefined, failures };
  }

  /**
   * Close all eligible positions at market (`ordType: "market"`, `reduceOnly: true`, `tif` omitted).
   * Fetches all paginated positions and instruments from REST unless provided in `options`.
   */
  public async closeAllPositions(options: RestCloseAllOptions = {}): Promise<CloseAllResult> {
    assertAllowedKeys(options, REST_CLOSE_ALL_KEYS, "RestTrading.closeAllPositions");

    const positions =
      options.positions ?? (await this.fetchAllPositions(options.instrumentFilter));
    const instruments =
      options.instruments ?? (await this.retryRead(() => this.rest.instruments())).instruments;

    const planOptions: PlanCloseAllOptions = {
      ...(options.instrumentFilter !== undefined
        ? { instrumentFilter: options.instrumentFilter }
        : {}),
      ...(options.positionSide !== undefined ? { positionSide: options.positionSide } : {}),
      ...(options.splitOversize !== undefined ? { splitOversize: options.splitOversize } : {}),
    };
    const plan = planCloseAll(positions, instruments, planOptions);
    const { sent, failures } = await this.submitCloseTickets(plan.tickets);
    return { sent, skipped: plan.skipped, failures };
  }

  /**
   * Cancel all open account orders across both the current REST session and other sessions.
   *
   * Own-session orders are cancelled with a single `DELETE /api/v1/orders` mass cancel;
   * orders belonging to other sessions are cancelled individually via `DELETE /api/v1/orders/{orderId}`.
   */
  public async cancelAllOrders(options: RestCancelAllOptions = {}): Promise<CancelAllResult> {
    assertAllowedKeys(options, REST_CANCEL_ALL_KEYS, "RestTrading.cancelAllOrders");

    const opts: {
      readonly instrumentFilter?: number;
      readonly instrument?: number;
      readonly triggers?: boolean;
    } = options;
    if (
      opts.instrumentFilter !== undefined &&
      opts.instrument !== undefined &&
      opts.instrumentFilter !== opts.instrument
    ) {
      throw new TypeError(
        `conflicting instrumentFilter (${opts.instrumentFilter}) and deprecated instrument (${opts.instrument}) in RestTrading.cancelAllOrders`,
      );
    }
    const instrumentFilter = opts.instrumentFilter ?? opts.instrument;

    const [ordersAnswer, sessionAnswer] = await Promise.all([
      this.retryRead(() => this.rest.orders()),
      this.retryRead(() => this.rest.session()),
    ]);

    const mySession = sessionAnswer.session;
    const filtered: readonly OpenOrder[] =
      instrumentFilter !== undefined
        ? ordersAnswer.orders.filter((o) => o.instrument === instrumentFilter)
        : ordersAnswer.orders;

    const ownOrders: OpenOrder[] = [];
    const otherOrders: OpenOrder[] = [];
    for (const order of filtered) {
      if (mySession !== null && order.session === mySession) {
        ownOrders.push(order);
      } else {
        otherOrders.push(order);
      }
    }

    const ownSessionOrders = ownOrders.map((o) => parseUnsignedBigInt(o.orderId, "orderId"));
    const individualCancelled: bigint[] = [];
    const failures: CancelOrderFailure[] = [];
    let massCancelledCount = 0;

    if (ownOrders.length > 0) {
      try {
        const massRes = await this.rest.massCancelOrders({
          ...(instrumentFilter !== undefined ? { instrument: instrumentFilter } : {}),
          triggers: options.triggers ?? false,
        });
        if (massRes.outcome === "rejected") {
          const reason = massRes.reason ?? massRes.detail ?? "massCancel rejected";
          for (const oid of ownSessionOrders) {
            failures.push({ orderId: oid, reason });
          }
        } else {
          massCancelledCount = massRes.orders ?? ownOrders.length;
        }
      } catch (err: unknown) {
        const reason = formatErrorReason(err);
        for (const oid of ownSessionOrders) {
          failures.push({ orderId: oid, reason });
        }
      }
    }

    for (const order of otherOrders) {
      const oid = parseUnsignedBigInt(order.orderId, "orderId");
      try {
        const cancelRes = await this.rest.cancelOrderById(oid);
        if (cancelRes.outcome === "rejected") {
          failures.push({ orderId: oid, reason: formatOrderAnswerRejection(cancelRes) });
        } else {
          individualCancelled.push(oid);
        }
      } catch (err: unknown) {
        failures.push({ orderId: oid, reason: formatErrorReason(err) });
      }
    }

    return {
      massCancelledCount,
      ownSessionOrders,
      individualCancelled,
      failures,
    };
  }

  /**
   * Place 1 or 2 TP/SL triggers for an open position.
   *
   * For a 2-leg TP+SL OCO pair, both legs share `oco = firstClOrdId`. If leg 2 is
   * rejected, leg 1 is automatically cancelled (rolled back). Note that manually
   * cancelling one leg later does not cancel the other leg, and triggers can only
   * be cancelled from the session that placed them.
   */
  public async placeTpSl(request: TpSlRequest): Promise<TpSlResult> {
    const tickets = buildTpSlTickets(request);
    return executeTriggerGroup(this.triggerTransport(), tickets);
  }

  /**
   * Atomically replace existing triggers with 1 or 2 new `reduceOnly: true` triggers.
   *
   * Places the new trigger(s) first and cancels `oldClOrdIds` only if all new triggers
   * are accepted. If any new leg is rejected, any accepted new sibling leg is rolled back
   * and all old triggers are left untouched (`oldKept: true`).
   *
   * Triggers can only be cancelled from the same session that placed them.
   */
  public async replaceTriggers(
    oldClOrdIds: readonly BigIntInput[],
    newTickets: readonly TriggerTicket[],
  ): Promise<ReplaceTriggersResult> {
    return executeReplaceTriggers(this.triggerTransport(), oldClOrdIds, newTickets);
  }

  /**
   * Explicitly re-place one or more lost trigger groups (each 1 lone trigger or 2 OCO triggers)
   * with fresh `clOrdId`s and OCO rollback on 2-leg groups.
   *
   * Strictly opt-in: this method never runs automatically.
   */
  public async placeTriggersAgain(
    groups: readonly (readonly TriggerTicket[])[],
  ): Promise<readonly PlaceAgainGroupResult[]> {
    return executePlaceTriggersAgain(this.triggerTransport(), groups);
  }

  private async retryRead<T>(fn: () => Promise<T>): Promise<T> {
    const deadline = Date.now() + this.readRetryTimeoutMs;
    let delayMs = this.readRetryInitialDelayMs;
    for (;;) {
      try {
        return await fn();
      } catch (err: unknown) {
        if (!isRetryableIngressFullError(err)) {
          throw err;
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw err;
        }
        const waitMs = Math.min(delayMs, remaining);
        await sleepMs(waitMs);
        delayMs = Math.min(
          this.readRetryMaxDelayMs,
          Math.max(delayMs * 2, this.readRetryInitialDelayMs),
        );
      }
    }
  }

  private async fetchAllPositions(instrumentFilter?: number): Promise<readonly PositionInput[]> {
    const all: PositionInput[] = [];
    let cursor: string | undefined = undefined;
    for (;;) {
      const pageCursor = cursor;
      const page: PositionsAnswer = await this.retryRead(() =>
        this.rest.positions({
          ...(instrumentFilter !== undefined ? { instrument: instrumentFilter } : {}),
          ...(pageCursor !== undefined ? { cursor: pageCursor } : {}),
        }),
      );
      for (const pos of page.positions) {
        all.push(pos);
      }
      if (page.next === null || page.next.length === 0) {
        break;
      }
      cursor = page.next;
    }
    return all;
  }

  private async submitCloseTickets(
    tickets: readonly CloseOrderTicket[],
  ): Promise<{ readonly sent: readonly SentCloseOrder[]; readonly failures: readonly CloseOrderFailure[] }> {
    const sent: SentCloseOrder[] = [];
    const failures: CloseOrderFailure[] = [];

    for (const ticket of tickets) {
      const clOrdId = this.nextClOrdId();
      const body: NewOrderBody = {
        clOrdId,
        instrument: ticket.instrument,
        side: ticket.side,
        qty: ticket.qty,
        ordType: "market",
        reduceOnly: true,
        ...(ticket.positionSide !== undefined ? { positionSide: ticket.positionSide } : {}),
      };
      try {
        const answer = await this.rest.placeOrder(body);
        if (answer.outcome === "rejected") {
          failures.push({
            clOrdId,
            ticket,
            reason: formatOrderAnswerRejection(answer),
          });
        } else {
          sent.push({
            clOrdId,
            orderId: parseOptionalUnsignedBigInt(answer.orderId),
            ticket,
            status: answer.status,
          });
        }
      } catch (err: unknown) {
        failures.push({
          clOrdId,
          ticket,
          reason: formatErrorReason(err),
        });
      }
    }

    return { sent, failures };
  }

  private triggerTransport(): TriggerTransport {
    return {
      nextClOrdId: (): bigint => this.nextClOrdId(),
      placeTrigger: async (
        clOrdId: bigint,
        oco: bigint,
        ticket: TriggerTicket,
      ): Promise<TriggerSubmitOutcome> => {
        const body: PlaceTriggerBody = {
          clOrdId,
          instrument: ticket.instrument,
          side: ticket.side,
          qty: ticket.qty,
          source: ticket.source,
          op: ticket.op,
          level: ticket.level,
          ordType: ticket.ordType,
          reduceOnly: ticket.reduceOnly,
          ...(ticket.ordType === "limit" ? { price: ticket.price } : {}),
          ...(ticket.ordType === "limit" && ticket.tif !== "" ? { tif: ticket.tif } : {}),
          ...(oco !== 0n ? { oco } : {}),
          ...(ticket.positionSide !== undefined ? { positionSide: ticket.positionSide } : {}),
        };
        try {
          const answer = await this.rest.placeTrigger(body);
          if (answer.outcome === "rejected") {
            return { ok: false, reason: formatOrderAnswerRejection(answer) };
          }
          return {
            ok: true,
            triggerId: parseOptionalUnsignedBigInt(answer.triggerId),
          };
        } catch (err: unknown) {
          return { ok: false, reason: formatErrorReason(err) };
        }
      },
      cancelTrigger: async (clOrdId: bigint): Promise<TriggerCancelOutcome> => {
        try {
          const answer = await this.rest.cancelTrigger(clOrdId);
          if (answer.outcome === "rejected") {
            return { ok: false, reason: formatOrderAnswerRejection(answer) };
          }
          return { ok: true };
        } catch (err: unknown) {
          return { ok: false, reason: formatErrorReason(err) };
        }
      },
    };
  }
}

// ---------------------------------------------------------------------------
// WsTrading (Composite Trading Actions over WebSocket)
// ---------------------------------------------------------------------------

/**
 * Composite trading actions over an open {@link WsClient} order-entry session
 * with monotonic `reqId` and `clOrdId` generators.
 *
 * Important venue rules:
 * - WS market orders (`newOrder`) send `price: "0"` and `tif: "ioc"`.
 * - WS market child triggers (`placeTrigger`) send `price: "0"` and `tif: ""`.
 * - Triggers can only be cancelled from the same session that placed them.
 * - Manually cancelling one leg of an OCO pair does not cancel the other leg.
 * - {@link placeTriggersAgain} is strictly opt-in and never runs automatically.
 */
export class WsTrading {
  private readonly ws: WsClient;
  private reqIdCounter: bigint;
  private clOrdIdCounter: bigint;
  private readonly responseTimeoutMs: number;

  public constructor(ws: WsClient, options: WsTradingOptions = {}) {
    this.ws = ws;
    this.reqIdCounter = validatePositiveStartId(options.startReqId ?? 1n, "startReqId");
    this.clOrdIdCounter = validatePositiveStartId(options.startClOrdId ?? 1n, "startClOrdId");
    this.responseTimeoutMs = options.responseTimeoutMs ?? 10_000;
  }

  /** Allocate and return the next monotonic `reqId`. */
  public nextReqId(): bigint {
    const id = this.reqIdCounter;
    this.reqIdCounter += 1n;
    return id;
  }

  /** Allocate and return the next monotonic `clOrdId`. */
  public nextClOrdId(): bigint {
    const id = this.clOrdIdCounter;
    this.clOrdIdCounter += 1n;
    return id;
  }

  /**
   * Close a single position at market over WebSocket (`ordType: "market"`, `price: 0n`,
   * `tif: "ioc"`, `reduceOnly: true`).
   */
  public async closePosition(
    position: PositionInput,
    instrumentMeta: InstrumentMetaInput | undefined,
    options: WsClosePositionOptions = {},
  ): Promise<ClosePositionResult> {
    assertAllowedKeys(options, WS_CLOSE_POSITION_KEYS, "WsTrading.closePosition");
    const plan = planClosePosition(position, instrumentMeta, options.splitOversize ?? false);
    if (plan.skipped !== undefined) {
      return { sent: [], skipped: plan.skipped, failures: [] };
    }
    const { sent, failures } = await this.submitCloseTickets(plan.tickets);
    return { sent, skipped: undefined, failures };
  }

  /**
   * Close all eligible positions at market over WebSocket (`ordType: "market"`, `price: 0n`,
   * `tif: "ioc"`, `reduceOnly: true`).
   */
  public async closeAllPositions(
    positions: readonly PositionInput[],
    instruments: ReadonlyMap<number, InstrumentMetaInput> | readonly InstrumentMetaInput[],
    options: WsCloseAllOptions = {},
  ): Promise<CloseAllResult> {
    assertAllowedKeys(options, WS_CLOSE_ALL_KEYS, "WsTrading.closeAllPositions");
    const planOptions: PlanCloseAllOptions = {
      ...(options.instrumentFilter !== undefined
        ? { instrumentFilter: options.instrumentFilter }
        : {}),
      ...(options.positionSide !== undefined ? { positionSide: options.positionSide } : {}),
      ...(options.splitOversize !== undefined ? { splitOversize: options.splitOversize } : {}),
    };
    const plan = planCloseAll(positions, instruments, planOptions);
    const { sent, failures } = await this.submitCloseTickets(plan.tickets);
    return { sent, skipped: plan.skipped, failures };
  }

  /**
   * Cancel all open account orders over WebSocket across both `ownSessionId` and other sessions.
   *
   * Sends one `massCancel` if any order belongs to `ownSessionId`, and sends individual
   * `cancelOrder` frames by `orderId` for every order belonging to another session.
   */
  public async cancelAllOrders(
    openOrders: readonly WsCancelAllOrderInput[],
    ownSessionId: number,
    options: WsCancelAllOptions = {},
  ): Promise<CancelAllResult> {
    assertAllowedKeys(options, WS_CANCEL_ALL_KEYS, "WsTrading.cancelAllOrders");
    const filtered =
      options.instrumentFilter !== undefined
        ? openOrders.filter((o) => o.instrument === options.instrumentFilter)
        : openOrders;

    const ownOrders: WsCancelAllOrderInput[] = [];
    const otherOrders: WsCancelAllOrderInput[] = [];
    for (const order of filtered) {
      if (order.session === ownSessionId) {
        ownOrders.push(order);
      } else {
        otherOrders.push(order);
      }
    }

    const ownSessionOrders = ownOrders.map((o) => parseUnsignedBigInt(o.orderId, "orderId"));
    const individualCancelled: bigint[] = [];
    const failures: CancelOrderFailure[] = [];
    let massCancelledCount = 0;

    if (ownOrders.length > 0) {
      const reqId = this.nextReqId();
      const reqIdStr = reqId.toString(10);
      try {
        const frame = await this.sendAndAwait(
          () => {
            this.ws.massCancel({
              reqId,
              ...(options.instrumentFilter !== undefined
                ? { instrument: options.instrumentFilter }
                : {}),
              triggers: options.triggers ?? false,
            });
          },
          (msg) =>
            (msg.type === "massCancelReport" && msg.reqRef === reqIdStr) ||
            (msg.type === "massCancelRejected" && msg.reqRef === reqIdStr) ||
            (msg.type === "edgeReject" && msg.reqRef === reqIdStr),
        );
        if (frame.type === "massCancelReport") {
          massCancelledCount = frame.orders;
        } else if (frame.type === "massCancelRejected") {
          for (const oid of ownSessionOrders) {
            failures.push({ orderId: oid, reason: frame.reason });
          }
        } else if (frame.type === "edgeReject") {
          const reason = formatEdgeReject(frame.reason, frame.text);
          for (const oid of ownSessionOrders) {
            failures.push({ orderId: oid, reason });
          }
        }
      } catch (err: unknown) {
        const reason = formatErrorReason(err);
        for (const oid of ownSessionOrders) {
          failures.push({ orderId: oid, reason });
        }
      }
    }

    for (const order of otherOrders) {
      const oid = parseUnsignedBigInt(order.orderId, "orderId");
      const oidStr = oid.toString(10);
      const reqId = this.nextReqId();
      const reqIdStr = reqId.toString(10);
      try {
        const frame = await this.sendAndAwait(
          () => {
            this.ws.cancelOrder({
              reqId,
              by: "orderId",
              orderId: oid,
              clOrdId: 0n,
            });
          },
          (msg) =>
            (msg.type === "orderDone" && msg.orderId === oidStr) ||
            (msg.type === "cancelRejected" && msg.reqRef === reqIdStr) ||
            (msg.type === "edgeReject" && msg.reqRef === reqIdStr),
        );
        if (frame.type === "orderDone") {
          individualCancelled.push(oid);
        } else if (frame.type === "cancelRejected") {
          failures.push({ orderId: oid, reason: frame.reason });
        } else if (frame.type === "edgeReject") {
          failures.push({ orderId: oid, reason: formatEdgeReject(frame.reason, frame.text) });
        }
      } catch (err: unknown) {
        failures.push({ orderId: oid, reason: formatErrorReason(err) });
      }
    }

    return {
      massCancelledCount,
      ownSessionOrders,
      individualCancelled,
      failures,
    };
  }

  /**
   * Place 1 or 2 TP/SL triggers over WebSocket (`price: 0n`, `tif: ""` for market triggers).
   *
   * For a 2-leg TP+SL OCO pair, both legs share `oco = firstClOrdId`. If leg 2 is
   * rejected, leg 1 is automatically cancelled (rolled back). Note that manually
   * cancelling one leg later does not cancel the other leg, and triggers can only
   * be cancelled from the session that placed them.
   */
  public async placeTpSl(request: TpSlRequest): Promise<TpSlResult> {
    const tickets = buildTpSlTickets(request);
    return executeTriggerGroup(this.triggerTransport(), tickets);
  }

  /**
   * Atomically replace existing triggers over WebSocket with 1 or 2 new `reduceOnly: true` triggers.
   *
   * Places the new trigger(s) first and cancels `oldClOrdIds` only if all new triggers
   * are accepted. If any new leg is rejected, any accepted new sibling leg is rolled back
   * and all old triggers are left untouched (`oldKept: true`).
   *
   * Triggers can only be cancelled from the same session that placed them.
   */
  public async replaceTriggers(
    oldClOrdIds: readonly BigIntInput[],
    newTickets: readonly TriggerTicket[],
  ): Promise<ReplaceTriggersResult> {
    return executeReplaceTriggers(this.triggerTransport(), oldClOrdIds, newTickets);
  }

  /**
   * Explicitly re-place one or more lost trigger groups (each 1 lone trigger or 2 OCO triggers)
   * over WebSocket with fresh `clOrdId`s and OCO rollback on 2-leg groups.
   *
   * Strictly opt-in: this method never runs automatically.
   */
  public async placeTriggersAgain(
    groups: readonly (readonly TriggerTicket[])[],
  ): Promise<readonly PlaceAgainGroupResult[]> {
    return executePlaceTriggersAgain(this.triggerTransport(), groups);
  }

  private async submitCloseTickets(
    tickets: readonly CloseOrderTicket[],
  ): Promise<{ readonly sent: readonly SentCloseOrder[]; readonly failures: readonly CloseOrderFailure[] }> {
    const sent: SentCloseOrder[] = [];
    const failures: CloseOrderFailure[] = [];

    for (const ticket of tickets) {
      const reqId = this.nextReqId();
      const clOrdId = this.nextClOrdId();
      const reqIdStr = reqId.toString(10);
      try {
        const frame = await this.sendAndAwait(
          () => {
            this.ws.newOrder({
              reqId,
              clOrdId,
              instrument: ticket.instrument,
              side: ticket.side,
              qty: ticket.qty,
              ordType: "market",
              price: 0n,
              tif: "ioc",
              reduceOnly: true,
              ...(ticket.positionSide !== undefined ? { positionSide: ticket.positionSide } : {}),
            });
          },
          (msg) =>
            (msg.type === "orderAccepted" && msg.reqRef === reqIdStr) ||
            (msg.type === "orderRejected" && msg.reqRef === reqIdStr) ||
            (msg.type === "edgeReject" && msg.reqRef === reqIdStr),
        );
        if (frame.type === "orderAccepted") {
          sent.push({
            clOrdId,
            orderId: parseOptionalUnsignedBigInt(frame.orderId),
            ticket,
            status: frame.status,
          });
        } else if (frame.type === "orderRejected") {
          failures.push({
            clOrdId,
            ticket,
            reason: formatEdgeReject(frame.reason, frame.text),
          });
        } else if (frame.type === "edgeReject") {
          failures.push({
            clOrdId,
            ticket,
            reason: formatEdgeReject(frame.reason, frame.text),
          });
        }
      } catch (err: unknown) {
        failures.push({
          clOrdId,
          ticket,
          reason: formatErrorReason(err),
        });
      }
    }

    return { sent, failures };
  }

  private triggerTransport(): TriggerTransport {
    return {
      nextClOrdId: (): bigint => this.nextClOrdId(),
      placeTrigger: async (
        clOrdId: bigint,
        oco: bigint,
        ticket: TriggerTicket,
      ): Promise<TriggerSubmitOutcome> => {
        const reqId = this.nextReqId();
        const reqIdStr = reqId.toString(10);
        const price = ticket.ordType === "market" ? 0n : ticket.price;
        const tif: WsTriggerTif = ticket.ordType === "market" ? "" : ticket.tif;
        try {
          const frame = await this.sendAndAwait(
            () => {
              this.ws.placeTrigger({
                reqId,
                clOrdId,
                instrument: ticket.instrument,
                side: ticket.side,
                qty: ticket.qty,
                source: ticket.source,
                op: ticket.op,
                level: ticket.level,
                ordType: ticket.ordType,
                price,
                tif,
                reduceOnly: ticket.reduceOnly,
                oco,
                ...(ticket.positionSide !== undefined ? { positionSide: ticket.positionSide } : {}),
              });
            },
            (msg) =>
              (msg.type === "triggerAccepted" && msg.reqRef === reqIdStr) ||
              (msg.type === "triggerRejected" && msg.reqRef === reqIdStr) ||
              (msg.type === "edgeReject" && msg.reqRef === reqIdStr),
          );
          if (frame.type === "triggerAccepted") {
            return {
              ok: true,
              triggerId: parseOptionalUnsignedBigInt(frame.triggerId),
            };
          }
          if (frame.type === "triggerRejected") {
            return { ok: false, reason: frame.reason };
          }
          if (frame.type === "edgeReject") {
            return { ok: false, reason: formatEdgeReject(frame.reason, frame.text) };
          }
          return { ok: false, reason: `unexpected ws frame: ${frame.type}` };
        } catch (err: unknown) {
          return { ok: false, reason: formatErrorReason(err) };
        }
      },
      cancelTrigger: async (clOrdId: bigint): Promise<TriggerCancelOutcome> => {
        const reqId = this.nextReqId();
        const reqIdStr = reqId.toString(10);
        try {
          const frame = await this.sendAndAwait(
            () => {
              this.ws.cancelTrigger(reqId, clOrdId);
            },
            (msg) =>
              (msg.type === "triggerCancelled" && msg.reqRef === reqIdStr) ||
              (msg.type === "triggerRejected" && msg.reqRef === reqIdStr) ||
              (msg.type === "edgeReject" && msg.reqRef === reqIdStr),
          );
          if (frame.type === "triggerCancelled") {
            return { ok: true };
          }
          if (frame.type === "triggerRejected") {
            return { ok: false, reason: frame.reason };
          }
          if (frame.type === "edgeReject") {
            return { ok: false, reason: formatEdgeReject(frame.reason, frame.text) };
          }
          return { ok: false, reason: `unexpected ws frame: ${frame.type}` };
        } catch (err: unknown) {
          return { ok: false, reason: formatErrorReason(err) };
        }
      },
    };
  }

  private sendAndAwait(
    sendFn: () => void,
    predicate: (frame: WsServerFrame) => boolean,
  ): Promise<WsServerFrame> {
    return new Promise<WsServerFrame>((resolve, reject) => {
      let settled = false;
      let offMsg: (() => void) | undefined = undefined;
      let offClose: (() => void) | undefined = undefined;

      const cleanup = (): void => {
        clearTimeout(timer);
        offMsg?.();
        offClose?.();
      };

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          cleanup();
          reject(new SessionError(`ws response timed out after ${this.responseTimeoutMs} ms`));
        }
      }, this.responseTimeoutMs);

      offMsg = this.ws.onMessage((frame) => {
        if (!settled && predicate(frame)) {
          settled = true;
          cleanup();
          resolve(frame);
        }
      });

      offClose = this.ws.onClose((code) => {
        if (!settled) {
          settled = true;
          cleanup();
          reject(new SessionError(`ws closed while awaiting response (code ${code})`));
        }
      });

      try {
        sendFn();
      } catch (err: unknown) {
        settled = true;
        cleanup();
        reject(err instanceof Error ? err : new SessionError("ws send failed", undefined, { cause: err }));
      }
    });
  }
}
