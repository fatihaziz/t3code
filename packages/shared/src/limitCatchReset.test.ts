import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  computeBurnPieGeometry,
  computeCatchResetBudget,
  HOUR_MS,
  integrateActiveWorkdayMs,
  MINUTE_MS,
  nextLocalMidnightMs,
  reconcileRoundedPercentages,
} from "./limitCatchReset.ts";

const DAY_MS = 24 * HOUR_MS;

describe("integrateActiveWorkdayMs & DST safety", () => {
  it("measures actual 23h spring-forward and 25h fall-back days in America/New_York", () => {
    const springStart = Date.parse("2026-03-08T05:00:00.000Z"); // 2026-03-08 00:00 EST
    const springEnd = nextLocalMidnightMs(springStart, "America/New_York");
    expect(springEnd - springStart).toBe(23 * HOUR_MS);

    const fallStart = Date.parse("2026-11-01T04:00:00.000Z"); // 2026-11-01 00:00 EDT
    const fallEnd = nextLocalMidnightMs(fallStart, "America/New_York");
    expect(fallEnd - fallStart).toBe(25 * HOUR_MS);

    const allDays = new Set([0, 1, 2, 3, 4, 5, 6]);
    expect(integrateActiveWorkdayMs(springStart, springEnd, allDays, "America/New_York")).toBe(
      23 * HOUR_MS,
    );
    expect(integrateActiveWorkdayMs(fallStart, fallEnd, allDays, "America/New_York")).toBe(
      25 * HOUR_MS,
    );
  });

  it("handles positive-offset IANA timezone boundaries (Asia/Jakarta UTC+7)", () => {
    // 2026-05-04 18:00Z is 2026-05-05 01:00 WIB (Tuesday)
    const now = Date.parse("2026-05-04T18:00:00.000Z");
    const nextMid = nextLocalMidnightMs(now, "Asia/Jakarta");
    // Next WIB midnight is 2026-05-06 00:00 WIB = 2026-05-05T17:00:00.000Z
    expect(DateTime.formatIso(DateTime.makeUnsafe(nextMid))).toBe("2026-05-05T17:00:00.000Z");
  });
});

