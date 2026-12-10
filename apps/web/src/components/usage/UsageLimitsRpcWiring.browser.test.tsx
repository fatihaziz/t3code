import { RegistryContext } from "@effect/atom-react";
import {
  AuthDiagnosticsReadScope,
  AuthProvidersManageScope,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  USAGE_CONTRACT_VERSION,
  type AuthSessionState,
  type ServerConfig,
  type ServerProvider,
  type ServerSettings,
  type UsageQuotaHistory,
  type UsageQuotaHistoryInput,
  type UsageSummary,
  type UsageSummaryInput,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";

const mocks = vi.hoisted(() => ({
  presentationsAtom: null as unknown as Atom.Writable<Map<EnvironmentId, unknown>>,
  presentationsWithProvidersAtom: null as unknown as Atom.Writable<Map<EnvironmentId, unknown>>,
  keybindingsAtom: null as unknown as Atom.Writable<ServerConfig["keybindings"]>,
  sessionAtoms: new Map<
    string,
    Atom.Writable<AsyncResult.AsyncResult<AuthSessionState, unknown>>
  >(),
  summaryAtoms: new Map<string, Atom.Writable<AsyncResult.AsyncResult<UsageSummary, unknown>>>(),
  quotaAtoms: new Map<string, Atom.Writable<AsyncResult.AsyncResult<UsageQuotaHistory, unknown>>>(),
  settingsAtoms: new Map<string, Atom.Writable<ServerSettings>>(),
  configAtoms: new Map<string, Atom.Writable<ServerConfig | null>>(),
  modelFilterAtoms: new Map<string, Atom.Atom<undefined>>(),
  quotaRequests: [] as Array<{
    readonly environmentId: EnvironmentId;
    readonly input: UsageQuotaHistoryInput;
  }>,
  quotaResolver: null as
    | ((
        envId: EnvironmentId,
        input: UsageQuotaHistoryInput,
      ) => AsyncResult.AsyncResult<UsageQuotaHistory, unknown>)
    | null,
}));

vi.mock(import("../../state/presentation"), async (original) => {
  const [actual, { Atom }] = await Promise.all([original(), import("effect/reactivity")]);
  mocks.presentationsAtom = Atom.make(new Map<EnvironmentId, unknown>()).pipe(Atom.keepAlive);
  mocks.presentationsWithProvidersAtom = Atom.make(new Map<EnvironmentId, unknown>()).pipe(
    Atom.keepAlive,
  );
  return {
    ...actual,
    environmentPresentations: {
      ...actual.environmentPresentations,
      presentationsAtom: mocks.presentationsAtom as never,
      presentationsWithProvidersAtom: mocks.presentationsWithProvidersAtom as never,
    },
  };
});

vi.mock(import("../../state/session"), async (original) => {
  const [actual, { AsyncResult, Atom }] = await Promise.all([
    original(),
    import("effect/reactivity"),
  ]);
  return {
    ...actual,
    environmentSession: {
      ...actual.environmentSession,
      sessionStateAtom: ((envId: EnvironmentId) => {
        let atom = mocks.sessionAtoms.get(envId);
        if (!atom) {
          atom = Atom.make<AsyncResult.AsyncResult<AuthSessionState, unknown>>(
            AsyncResult.success({
              authenticated: true,
              sessionId: `session-${envId}`,
              role: "owner",
              scopes: [AuthDiagnosticsReadScope, AuthProvidersManageScope],
            } as unknown as AuthSessionState),
          ).pipe(Atom.keepAlive);
          mocks.sessionAtoms.set(envId, atom);
        }
        return atom;
      }) as never,
    },
    readEnvironmentScope: () => true,
  };
});

vi.mock(import("../../state/server"), async (original) => {
  const [actual, { AsyncResult, Atom }] = await Promise.all([
    original(),
    import("effect/reactivity"),
  ]);
  mocks.keybindingsAtom = Atom.make<ServerConfig["keybindings"]>([]).pipe(Atom.keepAlive);
  return {
    ...actual,
    primaryServerKeybindingsAtom: mocks.keybindingsAtom as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      usageSummary: (({
        environmentId,
        input,
      }: {
        environmentId: EnvironmentId;
        input: UsageSummaryInput;
      }) => {
        const key = `${environmentId}\0${JSON.stringify(input)}`;
        let atom = mocks.summaryAtoms.get(key);
        if (!atom) {
          atom = Atom.make<AsyncResult.AsyncResult<UsageSummary, unknown>>(
            AsyncResult.success<UsageSummary>({
              contractVersion: USAGE_CONTRACT_VERSION,
              readAt: "2026-08-15T12:00:00.000Z",
              timeZone: input.timeZone,
              sinceDay: input.sinceDay,
              untilDay: input.untilDay,
              buckets: [],
              sources: [],
              pricing: { status: "fresh", source: "litellm", fetchedAt: null, knownModels: 10 },
              scanDurationMs: 1,
            }),
          ).pipe(Atom.keepAlive);
          mocks.summaryAtoms.set(key, atom);
        }
        return atom;
      }) as never,
      usageQuotaHistory: (({
        environmentId,
        input,
      }: {
        environmentId: EnvironmentId;
        input: UsageQuotaHistoryInput;
      }) => {
        mocks.quotaRequests.push({ environmentId, input });
        const key = `${environmentId}\0${JSON.stringify(input)}`;
        let atom = mocks.quotaAtoms.get(key);
        if (!atom) {
          const initial = mocks.quotaResolver
            ? mocks.quotaResolver(environmentId, input)
            : AsyncResult.initial<UsageQuotaHistory>(true);
          atom = Atom.make(initial).pipe(Atom.keepAlive);
          mocks.quotaAtoms.set(key, atom);
        }
        return atom;
      }) as never,
      usageModelFilterAtom: ((envId: EnvironmentId) => {
        let atom = mocks.modelFilterAtoms.get(envId);
        if (!atom) {
          atom = Atom.make(undefined).pipe(Atom.keepAlive);
          mocks.modelFilterAtoms.set(envId, atom);
        }
        return atom;
      }) as never,
      settingsValueAtom: ((envId: EnvironmentId) => {
        let atom = mocks.settingsAtoms.get(envId);
        if (!atom) {
          atom = Atom.make(DEFAULT_SERVER_SETTINGS).pipe(Atom.keepAlive);
          mocks.settingsAtoms.set(envId, atom);
        }
        return atom;
      }) as never,
      configValueAtom: ((envId: EnvironmentId) => {
        let atom = mocks.configAtoms.get(envId);
        if (!atom) {
          atom = Atom.make<ServerConfig | null>(null).pipe(Atom.keepAlive);
          mocks.configAtoms.set(envId, atom);
        }
        return atom;
      }) as never,
      refreshProviders: "refreshProviders" as never,
    },
  };
});

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => async () => AsyncResult.success(undefined)) as never,
}));

