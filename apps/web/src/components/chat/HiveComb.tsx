import { useGT, useMessages } from "gt-react";
import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import type { ThreadId } from "@t3tools/contracts";
import { threadRelationshipStatusLabel } from "./ThreadRelationshipIcon";
import type { HiveEvent, hiveFrame } from "./swarmHiveModel";
import { useId } from "react";
import styles from "./hive.module.css";

type Member = ReturnType<typeof hiveFrame>["members"][number];

const colors = ["#f58cab", "#90d79c", "#9cacef", "#57cbbd", "#f4986b", "#c88ae4"];
export function Bee({ id, crown = false }: { id?: string; crown?: boolean }) {
  let hash = 0;
  for (const c of id ?? "") hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return (
    <svg
      viewBox="0 0 32 28"
      aria-hidden="true"
      className={styles.bee}
      shapeRendering="crispEdges"
      style={{ color: crown ? "#f9bd4e" : colors[hash % colors.length] }}
    >
      <ellipse cx="16" cy="26" rx="10" ry="1" fill="var(--hive-shadow)" opacity=".25" />
      <path
        fill="var(--hive-outline)"
        d="M3 14h3v-4h5V7h4v3h9v2h3v3h4v2h-3v4h-3v2H9v-2H4v-2H2v-4h1z"
      />
      <path
        fill="currentColor"
        d="M4 14h3v-3h6v2h2v6h-2v3H8v-2H4zm12-2h3v2h2v6h-3v2h-3v-3h2v-5h-1zm7 1h2v2h2v4h-2v2h-3v-3h2v-3h-1z"
      />
      <path
        fill="var(--hive-highlight)"
        opacity=".55"
        d="M6 14h2v-2h4v2H9v2H6zm11-1h2v3h-2zm6 0h2v2h-2z"
      />
      <path fill="var(--hive-eye)" d="M6 16h3v3H6zm3 6h3v2H9zm11 0h3v2h-3z" />
      <g>
        <path fill="var(--hive-wing-edge)" d="M14 11V7h2V4h6v2h2v4h-3v2h-5v2h-2z" />
        <path fill="var(--hive-wing-light)" d="M15 10V7h3V5h4v3h-3v3h-4z" />
        <path fill="var(--hive-wing-shade)" d="M19 11V7h4V5h5v2h2v3h-3v2h-5v1h-3z" />
        <path fill="var(--hive-wing-glint)" d="M21 10V8h3V6h3v2h-2v2z" />
      </g>
      {crown && (
        <g>
          <path fill="var(--hive-crown-edge)" d="M3 4h2v2h2V2h2v3h2V1h2v8H4z" />
          <path fill="var(--hive-crown)" d="M3 3h2v2h2V1h2v3h2V0h2v6H4z" />
          <path fill="var(--hive-crown-light)" d="M5 7h7v1H5z" />
        </g>
      )}
    </svg>
  );
}

function HexProgress({ fraction }: { fraction: number }) {
  const gradient = useId();
  const outline = "M120 2 H181 L238 90 L181 178 H59 L2 90 L59 2 Z";
  return (
    <svg
      className={styles.perimeter}
      viewBox="0 0 240 180"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradient} x1="0%" y1="0%" x2="100%" y2="85%">
          <stop stopColor="var(--edge-start)" />
          <stop offset=".5" stopColor="var(--edge-mid)" />
          <stop offset="1" stopColor="var(--edge-end)" />
        </linearGradient>
      </defs>
      <path d={outline} className={styles.track} />
      <path
        d={outline}
        className={styles.trace}
        pathLength="100"
        stroke={`url(#${gradient})`}
        strokeDasharray="100 100"
        strokeDashoffset={100 * (1 - fraction)}
        opacity={fraction > 0 ? 1 : 0}
      />
    </svg>
  );
}

