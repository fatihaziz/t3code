import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  canonicalThreadGroupForest,
  type CanonicalThreadGroup,
  threadGroupBreadcrumb,
  threadGroupPinnable,
  threadGroupPullRequestCount,
  type ThreadGroupDestination,
} from "@t3tools/client-runtime/state/thread-groups";
import {
  canSnooze,
  hasQueuedTurnStart,
  QUEUED_TURN_START_GRACE_MS,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import * as Schema from "effect/Schema";
import { useLayoutEffect, useState } from "react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useDeadlinePassed } from "../../hooks/useDeadline";
import { observeResize } from "~/lib/observeResize";
import { useUiStateStore } from "../../uiStateStore";
import { pickSnoozePreset, resolveSnoozePresets, type SnoozePreset } from "../Sidebar.snooze";
import { requestCustomSnooze } from "../customSnoozeDialogStore";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { threadGroupPath, type ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { T, useGT, useMessages } from "gt-react";
import {
  AlarmClockOffIcon,
  BotIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  ClockIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  EllipsisIcon,
  FolderPlusIcon,
  GaugeIcon,
  PauseCircleIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  SlidersHorizontalIcon,
  SquarePenIcon,
  Undo2Icon,
  UngroupIcon,
  XIcon,
} from "lucide-react";
import { BurnPie, type BurnPieProps } from "../../fork/usage/BurnPie";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { ThreadGroupIcon } from "../ProjectFavicon";
import {
  animateSidebarLayoutChanges,
  resolveThreadLastVisitedAt,
  type SidebarSection,
} from "../Sidebar.logic";
import {
  SIDEBAR_GROUP_DRAG_OFFSET,
  SIDEBAR_SORTABLE_DRAG_DISABLED,
  SIDEBAR_SORTABLE_DRAG_ENABLED,
  SnoozeWakeLabel,
  TopStatusIcon,
  resolveThreadStatusPresentation,
} from "./SidebarThreadRow";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  MenuSub,
  MenuSubTrigger,
  MenuSubPopup,
  MenuItemDetail,
} from "../ui/menu";

type Thread = EnvironmentThreadShell;

const MAX_VISUAL_GROUP_DEPTH = 6;
const GROUP_INDENT_STEP_PX = 12;

export interface Outline {
  readonly id: string;
  readonly group: ThreadGroup;
  readonly depth: number;
  readonly parentOutlineId: string | null;
  readonly ancestorGroupIds: readonly string[];
  readonly descendantGroupIds: readonly string[];
  readonly allDescendantsCollapsed: boolean;
  readonly members: readonly Thread[];
  readonly directMembers: readonly Thread[];
  /** The Settled page lists only some of the group's loaded settled threads. */
  readonly partial: boolean;
  readonly section: SidebarSection;
  readonly active: boolean;
  readonly collapsed: boolean;
  readonly hiddenByAncestor: boolean;
  readonly sharedWakeAt: string | null;
}

// Lower is more urgent. A status left out, like offline, leaves the heading its count.
const HEADING_STATUS_RANK: Partial<Record<ThreadListStatus, number>> = {
  input: 0,
  approval: 1,
  action: 2,
  request: 2,
  limited: 2,
  failed: 3,
  preparing: 4,
  working: 4,
  waiting: 5,
};
const UNREAD_DONE_RANK = 6;

export type SidebarWorkloadFilterKind =
  | "attention"
  | "failed"
  | "limited"
  | "working"
  | "subagents"
  | "unread";

export interface HeadingCounts {
  readonly working: number;
  readonly subagents: number;
  readonly attention: number;
  readonly failed: number;
  readonly limited: number;
  readonly unreadDone: number;
  readonly total: number;
  readonly active: number;
}

export interface HeadingSummary {
  readonly urgent: {
    readonly status: ThreadListStatus;
    readonly unread: boolean;
    readonly goal: boolean;
    readonly rank: number;
  } | null;
  readonly counts: HeadingCounts;
}

interface ThreadWorkloadClassification {
  readonly status: ThreadListStatus;
  readonly unread: boolean;
  readonly isAttention: boolean;
  readonly isWorking: boolean;
  readonly isLimited: boolean;
  readonly isFailed: boolean;
  readonly runningSubagents: number;
}

function classifyThreadWorkload(
  thread: Thread,
  localLastVisitedAtById: Readonly<Record<string, string>>,
): ThreadWorkloadClassification {
  const lastVisitedAt = resolveThreadLastVisitedAt(
    thread.lastVisitedAt,
    localLastVisitedAtById[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
  );
  const row = { ...thread, lastVisitedAt };
  const status = resolveThreadListRowStatus(row);
  const unread = status === "ready" && hasUnseenCompletion(row);
  const isAttention =
    status === "input" || status === "approval" || status === "action" || status === "request";
  const isWorking =
    !isAttention && (status === "preparing" || status === "working" || status === "waiting");
  const isLimited = !isAttention && !isWorking && status === "limited";
  const isFailed = !isAttention && !isWorking && !isLimited && status === "failed";
  return {
    status,
    unread,
    isAttention,
    isWorking,
    isLimited,
    isFailed,
    runningSubagents: Math.max(0, thread.runningSubagentCount ?? 0),
  };
}

/** Single source of truth for matching a thread against any sidebar workload filter pill. */
export function matchesSidebarWorkloadFilter(
  thread: Thread,
  filter: SidebarWorkloadFilterKind,
  localLastVisitedAtById: Readonly<Record<string, string>>,
): boolean {
  const info = classifyThreadWorkload(thread, localLastVisitedAtById);
  switch (filter) {
    case "attention":
      return info.isAttention;
    case "working":
      return info.isWorking;
    case "limited":
      return info.isLimited;
    case "failed":
      return info.isFailed;
    case "subagents":
      return info.runningSubagents > 0;
    case "unread":
      return info.unread;
  }
}

export interface SidebarWorkloadPillDescriptor {
  readonly kind: SidebarWorkloadFilterKind;
  readonly count: number;
  readonly label: string;
  readonly dotClassName: string;
  readonly pillClassName: string;
  readonly activePillClassName: string;
}

export function buildSidebarWorkloadPills(
  gt: ReturnType<typeof useGT>,
  counts: HeadingCounts,
  activeFilter?: SidebarWorkloadFilterKind | null,
): SidebarWorkloadPillDescriptor[] {
  const pills: SidebarWorkloadPillDescriptor[] = [];
  if (counts.attention > 0 || activeFilter === "attention") {
    pills.push({
      kind: "attention",
      count: counts.attention,
      label: gt`${{ count: counts.attention }} needs you`,
      dotClassName: "bg-warning",
      pillClassName:
        "bg-warning/18 text-warning-foreground ring-1 ring-inset ring-warning/35 hover:bg-warning/28",
      activePillClassName:
        "bg-warning/32 text-warning-foreground ring-1 ring-inset ring-warning shadow-2xs",
    });
  }
  if (counts.failed > 0 || activeFilter === "failed") {
    pills.push({
      kind: "failed",
      count: counts.failed,
      label: gt`${{ count: counts.failed }} failed`,
      dotClassName: "bg-destructive",
      pillClassName:
        "bg-destructive/18 text-destructive-foreground ring-1 ring-inset ring-destructive/35 hover:bg-destructive/28",
      activePillClassName:
        "bg-destructive/32 text-destructive-foreground ring-1 ring-inset ring-destructive shadow-2xs",
    });
  }
  if (counts.limited > 0 || activeFilter === "limited") {
    pills.push({
      kind: "limited",
      count: counts.limited,
      label: gt`${{ count: counts.limited }} limited`,
      dotClassName: "bg-warning",
      pillClassName:
        "bg-warning/15 text-warning-foreground ring-1 ring-inset ring-warning/30 hover:bg-warning/25",
      activePillClassName:
        "bg-warning/30 text-warning-foreground ring-1 ring-inset ring-warning shadow-2xs",
    });
  }
  if (counts.working > 0 || activeFilter === "working") {
    pills.push({
      kind: "working",
      count: counts.working,
      label: gt`${{ count: counts.working }} working`,
      dotClassName: "bg-info",
      pillClassName:
        "bg-info/18 text-info-foreground ring-1 ring-inset ring-info/35 hover:bg-info/28",
      activePillClassName: "bg-info/32 text-info-foreground ring-1 ring-inset ring-info shadow-2xs",
    });
  }
  if (counts.subagents > 0 || activeFilter === "subagents") {
    pills.push({
      kind: "subagents",
      count: counts.subagents,
      label: counts.subagents === 1 ? gt`1 agent` : gt`${{ count: counts.subagents }} agents`,
      dotClassName: "bg-info/80",
      pillClassName:
        "bg-info/12 text-info-foreground ring-1 ring-inset ring-info/25 hover:bg-info/22",
      activePillClassName: "bg-info/28 text-info-foreground ring-1 ring-inset ring-info shadow-2xs",
    });
  }
  if (counts.unreadDone > 0 || activeFilter === "unread") {
    pills.push({
      kind: "unread",
      count: counts.unreadDone,
      label: gt`${{ count: counts.unreadDone }} unread`,
      dotClassName: "bg-success",
      pillClassName:
        "bg-success/18 text-success-foreground ring-1 ring-inset ring-success/35 hover:bg-success/28",
      activePillClassName:
        "bg-success/32 text-success-foreground ring-1 ring-inset ring-success shadow-2xs",
    });
  }
  return pills;
}

export function SidebarWorkloadFilterPill(props: {
  pill: SidebarWorkloadPillDescriptor;
  active: boolean;
  onClick: () => void;
  title: string;
  testId?: string | undefined;
  size?: "compact" | "summary" | undefined;
}) {
  const { pill, active, onClick, title, testId, size = "compact" } = props;
  return (
    <SharedTooltipTrigger
      label={title}
      render={
        <button
          type="button"
          data-testid={testId}
          data-filter-kind={pill.kind}
          aria-pressed={active}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            onClick();
          }}
          className={cn(
            "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full font-medium leading-tight outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            size === "summary" ? "px-2 py-0.5" : "px-1.5 py-px",
            active ? pill.activePillClassName : pill.pillClassName,
          )}
        />
      }
    >
      {pill.kind === "subagents" ? (
        <BotIcon aria-hidden className="size-2.5 shrink-0" />
      ) : (
        <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", pill.dotClassName)} />
      )}
      <span>{pill.label}</span>
      {active ? <XIcon aria-hidden className="size-2.5 shrink-0 opacity-85" /> : null}
    </SharedTooltipTrigger>
  );
}

