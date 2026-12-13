// oxlint-disable effecttsgo/node-builtin-import -- Node adapter needs windowsHide and bounded execFile output.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { workflowDecisionSource } from "@t3tools/contracts";
import type {
  OrchestratorMcpTarget,
  ServerProvider,
  ThreadWorkflowState,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { getProviderOptionCurrentValue } from "@t3tools/shared/model";

const Selection = Schema.Struct({
  selector: Schema.NonEmptyString,
  thinking: Schema.NonEmptyString,
  spawnModel: Schema.NonEmptyString,
  quota: Schema.Literals(["available", "unknown"]),
  judge: Schema.NonEmptyString,
  fitJudge: Schema.NonEmptyString,
  choice: Schema.Literal("delegate"),
  method: Schema.Literal("judge-fit+deterministic"),
});
export type AssistantSelection = ReturnType<typeof decodeSelection>;

export function assistantRoute(input: {
  readonly workflow: Pick<ThreadWorkflowState, "stage" | "assistantMode"> | null | undefined;
  readonly main: boolean;
  readonly replay: boolean;
  readonly target: OrchestratorMcpTarget | undefined;
}) {
  const mode = input.workflow?.assistantMode;
  if (
    !input.main ||
    input.replay ||
    input.target !== undefined ||
    !input.workflow ||
    input.workflow.stage === "DONE" ||
    mode?.enabled === false
  )
    return input.target;
  return mode?.workerModel ? { model: mode.workerModel } : "review";
}

// OMP needs Bun and its installed TypeScript sources, even in the bundled Node server.
// Only role and public model capabilities cross the boundary, never the task or MCP session.
const bootstrap = String.raw`
import { realpathSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";
const home = homedir();
const root = realpathSync(join(home, ".bun/install/global/node_modules/@oh-my-pi/pi-coding-agent"));
const extension = join(home, ".omp/agent/extensions/decision-workflow/index.ts");
const load = path => import(pathToFileURL(join(root, path)).href);
const { createAgentSession, Settings } = await load("src/sdk.ts");
const { SessionManager } = await load("src/session/session-manager.ts");
const { initializeExtensions } = await load("src/modes/runtime-init.ts");
const created = await createAgentSession({
  cwd: root, sessionManager: SessionManager.inMemory(root),
  settings: (await Settings.init({cwd:root})).overlay({"memory.backend":"off","ask.notify":"off"}),
  preloadedExtensionPaths:[extension],
  extensionRoots:()=>({explicit:[dirname(extension)],mode:"explicit-only",configured:[],configuredLevel:"user"}),
  disableExtensionDiscovery:true,
  preloadedCustomToolPaths:[], contextFiles:[], enableMCP:false, enableLsp:false,
  skipPythonPreflight:true, interactivePrompts:false, hasUI:false
});
const {session} = created;
try {
  if(created.extensionsResult.errors.length) throw Error();
  const ui = session.extensionRunner.getUIContext();
  created.setToolUIContext(ui,true);
  await initializeExtensions(session,{mode:"rpc",uiContext:ui,
    reportSendError:()=>{throw Error()},reportRuntimeError:()=>{throw Error()}});
  const review = session.agent.state.tools.find(tool=>tool.name==="delegation_review");
  if(!review) throw Error();
  const {role,candidates} = JSON.parse(await Bun.stdin.text());
  if(!role) console.log("T3:ready");
  else {
    const {cfgEnabledModels} = await load("src/config/model-settings.ts");
    const {filterAvailableModelsByEnabledPatterns} = await load("src/config/model-resolver.ts");
    const settings = session.settings;
    const native = filterAvailableModelsByEnabledPatterns(session.modelRegistry.getAvailable(),
      cfgEnabledModels.get(settings), settings);
    const enabled = native.map(m=>m.provider+"/"+m.id).filter(id=>Object.hasOwn(candidates,id));
    if(!enabled.length) throw Error("No shared assistant models");
    // Restrict this in-memory session without widening OMP's own allowlist or changing disk settings.
    cfgEnabledModels.override(settings,enabled);
    // A common advertised default is a budget constraint, not a model override.
    const efforts = new Set(enabled.map(id=>candidates[id].defaultEffort));
    const effort = efforts.size===1 ? [...efforts][0] : undefined;
    const result = await review.execute("t3-assistant",{
      slices:[{name:"Assistant",role,task:"Independently perform the assigned "+role+" work item using workspace tools. Return a concise report with findings, supporting file locations or measured results, and any unresolved gaps.",
        paths:[],dependsOn:[],requirements:{tools:true,...(effort?{effort}:{})}}],
      evidence:["A T3 main workflow submitted a nonempty standalone worker assignment for this role in its active workspace. No other slice is required for this assignment."],
      constraints:["Main coordinates. Keep caller permissions and runtime restrictions."]
    },undefined,undefined,{hasUI:false,ui,abort:()=>{},addAdditionalContext:()=>{}});
    const details = result.details;
    if(result.isError || details.approvalRequired!==false || details.selections.length!==1 ||
       details.decisions.length!==1 || details.judgments.length!==2 ||
       details.judgments.some(x=>x.judgeError || x.authorityError)) throw Error();
    const [route] = details.decisions;
    const fit = details.judgments[1];
    if(route.name!=="Assistant" || route.readiness.choice!=="ready" || route.ownership.choice!=="worker" ||
       (route.scope && route.scope.choice!=="within") || (route.permission && route.permission.choice!=="routine") ||
       !fit.provider || !fit.model) throw Error();
    const pick = details.selections[0];
    if(pick.approvalRequired!==false || pick.name!=="Assistant" || pick.role!==role ||
       !enabled.includes(pick.selector) || (effort && pick.thinking!==effort)) throw Error();
    const {selector,thinking,spawnModel,method} = pick;
    console.log("T3:"+JSON.stringify({selector,thinking,spawnModel,method,quota:pick.quota?.state,
      choice:route.choice,judge:route.model,fitJudge:fit.provider+"/"+fit.model}));
  }
} finally { await session.dispose(); }
process.exit(0);
`;

export async function runAssistantReview(
  role: string,
  signal: AbortSignal,
  home: string,
  windows: boolean,
  providers: readonly AssistantProvider[],
) {
  const bun = NodePath.join(home, ".bun/bin", windows ? "bun.exe" : "bun");
  // Missing optional integration preserves T3's default target. A review rejection never does.
  if (
    !NodeFS.existsSync(bun) ||
    !NodeFS.existsSync(
      NodePath.join(home, ".bun/install/global/node_modules/@oh-my-pi/pi-coding-agent/src/sdk.ts"),
    ) ||
    !NodeFS.existsSync(NodePath.join(home, ".omp/agent/extensions/decision-workflow/index.ts"))
  )
    return;
  const child = NodeUtil.promisify(NodeChildProcess.execFile)(
    bun,
    ["--no-env-file", "-e", bootstrap],
    {
      cwd: NodePath.join(home, ".bun/bin"),
      windowsHide: true,
      timeout: 45_000,
      maxBuffer: 64 * 1024,
      signal,
      encoding: "utf8",
    },
  );
  child.child.stdin
    ?.on("error", () => {})
    .end(JSON.stringify({ role, candidates: assistantCandidates(providers) }));
  const { stdout } = await child;
  const result = stdout
    .split(/\r?\n/)
    .find((line) => line.startsWith("T3:"))
    ?.slice(3);
  if (!role && result === "ready") return;
  return decodeSelection(result);
}

const decodePick = Schema.decodeUnknownSync(Schema.fromJsonString(Selection));

export function decodeSelection(result: unknown) {
  const { choice: _choice, method: _method, ...pick } = decodePick(result);
  if (pick.spawnModel !== pick.selector + ":" + pick.thinking) throw new Error("Invalid review");
  return { ...pick, source: workflowDecisionSource(pick) } as const;
}

type AssistantProvider = Pick<ServerProvider, "driver" | "instanceId" | "models">;

function effortOptions(model: AssistantProvider["models"][number]) {
  return (
    model.capabilities?.optionDescriptors
      ?.filter(
        (option) =>
          option.type === "select" &&
          (option.role === "reasoning" ||
            (option.role === undefined &&
              ["reasoningEffort", "thinking", "effort", "variant"].includes(option.id))),
      )
      .flatMap((option) =>
        option.type === "select"
          ? option.options.map((choice) => ({
              id: option.id,
              value: choice.id,
              preferred: choice.id === getProviderOptionCurrentValue(option),
            }))
          : [],
      ) ?? []
  );
}

const routes = new Map([
  ["openai-codex", "codex"],
  ["anthropic", "claudeAgent"],
  ["google-antigravity", "antigravity"],
]);

export function assistantCandidates(providers: readonly AssistantProvider[]) {
  const candidates = new Map<string, { defaultEffort?: string | undefined } | null>();
  for (const provider of providers) {
    const aliases = [...routes]
      .filter(([, driver]) => driver === provider.driver)
      .map(([route]) => route);
    for (const model of provider.models) {
      const efforts = effortOptions(model);
      if (!efforts.length) continue;
      const defaultEffort =
        efforts.find((option) => option.preferred)?.value ??
        (efforts.length === 1 ? efforts[0]?.value : undefined);
      for (const alias of new Set([...aliases, provider.driver, provider.instanceId])) {
        const key = alias + "/" + model.slug;
        candidates.set(key, candidates.has(key) ? null : { defaultEffort });
      }
    }
  }
  return Object.fromEntries([...candidates].filter(([, candidate]) => candidate !== null));
}

export function reviewedTarget(
  pick: AssistantSelection,
  providers: readonly AssistantProvider[],
): OrchestratorMcpTarget | undefined {
  const divider = pick.selector.indexOf("/");
  if (divider <= 0 || !pick.thinking) return;
  const route = pick.selector.slice(0, divider);
  const model = pick.selector.slice(divider + 1);
  const driver = routes.get(route) ?? route;
  const matches = providers.flatMap((provider) => {
    if (provider.driver !== driver && provider.instanceId !== route) return [];
    const advertised = provider.models.find((entry) => entry.slug === model);
    const effort =
      advertised && effortOptions(advertised).find((option) => option.value === pick.thinking);
    if (!effort) return [];
    return [
      {
        providerInstanceId: provider.instanceId,
        model,
        options: [{ id: effort.id, value: pick.thinking }],
      },
    ];
  });
  return matches.length === 1 ? matches[0] : undefined;
}
