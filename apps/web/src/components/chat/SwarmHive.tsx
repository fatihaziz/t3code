import styles from "./hive.module.css";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowRightIcon,
  HexagonIcon,
  PauseIcon,
  PlayIcon,
  RadioIcon,
  ShieldIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  NetworkIcon,
  UsersIcon,
  MessageSquareIcon,
} from "lucide-react";
import { useEffect, useId, useImperativeHandle, useState, type Ref } from "react";
import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { environmentThreadDetails } from "../../state/threads";
import {
  useHiddenThreadKeys,
  useQuietThreadProjection,
  useThreadRelationshipShells,
} from "../../state/entities";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { openSideThread } from "../../lib/sideChatPane";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { threadRelationshipStatusLabel } from "./ThreadRelationshipIcon";
import { Bee, HiveComb } from "./HiveComb";
import {
  isNativeSwarmMember,
  workerHiveEvents,
  hiveEvents,
  hiveFrame,
  swarmGroups,
  verifier,
  type HiveEvent,
  type HiveGroup,
  type HiveReplay,
} from "./swarmHiveModel";

type OpenWorker = (id: ThreadId, intent: SideThreadOpenIntent) => void;

interface HiveProps {
  environmentId: EnvironmentId;
  parentThreadId: ThreadId;
  parentItems: ThreadStructure["turnItems"];
  onOpenWorker: OpenWorker;
}

export function SwarmHive(props: {
  threadRef: ScopedThreadRef;
  openRef?: Ref<() => void>;
  onPrepareSwarm?: (() => boolean) | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  useImperativeHandle(props.openRef, () => () => setOpen(true), []);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button type="button" size="xs" variant="ghost-muted" />}>
        <HexagonIcon aria-hidden /> {gt`Hive`}
      </DialogTrigger>
      <DialogPopup className="max-w-4xl">
        <DialogHeader>
          <DialogTitle>
            <HexagonIcon className="me-2 inline-block size-5 text-primary" />
            {gt`Hive`}
          </DialogTitle>
        </DialogHeader>
        {open && (
          <DialogPanel>
            <div className="space-y-4">
              <ThreadHive threadRef={props.threadRef} onClose={() => setOpen(false)} />
              {props.onPrepareSwarm && (
                <div className="flex flex-wrap items-center gap-2 border-t pt-3">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      if (props.onPrepareSwarm?.()) setOpen(false);
                    }}
                  >
                    <PlayIcon />
                    <T>Start</T> /swarm
                  </Button>
                  <span className="text-xs text-muted-foreground">{gt`Ask the agent to use a swarm or T3 delegates`}</span>
                </div>
              )}
            </div>
          </DialogPanel>
        )}
      </DialogPopup>
    </Dialog>
  );
}

function ThreadHive({ threadRef, onClose }: { threadRef: ScopedThreadRef; onClose: () => void }) {
  const gt = useGT();
  const navigate = useNavigate();
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const hidden = useHiddenThreadKeys();
  const shells = useThreadRelationshipShells(threadRef);
  const agents = (projection?.subagents ?? []).filter(
    (agent) =>
      agent.childThreadId &&
      !hidden.has(threadKey(scopeThreadRef(threadRef.environmentId, agent.childThreadId))),
  );
  const titles = new Map(shells.map((shell) => [shell.id, shell.title]));
  const missing = agents.flatMap((agent) =>
    !isNativeSwarmMember(agent) && agent.childThreadId && !titles.has(agent.childThreadId)
      ? [agent.childThreadId]
      : [],
  );
  const lookup = useEnvironmentQuery(
    missing.length
      ? orchestrationEnvironment.threadTitles({
          environmentId: threadRef.environmentId,
          input: { threadIds: missing },
        })
      : null,
  );
  const groups = swarmGroups(agents);
  const delegates = workerHiveEvents(
    agents,
    (id) => titles.get(id) ?? lookup.data?.[id],
    gt`Agent`,
  );
  const openWorker: OpenWorker = (id, intent) => {
    onClose();
    openSideThread({
      threadRef: scopeThreadRef(threadRef.environmentId, id),
      panelRef: threadRef,
      intent,
      navigate: (ref) =>
        void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) }),
    });
  };
  if (!projection)
    return (
      <p role="status">
        <T>Loading timeline</T>
      </p>
    );
  return (
    <>
      {groups.size === 0 && delegates.length === 0 && (
        <p className="text-sm text-muted-foreground">
          <T>No agents yet</T>
        </p>
      )}
      {(delegates.length > 0 || groups.size === 0) && (
        <HiveTimeline live={delegates} onOpenWorker={openWorker} />
      )}
      {[...groups].map(([id, group]) => (
        <section key={id}>
          {(groups.size > 1 || delegates.length > 0) && (
            <h3 className="text-sm font-medium">{group[0]?.swarm.members[0]?.name}</h3>
          )}
          <HiveContent
            environmentId={threadRef.environmentId}
            parentThreadId={threadRef.threadId}
            parentItems={projection.turnItems}
            group={group}
            onOpenWorker={openWorker}
          />
        </section>
      ))}
    </>
  );
}

