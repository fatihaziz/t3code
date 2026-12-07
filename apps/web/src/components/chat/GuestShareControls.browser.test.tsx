import "~/index.css";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { GuestShareDialogHost } from "./GuestShareControls";
import { guestShareDialogThreadAtom } from "./guestShareDialogState";
import { environmentPresentations } from "~/state/presentation";

const ref = { environmentId: EnvironmentId.make("primary"), threadId: ThreadId.make("shared") };
const state = vi.hoisted(() => ({ origin: "", connect: true, create: vi.fn() }));
vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: ((atom: unknown) => {
    if (atom === guestShareDialogThreadAtom) return ref;
    if (atom === environmentPresentations.serverConfigsAtom)
      return new Map([
        [
          ref.environmentId,
          {
            independentGuestOrigin: state.origin,
            managedPolicy: { organization: "Test", limits: { connect: state.connect } },
          },
        ],
      ]);
    return true;
  }) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadProjection: (() => ({ projection: { thread: { guestShare: {} } } })) as never,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.create) as never,
}));

it.each([
  ["", "Create link", "connect", true],
  ["https://guest.example.test", "T3 Connect", "connect", true],
  ["https://guest.example.test", "guest.example.test", "independent", true],
  ["https://guest.example.test", "guest.example.test", "independent", false],
] as const)(
  "creates the selected guest link on the owning environment (%s, %s, %s, connect allowed %s)",
  async (origin, label, route, connect) => {
    state.origin = origin;
    state.connect = connect;
    const url =
      route === "independent"
        ? "https://guest.example.test/guest#fixture"
        : "https://native.example.test/guest#fixture";
    state.create.mockReset().mockResolvedValue({ _tag: "Success", value: { url } });
    await using _screen = await render(<GuestShareDialogHost />);
    const dialog = page.getByRole("dialog", { name: "Share with guest" });
    await expect.element(dialog.getByText("A new link ends the current one.")).toBeVisible();
    if (origin) {
      const native = dialog.getByRole("button", { name: "T3 Connect" });
      if (connect) await expect.element(native).toBeVisible();
      else await expect.element(native).not.toBeInTheDocument();
      await expect
        .element(dialog.getByRole("button", { name: "guest.example.test" }))
        .toBeVisible();
    }
    await dialog.getByRole("button", { name: label }).click();
    expect(state.create).toHaveBeenCalledWith({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, ...(route === "connect" ? {} : { route }) },
    });
    await expect.element(dialog.getByRole("textbox", { name: "Guest link" })).toHaveValue(url);
  },
);
