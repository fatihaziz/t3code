import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { GuestHostsSettings } from "./GuestHostsSettings";

it("adds a hostname while retaining the existing host, requesting credentials only after the helper asks", async () => {
  const existing = { hostname: "one.example.test", port: 5101, state: "ready" as const };
  const first = {
    configured: true,
    hostname: existing.hostname,
    port: existing.port,
    hosts: [existing],
  };
  const done = {
    ...first,
    hosts: [existing, { hostname: "two.example.test", port: 5102, state: "ready" as const }],
  };
  let saved = first;
  const hosts = {
    status: vi.fn(async () => saved),
    configure: vi
      .fn()
      .mockResolvedValueOnce({
        ...first,
        errorCode: "missing_credentials",
        message: "Credentials required.",
      })
      .mockImplementationOnce(async () => {
        saved = done;
        return done;
      }),
  };
  await using _screen = await render(<GuestHostsSettings hosts={hosts} />);
  await expect.element(page.getByText(existing.hostname)).toBeVisible();
  await expect.element(page.getByLabelText("Cloudflare API token")).not.toBeInTheDocument();
  const field = page.getByRole("textbox", { name: "Guest hostname" });
  const setup = page.getByRole("button", { name: "Set up hostname" });
  await field.fill("https://two.example.test/");
  await expect.element(setup).toBeDisabled();
  await field.fill("two.example.test");
  await setup.click();
  expect(hosts.configure).toHaveBeenCalledWith({ hostname: "two.example.test" });
  const secret = page.getByLabelText("Cloudflare API token");
  await expect.element(secret).toHaveAttribute("type", "password");
  await secret.fill("synthetic-fixture");
  await setup.click();
  await expect.element(page.getByText("two.example.test")).toBeVisible();
  await expect.element(page.getByText(existing.hostname)).toBeVisible();
  await expect.element(secret).not.toBeInTheDocument();
});
