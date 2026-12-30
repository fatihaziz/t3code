import { type BurnPieTone, computeBurnPieGeometry } from "@t3tools/shared/limitCatchReset";
import { useId } from "react";

import { cn } from "~/lib/utils";

export interface BurnPieProps {
  readonly remainingPct: number;
  readonly predictedRemainAtResetPct: number;
  readonly floorPct: number | null;
  /** Rendered diameter in CSS pixels. Default: 16 (Mission Cards); 28-36 for HUD. */
  readonly size?: number | undefined;
  readonly title?: string | undefined;
  readonly className?: string | undefined;
  readonly "data-testid"?: string | undefined;
}

const TONE_FILL_CLASS: Readonly<Record<BurnPieTone, string>> = {
  surplus: "fill-success",
  healthy: "fill-info",
  warn: "fill-warning",
  critical: "fill-destructive",
};

export const TONE_TEXT_CLASS: Readonly<Record<BurnPieTone, string>> = {
  surplus: "text-success-foreground",
  healthy: "text-info-foreground",
  warn: "text-warning-foreground",
  critical: "text-destructive-foreground",
};

/** Converts clockwise degrees (0 at 12 o'clock) to SVG cartesian coordinates. */
export function burnPiePolarPoint(
  cx: number,
  cy: number,
  r: number,
  deg: number,
): { readonly x: number; readonly y: number } {
  const rad = ((deg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

/** Builds a closed clockwise SVG wedge path from `startDeg` to `endDeg` (0 at 12 o'clock). */
export function buildBurnPieWedgePath(
  cx: number,
  cy: number,
  r: number,
  startDeg: number,
  endDeg: number,
): string {
  const clampedStart = Math.max(0, Math.min(360, startDeg));
  const clampedEnd = Math.max(clampedStart, Math.min(360, endDeg));
  const sweep = clampedEnd - clampedStart;
  if (!Number.isFinite(sweep) || sweep <= 0.01) return "";
  if (sweep >= 359.99) {
    return [
      `M ${cx} ${(cy - r).toFixed(3)}`,
      `A ${r} ${r} 0 1 1 ${cx} ${(cy + r).toFixed(3)}`,
      `A ${r} ${r} 0 1 1 ${cx} ${(cy - r).toFixed(3)}`,
      "Z",
    ].join(" ");
  }
  const start = burnPiePolarPoint(cx, cy, r, clampedStart);
  const end = burnPiePolarPoint(cx, cy, r, clampedEnd);
  const largeArc = sweep > 180 ? 1 : 0;
  return `M ${cx} ${cy} L ${start.x.toFixed(3)} ${start.y.toFixed(3)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(3)} ${end.y.toFixed(3)} Z`;
}

/** Pure SVG quota Burn-Pie with track, remaining wedge, hatched drain, and floor needle. */
export function BurnPie({
  remainingPct,
  predictedRemainAtResetPct,
  floorPct,
  size = 16,
  title,
  className,
  "data-testid": testId,
}: BurnPieProps) {
  const rawId = useId();
  const patternId = `burn-pie-hatch-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const geometry = computeBurnPieGeometry({
    remainingPct,
    predictedRemainAtResetPct,
    floorPct,
  });

  const cx = 16;
  const cy = 16;
  const r = 13.5;
  const needleRadius = r * 0.78;
  const needleStroke = size >= 24 ? 2 : 2.6;
  const haloStroke = needleStroke + 1.2;

  const remainingPath = geometry.hasRemainingWedge
    ? buildBurnPieWedgePath(cx, cy, r, 0, geometry.remainingDeg)
    : "";
  const drainPath = geometry.hasDrainWedge
    ? buildBurnPieWedgePath(cx, cy, r, geometry.drainStartDeg, geometry.drainEndDeg)
    : "";
  const needleEnd =
    geometry.hasFloorNeedle && geometry.floorDeg !== null
      ? burnPiePolarPoint(cx, cy, needleRadius, geometry.floorDeg)
      : null;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      data-testid={testId ?? "burn-pie"}
      data-burn-tone={geometry.tone}
      data-burn-deficit={geometry.isDeficit ? "true" : undefined}
      className={cn("shrink-0 overflow-visible", className)}
    >
      {title ? <title>{title}</title> : null}
      {geometry.hasDrainWedge ? (
        <defs>
          <pattern
            id={patternId}
            width="4"
            height="4"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <line
              x1="0"
              y1="0"
              x2="0"
              y2="4"
              stroke="currentColor"
              className="text-foreground/45"
              strokeWidth="1.9"
            />
          </pattern>
        </defs>
      ) : null}

      <circle
        cx={cx}
        cy={cy}
        r={r}
        className="fill-foreground/10 stroke-foreground/15"
        strokeWidth="1.5"
      />

      {remainingPath ? (
        <path
          d={remainingPath}
          data-slot="burn-pie-remaining"
          className={TONE_FILL_CLASS[geometry.tone]}
          fillOpacity={0.85}
        />
      ) : null}

      {drainPath ? (
        <path d={drainPath} data-slot="burn-pie-drain" fill={`url(#${patternId})`} />
      ) : null}

      {needleEnd ? (
        <g pointerEvents="none" data-slot="burn-pie-needle">
          <line
            x1={cx}
            y1={cy}
            x2={needleEnd.x.toFixed(3)}
            y2={needleEnd.y.toFixed(3)}
            stroke="currentColor"
            className="text-foreground/35"
            strokeWidth={haloStroke}
            strokeLinecap="round"
          />
          <line
            x1={cx}
            y1={cy}
            x2={needleEnd.x.toFixed(3)}
            y2={needleEnd.y.toFixed(3)}
            stroke="var(--color-white)"
            strokeWidth={needleStroke}
            strokeLinecap="round"
          />
        </g>
      ) : null}
    </svg>
  );
}