describe("computeCatchResetBudget", () => {
  it("computes Mon-Fri workday-weighted floor, surplus, deficit, and safeTodayPct", () => {
    // Window: Mon 2026-05-04 00:00Z -> Mon 2026-05-11 00:00Z (7d, UTC)
    const start = Date.parse("2026-05-04T00:00:00.000Z");
    const reset = start + 7 * DAY_MS;
    // Wed 2026-05-06 12:00Z => 2.5 of 5 active weekdays elapsed => floor = 50%
    const wedNoon = Date.parse("2026-05-06T12:00:00.000Z");
    const budget = computeCatchResetBudget({
      remainingPct: 68,
      nowMs: wedNoon,
      resetsAtMs: reset,
      windowDurationMs: 7 * DAY_MS,
      velocityPctPerHr5m: 0.2,
      velocityPctPerHr1h: 0.2,
      activeWeekdays: [1, 2, 3, 4, 5],
      reservePct: 5,
      timeZone: "UTC",
      sampleCount: 10,
    });

    expect(budget.floorMode).toBe("workday");
    expect(budget.isInactiveDay).toBe(false);
    expect(budget.floorPct).toBeCloseTo(50, 5);
    expect(budget.surplusPct).toBeCloseTo(18, 5);
    expect(budget.deficitPct).toBe(0);
    // End of Wed = 3/5 active elapsed => floor_end = 40%; safeToday = 68 - 40 - 5 = 23
    expect(budget.safeTodayPct).toBeCloseTo(23, 5);
    expect(budget.burnState).toBe("OK");
  });

  it("applies the inactive-day guardrail on weekends (suppresses deficit, safeToday = remaining)", () => {
    const start = Date.parse("2026-05-04T00:00:00.000Z");
    const reset = start + 7 * DAY_MS;
    // Sat 2026-05-09 10:00Z => all 5 weekdays elapsed => floor = 0%, test below floor on inactive day too
    const saturday = Date.parse("2026-05-09T10:00:00.000Z");
    const satBudget = computeCatchResetBudget({
      remainingPct: 12,
      nowMs: saturday,
      resetsAtMs: reset,
      windowDurationMs: 7 * DAY_MS,
      activeWeekdays: [1, 2, 3, 4, 5],
      reservePct: 5,
      timeZone: "UTC",
      sampleCount: 5,
    });
    expect(satBudget.isInactiveDay).toBe(true);
    expect(satBudget.safeTodayPct).toBe(12);
    expect(satBudget.deficitPct).toBe(0);

    // Window starting Fri 00:00Z -> next Fri 00:00Z, checked Saturday with low remaining < 80% floor
    const friStart = Date.parse("2026-05-08T00:00:00.000Z");
    const friBudget = computeCatchResetBudget({
      remainingPct: 50,
      nowMs: saturday,
      resetsAtMs: friStart + 7 * DAY_MS,
      windowDurationMs: 7 * DAY_MS,
      activeWeekdays: [1, 2, 3, 4, 5],
      reservePct: 5,
      timeZone: "UTC",
      sampleCount: 5,
    });
    expect(friBudget.isInactiveDay).toBe(true);
    expect(friBudget.floorPct).toBeCloseTo(80, 5);
    expect(friBudget.deficitPct).toBe(0);
    expect(friBudget.safeTodayPct).toBe(50);
  });

  it("forces linear floor on 5h windows and short windows <= 12h", () => {
    const now = Date.parse("2026-05-06T12:00:00.000Z");
    const fiveHour = computeCatchResetBudget({
      remainingPct: 40,
      nowMs: now,
      resetsAtMs: now + 2.5 * HOUR_MS,
      windowDurationMs: 5 * HOUR_MS,
      activeWeekdays: [1, 2, 3, 4, 5],
      timeZone: "UTC",
      sampleCount: 10,
    });
    expect(fiveHour.floorMode).toBe("linear");
    expect(fiveHour.floorPct).toBeCloseTo(50, 5);
    expect(fiveHour.deficitPct).toBeCloseTo(10, 5);
    // Reset happens before midnight, so remaining is usable until reset.
    expect(fiveHour.safeTodayPct).toBe(40);
  });

  it("falls back to linear when active total is less than 1h or 10% of window duration", () => {
    const now = Date.parse("2026-05-06T12:00:00.000Z");
    const budget = computeCatchResetBudget({
      remainingPct: 75,
      nowMs: now,
      resetsAtMs: now + 3.5 * DAY_MS,
      windowDurationMs: 7 * DAY_MS,
      activeWeekdays: [], // zero active days
      timeZone: "UTC",
      sampleCount: 5,
    });
    expect(budget.floorMode).toBe("linear");
    expect(budget.floorPct).toBeCloseTo(50, 5);
  });

  it("requires BOTH 5m and 1h velocity breach for SRE burn-rate alerts", () => {
    const now = Date.parse("2026-05-04T02:00:00.000Z");
    const reset = now + 168 * HOUR_MS; // exact 7d remaining -> sustainable = 100/168 = 0.5952%/h
    const sustainable = 100 / 168;

    // Single 5m spike only => OK
    const spikeOnly = computeCatchResetBudget({
      remainingPct: 100,
      nowMs: now,
      resetsAtMs: reset,
      windowDurationMs: 170 * HOUR_MS,
      velocityPctPerHr5m: sustainable * 5,
      velocityPctPerHr1h: sustainable * 1.1,
      timeZone: "UTC",
      sampleCount: 10,
    });
    expect(spikeOnly.burnState).toBe("OK");

    // Slow burn: lambda_slow = 0.05 * 168 / 6 = 1.4x
    const slow = computeCatchResetBudget({
      remainingPct: 100,
      nowMs: now,
      resetsAtMs: reset,
      windowDurationMs: 170 * HOUR_MS,
      velocityPctPerHr5m: sustainable * 1.6,
      velocityPctPerHr1h: sustainable * 1.5,
      timeZone: "UTC",
      sampleCount: 10,
    });
    expect(slow.burnState).toBe("SLOW");

    // Fast burn: lambda_fast = 0.02 * 168 / 1 = 3.36x
    const fast = computeCatchResetBudget({
      remainingPct: 100,
      nowMs: now,
      resetsAtMs: reset,
      windowDurationMs: 170 * HOUR_MS,
      velocityPctPerHr5m: sustainable * 4,
      velocityPctPerHr1h: sustainable * 3.5,
      timeZone: "UTC",
      sampleCount: 10,
    });
    expect(fast.burnState).toBe("FAST");

    // Critical burn: lambda_critical = 0.05 * 168 / 1 = 8.4x
    const critical = computeCatchResetBudget({
      remainingPct: 100,
      nowMs: now,
      resetsAtMs: reset,
      windowDurationMs: 170 * HOUR_MS,
      velocityPctPerHr5m: sustainable * 9,
      velocityPctPerHr1h: sustainable * 8.6,
      timeZone: "UTC",
      sampleCount: 10,
    });
    expect(critical.burnState).toBe("CRITICAL");
  });

  it("handles rollover-pending, 15m warming grace, and missing resetsAt", () => {
    const now = Date.parse("2026-05-06T12:00:00.000Z");

    const rollover = computeCatchResetBudget({
      remainingPct: 15,
      nowMs: now,
      resetsAtMs: now - 5 * MINUTE_MS,
      windowDurationMs: 7 * DAY_MS,
      velocityPctPerHr5m: 50,
      velocityPctPerHr1h: 50,
      sampleCount: 10,
    });
    expect(rollover.isRolloverPending).toBe(true);
    expect(rollover.floorPct).toBe(0);
    expect(rollover.safeTodayPct).toBe(15);
    expect(rollover.deficitPct).toBe(0);
    expect(rollover.burnState).toBe("OK");

    const warming = computeCatchResetBudget({
      remainingPct: 90,
      nowMs: now,
      resetsAtMs: now + 7 * DAY_MS - 5 * MINUTE_MS,
      windowDurationMs: 7 * DAY_MS,
      velocityPctPerHr5m: 100,
      velocityPctPerHr1h: 100,
      sampleCount: 10,
    });
    expect(warming.isWarming).toBe(true);
    expect(warming.burnState).toBe("OK");

    const rolloverWarming = computeCatchResetBudget({
      remainingPct: 90,
      nowMs: now,
      resetsAtMs: now + 6 * DAY_MS,
      windowDurationMs: 7 * DAY_MS,
      velocityPctPerHr5m: 100,
      velocityPctPerHr1h: 100,
      sampleCount: 10,
      lastResetRolloverMs: now - 2 * MINUTE_MS,
    });
    expect(rolloverWarming.isWarming).toBe(true);
    expect(rolloverWarming.burnState).toBe("OK");

    const missingReset = computeCatchResetBudget({
      remainingPct: 60,
      nowMs: now,
      resetsAtMs: null,
      windowDurationMs: null,
      velocityPctPerHr1h: 2,
    });
    expect(missingReset.floorMode).toBe("none");
    expect(missingReset.floorPct).toBeNull();
    expect(missingReset.projectedEmptyAtMs).toBe(now + 30 * HOUR_MS);
  });
});

