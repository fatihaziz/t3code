import { useState } from "react";
import { useGT } from "gt-react";
import { ProviderInstanceId, type ForumPreset, type SwarmTeam } from "@t3tools/contracts";
import {
  Bookmark,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Loader2,
  Pencil,
  Plus,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { randomUUID } from "../../lib/utils";
import {
  forumDraftFromTeam,
  isForumTeam,
  type ForumDraftState,
  type ForumTeam,
} from "./ForumSetup";
import styles from "./TeamComposer.module.css";

// These are explicit pins like saved selections. Missing models go through the same
// recovery UI as a saved default, without substituting a different provider.
function starterTeams(gt: ReturnType<typeof useGT>): readonly ForumPreset[] {
  const antigravity = ProviderInstanceId.make("antigravity");
  const high = [{ id: "thought_level", value: "high" }];
  const neon = { instanceId: antigravity, model: "gemini-4-neon", options: high };
  const helium = { instanceId: antigravity, model: "gemini-helium", options: high };
  const astra = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-6.3-astra",
    options: [{ id: "reasoningEffort", value: "xhigh" }],
  };
  function preset(
    name: string,
    kind: ForumTeam["kind"],
    chair: ForumTeam["forum"]["chair"],
    maxPosts: number,
    helpers: ForumTeam["helpers"],
  ): ForumPreset {
    return {
      name,
      team: {
        mode: "forum",
        kind,
        autoSize: false,
        helpers,
        pool: [],
        sources: [],
        skills: [],
        evaluation: "none",
        synthesis: false,
        forum: { chair, evaluator: "decision", autonomous: false, maxPosts },
      },
    };
  }
  return [
    preset(gt`Quick call`, "research", neon, 8, [
      {
        id: randomUUID(),
        target: helium,
        role: gt`Reality check`,
        instructions: gt`Check the strongest alternative and the one fact most likely to change the decision. Keep it brief.`,
      },
    ]),
    preset(gt`Design review`, "create", neon, 16, [
      {
        id: randomUUID(),
        target: astra,
        role: gt`User flow`,
        instructions: gt`Walk through the main task, cancellation and error recovery. Identify where a user might lose work or make the wrong choice.`,
      },
      {
        id: randomUUID(),
        target: helium,
        role: gt`Design system`,
        instructions: gt`Compare hierarchy, spacing, controls, accessibility and narrow layouts to the existing product. Call out the highest-impact mismatch.`,
      },
    ]),
    preset(gt`Deep dive`, "code", astra, 24, [
      {
        id: randomUUID(),
        target: neon,
        role: gt`Architecture`,
        instructions: gt`Trace the relevant interfaces and constraints. Compare viable approaches using evidence and state the trade-offs.`,
      },
      {
        id: randomUUID(),
        target: helium,
        role: gt`Independent verification`,
        instructions: gt`Try to disprove the proposed explanation. Report concrete counterexamples, missing evidence and the smallest decisive test.`,
      },
    ]),
  ];
}

type Action =
  | { kind: "new" }
  | { kind: "edit"; item: ForumPreset; previous: ForumDraftState }
  | { kind: "delete"; item: ForumPreset };