function HiveContent({
  environmentId,
  parentThreadId,
  group,
  parentItems,
  onOpenWorker,
}: HiveProps & { group: HiveGroup }) {
  const gt = useGT();
  const sources = Atom.make((get) => {
    const children = new Map<ThreadId, ThreadStructure["turnItems"]>();
    const parentHistory = get(
      environmentThreadDetails.historyAtom(scopeThreadRef(environmentId, parentThreadId)),
    );
    let limited =
      parentHistory.hasMoreHistory ||
      !!parentHistory.gaps?.length ||
      group.some((a) => a.swarm.truncated);
    let error: string | null = null;
    for (const a of group) {
      const ref = scopeThreadRef(environmentId, a.childThreadId);
      const child = get(environmentThreadDetails.quietThreadAtom(ref));
      if (child) children.set(a.childThreadId, child.projection.turnItems);
      const history = get(environmentThreadDetails.historyAtom(ref));
      limited ||=
        history.hasMoreHistory ||
        !!history.gaps?.length ||
        !!child?.projection.turnItems.some((item) => item.deferredWork);
      error ??= get(environmentThreadDetails.errorAtom(ref));
    }
    return { children, limited, error };
  });
  const { children, limited, error } = useAtomValue(sources);
  const live = hiveEvents(group, parentItems, children);
  return (
    <>
      {error ? (
        <p role="alert" className="text-xs text-destructive-foreground">
          {error}
        </p>
      ) : (
        children.size < group.length && (
          <p role="status" className="text-xs text-muted-foreground">{gt`Loading timeline`}</p>
        )
      )}
      {(limited || parentItems.some((item) => item.deferredWork)) && (
        <p className="text-xs text-muted-foreground">
          <T>Earlier steps are not shown.</T>
        </p>
      )}
      <HiveTimeline live={live} onOpenWorker={onOpenWorker} />
    </>
  );
}

