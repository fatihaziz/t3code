import { workflowDecisionSource } from "@t3tools/contracts";
import type {
  ThreadWorkflowAcceptanceCheck,
  ThreadWorkflowAssistantMode,
  ThreadWorkflowStage,
  ThreadWorkflowState,
  ThreadWorkflowSummary,
  WorkflowUsage,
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
import { memo, useState, type ComponentType, type ReactNode } from "react";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  estimatedContextSaved,
  formatTokenSavingsAmount,
  resolveTokenSaverDisplay,
  resolveWorkflowDisplayState,
  type TokenSaverDisplayState,
  type WorkflowDisplayState,
  type WorkflowStageStepItem,
  type WorkflowStageStepVisual,
} from "./ThreadDetailsWorkflow.logic";

export interface ThreadWorkflowStatusBarProps {
  readonly onAssistantModeChange?: ((mode: ThreadWorkflowAssistantMode) => void) | undefined;
  readonly assistantModePending?: boolean | undefined;
  readonly action?: ReactNode;
  readonly trailingDock?: ReactNode;
  readonly workflowState?: ThreadWorkflowState | null;
  readonly workflowSummary?: ThreadWorkflowSummary | null;
  readonly tokenSaver?: TokenSaverAccountingSummary | null;
  readonly tokenSaverPending?: boolean;
  readonly tokenSaverError?: string | null;
  readonly defaultExpanded?: boolean;
}

export interface ThreadDetailsWorkflowProps extends ThreadWorkflowStatusBarProps {
  readonly compact: boolean;
}

type BadgeVariant = "info" | "warning" | "success" | "error" | "secondary" | "outline";
type IconComponent = ComponentType<{ className?: string; "aria-hidden"?: boolean }>;

const STAGE_META: Record<
  ThreadWorkflowStage,
  { readonly badgeVariant: Exclude<BadgeVariant, "outline">; readonly Icon: IconComponent }
> = {
  FRAME: { badgeVariant: "secondary", Icon: CompassIcon },
  EXPLORE: { badgeVariant: "info", Icon: SearchIcon },
  BUILD: { badgeVariant: "info", Icon: HammerIcon },
  PROVE: { badgeVariant: "warning", Icon: ShieldCheckIcon },
  BLOCKED: { badgeVariant: "error", Icon: OctagonAlertIcon },
  DONE: { badgeVariant: "success", Icon: CheckCircle2Icon },
};

const CHECK_STATUS_META: Record<
  ThreadWorkflowAcceptanceCheck["status"],
  { readonly label: string | Msg; readonly Icon: IconComponent; readonly tone: string }
> = {
  pending: {
    label: msg({ context: "workflow acceptance check status: not yet verified" })`Open`,
    Icon: CircleDotIcon,
    tone: "text-primary",
  },
  passed: {
    label: msg({ context: "workflow acceptance check status: verified passing" })`Passed`,
    Icon: CheckCircle2Icon,
    tone: "text-success",
  },
  failed: {
    label: msg({ context: "workflow acceptance check status: verified failing" })`Failed`,
    Icon: XCircleIcon,
    tone: "text-destructive",
  },
};

const STEP_STYLE: Record<
  WorkflowStageStepVisual,
  { readonly bar: string; readonly label: string }
> = {
  completed: { bar: "bg-success/75", label: "text-muted-foreground" },
  current: { bar: "bg-primary", label: "text-foreground/90" },
  blocked: { bar: "bg-destructive", label: "text-destructive-foreground" },
  skipped: { bar: "bg-border/50", label: "text-muted-foreground/45" },
  upcoming: { bar: "bg-muted-foreground/20", label: "text-muted-foreground/45" },
};

function useWorkflowSurfaceState(props: ThreadWorkflowStatusBarProps) {
  const locale = useFormattingLocale();
  const [expanded, setExpanded] = useState(props.defaultExpanded ?? false);
  const workflow = resolveWorkflowDisplayState(props.workflowState, props.workflowSummary);
  const tokenSaverPending = props.tokenSaverPending ?? false;
  const tokenSaverError = props.tokenSaverError ?? null;
  const savings = resolveTokenSaverDisplay({
    accounting: props.tokenSaver,
    isPending: tokenSaverPending,
    error: tokenSaverError,
  });
  const toggleExpanded = () => setExpanded((v) => !v);
  return {
    locale,
    expanded,
    toggleExpanded,
    workflow,
    savings,
  };
}

