import { describe, expect, it } from "vite-plus/test";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  COMPOSER_CONTEXT_KINDS,
  ComposerContextRecord,
  ForumSwarmTeam,
  OrchestrationMessageContext,
  SwarmTeam,
} from "./composerContext.ts";

const decodeRecord = Schema.decodeUnknownOption(ComposerContextRecord);
const decodeContext = Schema.decodeUnknownSync(OrchestrationMessageContext);
const encodeContext = Schema.encodeSync(OrchestrationMessageContext);

const base = { version: 1, contextId: "ctx_1" } as const;

const knownRecords: Record<(typeof COMPOSER_CONTEXT_KINDS)[number], Record<string, unknown>> = {
  image: {
    ...base,
    kind: "image",
    label: "checkout-error.png",
    attachmentId: "att_1",
    name: "checkout-error.png",
    mimeType: "image/png",
    sizeBytes: 1234,
  },
  file: {
    ...base,
    kind: "file",
    label: "notes.txt",
    attachmentId: "att_2",
    name: "notes.txt",
    mimeType: "text/plain",
    sizeBytes: 12,
  },
  terminal: {
    ...base,
    kind: "terminal",
    label: "Terminal 1 lines 509-514",
    terminalId: "term-1",
    terminalLabel: "Terminal 1",
    lineStart: 509,
    lineEnd: 514,
    text: "error: boom\n  at main.ts:1",
  },
  element: {
    ...base,
    kind: "element",
    label: "<Button>",
    pageUrl: "http://localhost:3000/checkout",
    pageTitle: "Checkout",
    tagName: "button",
    selector: "#pay",
    htmlPreview: '<button id="pay">Pay</button>',
    componentName: "Button",
    source: { functionName: "Button", fileName: "Button.tsx", lineNumber: 12, columnNumber: 3 },
    styles: "color: red;",
  },
  "preview-annotation": {
    ...base,
    kind: "preview-annotation",
    label: "Checkout",
    annotationId: "ann_1",
    pageUrl: "http://localhost:3000/checkout",
    pageTitle: "Checkout",
    comment: "Make this bigger",
    targetSummary: "1 selected element",
    styleChanges: ["font-size: 20px"],
    elements: [
      {
        pageUrl: "http://localhost:3000/checkout",
        pageTitle: "Checkout",
        tagName: "button",
        selector: "#pay",
        htmlPreview: "<button>Pay</button>",
        componentName: "Button",
        source: null,
        styles: "",
      },
    ],
    screenshotContextId: "ctx_2",
  },
  "review-comment": {
    ...base,
    kind: "review-comment",
    label: "ChatComposer.tsx L4118",
    sectionId: "diff-1",
    sectionTitle: "Changes",
    filePath: "apps/web/src/ChatComposer.tsx",
    startIndex: 4118,
    endIndex: 4118,
    rangeLabel: "L4118",
    text: "Why is this here?",
    diff: "+ const x = 1;",
    fenceLanguage: "diff",
    pullRequest: {
      number: 42,
      title: "Improve context chips",
      url: "https://github.com/pingdotgg/t3code/pull/42",
      headBranch: "feat/context-chips",
      baseBranch: "main",
      state: "open",
      isDraft: false,
    },
  },
  mention: { ...base, kind: "mention", label: "@src/index.ts", path: "src/index.ts" },
  skill: { ...base, kind: "skill", label: "$pinchtab", name: "pinchtab" },
  thread: {
    ...base,
    kind: "thread",
    label: "Fix login flow",
    environmentId: "environment-1",
    threadId: "thread-1",
    title: "Fix login flow",
  },
  "thread-group": {
    ...base,
    kind: "thread-group",
    label: "Backend / Auth",
    environmentId: "environment-1",
    groupId: "group-auth",
    name: "Auth",
    breadcrumb: "Backend / Auth",
    parents: [{ id: "group-backend", name: "Backend" }],
  },
  environment: {
    ...base,
    kind: "environment",
    label: "vps",
    environmentId: "environment-vps",
  },
  response: {
    ...base,
    kind: "response",
    label: "Reviewer (search) finished",
    citation: {
      version: 1,
      environmentId: "environment-1",
      threadId: "thread-1",
      messageId: "message-1",
      text: "Reviewer (search) finished and returned blocked on one finding.",
      start: 0,
      end: 63,
      prefix: "",
      suffix: " I read its report",
    },
    itemId: "turn-item-1",
    subagents: [
      { threadId: "thread-2", title: "review pr 412 (search)" },
      { threadId: "thread-3", title: "review pr 413", environmentId: "environment-2" },
    ],
  },
};

