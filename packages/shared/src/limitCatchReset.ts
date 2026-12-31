/**
 * Closed-form Catch-Reset quota pacing math, SRE multi-window burn alerts,
 * and SVG-ready Burn-Pie geometry.
 *
 * All calculations are pure, DST-safe across IANA time zones, and guard
 * against NaN, Infinity, zero-duration windows, and clock skew.
 */

import * as DateTime from "effect/DateTime";

export const HOUR_MS = 3_600_000;
export const MINUTE_MS = 60_000;
export const SHORT_WINDOW_MAX_MS = 12 * HOUR_MS;
export const WARMING_GRACE_MS = 15 * MINUTE_MS;
export const MIN_ACTIVE_TOTAL_MS = HOUR_MS;
export const MIN_ACTIVE_FRACTION = 0.1;
export const MIN_WARMING_SAMPLES = 3;
export const VELOCITY_EPS_PCT_PER_HR = 1e-4;

/** Standard SRE burn-rate fractions (2% in 1h, 5% in 6h, critical 5% in 1h). */
const SRE_ALPHA_FAST = 0.02;
const SRE_TAU_FAST_HR = 1;
const SRE_ALPHA_SLOW = 0.05;
const SRE_TAU_SLOW_HR = 6;
const SRE_ALPHA_CRITICAL = 0.05;
const SRE_TAU_CRITICAL_HR = 1;

const DEFAULT_ACTIVE_WEEKDAYS: readonly number[] = [1, 2, 3, 4, 5];
const MAX_INTEGRATION_DAYS = 4_000;

export type CatchResetBurnState = "OK" | "SLOW" | "FAST" | "CRITICAL";
export type CatchResetFloorMode = "workday" | "linear" | "none";
export type BurnPieTone = "healthy" | "surplus" | "warn" | "critical";

export interface CatchResetBudgetInput {
  readonly remainingPct: number;
  readonly nowMs: number;
  readonly resetsAtMs: number | null;
  readonly windowDurationMs: number | null;
  readonly velocityPctPerHr5m?: number | null;
  readonly velocityPctPerHr1h?: number | null;
  readonly activeWeekdays?: ReadonlyArray<number>;
  readonly reservePct?: number;
  readonly timeZone?: string | null;
  readonly sampleCount?: number;
  readonly lastResetRolloverMs?: number | null;
}

export interface CatchResetBudget {
  readonly remainingPct: number;
  readonly floorPct: number | null;
  readonly floorMode: CatchResetFloorMode;
  readonly surplusPct: number | null;
  readonly deficitPct: number;
  readonly safeTodayPct: number;
  readonly reservePct: number;
  readonly isInactiveDay: boolean;
  readonly isRolloverPending: boolean;
  readonly isWarming: boolean;
  readonly activeElapsedMs: number | null;
  readonly activeTotalMs: number | null;
  readonly nextMidnightMs: number;
  readonly projectedEmptyAtMs: number | null;
  readonly predictedDrainPct: number;
  readonly predictedRemainAtResetPct: number;
  readonly sustainablePctPerHr: number | null;
  readonly burnRate5m: number | null;
  readonly burnRate1h: number | null;
  readonly burnState: CatchResetBurnState;
  readonly timeZone: string;
}

export interface BurnPieGeometryInput {
  readonly remainingPct: number;
  readonly predictedRemainAtResetPct: number;
  readonly floorPct: number | null;
}

export interface BurnPieGeometry {
  readonly remainingPct: number;
  readonly predictedRemainAtResetPct: number;
  readonly floorPct: number | null;
  readonly remainingDeg: number;
  readonly predictedRemainDeg: number;
  readonly floorDeg: number | null;
  readonly drainStartDeg: number;
  readonly drainEndDeg: number;
  readonly hasRemainingWedge: boolean;
  readonly hasDrainWedge: boolean;
  readonly hasFloorNeedle: boolean;
  readonly isDeficit: boolean;
  readonly tone: BurnPieTone;
}

interface LocalDateParts {
  readonly year: number;
  readonly month: number; // 1..12
  readonly day: number; // 1..31
  readonly weekday: number; // 0=Sun..6=Sat
  readonly hour: number; // 0..23
  readonly minute: number;
  readonly second: number;
}

const WEEKDAY_INDEX: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = dateTimeFormatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    dateTimeFormatters.set(timeZone, formatter);
  }
  return formatter;
}

