import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { threadGroupContainsId, type ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ThreadGroupEffortCeiling,
  ThreadGroupModelPolicyState,
  ThreadGroupPauseMode,
  ThreadGroupPolicy,
  ThreadGroupPolicyMode,
} from "@t3tools/contracts/settings";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadGroupBreadcrumb } from "@t3tools/client-runtime/state/thread-groups";
import {
  clampEffortToCeiling,
  isGroupPauseActive,
  isThreadSettledForBulkOrAuto,
  resolveEffectiveGroupPolicy,
} from "@t3tools/shared/groupPolicy";
import { createModelSelection } from "@t3tools/shared/model";
import { msg, useGT, useMessages } from "gt-react";
import {
  GaugeIcon,
  LayersIcon,
  PauseCircleIcon,
  PlayCircleIcon,
  PlayIcon,
  RotateCcwIcon,
  RouteIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "../hooks/useNowMinute";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../modelSelection";
import { providerInstanceEntriesFor } from "../providerInstances";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../state/server";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { PickerSlider } from "./chat/ComposerModelEffort";
import type { ModelPolicyBadge } from "./chat/ModelListRow";
import { ProviderModelPicker } from "./chat/ProviderModelPicker";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Label } from "./ui/label";
import { Switch } from "./ui/switch";
import { toastManager } from "./ui/toast";

const EFFORT_CEILING_STOPS: ReadonlyArray<{
  readonly value: ThreadGroupEffortCeiling | null;
  readonly label: string;
  readonly description: string;
}> = [
  { value: "low", label: msg("Low"), description: msg("Clamp reasoning effort at Low") },
  { value: "medium", label: msg("Medium"), description: msg("Clamp reasoning effort at Medium") },
  { value: "high", label: msg("High"), description: msg("Clamp reasoning effort at High") },
  { value: "max", label: msg("Max"), description: msg("Allow up to Max reasoning effort") },
  { value: null, label: msg("None"), description: msg("No effort ceiling") },
];

const NEXT_POLICY_STATE: Readonly<
  Record<ThreadGroupModelPolicyState, ThreadGroupModelPolicyState>
> = {
  allow: "warn",
  warn: "block",
  block: "allow",
};

const POLICY_STATE_LABELS: Readonly<Record<ThreadGroupModelPolicyState, string>> = {
  allow: "Allow",
  warn: "Soft Warn",
  block: "Block",
};

function effortCeilingIndex(ceiling: ThreadGroupEffortCeiling | null): number {
  const index = EFFORT_CEILING_STOPS.findIndex((stop) => stop.value === ceiling);
  return index >= 0 ? index : EFFORT_CEILING_STOPS.length - 1;
}

function isEffortCeilingValue(value: unknown): value is ThreadGroupEffortCeiling {
  return value === "low" || value === "medium" || value === "high" || value === "max";
}

function clampSelectionEffort(
  selection: ModelSelection,
  ceiling: ThreadGroupEffortCeiling | null,
): ModelSelection {
  if (ceiling === null || !selection.options || selection.options.length === 0) return selection;
  let changed = false;
  const nextOptions = selection.options.map((option) => {
    if (
      (option.id === "reasoningEffort" ||
        option.id === "effort" ||
        option.id === "thinkingLevel") &&
      isEffortCeilingValue(option.value)
    ) {
      const clamped = clampEffortToCeiling(option.value, ceiling);
      if (clamped.clamped) {
        changed = true;
        return { ...option, value: clamped.effort };
      }
    }
    return option;
  });
  return changed ? { ...selection, options: nextOptions } : selection;
}

function formatPauseExpiry(epochMs: number): string {
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(epochMs);
}

function emptyPolicy(): ThreadGroupPolicy {
  return {
    mode: "inherit",
    modelRules: {},
    effortCeiling: null,
    autoRoutingDefault: false,
    defaultModelSelection: null,
    pausedMode: null,
    pausedUntil: null,
  };
}

export interface ThreadGroupPolicyDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly group: ThreadGroup;
  readonly environmentId: EnvironmentId;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
}

/**
 * Configures per-group model rules (Allow / Soft Warn / Block), effort ceiling,
 * 2B Full Override mode, auto-routing default, and safe bulk-apply that always
 * skips settled, archived, and deleted threads.
 */
