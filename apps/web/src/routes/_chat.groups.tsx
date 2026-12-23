import { createFileRoute } from "@tanstack/react-router";

import { GroupsPage, type GroupsRouteSearch } from "../fork/groups/GroupsPage";

export const Route = createFileRoute("/_chat/groups")({
  validateSearch: (raw: Record<string, unknown>): GroupsRouteSearch => {
    const tab = raw.tab === "pace" ? "pace" : raw.tab === "groups" ? "groups" : undefined;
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
    return { tab, window: windowVal, status, currency, group, q };
  },
  component: GroupsPage,
});