describe("ComposerContextRecord", () => {
  it("keeps unknown kinds with their payload", () => {
    const decoded = decodeRecord({
      ...base,
      kind: "future-thing",
      label: "Future",
      payload: { anything: [1, 2, 3] },
    });
    expect(Option.getOrThrow(decoded)).toEqual({
      version: 1,
      contextId: "ctx_1",
      kind: "future-thing",
      label: "Future",
      payload: { anything: [1, 2, 3] },
    });
  });
});

describe("OrchestrationMessageContext", () => {
  it("round-trips standalone team assignments and rejects ambiguous IDs and options", () => {
    const helper = {
      id: "a20d2cb0-0ed2-4b42-88b7-16fa9b0fc2fb",
      role: "Reviewer",
      instructions: "",
      target: { instanceId: "local", model: "review", options: [{ id: "effort", value: "high" }] },
    };
    const team = {
      mode: "compare",
      kind: "code",
      autoSize: false,
      helpers: [helper],
      pool: [helper.target],
      sources: [],
      skills: [],
      evaluation: "lead",
      synthesis: true,
    };
    const wire = { version: 1, records: [], team };
    expect(decodeContext(encodeContext(decodeContext(wire)))).toEqual(wire);
    for (const helpers of [
      [helper, helper],
      [{ ...helper, id: "not-a-uuid" }],
      [
        {
          ...helper,
          target: {
            ...helper.target,
            options: helper.target.options.concat(helper.target.options),
          },
        },
      ],
    ]) {
      expect(() => decodeContext({ ...wire, team: { ...team, helpers } })).toThrow();
    }
  });

  it("enforces forum team invariants while preserving one, compare, and swarm modes", () => {
    const makeHelper = (index: number, withTarget = true) => ({
      id: `a20d2cb0-0ed2-4b42-88b7-16fa9b0fc2f${index}`,
      role: `Participant ${index}`,
      instructions: `Check angle ${index}`,
      ...(withTarget
        ? {
            target: {
              instanceId: "local",
              model: `model-${index}`,
              options: [{ id: "effort", value: index % 2 === 0 ? "high" : "medium" }],
            },
          }
        : {}),
    });
    const chair = {
      instanceId: "chair",
      model: "chair-model",
      options: [{ id: "effort", value: "high" }],
    };
    const evaluator = {
      instanceId: "eval",
      model: "eval-model",
      options: [{ id: "effort", value: "low" }],
    };
    const baseForumTeam = {
      mode: "forum" as const,
      kind: "code" as const,
      autoSize: false,
      helpers: [makeHelper(1)],
      pool: [],
      sources: [],
      skills: [],
      evaluation: "independent" as const,
      synthesis: true,
      forum: {
        chair,
        evaluator: "decision" as const,
        autonomous: true,
        maxPosts: 4,
      },
    };

    const decodeTeam = Schema.decodeUnknownSync(SwarmTeam);
    const encodeTeam = Schema.encodeSync(SwarmTeam);
    const decodeForumTeam = Schema.decodeUnknownSync(ForumSwarmTeam);

    // Valid forum roundtrips: 1 helper w/ decision evaluator, 8 helpers w/ model evaluator.
    expect(decodeTeam(encodeTeam(decodeTeam(baseForumTeam)))).toEqual(baseForumTeam);
    expect(decodeForumTeam(baseForumTeam)).toEqual(baseForumTeam);

    const eightHelpers = Array.from({ length: 8 }, (_, index) => makeHelper(index));
    const maxForumTeam = {
      ...baseForumTeam,
      helpers: eightHelpers,
      pool: [chair, evaluator],
      forum: { chair, evaluator, autonomous: false, maxPosts: 10 },
    };
    expect(decodeTeam(encodeTeam(decodeTeam(maxForumTeam)))).toEqual(maxForumTeam);
    expect(decodeTeam({ ...maxForumTeam, forum: { ...maxForumTeam.forum, maxPosts: 64 } })).toEqual(
      { ...maxForumTeam, forum: { ...maxForumTeam.forum, maxPosts: 64 } },
    );

    // Preserved modes remain valid without `forum`, including autoSize, empty helpers, >8 helpers.
    const preserved = [
      { ...baseForumTeam, mode: "one", autoSize: false, helpers: [] },
      { ...baseForumTeam, mode: "compare", autoSize: true, helpers: [] },
      {
        ...baseForumTeam,
        mode: "swarm",
        autoSize: true,
        helpers: Array.from({ length: 9 }, (_, index) => makeHelper(index, false)),
      },
    ].map(({ forum: _omit, ...rest }) => rest);
    for (const candidate of preserved) {
      expect(decodeTeam(candidate)).toEqual(candidate);
      expect(() => decodeForumTeam(candidate)).toThrow();
    }

    // Malformed forum configurations must fail.
    const duplicateOption = [
      { id: "effort", value: "high" },
      { id: " effort ", value: "low" },
    ];
    const invalidTeams: ReadonlyArray<unknown> = [
      // Missing forum on forum mode
      (({ forum: _omit, ...rest }) => rest)(baseForumTeam),
      // All Hands present on non-forum modes
      { ...baseForumTeam, mode: "one" },
      { ...baseForumTeam, mode: "compare" },
      { ...baseForumTeam, mode: "swarm" },
      // autoSize disallowed in forum mode
      { ...baseForumTeam, autoSize: true },
      // Helper count bounds (1-8)
      { ...baseForumTeam, helpers: [] },
      {
        ...maxForumTeam,
        helpers: Array.from({ length: 9 }, (_, index) => makeHelper(index)),
        forum: { ...maxForumTeam.forum, maxPosts: 64 },
      },
      // Unpinned helper
      { ...baseForumTeam, helpers: [makeHelper(1, false)] },
      // maxPosts bounds (integer 4-64 and >= helpers.length + 2)
      { ...baseForumTeam, forum: { ...baseForumTeam.forum, maxPosts: 3 } },
      { ...baseForumTeam, forum: { ...baseForumTeam.forum, maxPosts: 65 } },
      { ...baseForumTeam, forum: { ...baseForumTeam.forum, maxPosts: 4.5 } },
      {
        ...baseForumTeam,
        helpers: [makeHelper(1), makeHelper(2), makeHelper(3)],
        forum: { ...baseForumTeam.forum, maxPosts: 4 },
      },
      {
        ...maxForumTeam,
        forum: { ...maxForumTeam.forum, maxPosts: 9 },
      },
      // Duplicate option IDs across chair, evaluator, helper target, pool
      {
        ...baseForumTeam,
        forum: { ...baseForumTeam.forum, chair: { ...chair, options: duplicateOption } },
      },
      {
        ...baseForumTeam,
        forum: { ...baseForumTeam.forum, evaluator: { ...evaluator, options: duplicateOption } },
      },
      {
        ...baseForumTeam,
        helpers: [{ ...makeHelper(1), target: { ...chair, options: duplicateOption } }],
      },
      {
        ...baseForumTeam,
        pool: [{ ...chair, options: duplicateOption }],
      },
    ];
    for (const invalid of invalidTeams) {
      expect(() => decodeTeam(invalid)).toThrow();
    }
  });

  it("drops undecodable records and keeps valid siblings", () => {
    const context = decodeContext({
      version: 1,
      records: [
        knownRecords.skill,
        { version: 1, kind: "image" },
        { ...knownRecords.terminal, contextId: "ctx_2" },
      ],
    });
    expect(context.records.map((record) => record.kind)).toEqual(["skill", "terminal"]);
  });
});

describe("ReviewCommentContextRecord", () => {
  it("accepts a section id derived from a maximum-length file path", () => {
    const filePath = `src/${"a".repeat(2_044)}`;
    const decoded = decodeRecord({
      ...knownRecords["review-comment"],
      sectionId: `pull-request-guide:${filePath}`,
      filePath,
    });
    expect(Option.getOrThrow(decoded)).toMatchObject({ kind: "review-comment", filePath });
  });
});
