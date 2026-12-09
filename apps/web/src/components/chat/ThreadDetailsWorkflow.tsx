import type {
  ThreadWorkflowAcceptanceCheck,
  ThreadWorkflowCoreStage,
  ThreadWorkflowStage,
  ThreadWorkflowState,
  ThreadWorkflowSummary,
  TokenSaverAccountingSummary,
} from "@t3tools/contracts";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  CircleDashedIcon,
  CircleDotIcon,
  ClipboardListIcon,
  CompassIcon,
  FileCheck2Icon,
  HammerIcon,
  Loader2Icon,
  Minimize2Icon,
  OctagonAlertIcon,
  PauseCircleIcon,
  RotateCcwIcon,
  SearchIcon,
  ShieldCheckIcon,
  TrendingDownIcon,
  UserIcon,
  UsersIcon,
  XCircleIcon,
  ZapIcon,
} from "lucide-react";
import { useState, type ComponentType } from "react";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  formatTokenSavingsAmount,
  resolveTokenSaverDisplay,
  resolveWorkflowDisplayState,
  type TokenSaverDisplayState,
  type WorkflowStageStepVisual,
} from "./ThreadDetailsWorkflow.logic";

export interface ThreadDetailsWorkflowProps {
  readonly workflowState?: ThreadWorkflowState | null;
  readonly workflowSummary?: ThreadWorkflowSummary | null;
  readonly tokenSaver?: TokenSaverAccountingSummary | null;
  readonly tokenSaverPending?: boolean;
  readonly tokenSaverError?: string | null;
  readonly compact: boolean;
  readonly defaultExpanded?: boolean;
}

const STAGE_META: Record<
  ThreadWorkflowStage,
  {
    readonly badgeVariant: "info" | "warning" | "success" | "error" | "secondary";
    readonly Icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  }
> = {
  FRAME: { badgeVariant: "secondary", Icon: CompassIcon },
  EXPLORE: { badgeVariant: "info", Icon: SearchIcon },
  BUILD: { badgeVariant: "info", Icon: HammerIcon },
  PROVE: { badgeVariant: "warning", Icon: ShieldCheckIcon },
  BLOCKED: { badgeVariant: "error", Icon: OctagonAlertIcon },
  DONE: { badgeVariant: "success", Icon: CheckCircle2Icon },
};

const CORE_STAGE_LABEL: Record<ThreadWorkflowCoreStage, string> = {
  FRAME: "FRAME",
  EXPLORE: "EXPLORE",
  BUILD: "BUILD",
  PROVE: "PROVE",
};

const CHECK_STATUS_LABEL: Record<ThreadWorkflowAcceptanceCheck["status"], string | Msg> = {
  pending: msg({ context: "workflow acceptance check status: not yet verified" })`Open`,
  passed: msg({ context: "workflow acceptance check status: verified passing" })`Passed`,
  failed: msg({ context: "workflow acceptance check status: verified failing" })`Failed`,
};

function stepBarClass(visual: WorkflowStageStepVisual): string {
  switch (visual) {
    case "completed":
      return "bg-success/75";
    case "current":
      return "bg-primary";
    case "blocked":
      return "bg-destructive";
    case "skipped":
      return "bg-border/50";
    case "upcoming":
      return "bg-muted-foreground/20";
  }
}

