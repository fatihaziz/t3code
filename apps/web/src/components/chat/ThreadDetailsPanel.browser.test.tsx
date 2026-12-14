import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { minuteTick } from "@t3tools/client-runtime/clock";
import { deriveLatestContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import {
  AuthSourceControlWriteScope,
  AuthDiagnosticsReadScope,
  type ThreadSpend,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  UsageLimitSourceId,
  type AuthSessionState,
  type ServerProvider,
  type UsageLimitSourceSnapshot,
  type ScopedThreadRef,
  ThreadIssueLink,
  type ThreadPullRequestLink,
  type VcsRef,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { CHATGPT_USAGE_URL } from "@t3tools/shared/usageLimits";
import stylesheet from "~/index.css?inline";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import type { ThreadDetailsUsageInput } from "./ThreadDetailsUsage";

const decodeIssueLink = Schema.decodeUnknownSync(ThreadIssueLink);
const SCRATCH_ROOT = "/home/user/.t3/scratch";

const state = vi.hoisted(() => ({
  workspaceRoot: "",
  folder: "",
  pullRequests: [] as unknown[],
  issues: [] as unknown[],
  configLoaded: true,
  hasServerThread: true,
  statusAtom: null as unknown,
  refsAtom: null as unknown,
  refreshLimits: vi.fn(),
  spend: null as ThreadSpend | null,
  spendRequest: vi.fn(),
}));

vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      threadSpend: ((target: unknown) => {
        state.spendRequest(target);
        return Atom.make(AsyncResult.success(state.spend));
      }) as never,
      refreshProviders: { ...actual.serverEnvironment.refreshProviders, run: state.refreshLimits },
    },
  };
});
vi.mock(import("~/state/presentation"), async (original) => {
  const actual = await original();
  const connected = Atom.make("connected" as const);
  return {
    ...actual,
    environmentPresentations: {
      ...actual.environmentPresentations,
      connectionPhaseAtom: (() => connected) as never,
    },
  };
});

// The read of t3.json is a cache: a re-read is the only way to see what is on disk now.
const t3File = vi.hoisted(() => ({
  disk: "",
  cached: "",
  listeners: new Set<() => void>(),
}));

vi.mock(import("~/components/files/projectFilesQueryState"), async (importOriginal) => {
  const actual = await importOriginal();
  const { useSyncExternalStore } = await import("react");
  return {
    ...actual,
    useProjectFileQuery: ((_environmentId: unknown, _cwd: string, relativePath: string | null) => {
      const contents = useSyncExternalStore(
        (listener) => {
          t3File.listeners.add(listener);
          return () => t3File.listeners.delete(listener);
        },
        () => t3File.cached,
      );
      const refresh = () => {
        t3File.cached = t3File.disk;
        for (const listener of t3File.listeners) listener();
      };
      const data =
        relativePath === "t3.json" && contents !== ""
          ? { relativePath, contents, byteLength: contents.length, truncated: false }
          : null;
      return {
        data,
        error: null,
        isPending: false,
        readError: null,
        isNotFile: false,
        isFile: data !== null,
        refresh,
      };
    }) as never,
  };
});