export function ThreadGroupPolicyDialog({
  open,
  onOpenChange,
  group,
  environmentId,
  threads,
}: ThreadGroupPolicyDialogProps) {
  const gt = useGT();
  const m = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const setModelSelection = useOrchestrationCommand(threadEnvironment.setModelSelection, {
    reportFailure: false,
  });

  const storedPolicies = settings.threadGroupPolicies;
  const storedPolicy = storedPolicies[group.id];

  const [lastOpenKey, setLastOpenKey] = useState<string | null>(null);
  const [mode, setMode] = useState<ThreadGroupPolicyMode>(storedPolicy?.mode ?? "inherit");
  const [modelRules, setModelRules] = useState<Record<string, ThreadGroupModelPolicyState>>(() => ({
    ...storedPolicy?.modelRules,
  }));
  const [effortCeiling, setEffortCeiling] = useState<ThreadGroupEffortCeiling | null>(
    storedPolicy?.effortCeiling ?? null,
  );
  const [autoRoutingDefault, setAutoRoutingDefault] = useState<boolean>(
    storedPolicy?.autoRoutingDefault ?? false,
  );
  const [defaultModelSelection, setDefaultModelSelection] = useState<ModelSelection | null>(
    storedPolicy?.defaultModelSelection ?? null,
  );
  const [pausedMode, setPausedMode] = useState<ThreadGroupPauseMode | null>(
    storedPolicy?.pausedMode ?? null,
  );
  const [pausedUntil, setPausedUntil] = useState<string | null>(storedPolicy?.pausedUntil ?? null);
  const [isSaving, setIsSaving] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const nowMs = Date.parse(useNowMinute());

  const openKey = open ? `${environmentId}:${group.id}` : null;
  if (openKey !== lastOpenKey) {
    setLastOpenKey(openKey);
    if (openKey !== null) {
      const current = storedPolicies[group.id];
      setMode(current?.mode ?? "inherit");
      setModelRules({ ...current?.modelRules });
      setEffortCeiling(current?.effortCeiling ?? null);
      setAutoRoutingDefault(current?.autoRoutingDefault ?? false);
      setDefaultModelSelection(current?.defaultModelSelection ?? null);
      setPausedMode(current?.pausedMode ?? null);
      setPausedUntil(current?.pausedUntil ?? null);
    }
  }

  const providers = providersByEnvironment.get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const instanceEntries = providerInstanceEntriesFor(providers, settings, null);
  const activeSelection =
    defaultModelSelection ??
    settings.defaultModelSelection ??
    (instanceEntries[0] && instanceEntries[0].models[0]
      ? createModelSelection(instanceEntries[0].instanceId, instanceEntries[0].models[0].slug)
      : null);
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    activeSelection?.instanceId,
    activeSelection?.model,
  );

  const draftPolicy: ThreadGroupPolicy = {
    mode,
    modelRules,
    effortCeiling,
    autoRoutingDefault,
    defaultModelSelection,
    pausedMode,
    pausedUntil,
  };
  const isPauseActive = isGroupPauseActive({ pausedMode, pausedUntil }, nowMs);
  const activePauseMode: ThreadGroupPauseMode | null = isPauseActive ? pausedMode : null;
  const pausedUntilMs = pausedUntil ? Date.parse(pausedUntil) : Number.NaN;
  const hasFuturePauseExpiry =
    isPauseActive && Number.isFinite(pausedUntilMs) && pausedUntilMs > nowMs;

  const handleSelectPauseMode = (nextMode: ThreadGroupPauseMode | null) => {
    if (nextMode === null) {
      setPausedMode(null);
      setPausedUntil(null);
      return;
    }
    setPausedMode(nextMode);
    setPausedUntil(hasFuturePauseExpiry ? pausedUntil : null);
  };
  const previewPolicies: Readonly<Record<string, ThreadGroupPolicy | undefined>> = {
    ...storedPolicies,
    [group.id]: draftPolicy,
  };
  const effectivePolicy = resolveEffectiveGroupPolicy(group, previewPolicies);
  const parentCount = group.parents?.length ?? 0;

  const bulkTargetThreads = threads.filter((thread) => {
    if (thread.environmentId !== environmentId || !thread.group) return false;
    if (isThreadSettledForBulkOrAuto(thread)) return false;
    if (!threadGroupContainsId(thread.group, group.id)) return false;
    if (thread.group.id !== group.id) {
      const memberEffective = resolveEffectiveGroupPolicy(thread.group, previewPolicies);
      if (memberEffective.overriddenByGroupId && memberEffective.overriddenByGroupId !== group.id) {
        return false;
      }
    }
    return true;
  });

  const ruleEntries = Object.entries(modelRules);
  const warnCount = ruleEntries.filter(([, state]) => state === "warn").length;
  const blockCount = ruleEntries.filter(([, state]) => state === "block").length;

  const getModelPolicyBadge = (instanceId: ProviderInstanceId, model: string): ModelPolicyBadge => {
    const qualifiedKey = `${instanceId}:${model}`;
    const state: ThreadGroupModelPolicyState = Object.hasOwn(modelRules, qualifiedKey)
      ? modelRules[qualifiedKey]!
      : Object.hasOwn(effectivePolicy.modelRules, qualifiedKey)
        ? effectivePolicy.modelRules[qualifiedKey]!
        : "allow";
    return {
      state,
      reason: Object.hasOwn(modelRules, qualifiedKey)
        ? `Set here: ${POLICY_STATE_LABELS[state]}. Click to cycle.`
        : state === "allow"
          ? "Allowed by default. Click to cycle."
          : `Inherited: ${POLICY_STATE_LABELS[state]}. Click to override.`,
    };
  };

  const handleCycleModelPolicy = (instanceId: ProviderInstanceId, model: string) => {
    const qualifiedKey = `${instanceId}:${model}`;
    const current = Object.hasOwn(modelRules, qualifiedKey)
      ? modelRules[qualifiedKey]!
      : Object.hasOwn(effectivePolicy.modelRules, qualifiedKey)
        ? effectivePolicy.modelRules[qualifiedKey]!
        : "allow";
    const next = NEXT_POLICY_STATE[current];
    setModelRules((prev) => {
      const updated = { ...prev };
      if (
        next === "allow" &&
        mode === "inherit" &&
        !Object.hasOwn(effectivePolicy.modelRules, qualifiedKey)
      ) {
        delete updated[qualifiedKey];
      } else {
        updated[qualifiedKey] = next;
      }
      return updated;
    });
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      await updateSettings({
        threadGroupPolicies: {
          [group.id]: draftPolicy,
        },
      });
      toastManager.add({
        type: "success",
        title: gt`Group policy saved`,
        description: gt`Updated policy for ${{ name: group.name }}.`,
      });
      onOpenChange(false);
    } catch {
      toastManager.add({
        type: "error",
        title: gt`Could not save group policy`,
        description: gt`Try saving again.`,
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleReset = async () => {
    setIsSaving(true);
    try {
      await updateSettings({
        threadGroupPolicies: {
          [group.id]: null,
        },
      });
      const reset = emptyPolicy();
      setMode(reset.mode);
      setModelRules({});
      setEffortCeiling(reset.effortCeiling);
      setAutoRoutingDefault(reset.autoRoutingDefault);
      setDefaultModelSelection(reset.defaultModelSelection);
      setPausedMode(reset.pausedMode);
      setPausedUntil(reset.pausedUntil);
      toastManager.add({
        type: "success",
        title: gt`Group policy cleared`,
        description: gt`${{ name: group.name }} now inherits parent defaults.`,
      });
    } catch {
      toastManager.add({
        type: "error",
        title: gt`Could not clear group policy`,
        description: gt`Try again.`,
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleBulkApply = async () => {
    if (bulkTargetThreads.length === 0) return;
    setIsApplying(true);
    try {
      await updateSettings({
        threadGroupPolicies: {
          [group.id]: draftPolicy,
        },
      });
      let appliedCount = 0;
      let failedCount = 0;
      await Promise.all(
        bulkTargetThreads.map(async (thread) => {
          const baseSelection = defaultModelSelection ?? thread.modelSelection;
          const nextSelection = clampSelectionEffort(baseSelection, effortCeiling);
          const result = await setModelSelection({
            environmentId: thread.environmentId,
            input: {
              threadId: thread.id,
              modelSelection: nextSelection,
            },
          });
          if (result._tag === "Success") appliedCount += 1;
          else failedCount += 1;
        }),
      );
      toastManager.add({
        type: failedCount > 0 ? "warning" : "success",
        title:
          failedCount > 0
            ? gt`Applied to ${{ applied: appliedCount }} threads (${{ failed: failedCount }} failed)`
            : gt`Applied policy to ${{ count: appliedCount }} active threads`,
        description: gt`Settled, archived, and deleted threads were skipped.`,
      });
    } catch {
      toastManager.add({
        type: "error",
        title: gt`Bulk apply failed`,
        description: gt`Could not update active threads in this group.`,
      });
    } finally {
      setIsApplying(false);
    }
  };

  const breadcrumb = threadGroupBreadcrumb(group);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <ShieldCheckIcon className="size-4 text-primary" aria-hidden="true" />
              <span>{gt`Group policy: ${{ name: group.name }}`}</span>
            </span>
          </DialogTitle>
          <DialogDescription>
            {parentCount > 0
              ? gt`Configure model rules and defaults for ${{ breadcrumb }}.`
              : gt`Configure model rules, effort ceiling, and auto-routing defaults for this group.`}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-5">
            {/* 2B Inherit / Full Override toggle (inherit ON by default) */}
            <div className="flex items-start justify-between gap-4 rounded-lg border border-border/70 bg-muted/25 p-3">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <Label htmlFor="group-policy-inherit">{gt`Inherit parent rules`}</Label>
                  {mode === "override" ? (
                    <Badge variant="warning" size="sm">
                      {gt`Override`}
                    </Badge>
                  ) : null}
                </div>
                <p className="text-xs text-muted-foreground">
                  {mode === "inherit"
                    ? gt`Inherits parent model rules, effort ceiling, and defaults. Closer rules win per model.`
                    : gt`Full override active: ancestor rules, effort ceilings, and defaults do not apply to this group.`}
                </p>
              </div>
              <Switch
                id="group-policy-inherit"
                checked={mode === "inherit"}
                onCheckedChange={(checked) => setMode(checked ? "inherit" : "override")}
              />
            </div>

            {/* Native Model Picker in 3-state policy-cycle mode */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label>{gt`Default model & per-model rules`}</Label>
                <div className="flex items-center gap-1.5">
                  {warnCount > 0 ? (
                    <Badge variant="warning" size="sm">
                      {gt`${{ count: warnCount }} warn`}
                    </Badge>
                  ) : null}
                  {blockCount > 0 ? (
                    <Badge variant="error" size="sm">
                      {gt`${{ count: blockCount }} block`}
                    </Badge>
                  ) : null}
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                {gt`Select a default model for this group or click any row pill to cycle Allow -> Soft Warn -> Block.`}
              </p>
              {activeSelection ? (
                <div className="flex items-center gap-2">
                  <ProviderModelPicker
                    environmentId={environmentId}
                    activeInstanceId={activeSelection.instanceId}
                    model={activeSelection.model}
                    lockedProvider={null}
                    instanceEntries={instanceEntries}
                    modelOptionsByInstance={modelOptionsByInstance}
                    settingLabel={gt`Group default model`}
                    {...(defaultModelSelection
                      ? {}
                      : {
                          triggerLabel:
                            mode === "inherit" && effectivePolicy.defaultModelSelection
                              ? gt`Inherit parent (${{ model: effectivePolicy.defaultModelSelection.model }})`
                              : gt`Inherit from parent / global default`,
                        })}
                    triggerClassName="max-w-none w-full flex-1 justify-between rounded-md border border-border/80 bg-background/60 px-2.5 text-sm hover:bg-accent/40"
                    getModelPolicyBadge={getModelPolicyBadge}
                    onCycleModelPolicy={handleCycleModelPolicy}
                    onInstanceModelChange={(instanceId, model) =>
                      setDefaultModelSelection(createModelSelection(instanceId, model))
                    }
                  />
                  {defaultModelSelection ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost-muted"
                      onClick={() => setDefaultModelSelection(null)}
                    >
                      {gt`Clear`}
                    </Button>
                  ) : null}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {gt`No providers available on this environment.`}
                </p>
              )}
            </div>

            {/* Effort ceiling via shared PickerSlider */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label>{gt`Effort ceiling`}</Label>
                <span className="text-xs text-muted-foreground">
                  {effortCeiling === null
                    ? gt`No limit`
                    : gt`Clamped at ${{ level: effortCeiling }}`}
                </span>
              </div>
              <PickerSlider
                label={gt`Effort ceiling`}
                stops={EFFORT_CEILING_STOPS.map((stop) => ({
                  label: m(stop.label),
                  description: m(stop.description),
                }))}
                index={effortCeilingIndex(effortCeiling)}
                onChange={(index) => {
                  const stop = EFFORT_CEILING_STOPS[index];
                  if (stop) setEffortCeiling(stop.value);
                }}
              />
            </div>

            {/* Auto routing default toggle */}
            <div className="flex items-start justify-between gap-4 rounded-lg border border-border/70 bg-muted/25 p-3">
              <div className="space-y-0.5">
                <div className="flex items-center gap-1.5">
                  <RouteIcon className="size-3.5 text-primary" aria-hidden="true" />
                  <Label htmlFor="group-policy-auto-default">{gt`Auto routing default`}</Label>
                </div>
                <p className="text-xs text-muted-foreground">
                  {gt`Threads in this group start in auto mode unless manually pinned to a model.`}
                </p>
              </div>
              <Switch
                id="group-policy-auto-default"
                checked={autoRoutingDefault}
                onCheckedChange={(checked) => setAutoRoutingDefault(Boolean(checked))}
              />
            </div>

            {/* Quota guard pause / throttle toggle */}
            <div className="space-y-3 rounded-lg border border-border/70 bg-muted/25 p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-0.5">
                  <Label>{gt`Quota guard`}</Label>
                  <p className="text-xs text-muted-foreground">
                    {activePauseMode === "block"
                      ? hasFuturePauseExpiry
                        ? gt`New runs are blocked until ${{ time: formatPauseExpiry(pausedUntilMs) }}.`
                        : gt`New runs are blocked until resumed.`
                      : activePauseMode === "throttle"
                        ? hasFuturePauseExpiry
                          ? gt`Effort is clamped to Low until ${{ time: formatPauseExpiry(pausedUntilMs) }}.`
                          : gt`Effort is clamped to Low until resumed.`
                        : gt`Runs follow model rules and effort ceiling.`}
                  </p>
                </div>
                {activePauseMode === "block" ? (
                  <Badge variant="error" size="sm">
                    <PauseCircleIcon aria-hidden="true" />
                    {gt`Paused (blocks new runs)`}
                  </Badge>
                ) : activePauseMode === "throttle" ? (
                  <Badge variant="warning" size="sm">
                    <GaugeIcon aria-hidden="true" />
                    {gt`Throttled (Low effort)`}
                  </Badge>
                ) : (
                  <Badge variant="success" size="sm">
                    <PlayCircleIcon aria-hidden="true" />
                    {gt`Active`}
                  </Badge>
                )}
              </div>
              <div
                role="group"
                aria-label={gt`Quota guard mode`}
                className="grid grid-cols-3 gap-1 rounded-md bg-muted/60 p-1"
              >
                <button
                  type="button"
                  data-testid="group-policy-pause-active"
                  aria-pressed={activePauseMode === null}
                  onClick={() => handleSelectPauseMode(null)}
                  className={
                    activePauseMode === null
                      ? "flex cursor-pointer items-center justify-center gap-1.5 rounded bg-background px-2 py-1.5 text-xs font-medium text-foreground shadow-xs ring-1 ring-border/70 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      : "flex cursor-pointer items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  }
                >
                  <PlayCircleIcon className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{gt`Active`}</span>
                </button>
                <button
                  type="button"
                  data-testid="group-policy-pause-throttle"
                  aria-pressed={activePauseMode === "throttle"}
                  onClick={() => handleSelectPauseMode("throttle")}
                  className={
                    activePauseMode === "throttle"
                      ? "flex cursor-pointer items-center justify-center gap-1.5 rounded bg-warning/15 px-2 py-1.5 text-xs font-medium text-warning-foreground ring-1 ring-warning/35 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      : "flex cursor-pointer items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  }
                >
                  <GaugeIcon className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{gt`Soft throttle (Low)`}</span>
                </button>
                <button
                  type="button"
                  data-testid="group-policy-pause-block"
                  aria-pressed={activePauseMode === "block"}
                  onClick={() => handleSelectPauseMode("block")}
                  className={
                    activePauseMode === "block"
                      ? "flex cursor-pointer items-center justify-center gap-1.5 rounded bg-destructive/15 px-2 py-1.5 text-xs font-medium text-destructive-foreground ring-1 ring-destructive/35 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      : "flex cursor-pointer items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  }
                >
                  <PauseCircleIcon className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{gt`Pause (Block)`}</span>
                </button>
              </div>
            </div>

            {/* Safe bulk-apply bar */}
            <div className="flex items-center justify-between gap-3 rounded-lg border border-border/70 px-3 py-2.5">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-sm font-medium">
                  <LayersIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  <span>{gt`Bulk apply to active threads`}</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {gt`Always ignores settled, archived, and deleted threads.`}
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isApplying || isSaving || bulkTargetThreads.length === 0}
                onClick={() => void handleBulkApply()}
              >
                <PlayIcon className="size-3.5" aria-hidden="true" />
                {gt`Apply to active threads (${{ count: bulkTargetThreads.length }})`}
              </Button>
            </div>
          </div>
        </DialogPanel>

        <DialogFooter className="justify-between">
          <div>
            {storedPolicy ? (
              <Button
                type="button"
                variant="ghost-muted"
                size="sm"
                disabled={isSaving || isApplying}
                onClick={() => void handleReset()}
              >
                <RotateCcwIcon className="size-3.5" aria-hidden="true" />
                {gt`Clear policy`}
              </Button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isSaving || isApplying}
              onClick={() => onOpenChange(false)}
            >
              {gt`Cancel`}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={isSaving || isApplying}
              onClick={() => void handleSave()}
            >
              {isSaving ? gt`Saving...` : gt`Save policy`}
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