function TokenSaverPill({
  display,
  locale,
}: {
  readonly display: TokenSaverDisplayState;
  readonly locale: string | undefined;
}) {
  const gt = useGT();

  if (display.kind === "empty") {
    return null;
  }

  if (display.kind === "loading") {
    return (
      <span
        data-token-saver-state="loading"
        className="inline-flex items-center gap-1 text-2xs text-muted-foreground"
      >
        <Loader2Icon aria-hidden className="size-3 shrink-0 animate-spin" />
        <span>{gt`Checking…`}</span>
      </span>
    );
  }

  if (display.kind === "unavailable") {
    const tooltip = display.reason
      ? gt`TokenSaver unavailable: ${{ reason: display.reason }}`
      : gt`TokenSaver helper is unavailable`;
    return (
      <SharedTooltipTrigger
        render={
          <span
            tabIndex={0}
            data-token-saver-state="unavailable"
            className="inline-flex min-w-0 items-center"
          />
        }
        label={tooltip}
        side="left"
      >
        <Badge variant="warning" size="sm">
          <AlertTriangleIcon aria-hidden className="size-3 shrink-0" />
          <span>{gt`Unavailable`}</span>
        </Badge>
      </SharedTooltipTrigger>
    );
  }

  if (display.kind === "zero") {
    const tooltip = gt`Measured net savings: 0 tokens (helper active)`;
    return (
      <SharedTooltipTrigger
        render={
          <span
            tabIndex={0}
            data-token-saver-state="measured-zero"
            className="inline-flex min-w-0 items-center"
          />
        }
        label={tooltip}
        side="left"
      >
        <Badge variant="secondary" size="sm">
          <CheckCircle2Icon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          <span className="tabular-nums">{gt`0 saved`}</span>
        </Badge>
      </SharedTooltipTrigger>
    );
  }

  const formatted = formatTokenSavingsAmount(display.netSavedTokens, locale);
  if (display.kind === "saved") {
    const gross = formatTokenSavingsAmount(display.accounting.grossSavedTokens, locale);
    const retrieved = formatTokenSavingsAmount(display.accounting.retrievedTokens, locale);
    const tooltip = gt`Estimated net savings: ${{ net: formatted }} tokens (${{ gross }} gross, ${{ retrieved }} retrieved)`;
    return (
      <SharedTooltipTrigger
        render={
          <span
            tabIndex={0}
            data-token-saver-state="saved"
            className="inline-flex min-w-0 items-center"
          />
        }
        label={tooltip}
        side="left"
      >
        <Badge variant="success" size="sm">
          <Minimize2Icon aria-hidden className="size-3 shrink-0" />
          <span className="tabular-nums">{gt`${{ amount: formatted }} saved`}</span>
        </Badge>
      </SharedTooltipTrigger>
    );
  }

  const tooltip = gt`Estimated net savings: ${{ net: formatted }} tokens`;
  return (
    <SharedTooltipTrigger
      render={
        <span
          tabIndex={0}
          data-token-saver-state="negative"
          className="inline-flex min-w-0 items-center"
        />
      }
      label={tooltip}
      side="left"
    >
      <Badge variant="warning" size="sm">
        <TrendingDownIcon aria-hidden className="size-3 shrink-0" />
        <span className="tabular-nums">{gt`${{ amount: formatted }} net`}</span>
      </Badge>
    </SharedTooltipTrigger>
  );
}

