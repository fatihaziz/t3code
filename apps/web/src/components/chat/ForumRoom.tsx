import {
  type ForumEntry,
  type ModelSelection,
  type OrchestrationV2ConversationMessage,
  type ProviderDriverKind as ProviderDriverKindType,
  isProviderDriverKind,
  type SwarmTeam,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { T, useGT, Var } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowLeftRightIcon,
  ArrowRightIcon,
  ChevronDownIcon,
  CompassIcon,
  CornerUpLeftIcon,
  GavelIcon,
  SendIcon,
  SquareIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import type { ProviderInstanceEntry } from "~/providerInstances";
import { formatShortTimestamp } from "~/timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { getDisplayModelName } from "./providerIconUtils";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

export interface ForumRoomProps {
  readonly messages: readonly OrchestrationV2ConversationMessage[];
  readonly providers: readonly ProviderInstanceEntry[];
  readonly canOperate: boolean;
  readonly onPost: (text: string, replyTo?: number) => Promise<void>;
  readonly onStop: () => Promise<void>;
  readonly onParent?: ((id: ThreadId) => void) | undefined;
  readonly embedded?: boolean | undefined;
}

export interface InlineAllHandsPanelProps {
  readonly messages: readonly OrchestrationV2ConversationMessage[];
  readonly providers: readonly ProviderInstanceEntry[];
  readonly canOperate: boolean;
  readonly defaultExpanded?: boolean | undefined;
  readonly onPost: (text: string, replyTo?: number) => Promise<void>;
  readonly onStop: () => Promise<void>;
}

type ForumMessage = OrchestrationV2ConversationMessage & {
  readonly forum: ForumEntry;
};

type ModelPresentation = {
  readonly label: string;
  readonly identity: string;
  readonly effortLabel: string | null;
  readonly driverKind: ProviderDriverKindType | null;
  readonly providerDisplayName: string;
  readonly accentColor: string | undefined;
  readonly acpRegistryAgentId: string | undefined;
  readonly acpRegistryIconUrl: string | undefined;
};

const EFFORT_OPTION_IDS = new Set([
  "effort",
  "thinking",
  "reasoning",
  "reasoning_effort",
  "thought_level",
]);

function isForumMessage(message: OrchestrationV2ConversationMessage): message is ForumMessage {
  return message.forum !== undefined;
}

function isReplyableForumKind(kind: ForumEntry["kind"]): boolean {
  return kind === "finding" || kind === "challenge" || kind === "reply" || kind === "advice";
}

function formatEffortOption(selection: ModelSelection): string | null {
  const options = selection.options;
  if (!options || options.length === 0) return null;
  const preferred = options.find((option) => EFFORT_OPTION_IDS.has(option.id.toLowerCase()));
  if (!preferred) return null;
  const value = String(preferred.value).trim();
  return value.length > 0 ? value : null;
}

function formatModelSlugFallback(model: string): string {
  const trimmed = model.trim();
  const tail = trimmed.includes("/") ? (trimmed.split("/").pop() ?? trimmed) : trimmed;
  return tail || trimmed;
}

function inferFallbackDriverKind(instanceId: string): ProviderDriverKindType | null {
  const raw = instanceId.split(":")[0]?.trim() || instanceId;
  return isProviderDriverKind(raw) ? raw : null;
}

function ParticipantProviderIcon(props: { readonly presentation: ModelPresentation }) {
  const { presentation } = props;
  if (presentation.driverKind === null) {
    return (
      <span
        aria-hidden
        className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-sm bg-muted text-4xs font-semibold leading-none text-foreground"
      >
        {authorInitial(presentation.providerDisplayName)}
      </span>
    );
  }
  return (
    <ProviderInstanceIcon
      driverKind={presentation.driverKind}
      displayName={presentation.providerDisplayName}
      accentColor={presentation.accentColor}
      acpRegistryAgentId={presentation.acpRegistryAgentId}
      acpRegistryIconUrl={presentation.acpRegistryIconUrl}
      size="compact"
      className="z-auto"
      iconClassName="size-3.5"
    />
  );
}

function resolveModelPresentation(
  selection: ModelSelection,
  entriesById: ReadonlyMap<string, ProviderInstanceEntry>,
): ModelPresentation {
  const entry = entriesById.get(selection.instanceId);
  const option = entry?.models.find(
    (candidate) =>
      candidate.slug === selection.model || candidate.aliases?.includes(selection.model) === true,
  );
  const label = option
    ? getDisplayModelName(option, { preferShortName: true })
    : formatModelSlugFallback(selection.model);
  return {
    label,
    identity: `${selection.instanceId}/${selection.model}`,
    effortLabel: formatEffortOption(selection),
    driverKind: entry?.driverKind ?? inferFallbackDriverKind(selection.instanceId),
    providerDisplayName: entry?.displayName ?? selection.instanceId,
    accentColor: entry?.accentColor,
    acpRegistryAgentId: entry?.acpRegistryAgentId,
    acpRegistryIconUrl: entry?.acpRegistryIconUrl,
  };
}

function authorInitial(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return "?";
  const match = trimmed.match(/[A-Za-z0-9]/);
  return (match?.[0] ?? trimmed[0] ?? "?").toUpperCase();
}

function ModelToken(props: {
  readonly presentation: ModelPresentation;
  readonly roleText?: string | undefined;
  readonly roleBadge?: "chair" | "evaluator" | undefined;
  readonly comma?: boolean | undefined;
}) {
  const gt = useGT();
  const { presentation, roleText, roleBadge, comma } = props;
  const tooltipDetails = [
    roleText ??
      (roleBadge === "chair"
        ? gt({ context: "All Hands participant role" })`Chair`
        : roleBadge === "evaluator"
          ? gt({ context: "All Hands participant role" })`Evaluator`
          : gt({ context: "All Hands participant role" })`Member`),
    presentation.identity,
    presentation.effortLabel ? gt`effort: ${{ effort: presentation.effortLabel }}` : null,
  ].filter((item): item is string => item !== null && item.length > 0);

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            tabIndex={0}
            className="inline-flex max-w-full items-center gap-1 rounded-sm align-middle focus-visible:outline-2 focus-visible:outline-ring"
          >
            <ParticipantProviderIcon presentation={presentation} />
            <span className="truncate font-medium text-foreground">{presentation.label}</span>
            {roleBadge === "chair" ? (
              <Badge size="sm" variant="outline">
                <T>Chair</T>
              </Badge>
            ) : roleBadge === "evaluator" ? (
              <Badge size="sm" variant="info">
                <T>Evaluator</T>
              </Badge>
            ) : roleText ? (
              <span className="text-2xs text-muted-foreground">{roleText}</span>
            ) : null}
            {comma ? (
              <span aria-hidden className="text-muted-foreground">
                ,
              </span>
            ) : null}
          </span>
        }
      />
      <TooltipPopup>
        <div className="flex flex-col gap-0.5 text-xs">
          {tooltipDetails.map((detail, index) => (
            <span
              key={detail}
              className={index === 0 ? "font-medium" : "font-mono text-2xs text-muted-foreground"}
            >
              {detail}
            </span>
          ))}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

function DecisionEvaluatorToken(props: { readonly comma?: boolean | undefined }) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            tabIndex={0}
            className="inline-flex items-center gap-1 rounded-sm align-middle focus-visible:outline-2 focus-visible:outline-ring"
          >
            <CompassIcon aria-hidden className="size-3.5 shrink-0 text-info" />
            <span className="font-medium text-foreground">{gt`Gemini Decision 2`}</span>
            <Badge size="sm" variant="info">
              <T>Evaluator</T>
            </Badge>
            {props.comma ? (
              <span aria-hidden className="text-muted-foreground">
                ,
              </span>
            ) : null}
          </span>
        }
      />
      <TooltipPopup>
        <div className="flex flex-col gap-0.5 text-xs">
          <span className="font-medium">
            {gt({ context: "All Hands participant role" })`Evaluator`}
          </span>
          <span className="text-2xs text-muted-foreground">
            {gt`Advisory only. Receives anonymous counts, not the transcript.`}
          </span>
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