/** Aggregates live workload counts and the highest-urgency row status across a group's members. */
export function resolveHeadingSummary(
  members: readonly Thread[],
  localLastVisitedAtById: Readonly<Record<string, string>>,
): HeadingSummary {
  let urgent: { status: ThreadListStatus; unread: boolean; goal: boolean; rank: number } | null =
    null;
  let working = 0;
  let subagents = 0;
  let attention = 0;
  let failed = 0;
  let limited = 0;
  let unreadDone = 0;

  for (const thread of members) {
    const info = classifyThreadWorkload(thread, localLastVisitedAtById);
    subagents += info.runningSubagents;
    if (info.isAttention) {
      attention += 1;
    } else if (info.isWorking) {
      working += 1;
    } else if (info.isLimited) {
      limited += 1;
    } else if (info.isFailed) {
      failed += 1;
    } else if (info.unread) {
      unreadDone += 1;
    }

    const rank =
      info.status === "ready"
        ? info.unread
          ? UNREAD_DONE_RANK
          : undefined
        : HEADING_STATUS_RANK[info.status];
    if (rank !== undefined && (urgent === null || rank < urgent.rank)) {
      urgent = {
        status: info.status,
        unread: info.unread,
        goal: thread.goal?.status === "active",
        rank,
      };
    }
  }

  return {
    urgent,
    counts: {
      working,
      subagents,
      attention,
      failed,
      limited,
      unreadDone,
      total: members.length,
      active: working + attention + failed + limited,
    },
  };
}

