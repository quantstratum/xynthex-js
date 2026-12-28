// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import {
  decodeWsFrame,
  encodeWsFrame,
  type AccountAnswer,
  type ArbitragePackages,
  type BookAnswer,
  type CandlesAnswer,
  type EquityAnswer,
  type FillRow,
  type FillsAnswer,
  type FundingAnswer,
  type IndexAnswer,
  type InstrumentAnswer,
  type InstrumentDefinition,
  type InstrumentsAnswer,
  type MarkGreeks,
  type MarksAnswer,
  type MassCancelAnswer,
  type OrderAnswer,
  type OrderReport,
  type OrdersAnswer,
  type OrderView,
  type PositionAnswer,
  type PositionsAnswer,
  type PublicConfig,
  type ReferenceAnswer,
  type RunAnswer,
  type RunsAnswer,
  type SessionAnswer,
  type StatusAnswer,
  type TradesAnswer,
  type TriggersAnswer,
  type WsAccountSnapshotFrame,
  type WsAdlCloseFrame,
  type WsBookDeltaFrame,
  type WsBookSnapshotFrame,
  type WsCancelRejectedFrame,
  type WsClientFrame,
  type WsCollateralFrame,
  type WsDefinitionsEndFrame,
  type WsEdgeRejectFrame,
  type WsErrorFrame,
  type WsFillFrame,
  type WsFixingFrame,
  type WsFundingRateFrame,
  type WsHeartbeatFrame,
  type WsIndexValueFrame,
  type WsInstrumentStatusFrame,
  type WsLiquidationStatusFrame,
  type WsMarkFrame,
  type WsMassCancelRejectedFrame,
  type WsMassCancelReportFrame,
  type WsOpenOrderFrame,
  type WsOpenTriggerFrame,
  type WsOptionForwardFrame,
  type WsOrderAcceptedFrame,
  type WsOrderDoneFrame,
  type WsOrderRejectedFrame,
  type WsOrderReplacedFrame,
  type WsPositionFrame,
  type WsRefSnapshotFrame,
  type WsReleaseEndFrame,
  type WsReplaceRejectedFrame,
  type WsReplayCompleteFrame,
  type WsReplayGapFrame,
  type WsRunEndedFrame,
  type WsRunStatusFrame,
  type WsServerFrame,
  type WsSessionClosedFrame,
  type WsSessionInfoFrame,
  type WsSettledFrame,
  type WsSettlementFrame,
  type WsSubscribedFrame,
  type WsTradeFrame,
  type WsTriggerAcceptedFrame,
  type WsTriggerCancelledFrame,
  type WsTriggerDeferredFrame,
  type WsTriggerFiredFrame,
  type WsTriggerRejectedFrame,
  type WsWelcomeFrame,
} from "../src/index.js";

const SAMPLE_ECONOMICS = {
  fees: {
    linear: { makerBps: "-0.5", takerBps: "2.5", basis: "notional" },
    option: { makerBps: "0", takerBps: "3.0", basis: "underlyingCapped", cap: "0.125" },
  },
  margin: {
    rule: "xynthex-m2/1",
    imRate: "0.1",
    mmRate: "0.05",
    optIm: "0.15",
    optFloor: "0.1",
  },
} as const;

const SAMPLE_PREVIOUS_RUN = {
  runId: "run-0001",
  verification: "verified",
  outputHash: "abcdef0123456789",
} as const;

const SAMPLE_INSTRUMENT: InstrumentDefinition = {
  type: "instrumentDefinition",
  feedSeq: "100",
  releaseT: "1800000000000000000",
  defSeq: "5",
  eventT: "1800000000000000000",
  instrument: 1,
  symbol: "XYZ-USDC",
  kind: "Spot",
  underlying: "XYZ",
  quote: "USDC",
  settlement: "USDC",
  contractSize: "1",
  tick: "0.01",
  lot: "0.001",
  minQty: "1",
  maxQty: "100000",
  feeSchedule: 0,
  expiry: "0",
  listingTime: "1800000000000000000",
  strike: "0",
  putCall: "None",
  status: "Active",
};

