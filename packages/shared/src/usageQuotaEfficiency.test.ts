import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, type UsageQuotaHistory } from "@t3tools/contracts";

import {
  computeQuotaTokenEfficiency,
  doesQuotaWindowMatchModel,
  formatQuotaTokensPerPercent,
  resolveQuotaWindowBounds,
  selectWindowTokenEfficiencies,
} from "./usageQuotaEfficiency.ts";
import {
  formatQuotaTokenEfficiencyDisplay,
  formatQuotaTokenEfficiencyUnavailableReason,
  QUOTA_TOKEN_EFFICIENCY_ESTIMATE_LABEL,
  QUOTA_TOKEN_EFFICIENCY_TOOLTIP,
  QUOTA_TOKEN_EFFICIENCY_UNAVAILABLE_LABEL,
} from "./usageLimitsCopy.ts";

describe("usageQuotaEfficiency", () => {
  it("resolves half-open current and completed cycle window bounds strictly from resetAt and duration", () => {
    const current = resolveQuotaWindowBounds({
      mode: "current",
      resetsAt: "2026-12-10T10:00:00Z",
      windowDurationMins: 300,
      nowMs: Date.parse("2026-12-10T08:30:00Z"),
    });
    expect(current).toEqual({
      ok: true,
      windowStartMs: Date.parse("2026-12-10T05:00:00Z"),
      windowEndMs: Date.parse("2026-12-10T08:30:00Z"),
      windowStart: "2026-12-10T05:00:00.000Z",
      windowEnd: "2026-12-10T08:30:00.000Z",
    });

    const cappedAtReset = resolveQuotaWindowBounds({
      mode: "current",
      resetsAt: "2026-12-10T10:00:00Z",
      windowDurationMins: 300,
      nowMs: Date.parse("2026-12-10T11:00:00Z"),
    });
    expect(cappedAtReset.ok && cappedAtReset.windowEndMs).toBe(Date.parse("2026-12-10T10:00:00Z"));

    expect(
      resolveQuotaWindowBounds({
        mode: "current",
        resetsAt: null,
        windowDurationMins: 300,
        nowMs: Date.parse("2026-12-10T08:30:00Z"),
      }),
    ).toEqual({ ok: false, reason: "window_unknown" });

    expect(
      resolveQuotaWindowBounds({
        mode: "current",
        resetsAt: "2026-12-10T10:00:00Z",
        windowDurationMins: null,
        nowMs: Date.parse("2026-12-10T08:30:00Z"),
      }),
    ).toEqual({ ok: false, reason: "window_unknown" });

    expect(
      resolveQuotaWindowBounds({
        mode: "cycle",
        resetsAt: "2026-12-10T10:00:00Z",
        windowDurationMins: 300,
        closedAt: "2026-12-10T10:01:00Z",
        completeness: "partial",
      }),
    ).toEqual({ ok: false, reason: "incomplete_history" });

    expect(
      resolveQuotaWindowBounds({
        mode: "cycle",
        resetsAt: "2026-12-10T10:00:00Z",
        windowDurationMins: 300,
        closedAt: null,
        completeness: "complete",
      }),
    ).toEqual({ ok: false, reason: "incomplete_history" });
  });

  it("matches model and pool scope per driver cleanly", () => {
    expect(
      doesQuotaWindowMatchModel(
        { driver: "claudeAgent", provider: "claude", windowId: "seven_day_sonnet" },
        "claude",
        "claude-sonnet-4-5",
      ),
    ).toBe(true);
    expect(
      doesQuotaWindowMatchModel(
        { driver: "claudeAgent", provider: "claude", windowId: "seven_day_sonnet" },
        "claude",
        "claude-opus-4-6",
      ),
    ).toBe(false);

    expect(
      doesQuotaWindowMatchModel(
        { driver: "cursor", provider: "cursor", windowId: "autoPercentUsed" },
        "cursor",
        "composer-1",
      ),
    ).toBe(true);
    expect(
      doesQuotaWindowMatchModel(
        { driver: "cursor", provider: "cursor", windowId: "apiPercentUsed" },
        "cursor",
        "composer-1",
      ),
    ).toBe(false);

    expect(
      doesQuotaWindowMatchModel(
        { driver: "antigravity", provider: "antigravity", windowId: "gemini-flash" },
        "antigravity",
        "google/gemini-2.5-pro",
      ),
    ).toBe(true);
    expect(
      doesQuotaWindowMatchModel(
        { driver: "antigravity", provider: "antigravity", windowId: "3p-claude" },
        "antigravity",
        "google/gemini-2.5-pro",
      ),
    ).toBe(false);

    expect(
      doesQuotaWindowMatchModel(
        { driver: "opencode", provider: "opencode", windowId: "go_5h" },
        "opencode",
        "opencode-go/glm-5",
      ),
    ).toBe(true);
    expect(
      doesQuotaWindowMatchModel(
        { driver: "opencode", provider: "opencode", windowId: "go_5h" },
        "opencode",
        "anthropic/claude-sonnet-4",
      ),
    ).toBe(false);
  });

  it("computes estimates, enforces half-open [start, end), and categorizes unavailable states", () => {
    const startMs = Date.parse("2026-12-10T05:00:00Z");
    const endMs = Date.parse("2026-12-10T10:00:00Z");
    const res = computeQuotaTokenEfficiency({
      scope: { driver: "codex", provider: "codex", windowId: "primary" },
      bounds: {
        mode: "current",
        resetsAt: "2026-12-10T10:00:00Z",
        windowDurationMins: 300,
        nowMs: Date.parse("2026-12-10T09:00:00Z"),
      },
      usedPercent: 10,
      records: [
        { provider: "codex", timestampMs: startMs - 1, model: "gpt-5.3-codex", tokens: 999_999 },
        { provider: "codex", timestampMs: startMs, model: "gpt-5.3-codex", tokens: 12_000_000 },
        {
          provider: "codex",
          timestampMs: Date.parse("2026-12-10T07:00:00Z"),
          model: "custom-unpriced",
          tokens: 6_000_000,
        },
        {
          provider: "codex",
          timestampMs: endMs,
          model: "gpt-5.3-codex",
          tokens: 500_000,
          tokensUnknown: true,
        },
        {
          provider: "claude",
          timestampMs: startMs + 1_000,
          model: "claude-sonnet-4",
          tokens: 5_000_000,
        },
      ],
    });
    expect(res).toEqual({
      kind: "estimate",
      tokensPerPercent: 1_800_000,
      tokens: 18_000_000,
      percentUsed: 10,
      windowStart: "2026-12-10T05:00:00.000Z",
      windowEnd: "2026-12-10T09:00:00.000Z",
    });

    expect(
      computeQuotaTokenEfficiency({
        scope: { driver: "codex", provider: "codex", windowId: "primary" },
        bounds: {
          mode: "current",
          resetsAt: "2026-12-10T10:00:00Z",
          windowDurationMins: 300,
          nowMs: Date.parse("2026-12-10T09:00:00Z"),
        },
        usedPercent: 0.99,
        records: [
          { provider: "codex", timestampMs: startMs, model: "gpt-5.3-codex", tokens: 10_000 },
        ],
      }),
    ).toEqual({ kind: "unavailable", reason: "below_min_percent" });

    expect(
      computeQuotaTokenEfficiency({
        scope: { driver: "codex", provider: "codex", windowId: "primary" },
        bounds: {
          mode: "current",
          resetsAt: "2026-12-10T10:00:00Z",
          windowDurationMins: 300,
          nowMs: Date.parse("2026-12-10T09:00:00Z"),
        },
        usedPercent: 5,
        records: [],
      }),
    ).toEqual({ kind: "unavailable", reason: "usage_outside_t3" });

    expect(
      computeQuotaTokenEfficiency({
        scope: { driver: "codex", provider: "codex", windowId: "primary" },
        bounds: {
          mode: "current",
          resetsAt: "2026-12-10T10:00:00Z",
          windowDurationMins: 300,
          nowMs: Date.parse("2026-12-10T09:00:00Z"),
        },
        usedPercent: 5,
        records: [
          {
            provider: "codex",
            timestampMs: startMs + 1000,
            model: "gpt-5.3-codex",
            tokens: 0,
            tokensUnknown: true,
          },
        ],
      }),
    ).toEqual({ kind: "unavailable", reason: "tokens_missing" });
  });

  it("formats M and K units accurately without em-dashes or zero values", () => {
    expect(formatQuotaTokensPerPercent(1_800_000)?.text).toBe("~1.8M tokens / 1%");
    expect(formatQuotaTokensPerPercent(100_000)?.text).toBe("~0.1M tokens / 1%");
    expect(formatQuotaTokensPerPercent(99_900)?.text).toBe("~99.9K tokens / 1%");
    expect(formatQuotaTokensPerPercent(99_999)?.text).toBe("~0.1M tokens / 1%");
    expect(formatQuotaTokensPerPercent(45_200)?.text).toBe("~45.2K tokens / 1%");
    expect(formatQuotaTokensPerPercent(12)?.text).toBe("~<0.1K tokens / 1%");
    expect(formatQuotaTokensPerPercent(0)).toBeNull();
    expect(formatQuotaTokensPerPercent(Number.NaN)).toBeNull();
    expect(formatQuotaTokensPerPercent(Number.POSITIVE_INFINITY)).toBeNull();
    expect(formatQuotaTokensPerPercent(-5)).toBeNull();

    expect(QUOTA_TOKEN_EFFICIENCY_ESTIMATE_LABEL).toBe("Estimated");
    expect(QUOTA_TOKEN_EFFICIENCY_UNAVAILABLE_LABEL).toBe("Unavailable");
    expect(QUOTA_TOKEN_EFFICIENCY_TOOLTIP).toBe(
      "Tokens recorded by T3 in this window divided by the quota percentage used. Excludes usage outside T3; not a measured quota capacity.",
    );
    expect(QUOTA_TOKEN_EFFICIENCY_TOOLTIP).not.toContain("—");
    expect(formatQuotaTokenEfficiencyUnavailableReason("usage_outside_t3")).toBe(
      "Usage outside T3 likely",
    );
    const display = formatQuotaTokenEfficiencyDisplay({
      kind: "estimate",
      tokensPerPercent: 1_800_000,
      tokens: 18_000_000,
      percentUsed: 10,
      windowStart: "2026-12-10T05:00:00.000Z",
      windowEnd: "2026-12-10T09:00:00.000Z",
    });
    expect(display).toEqual({
      kind: "estimate",
      label: "Estimated",
      valueText: "~1.8M tokens / 1%",
      text: "Estimated: ~1.8M tokens / 1%",
      tooltip: QUOTA_TOKEN_EFFICIENCY_TOOLTIP,
    });
  });

  it("selects distinct efficiencies per account target", () => {
    const envId = EnvironmentId.make("local");
    const history: UsageQuotaHistory = {
      trackingSince: "2026-12-10T00:00:00.000Z",
      capacityStatus: "unavailable",
      generatedAt: "2026-12-10T09:00:00.000Z",
      scopes: [],
      cycles: [],
      snapshots: [],
      windowEfficiencies: [
        {
          sourceKind: "provider",
          scopeTargetKey: "provider:codex-a",
          accountScopeKey: "epoch-a",
          driver: "codex" as never,
          windowId: "primary",
          windowKind: "session",
          windowLabel: "5h Session",
          resetsAt: "2026-12-10T10:00:00.000Z",
          windowDurationMins: 300,
          usedPercent: 10,
          tokenEfficiency: {
            kind: "estimate",
            tokensPerPercent: 1_200_000,
            tokens: 12_000_000,
            percentUsed: 10,
            windowStart: "2026-12-10T05:00:00.000Z",
            windowEnd: "2026-12-10T09:00:00.000Z",
          },
        },
        {
          sourceKind: "provider",
          scopeTargetKey: "provider:codex-b",
          accountScopeKey: "epoch-b",
          driver: "codex" as never,
          windowId: "primary",
          windowKind: "session",
          windowLabel: "5h Session",
          resetsAt: "2026-12-10T10:00:00.000Z",
          windowDurationMins: 300,
          usedPercent: 20,
          tokenEfficiency: {
            kind: "unavailable",
            reason: "usage_outside_t3",
          },
        },
      ],
    };
    const resolved = selectWindowTokenEfficiencies(
      [
        {
          environmentId: envId,
          scopeTargetKey: "provider:codex-a",
          accountLabel: "Work",
          windowId: "primary",
        },
        {
          environmentId: envId,
          scopeTargetKey: "provider:codex-b",
          accountLabel: "Personal",
          windowId: "primary",
        },
      ],
      new Map([[envId, { history }]]),
    );
    expect(resolved).toHaveLength(2);
    expect(resolved[0]?.entry.tokenEfficiency.kind).toBe("estimate");
    expect(resolved[1]?.entry.tokenEfficiency).toEqual({
      kind: "unavailable",
      reason: "usage_outside_t3",
    });
  });
});