vi.mock(import("~/state/entities"), async (importOriginal) => {
  const threadShell = (ref: unknown) =>
    ref === null || !state.hasServerThread
      ? null
      : {
          id: "thread",
          environmentId: "environment",
          projectId: "project",
          worktreePath: state.folder,
          branch: null,
          runtime: null,
          pullRequests: state.pullRequests,
          issues: state.issues,
        };
  return {
    ...(await importOriginal()),
    useProject: ((ref: unknown) =>
      ref === null
        ? null
        : {
            id: "project",
            environmentId: "environment",
            title: state.workspaceRoot === SCRATCH_ROOT ? "No project" : "plain",
            workspaceRoot: state.workspaceRoot,
            scripts: [],
          }) as never,
    useProjects: (() => []) as never,
    useQuietThreadShell: threadShell as never,
    readThreadShell: threadShell as never,
    useServerConfigs: (() =>
      new Map(
        state.configLoaded
          ? [
              [
                EnvironmentId.make("environment"),
                {
                  scratchWorkspaceRoot: SCRATCH_ROOT,
                  settings: {
                    providerInstances: {
                      work: {
                        driver: "codex",
                        config: { setupMode: "managed" },
                        usageAccess: "allowed",
                      },
                      personal: {
                        driver: "codex",
                        config: { setupMode: "managed" },
                        usageAccess: "denied",
                      },
                    },
                  },
                  environment: { capabilities: { pullRequests: true } },
                },
              ],
            ]
          : [],
      )) as never,
  };
});
vi.mock(import("~/state/session"), async (importOriginal) => {
  const actual = await importOriginal();
  const session = Atom.make(
    AsyncResult.success({
      authenticated: true,
      scopes: [AuthSourceControlWriteScope],
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: ["one-time-token"],
        sessionMethods: ["bearer-access-token"],
        sessionCookieName: "t3_session",
      },
    } as const satisfies AuthSessionState),
  );
  return {
    ...actual,
    useEnvironmentScope: (environmentId, scope) => {
      const granted = actual.useEnvironmentScope(environmentId, scope);
      return scope === AuthDiagnosticsReadScope ? state.spend !== null : granted;
    },
    environmentSession: {
      ...actual.environmentSession,
      sessionStateAtom: (() => session) as never,
    },
  };
});
// Neither folder is a repository by default, which is what the server reports for both.
vi.mock(import("~/state/vcs"), async (importOriginal) => {
  const actual = await importOriginal();
  const notARepo = Atom.make(
    AsyncResult.success({
      isRepo: false,
      hasPrimaryRemote: false,
      isDefaultRef: false,
      refName: null,
      hasWorkingTreeChanges: false,
      workingTree: { files: [], insertions: 0, deletions: 0 },
      hasUpstream: false,
      aheadCount: 0,
      behindCount: 0,
      aheadOfDefaultCount: 0,
      pr: null,
    }),
  );
  return {
    ...actual,
    vcsEnvironment: {
      ...actual.vcsEnvironment,
      status: (() => state.statusAtom ?? notARepo) as never,
      listRefs: (() => state.refsAtom) as never,
      refreshLocalStatusForPicker: {
        ...actual.vcsEnvironment.refreshLocalStatusForPicker,
        run: () => Effect.void,
      } as never,
      switchRef: {
        ...actual.vcsEnvironment.switchRef,
        run: (_registry: unknown, target: { input: { refName: string } }) =>
          Effect.succeed({ refName: target.input.refName }),
      } as never,
    },
  };
});

import { act, render } from "../../../test/render";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { useRightPanelStore } from "../../rightPanelStore";
import { PopoverCreateHandle } from "../ui/popover";
import { ChatCanvasContext } from "./ChatCanvasContext";
import { resolveChatCanvasLayout } from "./chatCanvasLayout";
import { ThreadDetailsPanel } from "./ThreadDetailsPanel";

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};
const container = { width: 1200, height: 800 };
const placement = { x: 908, y: 0, right: 12, width: 280, height: 400 } as const;

function setup(input: {
  workspaceRoot: string;
  folder: string;
  pullRequests?: ThreadPullRequestLink[];
  issues?: ThreadIssueLink[];
  configLoaded?: boolean;
  hasServerThread?: boolean;
  repo?: { currentBranch: string; refs: readonly VcsRef[] };
  workingTree?: { insertions: number; deletions: number };
  draftId?: DraftId;
}) {
  state.configLoaded = input.configLoaded ?? true;
  state.spend = null;
  state.spendRequest.mockClear();
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  state.refreshLimits.mockReset().mockReturnValue(Effect.succeed({ providers: [] }));
  state.workspaceRoot = input.workspaceRoot;
  state.folder = input.folder;
  state.pullRequests = input.pullRequests ?? [];
  state.issues = input.issues ?? [];
  state.hasServerThread = input.hasServerThread ?? true;
  state.statusAtom = input.repo
    ? Atom.make(
        AsyncResult.success({
          isRepo: true,
          hasPrimaryRemote: true,
          isDefaultRef: false,
          refName: input.repo.currentBranch,
          hasWorkingTreeChanges: input.workingTree !== undefined,
          workingTree: {
            rootPath: input.workspaceRoot,
            files: [],
            insertions: input.workingTree?.insertions ?? 0,
            deletions: input.workingTree?.deletions ?? 0,
          },
          hasUpstream: false,
          aheadCount: 0,
          behindCount: 0,
          aheadOfDefaultCount: 0,
          pr: null,
        }),
      )
    : null;
  state.refsAtom = input.repo
    ? Atom.make(
        AsyncResult.success({
          refs: input.repo.refs,
          isRepo: true,
          hasPrimaryRemote: true,
          nextCursor: null,
          totalCount: input.repo.refs.length,
        }),
      )
    : null;
  useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
  const anchor = document.createElement("div");
  document.body.append(anchor);
  return {
    anchor: { current: anchor },
    handle: PopoverCreateHandle(),
    [Symbol.dispose]: () => {
      if (input.draftId) useComposerDraftStore.getState().clearDraftThread(input.draftId);
      anchor.remove();
    },
  };
}