function outlineToCanonicalGroup(outline: Outline): CanonicalThreadGroup {
  const parents = outline.group.parents ?? [];
  return {
    group: outline.group,
    id: outline.group.id,
    name: outline.group.name,
    icon: outline.group.icon,
    parentId: outline.ancestorGroupIds.at(-1) ?? null,
    parents,
    depth: outline.depth,
    childIds: outline.descendantGroupIds,
    breadcrumb: threadGroupBreadcrumb(outline.group),
  };
}

/** The group of a heading's row id. Undefined for a thread row. */
export const outlineGroupId = (rowId: string) => /^group:[a-z]+:(.+)$/.exec(rowId)?.[1];
/** The section a heading's row id lists in. */
export const outlineSection = (rowId: string) => /^group:([a-z]+):/.exec(rowId)?.[1];

// Snoozed and Settled hold threads set aside, so their groups start collapsed.
const startsCollapsed = (section: SidebarSection) => section === "snoozed" || section === "settled";

// A saved key is a group toggled away from how its section starts. Pinned and Active cannot
// list the same group together, so sharing the bare group id preserves the state across
// pin/unpin and keeps existing saved entries working. Parked shelves keep section-scoped keys
// so toggling there never collapses or expands the same group above the viewport.
function collapseKey(section: SidebarSection, groupId: string) {
  return startsCollapsed(section) ? `${section}:${groupId}` : groupId;
}

// One outline for each group (including parent-only ancestors) in each section. `toggled` holds collapse keys.
function sidebarOutlines(
  sections: ReadonlyArray<readonly [SidebarSection, readonly Thread[]]>,
  toggled: ReadonlySet<string>,
  activeKey: string | null,
  settledThreads: readonly Thread[],
  loadedThreads: readonly Thread[],
) {
  const outlines = new Map<string, Outline>();
  const groupOutlines = new Map<string, Outline>();
  const groupOutlinesByGroup = new Map<string, Outline>();
  const threadAncestorOutlines = new Map<string, readonly Outline[]>();

  const settledCountsByGroup = new Map<string, number>();
  for (const thread of settledThreads) {
    if (!thread.group) continue;
    const seen = new Set<string>();
    for (const ref of threadGroupPath(thread.group)) {
      if (seen.has(ref.id)) continue;
      seen.add(ref.id);
      settledCountsByGroup.set(ref.id, (settledCountsByGroup.get(ref.id) ?? 0) + 1);
    }
  }

  // Build the canonical forest from live loaded threads so headings pick up icons from closed sections.
  const loadedForest = canonicalThreadGroupForest(
    loadedThreads.filter((thread) => thread.archivedAt === null),
  );

  for (const [section, threads] of sections) {
    const sectionForest = canonicalThreadGroupForest(threads);
    if (sectionForest.size === 0) continue;

    const membersByGroup = new Map<string, Thread[]>();
    const directMembersByGroup = new Map<string, Thread[]>();
    for (const thread of threads) {
      if (!thread.group) continue;
      const node = sectionForest.get(thread.group.id);
      if (!node) continue;
      const directList = directMembersByGroup.get(node.id);
      if (directList) directList.push(thread);
      else directMembersByGroup.set(node.id, [thread]);

      for (const ancestor of node.parents) {
        const list = membersByGroup.get(ancestor.id);
        if (list) list.push(thread);
        else membersByGroup.set(ancestor.id, [thread]);
      }
      const selfList = membersByGroup.get(node.id);
      if (selfList) selfList.push(thread);
      else membersByGroup.set(node.id, [thread]);
    }

    const collapsedByGroup = new Map<string, boolean>();
    const descendantsByGroup = new Map<string, string[]>();
    for (const [groupId, node] of sectionForest) {
      collapsedByGroup.set(
        groupId,
        toggled.has(collapseKey(section, groupId)) !== startsCollapsed(section),
      );
      if (!membersByGroup.has(groupId)) continue;
      for (const ancestor of node.parents) {
        const list = descendantsByGroup.get(ancestor.id);
        if (list) list.push(groupId);
        else descendantsByGroup.set(ancestor.id, [groupId]);
      }
    }

    const sectionOutlines = new Map<string, Outline>();
    for (const [groupId, node] of sectionForest) {
      const members = membersByGroup.get(groupId);
      if (!members || members.length === 0) continue;
      const directMembers = directMembersByGroup.get(groupId) ?? [];
      const ancestorGroupIds = node.parents.map((parent) => parent.id);
      const parentId = ancestorGroupIds.at(-1) ?? null;
      const canonical = loadedForest.get(groupId);
      const icon = canonical?.icon ?? node.icon;
      const mergedParents = node.parents.map((ref) => {
        const loadedParent = loadedForest.get(ref.id);
        const parentIcon = loadedParent?.icon ?? ref.icon;
        return {
          id: ref.id,
          name: loadedParent?.name ?? ref.name,
          ...(parentIcon !== undefined ? { icon: parentIcon } : {}),
        };
      });
      const group: ThreadGroup = {
        id: node.id,
        name: canonical?.name ?? node.name,
        ...(icon !== undefined ? { icon } : {}),
        ...(mergedParents.length > 0 ? { parents: mergedParents } : {}),
      };
      const id = `group:${section}:${groupId}`;
      const memberKeys = members.map((t) => scopedThreadKey(scopeThreadRef(t.environmentId, t.id)));
      const collapsed = collapsedByGroup.get(groupId) ?? false;
      const descendantGroupIds = descendantsByGroup.get(groupId) ?? [];
      const allDescendantsCollapsed =
        descendantGroupIds.length > 0 &&
        descendantGroupIds.every((descendantId) => collapsedByGroup.get(descendantId) === true);
      const hiddenByAncestor = ancestorGroupIds.some(
        (ancestorId) => collapsedByGroup.get(ancestorId) === true,
      );
      const outline: Outline = {
        id,
        group,
        depth: ancestorGroupIds.length,
        parentOutlineId: parentId === null ? null : `group:${section}:${parentId}`,
        ancestorGroupIds,
        descendantGroupIds,
        allDescendantsCollapsed,
        members,
        directMembers,
        partial: section === "settled" && (settledCountsByGroup.get(groupId) ?? 0) > members.length,
        section,
        active: activeKey !== null && memberKeys.includes(activeKey),
        collapsed,
        hiddenByAncestor,
        sharedWakeAt:
          section === "snoozed" && members.every((t) => t.snoozedUntil === members[0]!.snoozedUntil)
            ? (members[0]!.snoozedUntil ?? null)
            : null,
      };
      sectionOutlines.set(groupId, outline);
      groupOutlines.set(id, outline);
      groupOutlinesByGroup.set(groupId, outline);
    }

    for (const thread of threads) {
      if (!thread.group) continue;
      const directOutline = sectionOutlines.get(thread.group.id);
      if (!directOutline) continue;
      const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
      outlines.set(key, directOutline);
      const chain: Outline[] = [];
      for (const ancestorId of directOutline.ancestorGroupIds) {
        const ancestorOutline = sectionOutlines.get(ancestorId);
        if (ancestorOutline) chain.push(ancestorOutline);
      }
      chain.push(directOutline);
      threadAncestorOutlines.set(key, chain);
    }
  }

  return { outlines, groupOutlines, groupOutlinesByGroup, threadAncestorOutlines };
}

