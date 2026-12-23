import { formatGroupSpendIdr } from "@t3tools/shared/groupMetrics";
import { formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { type M, mSource, msg } from "gt-react";

export function formatAgentDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0m";
  const totalMinutes = Math.round(ms / 60_000);
  if (totalMinutes < 1) {
    const seconds = Math.max(1, Math.round(ms / 1_000));
    return `${seconds}s`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

export function formatRelativeHours(hours: number | null, resolve: M = mSource): string {
  if (hours === null || !Number.isFinite(hours)) return "-";
  if (hours <= 0) return resolve(msg("Now"));
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))}m`;
  if (hours < 48) return `${hours.toFixed(1)}h`;
  return `${(hours / 24).toFixed(1)}d`;
}

export function formatPoolPercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "-";
  if (value === 0) return "0%";
  if (value < 1 && value > 0) return "<1%";
  return `${Math.round(value)}%`;
}

export function formatPaceMultiplier(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "-";
  return `${value.toFixed(value >= 10 ? 1 : 2)}×`;
}

export function formatSpendPair(
  usd: number,
  usdToIdrRate: number,
  mode: "idr" | "usd" = "idr",
): { readonly primary: string; readonly secondary: string } {
  const usdStr = formatUsd(usd);
  const idrStr = formatGroupSpendIdr(usd, usdToIdrRate);
  if (mode === "usd") {
    return { primary: usdStr, secondary: idrStr };
  }
  return { primary: idrStr, secondary: usdStr };
}

export function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return formatTokens(Math.round(value));
}

export function poolToneColor(poolKey: string): string {
  switch (poolKey.toLowerCase()) {
    case "gemini":
      return "#00b4d8";
    case "3p":
      return "#d97757";
    default:
      return "#8c7bd1";
  }
}

export function poolShortName(poolKey: string, resolve: M = mSource): string {
  switch (poolKey.toLowerCase()) {
    case "gemini":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- provider name stays English
      return "Gemini";
    case "3p":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- provider names stay English
      return "Claude/GPT";
    default:
      return resolve(msg("Default"));
  }
}

export function formatClockShort(iso: string | null): string {
  if (!iso) return "-";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "-";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(ms));
}

export function formatResetCountdown(
  iso: string | null,
  nowMs = Date.now(),
  resolve: M = mSource,
): string {
  if (!iso) return "-";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "-";
  const diff = ms - nowMs;
  if (diff <= 0) return resolve(msg("Reset due"));
  const time = formatRelativeHours(diff / 3_600_000, resolve);
  return resolve(msg`Resets in ${{ time }}`);
}

export function normalizeReportingProvider(
  driver: string,
):
  | "codex"
  | "claude"
  | "grok"
  | "cursor"
  | "opencode"
  | "antigravity"
  | "pi"
  | "muse"
  | "omp"
  | "9router"
  | null {
  const d = driver.trim().toLowerCase();
  if (d === "claudecode" || d === "claudeagent" || d === "claude") return "claude";
  if (d === "codex" || d === "openai") return "codex";
  if (d === "antigravity" || d === "antigravity-cli") return "antigravity";
  if (d === "opencode") return "opencode";
  if (d === "grok") return "grok";
  if (d === "cursor") return "cursor";
  if (d === "pi") return "pi";
  if (d === "muse") return "muse";
  if (d === "omp") return "omp";
  if (d === "9router" || d === "ninerouter") return "9router";
  return null;
}

export function modelChipColor(model: string, poolKey: string): string {
  const lower = model.toLowerCase();
  if (lower.includes("claude")) return "#d97757";
  if (lower.includes("gemini")) return "#00b4d8";
  if (
    lower.includes("gpt") ||
    lower.startsWith("o1") ||
    lower.startsWith("o3") ||
    lower.startsWith("o4")
  ) {
    return "#10a37f";
  }
  if (lower.includes("deepseek")) return "#5b9bbd";
  return poolToneColor(poolKey);
}
