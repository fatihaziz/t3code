import type { ReactNode } from "react";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { ForumSwarmTeam, type ModelSelection, type SwarmTeam } from "@t3tools/contracts";
import {
  ArrowDown,
  ArrowUp,
  Bot,
  Check,
  ChevronRight,
  CircleAlert,
  FileText,
  Gauge,
  Loader2,
  MessagesSquare,
  Minus,
  Plus,
  Scale,
  ShieldCheck,
  Trash2,
  Users,
  Wand2,
} from "lucide-react";
import { Switch } from "../ui/switch";
import { randomUUID } from "../../lib/utils";
import styles from "./TeamComposer.module.css";

export type ForumTeam = SwarmTeam & {
  readonly mode: "forum";
  readonly forum: NonNullable<SwarmTeam["forum"]>;
};

export type ForumMember = {
  readonly id: string;
  readonly role: string;
  readonly instructions: string;
  readonly target: ModelSelection;
};

export type ForumDraftState = {
  readonly kind: SwarmTeam["kind"];
  readonly chair: ModelSelection;
  readonly evaluator: ModelSelection | "decision";
  readonly autonomous: boolean;
  readonly maxPostsInput: string;
  readonly helpers: ReadonlyArray<ForumMember>;
};

export type ForumSaveState = "idle" | "saving" | "saved" | "error";

const isForumSwarmTeam = Schema.is(ForumSwarmTeam);
const MIN_FORUM_MEMBERS = 1;
const MAX_FORUM_MEMBERS = 8;
const MIN_FORUM_POSTS = 4;
const MAX_FORUM_POSTS = 64;
const DEFAULT_FORUM_POSTS = 24;
const SINGLE_LINE_PATTERN = /^[^\r\n\u2028\u2029]+$/;

export function isForumTeam(team: SwarmTeam | null | undefined): team is ForumTeam {
  return team?.mode === "forum" && team.forum !== undefined;
}

export function forumDraftFromTeam(team: ForumTeam): ForumDraftState {
  return {
    kind: team.kind,
    chair: team.forum.chair,
    evaluator: team.forum.evaluator,
    autonomous: team.forum.autonomous,
    maxPostsInput: String(team.forum.maxPosts),
    helpers: team.helpers
      .filter(
        (helper): helper is typeof helper & { readonly target: ModelSelection } =>
          helper.target !== undefined,
      )
      .map((helper) => ({
        id: helper.id,
        role: helper.role,
        instructions: helper.instructions,
        target: helper.target,
      })),
  };
}

export function createDefaultForumDraft(
  lead: ModelSelection,
  kind: SwarmTeam["kind"],
  firstRole: string,
): ForumDraftState {
  return {
    kind,
    chair: lead,
    evaluator: "decision",
    autonomous: false,
    maxPostsInput: String(DEFAULT_FORUM_POSTS),
    helpers: [{ id: randomUUID(), role: firstRole, instructions: "", target: lead }],
  };
}

export function parseForumPosts(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : null;
}

export function minForumPosts(memberCount: number) {
  return Math.max(MIN_FORUM_POSTS, memberCount + 2);
}

export type ForumValidationCode =
  | "ok"
  | "no-models"
  | "member-count"
  | "empty-role"
  | "multiline-role"
  | "long-role"
  | "budget-invalid"
  | "budget-low"
  | "budget-high"
  | "unavailable"
  | "schema";

