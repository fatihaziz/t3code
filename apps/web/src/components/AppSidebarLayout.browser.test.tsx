import "~/index.css";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../test/render";
import { ConfirmDialogHost } from "./ConfirmDialogHost";
import { SidebarChromeHeader } from "./sidebar/SidebarChrome";
import { SidebarProvider } from "./ui/sidebar";

vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+b", command: "sidebar.toggle", when: "!terminalFocus" },
  ]);
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(keybindings) };
});
// The thread list needs live environments; the shortcut lives in the shell around it.
vi.mock(import("./Sidebar"), () => ({ default: (() => null) as never }));

import { AppSidebarLayout } from "./AppSidebarLayout";

it("only restarts the desktop after confirmation", async () => {
  await page.viewport(1280, 800);
  const restartApp = vi.fn(async () => {});
  using _bridge = stubGlobal("desktopBridge", {
    restartApp,
    getClientSettings: async () => null,
    getLocalEnvironmentBootstraps: () => [],
    getLocalEnvironmentEnabled: () => true,
  });
  const header = (isElectron: boolean) => (
    <SidebarProvider>
      <SidebarChromeHeader isElectron={isElectron} />
      <ConfirmDialogHost />
    </SidebarProvider>
  );
  await using screen = await render(header(false));
  const restart = screen.getByRole("button", { name: "Restart T3 Code" });
  await expect.element(restart).not.toBeInTheDocument();
  await screen.rerender(header(true));
  await restart.click();
  const dialog = page.getByRole("alertdialog");
  await expect
    .element(dialog)
    .toHaveAccessibleDescription("Running local tasks may be interrupted.");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(restartApp).not.toHaveBeenCalled();
  await restart.click();
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await vi.waitFor(() => expect(restartApp).toHaveBeenCalledTimes(1));
});

describe("sidebar toggle shortcut", () => {
  it("leaves the key to a focused terminal when its rule excludes terminalFocus", async () => {
    await page.viewport(1280, 800);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(
      <AppSidebarLayout>
        <div data-terminal-owner="drawer">
          <textarea aria-label="Terminal input" />
        </div>
        <button type="button">Outside</button>
      </AppSidebarLayout>,
    );
    const wrapper = screen.container.querySelector('[data-slot="sidebar-wrapper"]')!;

    await userEvent.click(screen.getByRole("textbox", { name: "Terminal input" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    expect(wrapper.getAttribute("data-sidebar-state")).toBe("expanded");

    await userEvent.click(screen.getByRole("button", { name: "Outside" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    await vi.waitFor(() => expect(wrapper.getAttribute("data-sidebar-state")).toBe("collapsed"));
  });
});