const COLLAPSED_GROUPS_KEY = "t3code:sidebar:collapsed-groups";
const CollapsedGroupIds = Schema.Array(Schema.String);
const MAX_COLLAPSED_GROUPS = 200;
const NO_COLLAPSED_GROUPS: ReadonlyArray<string> = [];

/**
 * The sidebar's group outlines and the collapse state they depend on. This is a hook so that
 * its maps are frozen for the sidebar: a map built in the sidebar's render and read on both
 * sides of a hook call stops the compiler from caching the drag callbacks.
 */
export function useSidebarOutlines(input: {
  readonly sections: ReadonlyArray<readonly [SidebarSection, readonly Thread[]]>;
  readonly routeKey: string | null;
  /** Every thread key the sections list, in order. */
  readonly threadKeys: readonly string[];
  /** Every loaded settled thread, to tell a group the Settled page shows in part. */
  readonly settledThreads: readonly Thread[];
  /** Every loaded thread, so a heading finds its group's icon in a closed section. */
  readonly loadedThreads: readonly Thread[];
}) {
  const { routeKey, threadKeys } = input;
  const [stored, setStored] = useLocalStorage(
    COLLAPSED_GROUPS_KEY,
    NO_COLLAPSED_GROUPS,
    CollapsedGroupIds,
  );
  const toggleGroup = (section: SidebarSection, groupId: string) => {
    const key = collapseKey(section, groupId);
    // The list can hide a group's threads, so ids it does not show stay saved. The cap bounds storage.
    setStored((ids) =>
      ids.includes(key)
        ? ids.filter((id) => id !== key)
        : [...ids, key].slice(-MAX_COLLAPSED_GROUPS),
    );
  };
  const setGroupsCollapsed = (
    section: SidebarSection,
    groupIds: readonly string[],
    collapsed: boolean,
  ) => {
    if (groupIds.length === 0) return;
    const keys = [...new Set(groupIds.map((groupId) => collapseKey(section, groupId)))];
    const wantToggled = collapsed !== startsCollapsed(section);
    setStored((ids) => {
      if (wantToggled) {
        const missing = keys.filter((key) => !ids.includes(key));
        return missing.length === 0 ? ids : [...ids, ...missing].slice(-MAX_COLLAPSED_GROUPS);
      }
      const keySet = new Set(keys);
      const next = ids.filter((id) => !keySet.has(id));
      return next.length === ids.length ? ids : next;
    });
  };
  const expandGroup = (section: SidebarSection, groupId: string) => {
    setGroupsCollapsed(section, [groupId], false);
  };
  const { outlines, groupOutlines, groupOutlinesByGroup, threadAncestorOutlines } = sidebarOutlines(
    input.sections,
    new Set(stored),
    routeKey,
    input.settledThreads,
    input.loadedThreads,
  );
  const hasVisibleExpandedGroup = [...groupOutlines.values()].some(
    (outline) => !outline.hiddenByAncestor && !outline.collapsed,
  );
  const setAllGroupsCollapsed = (collapsed: boolean) => {
    if (groupOutlines.size === 0) return;
    const toAdd = new Set<string>();
    const toRemove = new Set<string>();
    for (const outline of groupOutlines.values()) {
      const key = collapseKey(outline.section, outline.group.id);
      if (collapsed !== startsCollapsed(outline.section)) {
        toAdd.add(key);
      } else {
        toRemove.add(key);
      }
    }
    setStored((ids) => {
      let next = ids;
      if (toRemove.size > 0) {
        const filtered = ids.filter((id) => !toRemove.has(id));
        if (filtered.length !== ids.length) next = filtered;
      }
      if (toAdd.size > 0) {
        const existing = new Set(next);
        const missing = [...toAdd].filter((key) => !existing.has(key));
        if (missing.length > 0) {
          next = [...next, ...missing].slice(-MAX_COLLAPSED_GROUPS);
        }
      }
      return next;
    });
  };
  return {
    /** By thread key (direct group outline). */
    outlines,
    /** By heading row id (`group:${section}:${groupId}`). */
    groupOutlines,
    /** By group id. A group with rows in two sections has two outlines; either names it. */
    groupOutlinesByGroup,
    /** By thread key: `[...ancestorOutlines, directOutline]` in root -> leaf order. */
    threadAncestorOutlines,
    hasVisibleExpandedGroup,
    toggleGroup,
    expandGroup,
    setGroupsCollapsed,
    setAllGroupsCollapsed,
    // A collapsed group still shows the open thread's row, so settling it finds the thread after it.
    orderedThreadKeys: threadKeys.filter((key) => {
      if (key === routeKey) return true;
      const outline = outlines.get(key);
      return !outline || (!outline.collapsed && !outline.hiddenByAncestor);
    }),
  };
}