describe("computeBurnPieGeometry", () => {
  it("guards 0%, 100%, NaN, and undefined floor", () => {
    const empty = computeBurnPieGeometry({
      remainingPct: 0,
      predictedRemainAtResetPct: 0,
      floorPct: 40,
    });
    expect(empty.hasRemainingWedge).toBe(false);
    expect(empty.hasDrainWedge).toBe(false);
    expect(empty.remainingDeg).toBe(0);
    expect(empty.isDeficit).toBe(true);
    expect(empty.tone).toBe("critical");

    const full = computeBurnPieGeometry({
      remainingPct: 100,
      predictedRemainAtResetPct: 100,
      floorPct: 50,
    });
    expect(full.hasRemainingWedge).toBe(true);
    expect(full.hasDrainWedge).toBe(false);
    expect(full.remainingDeg).toBe(360);
    expect(full.floorDeg).toBe(180);
    expect(full.tone).toBe("surplus");

    const bad = computeBurnPieGeometry({
      remainingPct: Number.NaN,
      predictedRemainAtResetPct: Number.POSITIVE_INFINITY,
      floorPct: Number.NaN,
    });
    expect(bad.remainingPct).toBe(0);
    expect(bad.hasFloorNeedle).toBe(false);
    expect(bad.floorDeg).toBeNull();
    expect(bad.isDeficit).toBe(false);
  });

  it("computes drain wedge and warn/healthy tones accurately", () => {
    const deficit = computeBurnPieGeometry({
      remainingPct: 45,
      predictedRemainAtResetPct: 25,
      floorPct: 50,
    });
    expect(deficit.isDeficit).toBe(true);
    expect(deficit.tone).toBe("warn");
    expect(deficit.hasDrainWedge).toBe(true);
    expect(deficit.drainStartDeg).toBeCloseTo(90, 5);
    expect(deficit.drainEndDeg).toBeCloseTo(162, 5);
    expect(deficit.floorDeg).toBeCloseTo(180, 5);

    const healthy = computeBurnPieGeometry({
      remainingPct: 52,
      predictedRemainAtResetPct: 52,
      floorPct: 50,
    });
    expect(healthy.tone).toBe("healthy");
    expect(healthy.isDeficit).toBe(false);
    expect(healthy.hasDrainWedge).toBe(false);
  });
});

