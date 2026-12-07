import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  UsageLimitSourceId,
  type ServerProvider,
  type UsageLimitSourceSnapshot,
} from "@t3tools/contracts";
import { CHATGPT_USAGE_URL } from "@t3tools/shared/usageLimits";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  mutateProviderInstance: vi.fn(),
  config: null as unknown,
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: (() => state.config) as never,
      mutateProviderInstance: "mutateProviderInstance" as never,
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: "mutateProviderInstance") => state[command]) as never,
}));

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { UsageAccessQuestion, type UsageAccessPrompt } from "./UsageAccessDialog";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

const environmentId = EnvironmentId.make("primary");
const prompt = (driver: string): UsageAccessPrompt => ({
  environmentId,
  environmentLabel: "cups",
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
});

it("says what each agent's access reads and saves only the agents left on", async () => {
  state.config = Atom.make({ settings: { providerInstances: {} } });
  state.mutateProviderInstance.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <UsageAccessQuestion prompts={[prompt("claudeAgent"), prompt("codex")]} />
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByText("Session history and sign-in")).toBeVisible();
  await expect.element(screen.getByText("Session history", { exact: true })).toBeVisible();

  await screen.getByRole("switch", { name: /Codex/ }).click();
  await screen.getByRole("button", { name: "Allow", exact: true }).click();
  await vi.waitFor(() => expect(state.mutateProviderInstance).toHaveBeenCalledTimes(2));

  const saved = state.mutateProviderInstance.mock.calls.map(
    ([call]) => call.input.providerInstanceMutation.instance,
  );
  expect(saved).toEqual([
    { driver: "claudeAgent", usageAccess: "allowed" },
    { driver: "codex", usageAccess: "denied" },
  ]);
});

it("shows the reported CLI window separately from managed ChatGPT usage and clears an unavailable reading", async () => {
  const checkedAt = "2026-10-25T16:00:00.000Z";
  const providers = ["ChatGPT Work", "ChatGPT Personal"].map(
    (displayName, index): ServerProvider => ({
      instanceId: ProviderInstanceId.make(`chatgpt_${index}`),
      driver: ProviderDriverKind.make("codex"),
      displayName,
      enabled: true,
      installed: true,
      version: "0.164.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt,
      models: [],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt,
        windows: [],
        unavailable: { reason: "unsupported", message: "Track usage in ChatGPT." },
        externalUsage: { label: "ChatGPT usage", url: CHATGPT_USAGE_URL },
      },
    }),
  );
  const source: UsageLimitSourceSnapshot = {
    id: UsageLimitSourceId.make("codex-cli"),
    kind: "codexCli",
    label: "Codex CLI",
    checkedAt,
    accounts: [],
  };
  const limits = (reading: UsageLimitSourceSnapshot) => (
    <UsageLimitsPooled
      presentations={
        new Map([
          [
            environmentId,
            {
              entry: { target: { label: "Desk" } },
              serverConfig: { providers, usageLimitSources: [reading] },
            },
          ],
        ])
      }
      now={Date.parse(checkedAt)}
    />
  );
  await using screen = await render(
    limits({
      ...source,
      quotaAccounts: [
        {
          id: "local",
          label: "cli@example.test · Pro",
          windows: [
            {
              id: "secondary",
              kind: "weekly",
              label: "Weekly",
              usedPercent: 17,
              resetsAt: "2026-10-25T18:00:00.000Z",
            },
          ],
        },
      ],
    }),
  );
  await expect
    .element(screen.getByRole("heading", { name: "Codex CLI", exact: true }))
    .toBeVisible();
  await expect.element(screen.getByText("cli@example.test · Pro")).toBeVisible();
  const meter = screen.getByRole("meter", { name: "Weekly" });
  await expect.element(meter).toHaveAttribute("aria-valuenow", "83");
  const track = meter.element();
  const width = track.getBoundingClientRect().width;
  expect(width).toBeGreaterThan(0);
  expect(track.firstElementChild!.getBoundingClientRect().width / width).toBeCloseTo(0.83, 2);
  await expect.element(screen.getByText("83%", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("↻ 2h 0m", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Session", { exact: true })).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("heading", { name: "Codex", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText(/No accounts reported/)).not.toBeInTheDocument();
  await expect
    .element(screen.getByText("ChatGPT Work on Desk, ChatGPT Personal on Desk"))
    .toBeVisible();
  await expect
    .element(screen.getByText("View usage in ChatGPT with your connected account."))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Manage usage" })).toBeVisible();
  await screen.rerender(limits({ ...source, error: "No subscription limits reported." }));
  await expect.element(screen.getByRole("meter")).not.toBeInTheDocument();
  await expect
    .element(screen.getByText("Codex CLI: No subscription limits reported."))
    .toBeVisible();
});
