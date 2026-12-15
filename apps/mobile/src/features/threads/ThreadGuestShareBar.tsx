import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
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
import { type M, useMessages, msg, useGT } from "gt-react-native";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { View } from "react-native";

import { Button } from "../../components/ui/Button";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { useDeadlinePassed } from "../../lib/clock";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { GUEST_PENDING_BUBBLE_CLASS_NAME, GuestMessageName } from "./guestMessageStyle";

const NO_GUEST_SHARE_ATOM = Atom.make<ThreadGuestShare | null>(null);

function guestShareAtom(ref: ScopedThreadRef) {
  let previous: ThreadGuestShare | null = null;
  return Atom.make((get) => {
    const next =
      get(environmentThreadDetails.threadAtom(ref))?.projection.thread.guestShare ?? null;
    // The thread record is replaced on unrelated updates; only share changes matter here.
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

function alertOnFailure(failureTitle: string, result: AtomCommandResult<unknown, unknown>, m: M) {
  if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
    const error = squashAtomCommandFailure(result);
    Dialog.alert(failureTitle, errorDisplayMessage(error, m) ?? m(msg("Try again.")));
  }
}

/**
 * Owner controls for guest admission and revocation above the composer.
 */
export function ThreadGuestShareBar(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly canOperateThread: boolean;
}) {
  const m = useMessages();
  const { threadRef } = props;
  const gt = useGT();
  const share = useThreadGuestShare(threadRef);
  const environmentId = threadRef?.environmentId ?? null;
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canReadThread = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canManageShare = props.canOperateThread && canWriteAccess && canReadThread;
  const approveGuestShare = useAtomCommand(threadEnvironment.approveGuestShare, "allow guest");
  const closeGuestShare = useAtomCommand(threadEnvironment.closeGuestShare, "stop guest sharing");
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
    const submit = async () => {
      const result =
        action === "allow"
          ? await approveGuestShare({
              environmentId: threadRef.environmentId,
              input: { threadId: threadRef.threadId, shareId: share.id },
            })
          : await closeGuestShare({
              environmentId: threadRef.environmentId,
              input: { threadId: threadRef.threadId, expectedShareId: share.id },
            });
      alertOnFailure(
        action === "allow"
          ? gt`Could not allow guest`
          : action === "decline"
            ? gt`Could not decline guest`
            : gt`Could not stop sharing`,
        result,
        m,
      );
    };
    await submit().finally(() => {
      inFlight.current = false;
      setBusy(false);
    });
  };

  const stopSharing = () =>
    Dialog.confirm({
      title: gt`Stop sharing?`,
      message: gt`The guest loses access and the link stops working.`,
      confirmText: gt`Stop sharing`,
      destructive: true,
      onConfirm: () => void updateShare("stop"),
    });

  if (pending !== undefined) {
    return (
      <View className="gap-2 px-4 pb-2">
        <View className="flex-row items-start gap-2">
          <SymbolView name="person.2" size={14} tintColorClassName="accent-foreground-muted" />
          <View className="min-w-0 flex-1 gap-1">
            <Text className="text-sm font-t3-medium text-foreground">
              {gt`${{ guestName: pending.guestName }} wants to join this thread`}
            </Text>
            <Text className="text-xs text-foreground-muted">
              {gt`You approve access once. The guest can then read this thread, including command output and agent reasoning, and send messages that run the agent here.`}
            </Text>
            {pendingGuestMessageCount(share) > 0 ? (
              <Text className="text-xs text-foreground-muted">
                {gt`Allow also sends any waiting messages to the agent.`}
              </Text>
            ) : null}
          </View>
        </View>
        {canManageShare ? (
          <View className="flex-row gap-2">
            <View className="flex-1">
              <Button
                label={gt`Decline`}
                icon="xmark"
                fullWidth
                disabled={busy}
                onPress={() => void updateShare("decline")}
              />
            </View>
            <View className="flex-1">
              <Button
                label={gt`Allow`}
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
    <View className="flex-row items-center gap-2 px-4 pb-2">
      <SymbolView name="person.2" size={12} tintColorClassName="accent-foreground-muted" />
      <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
        {expired
          ? gt`Guest link expired`
          : share.guestName === null
            ? gt`Guest link active`
            : gt`${{ guestName: share.guestName }} is a guest`}
      </Text>
      <Button
        label={gt`Stop sharing`}
        icon="xmark"
        tone="text"
        disabled={busy || !canManageShare}
        onPress={stopSharing}
      />
    </View>
  );
}

/**
 * One guest message waiting at the end of the feed until the owner sends or dismisses it. Sent
 * ones then show in the feed as user messages with the guest's name.
 */
export function ThreadGuestPendingMessage(props: {
  readonly threadRef: ScopedThreadRef;
  readonly guestName: string;
  readonly message: ThreadGuestMessage;
  readonly bubbleMaxWidth: number | `${number}%`;
  /** The feed's own attachment rendering, so the owner sees the files before Send. */
  readonly renderAttachments: (attachments: ReadonlyArray<ChatAttachment>) => ReactNode;
}) {
  const m = useMessages();
  const { threadRef, guestName, message } = props;
  const gt = useGT();
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const resolveGuestMessage = useAtomCommand(
    threadEnvironment.resolveGuestMessage,
    "resolve guest message",
  );
  // One request at a time: a second tap while the first is in flight would double-send.
  const [busy, setBusy] = useState(false);

  const resolve = async (decision: "send" | "dismiss") => {
    if (busy) return;
    setBusy(true);
    const result = await resolveGuestMessage({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        guestMessageId: message.id,
        decision,
        creationSource: "mobile",
      },
    });
    setBusy(false);
    alertOnFailure(
      decision === "send" ? gt`Could not send guest message` : gt`Could not dismiss guest message`,
      result,
      m,
    );
  };

  return (
    <View className="items-end pb-5">
      <GuestMessageName name={guestName} />
      <View className={GUEST_PENDING_BUBBLE_CLASS_NAME} style={{ maxWidth: props.bubbleMaxWidth }}>
        {message.text ? (
          <Text selectable className="text-base text-foreground">
            {message.text}
          </Text>
        ) : null}
        {props.renderAttachments(message.attachments ?? [])}
      </View>
      {canOperate ? (
        <View className="mt-1.5 flex-row gap-2">
          <Button
            label={gt`Dismiss`}
            tone="secondary"
            accessibilityLabel={gt`Dismiss message from ${{ guestName }}`}
            disabled={busy}
            onPress={() => void resolve("dismiss")}
          />
          <Button
            label={gt({ context: "verb, button" })`Send`}
            tone="primary"
            accessibilityLabel={gt`Send message from ${{ guestName }}`}
            disabled={busy}
            onPress={() => void resolve("send")}
          />
        </View>
      ) : null}
    </View>
  );
}