const machines = (["This Mac", "Server"] as const).map((label, index) => ({
  environmentId: EnvironmentId.make(index === 0 ? "environment" : "other"),
  projectId: ProjectId.make("project"),
  label,
  isPrimary: index === 0,
  machine: "server" as const,
}));

function Panel({
  fixture,
  draftId,
  draftEnvMode,
  worktreePath,
  isGitRepo = false,
  offersWorkspaceModes = false,
  forceNewWorktree = false,
  onMachines = false,
  withScripts = false,
  popover = false,
  usage = {
    providerInstanceId: null,
    providers: [],
    sources: [],
    model: null,
    contextWindow: null,
  },
}: {
  fixture: ReturnType<typeof setup>;
  draftId?: DraftId;
  /** Renders an unsent draft in this mode instead of a started thread. */
  draftEnvMode?: "local" | "worktree";
  worktreePath?: string | null;
  isGitRepo?: boolean;
  offersWorkspaceModes?: boolean;
  forceNewWorktree?: boolean;
  onMachines?: boolean;
  withScripts?: boolean;
  popover?: boolean;
  usage?: ThreadDetailsUsageInput;
}) {
  const noop = () => {};
  const scriptResult = async () => ({ ok: true }) as never;
  return (
    <ChatCanvasContext
      value={{
        container,
        lane: { padding: 48, minChatWidth: 640 },
        layout: resolveChatCanvasLayout({ container, preview: null }),
        previewKey: null,
        measureDetailsCard: noop,
        detailsCardTopInset: 0,
        preferredDetailsCard: placement,
        detailsCardPlacement: popover ? null : placement,
      }}
    >
      <ThreadDetailsPanel
        anchor={fixture.anchor}
        handle={fixture.handle}
        environmentId={threadRef.environmentId}
        threadId={threadRef.threadId}
        projectId={ProjectId.make("project")}
        {...(draftId ? { draftId } : {})}
        composerDraftTarget={draftId ?? threadRef}
        worktreePath={
          worktreePath !== undefined
            ? worktreePath
            : draftEnvMode === undefined
              ? state.folder
              : null
        }
        isServerThread={draftEnvMode === undefined}
        activeProjectName={state.workspaceRoot === SCRATCH_ROOT ? "No project" : "plain"}
        activeProjectScripts={withScripts ? [] : undefined}
        preferredScriptId={null}
        keybindings={[]}
        availableEditors={[]}
        showOpenInPicker={false}
        openInShortcutEnabled={false}
        gitCwd={state.folder}
        workspaceMutationId={null}
        isGitRepo={isGitRepo}
        offersWorkspaceModes={offersWorkspaceModes}
        forceNewWorktree={forceNewWorktree}
        envLocked={draftEnvMode === undefined}
        availableEnvironments={onMachines ? machines : []}
        {...(onMachines ? { onEnvironmentChange: noop } : {})}
        onEnvModeChange={noop}
        envMode={draftEnvMode ?? "local"}
        startFromOrigin={false}
        onStartFromOriginChange={noop}
        onComposerFocusRequest={noop}
        onRunProjectScript={noop}
        onAddProjectScript={scriptResult}
        onUpdateProjectScript={scriptResult}
        onDeleteProjectScript={scriptResult}
        usage={usage}
        taskList={null}
      />
    </ChatCanvasContext>
  );
}

