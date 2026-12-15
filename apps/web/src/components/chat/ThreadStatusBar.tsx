import { formatDiffCount } from "@t3tools/client-runtime/diff-count";
import type { ProjectScript, ScopedThreadRef, VcsStatusResult } from "@t3tools/contracts";
import type { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import {
  BotIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  FileDiffIcon,
  GaugeIcon,
  GitBranchIcon,
  ListChecksIcon,
  PlusIcon,
  WrenchIcon,
} from "lucide-react";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { useThreadDiscoveredPorts } from "../../portDiscoveryState";
import { useRightPanelStore } from "../../rightPanelStore";
import type { TaskListPlan } from "../../session-logic";
import { useEnvironment } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import type { DraftId } from "../../composerDraftStore";
import type { EnvironmentOption } from "../BranchToolbar.logic";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { selectChangesCounts } from "../GitActionsControl.logic";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { PopoverTrigger } from "../ui/popover";
import type { ThreadDetailsVisibility } from "./threadDetailsItems";
import { ThreadStatusLimits, type ThreadDetailsUsageInput } from "./ThreadDetailsUsage";

export interface ThreadStatusData {
  gitStatusAtom?: Atom.Atom<AsyncResult.AsyncResult<VcsStatusResult, unknown>> | null;
  pullRequestNumber?: number | undefined;
  onOpenPullRequests?: () => void;
  runningSubagentCount?: number;
  subagentsAvailable?: boolean;
  onOpenSubagents?: () => void;
}

const group =
  "flex min-w-0 items-center gap-1 *:h-9 *:min-w-9 *:cursor-pointer *:items-center *:justify-center *:gap-1.5 *:rounded-md *:px-1.5 *:hover:bg-accent *:active:bg-muted *:focus-visible:outline-2 *:focus-visible:-outline-offset-2 *:focus-visible:outline-ring pointer-coarse:*:h-11 pointer-coarse:*:min-w-11 [&_svg]:size-4.5 [&_svg]:shrink-0";

function ServerStatus({ thread, onShow }: { thread: ScopedThreadRef; onShow: () => void }) {
  const gt = useGT();
  const servers = useThreadDiscoveredPorts(thread);
  if (!servers.length) return null;
  return (
    <button
      type="button"
      data-thread-status-item="servers"
      className="hidden max-w-36 @min-[84rem]/status-bar:inline-flex"
      aria-label={gt`Servers: ${{ count: servers.length }} running`}
      aria-haspopup="dialog"
      onClick={onShow}
    >
      <WrenchIcon aria-hidden />
      <span className="truncate">{gt`${{ count: servers.length }} running`}</span>
    </button>
  );
}

export function ThreadStatusBar(
  props: ThreadStatusData &
    ScopedThreadRef & {
      open: boolean;
      visible: ThreadDetailsVisibility;
      offersGit: boolean;
      availableEnvironments: readonly EnvironmentOption[];
      autoEnvironmentLabel?: string | undefined;
      activeThreadBranchOverride?: string | null;
      activeProjectScripts: readonly ProjectScript[] | undefined;
      draftId?: DraftId;
      onOpenChanges?: () => void;
      usage: ThreadDetailsUsageInput;
      allowLocalCodex: boolean;
      taskList: TaskListPlan | null;
    },
) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const { environmentId, threadId, visible, open, runningSubagentCount = 0 } = props;
  const thread = { environmentId, threadId };
  const showDetails = () =>
    useRightPanelStore.getState().setThreadPanelOpen(thread, "popover", true);
  const environment = useEnvironment(environmentId);
  const machine = props.availableEnvironments.find((env) => env.environmentId === environmentId);
  const label = props.autoEnvironmentLabel ?? machine?.label ?? environment?.label;
  const phase = props.autoEnvironmentLabel ? undefined : environment?.connection.phase;
  const connection =
    phase === "connected"
      ? gt`Connected`
      : phase === "connecting"
        ? gt`Connecting`
        : phase === "reconnecting"
          ? gt`Reconnecting`
          : phase === "available"
            ? gt`Available`
            : phase === "unsupported"
              ? gt`Unsupported`
              : phase === "error"
                ? gt`Connection error`
                : gt`Offline`;
  const { data: status } = useEnvironmentQuery(
    props.offersGit && (visible.branch || visible.changes) ? (props.gitStatusAtom ?? null) : null,
  );
  const branch = status?.isRepo ? (props.activeThreadBranchOverride ?? status.refName) : null;
  const totals = status?.isRepo && visible.changes ? selectChangesCounts(status) : null;
  const context = visible.context ? props.usage.contextWindow : null;
  const percent =
    context && context.maxTokens != null && context.maxTokens > 0 && context.usedPercentage !== null
      ? Math.round(Math.max(0, Math.min(100, context.usedPercentage)))
      : null;
  const steps = visible.tasks ? props.taskList?.steps : null;
  let done = 0;
  let working = 0;
  if (steps) {
    for (const step of steps) {
      if (step.status === "running") working++;
      if (step.status === "completed") done++;
    }
  }
  const detailsLabel = open ? gt`Hide thread details` : gt`Show thread details`;
  return (
    <>
      <div
        data-thread-status-group="left"
        className={`${group} ${visible.usage && props.usage.providerInstanceId ? "@max-md/status-bar:hidden" : ""}`}
      >
        {visible.environment && label ? (
          <Tooltip>
            <TooltipTrigger
              render={<button type="button" />}
              data-thread-status-item="machine"
              className="inline-flex max-w-40"
              aria-haspopup="dialog"
              onClick={showDetails}
            >
              <EnvironmentMachineIcon kind={machine?.machine ?? "server"} className="size-4.5" />
              <span dir="auto" className="truncate">
                {label}
              </span>
              {phase ? (
                <span
                  data-connection-phase={phase}
                  className="size-1.5 shrink-0 rounded-full bg-error-foreground data-[connection-phase=connected]:bg-success-foreground data-[connection-phase=connecting]:bg-warning-foreground data-[connection-phase=reconnecting]:bg-warning-foreground"
                >
                  <span className="sr-only">{connection}</span>
                </span>
              ) : null}
            </TooltipTrigger>
            <TooltipPopup>{phase ? `${label} · ${connection}` : label}</TooltipPopup>
          </Tooltip>
        ) : null}
        {visible.branch && branch ? (
          <Tooltip>
            <TooltipTrigger
              render={<button type="button" />}
              data-thread-status-item="branch"
              className="inline-flex max-w-56"
              onClick={showDetails}
              aria-haspopup="dialog"
            >
              <GitBranchIcon aria-hidden />
              <span dir="auto" className="truncate">
                {branch}
              </span>
            </TooltipTrigger>
            <TooltipPopup>{branch}</TooltipPopup>
          </Tooltip>
        ) : null}
        {totals ? (
          <button
            type="button"
            data-thread-status-item="changes"
            className={
              visible.usage
                ? "hidden shrink-0 @4xl/status-bar:inline-flex"
                : "hidden shrink-0 @2xs/status-bar:inline-flex"
            }
            onClick={props.onOpenChanges ?? showDetails}
            aria-label={gt`Changes: ${{ additions: totals.insertions }} additions, ${{ deletions: totals.deletions }} deletions`}
          >
            <FileDiffIcon aria-hidden />
            <span className="text-success-foreground">+{formatDiffCount(totals.insertions)}</span>
            <span className="text-error-foreground">-{formatDiffCount(totals.deletions)}</span>
          </button>
        ) : null}
        {visible.branch && props.pullRequestNumber != null ? (
          <button
            type="button"
            data-thread-status-item="pr"
            className="hidden shrink-0 @6xl/status-bar:inline-flex"
            onClick={props.onOpenPullRequests ?? showDetails}
            aria-label={gt`Pull request #${{ number: props.pullRequestNumber }}`}
          >
            <PullRequestGlyph.pullRequest aria-hidden />#{props.pullRequestNumber}
          </button>
        ) : null}
        {steps?.length ? (
          <button
            type="button"
            data-thread-status-item="tasks"
            className="hidden max-w-36 @6xl/status-bar:inline-flex"
            aria-haspopup="dialog"
            onClick={showDetails}
          >
            <ListChecksIcon aria-hidden />
            <span className="sr-only">{gt`Tasks`}</span>
            <span className="truncate">
              {working ? gt`${{ count: working }} working` : `${done}/${steps.length}`}
            </span>
          </button>
        ) : null}
        {visible.scripts && props.activeProjectScripts ? (
          <Tooltip>
            <TooltipTrigger
              render={<button type="button" />}
              className="hidden shrink-0 @5xl/status-bar:inline-flex"
              data-thread-status-item="scripts"
              aria-label={gt`Project scripts and actions`}
              aria-haspopup="dialog"
              onClick={showDetails}
            >
              <PlusIcon aria-hidden />
            </TooltipTrigger>
            <TooltipPopup>{gt`Project scripts`}</TooltipPopup>
          </Tooltip>
        ) : null}
      </div>
      <div data-thread-status-group="right" className={`${group} ms-auto shrink-0`}>
        {visible.usage ? (
          <ThreadStatusLimits
            usage={props.usage}
            allowLocalCodex={props.allowLocalCodex}
            onShow={showDetails}
          />
        ) : null}
        {context ? (
          <button
            type="button"
            data-thread-status-item="context"
            className="hidden @3xl/status-bar:inline-flex"
            onClick={showDetails}
            aria-haspopup="dialog"
          >
            <GaugeIcon aria-hidden />
            <span className="sr-only @3xl/status-bar:not-sr-only">
              {gt({ context: "context window row label" })`Context`}
            </span>
            {percent !== null ? (
              <>
                <span
                  data-thread-status-context-meter
                  aria-hidden
                  className="hidden h-1.5 w-8 overflow-hidden rounded-full bg-muted @7xl/status-bar:block"
                >
                  <span className="block h-full bg-primary" style={{ width: `${percent}%` }} />
                </span>
                {percent}%
              </>
            ) : (
              formatContextWindowTokens(context.usedTokens, locale)
            )}
          </button>
        ) : null}
        {!props.draftId &&
        (visible.lineage || visible.sideChats) &&
        (props.subagentsAvailable || runningSubagentCount > 0) ? (
          <button
            type="button"
            data-thread-status-item="agents"
            className="hidden max-w-48 @6xl/status-bar:inline-flex"
            onClick={props.onOpenSubagents ?? showDetails}
          >
            <BotIcon aria-hidden />
            <span className="truncate">
              {runningSubagentCount > 0
                ? gt`Agents: ${{ count: runningSubagentCount }} running`
                : gt`Agents`}
            </span>
          </button>
        ) : null}
        {!props.draftId && visible.servers ? (
          <ServerStatus thread={thread} onShow={showDetails} />
        ) : null}
        <Tooltip>
          <TooltipTrigger
            render={
              <PopoverTrigger
                data-thread-status-details
                className="inline-flex"
                aria-label={detailsLabel}
                aria-expanded={open}
                aria-haspopup="dialog"
              />
            }
          >
            <span className="hidden @7xl/status-bar:inline">{gt`Details`}</span>
            {open ? <ChevronDownIcon aria-hidden /> : <ChevronUpIcon aria-hidden />}
          </TooltipTrigger>
          <TooltipPopup>{detailsLabel}</TooltipPopup>
        </Tooltip>
      </div>
    </>
  );
}
