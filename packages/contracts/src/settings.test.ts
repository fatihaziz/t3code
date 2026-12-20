import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { DEFAULT_READ_ALOUD_SETTINGS } from "./readAloud.ts";
import { AuthSettingsWriteScope } from "./auth.ts";
import { type CommandId, ProjectId } from "./baseSchemas.ts";
import {
  ProviderDriverKind,
  ProviderInstanceEnvironment,
  ProviderInstanceId,
} from "./providerInstance.ts";
import {
  type ClientSettingsPatch,
  ClientSettingsSchema,
  ClaudeSettings,
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_EFFICIENT_CONTEXT_LIMIT_TOKENS,
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_USAGE_QUOTA_EFFICIENCY_SCALE,
  DEFAULT_USAGE_SUBSCRIPTION_PRICES_USD,
  DEFAULT_USAGE_USD_TO_IDR_RATE,
  applyServerSettingsWirePatch,
  diffServerSettingsWire,
  decodeSparseServerSettings,
  encodeSparseServerSettings,
  MAX_EFFICIENT_CONTEXT_LIMIT_TOKENS,
  MAX_USAGE_SUBSCRIPTION_PRICE_USD,
  MAX_USAGE_USD_TO_IDR_RATE,
  MIN_EFFICIENT_CONTEXT_LIMIT_TOKENS,
  MIN_USAGE_SUBSCRIPTION_PRICE_USD,
  MIN_USAGE_USD_TO_IDR_RATE,
  requiredScopesForServerSettingsPatch,
  requiredScopesForProjectMutation,
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  resolveReportedProviderEnabled,
  ServerSettings,
  ServerSettingsPatch,
  withIdleCompaction,
} from "./settings.ts";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const encodeClientSettings = Schema.encodeSync(ClientSettingsSchema);
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const encodeProviderInstanceEnvironment = Schema.encodeSync(ProviderInstanceEnvironment);
const decodeProviderInstanceEnvironment = Schema.decodeSync(ProviderInstanceEnvironment);
// The environment variable shape builds released before secret references decode.
const decodeStringOnlyEnvironment = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({ name: Schema.String, value: Schema.String, sensitive: Schema.Boolean }),
  ),
);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
const encodeServerSettingsPatch = Schema.encodeSync(ServerSettingsPatch);
const decodeClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);

describe("storage cleanup settings", () => {
  it("keeps cleanup disabled for existing installations", () => {
    expect(decodeServerSettings({}).worktreeCleanup).toBeNull();
    expect(decodeServerSettings({}).storageCleanup).toEqual({
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: false,
      worktreeOnDelete: false,
      worktreeUnchanged: false,
      worktreeKeepWhen: "uncommitted-changes",
      browserArtifactsAfterDays: null,
      logsAfterDays: null,
    });
  });

  it("decodes older custom rules with the default local-file policy", () => {
    const settings = decodeServerSettings({
      worktreeCleanup: {
        mode: "custom",
        rules: {
          worktreeAfterDays: 8,
          worktreeOnMerge: false,
          worktreeOnDelete: false,
          worktreeUnchanged: false,
        },
      },
    });
    expect(settings.worktreeCleanup).toMatchObject({
      rules: { worktreeKeepWhen: "uncommitted-changes" },
    });
    expect(
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } }),
    ).toEqual({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } });
    expect(() =>
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "unknown" } }),
    ).toThrow();
  });
});