export function HiveTimeline({
  live,
  onOpenWorker,
}: {
  live: readonly HiveEvent[];
  onOpenWorker: OpenWorker;
}) {
  const gt = useGT();
  const m = useMessages();
  const trigger = useSideThreadTrigger();
  const arrow = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [replay, setReplay] = useState<HiveReplay>(null);
  const [playing, setPlaying] = useState(false);
  const [view, setView] = useState<"hive" | "network" | "members" | "board">("hive");
  const { timeline, position, members, board, selected } = hiveFrame(live, replay);
  const canAdvance = position < timeline.length;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Advance the frozen replay using the playback clock.
  useEffect(() => {
    if (!playing || !canAdvance) return;
    const timer = window.setTimeout(() => {
      setReplay((current) => current && { ...current, position: current.position + 1 });
      if (position + 1 === timeline.length) setPlaying(false);
    }, 900);
    return () => window.clearTimeout(timer);
  }, [playing, canAdvance, position, timeline.length]);
  const rows = Math.max(1, Math.ceil(members.length / 2));
  const height = rows * 96;
  const coordinator = { x: 50, y: height / 2 };
  const points = members.map((_, i) => ({
    x: i % 2 === 0 ? 18 : 82,
    y: (Math.floor(i / 2) + 0.5) * 96,
  }));
  const message = selected?.change.kind === "post" ? selected.change : null;
  const senderIndex = members.findIndex((member) => member.id === message?.from?.id);
  const sender = points[senderIndex] ?? coordinator;
  const destinations = message
    ? [
        ...(message.mentions.includes("coordinator") ? [coordinator] : []),
        ...members.flatMap((member, i) =>
          message.mentions.includes(member.name.replace(/^@/, "").toLowerCase())
            ? [points[i]!]
            : [],
        ),
      ]
    : [];
  const nodeClass =
    styles.node +
    " absolute flex max-w-[32%] -translate-x-1/2 -translate-y-1/2 items-center gap-1 rounded-full border border-white/20 px-2 py-1 text-xs leading-tight [&_svg]:w-6";
  const coordLabel = gt`Coordinator`;
  const eventName =
    selected?.change.kind === "tool"
      ? selected.change.title
      : selected?.change.kind === "status"
        ? selected.change.members.map((member) => member.name).join(", ")
        : "";
  return (
    <div className={styles.console}>
      <div className={styles.nav} role="group" aria-label={gt`Hive`}>
        {(
          [
            ["hive", gt`Hive`, HexagonIcon, null],
            ["network", gt`Network`, NetworkIcon, null],
            ["members", gt`Agents`, UsersIcon, members.length],
            ["board", gt`Message board`, MessageSquareIcon, board.length],
          ] as const
        ).map(([id, label, Icon, count]) => (
          <button type="button" key={id} aria-pressed={view === id} onClick={() => setView(id)}>
            <Icon />
            {label}
            {count !== null && <small>{count}</small>}
          </button>
        ))}
      </div>
      <div className={styles.transport}>
        <button
          type="button"
          aria-label={gt`Previous`}
          disabled={!position}
          onClick={() => {
            setPlaying(false);
            setReplay({ events: timeline, position: position - 1 });
          }}
        >
          <ChevronLeftIcon />
        </button>
        <button
          type="button"
          disabled={!timeline.length}
          aria-label={playing ? gt`Pause replay` : gt`Play replay`}
          onClick={() => {
            if (playing) {
              setPlaying(false);
              return;
            }
            setReplay({ events: timeline, position: canAdvance ? position : 0 });
            setPlaying(true);
          }}
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
        </button>
        <button
          type="button"
          aria-label={gt`Next`}
          disabled={!canAdvance}
          onClick={() => {
            setPlaying(false);
            setReplay({ events: timeline, position: position + 1 });
          }}
        >
          <ChevronRightIcon />
        </button>
        <input
          className="min-w-12 flex-1 accent-primary"
          type="range"
          aria-label={gt`Swarm timeline`}
          min="0"
          max={timeline.length}
          value={position}
          disabled={!timeline.length}
          onChange={(e) => {
            setPlaying(false);
            setReplay({ events: timeline, position: e.currentTarget.valueAsNumber });
          }}
        />
        <output className="text-xs tabular-nums">
          {position} / {timeline.length}
        </output>
        <button
          type="button"
          aria-pressed={replay === null}
          onClick={() => {
            setPlaying(false);
            setReplay(null);
          }}
        >
          <RadioIcon />
          {gt`Live`}
        </button>
      </div>
      {view === "hive" && (
        <HiveComb
          members={members}
          selected={selected}
          onOpenWorker={onOpenWorker}
          onShowMembers={() => setView("members")}
        />
      )}
      {view === "members" &&
        (members.length ? (
          <div className={styles.roster}>
            {members.map((member) => (
              <button
                key={member.id}
                type="button"
                {...trigger((intent) => onOpenWorker(member.threadId, intent))}
              >
                <Bee id={member.id} />
                <span className="min-w-0">
                  <span className="block break-words text-sm font-medium">{member.name}</span>
                  <small>{threadRelationshipStatusLabel(member.status, m)}</small>
                </span>
              </button>
            ))}
          </div>
        ) : (
          <p className={styles.detail}>{gt`No agents yet`}</p>
        ))}
      {view === "network" && (
        <div className={`${styles.field} max-h-[48vh] overflow-auto`}>
          <div className="relative" style={{ height }}>
            <svg
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 size-full overflow-visible"
            >
              <defs>
                <marker
                  id={arrow}
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="5"
                  markerHeight="5"
                  orient="auto-start-reverse"
                >
                  <path d="M0 0L10 5L0 10z" fill="currentColor" />
                </marker>
              </defs>
              {points.map((point, i) => (
                <line
                  key={members[i]!.id}
                  x1="50%"
                  y1={coordinator.y}
                  x2={point.x + "%"}
                  y2={point.y}
                  className="stroke-border"
                  strokeDasharray="3 4"
                />
              ))}
              {destinations
                .filter((p) => p !== sender)
                .map((p) => (
                  <line
                    key={selected?.id + "/" + p.x + "/" + p.y}
                    x1={sender.x + "%"}
                    y1={sender.y}
                    x2={sender.x + (p.x - sender.x) * 0.76 + "%"}
                    y2={sender.y + (p.y - sender.y) * 0.76}
                    stroke="currentColor"
                    strokeWidth="2"
                    markerEnd={`url(#${arrow})`}
                    className="text-primary"
                  />
                ))}
            </svg>
            <div className={nodeClass} style={{ left: "50%", top: coordinator.y }}>
              <Bee crown />
              <b>{coordLabel}</b>
            </div>
            {members.map((member, i) => (
              <Tooltip key={member.id}>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      {...trigger((intent) => onOpenWorker(member.threadId, intent))}
                      className={
                        nodeClass +
                        " cursor-pointer focus-visible:outline-2 focus-visible:outline-ring"
                      }
                      style={{ left: points[i]!.x + "%", top: points[i]!.y }}
                    />
                  }
                >
                  <Bee id={member.id} />
                  <span className="min-w-0 truncate font-semibold">{member.name}</span>
                  <span className="sr-only">{threadRelationshipStatusLabel(member.status, m)}</span>
                </TooltipTrigger>
                <TooltipPopup>{member.name}</TooltipPopup>
              </Tooltip>
            ))}
          </div>
        </div>
      )}
      {selected && (
        <p className={styles.detail}>
          <time dateTime={new Date(selected.at).toISOString()}>
            {new Date(selected.at).toLocaleTimeString(undefined, {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </time>
          {eventName || message?.channel}
          {selected.change.kind === "status" && (
            <> · {threadRelationshipStatusLabel(selected.change.status, m)}</>
          )}
        </p>
      )}
      {view === "board" && (
        <section className={styles.detail}>
          {!board.length && <p>{gt`Message board`} · 0</p>}
          <ol className="max-h-56 space-y-2 overflow-y-auto">
            {board.toReversed().map((post) => (
              <li key={post.id} className="border-s-2 border-border ps-3">
                <div className="flex flex-wrap items-center gap-1 text-xs font-medium">
                  {verifier(post.from) && (
                    <span className="inline-flex items-center gap-1 text-primary">
                      <ShieldIcon className="size-3" />
                      {gt`Verifier finding`}
                    </span>
                  )}
                  {post.from?.name ?? coordLabel}
                  <ArrowRightIcon aria-hidden="true" className="size-3" />
                  {post.mentions.length
                    ? post.mentions.map((target) => "@" + target).join(", ")
                    : "#" + post.channel}
                </div>
                <p className="whitespace-pre-wrap wrap-anywhere text-sm">{post.text}</p>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
