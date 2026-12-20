import {
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type SwarmTeam,
  type OrchestrationV2ConversationMessage,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import appCss from "../../index.css?inline";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { TeamComposer } from "./TeamComposer";
import { ForumRoom } from "./ForumRoom";

const instanceId = ProviderInstanceId.make("codex");
const lead = { instanceId, model: "gpt-5.4" };
const roster: SwarmTeam = {
  mode: "forum",
  kind: "code",
  pool: [],
  autoSize: false,
  skills: [],
  sources: [],
  evaluation: "none",
  synthesis: false,
  helpers: [
    {
      id: "6f482735-367c-4a2b-b546-25d5e4d9403e",
      role: "Reviewer",
      instructions: "",
      target: { instanceId: ProviderInstanceId.make("antigravity"), model: "gemini-helium" },
    },
  ],
  forum: { chair: lead, evaluator: "decision", autonomous: false, maxPosts: 12 },
};
function styles() {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
}

it("keeps unavailable All Hands pins, saves separately, and applies exactly once to a draft", async () => {
  using _css = styles();
  const change = vi.fn(),
    save = vi.fn(async () => {});
  const capabilities = {
    optionDescriptors: [
      {
        id: "reasoningEffort",
        role: "reasoning",
        type: "select",
        label: "Reasoning",
        options: [
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium", isDefault: true },
          { id: "high", label: "High" },
        ],
      },
    ],
  } as const;
  const models = [
    { slug: lead.model, name: "GPT 5.4", isCustom: false, capabilities },
    { slug: "custom/full-slug", name: "Custom", isCustom: false, capabilities },
  ];
  const picker = {
    environmentId: null,
    lockedProvider: null,
    instanceEntries: deriveProviderInstanceEntries([
      {
        instanceId,
        driver: ProviderDriverKind.make("codex"),
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-01-01T00:00:00.000Z",
        models,
        slashCommands: [],
        skills: [],
      },
    ]),
    modelOptionsByInstance: new Map([[instanceId, models]]),
  };
  await using screen = await render(
    <TeamComposer
      value={null}
      prompt="Existing prompt"
      disabled={false}
      scopeKey="test"
      lead={lead}
      picker={picker}
      skills={[]}
      sources={[]}
      maxHelpers={8}
      forumDefaults={roster}
      onSaveForum={save}
      onChange={change}
    />,
  );
  await page.viewport(920, 800);
  await screen.getByRole("button", { name: "Configure swarm" }).click();
  await page.getByRole("button", { name: "All Hands" }).click();
  const apply = page.getByRole("button", { name: "Apply once" });
  await expect.element(apply).toBeDisabled();
  await expect.element(page.getByText(/gemini-helium/).first()).toBeVisible();
  await page
    .getByRole("button", { name: /member model/i })
    .first()
    .click();
  const search = page.getByPlaceholder("Search models...");
  await search.fill("Custom");
  await page.screenshot({ path: "__screenshots__/all-hands-picker.png" });
  const custom = page.getByRole("option", { name: /Custom|full-slug/ }).first();
  await custom.hover();
  await custom.getByRole("button", { name: "Reasoning: High" }).click();
  await expect.element(search).not.toBeInTheDocument();
  await expect.element(apply).toBeEnabled();
  await page.getByRole("button", { name: "Chair model" }).click();
  await search.fill("Custom");
  await custom.hover();
  await custom.getByRole("button", { name: "Reasoning: Low" }).click();
  await expect.element(search).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Custom model", exact: true }).click();
  await page.getByRole("button", { name: "Evaluator model" }).click();
  await search.fill("GPT 5.4");
  const evaluator = page.getByRole("option", { name: /GPT 5.4/ }).first();
  await evaluator.hover();
  await evaluator.getByRole("button", { name: "Reasoning: High" }).click();
  await expect.element(search).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Save as default" }).click();
  await expect.element(page.getByText("Saved as default.")).toBeVisible();
  expect(change).not.toHaveBeenCalled();
  const pin = (model: string, value: string) => ({
    instanceId,
    model,
    options: [{ id: "reasoningEffort", value }],
  });
  const roles = {
    chair: pin("custom/full-slug", "low"),
    evaluator: pin(lead.model, "high"),
  };
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      helpers: [expect.objectContaining({ target: pin("custom/full-slug", "high") })],
      forum: expect.objectContaining({ ...roles, maxPosts: 12 }),
    }),
  );
  await page.getByRole("spinbutton", { name: "Discussion limit" }).fill("14");
  for (const width of [920, 390]) {
    await page.viewport(width, 800);
    const picked = page.getByRole("button", { name: "Evaluator model" });
    await page.screenshot({ path: `__screenshots__/all-hands-setup-${width}.png` });
    expect(picked.element().textContent).toContain("High");
    expect(picked.element().textContent).toContain("5.4");
    expect(picked.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(24);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
  }
  await apply.click();
  expect(save).toHaveBeenCalledTimes(1);
  expect(change).toHaveBeenCalledWith(
    expect.objectContaining({
      mode: "forum",
      forum: expect.objectContaining({ ...roles, maxPosts: 14 }),
    }),
  );
});

it("renders an attributed handoff and retains the human reply if delivery fails", async () => {
  using _css = styles();
  const parent = ThreadId.make("parent");
  const room = ThreadId.make("forum:room:test");
  const now = DateTime.makeUnsafe(1000);
  const common = {
    threadId: room,
    nodeId: null,
    runId: null,
    streaming: false,
    createdAt: now,
    updatedAt: now,
    attachments: [],
    creationSource: "server",
    createdBy: "agent",
    role: "assistant",
  } as const;
  const messages: OrchestrationV2ConversationMessage[] = [
    {
      ...common,
      id: MessageId.make("open"),
      forum: { kind: "open", sequence: 1, author: parent, requestId: "open", roster },
      text: "Which route keeps the bridge open?",
    },
    {
      ...common,
      id: MessageId.make("finding"),
      forum: {
        kind: "finding",
        sequence: 2,
        author: ThreadId.make("forum:peer:test:0"),
        requestId: "post",
      },
      text: "#2 · Member 1 · Reviewer · antigravity/gemini-helium · finding\n\nThe west route keeps both lanes open.",
    },
  ];
  const post = vi.fn().mockRejectedValueOnce(new Error("Offline")).mockResolvedValue(undefined),
    stop = vi.fn(),
    go = vi.fn();
  await using screen = await render(
    <div className="flex h-screen flex-col">
      <ForumRoom
        providers={[]}
        messages={messages}
        canOperate
        onPost={post}
        onStop={stop}
        onParent={go}
      />
    </div>,
  );
  await expect.element(screen.getByText("Context handoff")).toBeVisible();
  await screen.getByRole("button", { name: "Reply to message #2" }).click();
  const draft = screen.getByRole("textbox");
  await draft.fill("Check the east route too.");
  const send = screen.getByRole("button", { name: "Post", exact: true });
  await send.click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Offline");
  await expect.element(draft).toHaveValue("Check the east route too.");
  await send.click();
  expect(post).toHaveBeenLastCalledWith("Check the east route too.", 2);
  await expect.element(draft).toHaveValue("");
  for (const width of [390, 920]) {
    await page.viewport(width, 740);
    await page.screenshot({ path: `__screenshots__/all-hands-room-${width}.png` });
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
  }
  await screen.getByRole("button", { name: "Parent task" }).click();
  expect(go).toHaveBeenCalledWith(parent);
  await screen.getByRole("button", { name: "Stop" }).click();
  expect(stop).toHaveBeenCalledOnce();
});