export function validateForumDraft(
  draft: ForumDraftState,
  isAvailable: (model: ModelSelection) => boolean,
  hasCatalog: boolean,
): {
  readonly team: SwarmTeam | null;
  readonly code: ForumValidationCode;
  readonly minPosts: number;
  readonly parsedPosts: number | null;
  readonly chairUnavailable: boolean;
  readonly evaluatorUnavailable: boolean;
  readonly unavailableMemberIds: ReadonlySet<string>;
} {
  const minPosts = minForumPosts(draft.helpers.length);
  const parsedPosts = parseForumPosts(draft.maxPostsInput);
  const chairUnavailable = !isAvailable(draft.chair);
  const evaluatorUnavailable = draft.evaluator !== "decision" && !isAvailable(draft.evaluator);
  const unavailableMemberIds = new Set(
    draft.helpers.filter((member) => !isAvailable(member.target)).map((member) => member.id),
  );

  let code: ForumValidationCode = "ok";
  if (!hasCatalog) {
    code = "no-models";
  } else if (draft.helpers.length < MIN_FORUM_MEMBERS || draft.helpers.length > MAX_FORUM_MEMBERS) {
    code = "member-count";
  } else if (draft.helpers.some((member) => !member.role.trim())) {
    code = "empty-role";
  } else if (draft.helpers.some((member) => !SINGLE_LINE_PATTERN.test(member.role.trim()))) {
    code = "multiline-role";
  } else if (draft.helpers.some((member) => member.role.trim().length > 512)) {
    code = "long-role";
  } else if (parsedPosts === null) {
    code = "budget-invalid";
  } else if (parsedPosts < minPosts) {
    code = "budget-low";
  } else if (parsedPosts > MAX_FORUM_POSTS) {
    code = "budget-high";
  } else if (chairUnavailable || evaluatorUnavailable || unavailableMemberIds.size > 0) {
    code = "unavailable";
  }

  if (code !== "ok" || parsedPosts === null) {
    return {
      team: null,
      code,
      minPosts,
      parsedPosts,
      chairUnavailable,
      evaluatorUnavailable,
      unavailableMemberIds,
    };
  }

  const candidate: SwarmTeam = {
    mode: "forum",
    kind: draft.kind,
    autoSize: false,
    helpers: draft.helpers.map((member) => ({
      id: member.id,
      role: member.role.trim(),
      instructions: member.instructions,
      target: member.target,
    })),
    pool: [],
    sources: [],
    skills: [],
    evaluation: "none",
    synthesis: false,
    forum: {
      chair: draft.chair,
      evaluator: draft.evaluator,
      autonomous: draft.autonomous,
      maxPosts: parsedPosts,
    },
  };

  if (!isForumSwarmTeam(candidate)) {
    return {
      team: null,
      code: "schema",
      minPosts,
      parsedPosts,
      chairUnavailable,
      evaluatorUnavailable,
      unavailableMemberIds,
    };
  }

  return {
    team: candidate,
    code: "ok",
    minPosts,
    parsedPosts,
    chairUnavailable,
    evaluatorUnavailable,
    unavailableMemberIds,
  };
}

