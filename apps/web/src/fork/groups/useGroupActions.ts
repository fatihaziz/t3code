import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { type M, mSource, msg, part, plural, useMessages } from "gt-react";
import { useState } from "react";

import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { useThreadActions } from "../../hooks/useThreadActions";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";

export type SnoozeDurationChoice =
  | { readonly kind: "minutes"; readonly minutes: number; readonly label: string }
  | { readonly kind: "until"; readonly iso: string; readonly label: string }
  | { readonly kind: "indefinite"; readonly label: string };

const INDEFINITE_PAUSE_MS = 365 * 24 * 60 * 60 * 1_000;

export function resolveSnoozeUntilIso(choice: SnoozeDurationChoice, nowMs = Date.now()): string {
  switch (choice.kind) {
    case "minutes":
      return new Date(nowMs + choice.minutes * 60 * 1_000).toISOString();
    case "until": {
      const parsed = Date.parse(choice.iso);
      if (Number.isFinite(parsed) && parsed > nowMs) return choice.iso;
      return new Date(nowMs + 60 * 60 * 1_000).toISOString();
    }
    case "indefinite":
      return new Date(nowMs + INDEFINITE_PAUSE_MS).toISOString();
  }
}

export function buildSnoozePresets(
  earliestPoolResetAt: string | null,
  resolve: M = mSource,
): SnoozeDurationChoice[] {
  const presets: SnoozeDurationChoice[] = [
    { kind: "minutes", minutes: 60, label: resolve(msg("1 hour")) },
    { kind: "minutes", minutes: 4 * 60, label: resolve(msg("4 hours")) },
    { kind: "minutes", minutes: 24 * 60, label: resolve(msg("Until tomorrow")) },
  ];
  if (earliestPoolResetAt && Date.parse(earliestPoolResetAt) > Date.now() + 60_000) {
    presets.push({
      kind: "until",
      iso: earliestPoolResetAt,
      label: resolve(msg("Until quota reset")),
    });
  }
  presets.push({ kind: "indefinite", label: resolve(msg("Indefinitely")) });
  return presets;
}

export function useGroupActions() {
  const messages = useMessages();
  const { snoozeThread, unsnoozeThread, settleThread } = useThreadActions();
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const runBatch = async (
    actionKey: string,
    shells: readonly EnvironmentThreadShell[],
    label: string,
    worker: (
      shell: EnvironmentThreadShell,
    ) => Promise<{ readonly ok: boolean; readonly error?: string }>,
  ): Promise<boolean> => {
    if (shells.length === 0) return false;
    setBusyKey(actionKey);
    try {
      const results = await Promise.all(shells.map((shell) => worker(shell)));
      const failed = results.filter((r) => !r.ok);
      if (failed.length > 0) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: messages(
              msg`${{ label }} (${{ failed: failed.length }}/${{ total: shells.length }} failed)`,
            ),
            description:
              failed[0]?.error ?? messages(msg("One or more threads could not be updated.")),
          }),
        );
        return false;
      }
      const count = shells.length;
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: label,
          description: messages(
            msg`Updated ${plural({ count }, { one: part`${{ count }} thread`, other: part`${{ count }} threads` })}.`,
          ),
        }),
      );
      return true;
    } finally {
      setBusyKey((prev) => (prev === actionKey ? null : prev));
    }
  };

  const pauseThreads = (
    actionKey: string,
    shells: readonly EnvironmentThreadShell[],
    untilIso?: string | null,
  ) => {
    const snoozedUntil =
      untilIso && Date.parse(untilIso) > Date.now()
        ? untilIso
        : new Date(Date.now() + INDEFINITE_PAUSE_MS).toISOString();
    return runBatch(actionKey, shells, messages(msg("Paused")), async (shell) => {
      const ref = scopeThreadRef(shell.environmentId, shell.id);
      if (threadRuntimeIsActive(shell.runtime)) {
        const stopRes = await interruptTurn({
          environmentId: shell.environmentId,
          input: { threadId: shell.id },
        });
        if (stopRes._tag === "Failure" && !isAtomCommandInterrupted(stopRes)) {
          return {
            ok: false,
            error:
              thrownErrorMessage(squashAtomCommandFailure(stopRes), messages) ??
              messages(msg("Could not stop active turn.")),
          };
        }
      }
      const snoozeRes = await snoozeThread(ref, snoozedUntil);
      if (snoozeRes._tag === "Failure" && !isAtomCommandInterrupted(snoozeRes)) {
        return {
          ok: false,
          error:
            thrownErrorMessage(squashAtomCommandFailure(snoozeRes), messages) ??
            messages(msg("Could not pause thread.")),
        };
      }
      return { ok: true };
    });
  };

  const snoozeThreads = (
    actionKey: string,
    shells: readonly EnvironmentThreadShell[],
    choice: SnoozeDurationChoice,
  ) => {
    const snoozedUntil = resolveSnoozeUntilIso(choice);
    return runBatch(
      actionKey,
      shells,
      messages(msg`Snoozed (${{ duration: choice.label.toLowerCase() }})`),
      async (shell) => {
        const res = await snoozeThread(scopeThreadRef(shell.environmentId, shell.id), snoozedUntil);
        if (res._tag === "Failure" && !isAtomCommandInterrupted(res)) {
          return {
            ok: false,
            error:
              thrownErrorMessage(squashAtomCommandFailure(res), messages) ??
              messages(msg("Could not snooze thread.")),
          };
        }
        return { ok: true };
      },
    );
  };

  const wakeThreads = (actionKey: string, shells: readonly EnvironmentThreadShell[]) =>
    runBatch(actionKey, shells, messages(msg("Resumed")), async (shell) => {
      const res = await unsnoozeThread(scopeThreadRef(shell.environmentId, shell.id));
      if (res._tag === "Failure" && !isAtomCommandInterrupted(res)) {
        return {
          ok: false,
          error:
            thrownErrorMessage(squashAtomCommandFailure(res), messages) ??
            messages(msg("Could not resume thread.")),
        };
      }
      return { ok: true };
    });

  const settleThreads = (actionKey: string, shells: readonly EnvironmentThreadShell[]) =>
    runBatch(actionKey, shells, messages(msg("Settled")), async (shell) => {
      const res = await settleThread(scopeThreadRef(shell.environmentId, shell.id));
      if (res._tag === "Failure" && !isAtomCommandInterrupted(res)) {
        return {
          ok: false,
          error:
            thrownErrorMessage(squashAtomCommandFailure(res), messages) ??
            messages(msg("Could not settle thread.")),
        };
      }
      return { ok: true };
    });

  return {
    busyKey,
    pauseThreads,
    snoozeThreads,
    wakeThreads,
    settleThreads,
  };
}
