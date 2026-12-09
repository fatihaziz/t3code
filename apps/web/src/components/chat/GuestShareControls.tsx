import { useAtomValue } from "@effect/atom-react";
import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  pendingGuestMessageCount,
  type ChatAttachment,
  type GuestMessageId,
  type ScopedThreadRef,
  type ThreadGuestShare,
} from "@t3tools/contracts";
import { msg, T, useGT, plural, part } from "gt-react";
import { CheckIcon, CopyIcon, LinkIcon, UserIcon } from "lucide-react";
import { useState } from "react";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Checkbox } from "../ui/checkbox";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useDeadlinePassed } from "~/hooks/useDeadline";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useQuietThreadProjection } from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { environmentPresentations } from "~/state/presentation";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { cn } from "~/lib/utils";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { useAssetUrls } from "~/assets/assetUrls";
import { type ChatFileAttachment, isImageAttachment } from "../../types";
import { buildExpandedImagePreview, type ExpandedImagePreview } from "./ExpandedImagePreview";
import { GuestMessageAttachments } from "./GuestMessageAttachments";
import { GuestAdmissionActions } from "./GuestAdmission";
import { canManageGuestShare, useCanManageGuestShare } from "./guestShareAvailability";
import { GuestMessageName, guestBubbleClassName } from "./guestMessageStyle";
import { guestShareDialogThreadAtom } from "./guestShareDialogState";

function useThreadGuestShare(threadRef: ScopedThreadRef | null): ThreadGuestShare | null {
  return useQuietThreadProjection(threadRef)?.projection.thread.guestShare ?? null;
}

export function GuestShareDialogHost() {
  const threadRef = useAtomValue(guestShareDialogThreadAtom);
  if (threadRef === null) return null;
  return (
    <GuestShareDialog
      key={`${threadRef.environmentId}:${threadRef.threadId}`}
      threadRef={threadRef}
      onClose={() => appAtomRegistry.set(guestShareDialogThreadAtom, null)}
    />
  );
}

const guestRoutePreference = Schema.NullOr(Schema.String);

type CreateState =
  | { readonly status: "idle" }
  | { readonly status: "creating" }
  | { readonly status: "created"; readonly url: string }
  | { readonly status: "failed"; readonly message: string };

