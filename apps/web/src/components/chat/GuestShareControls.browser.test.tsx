import "~/index.css";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthEnvironmentScope,
  EnvironmentId,
  GuestMessageId,
  GuestShareId,
  ThreadId,
  type ThreadGuestShare,
} from "@t3tools/contracts";
import { useSyncExternalStore } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import {
  GuestPendingMessages,
  GuestShareDialogHost,
  GuestShareIndicator,
} from "./GuestShareControls";
import { GuestAdmissionToasts } from "./GuestAdmission";
import { ToastProvider, toastManager } from "../ui/toast";
import { threadEnvironment } from "~/state/threads";
import { guestShareDialog } from "./guestShareDialogState";
import { environmentPresentations } from "~/state/presentation";

const ref = { environmentId: EnvironmentId.make("primary"), threadId: ThreadId.make("shared") };
const state = vi.hoisted(() => ({
  origins: ["https://one.example.test", "https://two.example.test"],
  connect: true,
  create: vi.fn(),
  project: "A",
  share: null as ThreadGuestShare | null,
  canCreate: true,
  canOperate: true,
  missingScope: null as AuthEnvironmentScope | null,
  close: vi.fn(),
  approve: vi.fn(),
  listeners: new Set<() => void>(),
  shellShare: null as ThreadGuestShare | null,
}));
vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: ((atom: unknown) => {
    if (atom === guestShareDialog.atom) return { id: 1, threadRef: ref };
    if (atom === environmentPresentations.serverConfigsAtom)
      return new Map([
        [
          ref.environmentId,
          {
            independentGuestOrigins: state.origins,
            managedPolicy: { organization: "Test", limits: { connect: state.connect } },
          },
        ],
      ]);
    return state.canCreate;
  }) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useThreadShells: (() => {
    const share = useSyncExternalStore(
      (listener) => {
        state.listeners.add(listener);
        return () => {
          state.listeners.delete(listener);
        };
      },
      () => state.shellShare,
    );
    return [
      {
        environmentId: ref.environmentId,
        id: ref.threadId,
        title: "Build checks",
        pendingGuestMessageCount: share?.messages.filter((m) => m.status === "pending").length,
        source: {
          pendingGuestConnection:
            share?.guestName && !share.approvedAt
              ? {
                  shareId: share.id,
                  guestName: share.guestName,
                  expiresAt: share.expiresAt,
                }
              : undefined,
        },
      },
    ];
  }) as never,
  useQuietThreadProjection: (() => ({
    projection: { thread: { projectId: state.project, guestShare: state.share } },
  })) as never,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (_id, scope) => state.canOperate && scope !== state.missingScope,
}));
vi.mock(import("../../state/use-orchestration-command"), async (original) => ({
  ...(await original()),
  useOrchestrationCommand: ((command: unknown) =>
    command === threadEnvironment.approveGuestShare ? state.approve : state.close) as never,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.create) as never,
}));
vi.mock(import("../../assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrls: () => [],
}));
const dialog = page.getByRole("dialog", { name: "Share with guest" });
const picker = dialog.getByRole("combobox", { name: "Guest hostname" });
const link = "https://two.example.test/guest#synthetic";
function resetGuestDialog() {
  state.create.mockReset().mockResolvedValue({ _tag: "Success", value: { url: link } });
  state.close.mockReset().mockResolvedValue({ _tag: "Success" });
  state.approve.mockReset().mockResolvedValue({ _tag: "Success" });
  state.shellShare = null;
  state.share = null;
  state.project = "A";
  state.connect = true;
  state.canOperate = true;
  state.missingScope = null;
  state.canCreate = true;
  window.localStorage.removeItem('t3.guest-route.["primary","A"]');
  window.localStorage.removeItem('t3.guest-route.["primary","B"]');
}