vi.mock(import("../../hooks/useEnvironmentPin"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useSetEnvironmentPinned: () => () => {},
  };
});

vi.mock(import("@t3tools/client-runtime/state/usage"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    refreshUsage: async () => {},
    refreshUsageLimits: async () => {},
  };
});

import { useUsageQuotaHistory } from "../../state/usage";
import { UsageLimitsSection } from "./UsageLimits";
import { UsageLimitsPooled } from "./UsageLimitsPooled";
import { UsagePage } from "./UsagePage";

const NOW_MS = Date.parse("2026-08-15T12:00:00.000Z");
const ENV_ID = EnvironmentId.make("env-limits-rpc");
const CODEX_ID = ProviderInstanceId.make("codex-main");

function makeCodexProvider(): ServerProvider {
  return {
    instanceId: CODEX_ID,
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    enabled: true,
    installed: true,
    version: "0.164.0",
    status: "ready",
    auth: { status: "authenticated", email: "user@example.com" },
    checkedAt: new Date(NOW_MS).toISOString(),
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt: new Date(NOW_MS).toISOString(),
      windows: [
        {
          id: "primary",
          kind: "session",
          label: "5h Session",
          usedPercent: 50,
          windowDurationMins: 300,
          resetsAt: "2026-08-15T15:00:00.000Z",
        },
        {
          id: "secondary",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 30,
          windowDurationMins: 10_080,
          resetsAt: "2026-08-20T00:00:00.000Z",
        },
      ],
    },
  };
}

