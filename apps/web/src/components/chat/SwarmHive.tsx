import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, OrchestrationV2Subagent, ThreadId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowRightIcon,
  HexagonIcon,
  PauseIcon,
  PlayIcon,
  RadioIcon,
  ShieldIcon,
} from "lucide-react";
import { useEffect, useId, useState } from "react";
import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { environmentThreadDetails } from "../../state/threads";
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
import {
  delegateHiveEvents,
  hiveEvents,
  hiveFrame,
  swarmGroups,
  verifier,
  type HiveEvent,
  type HiveGroup,
  type HiveReplay,
} from "./swarmHiveModel";

type OpenWorker = (id: ThreadId, intent: SideThreadOpenIntent) => void;

function Bee({ crown = false, color }: { crown?: boolean; color: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 18" className="size-9" shapeRendering="crispEdges">
      <path fill="var(--color-sky-200)" d="M4 6h4v2h2V5h4v3h-2v2H6V8H4z" />
      <path fill="var(--color-stone-800)" d="M2 10h2V8h10v2h3v1h2v2h-2v2h-3v2H6v-2H4v-2H1v-2h1z" />
      <path fill={color} d="M4 10h2v4H4zm4 0h3v5H8zm5 0h3v1h1v2h-2v2h-2z" />
      <path fill="var(--color-stone-800)" d="M15 10h1v2h-1z" />
      {crown && (
        <>
          <path fill="var(--color-amber-700)" d="M6 1h2v2h2V0h2v3h2V1h2v6H6z" />
          <path fill="var(--color-amber-300)" d="M7 2h1v2h3V1h1v3h2V2h1v4H7z" />
        </>
      )}
    </svg>
  );
}

const colors = [
  "var(--color-amber-400)",
  "var(--color-emerald-300)",
  "var(--color-violet-300)",
  "var(--color-sky-300)",
  "var(--color-rose-300)",
  "var(--color-lime-300)",
];
function beeColor(id: string) {
  let hash = 0;
  for (const c of id) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return colors[hash % colors.length]!;
}

interface HiveProps {
  environmentId: EnvironmentId;
  parentThreadId: ThreadId;
  parentItems: ThreadStructure["turnItems"];
  onOpenWorker: OpenWorker;
}

export function SwarmHive(
  props: HiveProps & {
    agents: readonly OrchestrationV2Subagent[];
    onPrepareSwarm?: (() => boolean) | undefined;
  },
) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const groups = swarmGroups(props.agents);
  const delegates = open ? delegateHiveEvents(props.agents) : [];
  const openWorker: OpenWorker = (id, intent) => {
    setOpen(false);
    props.onOpenWorker(id, intent);
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" variant="outline" />}>
        <HexagonIcon /> {gt`Hive`}
      </DialogTrigger>
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{gt`Hive`}</DialogTitle>
        </DialogHeader>
        {open && (
          <DialogPanel>
            <div className="space-y-4">
              {groups.size === 0 && delegates.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  <T>No agents yet</T>
                </p>
              )}
              {delegates.length > 0 && <HiveTimeline live={delegates} onOpenWorker={openWorker} />}
              {[...groups].map(([id, group]) => (
                <section key={id}>
                  {(groups.size > 1 || delegates.length > 0) && (
                    <h3 className="text-sm font-medium">{group[0]?.swarm.members[0]?.name}</h3>
                  )}
                  <HiveContent {...props} group={group} onOpenWorker={openWorker} />
                </section>
              ))}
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
    "absolute flex w-[31%] -translate-x-1/2 -translate-y-1/2 flex-col items-center rounded-lg px-1 py-1 text-center text-xs leading-tight";
  const coordLabel = gt`Coordinator`;
  const eventName =
    selected?.change.kind === "tool"
      ? selected.change.title
      : selected?.change.kind === "status"
        ? selected.change.members.map((member) => member.name).join(", ")
        : "";
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="icon-sm"
          variant="outline"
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
        </Button>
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
        <Button
          variant={replay ? "outline" : "secondary"}
          size="sm"
          aria-pressed={replay === null}
          onClick={() => {
            setPlaying(false);
            setReplay(null);
          }}
        >
          <RadioIcon />
          {gt`Live`}
        </Button>
      </div>
      <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
        {[...new Set(members.map((member) => member.status))].map((status) => (
          <span key={status ?? "unknown"}>
            {threadRelationshipStatusLabel(status, m)}{" "}
            <b className="text-foreground tabular-nums">
              {members.filter((member) => member.status === status).length}
            </b>
          </span>
        ))}
      </div>
      <div className="max-h-[48vh] overflow-auto rounded-xl border border-border bg-muted/25">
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
            <Bee crown color="var(--color-amber-400)" />
            <b className="rounded bg-background/90 px-1">{coordLabel}</b>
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
                      " cursor-pointer hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                    }
                    style={{ left: points[i]!.x + "%", top: points[i]!.y }}
                  />
                }
              >
                <Bee color={beeColor(member.id)} />
                <span className="max-w-full truncate rounded bg-background/90 px-1 font-semibold">
                  {member.name}
                </span>
                <span className="rounded bg-background/90 px-1 text-muted-foreground">
                  {threadRelationshipStatusLabel(member.status, m)}
                </span>
              </TooltipTrigger>
              <TooltipPopup>{member.name}</TooltipPopup>
            </Tooltip>
          ))}
        </div>
      </div>
      {eventName && <p className="line-clamp-2 text-xs text-muted-foreground">{eventName}</p>}
      {board.length > 0 && (
        <section>
          <h3 className="mb-2 text-xs font-medium">{gt`Message board`}</h3>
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