it("updates the draft base branch instead of checking out a previous worktree when forceNewWorktree is set", async () => {
  const worktreePath = "/work/repo/.t3/worktrees/prev";
  const draftId = DraftId.make("multi-model-draft");
  using fixture = setup({
    workspaceRoot: "/work/repo",
    folder: worktreePath,
    hasServerThread: false,
    repo: {
      currentBranch: "t3/previous",
      refs: [
        { name: "t3/previous", current: true, isDefault: false, worktreePath },
        { name: "feature", current: false, isDefault: false, worktreePath: null },
        { name: "main", current: false, isDefault: true, worktreePath: "/work/repo" },
      ],
    },
    draftId,
  });
  const store = useComposerDraftStore.getState();
  store.setProjectDraftThreadId(
    scopeProjectRef(threadRef.environmentId, ProjectId.make("project")),
    draftId,
  );
  store.setDraftThreadContext(draftId, {
    branch: "t3/previous",
    worktreePath,
    envMode: "worktree",
  });

  await using _screen = await render(
    <Panel
      fixture={fixture}
      draftId={draftId}
      draftEnvMode="worktree"
      worktreePath={worktreePath}
      isGitRepo
      offersWorkspaceModes
      forceNewWorktree
    />,
  );

  const branchTrigger = page.getByRole("combobox", { name: /^Branch:/ });
  await expect.element(branchTrigger).toHaveAccessibleName("Branch: From t3/previous");
  await branchTrigger.click();
  await page.getByRole("option", { name: "feature", exact: true }).click();

  await expect.element(branchTrigger).toHaveAccessibleName("Branch: From feature");
  expect(useComposerDraftStore.getState().getDraftSession(draftId)).toMatchObject({
    branch: "feature",
    worktreePath: null,
    envMode: "worktree",
  });
});

it("shows local subscription cost and quota for each thread period without charging missing data", async () => {
  using fixture = setup({ workspaceRoot: "/work/repo", folder: "/work/repo" });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    usageUsdToIdrRate: 18900,
    usageSubscriptionPricesUsd: { codex: 200 },
    threadDetailsItems: {},
  });
  const weekly = { provider: "codex", window: "weekly", monthlyUsd: 20, percent: 8.75 } as const;
  state.spend = {
    total: { partial: true, shares: [weekly] },
    today: { partial: false, shares: [] },
    threeDays: {
      partial: true,
      shares: [{ provider: "claude", monthlyUsd: null, window: "monthly", percent: 0.5 }],
    },
    sevenDays: {
      partial: false,
      shares: [
        { ...weekly, percent: 4 },
        { provider: "claude", monthlyUsd: 100, window: "monthly", percent: 1 },
      ],
    },
  };
  await using screen = await render(
    <>
      <style>{stylesheet}</style>
      <Panel fixture={fixture} />
    </>,
  );
  const section = page.getByRole("region", { name: "Thread spend" });
  await expect.element(section.getByText(/82\.688/)).toBeVisible();
  await expect.element(section.getByText("8.75% weekly")).toBeVisible();
  await expect.element(section.getByText("Partial")).toBeVisible();
  expect(state.spendRequest).toHaveBeenCalledWith({
    environmentId: threadRef.environmentId,
    input: {
      threadId: threadRef.threadId,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
  });
  await page.screenshot({
    path: "../../../../../tmp/thread-spend.png",
    element: section.element(),
  });
  await section.getByText("Today").click();
  await expect.element(section.getByText("No recorded quota changes")).toBeVisible();
  await section.getByText("3 days").click();
  await expect.element(section.getByText("Price unavailable")).toBeVisible();
  await expect.element(section.getByText("0.5% monthly")).toBeVisible();
  await section.getByText("7 days").click();
  await expect.element(section.getByText(/56\.700/)).toBeVisible();
  await expect.element(section.getByText("1% monthly")).toBeVisible();
  await section.getByText("Total").click();
  await expect.element(section.getByText(/82\.688/)).toBeVisible();
  await screen.rerender(<Panel fixture={fixture} draftId={DraftId.make("draft")} />);
  await expect.element(section).not.toBeInTheDocument();
});

