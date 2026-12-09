import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { OrchestrationV2Subagent, ProviderThreadId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

type Status = OrchestrationV2Subagent["status"];
type Item = ThreadStructure["turnItems"][number];
type Swarm = NonNullable<OrchestrationV2Subagent["swarm"]>;
type Agent = Pick<OrchestrationV2Subagent, "id" | "childThreadId" | "driver" | "origin" | "swarm">;
export type HiveGroup = (Agent & { childThreadId: ThreadId; swarm: Swarm })[];
export interface HiveMember {
  id: string;
  name: string;
  role: string;
  threadId: ThreadId;
}

export interface HiveEvent {
  id: string;
  at: number;
  change:
    | { kind: "status"; members: HiveMember[]; status: Status | null }
    | { kind: "post"; from: HiveMember | null; mentions: string[]; channel: string; text: string }
    | { kind: "tool"; from: HiveMember | null; title: string; waiting: boolean };
}

export function isNativeSwarmMember(agent: Agent): agent is HiveGroup[number] {
  return (
    agent.origin === "provider_native" &&
    agent.driver === "antigravity" &&
    !!agent.swarm &&
    !!agent.childThreadId
  );
}

export function swarmGroups(agents: readonly Agent[]) {
  const groups = new Map<ProviderThreadId, HiveGroup>();
  for (const agent of agents) {
    if (!isNativeSwarmMember(agent)) continue;
    const key = agent.swarm.coordinator;
    const group = groups.get(key) ?? [];
    group.push(agent);
    groups.set(key, group);
  }
  return groups;
}

const handle = (name: string) => name.trim().replace(/^@/, "").toLowerCase();

export function workerDisplayTitle(title: string | undefined | null, threadId: ThreadId) {
  const text = title?.trim();
  return text &&
    text !== threadId &&
    !/^(?:thread|node|command)(?::|%3a)|^[\da-f]{8}-[\da-f-]{27}$/i.test(text)
    ? text
    : undefined;
}

export function workerHiveEvents(
  agents: readonly OrchestrationV2Subagent[],
  workerTitle: (id: ThreadId) => string | undefined,
  agentLabel: string,
) {
  const events: HiveEvent[] = [];
  const numbers = new Map<ThreadId, number>();
  for (const agent of agents) {
    if (!agent.childThreadId || isNativeSwarmMember(agent)) continue;
    const number = numbers.get(agent.childThreadId) ?? numbers.size + 1;
    numbers.set(agent.childThreadId, number);
    const name =
      workerDisplayTitle(workerTitle(agent.childThreadId), agent.childThreadId) ??
      workerDisplayTitle(agent.title, agent.childThreadId);
    const members = [
      {
        id: agent.childThreadId,
        threadId: agent.childThreadId,
        name: name ?? `${agentLabel} ${number}`,
        role: "",
      },
    ];
    const at = DateTime.toEpochMillis(agent.completedAt ?? agent.updatedAt);
    if (
      agent.startedAt &&
      agent.status !== "pending" &&
      DateTime.toEpochMillis(agent.startedAt) < at
    ) {
      events.push({
        id: agent.id + "/start",
        at: DateTime.toEpochMillis(agent.startedAt),
        change: { kind: "status", members, status: "running" },
      });
    }
    events.push({ id: agent.id, at, change: { kind: "status", members, status: agent.status } });
  }
  return events.sort((a, b) => a.at - b.at);
}

export function verifier(member: HiveMember | null) {
  return (
    !!member &&
    (handle(member.role) === "verifier" || /^verifier(?:-\d+)?$/.test(handle(member.name)))
  );
}

export function hiveEvents(
  group: HiveGroup,
  parent: readonly Item[],
  children: ReadonlyMap<ThreadId, readonly Item[]>,
) {
  const events: HiveEvent[] = [];
  function tools(items: readonly Item[], members: HiveMember[] | null) {
    for (const item of items) {
      if (item.type !== "dynamic_tool" || !item.swarmTool) continue;
      if (members === null && item.providerThreadId !== group[0]?.swarm.coordinator) continue;
      const { name, member } = item.swarmTool;
      const from =
        members?.length === 1
          ? members[0]
          : members?.find((m) => member === m.name || member === `${m.name} (${m.role})`);
      // A batch can share one T3 timeline. Never attribute its anonymous posts to the first worker.
      if (members && !from) continue;
      const input = item.input && typeof item.input === "object" ? item.input : {};
      const at =
        item.swarmTool.at ??
        DateTime.toEpochMillis(item.completedAt ?? item.startedAt ?? item.updatedAt);
      const base = { id: item.id, at };
      if (name === "post_message") {
        if (
          item.status !== "completed" ||
          !("text" in input) ||
          typeof input.text !== "string" ||
          !input.text.trim()
        )
          continue;
        const mentions = [
          ...new Set(
            Array.from(input.text.matchAll(/(?:^|[^\w@])@([\w-]+)/g), (m) => handle(m[1]!)),
          ),
        ];
        const channel =
          "channel" in input && typeof input.channel === "string" ? input.channel : "main";
        events.push({
          ...base,
          change: { kind: "post", from: from ?? null, mentions, channel, text: input.text },
        });
      } else {
        if (
          name === "swarm_wait" &&
          item.startedAt &&
          item.status !== "running" &&
          DateTime.toEpochMillis(item.startedAt) < at
        ) {
          events.push({
            id: item.id + "/start",
            at: DateTime.toEpochMillis(item.startedAt),
            change: { kind: "tool", from: from ?? null, title: item.title ?? name, waiting: true },
          });
        }
        events.push({
          ...base,
          change: {
            kind: "tool",
            from: from ?? null,
            title: item.title ?? name,
            waiting: name === "swarm_wait" && item.status === "running",
          },
        });
      }
    }
  }
  tools(parent, null);
  for (const agent of group) {
    const members = agent.swarm.members.map((m, index) => ({
      ...m,
      id: `${agent.id}/${index}`,
      threadId: agent.childThreadId,
    }));
    for (const [index, change] of agent.swarm.transitions.entries()) {
      events.push({
        at: change.at,
        id: `${agent.id}/${change.at}/${index}`,
        change: { kind: "status", members, status: members.length === 1 ? change.status : null },
      });
    }
    tools(children.get(agent.childThreadId) ?? [], members);
  }
  // Equal timestamps retain the provider's order within each source.
  return events.sort((a, b) => a.at - b.at);
}

export type HiveReplay = { events: readonly HiveEvent[]; position: number } | null;
export function hiveFrame(live: readonly HiveEvent[], replay: HiveReplay) {
  const timeline = replay?.events ?? live;
  const position = replay?.position ?? timeline.length;
  const members = new Map<string, HiveMember & { status: Status | null }>();
  const board: (Extract<HiveEvent["change"], { kind: "post" }> & { id: string })[] = [];
  for (let i = 0; i < position; i++) {
    const change = timeline[i]?.change;
    if (!change) break;
    if (change.kind === "status") {
      for (const m of change.members) members.set(m.id, { ...m, status: change.status });
    } else {
      if (change.kind === "post") board.push({ ...change, id: timeline[i]!.id });
      if (change.from)
        members.set(change.from.id, {
          ...change.from,
          status: change.kind === "tool" && change.waiting ? "waiting" : "running",
        });
    }
  }
  return {
    timeline,
    position,
    members: [...members.values()],
    board,
    selected: timeline[position - 1],
  };
}