describe("ServerSettings secret providers", () => {
  it("stores a provider environment secret reference in a layout older builds still decode", () => {
    const providerInstances = (secret: unknown) => ({
      codex: {
        driver: "codex",
        environment: [
          { name: "OPENAI_API_KEY", sensitive: true, value: "", secret },
          { name: "BASE_URL", value: "https://example.test" },
        ],
      },
    });
    const secret = { provider: "personal", reference: "op://Private/OpenAI/credential" };
    const environment = decodeServerSettings({ providerInstances: providerInstances(secret) })
      .providerInstances[ProviderInstanceId.make("codex")]?.environment;
    expect(environment).toEqual([
      { name: "OPENAI_API_KEY", value: secret, sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    const encoded = encodeProviderInstanceEnvironment(environment ?? []);
    expect(encoded).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true, secret },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);
    expect(decodeProviderInstanceEnvironment(encoded)).toEqual(environment);
    expect(decodeStringOnlyEnvironment(encoded)).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    for (const invalid of [
      { provider: "My Vault", reference: "op://a/b/c" },
      { provider: "personal", reference: " " },
      { provider: "personal", reference: "op://Private/OpenAI\n/credential" },
      { provider: "personal", reference: "x".repeat(1025) },
    ]) {
      expect(() =>
        decodeServerSettings({ providerInstances: providerInstances(invalid) }),
      ).toThrow();
    }
  });
});

describe("custom model settings", () => {
  const capabilities = {
    optionDescriptors: [
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [{ id: "high", label: "High", isDefault: true }],
      },
    ],
  };

  it("accepts legacy bare slugs alongside full entries", () => {
    const decoded = decodeClaudeSettings({
      customModels: ["bare-slug", { slug: "named", name: "Named", capabilities }],
    });
    expect(decoded.customModels).toEqual([
      "bare-slug",
      { slug: "named", name: "Named", capabilities },
    ]);
  });
});

describe("resolveIdleCompaction", () => {
  it("lets a Claude instance override the global default", () => {
    const settings = decodeServerSettings({
      idleCompaction: "off",
      providerInstances: {
        claude_work: { driver: "claudeAgent", config: { idleCompaction: "onReturn" } },
        claude_personal: { driver: "claudeAgent" },
      },
    });
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_work"))).toBe(
      "onReturn",
    );
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_personal"))).toBe("off");
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claudeAgent"))).toBe("off");
  });

  it("keeps the legacy switch a boolean, as shipped clients decode it", () => {
    const encode = Schema.encodeSync(Schema.toCodecJson(ServerSettings));
    for (const mode of ["onReturn", "beforeCacheExpires", "off"] as const) {
      const encoded = encode(withIdleCompaction(DEFAULT_SERVER_SETTINGS, mode)) as {
        readonly compactIdleThreads: unknown;
        readonly idleCompaction: unknown;
      };
      expect(encoded.compactIdleThreads).toBe(mode === "beforeCacheExpires");
      expect(encoded.idleCompaction).toBe(mode);
    }
  });
});

describe("ClientSettings quit confirmation", () => {
  it.each([
    [true, "hold"],
    [false, "direct"],
  ] as const)("migrates the legacy %s value to %s", (legacyValue, mode) => {
    const settings = decodeClientSettings({ confirmQuit: legacyValue });

    expect(settings.confirmQuit).toBe(mode);
    expect(encodeClientSettings(settings).confirmQuit).toBe(mode);
  });
});

describe("provider enabled defaults", () => {
  it("resolves instance enabled state with explicit false winning", () => {
    const cursor = ProviderDriverKind.make("cursor");
    const codex = ProviderDriverKind.make("codex");
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: {} })).toBe(false);
    expect(resolveProviderInstanceEnabled({ driver: codex, config: {} })).toBe(true);
    expect(
      resolveProviderInstanceEnabled({ driver: ProviderDriverKind.make("ollama"), config: {} }),
    ).toBe(true);
    expect(resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: {} })).toBe(
      true,
    );
    expect(resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: {} })).toBe(
      false,
    );
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: { enabled: true } })).toBe(
      true,
    );
    expect(
      resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: { enabled: false } }),
    ).toBe(false);
    expect(
      resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: { enabled: true } }),
    ).toBe(false);
  });
});

describe("ServerSettings.sourceControlWritingStyle", () => {
  it.each([
    { legacy: "", mode: "repo_conventions", customInstructions: "" },
    {
      legacy: "  Prefer concise wording.\nKeep issue references.  ",
      mode: "custom",
      customInstructions: "Prefer concise wording.\nKeep issue references.",
    },
  ])("normalizes legacy writing style $legacy in snapshots only", ({ legacy, ...expected }) => {
    const style = { ...expected, followChangeRequestTemplates: true };
    for (const [input, normalized] of [
      [{ sourceControlWritingStyle: legacy }, { sourceControlWritingStyle: style }],
      [
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: legacy } } },
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: style } } },
      ],
    ] as const) {
      const settings = decodeServerSettings(input);
      expect(settings).toMatchObject(normalized);
      expect(encodeServerSettings(settings)).toMatchObject(normalized);
      expect(() => decodeServerSettingsPatch(input)).toThrow();
    }
  });
});