function ContextHandoffSeparator(props: {
  readonly roster: SwarmTeam;
  readonly entriesById: ReadonlyMap<string, ProviderInstanceEntry>;
}) {
  const gt = useGT();
  const { roster, entriesById } = props;
  const forumConfig = roster.forum;
  if (!forumConfig) return null;

  const memberItems = roster.helpers.flatMap((helper) =>
    helper.target
      ? [
          {
            key: helper.id,
            role: helper.role,
            presentation: resolveModelPresentation(helper.target, entriesById),
          },
        ]
      : [],
  );
  const chairPresentation = resolveModelPresentation(forumConfig.chair, entriesById);
  const evaluatorPresentation =
    forumConfig.evaluator === "decision"
      ? null
      : resolveModelPresentation(forumConfig.evaluator, entriesById);

  return (
    <div
      className="my-4 flex items-center gap-3"
      data-slot="all-hands-handoff"
      aria-label={gt`Context handoff`}
    >
      <span aria-hidden className="h-px min-w-3 flex-1 bg-border/70" />
      <div className="flex min-w-0 max-w-xl flex-col items-center gap-1.5 text-center">
        <div className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <ArrowLeftRightIcon aria-hidden className="size-3.5 shrink-0" />
          <span>
            <T>Context handoff</T>
          </span>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 text-xs leading-relaxed">
          {memberItems.map((item) => (
            <ModelToken
              key={item.key}
              presentation={item.presentation}
              roleText={item.role}
              comma
            />
          ))}
          {evaluatorPresentation ? (
            <ModelToken presentation={evaluatorPresentation} roleBadge="evaluator" />
          ) : (
            <DecisionEvaluatorToken />
          )}
          <ArrowRightIcon aria-hidden className="mx-0.5 size-3 shrink-0 text-muted-foreground" />
          <ModelToken presentation={chairPresentation} roleBadge="chair" />
        </div>
      </div>
      <span aria-hidden className="h-px min-w-3 flex-1 bg-border/70" />
    </div>
  );
}

