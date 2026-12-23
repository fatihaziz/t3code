import { createFileRoute } from "@tanstack/react-router";

import { GroupsPage, type GroupsRouteSearch } from "../fork/groups/GroupsPage";
import type { KanbanSortKey } from "../fork/groups/projectWasteModel";

const VALID_SORT_KEYS = new Set<KanbanSortKey>([
  "waste",
  "wrong_model",
  "tokens",
  "spend",
  "tokens_per_run",
  "name",
]);

export const Route = createFileRoute("/_chat/groups")({
  validateSearch: (raw: Record<string, unknown>): GroupsRouteSearch => {
    const tab =
      raw.tab === "board" || raw.tab === "projects" || raw.tab === "groups" || raw.tab === "pace"
        ? raw.tab
        : undefined;
    const cardMode =
      raw.cardMode === "threads" ? "threads" : raw.cardMode === "projects" ? "projects" : undefined;
    const sort =
      typeof raw.sort === "string" && VALID_SORT_KEYS.has(raw.sort as KanbanSortKey)
        ? (raw.sort as KanbanSortKey)
        : undefined;
    const flagged =
      raw.flagged === "1" || raw.flagged === 1 || raw.flagged === true ? "1" : undefined;
    const model = typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : undefined;
    const project =
      typeof raw.project === "string" && raw.project.trim() ? raw.project.trim() : undefined;
    const windowVal =
      raw.window === 1 || raw.window === "1"
        ? (1 as const)
        : raw.window === 30 || raw.window === "30"
          ? (30 as const)
          : raw.window === 7 || raw.window === "7"
            ? (7 as const)
            : undefined;
    const status =
      raw.status === "flagged" ||
      raw.status === "running" ||
      raw.status === "paused" ||
      raw.status === "all"
        ? raw.status
        : undefined;
    const currency = raw.currency === "usd" ? "usd" : raw.currency === "idr" ? "idr" : undefined;
    const group = typeof raw.group === "string" && raw.group.trim() ? raw.group.trim() : undefined;
    const q = typeof raw.q === "string" && raw.q.trim() ? raw.q : undefined;
    return {
      tab,
      cardMode,
      sort,
      flagged,
      model,
      project,
      window: windowVal,
      status,
      currency,
      group,
      q,
    };
  },
  component: GroupsPage,
});