export function ForumPresetMenu(props: {
  presets: readonly ForumPreset[] | null | undefined;
  modelName: (target: ForumDraftState["chair"]) => string;
  onSave: ((items: readonly ForumPreset[]) => Promise<void>) | undefined;
  draft: ForumDraftState;
  team: SwarmTeam | null;
  disabled: boolean;
  onLoad: (draft: ForumDraftState) => void;
  onModeChange: (mode: "idle" | "editing" | "saving") => void;
}) {
  const gt = useGT();
  const [starters] = useState(() => starterTeams(gt));
  const items = props.presets ?? starters;
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState<Action | null>(null);
  const [name, setName] = useState("");
  const [status, setStatus] = useState("");
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const trimmed = name.trim();
  const duplicate = items.some(
    (item) =>
      item.name !== (action?.kind === "edit" ? action.item.name : null) &&
      item.name.toLowerCase() === trimmed.toLowerCase(),
  );
  const busy = props.disabled || saving;
  const removing = action?.kind === "delete";

  function load(item: ForumPreset) {
    if (!isForumTeam(item.team)) return;
    props.onLoad({ ...forumDraftFromTeam(item.team), autonomous: false });
    setOpen(false);
    setStatus(gt`${{ name: item.name }} loaded. Default unchanged.`);
  }
  function begin(next: Action) {
    if (next.kind === "edit") load(next.item);
    setStatus("");
    setFailed(false);
    setName(next.kind === "new" ? "" : next.item.name);
    setAction(next);
    props.onModeChange("editing");
  }
  function finish(message: string) {
    setAction(null);
    setFailed(false);
    props.onModeChange("idle");
    setStatus(message);
  }
  async function commit() {
    if (!action || busy || !props.onSave) return;
    let next: readonly ForumPreset[];
    if (action.kind === "delete") {
      next = items.filter((item) => item.name !== action.item.name);
    } else {
      const { team } = props;
      if (!isForumTeam(team) || !trimmed || duplicate) return;
      const entry = {
        name: trimmed,
        team: { ...team, forum: { ...team.forum, autonomous: false } },
      };
      next =
        action.kind === "new"
          ? [...items, entry]
          : items.map((item) => (item.name === action.item.name ? entry : item));
    }
    setSaving(true);
    setFailed(false);
    props.onModeChange("saving");
    try {
      await props.onSave(next);
      setOpen(true);
      finish(removing ? gt`Preset deleted.` : gt`Preset saved.`);
    } catch {
      setFailed(true);
      props.onModeChange("editing");
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className={styles["team-stack"]} role="group" aria-label={gt`Presets`}>
      {!action && (
        <div className={styles["team-row"]}>
          <button type="button" aria-expanded={open} disabled={busy} onClick={() => setOpen(!open)}>
            <Bookmark />
            {gt`Presets`} · {items.length}
            {open ? <ChevronDown /> : <ChevronRight />}
          </button>
          {props.onSave && (
            <button
              type="button"
              className={styles["team-end"] + " " + styles["forum-ghost"]}
              disabled={busy || !props.team}
              onClick={() => begin({ kind: "new" })}
            >
              <Plus />
              {gt`Save preset`}
            </button>
          )}
        </div>
      )}
      {action ? (
        <div className={styles["team-card"] + " " + styles["team-stack"]}>
          {action.kind === "delete" ? (
            <b>{gt`Delete “${{ name: action.item.name }}”?`}</b>
          ) : (
            <>
              <label className={styles["team-stack"]}>
                <b>{action.kind === "edit" ? gt`Edit preset` : gt`New preset`}</b>
                <input
                  aria-label={gt`Preset name`}
                  placeholder={gt`Preset name`}
                  value={name}
                  maxLength={64}
                  disabled={busy}
                  onChange={(event) => setName(event.target.value)}
                  aria-invalid={duplicate}
                />
              </label>
              {duplicate && <small role="alert">{gt`Choose a different preset name.`}</small>}
              <small>{gt`Edit the team below. Agent permissions are not saved in presets.`}</small>
            </>
          )}
          <div className={styles["team-row"]}>
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                if (action.kind === "edit") props.onLoad(action.previous);
                setOpen(true);
                finish("");
              }}
            >
              <X />
              {gt`Cancel`}
            </button>
            <button
              type="button"
              className={
                styles["team-end"] + " " + (removing ? styles["team-alert"] : styles["forum-ghost"])
              }
              disabled={busy || (!removing && (!trimmed || duplicate || !props.team))}
              aria-busy={saving}
              onClick={() => void commit()}
            >
              {saving ? (
                <Loader2 className={styles["forum-spinner"]} />
              ) : removing ? (
                <Trash2 />
              ) : (
                <Save />
              )}
              {saving
                ? gt`Saving…`
                : removing
                  ? gt`Delete preset`
                  : action.kind === "edit"
                    ? gt`Update preset`
                    : gt`Save preset`}
            </button>
          </div>
          {failed && (
            <div role="alert" className={styles["forum-recovery"]}>
              <CircleAlert />
              {gt`Could not save presets. Your changes are still here. Try again.`}
            </div>
          )}
        </div>
      ) : (
        open && (
          <div className={styles["team-card"] + " " + styles["forum-presets"]}>
            {!items.length && (
              <small>{gt`No presets yet. Save your current team to get started.`}</small>
            )}
            {items.map((item) => {
              const { team, name: label } = item;
              if (!isForumTeam(team)) return null;
              const chair = props.modelName(team.forum.chair);
              const members = team.helpers
                .map((h) => h.target && props.modelName(h.target))
                .join(", ");
              const posts = team.forum.maxPosts;
              return (
                <div key={label} className={styles["team-row"]}>
                  <button
                    type="button"
                    aria-label={gt`Load ${{ name: label }}`}
                    disabled={busy}
                    onClick={() => load(item)}
                  >
                    <b>{label}</b>
                    <small>{gt`${{ chair }} chairs · ${{ members }} · ${{ posts }} posts`}</small>
                  </button>
                  {props.onSave && (
                    <>
                      <button
                        type="button"
                        aria-label={gt`Edit ${{ name: label }}`}
                        disabled={busy}
                        onClick={() => begin({ kind: "edit", item, previous: props.draft })}
                      >
                        <Pencil />
                      </button>
                      <button
                        type="button"
                        aria-label={gt`Delete ${{ name: label }}`}
                        disabled={busy}
                        onClick={() => begin({ kind: "delete", item })}
                      >
                        <Trash2 />
                      </button>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )
      )}
      {status && (
        <small className={styles["forum-status"]} role="status">
          <Check />
          {status}
        </small>
      )}
    </div>
  );
}