it("remembers a project's route and allows a different hostname or T3 Connect for any thread", async () => {
  resetGuestDialog();
  {
    await using _screen = await render(<GuestShareDialogHost />);
    await picker.click();
    await page.getByRole("option", { name: "two.example.test" }).click();
    await dialog.getByRole("checkbox").click();
    expect(state.create).not.toHaveBeenCalled();
    await dialog.getByRole("button", { name: "Generate link" }).click();
    expect(state.create).toHaveBeenCalledWith({
      environmentId: ref.environmentId,
      input: {
        threadId: ref.threadId,
        route: "independent",
        hostname: "two.example.test",
        expectedShareId: null,
      },
    });
    await expect.element(dialog.getByRole("textbox", { name: "Guest link" })).toHaveValue(link);
  }
  {
    await using _screen = await render(<GuestShareDialogHost />);
    await expect.element(picker).toHaveTextContent("two.example.test");
    await picker.click();
    await page.getByRole("option", { name: "T3 Connect" }).click();
    await dialog.getByRole("button", { name: "Generate link" }).click();
    expect(state.create).toHaveBeenLastCalledWith({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, expectedShareId: null },
    });
  }
  state.project = "B";
  state.connect = false;
  await using _screen = await render(<GuestShareDialogHost />);
  await expect.element(picker).toHaveTextContent("one.example.test");
  await picker.click();
  await expect.element(page.getByRole("option", { name: "T3 Connect" })).not.toBeInTheDocument();
});

it("preserves a redeemed share until the owner explicitly replaces it on a selected hostname", async () => {
  resetGuestDialog();
  state.share = {
    id: GuestShareId.make("active"),
    host: "one.example.test",
    route: "independent",
    guestName: "Sam",
    approvedAt: "2026-12-01T01:00:00.000Z",
    messages: [],
    createdAt: "2026-12-01T00:00:00.000Z",
    expiresAt: "2099-12-02T00:00:00.000Z",
  };
  await using _screen = await render(<GuestShareDialogHost />);
  await expect.element(dialog.getByText("Sam is a guest")).toBeVisible();
  await expect
    .element(dialog.getByRole("button", { name: "Copy existing link" }))
    .not.toBeInTheDocument();
  await picker.click();
  await page.getByRole("option", { name: "two.example.test" }).click();
  await dialog.getByRole("button", { name: "Replace link" }).click();
  expect(state.create).not.toHaveBeenCalled();
  expect(state.close).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Confirm replacement" }).click();
  expect(state.create).toHaveBeenCalledWith({
    environmentId: ref.environmentId,
    input: {
      threadId: ref.threadId,
      route: "independent",
      hostname: "two.example.test",
      expectedShareId: "active",
    },
  });
});

const request: ThreadGuestShare = {
  id: GuestShareId.make("request"),
  host: "one.example.test",
  guestName: "Sam",
  messages: [],
  createdAt: "2026-12-01T00:00:00.000Z",
  expiresAt: "2099-12-02T00:00:00.000Z",
};

const setShellShare = async (value: ThreadGuestShare | null) =>
  act(() => {
    state.shellShare = value;
    for (const listener of state.listeners) listener();
  });

it("restores the global request outside its thread and scopes both decisions to the requested share", async () => {
  resetGuestDialog();
  state.shellShare = request;
  using add = vi.spyOn(toastManager, "add");
  await using _screen = await render(
    <ToastProvider>
      <GuestAdmissionToasts />
    </ToastProvider>,
  );
  const toast = page.getByRole("dialog", { name: "Sam wants to join Build checks" });
  await expect.element(toast).toBeVisible();
  await setShellShare({ ...request });
  expect(add).toHaveBeenCalledTimes(1);
  await toast.getByRole("button", { name: "Allow" }).click();
  expect(state.approve).toHaveBeenCalledWith({
    environmentId: ref.environmentId,
    input: { threadId: ref.threadId, shareId: request.id },
  });
  await setShellShare({ ...request, approvedAt: request.createdAt });
  await expect.element(toast).not.toBeInTheDocument();
  const replacement = { ...request, id: GuestShareId.make("replacement"), guestName: "Lee" };
  await setShellShare(replacement);
  const replacementToast = page.getByRole("dialog", { name: "Lee wants to join Build checks" });
  await expect.element(replacementToast).toBeVisible();
  await replacementToast.getByRole("button", { name: "Decline" }).click();
  expect(state.close).toHaveBeenCalledWith({
    environmentId: ref.environmentId,
    input: { threadId: ref.threadId, expectedShareId: replacement.id },
  });
  await setShellShare(null);
  await expect.element(replacementToast).not.toBeInTheDocument();
});