function AcceptanceCheckCard({
  check,
  highlighted,
}: {
  readonly check: ThreadWorkflowAcceptanceCheck;
  readonly highlighted: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const StatusIcon =
    check.status === "passed"
      ? CheckCircle2Icon
      : check.status === "failed"
        ? XCircleIcon
        : CircleDotIcon;
  const statusTone =
    check.status === "passed"
      ? "text-success"
      : check.status === "failed"
        ? "text-destructive"
        : "text-primary";

  return (
    <li
      data-workflow-acceptance-check={check.id}
      data-workflow-check-highlighted={highlighted ? "true" : undefined}
      className={cn(
        "flex flex-col gap-1.5 rounded-lg border px-2.5 py-2 text-xs",
        highlighted
          ? "border-border/80 bg-black/[0.025] dark:bg-white/[0.04]"
          : "border-border/50 bg-transparent",
      )}
    >
      <div className="flex min-w-0 items-start gap-2">
        <StatusIcon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0", statusTone)} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-2xs font-medium text-muted-foreground">
              {highlighted ? gt`Open acceptance check` : m(CHECK_STATUS_LABEL[check.status])}
            </span>
            <span className="text-3xs font-mono text-muted-foreground/70">{check.id}</span>
          </div>
          <p className="mt-0.5 wrap-anywhere text-foreground/90">{check.description}</p>
        </div>
      </div>

      <div className="flex flex-col gap-1 border-t border-border/45 pt-1.5 text-2xs">
        <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
          <UserIcon aria-hidden className="size-3 shrink-0" />
          <span className="shrink-0">{gt`Owner`}</span>
          <span
            data-workflow-check-owner
            className="min-w-0 flex-1 truncate text-right font-medium text-foreground/85"
          >
            {check.owner ?? gt`Unassigned`}
          </span>
        </div>
        <div className="flex min-w-0 items-start gap-1.5 text-muted-foreground">
          <FileCheck2Icon aria-hidden className="mt-0.5 size-3 shrink-0" />
          <span className="shrink-0">{gt`Evidence`}</span>
          <span
            data-workflow-check-evidence
            className={cn(
              "min-w-0 flex-1 text-right wrap-anywhere",
              check.evidence ? "text-foreground/85" : "text-muted-foreground/65 italic",
            )}
          >
            {check.evidence ?? gt`No evidence recorded yet`}
          </span>
        </div>
      </div>
    </li>
  );
}

/**
 * Thread workflow status and TokenSaver v1 accounting surface.
 * Renders cleanly with a calm first-use fallback when an existing thread has no workflow state yet.
 */
export function ThreadDetailsWorkflow({
  workflowState,
  workflowSummary,
  tokenSaver,
  tokenSaverPending = false,
  tokenSaverError = null,
  compact,
  defaultExpanded = false,
}: ThreadDetailsWorkflowProps) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const [expanded, setExpanded] = useState(defaultExpanded);

  const workflow = resolveWorkflowDisplayState(workflowState, workflowSummary);
  const savings = resolveTokenSaverDisplay({
    accounting: tokenSaver,
    isPending: tokenSaverPending,
    error: tokenSaverError,
  });

  // Existing threads without workflow state acquire workflow on first use.
  if (workflow === null) {
    return (
      <ThreadDetailsSection
        headingId="thread-details-workflow-heading"
        title={gt`Workflow`}
        showHeading={!compact}
        data-thread-details-workflow-section
        data-workflow-state="uninitialized"
        data-thread-details-compact-rows={compact ? "" : undefined}
      >
        <div className="flex flex-col gap-1.5 px-2.5 text-xs">
          <div className="flex min-h-6 min-w-0 items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
              <CircleDashedIcon aria-hidden className="size-3.5 shrink-0 opacity-75" />
              <span className="truncate">{gt`Starts on first phase`}</span>
            </span>
            <TokenSaverPill display={savings} locale={locale} />
          </div>
        </div>
      </ThreadDetailsSection>
    );
  }

  const stageMeta = STAGE_META[workflow.stage];
  const StageIcon = stageMeta.Icon;

  const openCheck = workflow.openCheck;
  const remainingChecks = workflow.acceptanceChecks.filter(
    (check) => openCheck === null || check.id !== openCheck.id,
  );
  const workerSummaryText =
    workflow.workerCounts.total === 0
      ? gt`0 workers`
      : workflow.workerCounts.blocked > 0
        ? gt`${{ active: workflow.workerCounts.active }} active · ${{ completed: workflow.workerCounts.completed }} done · ${{ blocked: workflow.workerCounts.blocked }} blocked`
        : gt`${{ active: workflow.workerCounts.active }} active · ${{ completed: workflow.workerCounts.completed }} done`;

  const expandButton = (
    <Button
      variant="ghost-muted"
      size="micro"
      aria-expanded={expanded}
      aria-label={expanded ? gt`Collapse workflow details` : gt`Expand workflow details`}
      onClick={() => setExpanded((value) => !value)}
    >
      <span className="text-2xs tabular-nums text-muted-foreground">
        {workflow.passedCheckCount}/{workflow.totalCheckCount}
      </span>
      <ChevronDownIcon
        aria-hidden
        className={cn(
          "size-3 shrink-0 transition-transform duration-150",
          !expanded && "-rotate-90",
        )}
      />
    </Button>
  );

  return (
    <ThreadDetailsSection
      headingId="thread-details-workflow-heading"
      title={gt`Workflow`}
      showHeading={!compact}
      actions={compact ? undefined : expandButton}
      data-thread-details-workflow-section
      data-workflow-stage={workflow.stage}
      data-thread-details-compact-rows={compact ? "" : undefined}
    >
      <div className="flex flex-col gap-2 px-2.5 text-xs">
        {/* Top status row: stage badge, auto state, repair round, and compact expand control */}
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Badge
              variant={stageMeta.badgeVariant}
              size="sm"
              data-workflow-stage-badge={workflow.stage}
            >
              <StageIcon aria-hidden className="size-3 shrink-0" />
              <span>{workflow.stage}</span>
            </Badge>

            <Badge
              variant={workflow.auto ? "secondary" : "outline"}
              size="sm"
              data-workflow-auto-badge={workflow.auto ? "on" : "off"}
            >
              {workflow.auto ? (
                <ZapIcon aria-hidden className="size-3 shrink-0 text-primary" />
              ) : (
                <PauseCircleIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
              )}
              <span>{workflow.auto ? gt`Auto on` : gt`Auto off`}</span>
            </Badge>

            <Badge
              variant={workflow.repairRound > 0 ? "warning" : "outline"}
              size="sm"
              data-workflow-repair-round={workflow.repairRound}
            >
              <RotateCcwIcon aria-hidden className="size-3 shrink-0" />
              <span className="tabular-nums">{gt`Round ${{ round: workflow.repairRound }}`}</span>
            </Badge>
          </div>

          {compact ? expandButton : null}
        </div>

        {/* Visual 4-stage progress rail (FRAME -> EXPLORE -> BUILD -> PROVE) */}
        {!compact ? (
          <div
            aria-label={gt`Workflow progress`}
            className="grid grid-cols-4 gap-1"
            data-workflow-progress-rail
          >
            {workflow.steps.map((step) => (
              <div key={step.stage} className="flex flex-col gap-0.5">
                <div
                  data-workflow-step={step.stage}
                  data-workflow-step-visual={step.visual}
                  className={cn(
                    "h-1 rounded-full transition-colors duration-150",
                    stepBarClass(step.visual),
                  )}
                />
                <span
                  className={cn(
                    "text-center text-3xs font-medium tracking-wide",
                    step.visual === "current"
                      ? "text-foreground/90"
                      : step.visual === "blocked"
                        ? "text-destructive-foreground"
                        : step.visual === "completed"
                          ? "text-muted-foreground"
                          : "text-muted-foreground/45",
                  )}
                >
                  {CORE_STAGE_LABEL[step.stage]}
                </span>
              </div>
            ))}
          </div>
        ) : null}

        {/* Current task */}
        {workflow.currentTask ? (
          <SharedTooltipTrigger
            render={
              <div
                data-workflow-current-task
                tabIndex={0}
                className="flex min-w-0 items-start gap-1.5 text-foreground/85"
              />
            }
            label={workflow.currentTask}
            side="left"
          >
            <ClipboardListIcon
              aria-hidden
              className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="min-w-0 flex-1 truncate">{workflow.currentTask}</span>
          </SharedTooltipTrigger>
        ) : null}

        {/* Metrics row: worker counts + estimated net savings */}
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-2xs">
          <span
            data-workflow-worker-counts
            className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground tabular-nums"
          >
            <UsersIcon aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">{workerSummaryText}</span>
          </span>

          <TokenSaverPill display={savings} locale={locale} />
        </div>

        {/* Expanded view: open acceptance check, owner, evidence, blocker, and savings breakdown */}
        {expanded ? (
          <div
            data-thread-details-workflow-list
            className="flex max-h-64 flex-col gap-2 overflow-y-auto border-t border-border/55 pt-2"
          >
            {workflow.stage === "BLOCKED" && workflow.blocker ? (
              <div
                data-workflow-blocker
                className="flex flex-col gap-1 rounded-lg border border-destructive/30 bg-destructive/8 px-2.5 py-2 text-2xs"
              >
                <div className="flex items-center gap-1.5 font-medium text-destructive-foreground">
                  <OctagonAlertIcon aria-hidden className="size-3.5 shrink-0" />
                  <span>
                    {workflow.interruptedStage
                      ? gt`Blocked in ${{ stage: workflow.interruptedStage }}`
                      : gt`Blocked`}
                  </span>
                </div>
                <p className="wrap-anywhere text-foreground/85">{workflow.blocker.reason}</p>
                <p className="wrap-anywhere text-muted-foreground">
                  {gt`Resume when: ${{ condition: workflow.blocker.resumeCondition }}`}
                </p>
              </div>
            ) : null}

            {openCheck || remainingChecks.length > 0 ? (
              <ul className="flex flex-col gap-1.5">
                {openCheck ? <AcceptanceCheckCard check={openCheck} highlighted /> : null}
                {remainingChecks.map((check) => (
                  <AcceptanceCheckCard key={check.id} check={check} highlighted={false} />
                ))}
              </ul>
            ) : (
              <p className="text-2xs text-muted-foreground/70">
                {gt`No acceptance checks recorded yet.`}
              </p>
            )}

            {savings.kind === "unavailable" && savings.reason ? (
              <div
                data-token-saver-unavailable-detail
                className="flex items-start gap-1.5 rounded-lg border border-warning/30 bg-warning/8 px-2.5 py-1.5 text-2xs text-warning-foreground"
              >
                <AlertTriangleIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
                <span className="wrap-anywhere">
                  {gt`TokenSaver unavailable: ${{ reason: savings.reason }}`}
                </span>
              </div>
            ) : null}

            {savings.kind === "saved" || savings.kind === "zero" || savings.kind === "negative" ? (
              <div
                data-token-saver-breakdown
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/45 px-2.5 py-1.5 text-2xs text-muted-foreground tabular-nums"
              >
                <span>{gt`Confirmed: ${{ count: savings.accounting.confirmedCount }}`}</span>
                <span>
                  {gt`Gross ${{ gross: formatTokenSavingsAmount(savings.accounting.grossSavedTokens, locale) }} · Retrieved ${{ retrieved: formatTokenSavingsAmount(savings.accounting.retrievedTokens, locale) }}`}
                </span>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}

export interface ThreadWorkflowStatusBarProps {
  readonly workflowState?: ThreadWorkflowState | null;
  readonly workflowSummary?: ThreadWorkflowSummary | null;
  readonly tokenSaver?: TokenSaverAccountingSummary | null;
  readonly tokenSaverPending?: boolean;
  readonly tokenSaverError?: string | null;
  readonly defaultExpanded?: boolean;
}

export function ThreadWorkflowStatusBar({
  workflowState,
  workflowSummary,
  tokenSaver,
  tokenSaverPending = false,
  tokenSaverError = null,
  defaultExpanded = false,
}: ThreadWorkflowStatusBarProps) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const [expanded, setExpanded] = useState(defaultExpanded);

  const workflow = resolveWorkflowDisplayState(workflowState, workflowSummary);
  const savings = resolveTokenSaverDisplay({
    accounting: tokenSaver,
    isPending: tokenSaverPending,
    error: tokenSaverError,
  });

  if (workflow === null) {
    return (
      <div
        data-thread-workflow-status-bar
        data-workflow-state="uninitialized"
        className="pointer-events-auto flex min-h-7 w-full min-w-0 items-center justify-between gap-2 border-t border-border/45 px-2.5 py-1 text-2xs text-muted-foreground"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <CircleDashedIcon aria-hidden className="size-3 shrink-0 opacity-75" />
          <span className="font-medium text-foreground/75">{gt`Workflow`}</span>
          <span aria-hidden>·</span>
          <span className="truncate">{gt`Starts on first phase`}</span>
        </span>
        <TokenSaverPill display={savings} locale={locale} />
      </div>
    );
  }

  const stageMeta = STAGE_META[workflow.stage];
  const StageIcon = stageMeta.Icon;
  const openCheck = workflow.openCheck;
  const remainingChecks = workflow.acceptanceChecks.filter(
    (check) => openCheck === null || check.id !== openCheck.id,
  );
  const workerSummaryText =
    workflow.workerCounts.total === 0
      ? gt`0 workers`
      : workflow.workerCounts.blocked > 0
        ? gt`${{ active: workflow.workerCounts.active }} active · ${{ completed: workflow.workerCounts.completed }} done · ${{ blocked: workflow.workerCounts.blocked }} blocked`
        : gt`${{ active: workflow.workerCounts.active }} active · ${{ completed: workflow.workerCounts.completed }} done`;

  return (
    <div
      data-thread-workflow-status-bar
      data-workflow-stage={workflow.stage}
      className="pointer-events-auto flex w-full min-w-0 flex-col border-t border-border/45"
    >
      {expanded ? (
        <div
          data-thread-workflow-status-bar-details
          className="flex max-h-56 flex-col gap-2 overflow-y-auto border-b border-border/45 bg-background/60 px-2.5 py-2 text-xs"
        >
          {workflow.stage === "BLOCKED" && workflow.blocker ? (
            <div
              data-workflow-blocker
              className="flex flex-col gap-1 rounded-lg border border-destructive/30 bg-destructive/8 px-2.5 py-2 text-2xs"
            >
              <div className="flex items-center gap-1.5 font-medium text-destructive-foreground">
                <OctagonAlertIcon aria-hidden className="size-3.5 shrink-0" />
                <span>
                  {workflow.interruptedStage
                    ? gt`Blocked in ${{ stage: workflow.interruptedStage }}`
                    : gt`Blocked`}
                </span>
              </div>
              <p className="wrap-anywhere text-foreground/85">{workflow.blocker.reason}</p>
              <p className="wrap-anywhere text-muted-foreground">
                {gt`Resume when: ${{ condition: workflow.blocker.resumeCondition }}`}
              </p>
            </div>
          ) : null}

          {openCheck || remainingChecks.length > 0 ? (
            <ul className="flex flex-col gap-1.5">
              {openCheck ? <AcceptanceCheckCard check={openCheck} highlighted /> : null}
              {remainingChecks.map((check) => (
                <AcceptanceCheckCard key={check.id} check={check} highlighted={false} />
              ))}
            </ul>
          ) : (
            <p className="text-2xs text-muted-foreground/70">
              {gt`No acceptance checks recorded yet.`}
            </p>
          )}

          {savings.kind === "unavailable" && savings.reason ? (
            <div
              data-token-saver-unavailable-detail
              className="flex items-start gap-1.5 rounded-lg border border-warning/30 bg-warning/8 px-2.5 py-1.5 text-2xs text-warning-foreground"
            >
              <AlertTriangleIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
              <span className="wrap-anywhere">
                {gt`TokenSaver unavailable: ${{ reason: savings.reason }}`}
              </span>
            </div>
          ) : null}

          {savings.kind === "saved" || savings.kind === "zero" || savings.kind === "negative" ? (
            <div
              data-token-saver-breakdown
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/45 px-2.5 py-1.5 text-2xs text-muted-foreground tabular-nums"
            >
              <span>{gt`Confirmed: ${{ count: savings.accounting.confirmedCount }}`}</span>
              <span>
                {gt`Gross ${{ gross: formatTokenSavingsAmount(savings.accounting.grossSavedTokens, locale) }} · Retrieved ${{ retrieved: formatTokenSavingsAmount(savings.accounting.retrievedTokens, locale) }}`}
              </span>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex min-h-7 w-full min-w-0 flex-wrap items-center justify-between gap-2 px-2.5 py-1 text-2xs">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          <Badge
            variant={stageMeta.badgeVariant}
            size="sm"
            data-workflow-stage-badge={workflow.stage}
          >
            <StageIcon aria-hidden className="size-3 shrink-0" />
            <span>{workflow.stage}</span>
          </Badge>

          <div
            aria-label={gt`Workflow progress`}
            className="hidden w-14 shrink-0 grid-cols-4 gap-0.5 sm:grid"
            data-workflow-progress-rail
          >
            {workflow.steps.map((step) => (
              <div
                key={step.stage}
                data-workflow-step={step.stage}
                data-workflow-step-visual={step.visual}
                className={cn("h-1 rounded-full", stepBarClass(step.visual))}
              />
            ))}
          </div>

          <Badge
            variant={workflow.auto ? "secondary" : "outline"}
            size="sm"
            data-workflow-auto-badge={workflow.auto ? "on" : "off"}
          >
            {workflow.auto ? (
              <ZapIcon aria-hidden className="size-3 shrink-0 text-primary" />
            ) : (
              <PauseCircleIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
            )}
            <span>{workflow.auto ? gt`Auto on` : gt`Auto off`}</span>
          </Badge>

          <Badge
            variant={workflow.repairRound > 0 ? "warning" : "outline"}
            size="sm"
            data-workflow-repair-round={workflow.repairRound}
          >
            <RotateCcwIcon aria-hidden className="size-3 shrink-0" />
            <span className="tabular-nums">{gt`Round ${{ round: workflow.repairRound }}`}</span>
          </Badge>

          {workflow.currentTask ? (
            <SharedTooltipTrigger
              render={
                <span
                  data-workflow-current-task
                  tabIndex={0}
                  className="inline-flex min-w-0 max-w-52 items-center gap-1 text-foreground/80"
                />
              }
              label={workflow.currentTask}
              side="top"
            >
              <ClipboardListIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
              <span className="min-w-0 truncate">{workflow.currentTask}</span>
            </SharedTooltipTrigger>
          ) : null}

          <span
            data-workflow-worker-counts
            className="hidden items-center gap-1 text-muted-foreground tabular-nums md:inline-flex"
          >
            <UsersIcon aria-hidden className="size-3 shrink-0" />
            <span>{workerSummaryText}</span>
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <TokenSaverPill display={savings} locale={locale} />
          <Button
            variant="ghost-muted"
            size="micro"
            aria-expanded={expanded}
            aria-label={expanded ? gt`Collapse workflow details` : gt`Expand workflow details`}
            onClick={() => setExpanded((value) => !value)}
          >
            <span className="text-2xs tabular-nums text-muted-foreground">
              {workflow.passedCheckCount}/{workflow.totalCheckCount}
            </span>
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3 shrink-0 transition-transform duration-150",
                !expanded && "-rotate-90",
              )}
            />
          </Button>
        </div>
      </div>
    </div>
  );
}