function makeServerGatedQuotaHistory(input: UsageQuotaHistoryInput): UsageQuotaHistory {
  const includeEfficiency = input.includeTokenEfficiency === true;
  const closedCycleBase = {
    id: 1,
    sourceKind: "provider" as const,
    scopeTargetKey: `provider:${CODEX_ID}`,
    accountScopeKey: "epoch-1",
    driver: ProviderDriverKind.make("codex"),
    windowId: "primary",
    windowKind: "session" as const,
    windowLabel: "5h Session",
    resetsAt: "2026-08-15T10:00:00.000Z",
    windowDurationMins: 300,
    startedAt: "2026-08-15T05:00:00.000Z",
    closedAt: "2026-08-15T10:00:00.000Z",
    peakUsedPercent: 50,
    lastUsedPercent: 50,
    lastObservedAt: "2026-08-15T09:50:00.000Z",
    sampleCount: 4,
    completeness: "complete" as const,
    msBeforeReset: 10 * 60_000,
    observationBadgeKind: "atReset" as const,
    observationLabel: "At reset",
    capacityStatus: "unavailable" as const,
  };
  return {
    trackingSince: "2026-08-01T00:00:00.000Z",
    capacityStatus: "unavailable",
    generatedAt: new Date(NOW_MS).toISOString(),
    scopes: [
      {
        sourceKind: "provider",
        scopeTargetKey: `provider:${CODEX_ID}`,
        driver: ProviderDriverKind.make("codex"),
        epochId: "epoch-1",
        identityFingerprint: null,
        lastAuthStatus: "authenticated",
        trackingSince: "2026-08-01T00:00:00.000Z",
        lastObservedAt: "2026-08-15T11:55:00.000Z",
        capacityStatus: "unavailable",
      },
    ],
    ...(includeEfficiency
      ? {
          windowEfficiencies: [
            {
              sourceKind: "provider",
              scopeTargetKey: `provider:${CODEX_ID}`,
              accountScopeKey: "epoch-1",
              driver: ProviderDriverKind.make("codex"),
              windowId: "primary",
              windowKind: "session",
              windowLabel: "5h Session",
              resetsAt: "2026-08-15T15:00:00.000Z",
              windowDurationMins: 300,
              usedPercent: 50,
              tokenEfficiency: {
                kind: "estimate",
                tokensPerPercent: 1_800_000,
                tokens: 90_000_000,
                percentUsed: 50,
                windowStart: "2026-08-15T10:00:00.000Z",
                windowEnd: "2026-08-15T12:00:00.000Z",
              },
            },
            {
              sourceKind: "provider",
              scopeTargetKey: `provider:${CODEX_ID}`,
              accountScopeKey: "epoch-1",
              driver: ProviderDriverKind.make("codex"),
              windowId: "secondary",
              windowKind: "weekly",
              windowLabel: "Weekly",
              resetsAt: "2026-08-20T00:00:00.000Z",
              windowDurationMins: 10_080,
              usedPercent: 30,
              tokenEfficiency: {
                kind: "estimate",
                tokensPerPercent: 45_200,
                tokens: 1_356_000,
                percentUsed: 30,
                windowStart: "2026-08-13T00:00:00.000Z",
                windowEnd: "2026-08-15T12:00:00.000Z",
              },
            },
          ],
        }
      : {}),
    cycles: [
      includeEfficiency
        ? {
            ...closedCycleBase,
            tokenEfficiency: {
              kind: "estimate",
              tokensPerPercent: 1_200_000,
              tokens: 60_000_000,
              percentUsed: 50,
              windowStart: "2026-08-15T05:00:00.000Z",
              windowEnd: "2026-08-15T10:00:00.000Z",
            },
          }
        : closedCycleBase,
    ],
    snapshots: [],
  };
}

function setupEnvironment() {
  localStorage.clear();
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  mocks.summaryAtoms.clear();
  mocks.quotaAtoms.clear();
  mocks.quotaRequests.length = 0;
  mocks.quotaResolver = (_envId, input) => AsyncResult.success(makeServerGatedQuotaHistory(input));

  const provider = makeCodexProvider();
  const serverConfig = {
    providers: [provider],
    usageLimitSources: [],
    settings: DEFAULT_SERVER_SETTINGS,
  };
  const presentation = {
    entry: { pinned: false, target: { label: "Desk" } },
    connection: { phase: "connected" },
    serverConfig,
  };
  appAtomRegistry.set(mocks.presentationsAtom, new Map([[ENV_ID, presentation]]));
  appAtomRegistry.set(mocks.presentationsWithProvidersAtom, new Map([[ENV_ID, presentation]]));
  mocks.sessionAtoms.set(
    ENV_ID,
    Atom.make<AsyncResult.AsyncResult<AuthSessionState, unknown>>(
      AsyncResult.success({
        authenticated: true,
        sessionId: `session-${ENV_ID}`,
        role: "owner",
        scopes: [AuthDiagnosticsReadScope, AuthProvidersManageScope],
      } as unknown as AuthSessionState),
    ).pipe(Atom.keepAlive),
  );
  mocks.settingsAtoms.set(ENV_ID, Atom.make(serverConfig.settings).pipe(Atom.keepAlive));
  mocks.configAtoms.set(
    ENV_ID,
    Atom.make<ServerConfig | null>(serverConfig as unknown as ServerConfig).pipe(Atom.keepAlive),
  );

  const RealDate = globalThis.Date;
  const FrozenDate = new Proxy(RealDate, {
    construct(target, args, newTarget) {
      return args.length === 0 ? new target(NOW_MS) : Reflect.construct(target, args, newTarget);
    },
    apply(target, thisArg, args) {
      return args.length === 0
        ? new RealDate(NOW_MS).toString()
        : Reflect.apply(target, thisArg, args);
    },
  });
  const dateStub = stubGlobal("Date", FrozenDate);
  const nowSpy = vi.spyOn(RealDate, "now").mockImplementation(() => NOW_MS);
  return {
    presentations: new Map([[ENV_ID, presentation]]),
    [Symbol.dispose]() {
      nowSpy.mockRestore();
      dateStub[Symbol.dispose]();
      localStorage.clear();
    },
  };
}