describe("reconcileRoundedPercentages", () => {
  it("reconciles rounded share lists to sum to 100 using largest remainder", () => {
    const shares = reconcileRoundedPercentages([84, 7, 6, 2, 2]);
    expect(shares).toEqual([83, 7, 6, 2, 2]);
    expect(shares.reduce((sum, value) => sum + value, 0)).toBe(100);

    const thirds = reconcileRoundedPercentages([1, 1, 1]);
    expect(thirds).toEqual([34, 33, 33]);
    expect(thirds.reduce((sum, value) => sum + value, 0)).toBe(100);
  });

  it("handles empty, zero, negative, non-finite, and single-item inputs", () => {
    expect(reconcileRoundedPercentages([])).toEqual([]);
    expect(reconcileRoundedPercentages([0, 0, 0])).toEqual([0, 0, 0]);
    expect(reconcileRoundedPercentages([-5, Number.NaN, Number.POSITIVE_INFINITY])).toEqual([
      0, 0, 0,
    ]);
    expect(reconcileRoundedPercentages([42])).toEqual([100]);
    expect(reconcileRoundedPercentages([-10, 3, Number.NaN, 1])).toEqual([0, 75, 0, 25]);
  });

  it("breaks fractional remainder ties by larger raw value then earlier index", () => {
    const byRaw = reconcileRoundedPercentages([1, 3, 2, 2]);
    expect(byRaw.reduce((sum, value) => sum + value, 0)).toBe(100);
    expect(byRaw).toEqual([12, 38, 25, 25]);

    const rawTieBreak = reconcileRoundedPercentages([2, 6, 4]);
    expect(rawTieBreak).toEqual([17, 50, 33]);
    expect(rawTieBreak.reduce((sum, value) => sum + value, 0)).toBe(100);

    const unequalRawEqualFrac = reconcileRoundedPercentages([1, 2, 3, 1, 1]);
    expect(unequalRawEqualFrac).toEqual([13, 25, 38, 12, 12]);
    expect(unequalRawEqualFrac.reduce((sum, value) => sum + value, 0)).toBe(100);
  });
});