function resolveTimeZone(timeZone: string | null | undefined): string {
  const candidate = timeZone?.trim();
  if (candidate) {
    try {
      getFormatter(candidate);
      return candidate;
    } catch {
      // Invalid IANA zone falls through to runtime default.
    }
  }
  try {
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (local) {
      getFormatter(local);
      return local;
    }
  } catch {
    // Fall back to UTC if runtime reports an unusable zone.
  }
  return "UTC";
}

function getLocalDateParts(epochMs: number, timeZone: string): LocalDateParts {
  const parts = getFormatter(timeZone).formatToParts(epochMs);
  let year = 1970;
  let month = 1;
  let day = 1;
  let weekday = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of parts) {
    switch (part.type) {
      case "year":
        year = Number.parseInt(part.value, 10);
        break;
      case "month":
        month = Number.parseInt(part.value, 10);
        break;
      case "day":
        day = Number.parseInt(part.value, 10);
        break;
      case "weekday":
        weekday = WEEKDAY_INDEX[part.value] ?? 0;
        break;
      case "hour":
        hour = Number.parseInt(part.value, 10) % 24;
        break;
      case "minute":
        minute = Number.parseInt(part.value, 10);
        break;
      case "second":
        second = Number.parseInt(part.value, 10);
        break;
    }
  }
  return { year, month, day, weekday, hour, minute, second };
}

function calendarDayKey(parts: Pick<LocalDateParts, "year" | "month" | "day">): number {
  return Date.UTC(parts.year, parts.month - 1, parts.day);
}

/**
 * Finds the exact UTC epoch ms where local calendar time in `timeZone` enters
 * `(year, month, day) 00:00:00.000`. Handles 23h/25h DST transitions and zones
 * that skip midnight on spring-forward days.
 */
function localMidnightUtcMs(year: number, month: number, day: number, timeZone: string): number {
  const targetUtc = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  const offsetAt = (epochMs: number): number => {
    const p = getLocalDateParts(epochMs, timeZone);
    return (
      Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0) -
      Math.floor(epochMs / 1000) * 1000
    );
  };

  let guess = targetUtc - offsetAt(targetUtc);
  const adjusted = targetUtc - offsetAt(guess);
  if (adjusted !== guess) {
    guess = adjusted;
  }

  // Verify the resolved instant lies on the target local day at 00:00; if a DST
  // gap jumped past 00:00 (or fell behind into the previous day), binary-search
  // the exact first instant of the target local calendar day.
  const targetKey = targetUtc;
  const guessParts = getLocalDateParts(guess, timeZone);
  if (
    calendarDayKey(guessParts) === targetKey &&
    guessParts.hour === 0 &&
    guessParts.minute === 0 &&
    guessParts.second === 0
  ) {
    return guess;
  }

  let low = guess - 36 * HOUR_MS;
  let high = guess + 36 * HOUR_MS;
  while (calendarDayKey(getLocalDateParts(low, timeZone)) >= targetKey) {
    low -= 24 * HOUR_MS;
  }
  while (calendarDayKey(getLocalDateParts(high, timeZone)) < targetKey) {
    high += 24 * HOUR_MS;
  }
  while (high - low > 1000) {
    const mid = low + Math.floor((high - low) / 2);
    if (calendarDayKey(getLocalDateParts(mid, timeZone)) >= targetKey) {
      high = mid;
    } else {
      low = mid;
    }
  }
  return Math.ceil(high / 1000) * 1000;
}

function nextLocalDate(parts: Pick<LocalDateParts, "year" | "month" | "day">): {
  readonly year: number;
  readonly month: number;
  readonly day: number;
} {
  const next = DateTime.add(DateTime.makeUnsafe(Date.UTC(parts.year, parts.month - 1, parts.day)), {
    days: 1,
  });
  const ymd = DateTime.formatIsoDateUtc(next).split("-");
  return {
    year: Number.parseInt(ymd[0]!, 10),
    month: Number.parseInt(ymd[1]!, 10),
    day: Number.parseInt(ymd[2]!, 10),
  };
}

export function nextLocalMidnightMs(epochMs: number, timeZone?: string | null): number {
  const tz = resolveTimeZone(timeZone);
  const parts = getLocalDateParts(epochMs, tz);
  const next = nextLocalDate(parts);
  return localMidnightUtcMs(next.year, next.month, next.day, tz);
}

/**
 * Integrates actual epoch ms falling on weekdays inside `activeWeekdays` across
 * `[startMs, endMs]` in `timeZone`, respecting DST day lengths (23h / 25h).
 */