function TokenSaverPill({
  display,
  locale,
  compactBar = false,
}: {
  readonly display: TokenSaverDisplayState;
  readonly locale: string | undefined;
  readonly compactBar?: boolean;
}) {
  const gt = useGT();
  if (display.kind === "empty") return null;

  if (display.kind === "loading") {
    return (
      <span
        data-token-saver-state="loading"
        className="inline-flex shrink-0 items-center gap-1 text-2xs text-muted-foreground"
      >
        <Loader2Icon aria-hidden className="size-3 shrink-0 animate-spin" />
        <span className={compactBar ? "sr-only sm:not-sr-only" : undefined}>{gt`Checking…`}</span>
      </span>
    );
  }

  let pill: {
    state: string;
    tooltip: string;
    variant: BadgeVariant;
    icon: ReactNode;
    label: string;
    tabular?: boolean;
  };

  if (display.kind === "unavailable") {
    pill = {
      state: "unavailable",
      tooltip: display.reason
        ? gt`TokenSaver unavailable: ${{ reason: display.reason }}`
        : gt`TokenSaver helper is unavailable`,
      variant: "warning",
      icon: <AlertTriangleIcon aria-hidden className="size-3 shrink-0" />,
      label: gt`Unavailable`,
      tabular: false,
    };
  } else if (display.kind === "zero") {
    pill = {
      state: "measured-zero",
      tooltip: gt`Measured net savings: 0 tokens (helper active)`,
      variant: "secondary",
      icon: <CheckCircle2Icon aria-hidden className="size-3 shrink-0 text-muted-foreground" />,
      label: gt`0 saved`,
    };
  } else {
    const formatted = formatTokenSavingsAmount(display.netSavedTokens, locale);
    if (display.kind === "saved") {
      const gross = formatTokenSavingsAmount(display.accounting.grossSavedTokens, locale);
      const retrieved = formatTokenSavingsAmount(display.accounting.retrievedTokens, locale);
      pill = {
        state: "saved",
        tooltip: gt`Estimated net savings: ${{ net: formatted }} tokens (${{ gross }} gross, ${{ retrieved }} retrieved)`,
        variant: "success",
        icon: <Minimize2Icon aria-hidden className="size-3 shrink-0" />,
        label: gt`${{ amount: formatted }} saved`,
      };
    } else {
      pill = {
        state: "negative",
        tooltip: gt`Estimated net savings: ${{ net: formatted }} tokens`,
        variant: "warning",
        icon: <TrendingDownIcon aria-hidden className="size-3 shrink-0" />,
        label: gt`${{ amount: formatted }} net`,
      };
    }
  }

  return (
    <SharedTooltipTrigger
      render={
        <span
          tabIndex={0}
          data-token-saver-state={pill.state}
          className="inline-flex min-w-0 items-center"
        />
      }
      label={pill.tooltip}
      side="left"
    >
      <Badge variant={pill.variant} size="sm">
        {pill.icon}
        <span className={compactBar ? "sr-only sm:not-sr-only" : undefined}>TokenSaver</span>
        {pill.state === "saved" || pill.state === "negative" ? (
          <span className={compactBar ? "sr-only lg:not-sr-only" : undefined}>{gt`Estimated`}</span>
        ) : null}
        <span
          className={cn(
            pill.tabular === false ? undefined : "tabular-nums",
            compactBar && "sr-only sm:not-sr-only",
          )}
        >
          {pill.label}
        </span>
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
  const { Icon: StatusIcon, tone, label } = CHECK_STATUS_META[check.status];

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
        <StatusIcon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0", tone)} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-2xs font-medium text-muted-foreground">
              {highlighted ? gt`Open acceptance check` : m(label)}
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

function WorkflowProgressRail({
  steps,
  inline = false,
}: {
  readonly steps: readonly WorkflowStageStepItem[];
  readonly inline?: boolean;
}) {
  const gt = useGT();
  return (
    <div
      aria-label={gt`Workflow progress`}
      className={
        inline ? "hidden w-14 shrink-0 grid-cols-4 gap-0.5 sm:grid" : "grid grid-cols-4 gap-1"
      }
      data-workflow-progress-rail
    >
      {steps.map((step) => {
        const bar = (
          <div
            key={inline ? step.stage : undefined}
            data-workflow-step={step.stage}
            data-workflow-step-visual={step.visual}
            className={cn(
              "h-1 rounded-full",
              !inline && "transition-colors duration-150",
              STEP_STYLE[step.visual].bar,
            )}
          />
        );
        return inline ? (
          bar
        ) : (
          <div key={step.stage} className="flex flex-col gap-0.5">
            {bar}
            <span
              className={cn(
                "text-center text-3xs font-medium tracking-wide",
                STEP_STYLE[step.visual].label,
              )}
            >
              {step.stage}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function AssistantModeToggleButton({
  assistantMode,
  onChange,
  pending = false,
  tooltipSide,
  compact = false,
}: {
  readonly assistantMode: ThreadWorkflowSummary["assistantMode"];
  readonly onChange?: ((mode: ThreadWorkflowAssistantMode) => void) | undefined;
  readonly pending?: boolean | undefined;
  readonly tooltipSide: "left" | "top";
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const enabled = assistantMode?.enabled === true;
  const disabled = !onChange || pending;
  const workerModel = assistantMode?.workerModel?.trim() || null;
  const tooltip = pending
    ? gt`Assistant mode: Updating…`
    : !onChange
      ? enabled
        ? gt`Assistant mode: On (read-only)`
        : gt`Assistant mode: Off (read-only)`
      : enabled
        ? workerModel
          ? gt`Assistant mode: On (${{ model: workerModel }}). Click to disable.`
          : gt`Assistant mode: On. Delegates substantive checks to Assistant.`
        : workerModel
          ? gt`Assistant mode: Off (${{ model: workerModel }}). Click to enable.`
          : gt`Assistant mode: Off. Works directly unless delegation is requested.`;

  return (
    <SharedTooltipTrigger
      label={tooltip}
      side={tooltipSide}
      render={
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label={gt`Assistant mode`}
          aria-busy={pending || undefined}
          disabled={disabled}
          data-workflow-assistant-mode={enabled ? "on" : "off"}
          data-workflow-assistant-mode-pending={pending ? "true" : undefined}
          onClick={() => {
            if (!onChange || pending) return;
            onChange({ ...assistantMode, enabled: !enabled });
          }}
          className={cn(
            "inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded-sm border px-1 text-xs font-medium leading-none whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 sm:h-4.5 sm:px-1.5 sm:text-3xs",
            enabled
              ? "border-primary/30 bg-secondary text-foreground hover:bg-secondary/85"
              : "border-border/70 bg-transparent text-muted-foreground hover:bg-accent/50 hover:text-foreground",
          )}
        />
      }
    >
      {pending ? (
        <Loader2Icon aria-hidden className="size-3 shrink-0 animate-spin text-muted-foreground" />
      ) : (
        <UsersIcon
          aria-hidden
          className={cn("size-3 shrink-0", enabled ? "text-primary" : "text-muted-foreground")}
        />
      )}
      <span className={compact ? "hidden sm:inline" : undefined}>{gt`Assistant`}</span>
      <span
        aria-hidden
        className={cn(
          "inline-flex h-3 w-5 shrink-0 items-center rounded-full border p-0.5 transition-colors duration-150",
          enabled
            ? "border-primary/40 bg-primary"
            : "border-border/80 bg-muted-foreground/25 dark:bg-muted-foreground/30",
        )}
      >
        <span
          className={cn(
            "size-2 rounded-full shadow-xs transition-transform duration-150",
            enabled
              ? "translate-x-2 bg-primary-foreground"
              : "translate-x-0 bg-background dark:bg-foreground/85",
          )}
        />
      </span>
    </SharedTooltipTrigger>
  );
}

function WorkflowStatusBadges({
  workflow,
  tooltipSide,
  inlineRail = false,
  onAssistantModeChange,
  assistantModePending = false,
}: {
  readonly workflow: WorkflowDisplayState;
  readonly tooltipSide: "left" | "top";
  readonly inlineRail?: boolean;
  readonly onAssistantModeChange?: ThreadWorkflowStatusBarProps["onAssistantModeChange"];
  readonly assistantModePending?: boolean | undefined;
}) {
  const gt = useGT();
  const { badgeVariant, Icon: StageIcon } = STAGE_META[workflow.stage];
  const roundTooltip =
    workflow.repairRound > 0
      ? gt`Repair round ${{ round: workflow.repairRound }}`
      : gt`Initial pass (0 repairs)`;

  return (
    <>
      <Badge variant={badgeVariant} size="sm" data-workflow-stage-badge={workflow.stage}>
        <StageIcon aria-hidden className="size-3 shrink-0" />
        <span>{workflow.stage}</span>
      </Badge>

      {inlineRail ? <WorkflowProgressRail steps={workflow.steps} inline /> : null}

      {inlineRail ? (
        <AssistantModeToggleButton
          assistantMode={workflow.assistantMode}
          onChange={onAssistantModeChange}
          pending={assistantModePending}
          tooltipSide={tooltipSide}
          compact
        />
      ) : (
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
      )}

      <SharedTooltipTrigger
        render={<span tabIndex={0} className="inline-flex min-w-0 items-center" />}
        label={roundTooltip}
        side={tooltipSide}
      >
        <Badge
          variant={workflow.repairRound > 0 ? "warning" : "outline"}
          size="sm"
          data-workflow-repair-round={workflow.repairRound}
          data-workflow-display-round={workflow.displayRound}
        >
          <RotateCcwIcon aria-hidden className="size-3 shrink-0" />
          <span className="tabular-nums">
            {inlineRail ? (
              <>
                <span className="sr-only sm:not-sr-only">{gt`Round`} </span>
                {workflow.displayRound}
              </>
            ) : (
              gt`Round ${{ round: workflow.displayRound }}`
            )}
          </span>
        </Badge>
      </SharedTooltipTrigger>
    </>
  );
}

function WorkflowExecutions({
  workflow,
  expanded = false,
}: {
  readonly workflow: WorkflowDisplayState;
  readonly expanded?: boolean;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const { executions } = workflow;
  if (!executions.length) return null;
  const usageLabel = (usage: WorkflowUsage | undefined) => {
    if (!usage || usage.usageStatus === "unavailable") return gt`Unavailable`;
    const total = ((usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)).toLocaleString(locale);
    return usage.usageStatus === "partial" ? `${total} (${gt`Partial`})` : total;
  };
  const statuses: Record<string, string> = {
    idle: gt`Idle`,
    pending: gt`Pending`,
    running: gt`Running`,
    waiting: gt`Waiting`,
    completed: gt`Completed`,
    failed: gt`Failed`,
    cancelled: gt`Cancelled`,
    interrupted: gt`Interrupted`,
  };
  const estimate = estimatedContextSaved(executions, workflow.usageTruncated);
  const basis = gt`Worker tool output minus assignment and report, at 4 bytes per token. Not billing savings.`;
  const visible = expanded
    ? executions
    : executions
        .toSorted((a, b) => Number(b.status === "active") - Number(a.status === "active"))
        .slice(0, 2);
  const nameCounts = new Map<string, number>();
  for (const row of executions) {
    const key = row.name || row.workerId;
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }
  return (
    <div
      className={cn(
        "flex min-w-0 gap-1.5 text-2xs",
        expanded ? "flex-col" : "flex-wrap items-center",
      )}
    >
      {visible.map((worker) => {
        const name = worker.name || worker.workerId;
        const model = worker.executedModel
          ? worker.executedModel + (worker.executedEffort ? "@" + worker.executedEffort : "")
          : gt`Unknown`;
        const selected =
          worker.selectedModel &&
          [
            worker.selectedProvider,
            worker.selectedModel + (worker.selectedEffort ? "@" + worker.selectedEffort : ""),
          ]
            .filter(Boolean)
            .join("/");
        const status = statuses[worker.executionStatus ?? ""] ?? gt`Unknown`;
        const owned = workflow.acceptanceChecks.filter(
          (check) =>
            check.owner === worker.workerId || (check.owner === name && nameCounts.get(name) === 1),
        );
        const chipModel =
          worker.executedModel || !selected ? model : `${gt`Selected`}: ${selected}`;
        const checkLabel = owned.map((check) => check.id).join(", ");
        if (!expanded)
          return (
            <SharedTooltipTrigger
              key={worker.workerId}
              label={[name, chipModel, status, checkLabel].filter(Boolean).join(" · ")}
              render={
                <span
                  tabIndex={0}
                  data-workflow-worker-chip
                  className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-1 rounded-md bg-muted px-1.5 py-0.5"
                />
              }
            >
              <CircleDotIcon
                aria-hidden
                className={cn(
                  "size-3 shrink-0",
                  worker.status === "active" ? "text-primary" : "text-muted-foreground",
                )}
              />
              <span className="max-w-28 truncate">{name}</span> ·{" "}
              <span className="max-w-full truncate font-medium">{chipModel}</span>
              {worker.executedModel &&
              !worker.executedEffort &&
              worker.selectedEffort &&
              worker.executedModel === worker.selectedModel ? (
                <span className="text-muted-foreground">
                  {gt`Selected`}: {worker.selectedEffort}
                </span>
              ) : null}
              <span className="text-muted-foreground">· {status}</span>
              {checkLabel ? (
                <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                  <FileCheck2Icon aria-hidden className="size-3 shrink-0" />
                  <span className="truncate">{checkLabel}</span>
                </span>
              ) : null}
            </SharedTooltipTrigger>
          );
        return (
          <div
            data-workflow-worker-row
            key={worker.workerId}
            className="min-w-0 border-b border-border/50 pb-1.5 wrap-anywhere"
          >
            <div className="flex flex-wrap justify-between gap-x-2 font-medium">
              <span>
                {name}
                {worker.role ? ` · ${worker.role}` : null}
              </span>
              <span>{status}</span>
            </div>
            <div>
              {gt`Execution`}: {[worker.provider, model].filter(Boolean).join("/")}
            </div>
            {selected && worker.origin === "app_owned" ? (
              <div className="text-muted-foreground">
                {gt`Selected`}: {selected}
              </div>
            ) : null}
            {worker.workerDecision ? (
              <div data-workflow-worker-decision className="text-muted-foreground">
                {workflowDecisionSource(worker.workerDecision).toUpperCase()} ·{" "}
                {worker.workerDecision.selector} → {worker.workerDecision.spawnModel}
                {worker.workerDecision.spawnModel.endsWith(":" + worker.workerDecision.thinking)
                  ? null
                  : "@" + worker.workerDecision.thinking}
                {" · "}
                {worker.workerDecision.quota === "available" ? gt`Available` : gt`Unknown`}
                {worker.workerDecision.judge ? (
                  <span>
                    {" "}
                    · {worker.workerDecision.judge}
                    {worker.workerDecision.fitJudge !== worker.workerDecision.judge
                      ? ` → ${worker.workerDecision.fitJudge}`
                      : null}
                  </span>
                ) : null}
              </div>
            ) : null}
            <div className="tabular-nums">
              {gt`Tokens`}: {usageLabel(worker.usage)}
              {worker.usage?.inputTokens !== undefined
                ? ` · ${gt`Input`} ${worker.usage.inputTokens.toLocaleString(locale)}`
                : null}
              {worker.usage?.outputTokens !== undefined
                ? ` · ${gt`Output`} ${worker.usage.outputTokens.toLocaleString(locale)}`
                : null}
            </div>
            {owned.map((check) => (
              <div key={check.id}>
                {check.id} · {check.description}
              </div>
            ))}
            {worker.delegationContext ? (
              <div className="text-muted-foreground tabular-nums">
                {worker.delegationContext.toolBytes.toLocaleString(locale)} B −{" "}
                {worker.delegationContext.handoffBytes.toLocaleString(locale)} B
              </div>
            ) : null}
          </div>
        );
      })}
      {!expanded && executions.length > visible.length ? (
        <span>+{executions.length - visible.length}</span>
      ) : null}
      {!expanded ? (
        <span data-workflow-token-split className="text-muted-foreground tabular-nums">
          {gt`Tokens`} · {gt`Steering`}: {usageLabel(workflow.steeringUsage)} / {gt`Workers`}:{" "}
          {usageLabel(workflow.workerUsage)}
        </span>
      ) : null}
      {expanded ? (
        <span className="text-muted-foreground">{basis}</span>
      ) : (
        <SharedTooltipTrigger
          label={basis}
          render={
            <span
              tabIndex={0}
              data-delegation-estimate
              className="inline-flex items-center gap-1 text-muted-foreground tabular-nums"
            />
          }
        >
          <Minimize2Icon aria-hidden className="size-3 shrink-0" />
          {gt`Est. main context saved`}:{" "}
          {estimate === null ? gt`Unavailable` : `${estimate.toLocaleString(locale)} ${gt`tokens`}`}
        </SharedTooltipTrigger>
      )}
    </div>
  );
}

function WorkflowWorkerCounts({
  counts,
  inline = false,
}: {
  readonly counts: WorkflowDisplayState["workerCounts"];
  readonly inline?: boolean;
}) {
  const gt = useGT();
  const text =
    counts.total === 0
      ? gt`0 workers`
      : counts.blocked > 0
        ? gt`${{ active: counts.active }} active · ${{ completed: counts.completed }} done · ${{ blocked: counts.blocked }} blocked`
        : gt`${{ active: counts.active }} active · ${{ completed: counts.completed }} done`;

  return (
    <span
      data-workflow-worker-counts
      className={cn(
        "items-center text-muted-foreground tabular-nums",
        inline ? "hidden gap-1 md:inline-flex" : "inline-flex min-w-0 gap-1.5",
      )}
    >
      <UsersIcon aria-hidden className={cn("shrink-0", inline ? "size-3" : "size-3.5")} />
      <span className={inline ? undefined : "truncate"}>{text}</span>
    </span>
  );
}

function WorkflowExpandButton({
  expanded,
  workflow,
  onToggle,
}: {
  readonly expanded: boolean;
  readonly workflow: WorkflowDisplayState;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  return (
    <Button
      variant="ghost-muted"
      size="micro"
      aria-expanded={expanded}
      aria-label={expanded ? gt`Collapse workflow details` : gt`Expand workflow details`}
      onClick={onToggle}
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
}

function WorkflowCurrentTask({
  task,
  inline = false,
}: {
  readonly task: string;
  readonly inline?: boolean;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <span
          data-workflow-current-task
          tabIndex={0}
          className={
            inline
              ? "hidden min-w-0 max-w-52 flex-1 items-center gap-1 text-foreground/80 lg:inline-flex"
              : "flex min-w-0 items-start gap-1.5 text-foreground/85"
          }
        />
      }
      label={task}
      side={inline ? "top" : "left"}
    >
      <ClipboardListIcon
        aria-hidden
        className={cn("shrink-0 text-muted-foreground", inline ? "size-3" : "mt-0.5 size-3.5")}
      />
      <span className={cn("min-w-0 truncate", !inline && "flex-1")}>{task}</span>
    </SharedTooltipTrigger>
  );
}

function WorkflowDetailsBody({
  workflow,
  savings,
  locale,
  onAssistantModeChange,
  assistantModePending = false,
  showAssistantModeToggle = true,
}: {
  readonly onAssistantModeChange: ThreadWorkflowStatusBarProps["onAssistantModeChange"];
  readonly assistantModePending?: boolean | undefined;
  readonly showAssistantModeToggle?: boolean;
  readonly workflow: WorkflowDisplayState;
  readonly savings: TokenSaverDisplayState;
  readonly locale: string | undefined;
}) {
  const gt = useGT();
  const { openCheck } = workflow;
  const remainingChecks = workflow.acceptanceChecks.filter(
    (check) => openCheck === null || check.id !== openCheck.id,
  );

  return (
    <>
      {showAssistantModeToggle && onAssistantModeChange ? (
        <label className="flex min-w-0 items-center gap-1.5 text-2xs">
          <UsersIcon aria-hidden className="size-3 shrink-0" />
          <span>{gt`Assistant mode`}</span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {workflow.assistantMode?.workerModel}
          </span>
          <Switch
            size="sm"
            aria-label={gt`Assistant mode`}
            disabled={assistantModePending}
            checked={workflow.assistantMode?.enabled ?? false}
            onCheckedChange={(enabled) =>
              onAssistantModeChange({ ...workflow.assistantMode, enabled })
            }
          />
        </label>
      ) : null}
      <WorkflowExecutions workflow={workflow} expanded />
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
    </>
  );
}

/**
 * Thread workflow status and TokenSaver v1 accounting surface.
 * Renders cleanly with a calm first-use fallback when an existing thread has no workflow state yet.
 */
export function ThreadDetailsWorkflow({ compact, ...baseProps }: ThreadDetailsWorkflowProps) {
  const gt = useGT();
  const { locale, expanded, toggleExpanded, workflow, savings } =
    useWorkflowSurfaceState(baseProps);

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

  const expandButton = (
    <WorkflowExpandButton expanded={expanded} workflow={workflow} onToggle={toggleExpanded} />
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
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <WorkflowStatusBadges workflow={workflow} tooltipSide="left" />
          </div>
          {compact ? expandButton : null}
        </div>

        {!compact ? <WorkflowProgressRail steps={workflow.steps} /> : null}
        {workflow.currentTask ? <WorkflowCurrentTask task={workflow.currentTask} /> : null}

        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-2xs">
          <WorkflowWorkerCounts counts={workflow.workerCounts} />
          {!expanded ? <WorkflowExecutions workflow={workflow} /> : null}
          <TokenSaverPill display={savings} locale={locale} />
        </div>

        {expanded ? (
          <div
            data-thread-details-workflow-list
            className="flex max-h-64 flex-col gap-2 overflow-y-auto border-t border-border/55 pt-2"
          >
            <WorkflowDetailsBody
              workflow={workflow}
              savings={savings}
              locale={locale}
              onAssistantModeChange={baseProps.onAssistantModeChange}
              assistantModePending={baseProps.assistantModePending}
            />
          </div>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}

export const ThreadWorkflowStatusBar = memo(function ThreadWorkflowStatusBar(
  props: ThreadWorkflowStatusBarProps,
) {
  const gt = useGT();
  const { locale, expanded, toggleExpanded, workflow, savings } = useWorkflowSurfaceState(props);

  if (workflow === null) {
    return (
      <div
        data-thread-workflow-status-bar
        data-workflow-state="uninitialized"
        className="pointer-events-auto flex h-7 min-h-7 w-full min-w-0 flex-nowrap items-center justify-between gap-1 border-t border-border/45 px-2 text-2xs text-muted-foreground sm:gap-1.5 sm:px-2.5"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden sm:gap-1.5">
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <CircleDashedIcon aria-hidden className="size-3 shrink-0 opacity-75" />
            <span className="shrink-0 font-medium text-foreground/75">{gt`Workflow`}</span>
            <span aria-hidden className="hidden sm:inline">
              ·
            </span>
            <span className="hidden truncate sm:inline">{gt`Starts on first phase`}</span>
          </span>
          <AssistantModeToggleButton
            assistantMode={undefined}
            onChange={props.onAssistantModeChange}
            pending={props.assistantModePending}
            tooltipSide="top"
            compact
          />
        </div>
        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          <TokenSaverPill display={savings} locale={locale} compactBar />
          {props.trailingDock}
          {props.action}
        </div>
      </div>
    );
  }

  return (
    <div
      data-thread-workflow-status-bar
      data-workflow-stage={workflow.stage}
      className="pointer-events-auto flex w-full min-w-0 flex-col border-t border-border/45"
    >
      {expanded ? (
        <div
          data-thread-workflow-status-bar-details
          className="flex max-h-64 flex-col gap-2 overflow-y-auto border-b border-border/45 bg-background/60 px-2.5 pt-2 pb-2.5 text-xs"
        >
          {workflow.currentTask ? (
            <div className="lg:hidden">
              <WorkflowCurrentTask task={workflow.currentTask} />
            </div>
          ) : null}
          {workflow.executions.length ? (
            <div className="min-w-0 rounded-md border border-border/45 bg-background/40 px-2 py-1.5">
              <WorkflowExecutions workflow={workflow} />
            </div>
          ) : null}
          <WorkflowDetailsBody
            workflow={workflow}
            savings={savings}
            locale={locale}
            onAssistantModeChange={props.onAssistantModeChange}
            assistantModePending={props.assistantModePending}
            showAssistantModeToggle={false}
          />
        </div>
      ) : null}

      <div className="flex h-7 min-h-7 w-full min-w-0 flex-nowrap items-center justify-between gap-1 px-2 text-2xs sm:gap-1.5 sm:px-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden sm:gap-1.5">
          <WorkflowStatusBadges
            workflow={workflow}
            tooltipSide="top"
            inlineRail
            onAssistantModeChange={props.onAssistantModeChange}
            assistantModePending={props.assistantModePending}
          />
          {workflow.currentTask ? <WorkflowCurrentTask task={workflow.currentTask} inline /> : null}
          <WorkflowWorkerCounts counts={workflow.workerCounts} inline />
        </div>

        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          <TokenSaverPill display={savings} locale={locale} compactBar />
          {props.trailingDock}
          {props.action}
          <WorkflowExpandButton expanded={expanded} workflow={workflow} onToggle={toggleExpanded} />
        </div>
      </div>
    </div>
  );
});