export function SidebarThreadGroup(props: {
  outline: Outline;
  canEdit: boolean;
  canSettle: boolean;
  canPin: boolean;
  /** Pins the threads under the heading, or in Pinned unpins every pinned thread of the group. */
  onPin: (outlineId: string) => void;
  /** Dragging the heading moves the group, or its threads to a captain. */
  draggable: boolean;
  /** The drag left the list, so the heading stays in place. */
  contextDrag: boolean;
  /** An ancestor group heading is being dragged, so this subgroup heading moves with it. */
  followsGroupDrag?: boolean | undefined;
  /** Another group heading is hovering over this heading to nest inside it. */
  isNestDropTarget?: boolean | undefined;
  /** For nested headings: whether each ancestor level `0..visualDepth-1` continues below this row. */
  ancestorContinuationRails?: readonly boolean[] | undefined;
  /** For nested headings: whether each ancestor level `0..visualDepth-1` contains the active thread. */
  ancestorActiveRails?: readonly boolean[] | undefined;
  onToggle: () => void;
  /** Expands or collapses every nested subgroup inside this group. */
  onToggleSubtree?: (() => void) | undefined;
  onSettle: () => void;
  timestampFormat: TimestampFormat;
  onSnooze: (choice: Pick<SnoozePreset, "snoozedUntil">) => void;
  onWake: () => void;
  onEdit: (action: "rename" | "dissolve") => void;
  /** Read when the menu opens: the projects and machines a new thread in the group can start in. */
  newThreadDestinations: () => readonly ThreadGroupDestination[];
  onNewThread: (projectRef: ScopedProjectRef) => void;
  onNewSubgroup?: (() => void) | undefined;
  onEditPolicy?: ((group: CanonicalThreadGroup) => void) | undefined;
  burnPie?: BurnPieProps | undefined;
  policyBadge?: "paused" | "throttled" | "auto" | "policy" | null | undefined;
  activeFilter?: SidebarWorkloadFilterKind | null | undefined;
  filteredMatchCount?: number | undefined;
  filterRevealed?: boolean | undefined;
  onToggleFilter?: ((filter: SidebarWorkloadFilterKind) => void) | undefined;
}) {
  const gt = useGT();
  const { group, active, collapsed, members, id, section, depth, ancestorGroupIds } = props.outline;
  const effectiveCollapsed = collapsed && !props.filterRevealed;
  const hasSubtreeToggle = props.onToggleSubtree !== undefined;
  const willExpandSubtree = effectiveCollapsed || props.outline.allDescendantsCollapsed;
  const subtreeToggleLabel = willExpandSubtree
    ? effectiveCollapsed
      ? gt`Expand all`
      : gt`Expand all subgroups`
    : gt`Collapse all subgroups`;
  const visualDepth = Math.min(depth, MAX_VISUAL_GROUP_DEPTH);
  const breadcrumb = depth > 0 ? threadGroupBreadcrumb(group) : group.name;
  const settled = section === "settled";
  const snoozed = section === "snoozed";
  const m = useMessages();
  const [presets, setPresets] = useState<readonly SnoozePreset[]>([]);
  const [destinations, setDestinations] = useState<readonly ThreadGroupDestination[]>([]);
  const { environmentId } = members[0]!;
  const [menuOpen, setMenuOpen] = useState(false);
  // Right click opens the menu at the pointer; the ⋯ button opens it under the button.
  const [menuPoint, setMenuPoint] = useState<{ x: number; y: number } | null>(null);
  // Read when the menu opens and advanced only at the edges of a member's
  // queued-turn grace, the one clock input to whether the group may snooze. The
  // grace spans both sides of the message time, so a message dated ahead by
  // another device's clock enters it later.
  const [snoozeGateNowMs, setSnoozeGateNowMs] = useState(0);
  const snoozeGateNow = new Date(snoozeGateNowMs).toISOString();
  let snoozeGateEdgeAt: number | null = null;
  if (menuOpen && !snoozed) {
    for (const member of members) {
      const messageAt = Date.parse(member.latestUserMessageAt ?? "");
      if (Number.isNaN(messageAt)) continue;
      if (!hasQueuedTurnStart(member, { now: member.latestUserMessageAt ?? "" })) continue;
      // The grace holds through its last millisecond, so it ends one after.
      for (const edgeAt of [
        messageAt - QUEUED_TURN_START_GRACE_MS,
        messageAt + QUEUED_TURN_START_GRACE_MS + 1,
      ]) {
        if (edgeAt <= snoozeGateNowMs) continue;
        if (snoozeGateEdgeAt === null || edgeAt < snoozeGateEdgeAt) snoozeGateEdgeAt = edgeAt;
      }
    }
  }
  const snoozeGateEdgePassed = useDeadlinePassed(snoozeGateEdgeAt);
  if (snoozeGateEdgePassed && snoozeGateEdgeAt !== null) {
    const edgeAt = snoozeGateEdgeAt;
    // Reading the clock in the updater moves past every edge that passed meanwhile
    // (e.g. across a laptop sleep) in one step.
    setSnoozeGateNowMs(() => Math.max(Date.now(), edgeAt));
  }
  const prepareMenu = () => {
    const now = new Date();
    setSnoozeGateNowMs(now.getTime());
    setDestinations(props.newThreadDestinations());
    if (!snoozed) setPresets(resolveSnoozePresets(now, props.timestampFormat, environmentId, m));
  };
  const sharedWake = props.outline.sharedWakeAt;
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const { urgent: headingStatus, counts } = resolveHeadingSummary(members, localLastVisitedAtById);
  const status = headingStatus
    ? resolveThreadStatusPresentation(gt, { ...headingStatus, woke: false })
    : null;
  const totalLabel = `${counts.total}${props.outline.partial ? "+" : ""}`;
  const isMissionCard = depth === 0;
  const countPills = buildSidebarWorkloadPills(gt, counts, props.activeFilter);
  const hasPillRow = isMissionCard || countPills.length > 0 || props.activeFilter != null;
  const pullRequestCount = threadGroupPullRequestCount(members);
  const pullRequestLabel = `${pullRequestCount}${props.outline.partial ? "+" : ""}`;
  const { listeners, node, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled: props.draggable ? SIDEBAR_SORTABLE_DRAG_ENABLED : SIDEBAR_SORTABLE_DRAG_DISABLED,
    animateLayoutChanges: animateSidebarLayoutChanges,
  });
  const [cutOffName, setCutOffName] = useState<string | null>(null);
  const dragging = isDragging && !props.contextDrag;
  const offset = dragging ? (transform?.y ?? 0) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the lifted heading's offset to descendant subgroup headings and member rows, so they move in the same frame
  useLayoutEffect(() => {
    const keys = new Set(
      members.map((t) => scopedThreadKey(scopeThreadRef(t.environmentId, t.id))),
    );
    const isCarriedRow = (row: HTMLElement) => {
      if (keys.has(row.dataset.threadItem ?? "")) return true;
      const ancestors = row.dataset.groupAncestors;
      return ancestors !== undefined && ancestors.split(",").includes(group.id);
    };
    for (
      let row = node.current?.nextElementSibling;
      row instanceof HTMLElement && isCarriedRow(row);
      row = row.nextElementSibling
    ) {
      if (offset === null) row.style.removeProperty(SIDEBAR_GROUP_DRAG_OFFSET);
      else row.style.setProperty(SIDEBAR_GROUP_DRAG_OFFSET, `${offset}px`);
    }
  }, [group.id, members, node, offset]);
  return (
    <li
      ref={setNodeRef}
      data-group-heading={id}
      data-group-id={group.id}
      data-group-depth={depth > 0 ? depth : undefined}
      data-group-ancestors={ancestorGroupIds.length > 0 ? ancestorGroupIds.join(",") : undefined}
      data-nest-drop-target={props.isNestDropTarget ? "true" : undefined}
      data-group-filter={props.activeFilter ?? undefined}
      // The gap above depth-0 headings is padding: the drag preview sums row heights and ignores margins.
      className={cn(
        "group/thread-group relative flex shrink-0 list-none",
        hasPillRow ? "flex-col items-stretch pt-1 pb-0.5" : "h-8 items-center",
        dragging && "z-20 rounded-md bg-sidebar shadow-lg",
        props.followsGroupDrag && "z-20 bg-sidebar",
      )}
      style={{
        ...(visualDepth > 0
          ? { paddingInlineStart: `${8 + visualDepth * GROUP_INDENT_STEP_PX}px` }
          : {}),
        transform: props.followsGroupDrag
          ? `translate3d(0, var(${SIDEBAR_GROUP_DRAG_OFFSET}, 0px), 0)`
          : props.contextDrag
            ? undefined
            : CSS.Translate.toString(transform),
        transition: props.followsGroupDrag ? "none" : transition,
        visibility:
          !dragging && !props.followsGroupDrag && transform?.scaleY === 0 ? "hidden" : undefined,
      }}
      // React bubbles events from the portaled menu here; only the heading's own DOM counts.
      onPointerDown={(event) => {
        if (event.currentTarget.contains(event.target as Node)) listeners?.onPointerDown?.(event);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        if (!event.currentTarget.contains(event.target as Node)) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        // The keyboard menu key reports no pointer position.
        setMenuPoint(
          event.clientX === 0 && event.clientY === 0
            ? { x: bounds.left, y: bounds.bottom }
            : { x: event.clientX, y: event.clientY },
        );
        prepareMenu();
        setMenuOpen(true);
      }}
    >
      {visualDepth > 0 && !dragging ? (
        <>
          {Array.from({ length: visualDepth - 1 }, (_, level) =>
            props.ancestorContinuationRails?.[level] ? (
              <span
                key={level}
                aria-hidden
                style={{ insetInlineStart: `${12 + level * GROUP_INDENT_STEP_PX}px` }}
                className={cn(
                  "pointer-events-none absolute -top-px bottom-0 border-s border-current text-sidebar-foreground",
                  (props.ancestorActiveRails?.[level] ?? false) ? "opacity-40" : "opacity-20",
                )}
              />
            ) : null,
          )}
          <span
            aria-hidden
            style={{ insetInlineStart: `${12 + (visualDepth - 1) * GROUP_INDENT_STEP_PX}px` }}
            className={cn(
              "pointer-events-none absolute -top-px bottom-0 w-2 text-sidebar-foreground",
              (props.ancestorActiveRails?.[visualDepth - 1] ?? active)
                ? "opacity-40"
                : "opacity-20",
            )}
          >
            {props.ancestorContinuationRails?.[visualDepth - 1] ? (
              <span className="absolute inset-y-0 start-0 border-s border-current" />
            ) : null}
            <span className="absolute start-0 top-0 h-[calc(--spacing(4)+1px)] w-full rounded-es border-s border-b border-current" />
          </span>
        </>
      ) : null}
      <button
        type="button"
        data-sidebar-row={id}
        data-sidebar-parent={
          props.outline.parentOutlineId ??
          (section === "active" || section === "pinned" ? undefined : `shelf:${section}`)
        }
        aria-expanded={!effectiveCollapsed}
        onClick={props.onToggle}
        className={cn(
          // The count ends where the rows' status icons end. A touch screen shows the action buttons beside it.
          "flex min-w-0 cursor-pointer items-center rounded-md pe-2.5 text-left text-sm font-medium outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          hasPillRow ? "min-h-7 w-full gap-1.5 py-1 ps-1.5" : "h-full flex-1 gap-2 ps-1",
          hasSubtreeToggle
            ? cn(
                "any-pointer-coarse:pe-15 not-any-pointer-coarse:group-any-hover/thread-group:pe-14 not-any-pointer-coarse:group-has-[[data-sidebar-action-for]:focus-visible]/thread-group:pe-14",
                menuOpen && "not-any-pointer-coarse:pe-14",
              )
            : cn(
                "any-pointer-coarse:pe-9",
                isMissionCard &&
                  "not-any-pointer-coarse:group-any-hover/thread-group:pe-7 not-any-pointer-coarse:group-has-[[data-sidebar-action-for]:focus-visible]/thread-group:pe-7",
                menuOpen && isMissionCard && "not-any-pointer-coarse:pe-7",
              ),
          props.isNestDropTarget
            ? "bg-primary/10 text-sidebar-foreground ring-1 ring-inset ring-primary/60"
            : active
              ? "text-sidebar-foreground"
              : "text-sidebar-foreground/75 hover:text-sidebar-foreground",
        )}
      >
        <ChevronDownIcon
          className={cn("size-3 shrink-0 text-icon-muted", effectiveCollapsed && "-rotate-90")}
        />
        {group.icon ? <ThreadGroupIcon icon={group.icon} className="size-4 shrink-0" /> : null}
        <SharedTooltipTrigger
          render={
            <span
              ref={(name) => {
                if (name === null) return;
                return observeResize(name, () =>
                  setCutOffName(name.scrollWidth > name.clientWidth ? group.name : null),
                );
              }}
              className="min-w-0 flex-1 truncate"
              dir={textDirection(group.name)}
            />
          }
          label={breadcrumb}
          align="start"
          disabled={(isMissionCard && cutOffName !== group.name) || isDragging || menuOpen}
        >
          {group.name}
        </SharedTooltipTrigger>
        {isMissionCard && props.policyBadge ? (
          <span
            data-testid="sidebar-group-policy-badge"
            data-policy-badge={props.policyBadge}
            className={cn(
              "inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-px text-3xs font-medium uppercase tracking-wide",
              props.policyBadge === "paused"
                ? "border border-destructive/30 bg-destructive/15 text-destructive-foreground"
                : props.policyBadge === "throttled"
                  ? "border border-warning/30 bg-warning/15 text-warning-foreground"
                  : props.policyBadge === "auto"
                    ? "bg-success/15 text-success-foreground"
                    : "bg-foreground/10 text-secondary-label",
            )}
          >
            {props.policyBadge === "paused" ? (
              <>
                <PauseCircleIcon aria-hidden className="size-2.5 shrink-0" />
                {gt`paused`}
              </>
            ) : props.policyBadge === "throttled" ? (
              <>
                <GaugeIcon aria-hidden className="size-2.5 shrink-0" />
                {gt`low`}
              </>
            ) : props.policyBadge === "auto" ? (
              gt`auto`
            ) : (
              gt`policy`
            )}
          </span>
        ) : null}
        {isMissionCard && props.burnPie ? (
          <BurnPie {...props.burnPie} size={props.burnPie.size ?? 14} />
        ) : null}
        {!isMissionCard && depth > MAX_VISUAL_GROUP_DEPTH ? (
          <span
            data-testid="sidebar-group-depth-pill"
            className="shrink-0 rounded-sm bg-sidebar-row-hover px-1 py-px text-2xs font-normal text-secondary-label tabular-nums"
          >
            {`L${depth}`}
          </span>
        ) : null}
        {sharedWake ? (
          <span className="flex shrink-0 items-center gap-1 text-xs font-normal text-info-foreground">
            <ClockIcon className="size-3" />
            <SnoozeWakeLabel snoozedUntil={sharedWake} />
          </span>
        ) : null}
        {pullRequestCount > 0 ? (
          <span className="flex shrink-0 items-center gap-0.5 text-xs font-normal text-secondary-label tabular-nums">
            <PullRequestGlyph.pullRequest aria-hidden className="size-3" />
            <span aria-hidden>{pullRequestLabel}</span>
            <span className="sr-only">{gt`Pull requests: ${{ count: pullRequestLabel }}`}</span>
          </span>
        ) : null}
        {props.isNestDropTarget ? (
          <span className="shrink-0 rounded bg-primary/15 px-1.5 py-0.5 text-3xs font-medium text-primary">
            <T>Nest</T>
          </span>
        ) : null}
        {isMissionCard ? (
          <>
            <span className="sr-only">
              {counts.total === 1
                ? gt`${{ count: totalLabel }} thread`
                : gt`${{ count: totalLabel }} threads`}
            </span>
            {status ? <span className="sr-only">{status.label}</span> : null}
          </>
        ) : (
          <span
            className={cn(
              "flex min-w-3 items-center justify-end gap-1 text-xs font-normal text-secondary-label tabular-nums not-any-pointer-coarse:group-has-[[data-sidebar-action-for]:focus-visible]/thread-group:opacity-0 not-any-pointer-coarse:group-any-hover/thread-group:opacity-0",
              menuOpen && "not-any-pointer-coarse:opacity-0",
            )}
          >
            {status && counts.active > 0 ? (
              <>
                <TopStatusIcon
                  icon={status.icon}
                  className={status.icon === "waiting" ? "text-info-foreground" : status.className}
                />
                <span>
                  {counts.active}/{totalLabel}
                </span>
                <span className="sr-only">{status.label}</span>
              </>
            ) : (
              totalLabel
            )}
          </span>
        )}
      </button>
      {hasPillRow ? (
        <div
          data-testid="sidebar-group-mission-counts"
          className="flex min-w-0 flex-wrap items-center gap-1 ps-5 pe-2 pb-1 text-2xs font-normal text-secondary-label tabular-nums"
        >
          {countPills.map((pill) => {
            const isActive = props.activeFilter === pill.kind;
            return (
              <SidebarWorkloadFilterPill
                key={pill.kind}
                pill={pill}
                active={isActive}
                testId={`sidebar-group-pill-${pill.kind}`}
                title={
                  isActive
                    ? gt`Clear ${{ label: pill.label }} filter`
                    : gt`Filter group to ${{ label: pill.label }}`
                }
                onClick={() => props.onToggleFilter?.(pill.kind)}
              />
            );
          })}
          {isMissionCard ? (
            <span className="shrink-0 truncate text-secondary-label/80">
              {props.filteredMatchCount !== undefined
                ? gt`${{ matched: props.filteredMatchCount }} of ${{ total: totalLabel }}`
                : counts.total === 1
                  ? gt`${{ count: totalLabel }} thread`
                  : gt`${{ count: totalLabel }} threads`}
            </span>
          ) : props.filteredMatchCount !== undefined ? (
            <span className="shrink-0 truncate text-secondary-label/80">
              {gt`${{ matched: props.filteredMatchCount }} of ${{ total: totalLabel }}`}
            </span>
          ) : null}
        </div>
      ) : null}
      <Menu
        open={menuOpen}
        onOpenChange={(open) => {
          if (open) {
            setMenuPoint(null);
            prepareMenu();
          }
          setMenuOpen(open);
        }}
      >
        {/* Sits over the count, which hides while this shows. The open menu takes the hover. */}
        <span
          className={cn(
            "absolute right-0.5 flex items-center gap-0.5 opacity-0 group-any-hover/thread-group:opacity-100 has-[:focus-visible]:opacity-100 any-pointer-coarse:opacity-100 sm:right-1",
            hasPillRow ? "top-1.5" : "inset-y-0",
            menuOpen && "opacity-100",
          )}
        >
          {props.onToggleSubtree ? (
            <SharedTooltipTrigger
              render={
                <Button
                  data-sidebar-action-for={id}
                  data-testid="sidebar-group-toggle-subtree"
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={subtreeToggleLabel}
                  onClick={props.onToggleSubtree}
                />
              }
              label={subtreeToggleLabel}
            >
              {willExpandSubtree ? <ChevronsUpDownIcon /> : <ChevronsDownUpIcon />}
            </SharedTooltipTrigger>
          ) : null}
          <MenuTrigger
            render={
              <Button
                data-sidebar-action-for={id}
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Group actions for ${{ name: group.name }}`}
              />
            }
          >
            <EllipsisIcon />
          </MenuTrigger>
        </span>
        <MenuPopup
          align={menuPoint ? "start" : "end"}
          {...(menuPoint
            ? {
                sideOffset: 0,
                anchor: {
                  getBoundingClientRect: () =>
                    DOMRect.fromRect({ x: menuPoint.x, y: menuPoint.y, width: 0, height: 0 }),
                },
              }
            : {})}
        >
          {destinations.length > 1 ? (
            <MenuSub>
              <MenuSubTrigger>
                <SquarePenIcon />
                <T>New thread in group</T>
              </MenuSubTrigger>
              <MenuSubPopup>
                {destinations.map(({ projectRef, projectLabel, environmentLabel }) => (
                  <MenuItem
                    key={`${projectRef.environmentId}:${projectRef.projectId}`}
                    onClick={() => props.onNewThread(projectRef)}
                  >
                    {projectLabel}
                    {environmentLabel ? <MenuItemDetail>{environmentLabel}</MenuItemDetail> : null}
                  </MenuItem>
                ))}
              </MenuSubPopup>
            </MenuSub>
          ) : (
            <MenuItem
              disabled={destinations.length === 0}
              onClick={() => {
                const [destination] = destinations;
                if (destination) props.onNewThread(destination.projectRef);
              }}
            >
              <SquarePenIcon />
              <T>New thread in group</T>
            </MenuItem>
          )}
          {props.onNewSubgroup ? (
            <MenuItem disabled={!props.canEdit} onClick={props.onNewSubgroup}>
              <FolderPlusIcon />
              <T>New subgroup…</T>
            </MenuItem>
          ) : null}
          {props.onToggleSubtree ? (
            <MenuItem onClick={props.onToggleSubtree}>
              {willExpandSubtree ? <ChevronsUpDownIcon /> : <ChevronsDownUpIcon />}
              {subtreeToggleLabel}
            </MenuItem>
          ) : null}
          <MenuSeparator />
          {section === "attention" || threadGroupPinnable(section) ? (
            <MenuItem disabled={!props.canPin} onClick={() => props.onPin(id)}>
              {section === "pinned" ? <PinOffIcon /> : <PinIcon />}
              {section === "pinned" ? <T>Unpin group</T> : <T>Pin group</T>}
            </MenuItem>
          ) : null}
          <MenuItem disabled={!props.canSettle} onClick={props.onSettle}>
            {settled ? <Undo2Icon /> : <CircleCheckIcon />}
            {settled ? <T>Reopen group</T> : <T>Settle group</T>}
          </MenuItem>
          {snoozed ? (
            <MenuItem disabled={!props.canSettle} onClick={props.onWake}>
              <AlarmClockOffIcon />
              <T>Wake group</T>
            </MenuItem>
          ) : (
            <MenuSub>
              <MenuSubTrigger
                disabled={
                  !props.canSettle || !members.every((t) => canSnooze(t, { now: snoozeGateNow }))
                }
              >
                <ClockIcon />
                <T>Snooze group</T>
              </MenuSubTrigger>
              <MenuSubPopup>
                {presets.map((preset) => (
                  <MenuItem
                    key={preset.id}
                    onClick={() => {
                      const choice = pickSnoozePreset(
                        presets,
                        preset.id,
                        props.timestampFormat,
                        environmentId,
                        m,
                      );
                      if (choice) props.onSnooze(choice);
                    }}
                  >
                    {preset.label}
                    <MenuItemDetail>{preset.whenLabel}</MenuItemDetail>
                  </MenuItem>
                ))}
                {presets.length ? <MenuSeparator /> : null}
                <MenuItem
                  onClick={async () => {
                    const choice = await requestCustomSnooze();
                    if (choice) props.onSnooze(choice);
                  }}
                >
                  <T>Custom…</T>
                </MenuItem>
              </MenuSubPopup>
            </MenuSub>
          )}
          <MenuSeparator />
          {props.onEditPolicy ? (
            <MenuItem
              disabled={!props.canEdit}
              onClick={() => props.onEditPolicy?.(outlineToCanonicalGroup(props.outline))}
            >
              <SlidersHorizontalIcon />
              <T>Model &amp; policy…</T>
            </MenuItem>
          ) : null}
          <MenuItem disabled={!props.canEdit} onClick={() => props.onEdit("rename")}>
            <PencilIcon />
            <T>Edit group</T>
          </MenuItem>
          <MenuItem disabled={!props.canEdit} onClick={() => props.onEdit("dissolve")}>
            <UngroupIcon />
            <T>Ungroup threads</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
    </li>
  );
}