export function integrateActiveWorkdayMs(
  startMs: number,
  endMs: number,
  activeWeekdays: ReadonlySet<number>,
  timeZone: string,
): number {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return 0;
  }
  if (activeWeekdays.size === 0) return 0;

  let cursor = startMs;
  let activeMs = 0;
  for (let steps = 0; steps < MAX_INTEGRATION_DAYS && cursor < endMs; steps += 1) {
    const parts = getLocalDateParts(cursor, timeZone);
    const next = nextLocalDate(parts);
    const dayEnd = localMidnightUtcMs(next.year, next.month, next.day, timeZone);
    const segmentEnd = dayEnd > cursor ? Math.min(endMs, dayEnd) : endMs;
    if (activeWeekdays.has(parts.weekday)) {
      activeMs += segmentEnd - cursor;
    }
    if (dayEnd <= cursor) break;
    cursor = segmentEnd;
  }
  return activeMs;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function sanitizeFinite(value: number | null | undefined, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function normalizeActiveWeekdays(weekdays: ReadonlyArray<number> | undefined): Set<number> {
  const source = weekdays ?? DEFAULT_ACTIVE_WEEKDAYS;
  const result = new Set<number>();
  for (const day of source) {
    if (Number.isInteger(day) && day >= 0 && day <= 6) {
      result.add(day);
    }
  }
  return result;
}

function linearFloorPct(startMs: number, durationMs: number, atMs: number): number {
  const elapsed = clamp((atMs - startMs) / durationMs, 0, 1);
  return 100 * (1 - elapsed);
}

export function computeCatchResetBudget(input: CatchResetBudgetInput): CatchResetBudget {
  const nowMs = sanitizeFinite(input.nowMs, 0);
  const timeZone = resolveTimeZone(input.timeZone);
  const remainingPct = clamp(sanitizeFinite(input.remainingPct, 0), 0, 100);
  const reservePct = clamp(sanitizeFinite(input.reservePct, 0), 0, 100);
  const activeWeekdays = normalizeActiveWeekdays(input.activeWeekdays);
  const sampleCount =
    input.sampleCount === undefined ? MIN_WARMING_SAMPLES : Math.max(0, input.sampleCount);

  const todayParts = getLocalDateParts(nowMs, timeZone);
  const isInactiveDay = !activeWeekdays.has(todayParts.weekday);
  const nextMidnight = nextLocalMidnightMs(nowMs, timeZone);

  const v5m = Math.max(0, sanitizeFinite(input.velocityPctPerHr5m, 0));
  const v1h = Math.max(0, sanitizeFinite(input.velocityPctPerHr1h, 0));
  const projectionVelocity = v1h > VELOCITY_EPS_PCT_PER_HR ? v1h : v5m;

  const hasValidReset =
    typeof input.resetsAtMs === "number" &&
    Number.isFinite(input.resetsAtMs) &&
    input.resetsAtMs > 0;
  const hasValidDuration =
    typeof input.windowDurationMs === "number" &&
    Number.isFinite(input.windowDurationMs) &&
    input.windowDurationMs > 0;

  if (!hasValidReset) {
    const projectedEmptyAtMs =
      projectionVelocity > VELOCITY_EPS_PCT_PER_HR
        ? remainingPct <= 0
          ? nowMs
          : nowMs + (remainingPct / projectionVelocity) * HOUR_MS
        : null;
    return {
      remainingPct,
      floorPct: null,
      floorMode: "none",
      surplusPct: null,
      deficitPct: 0,
      safeTodayPct: remainingPct,
      reservePct,
      isInactiveDay,
      isRolloverPending: false,
      isWarming: sampleCount < MIN_WARMING_SAMPLES,
      activeElapsedMs: null,
      activeTotalMs: null,
      nextMidnightMs: nextMidnight,
      projectedEmptyAtMs,
      predictedDrainPct: 0,
      predictedRemainAtResetPct: remainingPct,
      sustainablePctPerHr: null,
      burnRate5m: null,
      burnRate1h: null,
      burnState: "OK",
      timeZone,
    };
  }

  const resetsAtMs = input.resetsAtMs!;
  const isRolloverPending = nowMs >= resetsAtMs;
  const remainingMs = Math.max(0, resetsAtMs - nowMs);
  const remainingHours = remainingMs / HOUR_MS;

  const predictedDrainPct = clamp(projectionVelocity * remainingHours, 0, remainingPct);
  const predictedRemainAtResetPct = clamp(remainingPct - predictedDrainPct, 0, 100);
  const projectedEmptyAtMs =
    projectionVelocity > VELOCITY_EPS_PCT_PER_HR
      ? remainingPct <= 0
        ? nowMs
        : nowMs + (remainingPct / projectionVelocity) * HOUR_MS
      : null;

  const windowDurationMs = hasValidDuration ? input.windowDurationMs! : null;
  const windowStartMs = windowDurationMs !== null ? resetsAtMs - windowDurationMs : null;

  const elapsedSinceStartMs = windowStartMs !== null ? nowMs - windowStartMs : Infinity;
  const elapsedSinceRolloverMs =
    typeof input.lastResetRolloverMs === "number" && Number.isFinite(input.lastResetRolloverMs)
      ? nowMs - input.lastResetRolloverMs
      : Infinity;
  const isWarming =
    sampleCount < MIN_WARMING_SAMPLES ||
    (elapsedSinceStartMs >= 0 && elapsedSinceStartMs < WARMING_GRACE_MS) ||
    (elapsedSinceRolloverMs >= 0 && elapsedSinceRolloverMs < WARMING_GRACE_MS);

  // Floor computation (rollover-pending forces floor = 0 and suppresses deficit).
  let floorMode: CatchResetFloorMode = "none";
  let floorPct: number | null = null;
  let floorAtEndOfDay: number | null = null;
  let activeElapsedMs: number | null = null;
  let activeTotalMs: number | null = null;

  const tEnd = Math.min(resetsAtMs, nextMidnight);

  if (isRolloverPending) {
    floorMode = windowDurationMs !== null ? "linear" : "none";
    floorPct = 0;
    floorAtEndOfDay = 0;
  } else if (windowDurationMs !== null && windowStartMs !== null) {
    const forceLinear = windowDurationMs <= SHORT_WINDOW_MAX_MS;
    if (!forceLinear) {
      const total = integrateActiveWorkdayMs(windowStartMs, resetsAtMs, activeWeekdays, timeZone);
      const useWorkday =
        total >= MIN_ACTIVE_TOTAL_MS && total >= MIN_ACTIVE_FRACTION * windowDurationMs;
      if (useWorkday) {
        floorMode = "workday";
        activeTotalMs = total;
        activeElapsedMs = integrateActiveWorkdayMs(windowStartMs, nowMs, activeWeekdays, timeZone);
        const activeAtEnd = integrateActiveWorkdayMs(windowStartMs, tEnd, activeWeekdays, timeZone);
        floorPct = 100 * (1 - clamp(activeElapsedMs / total, 0, 1));
        floorAtEndOfDay = 100 * (1 - clamp(activeAtEnd / total, 0, 1));
      } else {
        floorMode = "linear";
        floorPct = linearFloorPct(windowStartMs, windowDurationMs, nowMs);
        floorAtEndOfDay = linearFloorPct(windowStartMs, windowDurationMs, tEnd);
      }
    } else {
      floorMode = "linear";
      floorPct = linearFloorPct(windowStartMs, windowDurationMs, nowMs);
      floorAtEndOfDay = linearFloorPct(windowStartMs, windowDurationMs, tEnd);
    }
  }

  const surplusPct = floorPct === null ? null : remainingPct - floorPct;
  const suppressDeficit = isRolloverPending || isInactiveDay;
  const deficitPct =
    floorPct === null || suppressDeficit ? 0 : Math.max(0, floorPct - remainingPct);

  let safeTodayPct: number;
  if (isRolloverPending || isInactiveDay || floorAtEndOfDay === null) {
    safeTodayPct = remainingPct;
  } else if (tEnd >= resetsAtMs) {
    // When reset arrives before next local midnight, remaining headroom is usable until reset.
    safeTodayPct = remainingPct;
  } else {
    safeTodayPct = clamp(remainingPct - floorAtEndOfDay - reservePct, 0, remainingPct);
  }

  // SRE dual-window burn-rate alerts (require BOTH 5m and 1h breach).
  const sustainablePctPerHr = remainingHours > 0 ? remainingPct / remainingHours : null;
  const burnRate5m =
    sustainablePctPerHr !== null
      ? v5m / Math.max(sustainablePctPerHr, VELOCITY_EPS_PCT_PER_HR)
      : null;
  const burnRate1h =
    sustainablePctPerHr !== null
      ? v1h / Math.max(sustainablePctPerHr, VELOCITY_EPS_PCT_PER_HR)
      : null;

  let burnState: CatchResetBurnState = "OK";
  if (!isRolloverPending && !isWarming && remainingHours > 0) {
    if (remainingPct <= 0) {
      burnState = "CRITICAL";
    } else if (burnRate5m !== null && burnRate1h !== null) {
      const lambdaFast = Math.max(1, (SRE_ALPHA_FAST * remainingHours) / SRE_TAU_FAST_HR);
      const lambdaSlow = Math.max(1, (SRE_ALPHA_SLOW * remainingHours) / SRE_TAU_SLOW_HR);
      const lambdaCritical = Math.max(
        2,
        (SRE_ALPHA_CRITICAL * remainingHours) / SRE_TAU_CRITICAL_HR,
      );
      if (burnRate5m > lambdaCritical && burnRate1h > lambdaCritical) {
        burnState = "CRITICAL";
      } else if (burnRate5m > lambdaFast && burnRate1h > lambdaFast) {
        burnState = "FAST";
      } else if (burnRate5m > lambdaSlow && burnRate1h > lambdaSlow) {
        burnState = "SLOW";
      }
    }
  }

  return {
    remainingPct,
    floorPct,
    floorMode,
    surplusPct,
    deficitPct,
    safeTodayPct,
    reservePct,
    isInactiveDay,
    isRolloverPending,
    isWarming,
    activeElapsedMs,
    activeTotalMs,
    nextMidnightMs: nextMidnight,
    projectedEmptyAtMs,
    predictedDrainPct,
    predictedRemainAtResetPct,
    sustainablePctPerHr,
    burnRate5m,
    burnRate1h,
    burnState,
    timeZone,
  };
}

function pctToDeg(pct: number): number {
  return 360 * clamp(sanitizeFinite(pct, 0) / 100, 0, 1);
}

export function computeBurnPieGeometry(input: BurnPieGeometryInput): BurnPieGeometry {
  const remainingPct = clamp(sanitizeFinite(input.remainingPct, 0), 0, 100);
  const predictedRemainAtResetPct = clamp(
    sanitizeFinite(input.predictedRemainAtResetPct, remainingPct),
    0,
    remainingPct,
  );
  const hasFloorNeedle = typeof input.floorPct === "number" && Number.isFinite(input.floorPct);
  const floorPct = hasFloorNeedle ? clamp(input.floorPct!, 0, 100) : null;

  const remainingDeg = pctToDeg(remainingPct);
  const predictedRemainDeg = pctToDeg(predictedRemainAtResetPct);
  const floorDeg = floorPct === null ? null : pctToDeg(floorPct);

  const hasRemainingWedge = remainingPct > 0;
  const hasDrainWedge = remainingPct > 0 && predictedRemainAtResetPct < remainingPct;
  const isDeficit = floorPct !== null && remainingPct < floorPct;

  let tone: BurnPieTone;
  if (remainingPct <= 5 || (floorPct !== null && remainingPct - floorPct < -15)) {
    tone = "critical";
  } else if (isDeficit || remainingPct <= 15) {
    tone = "warn";
  } else if (floorPct !== null && remainingPct - floorPct > 10) {
    tone = "surplus";
  } else {
    tone = "healthy";
  }

  return {
    remainingPct,
    predictedRemainAtResetPct,
    floorPct,
    remainingDeg,
    predictedRemainDeg,
    floorDeg,
    drainStartDeg: hasDrainWedge ? predictedRemainDeg : remainingDeg,
    drainEndDeg: remainingDeg,
    hasRemainingWedge,
    hasDrainWedge,
    hasFloorNeedle,
    isDeficit,
    tone,
  };
}

/**
 * Largest-remainder (Hamilton) integer rounding so share lists sum cleanly to 100.
 */
export function reconcileRoundedPercentages(values: readonly number[]): readonly number[] {
  if (values.length === 0) return [];
  const sanitized = values.map((value) => (Number.isFinite(value) && value > 0 ? value : 0));
  const total = sanitized.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return sanitized.map(() => 0);

  const exact = sanitized.map((value) => (value / total) * 100);
  const rounded = exact.map((value) => Math.floor(value));
  const remainder = 100 - rounded.reduce((sum, value) => sum + value, 0);
  if (remainder <= 0) return rounded;

  const order = exact
    .map((value, index) => ({
      index,
      fraction: value - rounded[index]!,
      raw: sanitized[index]!,
    }))
    .sort((a, b) => b.fraction - a.fraction || b.raw - a.raw || a.index - b.index);

  for (let i = 0; i < remainder && i < order.length; i += 1) {
    rounded[order[i]!.index] = rounded[order[i]!.index]! + 1;
  }
  return rounded;
}