describe("v1.2.60 REST contract types", () => {
  it("matches every REST answer against the server v1.2.60 OpenAPI contract", () => {
    const authConfig = {
      apiOrigin: "",
      fixEndpoint: "xynthex.quantstratum.com:9878",
      googleEnabled: true,
      guestEnabled: true,
      sbeMdEndpoint: "xynthex.quantstratum.com:9880",
      sbeOeEndpoint: "xynthex.quantstratum.com:9879",
    } satisfies PublicConfig;

    const status = {
      runId: "run-0002",
      phase: "live",
      sealed: false,
      k: "1",
      t: "1800000001000000000",
      startT: "1800000000000000000",
      endT: "1800086400000000000",
      startWall: "1776000000000000000",
      endWall: "1776086400000000000",
      previous: SAMPLE_PREVIOUS_RUN,
      verifyMismatch: 0,
      verifyUnverifiable: 0,
      arbitrage: {
        started: "10",
        executed: "9",
      } satisfies ArbitragePackages,
      history: {
        state: "ok",
        written: "1000",
        dropped: "0",
        skipped: "0",
        restartStreak: "0",
        accountDropped: "0",
        failed: null,
      },
    } satisfies StatusAnswer;

    const runs = {
      runs: [
        {
          runId: "run-0002",
          status: "running",
          startWall: "1776000000000000000",
          endWall: null,
          startT: "1800000000000000000",
          endT: null,
        },
      ],
      next: null,
    } satisfies RunsAnswer;

    const run = {
      runId: "run-0002",
      phase: "live",
      sealed: false,
      k: "1",
      t: "1800000001000000000",
      startT: "1800000000000000000",
      endT: "1800086400000000000",
      startWall: "1776000000000000000",
      endWall: "1776086400000000000",
      previous: SAMPLE_PREVIOUS_RUN,
      verifyMismatch: 0,
      verifyUnverifiable: 0,
      cashDecimals: 6,
      xyzQuantum: "0.001",
      economics: SAMPLE_ECONOMICS,
      lagNs: "12000",
      lateCount: "0",
      feedSeq: "100",
      releaseT: "1800000001000000000",
    } satisfies RunAnswer;

    const instruments = {
      runId: "run-0002",
      defSeq: "5",
      instruments: [SAMPLE_INSTRUMENT],
      past: [
        {
          symbol: "XYZ-20261225-1000-C",
          kind: "Option",
          underlying: "XYZ",
          quote: "USDC",
          settlement: "USDC",
          expiry: "1798156800000000000",
          strike: "1000",
          putCall: "Call",
          tick: "0.01",
          lot: "0.001",
          contractSize: "1",
          status: "Expired",
          statusT: "1798156800000000000",
          lastInstrument: 99,
        },
      ],
      feedSeq: "100",
      releaseT: "1800000001000000000",
    } satisfies InstrumentsAnswer;

    const instrument = {
      instrument: SAMPLE_INSTRUMENT,
      feedSeq: "100",
      releaseT: "1800000001000000000",
    } satisfies InstrumentAnswer;

    const reference = {
      reference: {
        type: "refSnapshot",
        feedSeq: "100",
        releaseT: "1800000001000000000",
        refSeq: "12",
        index: { eventT: "1800000001000000000", value: "1000.25", stale: false },
        forwards: [{ expiry: "1800500000000000000", eventT: "1800000001000000000", value: "1001.50" }],
        fixings: [{ expiry: "1800500000000000000", k: "1", value: "1000.25" }],
      },
      settlements: [{ expiry: "1798156800000000000", price: "995.00" }],
      feedSeq: "100",
      releaseT: "1800000001000000000",
    } satisfies ReferenceAnswer;

    const marks = {
      marks: [
        {
          instrument: 1,
          instSeq: "42",
          value: "1000.50",
          openInterest: null,
          status: "Active",
        },
        {
          instrument: 42,
          instSeq: "42",
          value: "15.96",
          openInterest: "7",
          status: "Active",
          greeks: {
            forward: "100",
            iv: "0.80000000001",
            delta: "0.579259709439",
            gamma: "0.009776067349",
            vega: "0.195521346988",
            theta: "-0.085707987721",
          } satisfies MarkGreeks,
        },
      ],
      feedSeq: "100",
      releaseT: "1800000001000000000",
    } satisfies MarksAnswer;

    const funding = {
      instrument: 2,
      funding: {
        t: "1800000000000000000",
        rate: "0.0001000000",
        premium: "0.0000500000",
        interest: "0.0000500000",
        mark: "1000.50",
      },
      predicted: {
        rate: "0.0001200000",
        premium: "0.0000700000",
        interest: "0.0000500000",
        nextFundingT: "1800028800000000000",
      },
      feedSeq: "100",
      releaseT: "1800000001000000000",
    } satisfies FundingAnswer;

    const book = {
      book: {
        type: "bookSnapshot",
        feedSeq: "100",
        releaseT: "1800000001000000000",
        instrument: 1,
        instSeq: "42",
        part: 0,
        lastPart: true,
        levels: [
          { side: "bid", price: "100000", qty: "25" },
          { side: "ask", price: "100010", qty: "30" },
        ],
      },
      feedSeq: "100",
      releaseT: "1800000001000000000",
    } satisfies BookAnswer;

    const trades = {
      instrument: 1,
      trades: [
        { tradeId: "501", price: "100010", qty: "5", takerSide: "bid" },
        { tradeId: "502", price: "100000", qty: "3", takerSide: "ask" },
      ],
      feedSeq: "100",
      releaseT: "1800000001000000000",
    } satisfies TradesAnswer;

    const candles = {
      instrument: 1,
      symbol: "XYZ-USDC",
      tf: "1m",
      bars: [
        {
          t: "1800000000000000000",
          open: "100000",
          high: "100100",
          low: "99950",
          close: "100050",
          volume: "250",
          pq: "25005000",
          trades: 14,
        },
      ],
      older: false,
      instSeq: "42",
      tradeId: "502",
      sinceT: "1800000000000000000",
      totalVolume: "250",
      totalPq: "25005000",
      viewSeq: "100",
      complete: true,
      dropped: "0",
      runId: "run-0002",
      runStart: "1800000000000000000",
      gaps: [
        {
          from: "1799999000000000000",
          to: "1800000000000000000",
          reason: "restart",
          releases: "0",
        },
      ],
      segment: "live",
      feedSeq: "100",
      releaseT: "1800000001000000000",
    } satisfies CandlesAnswer;

    const index = {
      tf: "1m",
      bars: [
        {
          t: "1800000000000000000",
          open: "1000.00",
          high: "1001.25",
          low: "999.75",
          close: "1000.50",
        },
      ],
      older: false,
      gaps: [],
    } satisfies IndexAnswer;

    const triggers = {
      triggers: [
        {
          triggerId: "7001",
          clOrdId: "2001",
          session: 3,
          instrument: 1,
          side: "sell",
          qty: "10",
          source: "mark",
          op: "atOrBelow",
          level: "99000",
          ordType: "market",
          price: "0",
          tif: "",
          reduceOnly: true,
          oco: "0",
        },
      ],
    } satisfies TriggersAnswer;

    const equity = {
      equity: [{ t: "1800000001000000000", equity: "10000000000" }],
    } satisfies EquityAnswer;

    const orders = {
      orders: [
        {
          orderId: "9001",
          clOrdId: "1001",
          session: 3,
          instrument: 1,
          side: "buy",
          price: "100000",
          leaves: "10",
          cumQty: "0",
          status: "new",
        },
      ],
    } satisfies OrdersAnswer;

    const orderView = {
      order: orders.orders[0] ?? null,
      reports: [],
    } satisfies OrderView;

    const orderAnswer = {
      outcome: "accepted",
      orderId: "9001",
      clOrdId: "1001",
      status: "new",
      cumQty: "0",
      leaves: "10",
      reports: [],
    } satisfies OrderAnswer;

    const massCancel = {
      outcome: "accepted",
      orders: 1,
      triggersCancelled: 1,
      reports: [],
    } satisfies MassCancelAnswer;

    const fills = {
      runId: "run-0002",
      fills: [],
      through: "10",
      latest: "10",
      oldest: "1",
    } satisfies FillsAnswer;

    const session = {
      session: 3,
      cod: "on",
      closed: false,
    } satisfies SessionAnswer;

    const account = {
      seq: "10",
      t: "1800000001000000000",
      positionCount: 1,
      collateral: {
        seq: "10",
        t: "1800000001000000000",
        cash: "10000000000",
        xyz: "0",
        equity: "10005000000",
        collateral: "10000000000",
        im: "50000",
        mm: "25000",
        closed: { realised: "1000", fees: "-50", funding: "25" },
      },
      liquidation: null,
      settled: [],
      previousRun: {
        runId: "run-0001",
        realised: "5000",
        fees: "-100",
        funding: "0",
      },
    } satisfies AccountAnswer;

    const freshGuestAccount = {
      seq: "0",
      t: "1800000001000000000",
      positionCount: 0,
      collateral: null,
      liquidation: null,
      settled: [],
    } satisfies AccountAnswer;

    const positionView = {
      positionId: "1",
      instrument: 1,
      lots: "10",
      basis: "10000000",
      entryPrice: "1000.00",
      mark: "1000.50",
      upnl: "5000",
      realised: "0",
      fees: "-250",
      funding: "0",
      im: "50000",
      mm: "25000",
      greeks: {
        forward: "1001.50",
        iv: "0.45",
        unit: { delta: "0.5", gamma: "0.01", vega: "10.0", theta: "-2.5" },
        position: { delta: "5.0", gamma: "0.10", vega: "100.0", theta: "-25.0" },
      },
    };

    const positions = {
      seq: "10",
      t: "1800000001000000000",
      positions: [positionView],
      next: null,
      greeks: [
        {
          underlying: "XYZ",
          delta: "5.0",
          gamma: "0.10",
          vega: "100.0",
          theta: "-25.0",
        },
      ],
    } satisfies PositionsAnswer;

    const position = {
      seq: "10",
      t: "1800000001000000000",
      position: positionView,
    } satisfies PositionAnswer;

    expect(authConfig.guestEnabled).toBe(true);
    expect(status.previous.verification).toBe("verified");
    expect(runs.runs).toHaveLength(1);
    expect(run.economics.margin.rule).toBe("xynthex-m2/1");
    expect(instruments.past[0]?.lastInstrument).toBe(99);
    expect(instrument.instrument.symbol).toBe("XYZ-USDC");
    expect(reference.reference.index.value).toBe("1000.25");
    expect(marks.marks[0]?.status).toBe("Active");
    expect(funding.predicted.nextFundingT).toBe("1800028800000000000");
    expect(book.book.levels.find((level) => level.side === "bid")?.price).toBe("100000");
    expect(trades.trades[0]?.takerSide).toBe("bid");
    expect(trades.trades[1]?.takerSide).toBe("ask");
    expect(candles.bars[0]?.open).toBe("100000");
    expect(candles.bars[0]?.volume).toBe("250");
    expect(candles.bars[0]?.trades).toBe(14);
    expect(index.bars[0]?.close).toBe("1000.50");
    expect(triggers.triggers[0]?.session).toBe(3);
    expect(equity.equity).toHaveLength(1);
    expect(orderView.order?.orderId).toBe("9001");
    expect(orderAnswer.outcome).toBe("accepted");
    expect(massCancel.orders).toBe(1);
    expect(fills.through).toBe("10");
    expect(session.session).toBe(3);
    expect(account.collateral.closed.realised).toBe("1000");
    expect(freshGuestAccount.collateral).toBeNull();
    expect(positions.greeks[0]?.underlying).toBe("XYZ");
    expect(position.position.positionId).toBe("1");
  });
});