describe("Usage Limits includeTokenEfficiency RPC wiring (Chromium)", () => {
  it("UsagePage in Limits mode requests includeTokenEfficiency: true and renders live window + cycle estimates", async () => {
    await page.viewport(1280, 800);
    using _env = setupEnvironment();
    localStorage.setItem(
      "t3code:usage-page-preferences:v1",
      JSON.stringify({ metric: "limits", windowDays: 30, comparePreset: "off" }),
    );

    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <UsagePage />
      </RegistryContext.Provider>,
      { router: "/usage" },
    );

    await expect.element(screen.getByText("~1.8M tokens / 1%")).toBeVisible();
    await expect.element(screen.getByText("~45.2K tokens / 1%")).toBeVisible();
    expect(mocks.quotaRequests.length).toBeGreaterThanOrEqual(1);
    expect(
      mocks.quotaRequests.every(
        (call) =>
          call.input.includeSnapshots === false && call.input.includeTokenEfficiency === true,
      ),
    ).toBe(true);

    await screen
      .getByRole("button", { name: /Cycle history/ })
      .first()
      .click();
    await expect.element(screen.getByText("~1.2M tokens / 1%")).toBeVisible();
  });

  it("UsageLimitsSection fallback requests includeTokenEfficiency: true", async () => {
    using _env = setupEnvironment();

    await using sectionScreen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <UsageLimitsSection
          selectedEnvironmentIds={null}
          hiddenProviders={new Set()}
          now={NOW_MS}
        />
      </RegistryContext.Provider>,
    );
    await expect.element(sectionScreen.getByText("~1.8M tokens / 1%")).toBeVisible();
    expect(mocks.quotaRequests.length).toBeGreaterThanOrEqual(1);
    expect(
      mocks.quotaRequests.every(
        (call) =>
          call.input.includeSnapshots === false && call.input.includeTokenEfficiency === true,
      ),
    ).toBe(true);
  });

  it("UsageLimitsPooled fallback requests includeTokenEfficiency: true", async () => {
    using env = setupEnvironment();

    await using pooledScreen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <UsageLimitsPooled presentations={env.presentations} now={NOW_MS} />
      </RegistryContext.Provider>,
    );
    await expect.element(pooledScreen.getByText("~1.8M tokens / 1%")).toBeVisible();
    expect(mocks.quotaRequests.length).toBeGreaterThanOrEqual(1);
    expect(
      mocks.quotaRequests.every(
        (call) =>
          call.input.includeSnapshots === false && call.input.includeTokenEfficiency === true,
      ),
    ).toBe(true);
  });

  it("useUsageQuotaHistory forwards includeTokenEfficiency on initial read and refresh()", async () => {
    using _env = setupEnvironment();
    let triggerRefresh: (() => Promise<void>) | undefined;
    function HookProbe() {
      const history = useUsageQuotaHistory(null, {
        includeSnapshots: false,
        includeTokenEfficiency: true,
      });
      triggerRefresh = history.refresh;
      const estimate = history.byEnvironment.get(ENV_ID)?.history?.windowEfficiencies?.[0];
      return (
        <div>
          {estimate?.tokenEfficiency.kind === "estimate"
            ? String(estimate.tokenEfficiency.tokensPerPercent)
            : "missing"}
        </div>
      );
    }

    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <HookProbe />
      </RegistryContext.Provider>,
    );

    await expect.element(screen.getByText("1800000")).toBeVisible();
    const initialCount = mocks.quotaRequests.length;
    expect(initialCount).toBeGreaterThanOrEqual(1);
    await triggerRefresh?.();
    expect(mocks.quotaRequests.length).toBeGreaterThan(initialCount);
    expect(
      mocks.quotaRequests.every(
        (call) =>
          call.input.includeSnapshots === false && call.input.includeTokenEfficiency === true,
      ),
    ).toBe(true);
  });
});