function TeamDetailsDrawer(props: {
  readonly roster: SwarmTeam;
  readonly entriesById: ReadonlyMap<string, ProviderInstanceEntry>;
}) {
  const gt = useGT();
  const { roster, entriesById } = props;
  const forumConfig = roster.forum;
  if (!forumConfig) return null;

  const chair = resolveModelPresentation(forumConfig.chair, entriesById);
  const evaluator =
    forumConfig.evaluator === "decision"
      ? null
      : resolveModelPresentation(forumConfig.evaluator, entriesById);

  return (
    <div
      className="shrink-0 border-b border-border/70 bg-muted/30 px-4 py-2.5"
      data-slot="all-hands-team-details"
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
          <span className="font-medium text-foreground">
            <T>All Hands team</T>
          </span>
          <span className="tabular-nums">
            <T>
              Limit: <Var>{forumConfig.maxPosts}</Var> posts (last slot reserved for chair)
            </T>
          </span>
        </div>
        <div className="divide-y divide-border/60 rounded-lg border border-border/70 bg-card/80">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <Badge size="sm" variant="outline">
                <T>Chair</T>
              </Badge>
              <ParticipantProviderIcon presentation={chair} />
              <span className="truncate font-medium text-foreground">{chair.label}</span>
              <span className="hidden truncate font-mono text-2xs text-muted-foreground sm:inline">
                {chair.identity}
              </span>
            </div>
            <span className="text-2xs text-muted-foreground">
              {chair.effortLabel
                ? gt`Effort: ${{ effort: chair.effortLabel }}`
                : gt`Default effort`}
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <Badge size="sm" variant="info">
                <T>Evaluator</T>
              </Badge>
              {evaluator ? (
                <>
                  <ParticipantProviderIcon presentation={evaluator} />
                  <span className="truncate font-medium text-foreground">{evaluator.label}</span>
                  <span className="hidden truncate font-mono text-2xs text-muted-foreground sm:inline">
                    {evaluator.identity}
                  </span>
                </>
              ) : (
                <>
                  <CompassIcon aria-hidden className="size-3.5 shrink-0 text-info" />
                  <span className="font-medium text-foreground">{gt`Gemini Decision 2`}</span>
                </>
              )}
            </div>
            <span className="text-2xs text-muted-foreground">
              {evaluator?.effortLabel
                ? gt`Effort: ${{ effort: evaluator.effortLabel }}`
                : gt`Anonymous counts only`}
            </span>
          </div>

          {roster.helpers.map((helper) => {
            const member = helper.target
              ? resolveModelPresentation(helper.target, entriesById)
              : null;
            return (
              <div
                key={helper.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Badge size="sm" variant="secondary">
                    {helper.role}
                  </Badge>
                  {member ? (
                    <>
                      <ParticipantProviderIcon presentation={member} />
                      <span className="truncate font-medium text-foreground">{member.label}</span>
                      <span className="hidden truncate font-mono text-2xs text-muted-foreground sm:inline">
                        {member.identity}
                      </span>
                    </>
                  ) : null}
                </div>
                <span className="text-2xs text-muted-foreground">
                  {member?.effortLabel
                    ? gt`Effort: ${{ effort: member.effortLabel }}`
                    : gt`Default effort`}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function ForumRoom(props: ForumRoomProps) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [teamOpen, setTeamOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [replyTo, setReplyTo] = useState<number>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const composer = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const messages = props.messages
    .filter(isForumMessage)
    .sort((a, b) => a.forum.sequence - b.forum.sequence);
  const first = messages.find((m) => m.forum.kind === "open");
  const roster = first?.forum.roster;
  const last = messages.at(-1)?.forum.kind;
  const closed = last === "verdict" || last === "stop";
  const limit = roster?.forum?.maxPosts;
  const used = messages.filter(
    (m) => isReplyableForumKind(m.forum.kind) || m.forum.kind === "verdict",
  ).length;
  const spent = messages.reduce((n, m) => n + (m.forum.wakes?.length ?? 0), 0);
  const reserved = limit !== undefined && used >= limit - 1;
  const canPost = props.canOperate && !closed && !reserved && !pending && !!first;
  const entriesById = new Map(props.providers.map((entry) => [entry.instanceId, entry]));
  const status =
    last === "verdict"
      ? gt`Decided`
      : last === "stop"
        ? gt`Stopped`
        : last === "failure"
          ? gt`Needs attention`
          : !first
            ? gt`Loading discussion…`
            : limit !== undefined && spent >= limit
              ? gt`Final wake`
              : gt`Discussing`;

  async function send(stop = false) {
    if (!props.canOperate || closed || pending || (!stop && (!canPost || !draft.trim()))) return;
    setPending(true);
    setError("");
    try {
      if (stop) await props.onStop();
      else {
        await props.onPost(draft.trim(), replyTo);
        setDraft("");
        setReplyTo(undefined);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Could not update All Hands. Try again.`);
    }
    setPending(false);
  }

  const showHeader = !props.embedded || Boolean(roster) || (props.canOperate && !closed);

  return (
    <section
      className={cn("flex min-h-0 flex-col", props.embedded ? "w-full" : "flex-1")}
      aria-label={gt`All Hands discussion`}
    >
      {showHeader ? (
        <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-2 text-xs">
          {!props.embedded ? (
            <>
              <span className="flex items-center gap-2 font-medium" role="status">
                <span
                  className={cn(
                    "size-2 rounded-full",
                    closed
                      ? "bg-muted-foreground"
                      : last === "failure"
                        ? "bg-warning"
                        : "bg-success",
                  )}
                />
                {status}
              </span>
              {limit !== undefined && (
                <span className="tabular-nums text-muted-foreground">{gt`${{ used }} / ${{ limit }} posts`}</span>
              )}
            </>
          ) : null}
          <div className="ml-auto flex items-center gap-1">
            {roster && (
              <Button
                size="sm"
                variant="ghost"
                aria-expanded={teamOpen}
                onClick={() => setTeamOpen(!teamOpen)}
              >
                <UsersIcon />
                <T>Team</T>
              </Button>
            )}
            {first && props.onParent && !props.embedded && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => props.onParent?.(first.forum.author)}
              >
                <ArrowLeftIcon />
                <T>Parent task</T>
              </Button>
            )}
            {props.canOperate && !closed && (
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => void send(true)}
              >
                <SquareIcon />
                <T>Stop</T>
              </Button>
            )}
          </div>
        </header>
      ) : null}
      {teamOpen && roster && <TeamDetailsDrawer roster={roster} entriesById={entriesById} />}
      <div
        className={cn(
          "min-h-0 overflow-y-auto scrollbar-gutter-both px-4",
          props.embedded ? "max-h-80" : "flex-1",
        )}
        role="log"
        aria-live="polite"
      >
        {messages.length === 0 ? (
          props.embedded ? (
            <p
              data-slot="forum-loading-state"
              className="mx-auto w-full max-w-3xl py-2.5 text-xs text-muted-foreground"
            >
              {gt`Loading discussion…`}
            </p>
          ) : null
        ) : (
          <div className="mx-auto w-full max-w-3xl py-4">
            {roster && <ContextHandoffSeparator roster={roster} entriesById={entriesById} />}
            {messages.map(({ id: messageId, forum, text, createdAt }) => {
              const final = forum.kind === "verdict";
              const iso = DateTime.formatIso(createdAt);
              const split = text.startsWith("#" + forum.sequence + " · ")
                ? text.indexOf("\n\n")
                : -1;
              const label =
                forum.kind === "open"
                  ? gt`Task`
                  : forum.kind === "failure"
                    ? gt`Needs attention`
                    : split === -1
                      ? ""
                      : text.slice(0, split);
              return (
                <article
                  id={id + forum.sequence}
                  key={messageId}
                  tabIndex={-1}
                  className={cn(
                    "mb-2 rounded-xl px-3 py-3 text-sm focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    forum.kind === "open" && "bg-muted/50",
                    forum.kind === "failure" && "bg-warning-surface",
                    final && "border border-success/40 bg-card",
                  )}
                >
                  <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    {final && <GavelIcon className="size-4 text-success" />}
                    <strong className="min-w-0 font-medium wrap-anywhere text-foreground">
                      {label}
                    </strong>
                    <time dateTime={iso}>{formatShortTimestamp(iso, timestampFormat)}</time>
                    {forum.replyTo !== undefined && !final && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => document.getElementById(id + forum.replyTo)?.focus()}
                      >
                        <CornerUpLeftIcon />
                        {gt`Go to #${{ sequence: forum.replyTo }}`}
                      </Button>
                    )}
                    {canPost && isReplyableForumKind(forum.kind) && (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={gt`Reply to message #${{ sequence: forum.sequence }}`}
                        onClick={() => {
                          setReplyTo(forum.sequence);
                          composer.current?.focus();
                        }}
                      >
                        <CornerUpLeftIcon />
                        <T>Reply</T>
                      </Button>
                    )}
                  </div>
                  <div className="whitespace-pre-wrap wrap-anywhere leading-relaxed">
                    {split === -1 ? text : text.slice(split + 2)}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
      <footer className="border-t px-4 py-3 text-xs text-muted-foreground">
        <div className="mx-auto max-w-3xl">
          {error && (
            <div role="alert" className="mb-2 text-error">
              {error}
            </div>
          )}
          {closed ? (
            last === "verdict" ? (
              gt`Chair decision recorded.`
            ) : (
              gt`Stopped without a verdict.`
            )
          ) : !props.canOperate ? (
            gt`Read-only discussion.`
          ) : reserved ? (
            gt`Last post reserved for the chair.`
          ) : (
            <>
              {replyTo !== undefined && (
                <Button size="sm" variant="ghost" onClick={() => setReplyTo(undefined)}>
                  <XIcon />
                  {gt`Replying to #${{ sequence: replyTo }}`}
                </Button>
              )}
              <div className="flex items-end gap-2">
                <Textarea
                  ref={composer}
                  aria-label={gt`Reply to All Hands`}
                  placeholder={gt`Share evidence or ask a question…`}
                  disabled={!canPost}
                  rows={2}
                  maxLength={6000}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (
                      e.key === "Enter" &&
                      !e.nativeEvent.isComposing &&
                      (e.metaKey || e.ctrlKey)
                    ) {
                      e.preventDefault();
                      void send();
                    }
                  }}
                />
                <Button disabled={!canPost || !draft.trim()} onClick={() => void send()}>
                  <SendIcon />
                  <T>Post</T>
                </Button>
              </div>
            </>
          )}
        </div>
      </footer>
    </section>
  );
}

/**
 * Keeps an All Hands discussion inside its originating thread with an inline
 * context-handoff header row matching cross-provider handoffs.
 */
export function InlineAllHandsPanel(props: InlineAllHandsPanelProps) {
  const gt = useGT();
  const messages = props.messages
    .filter(isForumMessage)
    .sort((a, b) => a.forum.sequence - b.forum.sequence);
  const first = messages.find((m) => m.forum.kind === "open");
  const roster = first?.forum.roster;
  const forumConfig = roster?.forum;
  const last = messages.at(-1)?.forum.kind;
  const closed = last === "verdict" || last === "stop";
  const [userExpanded, setUserExpanded] = useState<boolean | undefined>(undefined);
  const expanded = userExpanded ?? props.defaultExpanded ?? !closed;
  const entriesById = new Map(props.providers.map((entry) => [entry.instanceId, entry]));
  const members =
    roster?.helpers.flatMap((helper) =>
      helper.target
        ? [
            {
              key: helper.id,
              role: helper.role,
              presentation: resolveModelPresentation(helper.target, entriesById),
            },
          ]
        : [],
    ) ?? [];
  const chair = forumConfig ? resolveModelPresentation(forumConfig.chair, entriesById) : null;
  const used = messages.filter(
    (m) => isReplyableForumKind(m.forum.kind) || m.forum.kind === "verdict",
  ).length;
  const limit = forumConfig?.maxPosts;
  const handoffLabel = !first ? gt`Context handoff pending` : gt`All Hands`;
  const statusLabel =
    last === "verdict"
      ? gt`Decided`
      : last === "stop"
        ? gt`Stopped`
        : last === "failure"
          ? gt`Needs attention`
          : !first
            ? gt`Pending`
            : gt`Discussing`;

  return (
    <div
      data-slot="inline-all-hands"
      className="chat-content-lane mx-auto w-full max-w-3xl px-3 pb-2"
    >
      <div className="overflow-hidden rounded-xl border border-border/70 bg-card/85">
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={expanded ? gt`Collapse All Hands` : gt`Expand All Hands`}
          onClick={() => setUserExpanded(!expanded)}
          className="flex w-full min-w-0 cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5 text-left text-xs outline-none hover:bg-muted/35 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1">
            <ArrowLeftRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="shrink-0 font-medium text-foreground/90">{handoffLabel}</span>
            {members.length > 0 && chair ? (
              <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 text-muted-foreground">
                <ParticipantProviderIcon presentation={members[0]!.presentation} />
                <span className="max-w-32 truncate">{members[0]!.presentation.label}</span>
                {members.length > 1 ? (
                  <span className="tabular-nums text-2xs">+{members.length - 1}</span>
                ) : null}
                <ArrowRightIcon aria-hidden className="size-3 shrink-0" />
                <ParticipantProviderIcon presentation={chair} />
                <span className="max-w-32 truncate font-medium text-foreground">{chair.label}</span>
              </span>
            ) : null}
          </span>

          <span className="inline-flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
            <span
              className={cn(
                "size-1.5 rounded-full",
                closed
                  ? "bg-muted-foreground"
                  : last === "failure"
                    ? "bg-warning"
                    : !first
                      ? "bg-primary"
                      : "bg-success",
              )}
            />
            <span>{statusLabel}</span>
            {limit !== undefined ? (
              <span className="tabular-nums">{gt`${{ used }}/${{ limit }}`}</span>
            ) : null}
          </span>

          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
              !expanded && "-rotate-90",
            )}
          />
        </button>

        {expanded ? (
          <div className="border-t border-border/60 bg-background/60">
            <ForumRoom
              embedded
              messages={props.messages}
              providers={props.providers}
              canOperate={props.canOperate}
              onPost={props.onPost}
              onStop={props.onStop}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