it("keeps header actions after dismissing a notification and suppresses duplicates on reconnect", async () => {
  resetGuestDialog();
  const legacy = {
    ...request,
    messages: [
      {
        id: GuestMessageId.make("old"),
        text: "Earlier proposal",
        status: "pending" as const,
        submittedAt: request.createdAt,
      },
    ],
  };
  state.share = state.shellShare = legacy;
  await using screen = await render(
    <ToastProvider>
      <GuestAdmissionToasts />
      <GuestShareIndicator threadRef={ref} />
    </ToastProvider>,
  );
  const toast = page.getByRole("dialog", { name: "Sam wants to join Build checks" });
  await expect
    .element(toast.getByRole("button", { name: "Allow and send 1 waiting message" }))
    .toBeVisible();
  await toast.getByRole("button", { name: "Dismiss notification" }).click();
  await expect.element(toast).not.toBeInTheDocument();
  await setShellShare(null);
  await setShellShare({ ...legacy });
  await expect.element(toast).not.toBeInTheDocument();
  await expect.element(screen.getByText("Sam is waiting to join")).toBeVisible();
  await screen.getByRole("button", { name: "Allow and send 1 waiting message" }).click();
  expect(state.approve).toHaveBeenCalledOnce();
});

it.each([AuthAccessWriteScope, AuthOrchestrationReadScope, AuthOrchestrationOperateScope])(
  "withholds the toast and all owner decisions without %s",
  async (scope) => {
    resetGuestDialog();
    state.missingScope = scope;
    state.share = state.shellShare = request;
    await using screen = await render(
      <ToastProvider>
        <GuestAdmissionToasts />
        <GuestShareIndicator threadRef={ref} />
      </ToastProvider>,
    );
    await expect.element(screen.getByText("Sam is waiting to join")).toBeVisible();
    await expect.element(page.getByText("Sam wants to join Build checks")).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Allow" })).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Decline" })).not.toBeInTheDocument();
    state.share = { ...request, approvedAt: request.createdAt };
    await screen.rerender(<GuestShareIndicator threadRef={ref} />);
    await expect
      .element(screen.getByRole("button", { name: "Stop sharing" }))
      .not.toBeInTheDocument();
  },
);

it("withholds admission actions after expiry", async () => {
  resetGuestDialog();
  state.share = state.shellShare = { ...request, expiresAt: "2000-01-01T00:00:00.000Z" };
  await using _screen = await render(
    <ToastProvider>
      <GuestAdmissionToasts />
      <GuestShareIndicator threadRef={ref} />
    </ToastProvider>,
  );
  await expect.element(page.getByText("Guest link expired")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Allow" })).not.toBeInTheDocument();
});

it("offers Send and Dismiss only for an unresolved legacy proposal", async () => {
  resetGuestDialog();
  const message = {
    id: GuestMessageId.make("old"),
    text: "Earlier proposal",
    status: "pending" as const,
    submittedAt: request.createdAt,
  };
  state.share = {
    ...request,
    approvedAt: request.createdAt,
    messages: [
      message,
      ...["First", "Second"].map((text) => ({
        ...message,
        id: GuestMessageId.make(text),
        text,
        status: "sent" as const,
      })),
    ],
  };
  await using screen = await render(
    <GuestPendingMessages threadRef={ref} onImageExpand={vi.fn()} onFileOpen={vi.fn()} />,
  );
  await expect.element(screen.getByText(message.text)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Send message from Sam" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Dismiss message from Sam" }))
    .toBeVisible();
  await expect.element(screen.getByText("First")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Second")).not.toBeInTheDocument();
  expect(state.close).not.toHaveBeenCalled();
  expect(state.approve).not.toHaveBeenCalled();
});
