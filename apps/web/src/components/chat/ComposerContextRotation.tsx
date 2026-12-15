import { mSource, msg } from "gt-react";
import { FileTextIcon, RotateCcwIcon, SquarePenIcon, TriangleAlertIcon } from "lucide-react";

import type { MessageResolver } from "../../i18n/messages";
import type { ContextRotationLevel } from "../../lib/contextRotation";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

export function contextRotationBannerItem(
  {
    level,
    tokensLabel,
    limitLabel,
    summarizeDisabled = false,
    compacting = false,
    sending = false,
    onSummarizeDecisions,
    onFreshSession,
    onNewThread,
    onDismiss,
  }: {
    readonly level: Exclude<ContextRotationLevel, "none">;
    readonly tokensLabel: string;
    readonly limitLabel: string;
    readonly summarizeDisabled?: boolean | undefined;
    readonly compacting?: boolean | undefined;
    readonly sending?: boolean | undefined;
    readonly onSummarizeDecisions: () => void;
    readonly onFreshSession?: (() => void) | undefined;
    readonly onNewThread?: (() => void) | undefined;
    readonly onDismiss: () => void;
  },
  resolve: MessageResolver = mSource,
): ComposerBannerStackItem {
  const title =
    level === "error"
      ? resolve(msg`Context reached ${{ tokens: tokensLabel }} / ${{ limit: limitLabel }}`)
      : resolve(msg`Context at ${{ tokens: tokensLabel }} / ${{ limit: limitLabel }}`);
  const busy = compacting || sending;
  return {
    id: "context-rotation",
    group: "attention",
    variant: level,
    icon: <TriangleAlertIcon aria-hidden="true" />,
    title,
    description: resolve(
      msg("Summarize decisions and rotate to a fresh thread before compaction drains context."),
    ),
    actions: (
      <>
        <Button
          size="xs"
          variant="ghost"
          disabled={summarizeDisabled}
          aria-busy={busy || undefined}
          onClick={onSummarizeDecisions}
        >
          {busy ? (
            <Spinner aria-hidden="true" />
          ) : (
            <FileTextIcon className="size-3.5" aria-hidden="true" />
          )}
          {compacting ? resolve(msg("Compacting…")) : resolve(msg("Summarize decisions"))}
        </Button>
        {onFreshSession ? (
          <Button size="xs" variant="ghost" onClick={onFreshSession}>
            <RotateCcwIcon className="size-3.5" aria-hidden="true" />
            {resolve(msg("Fresh session"))}
          </Button>
        ) : onNewThread ? (
          <Button size="xs" variant="ghost" onClick={onNewThread}>
            <SquarePenIcon className="size-3.5" aria-hidden="true" />
            {resolve(msg("New thread"))}
          </Button>
        ) : null}
      </>
    ),
    dismissLabel: resolve(msg("Dismiss context rotation notice")),
    onDismiss,
  };
}
