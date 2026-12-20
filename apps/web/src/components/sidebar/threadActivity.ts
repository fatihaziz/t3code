import {
  scopedProjectKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import {
  effectiveSnoozed,
  hasUnseenRunFailure,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import type { SidebarProfiles } from "../../sidebarProfiles";
import { isLatestRunSettled } from "../../session-logic";

export function resolveThreadLastVisitedAt(
  serverLastVisitedAt: string | null | undefined,
  localLastVisitedAt: string | undefined,
): string | undefined {
  // Server visits override local watermarks, including mark-unread rewinds on newer servers.
  if (serverLastVisitedAt === undefined) return localLastVisitedAt;
  return serverLastVisitedAt ?? undefined;
}

export function hasReadyPlan(
  thread: Pick<
    EnvironmentThreadShell,
    "interactionMode" | "hasActionableProposedPlan" | "latestRun" | "runtime"
  >,
): boolean {
  return (
    thread.interactionMode === "plan" &&
    thread.hasActionableProposedPlan &&
    isLatestRunSettled(thread.latestRun, thread.runtime)
  );
}

export const profilePriority = ["attention", "failed", "done", "working"] as const;
type Activity = (typeof profilePriority)[number];
export type ProfileCounts = Record<Activity, number>;

function activity(thread: EnvironmentThreadShell): Activity | null {
  const status = resolveThreadListRowStatus(thread);
  switch (status) {
    case "approval":
    case "input":
    case "action":
    case "request":
      return "attention";
    case "failed":
    case "limited":
      return "failed";
    case "working":
    case "preparing":
      return "working";
    case "ready":
      if (hasUnseenRunFailure(thread)) return "failed";
      return hasReadyPlan(thread) || hasUnseenCompletion(thread) ? "done" : null;
    default:
      return null;
  }
}

// Keep membership work independent of streaming thread updates.
export function indexProfileProjects(state: SidebarProfiles, available: ReadonlySet<string>) {
  const memberships = new Map<string, Set<string>>();
  const scopes = new Map<string | null, ReadonlySet<string>>();
  if (state.activeId !== null) scopes.set(null, available);
  for (const profile of state.profiles) {
    if (profile.id === state.activeId) continue;
    const keys = new Set<string>();
    for (const ref of profile.projects) {
      const key = scopedProjectKey(ref);
      if (!available.has(key)) continue;
      keys.add(key);
      const ids = memberships.get(key) ?? new Set<string>();
      ids.add(profile.id);
      memberships.set(key, ids);
    }
    if (keys.size) scopes.set(profile.id, keys);
  }
  return { memberships, scopes, available };
}

export function profileBadges(input: {
  index: ReturnType<typeof indexProfileProjects>;
  threads: readonly EnvironmentThreadShell[];
  delegatedUnderParent: ReadonlySet<string>;
  lastVisited: Readonly<Record<string, string>>;
  now: string;
}) {
  const {
    index: { memberships, scopes, available },
    threads,
    delegatedUnderParent,
    lastVisited,
    now,
  } = input;
  const badges = new Map<string | null, ProfileCounts>();
  if (!scopes.size) return badges;
  function count(id: string | null, kind: Activity) {
    const counts = badges.get(id) ?? { attention: 0, failed: 0, done: 0, working: 0 };
    counts[kind]++;
    badges.set(id, counts);
  }
  function classify(thread: EnvironmentThreadShell) {
    if (effectiveSnoozed(thread, { now })) return null;
    if (thread.lastVisitedAt !== undefined) return activity(thread);
    const local = lastVisited[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))];
    const visited = resolveThreadLastVisitedAt(thread.lastVisitedAt, local);
    return activity(visited === undefined ? thread : { ...thread, lastVisitedAt: visited });
  }
  // A handoff source disappears only from lists that also show its continuation.
  if (threads.some((thread) => thread.handoff?.state === "departed")) {
    for (const [id, scopedProjectKeys] of scopes) {
      for (const thread of filterVisibleThreadListThreads(threads, {
        delegatedUnderParent,
        scopedProjectKeys,
      })) {
        const kind = classify(thread);
        if (kind) count(id, kind);
      }
    }
    return badges;
  }
  const includeAll = scopes.has(null);
  for (const thread of filterVisibleThreadListThreads(threads, {
    delegatedUnderParent,
    scopedProjectKeys: available,
  })) {
    const ids = memberships.get(scopedProjectKey(thread));
    if (!ids && !includeAll) continue;
    const kind = classify(thread);
    if (!kind) continue;
    if (includeAll) count(null, kind);
    if (ids) for (const id of ids) count(id, kind);
  }
  return badges;
}