export function ForumSetup(props: {
  draft: ForumDraftState;
  onChange: (next: ForumDraftState) => void;
  disabled: boolean;
  canSave: boolean;
  saveState: ForumSaveState;
  saveError: string;
  lastCustomEvaluator: ModelSelection | null;
  onRememberEvaluator: (model: ModelSelection) => void;
  validation: ReturnType<typeof validateForumDraft>;
  describeModel: (model: ModelSelection) => string;
  renderModelField: (args: {
    value: ModelSelection;
    label: string;
    unavailable?: boolean;
    onChange: (model: ModelSelection) => void;
  }) => ReactNode;
}) {
  const gt = useGT();
  const { draft, validation, disabled } = props;
  const count = draft.helpers.length;
  const busy = disabled || props.saveState === "saving";
  const customEvaluator = draft.evaluator !== "decision" ? draft.evaluator : null;

  function patch(next: Partial<ForumDraftState>) {
    props.onChange({ ...draft, ...next });
  }

  function updateMember(id: string, next: ForumMember) {
    patch({ helpers: draft.helpers.map((member) => (member.id === id ? next : member)) });
  }

  function reorder(from: number, to: number) {
    const next = [...draft.helpers];
    const [item] = next.splice(from, 1);
    if (item) next.splice(to, 0, item);
    patch({ helpers: next });
  }

  function stepPosts(delta: number) {
    const current = validation.parsedPosts ?? validation.minPosts;
    const clamped = Math.min(MAX_FORUM_POSTS, Math.max(validation.minPosts, current + delta));
    patch({ maxPostsInput: String(clamped) });
  }

  return (
    <div className={styles["team-stack"]} data-forum-setup="">
      <div className={styles["team-card"] + " " + styles["forum-group"]}>
        <div className={styles["forum-row"]}>
          <div className={styles["forum-role-meta"]}>
            <div className={styles["team-row"]}>
              <ShieldCheck aria-hidden="true" className={styles["forum-icon"]} />
              <b>{gt`Chair`}</b>
            </div>
            <small>{gt`Final call`}</small>
          </div>
          <div className={styles["forum-control"]}>
            {props.renderModelField({
              value: draft.chair,
              label: gt`Chair model`,
              unavailable: validation.chairUnavailable,
              onChange: (chair) => patch({ chair }),
            })}
          </div>
        </div>
        {validation.chairUnavailable && (
          <div className={styles["forum-recovery"]} role="alert">
            <CircleAlert aria-hidden="true" />
            <span>
              <b>{props.describeModel(draft.chair)}</b>{" "}
              {gt`is unavailable. Your saved selection is retained. Choose a replacement.`}
            </span>
          </div>
        )}

        <div className={styles["forum-row"]}>
          <div className={styles["forum-role-meta"]}>
            <div className={styles["team-row"]}>
              <Scale aria-hidden="true" className={styles["forum-icon"]} />
              <b>{gt`Evaluator`}</b>
            </div>
            <small>{gt`Advice only`}</small>
          </div>
          <div className={styles["forum-evaluator-controls"]}>
            <div className={styles["team-tabs"] + " " + styles["forum-mini-tabs"]}>
              <button
                type="button"
                disabled={busy}
                aria-pressed={draft.evaluator === "decision"}
                onClick={() => {
                  if (draft.evaluator !== "decision") {
                    props.onRememberEvaluator(draft.evaluator);
                    patch({ evaluator: "decision" });
                  }
                }}
              >
                <Wand2 aria-hidden="true" />
                {gt`Gemini Decision 2`}
              </button>
              <button
                type="button"
                disabled={busy}
                aria-pressed={draft.evaluator !== "decision"}
                onClick={() => {
                  if (draft.evaluator === "decision") {
                    patch({ evaluator: props.lastCustomEvaluator ?? draft.chair });
                  }
                }}
              >
                <Bot aria-hidden="true" />
                {gt`Custom model`}
              </button>
            </div>
            {customEvaluator &&
              props.renderModelField({
                value: customEvaluator,
                label: gt`Evaluator model`,
                unavailable: validation.evaluatorUnavailable,
                onChange: (evaluator) => {
                  props.onRememberEvaluator(evaluator);
                  patch({ evaluator });
                },
              })}
          </div>
        </div>
        {customEvaluator && validation.evaluatorUnavailable && (
          <div className={styles["forum-recovery"]} role="alert">
            <CircleAlert aria-hidden="true" />
            <span>
              <b>{props.describeModel(customEvaluator)}</b>{" "}
              {gt`is unavailable. Your saved selection is retained. Choose a replacement or Gemini Decision 2.`}
            </span>
          </div>
        )}
      </div>

      <div className={styles["team-card"] + " " + styles["team-stack"]}>
        <div className={styles["team-row"]}>
          <Users aria-hidden="true" className={styles["forum-icon"]} />
          <b>{gt`Members`}</b>
          <small className={styles["team-end"] + " " + styles["forum-count"]}>
            {count} / {MAX_FORUM_MEMBERS}
          </small>
        </div>

        {draft.helpers.map((member, index) => {
          const isUnavailable = validation.unavailableMemberIds.has(member.id);
          return (
            <div className={styles["team-helper"] + " " + styles["team-stack"]} key={member.id}>
              <div className={styles["team-row"]}>
                <b className={styles["forum-index"]}>{index + 1}</b>
                <input
                  aria-label={gt`Member role`}
                  maxLength={512}
                  disabled={busy}
                  value={member.role}
                  placeholder={gt`Role`}
                  onChange={(event) =>
                    updateMember(member.id, { ...member, role: event.target.value })
                  }
                />
                <button
                  type="button"
                  disabled={busy || index === 0}
                  aria-label={gt`Move member up`}
                  onClick={() => reorder(index, index - 1)}
                >
                  <ArrowUp aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={busy || index === count - 1}
                  aria-label={gt`Move member down`}
                  onClick={() => reorder(index, index + 1)}
                >
                  <ArrowDown aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={busy || count <= MIN_FORUM_MEMBERS}
                  aria-label={gt`Remove member`}
                  onClick={() =>
                    patch({ helpers: draft.helpers.filter((item) => item.id !== member.id) })
                  }
                >
                  <Trash2 aria-hidden="true" />
                </button>
              </div>
              <div className={styles["team-row"]}>
                {props.renderModelField({
                  value: member.target,
                  label: gt`Member model`,
                  unavailable: isUnavailable,
                  onChange: (target) => updateMember(member.id, { ...member, target }),
                })}
              </div>
              {isUnavailable && (
                <div className={styles["forum-recovery"]} role="alert">
                  <CircleAlert aria-hidden="true" />
                  <span>
                    <b>{props.describeModel(member.target)}</b>{" "}
                    {gt`is unavailable. Your saved selection is retained. Choose a replacement.`}
                  </span>
                </div>
              )}
              <details
                className={styles["forum-instructions"]}
                open={member.instructions.length > 0 ? true : undefined}
              >
                <summary>
                  <FileText aria-hidden="true" />
                  <span>{gt`Instructions`}</span>
                  <ChevronRight aria-hidden="true" />
                </summary>
                <textarea
                  rows={2}
                  disabled={busy}
                  aria-label={gt`Member instructions`}
                  placeholder={gt`Optional focus for this member`}
                  value={member.instructions}
                  onChange={(event) =>
                    updateMember(member.id, { ...member, instructions: event.target.value })
                  }
                />
              </details>
            </div>
          );
        })}

        <button
          type="button"
          disabled={busy || count >= MAX_FORUM_MEMBERS}
          onClick={() =>
            patch({
              helpers: [
                ...draft.helpers,
                {
                  id: randomUUID(),
                  role: gt`Member ${{ number: count + 1 }}`,
                  instructions: "",
                  target: draft.chair,
                },
              ],
            })
          }
        >
          <Plus aria-hidden="true" />
          {gt`Add member`}
        </button>
      </div>

      <div className={styles["team-card"] + " " + styles["forum-group"]}>
        <div className={styles["forum-row"]}>
          <div className={styles["forum-role-meta"]}>
            <div className={styles["team-row"]}>
              <MessagesSquare aria-hidden="true" className={styles["forum-icon"]} />
              <b>{gt`Allow agents to open an All Hands`}</b>
            </div>
            <small>{gt`Requires Save as default. Agents use the saved roster without prompting.`}</small>
          </div>
          <Switch
            size="sm"
            disabled={busy}
            checked={draft.autonomous}
            aria-label={gt`Allow agents to open an All Hands`}
            onCheckedChange={(autonomous) => patch({ autonomous })}
          />
        </div>

        <div className={styles["forum-row"]}>
          <div className={styles["forum-role-meta"]}>
            <div className={styles["team-row"]}>
              <Gauge aria-hidden="true" className={styles["forum-icon"]} />
              <b>{gt`Discussion limit`}</b>
            </div>
            <small>{gt`${{ min: validation.minPosts }} to 64 posts`}</small>
          </div>
          <div className={styles["forum-budget"]}>
            <button
              type="button"
              disabled={
                busy ||
                (validation.parsedPosts !== null && validation.parsedPosts <= validation.minPosts)
              }
              aria-label={gt`Decrease discussion limit`}
              onClick={() => stepPosts(-1)}
            >
              <Minus aria-hidden="true" />
            </button>
            <input
              type="number"
              min={validation.minPosts}
              max={MAX_FORUM_POSTS}
              step={1}
              inputMode="numeric"
              disabled={busy}
              aria-label={gt`Discussion limit`}
              value={draft.maxPostsInput}
              onChange={(event) => patch({ maxPostsInput: event.target.value })}
            />
            <button
              type="button"
              disabled={
                busy ||
                (validation.parsedPosts !== null && validation.parsedPosts >= MAX_FORUM_POSTS)
              }
              aria-label={gt`Increase discussion limit`}
              onClick={() => stepPosts(1)}
            >
              <Plus aria-hidden="true" />
            </button>
            <small>{gt`posts`}</small>
          </div>
        </div>
        {validation.code === "budget-low" && (
          <div className={styles["team-row"]}>
            <small>{gt`Needs at least ${{ min: validation.minPosts }} posts for ${{ count }} members.`}</small>
            <button
              type="button"
              className={styles["team-end"]}
              disabled={busy}
              onClick={() => patch({ maxPostsInput: String(validation.minPosts) })}
            >
              <ArrowUp aria-hidden="true" />
              {gt`Set to ${{ min: validation.minPosts }}`}
            </button>
          </div>
        )}
      </div>

      {!props.canSave && <small>{gt`Saving defaults is unavailable here.`}</small>}
      {props.saveState === "saving" && (
        <small role="status" className={styles["forum-status"]}>
          <Loader2 aria-hidden="true" className={styles["forum-spinner"]} />
          {gt`Saving default…`}
        </small>
      )}
      {props.saveState === "saved" && (
        <small role="status" className={styles["forum-status"]}>
          <Check aria-hidden="true" />
          {gt`Saved as default.`}
        </small>
      )}
      {props.saveState === "error" && (
        <div role="alert" className={styles["forum-recovery"]}>
          <CircleAlert aria-hidden="true" />
          <span>{props.saveError || gt`Could not save default.`}</span>
        </div>
      )}
    </div>
  );
}