const decodeDeviceHostSettings = Schema.decodeSync(ServerSettings);

it("validates remote device hosts and rejects ambiguous host ids", () => {
  const host = { id: "mini", label: "Mac mini", target: "user@mini", port: 2222 };
  // Hosts saved before Expo hosts existed have no `kind`; they are SSH hosts.
  expect(decodeDeviceHostSettings({ deviceHosts: [host] }).deviceHosts).toEqual([
    { kind: "ssh", ...host },
  ]);
  expect(() => decodeDeviceHostSettings({ deviceHosts: [host, host] })).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, id: "local" }] })).toThrow();
  expect(() =>
    decodeDeviceHostSettings({ deviceHosts: [{ ...host, target: "-oProxyCommand=bad" }] }),
  ).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, port: 0 }] })).toThrow();
});

describe("ServerSettings project overrides across versions", () => {
  it("sends back an override key from a newer server when an older client edits the entry", () => {
    const projectId = ProjectId.make("project-a");
    // As an older client reads a newer server's settings, with one key it does not know.
    const entry = decodeServerSettings({
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, addedByNewerServer: { mode: "kept" } },
      },
    }).projectSettingsOverrides[projectId];

    const sent = encodeServerSettingsPatch({
      projectSettingsOverrides: { [projectId]: { ...entry, defaultAutoPull: false } },
    });

    expect(decodeServerSettingsPatch(sent).projectSettingsOverrides?.[projectId]).toEqual({
      defaultAutoPull: false,
      addedByNewerServer: { mode: "kept" },
    });
  });
});

describe("resolveReportedProviderEnabled", () => {
  const instanceId = ProviderInstanceId.make("grok");
  const projectId = ProjectId.make("project-a");
  const grok = { driver: ProviderDriverKind.make("grok"), enabled: true };
  const settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: { [instanceId]: grok },
  };
  // Older servers omit `availability`.
  const live = {
    instanceId,
    driver: "grok",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
  };

  it("keeps a legacy Grok an older server still runs selectable", () => {
    expect(resolveReportedProviderEnabled(settings, null, live)).toBe(true);
    expect(
      resolveReportedProviderEnabled(settings, null, { ...live, auth: { status: "unknown" } }),
    ).toBe(true);
    expect(
      resolveReportedProviderEnabled(settings, null, {
        ...live,
        auth: { status: "unauthenticated" },
      }),
    ).toBe(false);
    expect(
      resolveReportedProviderEnabled(settings, null, {
        ...live,
        installed: false,
        availability: "unavailable",
      }),
    ).toBe(false);
  });

  it("still honors every off switch for a live legacy Grok", () => {
    const off = (instance: ServerSettings["providerInstances"][ProviderInstanceId]) =>
      resolveReportedProviderEnabled(
        { ...settings, providerInstances: { [instanceId]: instance } },
        null,
        live,
      );
    expect(off({ ...grok, enabled: false })).toBe(false);
    expect(off({ driver: grok.driver, config: { enabled: false } })).toBe(false);
    expect(
      resolveReportedProviderEnabled(
        {
          ...settings,
          projectSettingsOverrides: {
            [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
          },
        },
        projectId,
        live,
      ),
    ).toBe(false);
  });
});

describe("resolveProjectProviderInstanceEnabled", () => {
  const projectId = "project-a" as ProjectId;
  const instanceId = ProviderInstanceId.make("codex_work");

  it("lets a project disable an instance the machine enabled", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    };
    expect(resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)).toBe(false);
  });
});

describe("requiredScopesForProjectMutation", () => {
  it("adds the settings scope only when a mutation carries scripts", () => {
    const projectId = "project-1" as ProjectId;
    const commandId = "command-1" as CommandId;
    expect(
      requiredScopesForProjectMutation({ type: "project.update", commandId, projectId }),
    ).toEqual(["orchestration:operate"]);
    expect(
      requiredScopesForProjectMutation({
        type: "project.update",
        commandId,
        projectId,
        scripts: [],
      }),
    ).toEqual(["orchestration:operate", "settings:write"]);
  });
});