it("loads the permitted local CLI on first open and keeps selected Codex accounts separate", async () => {
  const checkedAt = "2030-12-07T08:00:00Z";
  using clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(checkedAt));
  using minute = vi.spyOn(minuteTick, "getSnapshot").mockReturnValue("2030-12-07T08:00");
  using fixture = setup({
    workspaceRoot: "/work/repo",
    folder: "/work/repo",
    repo: { currentBranch: "main", refs: [] },
  });
  // The real panel is anchored to the chat header; its width sets the popover's upper bound.
  fixture.anchor.current.style.cssText =
    "position:absolute;top:32px;left:32px;right:32px;height:40px";
  await using viewport = new AsyncDisposableStack();
  const { innerWidth, innerHeight } = window;
  viewport.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(1100, 720);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    threadDetailsItems: { usage: true, context: true },
  });
  const work: ServerProvider = {
    instanceId: ProviderInstanceId.make("work"),
    driver: ProviderDriverKind.make("codex"),
    displayName: "ChatGPT Work",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", subscriptionSharing: true, email: "work@example.test" },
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
  };
  const weekly = {
    id: "secondary",
    kind: "weekly",
    label: "Weekly",
    usedPercent: 17,
    resetsAt: "2030-12-07T10:00:00Z",
  } as const;
  const cli: UsageLimitSourceSnapshot = {
    id: UsageLimitSourceId.make("codex-cli-"),
    kind: "codexCli",
    label: "Codex CLI",
    checkedAt,
    accounts: [],
    quotaAccounts: [{ id: "local", label: "cli@example.test · Pro", windows: [weekly] }],
  };
  const native: ServerProvider = {
    ...work,
    instanceId: ProviderInstanceId.make("native"),
    displayName: "Codex",
    auth: { status: "authenticated", email: "native@example.test", label: "Pro" },
    usageLimits: {
      checkedAt,
      windows: [
        { ...weekly, usedPercent: 30 },
        { id: "primary", kind: "session", label: "Session", usedPercent: 8 },
      ],
    },
  };
  const personal = { ...work, instanceId: ProviderInstanceId.make("personal") };
  const antigravity: ServerProvider = {
    ...native,
    instanceId: ProviderInstanceId.make("agy"),
    driver: ProviderDriverKind.make("antigravity"),
    usageLimits: {
      checkedAt,
      windows: [{ ...weekly, id: "gemini-weekly", label: "Gemini weekly", usedPercent: 22 }],
    },
  };
  const contextWindow = deriveLatestContextWindowSnapshot([], {
    usedTokens: 3000,
    maxTokens: 10000,
    updatedAt: checkedAt,
  });
  const panel = (
    provider: ServerProvider,
    sources: readonly UsageLimitSourceSnapshot[],
    popover = true,
  ) => (
    <>
      <style>{stylesheet}</style>
      <Panel
        popover={popover}
        fixture={fixture}
        withScripts
        isGitRepo
        usage={{
          providerInstanceId: provider.instanceId,
          model: null,
          providers: [work, personal, native, antigravity],
          sources,
          contextWindow,
        }}
      />
    </>
  );
  await using screen = await render(panel(work, []));
  expect(state.refreshLimits).not.toHaveBeenCalled();
  await act(() => useRightPanelStore.getState().setThreadPanelOpen(threadRef, "popover", true));
  const card = page.getByRole("dialog", { name: "Thread details" });
  await expect.element(card.getByRole("combobox", { name: /^Branch:/ })).toBeVisible();
  await expect.element(card.getByText("Context", { exact: true })).toBeVisible();
  expect(state.spendRequest).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(state.refreshLimits).toHaveBeenCalledOnce());
  expect(state.refreshLimits.mock.calls[0]?.[1]).toEqual({
    environmentId: threadRef.environmentId,
    input: { limitsOnly: true, fresh: false },
  });
  await screen.rerender(panel(work, [cli]));
  const cliMeter = card.getByRole("link", { name: "Weekly: 83% left" });
  await expect.element(cliMeter).toBeVisible();
  await expect.element(cliMeter).toHaveAccessibleDescription(/cli@example.test.*Resets in 2h/);
  const track = cliMeter.element().querySelector(':scope > span[aria-hidden="true"]')!;
  expect(
    track.firstElementChild!.getBoundingClientRect().width / track.getBoundingClientRect().width,
  ).toBeCloseTo(0.83, 2);
  await expect.element(card.getByText("Codex CLI", { exact: true })).toBeVisible();
  await expect.element(card.getByRole("button", { name: "Manage usage" })).toBeVisible();
  await expect
    .element(card.getByRole("button", { name: "Manage usage" }))
    .toHaveAccessibleDescription(/work@example.test.*Track usage in ChatGPT/);
  expect(card.getByRole("link", { name: /% left/ }).all()).toHaveLength(1);
  await page.screenshot({
    path: "../../../../../tmp/thread-codex-managed.png",
    element: card.element(),
  });
  await screen.rerender(panel(personal, [cli]));
  await expect.element(card.getByRole("button", { name: "Manage usage" })).toBeVisible();
  await expect.element(card.getByText("Codex CLI", { exact: true })).not.toBeInTheDocument();
  await screen.rerender(panel(native, [cli], false));
  const session = page.getByRole("link", { name: "Session: 92% left" });
  await expect.element(session).toBeVisible();
  await expect.element(session).toHaveAccessibleDescription(/native@example.test/);
  await expect.element(page.getByRole("link", { name: "Weekly: 70% left" })).toBeVisible();
  expect(page.getByRole("link", { name: /% left/ }).all()).toHaveLength(2);
  await expect.element(page.getByText("Codex CLI", { exact: true })).not.toBeInTheDocument();
  await screen.rerender(panel(antigravity, [cli], false));
  await expect.element(page.getByRole("link", { name: "Gemini weekly: 78% left" })).toBeVisible();
  expect(page.getByRole("link", { name: /% left/ }).all()).toHaveLength(1);
  await screen.rerender(
    panel(work, [{ ...cli, quotaAccounts: [], error: "No subscription limits reported." }], false),
  );
  await expect.element(page.getByRole("link", { name: /% left/ })).not.toBeInTheDocument();
  expect(state.refreshLimits).toHaveBeenCalledOnce();
  clock.mockReturnValue(Date.parse("2030-12-07T08:06:00Z"));
  minute.mockReturnValue("2030-12-07T08:06");
  await screen.rerender(panel(work, [cli]));
  await act(() => useRightPanelStore.getState().setThreadPanelOpen(threadRef, "popover", true));
  await expect.element(cliMeter).toBeVisible();
  await vi.waitFor(() => expect(state.refreshLimits).toHaveBeenCalledTimes(2));
});