function GuestShareDialog({
  threadRef,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const thread = useQuietThreadProjection(threadRef)?.projection.thread;
  const activeShare = thread?.guestShare ?? null;
  const config = useAtomValue(environmentPresentations.serverConfigsAtom).get(
    threadRef.environmentId,
  );
  const origins =
    config?.independentGuestOrigins ??
    (config?.independentGuestOrigin ? [config.independentGuestOrigin] : []);
  const connectAllowed = managedCapabilityDenial(config?.managedPolicy, "connect") === undefined;
  const routes = [...origins, ...(connectAllowed ? ["connect"] : [])];
  const [preference, setPreference] = useLocalStorage(
    `t3.guest-route.${JSON.stringify([threadRef.environmentId, thread?.projectId])}`,
    null,
    guestRoutePreference,
  );
  const [picked, setPicked] = useState<string | null>(null);
  const currentRoute = activeShare
    ? activeShare.route === "independent"
      ? `https://${activeShare.host}`
      : "connect"
    : null;
  const selected =
    [picked, currentRoute, preference].find((value) => value && routes.includes(value)) ??
    routes[0];
  const [replaceId, setReplaceId] = useState<string | null>(null);
  const pending = activeShare?.messages.some((message) => message.status === "pending") ?? false;
  const expired = useDeadlinePassed(activeShare ? Date.parse(activeShare.expiresAt) : null);
  const canCreate = useAtomValue(
    serverEnvironment.createGuestShare.permissionAtom(threadRef.environmentId),
  );
  const createGuestShare = useAtomCommand(serverEnvironment.createGuestShare, {
    reportFailure: false,
  });
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "guest link",
      unavailableMessage: msg("Clipboard API is unavailable while copying guest link."),
      failureMessage: msg("Failed to copy guest link to the clipboard."),
    },
  });
  const [state, setState] = useState<CreateState>({ status: "idle" });

  const create = async (reuse = false) => {
    const route = reuse ? currentRoute : selected;
    if (!thread || !route || !routes.includes(route)) return;
    if (activeShare && !reuse && replaceId !== activeShare.id) {
      setReplaceId(activeShare.id);
      return;
    }
    setState({ status: "creating" });
    const result = await createGuestShare({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        expectedShareId: activeShare?.id ?? null,
        ...(reuse ? { reuseExisting: true } : {}),
        ...(route === "connect" ? {} : { route: "independent", hostname: new URL(route).host }),
      },
    });
    if (result._tag === "Success") {
      setState({ status: "created", url: result.value.url });
      void copyToClipboard(result.value.url);
      return;
    }
    if (isAtomCommandInterrupted(result)) {
      setState({ status: "idle" });
      return;
    }
    const error = squashAtomCommandFailure(result);
    setState({
      status: "failed",
      message: error instanceof Error ? error.message : gt`Could not create a guest link.`,
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && state.status !== "creating") onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Share with guest</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Once you allow the guest to join, they can see the thread, including command output
              and the agent&apos;s reasoning, and send messages directly to the agent.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {state.status !== "created" && routes.length > 0 && (
            <div className="mb-3 space-y-2">
              <Select value={selected ?? null} onValueChange={setPicked}>
                <SelectTrigger aria-label={gt`Guest hostname`}>
                  <SelectValue>
                    {selected === "connect" ? "T3 Connect" : selected?.slice(8)}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {routes.map((origin) => (
                    <SelectItem key={origin} value={origin}>
                      {origin === "connect" ? "T3 Connect" : new URL(origin).host}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              {thread?.projectId && (
                <label className="flex items-center gap-2 text-xs">
                  <Checkbox
                    checked={preference === selected}
                    onCheckedChange={(value) => setPreference(value ? (selected ?? null) : null)}
                  />
                  <T>Use this route by default for this project</T>
                </label>
              )}
            </div>
          )}
          {state.status === "created" ? (
            <div className="flex items-center gap-2">
              <Input
                readOnly
                aria-label={gt`Guest link`}
                value={state.url}
                onFocus={(event) => event.currentTarget.select()}
              />
              <Button size="sm" variant="outline" onClick={() => copyToClipboard(state.url)}>
                {isCopied ? <CheckIcon /> : <CopyIcon />}
                {isCopied ? gt`Copied` : gt({ context: "verb, copy the link" })`Copy`}
              </Button>
            </div>
          ) : (
            <p className="text-muted-foreground text-sm">
              {activeShare !== null ? (
                <GuestShareStatus share={activeShare} />
              ) : (
                gt`The link works once and expires in 24 hours.`
              )}
            </p>
          )}
          {activeShare && state.status !== "created" && (
            <div className="mt-2 space-y-2 text-sm">
              {pending ? (
                <p>
                  <T>Resolve the waiting messages before replacing the link.</T>
                </p>
              ) : replaceId === activeShare.id ? (
                <p>
                  <T>Replacing the link ends the current guest session.</T>
                </p>
              ) : null}
              <GuestShareOwnerActions threadRef={threadRef} share={activeShare} />
              {config?.independentGuestOrigins &&
                !expired &&
                activeShare.guestName === null &&
                currentRoute &&
                routes.includes(currentRoute) && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!canCreate || state.status === "creating"}
                    onClick={() => void create(true)}
                  >
                    <CopyIcon />
                    <T>Copy existing link</T>
                  </Button>
                )}
            </div>
          )}
          {state.status === "failed" ? (
            <p role="alert" className="text-destructive text-xs">
              {state.message}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter aria-busy={state.status === "creating"}>
          {state.status === "created" ? (
            <Button size="sm" onClick={onClose}>
              <T context="button that closes the dialog">Done</T>
            </Button>
          ) : (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={onClose}
                disabled={state.status === "creating"}
              >
                <T>Cancel</T>
              </Button>
              {selected && (
                <Button
                  size="sm"
                  onClick={() => void create()}
                  disabled={
                    !thread ||
                    !canCreate ||
                    !routes.includes(selected) ||
                    pending ||
                    state.status === "creating"
                  }
                >
                  <LinkIcon />
                  {state.status === "creating"
                    ? gt`Creating...`
                    : activeShare
                      ? replaceId === activeShare.id
                        ? gt`Confirm replacement`
                        : gt`Replace link`
                      : gt`Generate link`}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** Header status for a shared thread, with the way to end the share. */
export function GuestShareIndicator({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const share = useThreadGuestShare(threadRef);
  if (!share) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-1 text-muted-foreground text-xs">
      <UserIcon aria-hidden className="size-3.5" />
      <GuestShareStatus share={share} />
      <GuestShareOwnerActions threadRef={threadRef} share={share} />
    </div>
  );
}

function GuestShareOwnerActions({
  threadRef,
  share,
}: {
  threadRef: ScopedThreadRef;
  share: ThreadGuestShare;
}) {
  const canManage = useCanManageGuestShare(threadRef.environmentId);
  const closeGuestShare = useOrchestrationCommand(
    threadEnvironment.closeGuestShare,
    { label: "stop guest share" },
    canManageGuestShare,
  );
  const [closing, setClosing] = useState(false);
  const expired = useDeadlinePassed(Date.parse(share.expiresAt));
  if (!canManage) return null;
  if (!expired && share.guestName !== null && !share.approvedAt) {
    return (
      <GuestAdmissionActions
        {...threadRef}
        shareId={share.id}
        expiresAt={share.expiresAt}
        waitingCount={pendingGuestMessageCount(share)}
      />
    );
  }
  return (
    <Button
      size="xs"
      variant="ghost-muted"
      disabled={closing}
      onClick={async () => {
        setClosing(true);
        await closeGuestShare({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, expectedShareId: share.id },
        });
        setClosing(false);
      }}
    >
      <T>Stop sharing</T>
    </Button>
  );
}

function GuestShareStatus({ share }: { readonly share: ThreadGuestShare }) {
  const gt = useGT();
  const expired = useDeadlinePassed(Date.parse(share.expiresAt));
  // The share stays on the thread after it expires, until the owner clears it.
  if (expired) {
    return (
      <span>
        <T>Guest link expired</T>
      </span>
    );
  }
  return (
    <span>
      {share.guestName !== null
        ? share.approvedAt
          ? gt`${{ guestName: share.guestName }} is a guest`
          : gt`${{ guestName: share.guestName }} is waiting to join`
        : gt`Guest link active`}
    </span>
  );
}

/**
 * Keep earlier proposals visible until the owner admits the guest or dismisses the proposal.
 */
export function GuestPendingMessages({
  threadRef,
  onImageExpand,
  onFileOpen,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onImageExpand: (preview: ExpandedImagePreview) => void;
  readonly onFileOpen: (attachment: ChatFileAttachment) => void;
}) {
  const gt = useGT();
  const share = useThreadGuestShare(threadRef);
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const resolveGuestMessage = useOrchestrationCommand(threadEnvironment.resolveGuestMessage, {
    label: "resolve guest message",
  });
  const [busyIds, setBusyIds] = useState<ReadonlySet<GuestMessageId>>(new Set());
  const pending = share?.messages.filter((message) => message.status === "pending") ?? [];
  // The files are the thread's attachments, which the owner's environment serves like any other.
  const images = pending.flatMap((message) => message.attachments ?? []).filter(isImageAttachment);
  const imageUrls = useAssetUrls(
    threadRef.environmentId,
    images.map((image) => ({ _tag: "attachment" as const, attachmentId: image.id })),
  );
  const imageUrlById = new Map(
    images.flatMap((image, index) => {
      const url = imageUrls[index];
      return url ? [[image.id, url] as const] : [];
    }),
  );
  if (share === null || pending.length === 0) return null;
  const guestName = share.guestName ?? gt`Guest`;
  const openImage = (attachment: ChatAttachment) => {
    const preview = buildExpandedImagePreview(
      images.map((image) => ({ ...image, previewUrl: imageUrlById.get(image.id) ?? "" })),
      attachment.id,
    );
    if (preview) onImageExpand(preview);
  };

  const resolve = async (guestMessageId: GuestMessageId, decision: "send" | "dismiss") => {
    setBusyIds((ids) => new Set(ids).add(guestMessageId));
    await resolveGuestMessage({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, guestMessageId, decision },
    });
    setBusyIds((ids) => {
      const next = new Set(ids);
      next.delete(guestMessageId);
      return next;
    });
  };

  return (
    <ol
      className="chat-content-lane flex flex-col gap-4 pb-4"
      aria-label={gt`${plural(
        { count: pending.length },
        {
          one: part`${{ count: pending.length }} guest message waiting`,
          other: part`${{ count: pending.length }} guest messages waiting`,
        },
      )}`}
      aria-live="polite"
    >
      {pending.map((message) => {
        const busy = busyIds.has(message.id);
        return (
          <li key={message.id} className="flex flex-col items-end gap-1">
            <GuestMessageName name={guestName} />
            <div
              className={cn(
                "flex min-w-0 max-w-[80%] flex-col gap-2 rounded-2xl p-3 text-foreground",
                guestBubbleClassName(true),
              )}
            >
              <GuestMessageAttachments
                attachments={message.attachments ?? []}
                imageUrl={(attachment) => imageUrlById.get(attachment.id)}
                onOpenImage={openImage}
                onOpenFile={onFileOpen}
              />
              {message.text ? (
                <p className="text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {message.text}
                </p>
              ) : null}
            </div>
            {canOperate ? (
              <div className="flex items-center gap-1 pe-1">
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={busy}
                  aria-label={gt`Dismiss message from ${{ guestName }}`}
                  onClick={() => void resolve(message.id, "dismiss")}
                >
                  <T>Dismiss</T>
                </Button>
                {share.approvedAt ? (
                  <Button
                    size="xs"
                    disabled={busy}
                    aria-label={gt`Send message from ${{ guestName }}`}
                    onClick={() => void resolve(message.id, "send")}
                  >
                    <T>Send</T>
                  </Button>
                ) : null}
              </div>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