describe("server model preferences", () => {
  it("distinguishes unmigrated lists from deliberately cleared lists", () => {
    expect(decodeServerSettings({})).toMatchObject({
      favorites: null,
      providerModelPreferences: null,
    });
    const input = { favorites: [], providerModelPreferences: {} };
    expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
    expect(decodeServerSettingsPatch(input)).toEqual(input);
  });
});

it.each(["chatgpt", "openai"])(
  "disables retired %s read aloud without resetting other preferences",
  (provider) => {
    const settings = decodeClientSettings({
      speechCorrectionWord: "correct",
      readAloud: {
        ...DEFAULT_READ_ALOUD_SETTINGS,
        provider,
        speed: 1.25,
        backgroundPlayback: false,
      },
    });
    expect(settings.readAloud).toEqual({
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "off",
      speed: 1.25,
      backgroundPlayback: false,
    });
    expect(settings.speechCorrectionWord).toBe("correct");
  },
);

describe("efficientContextLimitTokens", () => {
  it("shares one nullable limit through server settings and rejects invalid patches", () => {
    expect(decodeServerSettings({}).efficientContextLimitTokens).toBe(
      DEFAULT_EFFICIENT_CONTEXT_LIMIT_TOKENS,
    );
    expect(decodeClientSettings({ efficientContextLimitTokens: 180_000 })).not.toHaveProperty(
      "efficientContextLimitTokens",
    );
    for (const efficientContextLimitTokens of [
      null,
      MIN_EFFICIENT_CONTEXT_LIMIT_TOKENS,
      200_000,
      MAX_EFFICIENT_CONTEXT_LIMIT_TOKENS,
    ]) {
      const patch = { efficientContextLimitTokens, autoCompactAtEfficientContext: true };
      expect(decodeServerSettingsPatch(patch)).toEqual(patch);
      expect(decodeServerSettings(patch)).toMatchObject(patch);
      expect(requiredScopesForServerSettingsPatch(patch)).toEqual([AuthSettingsWriteScope]);
    }
    for (const efficientContextLimitTokens of [19_999, 1_000_001, 200_000.5]) {
      expect(() => decodeServerSettingsPatch({ efficientContextLimitTokens })).toThrow();
      expect(() => decodeServerSettings({ efficientContextLimitTokens })).toThrow();
    }
  });
});