export function HiveComb({
  members,
  selected,
  onOpenWorker,
  onShowMembers,
}: {
  members: Member[];
  selected: HiveEvent | undefined;
  onOpenWorker: (id: ThreadId, intent: SideThreadOpenIntent) => void;
  onShowMembers: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const trigger = useSideThreadTrigger();
  const marker = useId();
  const settled = (member: Member) =>
    ["completed", "failed", "cancelled", "interrupted"].includes(member.status ?? "");
  const finished = members.filter(settled);
  const active = members.filter((member) => !settled(member));
  const done = finished.filter((member) => member.status === "completed").length;
  const completion = members.length ? done / members.length : 0;
  const post = selected?.change.kind === "post" ? selected.change : null;
  const pointFor = (id: string | undefined) =>
    !id
      ? { x: 50, y: 64 }
      : finished.some((m) => m.id === id)
        ? { x: 79, y: 43 }
        : { x: 21, y: 43 };
  const sender = pointFor(post?.from?.id);
  const destinations = new Map<number, ReturnType<typeof pointFor>>();
  if (post) {
    for (const member of members) {
      if (post.mentions.includes(member.name.replace(/^@/, "").toLowerCase())) {
        const point = pointFor(member.id);
        destinations.set(point.x, point);
      }
    }
    if (post.mentions.includes("coordinator")) destinations.set(50, pointFor(undefined));
  }
  const groups = [
    {
      key: "active",
      label: active.every((member) => member.status === "running") ? gt`Working` : gt`Agents`,
      rows: active,
    },
    { key: "finished", label: finished.length === done ? gt`Done` : gt`Finished`, rows: finished },
  ];
  return (
    <div className={styles.field}>
      <div className={styles.comb}>
        {groups.map((group) => (
          <section key={group.key} className={`${styles.cell} ${styles[group.key]}`}>
            <HexProgress fraction={completion} />
            <div className={styles.cellContents}>
              <h3>
                {group.label} <span>{group.rows.length}</span>
              </h3>
              <div className={styles.shelf}>
                {group.rows.slice(0, 2).map((member) => (
                  <button
                    key={member.id}
                    type="button"
                    className={styles.worker}
                    aria-label={`${member.name} · ${threadRelationshipStatusLabel(member.status, m)}`}
                    {...trigger((intent) => onOpenWorker(member.threadId, intent))}
                  >
                    <Bee id={member.id} />
                    <span>{member.name}</span>
                  </button>
                ))}
                {!group.rows.length && (
                  <span className={styles.vacant} aria-hidden="true">
                    ·
                  </span>
                )}
              </div>
              {group.rows.length > 2 && (
                <button
                  type="button"
                  className={styles.overflow}
                  onClick={onShowMembers}
                  aria-label={`${gt`Show more`} · ${group.label}`}
                >
                  +{group.rows.length - 2}
                </button>
              )}
            </div>
          </section>
        ))}
        <section className={`${styles.cell} ${styles.queen}`}>
          <HexProgress fraction={completion} />
          <div className={styles.cellContents}>
            <Bee crown />
            <h3>{gt`Coordinator`}</h3>
            <span className={styles.progressLabel}>
              {done} / {members.length} · {gt`Done`}
            </span>
            <progress aria-label={gt`Done`} max={Math.max(1, members.length)} value={done} />
          </div>
        </section>
        {destinations.size > 0 && (
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
            className={styles.routes}
          >
            <defs>
              <marker
                id={marker}
                orient="auto"
                markerWidth="5"
                markerHeight="5"
                refX="4"
                refY="2.5"
              >
                <path d="M0 0L5 2.5L0 5z" fill="var(--hive-route)" />
              </marker>
            </defs>
            {[...destinations.values()].map((p) => (
              <path
                key={p.x}
                d={
                  sender.x === p.x
                    ? `M${p.x - 3} ${p.y} q-6 14 6 0`
                    : `M${sender.x} ${sender.y} Q50 88 ${p.x} ${p.y}`
                }
                fill="none"
                stroke="var(--hive-route)"
                strokeWidth=".45"
                markerEnd={`url(#${marker})`}
              />
            ))}
          </svg>
        )}
      </div>
    </div>
  );
}
