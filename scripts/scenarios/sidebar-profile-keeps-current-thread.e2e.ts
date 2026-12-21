/// <reference lib="dom" />
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { APP_DIR, T3_HOME } from "../e2e.config.ts";
import { runPromise, test, WEB } from "./t3.ts";

test(
  "Changing sidebar profiles keeps the open conversation across reloads",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const web = await t3.project("storefront");
    const api = await t3.project("checkout-api");
    const themes = `${T3_HOME}/userdata/themes`;
    const dusk = JSON.stringify({
      version: 1,
      name: "Dusk",
      appearance: "dark",
      colors: { canvas: "#19172c", accent: "#bc9cff" },
      css: '[data-workspace-area="conversation"] { background: var(--theme-background-image) center / 96px no-repeat; }',
    });
    await runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        yield* fs.copyFile(`${APP_DIR}/apps/web/public/icon-192x192.png`, `${themes}/dusk.png`);
        yield* fs.writeFileString(`${themes}/dusk.json`, dusk);
      }),
    );
    const thread = await t3.thread({
      project: web,
      title: "Review delivery options",
      messages: ["Which delivery methods are available?"],
    });
    const invoice = await t3.thread({
      project: api,
      title: "Reconcile invoices",
      messages: ["Review invoice totals"],
    });
    await browser.emulateMedia({ colorScheme: "dark" });
    await t3.open(thread, { sidebarWorkingShelfEnabled: false });
    const openMessage = screen.getByText("Which delivery methods are available?", { exact: true });
    await openMessage.waitFor({ timeout: 60_000 });
    const initial = await browser.evaluate(() => location.pathname);
    const button = (name: string) => screen.getByRole("button", name, { exact: true });
    await button("New profile").tap();
    await screen.getByRole("textbox", "Name").fill("Store");
    await screen.getByRole("checkbox", /storefront/).tap();
    await button("Save").tap();
    await button("Store").waitFor();
    await button("New profile").tap();
    await screen.getByRole("textbox", "Name").fill("Payments");
    await button("Violet").tap();
    await screen.getByRole("checkbox", /checkout-api/).tap();
    await button("Save").tap();
    await button("Payments").waitFor();
    await openMessage.waitFor();
    expect(await browser.evaluate(() => location.pathname)).toBe(initial);
    const look = () =>
      browser.evaluate(() => {
        const root = document.documentElement;
        const chat = document.querySelector('[data-workspace-area="conversation"]');
        return [
          root.dataset.themeId ?? "",
          root.style.getPropertyValue("--glass-opacity"),
          !!chat && getComputedStyle(chat).backgroundImage.includes("blob:"),
        ];
      });
    const original = await look();
    await t3.open("/settings/appearance");
    await button("Use Dusk theme").tap();
    await screen.getByRole("slider", "Glass opacity", { exact: true }).press("Home");
    await screen.getByText("40%", { exact: true }).waitFor();
    await t3.open(thread);
    await openMessage.waitFor();
    const custom = ["dusk", "40%", true];
    await expect.poll(look).toEqual(custom);
    await browser.reload();
    await openMessage.waitFor();
    await expect.poll(look).toEqual(custom);
    const active = button("Payments");
    await active.waitFor();
    expect(await active.getAttribute("aria-pressed")).toBe("true");
    await app.screenshot("desktop-profile");
    const all = button("All projects");
    await all.hover();
    await screen.getByText("Done: 1", { exact: true }).waitFor();
    await browser.mouse.wheel(112, 0);
    await screen.getByRole("button", { name: "All projects", pressed: true }).waitFor();
    const cue = screen.getByRole("status").getByText("All projects", { exact: true });
    await cue.waitFor();
    await cue.waitFor({ state: "hidden" });
    await expect.poll(look).toEqual(original);
    expect(await browser.evaluate(() => location.pathname)).toBe(initial);
    await active.tap();
    await screen.getByRole("button", { name: "Payments", pressed: true }).waitFor();
    await expect.poll(look).toEqual(custom);
    await t3.open(invoice);
    await screen.getByText("Review invoice totals", { exact: true }).waitFor();
    await screen.getByRole("button", { name: "Payments", pressed: true }).waitFor();
    await t3.open(thread);
    await openMessage.waitFor();
    await active.waitFor();
    expect(await active.getAttribute("aria-pressed")).toBe("true");
    expect(await browser.evaluate(() => location.pathname)).toBe(initial);
    for (const width of [920, 390]) {
      await browser.setViewport({ width, height: 844 });
      if (width === 390) {
        await browser.emulateMedia({ colorScheme: "light" });
        await button("Toggle main sidebar").tap();
      }
      await active.waitFor();
      await app.screenshot("profile-" + width);
      await active.tap();
      await screen.getByRole("dialog", "Edit profile").waitFor();
      await app.screenshot("editor-" + width);
      expect(await browser.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await button("Cancel").tap();
    }
    await all.tap();
    expect(await browser.evaluate(() => location.pathname)).toBe(initial);
  },
);
