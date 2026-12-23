import type { GroupQuotaKind } from "@t3tools/shared/groupMetrics";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { SlidersHorizontalIcon, Trash2Icon, XIcon } from "lucide-react";
import { useState } from "react";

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
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { poolShortName } from "./groupFormatting";
import type { GroupViewItem, PoolViewItem } from "./groupMetricsViewModel";
import type { GroupPriority, GroupQuotaRule } from "./groupQuotaStore";

const KIND_OPTIONS: ReadonlyArray<{ readonly value: GroupQuotaKind; readonly label: string }> = [
  { value: "weekly_percent", label: msg("% of weekly pool") },
  { value: "period_idr", label: msg("Period spend (IDR)") },
  { value: "period_usd", label: msg("Period spend (USD)") },
  { value: "period_tokens", label: msg("Total tokens") },
];

const PRIORITY_OPTIONS: ReadonlyArray<{ readonly value: GroupPriority; readonly label: string }> = [
  { value: "high", label: msg("High") },
  { value: "normal", label: msg("Normal") },
  { value: "low", label: msg("Low") },
];

function GroupQuotaDialogForm({
  group,
  pools,
  profileName,
  onClose,
  onSave,
}: {
  readonly group: GroupViewItem;
  readonly pools: ReadonlyArray<PoolViewItem>;
  readonly profileName: string;
  readonly onClose: () => void;
  readonly onSave: (groupId: string | null, rule: GroupQuotaRule | null) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [kind, setKind] = useState<GroupQuotaKind>(group.rule?.kind ?? "weekly_percent");
  const [limitText, setLimitText] = useState(group.rule ? String(group.rule.limit) : "25");
  const [warnText, setWarnText] = useState(group.rule ? String(group.rule.warnPercent) : "80");
  const [poolKey, setPoolKey] = useState(group.rule?.poolKey ?? group.topPoolKey ?? "all");
  const [priority, setPriority] = useState<GroupPriority>(group.rule?.priority ?? "normal");
  const [error, setError] = useState<string | null>(null);

  const poolKeys = [...new Set(pools.map((p) => p.poolKey))];

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = limitText.replace(/[\s,_]/g, "");
    const limit = Number(normalized);
    if (!Number.isFinite(limit) || limit <= 0) {
      setError(gt`Enter a positive quota limit.`);
      return;
    }
    const warn = Number(warnText);
    const clampedWarn = Number.isFinite(warn) ? Math.max(1, Math.min(100, Math.round(warn))) : 80;
    const rule: GroupQuotaRule = {
      kind,
      limit,
      warnPercent: clampedWarn,
      priority,
      ...(kind === "weekly_percent" && poolKey !== "all" ? { poolKey } : {}),
    };
    onSave(group.groupId, rule);
    onClose();
  };

  return (
    <form onSubmit={handleSubmit}>
      <DialogHeader>
        <DialogTitle>
          <span className="flex items-center gap-2 text-base">
            <SlidersHorizontalIcon className="size-4 text-muted-foreground" aria-hidden />
            <T>
              Quota cap · <Var>{group.label}</Var>
            </T>
          </span>
        </DialogTitle>
        <DialogDescription>
          <T>
            Saved in profile{" "}
            <span className="font-medium text-foreground">
              <Var>{profileName}</Var>
            </span>
            . Exceeding a cap highlights the group and lets you pause or snooze with one click.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-4 py-1">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="group-quota-kind">
              <T>Metric</T>
            </Label>
            <Select value={kind} onValueChange={(v) => v && setKind(v as GroupQuotaKind)}>
              <SelectTrigger id="group-quota-kind">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {KIND_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {messages(opt.label)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          {kind === "weekly_percent" ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="group-quota-pool">
                <T>Pool</T>
              </Label>
              <Select value={poolKey} onValueChange={(v) => v && setPoolKey(v)}>
                <SelectTrigger id="group-quota-pool">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="all">
                    <T>All pools</T>
                  </SelectItem>
                  {poolKeys.map((k) => (
                    <SelectItem key={k} value={k}>
                      {poolShortName(k, messages)} ({k})
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="group-quota-limit">
                <T>
                  Limit{" "}
                  <span className="font-normal text-muted-foreground">
                    (
                    <Var>
                      {kind === "weekly_percent"
                        ? "%"
                        : kind === "period_idr"
                          ? "IDR"
                          : kind === "period_usd"
                            ? "USD"
                            : gt`tokens`}
                    </Var>
                    )
                  </span>
                </T>
              </Label>
              <Input
                id="group-quota-limit"
                font="mono"
                inputMode="decimal"
                value={limitText}
                onChange={(e) => {
                  setLimitText(e.target.value);
                  setError(null);
                }}
                placeholder={
                  kind === "period_idr" ? "250000" : kind === "period_tokens" ? "5000000" : "25"
                }
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="group-quota-warn">
                <T>Warn at (%)</T>
              </Label>
              <Input
                id="group-quota-warn"
                font="mono"
                inputMode="numeric"
                value={warnText}
                onChange={(e) => setWarnText(e.target.value)}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="group-quota-priority">
              <T>Priority</T>
            </Label>
            <Select value={priority} onValueChange={(v) => v && setPriority(v as GroupPriority)}>
              <SelectTrigger id="group-quota-priority">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {PRIORITY_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {messages(opt.label)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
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
          {group.rule ? (
            <Button
              type="button"
              variant="destructive-outline"
              size="sm"
              onClick={() => {
                onSave(group.groupId, null);
                onClose();
              }}
            >
              <Trash2Icon />
              <T>Remove cap</T>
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
              <SlidersHorizontalIcon />
              <T>Save quota</T>
            </Button>
          </div>
        </div>
      </DialogFooter>
    </form>
  );
}

export function GroupQuotaDialog({
  group,
  pools,
  profileName,
  onClose,
  onSave,
}: {
  readonly group: GroupViewItem | null;
  readonly pools: ReadonlyArray<PoolViewItem>;
  readonly profileName: string;
  readonly onClose: () => void;
  readonly onSave: (groupId: string | null, rule: GroupQuotaRule | null) => void;
}) {
  return (
    <Dialog open={group !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-md">
        {group ? (
          <GroupQuotaDialogForm
            key={`${group.key}:${group.rule ? `${group.rule.kind}:${group.rule.limit}` : "none"}`}
            group={group}
            pools={pools}
            profileName={profileName}
            onClose={onClose}
            onSave={onSave}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
