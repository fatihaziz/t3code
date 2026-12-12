import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  pendingGuestConnection,
  pendingGuestMessageCount,
  type ChatAttachment,
  type ScopedThreadRef,
  type ThreadGuestMessage,
  type ThreadGuestShare,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { useDeadlinePassed } from "../../state/threadList.ts";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, confirm } from "../../ui/uikit.ts";
import { GuestMessageName, guestPendingBorderColor } from "./guestMessageStyle.tsx";

const NO_GUEST_SHARE_ATOM = Atom.make<ThreadGuestShare | null>(null);

function guestShareAtom(ref: ScopedThreadRef) {
  let previous: ThreadGuestShare | null = null;
  return Atom.make((get) => {
    const next =
      get(environmentThreadDetails.threadAtom(ref))?.projection.thread.guestShare ?? null;
    if (next === previous) return previous;
    if (JSON.stringify(next) !== JSON.stringify(previous)) previous = next;
    return previous;
  });
}

export function useThreadGuestShare(threadRef: ScopedThreadRef | null): ThreadGuestShare | null {
  const shareAtom = useMemo(
    () => (threadRef === null ? NO_GUEST_SHARE_ATOM : guestShareAtom(threadRef)),
    [threadRef],
  );
  return useAtomValue(shareAtom);
}

function alertOnFailure(failureTitle: string, result: AtomCommandResult<unknown, unknown>) {
  if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
    const error = squashAtomCommandFailure(result);
    alert(failureTitle, errorDisplayMessage(error, mNow) ?? mNow(msg("Try again.")));
  }
}

/**
 * apps/mobile's ThreadGuestShareBar: owner controls for an active guest link above the composer.
 */