describe("usage quota efficiency settings", () => {
  it("defaults the scale and IDR rate for sparse or older client settings", () => {
    expect(DEFAULT_CLIENT_SETTINGS.usageQuotaEfficiencyScale).toBe(
      DEFAULT_USAGE_QUOTA_EFFICIENCY_SCALE,
    );
    expect(DEFAULT_CLIENT_SETTINGS.usageUsdToIdrRate).toBe(DEFAULT_USAGE_USD_TO_IDR_RATE);
    const sparse = decodeClientSettings({});
    expect(sparse.usageQuotaEfficiencyScale).toBe("per_1_percent");
    expect(sparse.usageUsdToIdrRate).toBe(18900);
    expect(
      decodeClientSettings({ usageQuotaEfficiencyScale: "per_100_percent" })
        .usageQuotaEfficiencyScale,
    ).toBe("per_100_percent");
    expect(decodeClientSettings({ usageUsdToIdrRate: 16500 }).usageUsdToIdrRate).toBe(16500);
    expect(
      decodeClientSettings({
        usageQuotaEfficiencyScale: "per_100_percent",
      } satisfies ClientSettingsPatch),
    ).toMatchObject({
      usageQuotaEfficiencyScale: "per_100_percent",
    });
    expect(
      decodeClientSettings({ usageUsdToIdrRate: 16500 } satisfies ClientSettingsPatch),
    ).toMatchObject({
      usageUsdToIdrRate: 16500,
    });
    expect(DEFAULT_CLIENT_SETTINGS.usageSubscriptionPricesUsd).toEqual(
      DEFAULT_USAGE_SUBSCRIPTION_PRICES_USD,
    );
    expect(decodeClientSettings({}).usageSubscriptionPricesUsd).toEqual({});
    expect(
      decodeClientSettings({ usageSubscriptionPricesUsd: { codex: 200, claude: 100 } })
        .usageSubscriptionPricesUsd,
    ).toEqual({ codex: 200, claude: 100 });
    expect(
      decodeClientSettings({
        usageSubscriptionPricesUsd: { cursor: 20 },
      } satisfies ClientSettingsPatch),
    ).toMatchObject({
      usageSubscriptionPricesUsd: { cursor: 20 },
    });
  });

  it("accepts only finite rates within the supported range", () => {
    expect(
      decodeClientSettings({ usageUsdToIdrRate: MIN_USAGE_USD_TO_IDR_RATE }).usageUsdToIdrRate,
    ).toBe(MIN_USAGE_USD_TO_IDR_RATE);
    expect(
      decodeClientSettings({ usageUsdToIdrRate: MAX_USAGE_USD_TO_IDR_RATE }).usageUsdToIdrRate,
    ).toBe(MAX_USAGE_USD_TO_IDR_RATE);
    expect(() =>
      decodeClientSettings({ usageUsdToIdrRate: MIN_USAGE_USD_TO_IDR_RATE - 1 }),
    ).toThrow();
    expect(() =>
      decodeClientSettings({ usageUsdToIdrRate: MAX_USAGE_USD_TO_IDR_RATE + 1 }),
    ).toThrow();
    expect(() => decodeClientSettings({ usageUsdToIdrRate: Number.POSITIVE_INFINITY })).toThrow();
    expect(() => decodeClientSettings({ usageQuotaEfficiencyScale: "percent" })).toThrow();
    expect(
      decodeClientSettings({
        usageSubscriptionPricesUsd: { codex: MIN_USAGE_SUBSCRIPTION_PRICE_USD },
      }).usageSubscriptionPricesUsd,
    ).toEqual({ codex: MIN_USAGE_SUBSCRIPTION_PRICE_USD });
    expect(
      decodeClientSettings({
        usageSubscriptionPricesUsd: { codex: MAX_USAGE_SUBSCRIPTION_PRICE_USD },
      }).usageSubscriptionPricesUsd,
    ).toEqual({ codex: MAX_USAGE_SUBSCRIPTION_PRICE_USD });
    expect(() =>
      decodeClientSettings({
        usageSubscriptionPricesUsd: { codex: MIN_USAGE_SUBSCRIPTION_PRICE_USD - 0.01 },
      }),
    ).toThrow();
    expect(() =>
      decodeClientSettings({
        usageSubscriptionPricesUsd: { codex: MAX_USAGE_SUBSCRIPTION_PRICE_USD + 1 },
      }),
    ).toThrow();
    expect(() =>
      decodeClientSettings({ usageSubscriptionPricesUsd: { codex: Number.POSITIVE_INFINITY } }),
    ).toThrow();
  });
});