describe("v1.2.60 WebSocket contract types", () => {
  it("matches every WS server frame and preserves reqId on client frames vs reqRef on reports", () => {
    const welcome = {
      type: "welcome",
      protocol: 1,
      feed: 1,
      heartbeatMs: 5000,
      account: 42,
      runId: "run-0002",
      cashDecimals: 6,
      xyzQuantum: "0.001",
      startT: "1800000000000000000",
      endT: "1800086400000000000",
      economics: SAMPLE_ECONOMICS,
    } satisfies WsWelcomeFrame;

    const errorFrame = {
      type: "error",
      reason: "UnknownInstrument",
      id: 1,
      instrument: 999,
    } satisfies WsErrorFrame;

    const orderErrorFrame = {
      type: "error",
      reason: "SessionNotOpen",
      reqId: "100",
      clOrdId: "1001",
    } satisfies WsErrorFrame;

    const subscribed = {
      type: "subscribed",
      id: 1,
    } satisfies WsSubscribedFrame;

    const definitionsEnd = {
      type: "definitionsEnd",
      id: 1,
      defSeq: "5",
    } satisfies WsDefinitionsEndFrame;

    const instStatus = {
      type: "instrumentStatus",
      feedSeq: "101",
      releaseT: "1800000002000000000",
      defSeq: "6",
      eventT: "1800000002000000000",
      instrument: 1,
      status: "Halted",
    } satisfies WsInstrumentStatusFrame;

    const bookSnapshot = {
      type: "bookSnapshot",
      feedSeq: "101",
      releaseT: "1800000002000000000",
      instrument: 1,
      instSeq: "42",
      part: 0,
      lastPart: true,
      levels: [{ side: "bid", price: "100000", qty: "10" }],
    } satisfies WsBookSnapshotFrame;

    const bookDelta = {
      type: "bookDelta",
      feedSeq: "102",
      releaseT: "1800000003000000000",
      instrument: 1,
      instSeq: "43",
      levels: [{ side: "ask", price: "100010", qty: "15" }],
    } satisfies WsBookDeltaFrame;

    const trade = {
      type: "trade",
      feedSeq: "103",
      releaseT: "1800000004000000000",
      instrument: 1,
      instSeq: "44",
      eventT: "1800000004000000000",
      tradeId: "503",
      price: "100010",
      qty: "5",
      takerSide: "bid",
    } satisfies WsTradeFrame;

    const mark = {
      type: "mark",
      feedSeq: "104",
      releaseT: "1800000005000000000",
      instrument: 2,
      instSeq: "45",
      eventT: "1800000005000000000",
      value: "1000.50",
      openInterest: "1200",
      predictedFunding: {
        rate: "0.0001200000",
        premium: "0.0000700000",
        interest: "0.0000500000",
        nextFundingT: "1800028800000000000",
      },
    } satisfies WsMarkFrame;

    const fundingRate = {
      type: "fundingRate",
      feedSeq: "105",
      releaseT: "1800000006000000000",
      instrument: 2,
      instSeq: "46",
      eventT: "1800000006000000000",
      rate: "0.0001000000",
      premium: "0.0000500000",
      interest: "0.0000500000",
      mark: "1000.50",
    } satisfies WsFundingRateFrame;

    const indexValue = {
      type: "indexValue",
      feedSeq: "106",
      releaseT: "1800000007000000000",
      refSeq: "13",
      eventT: "1800000007000000000",
      value: "1000.40",
      stale: false,
    } satisfies WsIndexValueFrame;

    const optionForward = {
      type: "optionForward",
      feedSeq: "107",
      releaseT: "1800000008000000000",
      refSeq: "14",
      eventT: "1800000008000000000",
      expiry: "1800500000000000000",
      value: "1001.60",
    } satisfies WsOptionForwardFrame;

    const fixing = {
      type: "fixing",
      feedSeq: "108",
      releaseT: "1800000009000000000",
      refSeq: "15",
      eventT: "1800000009000000000",
      expiry: "1800500000000000000",
      k: "2",
      value: "1000.45",
    } satisfies WsFixingFrame;

    const settlement = {
      type: "settlement",
      feedSeq: "109",
      releaseT: "1800000010000000000",
      refSeq: "16",
      eventT: "1800000010000000000",
      expiry: "1800500000000000000",
      price: "1000.45",
    } satisfies WsSettlementFrame;

    const refSnapshot = {
      type: "refSnapshot",
      feedSeq: "110",
      releaseT: "1800000011000000000",
      refSeq: "16",
      index: { eventT: "1800000011000000000", value: "1000.45", stale: false },
      forwards: [],
      fixings: [],
    } satisfies WsRefSnapshotFrame;

    const releaseEnd = {
      type: "releaseEnd",
      feedSeq: "110",
      releaseT: "1800000011000000000",
    } satisfies WsReleaseEndFrame;

    const heartbeat = {
      type: "heartbeat",
      feedSeq: "110",
      releaseT: "1800000011000000000",
    } satisfies WsHeartbeatFrame;

    const runStatus = {
      type: "runStatus",
      k: "1",
      lagNs: "10000",
      lateCount: "0",
      sealed: false,
      phase: "live",
      t: "1800000011000000000",
      startT: "1800000000000000000",
      endT: "1800086400000000000",
      startWall: "1776000000000000000",
      endWall: "1776086400000000000",
      previous: SAMPLE_PREVIOUS_RUN,
      verifyMismatch: 0,
      verifyUnverifiable: 0,
    } satisfies WsRunStatusFrame;

    const runEnded = {
      type: "runEnded",
      feedSeq: "999",
    } satisfies WsRunEndedFrame;

    const sessionInfo = {
      type: "sessionInfo",
      session: 3,
      account: 42,
      cod: "on",
      cashDecimals: 6,
      xyzQuantum: "0.001",
    } satisfies WsSessionInfoFrame;

    const orderAccepted = {
      type: "orderAccepted",
      acctSeq: "1",
      seq: "111",
      index: 0,
      t: "1800000012000000000",
      session: 3,
      replayed: false,
      orderId: "9001",
      clOrdId: "1001",
      instrument: 1,
      side: "buy",
      cumQty: "0",
      cumCash: "0",
      leaves: "10",
      status: "new",
      reqRef: "100",
      reqSession: 3,
      limit: "100000",
    } satisfies WsOrderAcceptedFrame;

    const orderRejected = {
      type: "orderRejected",
      acctSeq: "2",
      seq: "112",
      index: 0,
      t: "1800000013000000000",
      session: 3,
      replayed: false,
      orderId: "0",
      clOrdId: "1002",
      instrument: 1,
      side: "buy",
      cumQty: "0",
      cumCash: "0",
      leaves: "0",
      status: "rejected",
      reqRef: "101",
      reqSession: 3,
      reason: "PostOnlyWouldCross",
      subCode: 32,
      text: "post-only order would cross book",
    } satisfies WsOrderRejectedFrame;

    const fill = {
      type: "fill",
      acctSeq: "3",
      seq: "113",
      index: 0,
      t: "1800000014000000000",
      session: 3,
      replayed: false,
      orderId: "9001",
      clOrdId: "1001",
      instrument: 1,
      side: "buy",
      cumQty: "5",
      cumCash: "5000000",
      leaves: "5",
      status: "partiallyFilled",
      tradeId: "504",
      liquidity: "maker",
      price: "100000",
      qty: "5",
      fee: "-250",
    } satisfies WsFillFrame;

    const orderDone = {
      type: "orderDone",
      acctSeq: "4",
      seq: "114",
      index: 0,
      t: "1800000015000000000",
      session: 3,
      replayed: false,
      orderId: "9001",
      clOrdId: "1001",
      instrument: 1,
      side: "buy",
      cumQty: "10",
      cumCash: "10000000",
      leaves: "0",
      status: "filled",
      terminal: "filled",
      cancelReason: null,
    } satisfies WsOrderDoneFrame;

    const orderReplaced = {
      type: "orderReplaced",
      acctSeq: "5",
      seq: "115",
      index: 0,
      t: "1800000016000000000",
      session: 3,
      replayed: false,
      orderId: "9002",
      clOrdId: "1003",
      instrument: 1,
      side: "buy",
      cumQty: "0",
      cumCash: "0",
      leaves: "12",
      status: "replaced",
      reqRef: "102",
      reqSession: 3,
      price: "100020",
      qty: "12",
    } satisfies WsOrderReplacedFrame;

    const replaceRejected = {
      type: "replaceRejected",
      acctSeq: "6",
      seq: "116",
      index: 0,
      t: "1800000017000000000",
      session: 3,
      replayed: false,
      orderId: "9002",
      clOrdId: "1003",
      instrument: 1,
      side: "buy",
      cumQty: "0",
      cumCash: "0",
      leaves: "12",
      status: "new",
      reqRef: "103",
      reqSession: 3,
      reason: "InvalidPrice",
      subCode: 22,
    } satisfies WsReplaceRejectedFrame;

    const cancelRejected = {
      type: "cancelRejected",
      acctSeq: "7",
      seq: "117",
      index: 0,
      t: "1800000018000000000",
      session: 3,
      replayed: false,
      orderId: "9999",
      clOrdId: "0",
      instrument: 1,
      side: "buy",
      cumQty: "0",
      cumCash: "0",
      leaves: "0",
      status: "rejected",
      reqRef: "104",
      reqSession: 3,
      reason: "UnknownOrder",
    } satisfies WsCancelRejectedFrame;

    const edgeReject = {
      type: "edgeReject",
      refTemplate: "newOrder",
      reqRef: "105",
      clOrdId: "1004",
      orderId: "0",
      reason: "RateLimited",
      text: "too many requests",
    } satisfies WsEdgeRejectFrame;

    const replayGap = {
      type: "replayGap",
      oldest: "1",
    } satisfies WsReplayGapFrame;

    const replayComplete = {
      type: "replayComplete",
      through: "7",
      latest: "7",
    } satisfies WsReplayCompleteFrame;

    const sessionClosed = {
      type: "sessionClosed",
      acctSeq: "8",
      seq: "118",
      index: 0,
      t: "1800000019000000000",
      session: 3,
      replayed: false,
      closeReason: "takenOver",
      cancelled: 1,
    } satisfies WsSessionClosedFrame;

    const triggerAccepted = {
      type: "triggerAccepted",
      acctSeq: "9",
      seq: "119",
      index: 0,
      t: "1800000020000000000",
      session: 3,
      replayed: false,
      reqRef: "106",
      reqSession: 3,
      triggerId: "7001",
      clOrdId: "2001",
      instrument: 1,
      side: "sell",
      qty: "10",
      source: "mark",
      op: "atOrBelow",
      level: "99000",
      ordType: "market",
      price: "0",
      tif: "",
      reduceOnly: true,
      oco: "0",
    } satisfies WsTriggerAcceptedFrame;

    const triggerRejected = {
      type: "triggerRejected",
      acctSeq: "10",
      seq: "120",
      index: 0,
      t: "1800000021000000000",
      session: 3,
      replayed: false,
      reqRef: "107",
      reqSession: 3,
      clOrdId: "2002",
      reason: "invalid",
    } satisfies WsTriggerRejectedFrame;

    const triggerFired = {
      type: "triggerFired",
      acctSeq: "11",
      seq: "121",
      index: 0,
      t: "1800000022000000000",
      session: 3,
      replayed: false,
      triggerId: "7001",
      clOrdId: "2001",
      qty: "10",
    } satisfies WsTriggerFiredFrame;

    const triggerCancelled = {
      type: "triggerCancelled",
      acctSeq: "12",
      seq: "122",
      index: 0,
      t: "1800000023000000000",
      session: 3,
      replayed: false,
      reqRef: "108",
      reqSession: 3,
      triggerId: "7001",
      reason: "requested",
    } satisfies WsTriggerCancelledFrame;

    const triggerDeferred = {
      type: "triggerDeferred",
      acctSeq: "13",
      seq: "123",
      index: 0,
      t: "1800000024000000000",
      session: 3,
      replayed: false,
      triggerId: "7001",
    } satisfies WsTriggerDeferredFrame;

    const massCancelReport = {
      type: "massCancelReport",
      acctSeq: "14",
      seq: "124",
      index: 0,
      t: "1800000025000000000",
      session: 3,
      replayed: false,
      reqRef: "109",
      reqSession: 3,
      instrument: 1,
      side: "buy",
      triggers: true,
      orders: 2,
      triggersCancelled: 1,
    } satisfies WsMassCancelReportFrame;

    const massCancelRejected = {
      type: "massCancelRejected",
      acctSeq: "15",
      seq: "125",
      index: 0,
      t: "1800000026000000000",
      session: 3,
      replayed: false,
      reqRef: "110",
      reqSession: 3,
      instrument: null,
      side: null,
      triggers: false,
      reason: "NotAuthorized",
    } satisfies WsMassCancelRejectedFrame;

    const adlClose = {
      type: "adlClose",
      acctSeq: "16",
      seq: "126",
      index: 0,
      t: "1800000027000000000",
      session: 0,
      replayed: false,
      instrument: 2,
      side: "sell",
      lots: "5",
      position: "0",
      cash: "500000",
      atMark: true,
    } satisfies WsAdlCloseFrame;

    const liquidationStatus = {
      type: "liquidationStatus",
      acctSeq: "17",
      seq: "127",
      index: 0,
      t: "1800000028000000000",
      session: 0,
      replayed: false,
      state: "ended",
      outcome: "recovered",
    } satisfies WsLiquidationStatusFrame;

    const collateral = {
      type: "collateral",
      seq: "128",
      t: "1800000029000000000",
      cash: "10000000000",
      xyz: "100000",
      equity: "10100000000",
      collateral: "10000000000",
      im: "50000",
      mm: "25000",
      margins: [{ instrument: 2, im: "50000", mm: "25000" }],
      positions: [
        {
          positionId: "2",
          instrument: 2,
          lots: "10",
          basis: "10000000",
          entryPrice: "1000.00",
          mark: "1000.50",
          upnl: "5000",
          realised: "0",
          fees: "-250",
          funding: "100",
        },
      ],
      closed: { realised: "1000", fees: "-50", funding: "25" },
    } satisfies WsCollateralFrame;

    const accountSnapshot = {
      type: "accountSnapshot",
      id: 4,
      seq: "128",
      t: "1800000029000000000",
      orders: [
        {
          orderId: "9002",
          clOrdId: "1003",
          session: 3,
          instrument: 1,
          side: "buy",
          price: "100020",
          leaves: "12",
          cumQty: "0",
          status: "new",
        },
      ],
      triggers: [
        {
          triggerId: "7001",
          clOrdId: "2001",
          session: 3,
          instrument: 1,
          side: "sell",
          qty: "10",
          source: "mark",
          op: "atOrBelow",
          level: "99000",
          ordType: "market",
          price: "0",
          tif: "",
          reduceOnly: true,
          oco: "0",
        },
      ],
      positions: [{ instrument: 2, lots: "10" }],
      collateral: {
        seq: "128",
        t: "1800000029000000000",
        cash: "10000000000",
        xyz: "100000",
        equity: "10100000000",
        collateral: "10000000000",
        im: "50000",
        mm: "25000",
        margins: [{ instrument: 2, im: "50000", mm: "25000" }],
        closed: { realised: "1000", fees: "-50", funding: "25" },
      },
      liquidation: null,
      equityHistory: [{ t: "1800000029000000000", equity: "10100000000" }],
      settled: [
        {
          seq: "120",
          t: "1800000021000000000",
          instrument: 0,
          lots: "2",
          price: "1000.00",
          cash: "5000",
          atRunStart: "XYZ-20261225-1000-C",
        },
      ],
    } satisfies WsAccountSnapshotFrame;

    const openOrder = {
      type: "openOrder",
      seq: "129",
      t: "1800000030000000000",
      orderId: "9002",
      clOrdId: "1003",
      session: 3,
      instrument: 1,
      side: "buy",
      price: "100020",
      leaves: "12",
      cumQty: "0",
      status: "new",
    } satisfies WsOpenOrderFrame;

    const openTrigger = {
      type: "openTrigger",
      seq: "130",
      t: "1800000031000000000",
      status: "open",
      triggerId: "7001",
      clOrdId: "2001",
      session: 3,
      instrument: 1,
      side: "sell",
      qty: "10",
      source: "mark",
      op: "atOrBelow",
      level: "99000",
      ordType: "market",
      price: "0",
      tif: "",
      reduceOnly: true,
      oco: "0",
    } satisfies WsOpenTriggerFrame;

    const position = {
      type: "position",
      seq: "131",
      t: "1800000032000000000",
      instrument: 2,
      lots: "10",
    } satisfies WsPositionFrame;

    const settled = {
      type: "settled",
      seq: "132",
      t: "1800000033000000000",
      instrument: 3,
      lots: "5",
      price: "1000.00",
      cash: "25000",
    } satisfies WsSettledFrame;

    const allServerFrames: readonly WsServerFrame[] = [
      welcome,
      errorFrame,
      orderErrorFrame,
      subscribed,
      definitionsEnd,
      SAMPLE_INSTRUMENT,
      instStatus,
      bookSnapshot,
      bookDelta,
      trade,
      mark,
      fundingRate,
      indexValue,
      optionForward,
      fixing,
      settlement,
      refSnapshot,
      releaseEnd,
      heartbeat,
      runStatus,
      runEnded,
      sessionInfo,
      orderAccepted,
      orderRejected,
      fill,
      orderDone,
      orderReplaced,
      replaceRejected,
      cancelRejected,
      edgeReject,
      replayGap,
      replayComplete,
      sessionClosed,
      triggerAccepted,
      triggerRejected,
      triggerFired,
      triggerCancelled,
      triggerDeferred,
      massCancelReport,
      massCancelRejected,
      adlClose,
      liquidationStatus,
      accountSnapshot,
      openOrder,
      openTrigger,
      position,
      settled,
      collateral,
    ];

    expect(allServerFrames).toHaveLength(48);
    for (const frame of allServerFrames) {
      const decoded = decodeWsFrame(JSON.stringify(frame));
      expect(decoded).toEqual(frame);
    }

    // Verify outbound client frames keep reqId and match inbound report reqRef
    const outboundNewOrder: WsClientFrame = {
      type: "newOrder",
      reqId: "100",
      clOrdId: "1001",
      instrument: 1,
      side: "buy",
      qty: "10",
      ordType: "limit",
      price: "100000",
      tif: "gtc",
    };
    const encoded = JSON.parse(encodeWsFrame(outboundNewOrder)) as { reqId: string };
    expect(encoded.reqId).toBe(orderAccepted.reqRef);

    // Verify OrderReport and FillRow unions cover all 20 report variants and 2 fill variants
    const orderReports: readonly OrderReport[] = [
      orderAccepted,
      orderRejected,
      fill,
      orderDone,
      orderReplaced,
      replaceRejected,
      cancelRejected,
      massCancelReport,
      massCancelRejected,
      edgeReject,
      triggerAccepted,
      triggerRejected,
      triggerFired,
      triggerCancelled,
      triggerDeferred,
      sessionClosed,
      adlClose,
      liquidationStatus,
      {
        type: "positionModeChanged",
        acctSeq: "100",
        seq: "200",
        index: 0,
        t: "1800000040000000000",
        session: 3,
        replayed: false,
        reqRef: "50",
        reqSession: 3,
        mode: "hedge",
      },
      {
        type: "positionModeRejected",
        acctSeq: "101",
        seq: "201",
        index: 0,
        t: "1800000041000000000",
        session: 3,
        replayed: false,
        reqRef: "51",
        reqSession: 3,
        reason: "OpenPosition",
      },
    ];
    expect(orderReports).toHaveLength(20);

    const fillRows: readonly FillRow[] = [fill, adlClose];
    expect(fillRows).toHaveLength(2);
  });
});