it("names the Changes row's line counts in words for screen readers", async () => {
  using fixture = setup({
    workspaceRoot: "/work/repo",
    folder: "/work/repo",
    repo: {
      currentBranch: "feature",
      refs: [{ name: "feature", current: true, isDefault: false, worktreePath: "/work/repo" }],
    },
    workingTree: { insertions: 84, deletions: 2 },
  });

  await using _screen = await render(<Panel fixture={fixture} isGitRepo />);

  const changes = page.getByRole("button", { name: /^Changes/ });
  await expect.element(changes).toHaveAccessibleName(/84 additions, 2 deletions/);
});

it("lists a linked issue when the project root is not a repository", async () => {
  using fixture = setup({
    workspaceRoot: "/work/plain",
    folder: "/work/plain",
    issues: [
      decodeIssueLink({
        tracker: "jira",
        host: "example.atlassian.net",
        scope: "PROJ",
        key: "PROJ-7",
        projectId: "project",
        url: "https://example.atlassian.net/browse/PROJ-7",
        source: "agent",
        linkedAt: "2026-12-10T00:00:00.000Z",
        displayKey: "PROJ-7",
        title: "Linked from a plain folder",
      }),
    ],
  });

  await using _screen = await render(<Panel fixture={fixture} />);

  await expect
    .element(page.getByRole("link", { name: "Issue PROJ-7: Linked from a plain folder" }))
    .toBeInTheDocument();
});
