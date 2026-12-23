import { T, useGT, Var } from "gt-react";
import {
  AlertTriangleIcon,
  BanIcon,
  CheckCircle2Icon,
  PlusIcon,
  RotateCcwIcon,
  ShieldAlertIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { cn } from "../../lib/utils";
import { projectColorSwatchClass } from "./KanbanBoardView";
import {
  projectPolicyKey,
  resolveProjectPolicy,
  type GlobalModelPolicyPatch,
  type ProjectModelPolicy,
  type ProjectModelPolicyState,
} from "./projectPolicyStore";
import type { KanbanProjectCard } from "./projectWasteModel";

export type ModelPolicyDialogTarget =
  | { readonly kind: "project"; readonly project: KanbanProjectCard }
  | { readonly kind: "global" };

function parsePatterns(items: ReadonlyArray<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function togglePattern(list: ReadonlyArray<string>, value: string): string[] {
  const needle = value.trim().toLowerCase();
  if (!needle) return [...list];
  const exists = list.some((item) => item.trim().toLowerCase() === needle);
  if (exists) {
    return list.filter((item) => item.trim().toLowerCase() !== needle);
  }
  return parsePatterns([...list, value]);
}

function removePattern(list: ReadonlyArray<string>, value: string): string[] {
  const needle = value.trim().toLowerCase();
  return list.filter((item) => item.trim().toLowerCase() !== needle);
}

function hasPattern(list: ReadonlyArray<string>, value: string): boolean {
  const needle = value.trim().toLowerCase();
  return list.some((item) => item.trim().toLowerCase() === needle);
}

function ProjectPolicyForm({
  project,
  existingPolicy,
  detectedModels,
  onClose,
  onSave,
}: {
  readonly project: KanbanProjectCard;
  readonly existingPolicy: ProjectModelPolicy | null;
  readonly detectedModels: ReadonlyArray<string>;
  readonly onClose: () => void;
  readonly onSave: (key: string, policy: ProjectModelPolicy | null) => void;
}) {
  const gt = useGT();
  const [allowed, setAllowed] = useState<string[]>([...(existingPolicy?.allowedModels ?? [])]);
  const [blocked, setBlocked] = useState<string[]>([...(existingPolicy?.blockedModels ?? [])]);
  const [allowedDraft, setAllowedDraft] = useState("");
  const [blockedDraft, setBlockedDraft] = useState("");
  const [maxTokensText, setMaxTokensText] = useState(
    existingPolicy?.maxTokensPerRun ? String(existingPolicy.maxTokensPerRun) : "",
  );
  const [notes, setNotes] = useState(existingPolicy?.notes ?? "");
  const [error, setError] = useState<string | null>(null);

  const policyKey = projectPolicyKey(project.environmentId, project.projectId ?? project.key);

  const handleAddAllowed = () => {
    const trimmed = allowedDraft.trim();
    if (!trimmed) return;
    setAllowed((prev) => parsePatterns([...prev, trimmed]));
    setBlocked((prev) => removePattern(prev, trimmed));
    setAllowedDraft("");
  };

  const handleAddBlocked = () => {
    const trimmed = blockedDraft.trim();
    if (!trimmed) return;
    setBlocked((prev) => parsePatterns([...prev, trimmed]));
    setAllowed((prev) => removePattern(prev, trimmed));
    setBlockedDraft("");
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedMax = maxTokensText.replace(/[\s,_]/g, "");
    let maxTokensPerRun: number | undefined;
    if (cleanedMax.length > 0) {
      const parsed = Number(cleanedMax);
      if (!Number.isFinite(parsed) || Math.round(parsed) < 1) {
        setError(gt`Enter a positive max tokens per run value.`);
        return;
      }
      maxTokensPerRun = Math.round(parsed);
    }
    const nextPolicy: ProjectModelPolicy = {
      allowedModels: parsePatterns(allowed),
      blockedModels: parsePatterns(blocked),
      ...(maxTokensPerRun ? { maxTokensPerRun } : {}),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
    };
    onSave(policyKey, nextPolicy);
    onClose();
  };

  return (
    <form className="flex min-h-0 flex-1 flex-col overflow-hidden" onSubmit={handleSubmit}>
      <DialogHeader>
        <DialogTitle>
          <span className="flex items-center gap-2 text-base">
            <span
              aria-hidden
              className={cn(
                "size-2.5 shrink-0 rounded-full",
                projectColorSwatchClass(project.color),
              )}
            />
            <ShieldAlertIcon className="size-4 text-muted-foreground" aria-hidden />
            <T>
              Model policy · <Var>{project.title}</Var>
            </T>
          </span>
        </DialogTitle>
        <DialogDescription>
          <T>
            Flag unexpected or expensive models on this project immediately. Empty allowed list
            inherits global defaults.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-4 py-1">
          {detectedModels.length > 0 ? (
            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-foreground">
                <T>Quick-toggle detected models</T>
              </span>
              <div className="flex flex-wrap gap-1.5">
                {detectedModels.map((model) => {
                  const isAllowed = hasPattern(allowed, model);
                  const isBlocked = hasPattern(blocked, model);
                  return (
                    <div
                      key={model}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-md border px-1.5 py-1 font-mono text-2xs",
                        isBlocked
                          ? "border-destructive/50 bg-destructive/12 text-destructive-foreground"
                          : isAllowed
                            ? "border-success/50 bg-success/12 text-success-foreground"
                            : "bg-muted/35 text-foreground",
                      )}
                    >
                      <span className="max-w-44 truncate">{model}</span>
                      <button
                        type="button"
                        aria-label={gt`Allow ${{ model }}`}
                        aria-pressed={isAllowed}
                        onClick={() => {
                          setAllowed((prev) => togglePattern(prev, model));
                          if (!isAllowed) setBlocked((prev) => removePattern(prev, model));
                        }}
                        className={cn(
                          "inline-flex size-5 cursor-pointer items-center justify-center rounded outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          isAllowed
                            ? "bg-success text-white"
                            : "text-muted-foreground hover:bg-accent hover:text-foreground",
                        )}
                      >
                        <CheckCircle2Icon className="size-3" aria-hidden />
                      </button>
                      <button
                        type="button"
                        aria-label={gt`Block ${{ model }}`}
                        aria-pressed={isBlocked}
                        onClick={() => {
                          setBlocked((prev) => togglePattern(prev, model));
                          if (!isBlocked) setAllowed((prev) => removePattern(prev, model));
                        }}
                        className={cn(
                          "inline-flex size-5 cursor-pointer items-center justify-center rounded outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          isBlocked
                            ? "bg-destructive text-white"
                            : "text-muted-foreground hover:bg-accent hover:text-foreground",
                        )}
                      >
                        <BanIcon className="size-3" aria-hidden />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="project-allowed-model">
              <T>Allowed models (slug or substring)</T>
            </Label>
            <div className="flex items-center gap-1.5">
              <Input
                id="project-allowed-model"
                font="mono"
                value={allowedDraft}
                onChange={(e) => setAllowedDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddAllowed();
                  }
                }}
                placeholder={gt`e.g. sonnet, gemini-2.5-flash`}
              />
              <Button type="button" size="sm" variant="outline" onClick={handleAddAllowed}>
                <PlusIcon />
                <T>Add</T>
              </Button>
            </div>
            {allowed.length > 0 ? (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {allowed.map((item) => (
                  <Badge key={item} size="sm" variant="success">
                    <CheckCircle2Icon aria-hidden />
                    <span className="font-mono">{item}</span>
                    <button
                      type="button"
                      aria-label={gt`Remove allowed ${{ model: item }}`}
                      onClick={() => setAllowed((prev) => removePattern(prev, item))}
                      className="cursor-pointer rounded hover:opacity-75"
                    >
                      <XIcon className="size-3" aria-hidden />
                    </button>
                  </Badge>
                ))}
              </div>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="project-blocked-model">
              <T>Blocked models (flagged as wrong model)</T>
            </Label>
            <div className="flex items-center gap-1.5">
              <Input
                id="project-blocked-model"
                font="mono"
                value={blockedDraft}
                onChange={(e) => setBlockedDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddBlocked();
                  }
                }}
                placeholder={gt`e.g. claude-opus, o3-pro`}
              />
              <Button type="button" size="sm" variant="outline" onClick={handleAddBlocked}>
                <PlusIcon />
                <T>Add</T>
              </Button>
            </div>
            {blocked.length > 0 ? (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {blocked.map((item) => (
                  <Badge key={item} size="sm" variant="error">
                    <BanIcon aria-hidden />
                    <span className="font-mono">{item}</span>
                    <button
                      type="button"
                      aria-label={gt`Remove blocked ${{ model: item }}`}
                      onClick={() => setBlocked((prev) => removePattern(prev, item))}
                      className="cursor-pointer rounded hover:opacity-75"
                    >
                      <XIcon className="size-3" aria-hidden />
                    </button>
                  </Badge>
                ))}
              </div>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="project-max-tok-run">
                <T>Max tokens per run (optional)</T>
              </Label>
              <Input
                id="project-max-tok-run"
                font="mono"
                inputMode="numeric"
                value={maxTokensText}
                onChange={(e) => {
                  setMaxTokensText(e.target.value);
                  setError(null);
                }}
                placeholder={gt`Uses global default`}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="project-policy-notes">
                <T>Notes (optional)</T>
              </Label>
              <Input
                id="project-policy-notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={gt`Why this project needs a rule…`}
              />
            </div>
          </div>

          {error ? (
            <p role="alert" className="text-xs font-medium text-destructive-foreground">
              {error}
            </p>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <div className="flex w-full items-center justify-between gap-2">
          {existingPolicy ? (
            <Button
              type="button"
              variant="destructive-outline"
              size="sm"
              onClick={() => {
                onSave(policyKey, null);
                onClose();
              }}
            >
              <Trash2Icon />
              <T>Remove policy</T>
            </Button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              <XIcon />
              <T>Cancel</T>
            </Button>
            <Button type="submit" size="sm">
              <ShieldAlertIcon />
              <T>Save policy</T>
            </Button>
          </div>
        </div>
      </DialogFooter>
    </form>
  );
}

function GlobalPolicyForm({
  state,
  detectedModels,
  onClose,
  onSaveGlobal,
  onResetDefaults,
}: {
  readonly state: ProjectModelPolicyState;
  readonly detectedModels: ReadonlyArray<string>;
  readonly onClose: () => void;
  readonly onSaveGlobal: (patch: GlobalModelPolicyPatch) => void;
  readonly onResetDefaults: () => void;
}) {
  const gt = useGT();
  const [defaultAllowed, setDefaultAllowed] = useState<string[]>([...state.defaultAllowedModels]);
  const [flaggedExpensive, setFlaggedExpensive] = useState<string[]>([
    ...state.flaggedExpensiveModels,
  ]);
  const [allowedDraft, setAllowedDraft] = useState("");
  const [expensiveDraft, setExpensiveDraft] = useState("");
  const [minCacheText, setMinCacheText] = useState(String(state.minCacheHitPercent));
  const [highTokText, setHighTokText] = useState(String(state.highTokensPerRunThreshold));
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const minCache = Number(minCacheText);
    if (!Number.isFinite(minCache) || minCache < 0 || minCache > 100) {
      setError(gt`Min cache hit must be between 0 and 100%.`);
      return;
    }
    const highTok = Number(highTokText.replace(/[\s,_]/g, ""));
    if (!Number.isFinite(highTok) || highTok <= 0) {
      setError(gt`High tokens per run threshold must be positive.`);
      return;
    }
    onSaveGlobal({
      defaultAllowedModels: parsePatterns(defaultAllowed),
      flaggedExpensiveModels: parsePatterns(flaggedExpensive),
      minCacheHitPercent: Math.round(minCache),
      highTokensPerRunThreshold: Math.round(highTok),
    });
    onClose();
  };

  return (
    <form className="flex min-h-0 flex-1 flex-col overflow-hidden" onSubmit={handleSubmit}>
      <DialogHeader>
        <DialogTitle>
          <span className="flex items-center gap-2 text-base">
            <ShieldAlertIcon className="size-4 text-muted-foreground" aria-hidden />
            <T>Global Model & Waste Policy</T>
          </span>
        </DialogTitle>
        <DialogDescription>
          <T>
            Baseline rules applied to every project without a custom override. Used to flag wrong
            models, low cache hits, and high token runs.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-4 py-1">
          {detectedModels.length > 0 ? (
            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-foreground">
                <T>Quick-toggle detected models</T>
              </span>
              <div className="flex flex-wrap gap-1.5">
                {detectedModels.map((model) => {
                  const isAllowed = hasPattern(defaultAllowed, model);
                  const isExpensive = hasPattern(flaggedExpensive, model);
                  return (
                    <div
                      key={model}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-md border px-1.5 py-1 font-mono text-2xs",
                        isExpensive
                          ? "border-warning/50 bg-warning/12 text-warning-foreground"
                          : isAllowed
                            ? "border-success/50 bg-success/12 text-success-foreground"
                            : "bg-muted/35 text-foreground",
                      )}
                    >
                      <span className="max-w-44 truncate">{model}</span>
                      <button
                        type="button"
                        aria-label={gt`Default allow ${{ model }}`}
                        aria-pressed={isAllowed}
                        onClick={() => setDefaultAllowed((prev) => togglePattern(prev, model))}
                        className={cn(
                          "inline-flex size-5 cursor-pointer items-center justify-center rounded outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          isAllowed
                            ? "bg-success text-white"
                            : "text-muted-foreground hover:bg-accent hover:text-foreground",
                        )}
                      >
                        <CheckCircle2Icon className="size-3" aria-hidden />
                      </button>
                      <button
                        type="button"
                        aria-label={gt`Flag expensive ${{ model }}`}
                        aria-pressed={isExpensive}
                        onClick={() => setFlaggedExpensive((prev) => togglePattern(prev, model))}
                        className={cn(
                          "inline-flex size-5 cursor-pointer items-center justify-center rounded outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          isExpensive
                            ? "bg-warning text-black"
                            : "text-muted-foreground hover:bg-accent hover:text-foreground",
                        )}
                      >
                        <AlertTriangleIcon className="size-3" aria-hidden />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="global-allowed-model">
              <T>Default allowed models</T>
            </Label>
            <div className="flex items-center gap-1.5">
              <Input
                id="global-allowed-model"
                font="mono"
                value={allowedDraft}
                onChange={(e) => setAllowedDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (!allowedDraft.trim()) return;
                    setDefaultAllowed((prev) => parsePatterns([...prev, allowedDraft]));
                    setAllowedDraft("");
                  }
                }}
                placeholder={gt`Leave empty to allow all non-flagged`}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  if (!allowedDraft.trim()) return;
                  setDefaultAllowed((prev) => parsePatterns([...prev, allowedDraft]));
                  setAllowedDraft("");
                }}
              >
                <PlusIcon />
                <T>Add</T>
              </Button>
            </div>
            {defaultAllowed.length > 0 ? (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {defaultAllowed.map((item) => (
                  <Badge key={item} size="sm" variant="success">
                    <CheckCircle2Icon aria-hidden />
                    <span className="font-mono">{item}</span>
                    <button
                      type="button"
                      aria-label={gt`Remove default allowed ${{ model: item }}`}
                      onClick={() => setDefaultAllowed((prev) => removePattern(prev, item))}
                      className="cursor-pointer rounded hover:opacity-75"
                    >
                      <XIcon className="size-3" aria-hidden />
                    </button>
                  </Badge>
                ))}
              </div>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="global-expensive-model">
              <T>Flagged expensive models</T>
            </Label>
            <div className="flex items-center gap-1.5">
              <Input
                id="global-expensive-model"
                font="mono"
                value={expensiveDraft}
                onChange={(e) => setExpensiveDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (!expensiveDraft.trim()) return;
                    setFlaggedExpensive((prev) => parsePatterns([...prev, expensiveDraft]));
                    setExpensiveDraft("");
                  }
                }}
                placeholder={gt`e.g. claude-opus, o3-pro`}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  if (!expensiveDraft.trim()) return;
                  setFlaggedExpensive((prev) => parsePatterns([...prev, expensiveDraft]));
                  setExpensiveDraft("");
                }}
              >
                <PlusIcon />
                <T>Add</T>
              </Button>
            </div>
            {flaggedExpensive.length > 0 ? (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {flaggedExpensive.map((item) => (
                  <Badge key={item} size="sm" variant="warning">
                    <AlertTriangleIcon aria-hidden />
                    <span className="font-mono">{item}</span>
                    <button
                      type="button"
                      aria-label={gt`Remove flagged ${{ model: item }}`}
                      onClick={() => setFlaggedExpensive((prev) => removePattern(prev, item))}
                      className="cursor-pointer rounded hover:opacity-75"
                    >
                      <XIcon className="size-3" aria-hidden />
                    </button>
                  </Badge>
                ))}
              </div>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="global-min-cache">
                <T>Min cache hit (%)</T>
              </Label>
              <Input
                id="global-min-cache"
                font="mono"
                inputMode="numeric"
                value={minCacheText}
                onChange={(e) => {
                  setMinCacheText(e.target.value);
                  setError(null);
                }}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="global-high-tok-run">
                <T>High tokens per run threshold</T>
              </Label>
              <Input
                id="global-high-tok-run"
                font="mono"
                inputMode="numeric"
                value={highTokText}
                onChange={(e) => {
                  setHighTokText(e.target.value);
                  setError(null);
                }}
              />
            </div>
          </div>

          {error ? (
            <p role="alert" className="text-xs font-medium text-destructive-foreground">
              {error}
            </p>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <div className="flex w-full items-center justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              onResetDefaults();
              onClose();
            }}
          >
            <RotateCcwIcon />
            <T>Reset defaults</T>
          </Button>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              <XIcon />
              <T>Cancel</T>
            </Button>
            <Button type="submit" size="sm">
              <ShieldAlertIcon />
              <T>Save defaults</T>
            </Button>
          </div>
        </div>
      </DialogFooter>
    </form>
  );
}

export function ProjectModelPolicyDialog({
  target,
  policyState,
  detectedModels,
  onClose,
  onSaveProjectPolicy,
  onSaveGlobal,
  onResetDefaults,
}: {
  readonly target: ModelPolicyDialogTarget | null;
  readonly policyState: ProjectModelPolicyState;
  readonly detectedModels: ReadonlyArray<string>;
  readonly onClose: () => void;
  readonly onSaveProjectPolicy: (key: string, policy: ProjectModelPolicy | null) => void;
  readonly onSaveGlobal: (patch: GlobalModelPolicyPatch) => void;
  readonly onResetDefaults: () => void;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-lg">
        {target?.kind === "project" ? (
          <ProjectPolicyForm
            key={`project:${target.project.key}`}
            project={target.project}
            existingPolicy={
              target.project.projectId
                ? resolveProjectPolicy(
                    policyState,
                    target.project.environmentId,
                    target.project.projectId,
                  )
                : null
            }
            detectedModels={detectedModels}
            onClose={onClose}
            onSave={onSaveProjectPolicy}
          />
        ) : target?.kind === "global" ? (
          <GlobalPolicyForm
            key="global"
            state={policyState}
            detectedModels={detectedModels}
            onClose={onClose}
            onSaveGlobal={onSaveGlobal}
            onResetDefaults={onResetDefaults}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