export function ThreadGuestShareBar(props: {
  readonly threadRef: ScopedThreadRef;
  readonly canOperateThread: boolean;
}) {
  const { threadRef } = props;
  const theme = useTheme();
  const m = useMessages();
  const share = useThreadGuestShare(threadRef);
  const environmentId = threadRef?.environmentId ?? null;
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canReadThread = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canManageShare = props.canOperateThread && canWriteAccess && canReadThread;
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const expired = useDeadlinePassed(share === null ? null : Date.parse(share.expiresAt));
  if (threadRef === null || !share) return null;

  const pending = expired ? undefined : pendingGuestConnection(share);
  const updateShare = async (action: "allow" | "decline" | "stop") => {
    if (
      !canManageShare ||
      inFlight.current ||
      (action !== "stop" && Date.parse(share.expiresAt) <= Date.now())
    ) {
      return;
    }
    inFlight.current = true;
    setBusy(true);
    try {
      const result =
        action === "allow"
          ? await runAtomCommand(
              appAtomRegistry,
              threadEnvironment.approveGuestShare,
              {
                environmentId: threadRef.environmentId,
                input: { threadId: threadRef.threadId, shareId: share.id },
              },
              { reportFailure: false },
            )
          : await runAtomCommand(
              appAtomRegistry,
              threadEnvironment.closeGuestShare,
              {
                environmentId: threadRef.environmentId,
                input: { threadId: threadRef.threadId, expectedShareId: share.id },
              },
              { reportFailure: false },
            );
      alertOnFailure(
        action === "allow"
          ? mNow(msg("Could not allow guest"))
          : action === "decline"
            ? mNow(msg("Could not decline guest"))
            : mNow(msg("Could not stop sharing")),
        result,
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const stopSharing = async () => {
    const confirmed = await confirm({
      title: m(msg("Stop sharing?")),
      message: m(msg("The guest loses access and the link stops working.")),
      confirmText: m(msg("Stop sharing")),
      destructive: true,
    });
    if (confirmed) await updateShare("stop");
  };

  if (pending !== undefined) {
    return (
      <View layout={{ gap: 8, paddingLeft: 4, paddingRight: 4, paddingBottom: 4 }}>
        <View layout={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
          <Icon name="person.2" size={14} color={theme.muted} />
          <View layout={{ flex: 1, minWidth: 0, gap: 4 }}>
            <Text fontSize={14} fontWeight="medium" color={theme.foreground} numberOfLines={0}>
              {m(msg`${{ guestName: pending.guestName }} wants to join this thread`)}
            </Text>
            <Text fontSize={12} color={theme.muted} numberOfLines={0}>
              {m(
                msg(
                  "You approve access once. The guest can then read this thread, including command output and agent reasoning, and send messages that run the agent here.",
                ),
              )}
            </Text>
            {pendingGuestMessageCount(share) > 0 ? (
              <Text fontSize={12} color={theme.muted} numberOfLines={0}>
                {m(msg("Allow also sends any waiting messages to the agent."))}
              </Text>
            ) : null}
          </View>
        </View>
        {canManageShare ? (
          <View layout={{ flexDirection: "row", gap: 8 }}>
            <View layout={{ flex: 1, minWidth: 0 }}>
              <Button
                label={m(msg("Decline"))}
                icon="xmark"
                fullWidth
                disabled={busy}
                onPress={() => void updateShare("decline")}
              />
            </View>
            <View layout={{ flex: 1, minWidth: 0 }}>
              <Button
                label={m(msg("Allow"))}
                icon="checkmark"
                tone="primary"
                fullWidth
                disabled={busy}
                onPress={() => void updateShare("allow")}
              />
            </View>
          </View>
        ) : null}
      </View>
    );
  }

  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingLeft: 4,
        paddingRight: 4,
        paddingBottom: 4,
      }}
    >
      <Icon name="person.2" size={12} color={theme.muted} />
      <Text
        fontSize={12}
        color={theme.muted}
        numberOfLines={1}
        iosRenderer="label"
        layout={{ flex: 1, minWidth: 0 }}
      >
        {expired
          ? m(msg("Guest link expired"))
          : share.guestName === null
            ? m(msg("Guest link active"))
            : m(msg`${{ guestName: share.guestName }} is a guest`)}
      </Text>
      <Button
        label={m(msg("Stop sharing"))}
        icon="xmark"
        tone="text"
        compact
        disabled={busy || !canManageShare}
        onPress={() => void stopSharing()}
      />
    </View>
  );
}

/**
 * apps/mobile's ThreadGuestPendingMessage: one guest message waiting at the end of the feed until
 * the owner sends or dismisses it.
 */
export function ThreadGuestPendingMessage(props: {
  readonly threadRef: ScopedThreadRef;
  readonly guestName: string;
  readonly message: ThreadGuestMessage;
  readonly renderAttachments: (attachments: ReadonlyArray<ChatAttachment>) => ReactNode;
}) {
  const { threadRef, guestName, message } = props;
  const theme = useTheme();
  const m = useMessages();
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const [busy, setBusy] = useState(false);

  const resolve = async (decision: "send" | "dismiss") => {
    if (busy) return;
    setBusy(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      threadEnvironment.resolveGuestMessage,
      {
        environmentId: threadRef.environmentId,
        input: {
          threadId: threadRef.threadId,
          guestMessageId: message.id,
          decision,
          creationSource: "mobile",
        },
      },
      { reportFailure: false },
    );
    setBusy(false);
    alertOnFailure(
      decision === "send"
        ? mNow(msg("Could not send guest message"))
        : mNow(msg("Could not dismiss guest message")),
      result,
    );
  };

  return (
    <View
      layout={{
        paddingLeft: 56,
        paddingRight: 16,
        paddingTop: 8,
        paddingBottom: 16,
        alignItems: "flex-end",
        gap: 6,
      }}
    >
      <GuestMessageName name={guestName} />
      <View
        layout={{
          gap: 8,
          paddingLeft: 14,
          paddingRight: 14,
          paddingTop: 10,
          paddingBottom: 10,
          borderWidth: 1,
        }}
        style={{
          borderColor: guestPendingBorderColor(theme.appearance),
          cornerRadius: 20,
        }}
      >
        {message.text ? (
          <Text fontSize={16} lineHeight={22} color={theme.foreground}>
            {message.text}
          </Text>
        ) : null}
        {props.renderAttachments(message.attachments ?? [])}
      </View>
      {canOperate ? (
        <View layout={{ flexDirection: "row", gap: 8 }}>
          <Button
            label={m(msg("Dismiss"))}
            tone="secondary"
            compact
            disabled={busy}
            onPress={() => void resolve("dismiss")}
          />
          <Button
            label={m(msg({ context: "verb, button" })`Send`)}
            tone="primary"
            compact
            disabled={busy}
            onPress={() => void resolve("send")}
          />
        </View>
      ) : null}
    </View>
  );
}
