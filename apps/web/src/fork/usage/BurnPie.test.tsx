import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { BurnPie, buildBurnPieWedgePath, burnPiePolarPoint } from "./BurnPie";

describe("BurnPie geometry helpers", () => {
  it("maps 0, 90, 180, 270 degrees clockwise starting from 12 o'clock", () => {
    const top = burnPiePolarPoint(16, 16, 10, 0);
    const right = burnPiePolarPoint(16, 16, 10, 90);
    const bottom = burnPiePolarPoint(16, 16, 10, 180);
    const left = burnPiePolarPoint(16, 16, 10, 270);

    expect(top.x).toBeCloseTo(16, 5);
    expect(top.y).toBeCloseTo(6, 5);
    expect(right.x).toBeCloseTo(26, 5);
    expect(right.y).toBeCloseTo(16, 5);
    expect(bottom.x).toBeCloseTo(16, 5);
    expect(bottom.y).toBeCloseTo(26, 5);
    expect(left.x).toBeCloseTo(6, 5);
    expect(left.y).toBeCloseTo(16, 5);
  });

  it("returns empty path for zero-width wedge and dual-arc path for full circle", () => {
    expect(buildBurnPieWedgePath(16, 16, 13.5, 45, 45)).toBe("");
    const full = buildBurnPieWedgePath(16, 16, 13.5, 0, 360);
    expect(full.match(/A /g)?.length).toBe(2);
    expect(full.endsWith("Z")).toBe(true);
  });

  it("sets large-arc-flag for sweeps over 180 degrees", () => {
    const small = buildBurnPieWedgePath(16, 16, 13.5, 0, 90);
    const large = buildBurnPieWedgePath(16, 16, 13.5, 0, 240);
    expect(small).toContain("0 0 1");
    expect(large).toContain("0 1 1");
  });
});

describe("BurnPie component", () => {
  it("renders remaining wedge, hatched predicted drain wedge, and white floor needle", () => {
    const html = renderToStaticMarkup(
      <BurnPie
        remainingPct={72}
        predictedRemainAtResetPct={38}
        floorPct={55}
        size={16}
        title="Weekly quota: 72% left"
      />,
    );

    expect(html).toContain('width="16"');
    expect(html).toContain('height="16"');
    expect(html).toContain('data-burn-tone="surplus"');
    expect(html).toContain('data-slot="burn-pie-remaining"');
    expect(html).toContain('data-slot="burn-pie-drain"');
    expect(html).toContain('data-slot="burn-pie-needle"');
    expect(html).toContain('stroke-linecap="round"');
    expect(html).toContain("<title>Weekly quota: 72% left</title>");
    expect(html).toContain("fill-success");
  });

  it("assigns unique SVG pattern IDs across sibling BurnPie instances", () => {
    const html = renderToStaticMarkup(
      <div>
        <BurnPie remainingPct={60} predictedRemainAtResetPct={30} floorPct={50} />
        <BurnPie remainingPct={40} predictedRemainAtResetPct={10} floorPct={55} />
      </div>,
    );

    const ids = [...html.matchAll(/<pattern id="([^"]+)"/g)].map((match) => match[1]);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("handles 0% remaining and null floor without NaN or empty wedges", () => {
    const html = renderToStaticMarkup(
      <BurnPie remainingPct={0} predictedRemainAtResetPct={0} floorPct={null} size={28} />,
    );

    expect(html).not.toContain("NaN");
    expect(html).toContain('data-burn-tone="critical"');
    expect(html).not.toContain('data-slot="burn-pie-remaining"');
    expect(html).not.toContain('data-slot="burn-pie-drain"');
    expect(html).not.toContain('data-slot="burn-pie-needle"');
  });

  it("flags deficit tone in amber/rose and hides drain wedge when idle", () => {
    const html = renderToStaticMarkup(
      <BurnPie remainingPct={42} predictedRemainAtResetPct={42} floorPct={50} />,
    );

    expect(html).toContain('data-burn-tone="warn"');
    expect(html).toContain('data-burn-deficit="true"');
    expect(html).toContain("fill-warning");
    expect(html).not.toContain('data-slot="burn-pie-drain"');
    expect(html).toContain('data-slot="burn-pie-needle"');
  });
});
