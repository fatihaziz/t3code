import { piUsageFormat } from "@t3tools/provider-pi/server/usage";
import type { TranscriptUsageFormat } from "@t3tools/provider-core/server/usage";
import { hashCacheDiscriminator } from "./usageTranscriptReader.ts";
import { canonicalUpstream } from "./usageImports.ts";

type State = Parameters<typeof piUsageFormat.parseProjected>[1];

function parseProjected(value: unknown, state: State) {
  if (!value || typeof value !== "object" || !("type" in value)) return [];
  if (value.type === "session") {
    state.sessionId =
      "id" in value && typeof value.id === "string" && value.id
        ? hashCacheDiscriminator(value.id)
        : "";
    return [];
  }
  if (!state.sessionId || !("id" in value) || typeof value.id !== "string") return [];
  // Tool results include task rollups. Only count their underlying model calls.
  if (value.type === "model_usage") {
    if (
      "purpose" in value &&
      typeof value.purpose === "string" &&
      /^task(?:$|[_:-])/i.test(value.purpose)
    )
      return [];
  } else if (
    value.type !== "message" ||
    !("message" in value) ||
    !value.message ||
    typeof value.message !== "object" ||
    !("role" in value.message) ||
    value.message.role !== "assistant"
  )
    return [];
  const records = piUsageFormat.parseProjected(
    value.type === "model_usage" ? { ...value, type: "usage" } : value,
    state,
  );
  return records.map((record) => {
    const upstream = canonicalUpstream(record.model.split("/")[0]!);
    // Pi's entry identity survives forked sessions. Auxiliary OMP calls have no native Pi row.
    const piKey =
      value.type === "message" && record.dedupeKey
        ? hashCacheDiscriminator(record.dedupeKey)
        : null;
    const id = piKey ?? hashCacheDiscriminator(state.sessionId + ":" + value.id);
    return {
      ...record,
      sessionId: "",
      model: record.rateModel ?? record.model,
      dedupeKey: JSON.stringify([upstream, id, piKey]),
    };
  });
}

export const ompUsageFormat: TranscriptUsageFormat<State> = {
  ...piUsageFormat,
  selectFields: { ...piUsageFormat.selectFields, purpose: true },
  parseProjected,
  parseLine(line, state) {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      return [];
    }
    return parseProjected(value, state);
  },
};
