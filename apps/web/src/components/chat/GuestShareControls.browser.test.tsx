import "~/index.css";
import { EnvironmentId, GuestShareId, ThreadId, type ThreadGuestShare } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { GuestShareDialogHost } from "./GuestShareControls";
import { guestShareDialogThreadAtom } from "./guestShareDialogState";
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
  close: vi.fn(),
}));
vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: ((atom: unknown) => {
    if (atom === guestShareDialogThreadAtom) return ref;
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
  useQuietThreadProjection: (() => ({
    projection: { thread: { projectId: state.project, guestShare: state.share } },
  })) as never,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => state.canOperate,
}));
vi.mock(import("../../state/use-orchestration-command"), async (original) => ({
  ...(await original()),
  useOrchestrationCommand: (() => state.close) as never,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.create) as never,
}));
const dialog = page.getByRole("dialog", { name: "Share with guest" });
const picker = dialog.getByRole("combobox", { name: "Guest hostname" });
const link = "https://two.example.test/guest#synthetic";
function resetGuestDialog() {
  state.create.mockReset().mockResolvedValue({ _tag: "Success", value: { url: link } });
  state.close.mockReset().mockResolvedValue({ _tag: "Success" });
  state.share = null;
  state.project = "A";
  state.connect = true;
  state.canOperate = true;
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
