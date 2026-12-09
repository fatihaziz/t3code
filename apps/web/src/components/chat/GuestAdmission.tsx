import type { GuestShareId, ScopedThreadRef } from "@t3tools/contracts";
import { part, plural, useGT } from "gt-react";
import { CheckIcon, UserRoundPlusIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useDeadlinePassed } from "~/hooks/useDeadline";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useThreadShells } from "~/state/entities";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { canManageGuestShare, useCanManageGuestShare } from "./guestShareAvailability";

interface AdmissionTarget extends ScopedThreadRef {
  readonly shareId: GuestShareId;
  readonly expiresAt: string;
  readonly waitingCount: number;
}

function useAdmissionDecision({
  environmentId,
  threadId,
  shareId,
  expiresAt,
  waitingCount: count,
}: AdmissionTarget) {
  const gt = useGT();
  const canManage = useCanManageGuestShare(environmentId);
  const expired = useDeadlinePassed(Date.parse(expiresAt));
  const approve = useOrchestrationCommand(
    threadEnvironment.approveGuestShare,
    "approve guest connection",
    canManageGuestShare,
  );
  const close = useOrchestrationCommand(
    threadEnvironment.closeGuestShare,
    "decline guest connection",
    canManageGuestShare,
  );
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const decide = useStableCallback(async (allow: boolean) => {
    if (!canManage || inFlight.current || Date.now() >= Date.parse(expiresAt)) return;
    inFlight.current = true;
    setBusy(true);
    try {
      if (allow) await approve({ environmentId, input: { threadId, shareId } });
      else await close({ environmentId, input: { threadId, expectedShareId: shareId } });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  });
  const allowLabel =
    count === 0
      ? gt`Allow`
      : gt`${plural(
          { count },
          {
            one: part`Allow and send ${{ count }} waiting message`,
            other: part`Allow and send ${{ count }} waiting messages`,
          },
        )}`;
  return { available: canManage && !expired, allowLabel, declineLabel: gt`Decline`, busy, decide };
}

export function GuestAdmissionActions(target: AdmissionTarget) {
  const { available, allowLabel, declineLabel, busy, decide } = useAdmissionDecision(target);
  if (!available) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1" aria-busy={busy}>
      <Button size="xs" disabled={busy} onClick={() => void decide(true)}>
        <CheckIcon aria-hidden />
        {allowLabel}
      </Button>
      <Button size="xs" variant="outline" disabled={busy} onClick={() => void decide(false)}>
        <XIcon aria-hidden />
        {declineLabel}
      </Button>
    </span>
  );
}

export function GuestAdmissionToasts() {
  const threads = useThreadShells();
  // A reconnect can temporarily remove a shell. Keep dismissals for the lifetime of the invite.
  const [dismissals] = useState(() => new Map<string, number>());
  return threads.map(({ environmentId, id: threadId, title, source, pendingGuestMessageCount }) => {
    const request = source.pendingGuestConnection;
    if (!request) return null;
    const requestKey = JSON.stringify([environmentId, threadId, request.shareId]);
    return (
      <GuestAdmissionToast
        key={requestKey}
        requestKey={requestKey}
        dismissals={dismissals}
        environmentId={environmentId}
        threadId={threadId}
        threadTitle={title}
        waitingCount={pendingGuestMessageCount ?? 0}
        {...request}
      />
    );
  });
}

function GuestAdmissionToast({
  environmentId,
  threadId,
  shareId,
  guestName,
  threadTitle,
  expiresAt,
  waitingCount,
  requestKey,
  dismissals,
}: AdmissionTarget & {
  readonly guestName: string;
  readonly threadTitle: string;
  readonly requestKey: string;
  readonly dismissals: Map<string, number>;
}) {
  const { available, allowLabel, declineLabel, busy, decide } = useAdmissionDecision({
    environmentId,
    threadId,
    shareId,
    expiresAt,
    waitingCount,
  });
  const gt = useGT();
  const title = gt`${{ guestName }} wants to join ${{ threadTitle }}`;
  const toast = useRef<ReturnType<typeof toastManager.add> | null>(null);
  const closeToast = useStableCallback(() => {
    const id = toast.current;
    toast.current = null;
    if (id !== null) toastManager.close(id);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases this share's toast when its shell request disappears
  useEffect(() => closeToast, [closeToast]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- maintains one global toast per pending shell request
  useEffect(() => {
    for (const [key, deadline] of dismissals) {
      if (deadline <= Date.now()) dismissals.delete(key);
    }
    if (!available || dismissals.has(requestKey)) return closeToast();
    const options = {
      title,
      actionProps: {
        children: (
          <>
            <CheckIcon aria-hidden />
            {allowLabel}
          </>
        ),
        disabled: busy,
        onClick: () => void decide(true),
      },
      data: {
        leadingIcon: <UserRoundPlusIcon aria-hidden />,
        actionLayout: "stacked-end" as const,
        secondaryActionProps: {
          children: (
            <>
              <XIcon aria-hidden />
              {declineLabel}
            </>
          ),
          disabled: busy,
          onClick: () => void decide(false),
        },
      },
    };
    if (toast.current !== null) {
      toastManager.update(toast.current, options);
      return;
    }
    const id = toastManager.add({
      type: "info",
      ...options,
      timeout: 0,
      onClose: () => {
        if (toast.current === id) {
          toast.current = null;
          dismissals.set(requestKey, Date.parse(expiresAt));
        }
      },
    });
    toast.current = id;
  }, [
    expiresAt,
    available,
    allowLabel,
    declineLabel,
    busy,
    decide,
    requestKey,
    dismissals,
    title,
    closeToast,
  ]);
  return null;
}