describe("forumDefaults server settings", () => {
  const validForumDefaults = {
    mode: "forum" as const,
    kind: "code" as const,
    autoSize: false,
    helpers: [
      {
        id: "a20d2cb0-0ed2-4b42-88b7-16fa9b0fc2f1",
        role: "Security",
        instructions: "Audit boundaries",
        target: {
          instanceId: "codex",
          model: "gpt-5",
          options: [{ id: "reasoningEffort", value: "high" }],
        },
      },
      {
        id: "a20d2cb0-0ed2-4b42-88b7-16fa9b0fc2f2",
        role: "Perf",
        instructions: "Check hot paths",
        target: {
          instanceId: "claudeAgent",
          model: "sonnet",
          options: [{ id: "effort", value: "medium" }],
        },
      },
    ],
    pool: [],
    sources: [],
    skills: [],
    evaluation: "independent" as const,
    synthesis: true,
    forum: {
      chair: {
        instanceId: "codex",
        model: "gpt-5",
        options: [{ id: "reasoningEffort", value: "high" }],
      },
      evaluator: "decision" as const,
      autonomous: true,
      maxPosts: 6,
    },
  };

  it("keeps a cleared preset library empty, and scopes writes independently of defaults", () => {
    const team = {
      ...validForumDefaults,
      forum: { ...validForumDefaults.forum, autonomous: false },
    };
    const item = { name: "Design review", team };
    const patch = decodeServerSettingsPatch({ forumPresets: [item] });
    expect(requiredScopesForServerSettingsPatch(patch)).toEqual([AuthSettingsWriteScope]);
    const defaults = decodeServerSettings({ forumDefaults: validForumDefaults });
    expect(defaults.forumPresets).toBeNull();
    const full = decodeServerSettings({ forumDefaults: validForumDefaults, ...patch });
    const empty = decodeServerSettings({ forumDefaults: validForumDefaults, forumPresets: [] });
    expect(decodeSparseServerSettings(encodeSparseServerSettings(full)).forumPresets).toEqual([
      item,
    ]);
    for (const [from, to] of [
      [defaults, full],
      [full, empty],
      [empty, defaults],
    ] as const) {
      expect(applyServerSettingsWirePatch(from, diffServerSettingsWire(from, to))).toEqual(to);
    }
    for (const bad of [
      [{ ...item, name: " " }],
      [{ ...item, name: "a".repeat(65) }],
      [{ ...item, name: "a\nb" }],
      [item, { ...item, name: "DESIGN REVIEW" }],
      [{ ...item, team: validForumDefaults }],
      [{ ...item, team: { ...team, mode: "swarm" } }],
    ])
      expect(() => decodeServerSettingsPatch({ forumPresets: bad })).toThrow();
  });

  it("defaults to null, roundtrips forum-only defaults, and enforces settings:write scope", () => {
    expect(DEFAULT_SERVER_SETTINGS.forumDefaults).toBeNull();
    expect(decodeServerSettings({}).forumDefaults).toBeNull();

    const patch = { forumDefaults: validForumDefaults };
    const decodedPatch = decodeServerSettingsPatch(patch);
    expect(decodedPatch).toEqual(patch);
    expect(requiredScopesForServerSettingsPatch(decodedPatch)).toEqual([AuthSettingsWriteScope]);
    expect(requiredScopesForServerSettingsPatch({ forumDefaults: null })).toEqual([
      AuthSettingsWriteScope,
    ]);

    const settings = decodeServerSettings(patch);
    expect(settings.forumDefaults).toEqual(validForumDefaults);
    expect(decodeSparseServerSettings(encodeSparseServerSettings(settings)).forumDefaults).toEqual(
      validForumDefaults,
    );
    expect(encodeServerSettings(settings).forumDefaults).toEqual(validForumDefaults);
    expect(decodeServerSettingsPatch({ forumDefaults: null })).toEqual({ forumDefaults: null });
  });

  it("rejects non-forum modes and malformed forum defaults", () => {
    const nonForumModes = (["one", "compare", "swarm"] as const).map((mode) => {
      const { forum: _omit, ...rest } = validForumDefaults;
      return { ...rest, mode };
    });
    const invalidValues: ReadonlyArray<unknown> = [
      ...nonForumModes,
      { ...validForumDefaults, autoSize: true },
      { ...validForumDefaults, helpers: [] },
      {
        ...validForumDefaults,
        helpers: [{ ...validForumDefaults.helpers[0]!, target: undefined }],
      },
      { ...validForumDefaults, forum: { ...validForumDefaults.forum, maxPosts: 3 } },
      { ...validForumDefaults, forum: { ...validForumDefaults.forum, maxPosts: 65 } },
      {
        ...validForumDefaults,
        forum: {
          ...validForumDefaults.forum,
          chair: {
            ...validForumDefaults.forum.chair,
            options: [
              { id: "reasoningEffort", value: "high" },
              { id: "reasoningEffort", value: "low" },
            ],
          },
        },
      },
    ];
    for (const forumDefaults of invalidValues) {
      expect(() => decodeServerSettings({ forumDefaults })).toThrow();
      expect(() => decodeServerSettingsPatch({ forumDefaults })).toThrow();
    }
  });
});
