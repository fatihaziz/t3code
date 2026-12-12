// oxlint-disable effecttsgo/node-builtin-import -- Low-level child-process bridge for the native omp-headroom protocol-2 binary.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export function newOccurrenceUuid(): string {
  return NodeCrypto.randomUUID().toLowerCase();
}

const HEADROOM_PROTOCOL_VERSION = 2 as const;
const DEFAULT_TIMEOUT_MS = 15_000;
const PROBE_TIMEOUT_MS = 5_000;
const CONTROL_CHAR_TEST_RE = /[\u0000-\u001f\u007f]/;
const CONTROL_CHAR_REPLACE_RE = /[\u0000-\u001f\u007f]/g;
const CCR_HASH_RE = /^[0-9a-f]{24}$/;
const EMPTY_BUFFER = Buffer.alloc(0);

function concatChunks(chunks: ReadonlyArray<Buffer>): Buffer {
  if (chunks.length === 0) return EMPTY_BUFFER;
  if (chunks.length === 1) return chunks[0]!;
  return Buffer.concat(chunks);
}

export interface HeadroomBinaryConfig {
  /** Optional explicit binary path override (disables fallback when set). */
  readonly binaryPath?: string | undefined;
  /** Optional state root passed as `PI_CODING_AGENT_DIR` so tests/profiles stay isolated. */
  readonly stateDir?: string | undefined;
  /** Optional packaged resources directory for binary lookup. */
  readonly resourcesPath?: string | undefined;
  /** Process timeout in ms for compress/confirm/retrieve/stats calls. */
  readonly timeoutMs?: number | undefined;
}

export type HeadroomCompressResult =
  | {
      readonly status: "unchanged";
      readonly text: string;
    }
  | {
      readonly status: "candidate";
      readonly text: string;
      readonly originalTokens: number;
      readonly compressedTokens: number;
      readonly hash: string | null;
      readonly lossy: boolean;
    };

export interface HeadroomConfirmPart {
  readonly index: number;
  readonly replacementDigest: string;
}

export interface HeadroomConfirmResultEntry {
  readonly occurrenceId: string;
  readonly ts: number;
  readonly textParts: ReadonlyArray<HeadroomConfirmPart>;
}

export interface HeadroomStatsWindowConfirmed {
  readonly count: number;
  readonly saved: number;
  readonly original: number;
  readonly compressed: number;
}

export interface HeadroomStatsWindowRetrievals {
  readonly success: number;
  readonly failure: number;
  readonly returnedTokens: number;
}

export interface HeadroomStatsWindowOutcomes {
  readonly unchanged: number;
  readonly failed: number;
  readonly rejected: number;
}

export interface HeadroomStatsToolPolicy {
  readonly name: string;
  readonly gate: number;
  readonly lossyBypass: boolean;
  readonly settledAttempts: number;
  readonly pendingAttempts: number;
  readonly confirmed: number;
  readonly unchanged: number;
  readonly failed: number;
  readonly original: number;
  readonly compressed: number;
  readonly saved: number;
}

export interface HeadroomStatsResponse {
  readonly confirmed: {
    readonly session: HeadroomStatsWindowConfirmed;
    readonly h5: HeadroomStatsWindowConfirmed;
    readonly h24: HeadroomStatsWindowConfirmed;
    readonly d7: HeadroomStatsWindowConfirmed;
  };
  readonly legacy: {
    readonly session: HeadroomStatsWindowConfirmed;
    readonly h5: HeadroomStatsWindowConfirmed;
    readonly h24: HeadroomStatsWindowConfirmed;
    readonly d7: HeadroomStatsWindowConfirmed;
  };
  readonly retrievals: {
    readonly session: HeadroomStatsWindowRetrievals;
    readonly h5: HeadroomStatsWindowRetrievals;
    readonly h24: HeadroomStatsWindowRetrievals;
    readonly d7: HeadroomStatsWindowRetrievals;
  };
  readonly pending: {
    readonly session: number;
    readonly h5: number;
    readonly h24: number;
    readonly d7: number;
  };
  readonly outcomes: {
    readonly session: HeadroomStatsWindowOutcomes;
    readonly h5: HeadroomStatsWindowOutcomes;
    readonly h24: HeadroomStatsWindowOutcomes;
    readonly d7: HeadroomStatsWindowOutcomes;
  };
  readonly policy: {
    readonly sessionWideLossyBypass: boolean;
    readonly tools: ReadonlyArray<HeadroomStatsToolPolicy>;
  };
  readonly complete: boolean;
}

export type HeadroomResolution =
  | { readonly available: true; readonly binaryPath: string }
  | { readonly available: false; readonly reason: string };

interface SpawnOutcome {
  readonly exitCode: number | null;
  readonly stdout: Buffer;
  readonly stderr: Buffer;
  readonly spawnError?: Error | undefined;
  readonly timedOut?: boolean | undefined;
}

export function sha256Hex(text: string): string {
  return NodeCrypto.createHash("sha256").update(text, "utf8").digest("hex");
}

export function deterministicUuidV5(input: string): string {
  const hash = NodeCrypto.createHash("sha256")
    .update(`t3code:tokensaver:${input}`, "utf8")
    .digest();
  // Format as lowercase RFC 4122-style UUID (headroom.rs checks 36 chars lowercase hex + hyphens).
  hash[6] = ((hash[6] ?? 0) & 0x0f) | 0x50;
  hash[8] = ((hash[8] ?? 0) & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function normalizeHeadroomSessionId(raw: string): string {
  // headroom.rs requires 1..=128 bytes with no control chars.
  const cleaned = CONTROL_CHAR_TEST_RE.test(raw) ? raw.replace(CONTROL_CHAR_REPLACE_RE, "_") : raw;
  if (cleaned.length > 0 && cleaned.length <= 128) {
    return cleaned;
  }
  return `t3-${sha256Hex(raw).slice(0, 32)}`;
}

export function isValidCcrHash(hash: string): boolean {
  return hash.length === 24 && CCR_HASH_RE.test(hash);
}

function executableName(): string {
  return NodePath.sep === "\\" ? "omp-headroom.exe" : "omp-headroom";
}

function buildChildEnv(stateDir: string | undefined): NodeJS.ProcessEnv {
  const effectiveStateDir = stateDir ?? process.env.T3CODE_HEADROOM_STATE_DIR;
  if (effectiveStateDir && effectiveStateDir.trim().length > 0) {
    return {
      ...process.env,
      PI_CODING_AGENT_DIR: effectiveStateDir,
    };
  }
  return process.env;
}

function spawnHeadroom(
  binaryPath: string,
  args: ReadonlyArray<string>,
  stdinData: string | Buffer | undefined,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<SpawnOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    let child;
    try {
      child = NodeChildProcess.spawn(binaryPath, args as string[], {
        env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      resolve({
        exitCode: null,
        stdout: EMPTY_BUFFER,
        stderr: EMPTY_BUFFER,
        spawnError: error instanceof Error ? error : new Error(String(error)),
      });
      return;
    }

    // oxlint-disable-next-line effecttsgo/global-timers -- Raw child_process timeout in low-level Promise bridge.
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      resolve({
        exitCode: null,
        stdout: concatChunks(stdoutChunks),
        stderr: concatChunks(stderrChunks),
        timedOut: true,
      });
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode: null,
        stdout: concatChunks(stdoutChunks),
        stderr: concatChunks(stderrChunks),
        spawnError: error,
      });
    });
    child.on("close", (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode,
        stdout: concatChunks(stdoutChunks),
        stderr: concatChunks(stderrChunks),
      });
    });

    if (stdinData !== undefined && child.stdin) {
      child.stdin.on("error", () => {
        // Ignore EPIPE when child exits early (e.g. validation error).
      });
      child.stdin.end(typeof stdinData === "string" ? Buffer.from(stdinData, "utf8") : stdinData);
    } else {
      child.stdin?.end();
    }
  });
}

async function probeCandidate(
  candidate: string,
  env: NodeJS.ProcessEnv,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  const outcome = await spawnHeadroom(candidate, ["protocol"], undefined, env, PROBE_TIMEOUT_MS);
  if (outcome.spawnError) {
    return { ok: false, reason: `failed to spawn ${candidate}: ${outcome.spawnError.message}` };
  }
  if (outcome.timedOut) {
    return { ok: false, reason: `protocol probe timed out for ${candidate}` };
  }
  if (outcome.exitCode !== 0) {
    const detail = outcome.stderr.toString("utf8").trim() || outcome.stdout.toString("utf8").trim();
    return {
      ok: false,
      reason: `helper at ${candidate} does not support protocol 2 (exit ${outcome.exitCode}${detail ? `: ${detail}` : ""})`,
    };
  }
  try {
    const parsed = JSON.parse(outcome.stdout.toString("utf8")) as { version?: unknown };
    if (parsed.version === HEADROOM_PROTOCOL_VERSION) {
      return { ok: true };
    }
    return {
      ok: false,
      reason: `helper at ${candidate} reported unsupported protocol version ${String(parsed.version)}`,
    };
  } catch {
    return { ok: false, reason: `helper at ${candidate} returned invalid protocol JSON` };
  }
}

function candidateBinaryPaths(config: HeadroomBinaryConfig = {}): {
  readonly explicit: string | undefined;
  readonly candidates: ReadonlyArray<string>;
} {
  const explicitOverride =
    config.binaryPath?.trim() ||
    process.env.T3CODE_HEADROOM_BIN?.trim() ||
    process.env.OMP_HEADROOM_BIN?.trim() ||
    undefined;

  if (explicitOverride !== undefined) {
    return { explicit: explicitOverride, candidates: [explicitOverride] };
  }

  const binName = executableName();
  const candidates: string[] = [];
  const pushUnique = (candidate: string | undefined) => {
    if (!candidate) return;
    if (!candidates.includes(candidate)) candidates.push(candidate);
  };

  // 1. Packaged resources path
  const resourcesPath =
    config.resourcesPath ??
    (process as NodeJS.Process & { readonly resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    pushUnique(NodePath.join(resourcesPath, "bin", binName));
    pushUnique(NodePath.join(resourcesPath, binName));
  }
  pushUnique(NodePath.join(NodePath.dirname(process.execPath), "resources", "bin", binName));

  // 2. PI_CODING_AGENT_DIR / USERPROFILE / HOME .omp locations
  const piDir = process.env.PI_CODING_AGENT_DIR?.trim();
  if (piDir) {
    pushUnique(NodePath.join(piDir, "bin", binName));
  }
  const home = process.env.USERPROFILE?.trim() || process.env.HOME?.trim() || NodeOS.homedir();
  if (home) {
    pushUnique(NodePath.join(home, ".omp", "agent", "bin", binName));
    pushUnique(
      NodePath.join(home, ".omp", "plugins", "node_modules", "tokeneconomizer", "bin", binName),
    );
  }

  // 3. PATH fallback
  pushUnique(binName);

  return { explicit: undefined, candidates };
}

export async function resolveHeadroomBinary(
  config: HeadroomBinaryConfig = {},
): Promise<HeadroomResolution> {
  const env = buildChildEnv(config.stateDir);
  const { explicit, candidates } = candidateBinaryPaths(config);

  if (explicit !== undefined) {
    const probe = await probeCandidate(explicit, env);
    return probe.ok
      ? { available: true, binaryPath: explicit }
      : { available: false, reason: probe.reason };
  }

  const reasons: string[] = [];
  for (const candidate of candidates) {
    const isBareName = !candidate.includes(NodePath.sep) && !candidate.includes("/");
    if (!isBareName && !NodeFS.existsSync(candidate)) {
      continue;
    }
    const probe = await probeCandidate(candidate, env);
    if (probe.ok) {
      return { available: true, binaryPath: candidate };
    }
    reasons.push(probe.reason);
  }

  return {
    available: false,
    reason:
      reasons.length > 0
        ? reasons.join("; ")
        : "omp-headroom protocol-2 binary not found in packaged resources, .omp, or PATH",
  };
}

export class HeadroomProtocol2Client {
  readonly #config: HeadroomBinaryConfig;
  #cachedResolution: Promise<HeadroomResolution> | undefined;
  #cachedEnv: NodeJS.ProcessEnv | undefined;

  constructor(config: HeadroomBinaryConfig = {}) {
    this.#config = config;
  }

  private env(): NodeJS.ProcessEnv {
    if (this.#config.stateDir !== undefined) {
      if (this.#cachedEnv === undefined) {
        this.#cachedEnv = buildChildEnv(this.#config.stateDir);
      }
      return this.#cachedEnv;
    }
    return buildChildEnv(undefined);
  }

  private timeoutMs(): number {
    return this.#config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  resetCache(): void {
    this.#cachedResolution = undefined;
  }

  resolve(): Promise<HeadroomResolution> {
    if (this.#cachedResolution === undefined) {
      this.#cachedResolution = resolveHeadroomBinary(this.#config);
    }
    return this.#cachedResolution;
  }

  async compress(input: {
    readonly sessionId: string;
    readonly occurrenceId: string;
    readonly tool: string;
    readonly callId: string;
    readonly part: number;
    readonly text: string;
  }): Promise<HeadroomCompressResult> {
    const resolved = await this.resolve();
    if (!resolved.available) {
      throw new Error(resolved.reason);
    }
    const args = [
      "compress",
      "--session",
      normalizeHeadroomSessionId(input.sessionId),
      "--occurrence",
      input.occurrenceId,
      "--tool",
      input.tool,
      "--call",
      input.callId,
      "--part",
      String(input.part),
    ];
    const outcome = await spawnHeadroom(
      resolved.binaryPath,
      args,
      input.text,
      this.env(),
      this.timeoutMs(),
    );
    if (outcome.spawnError || outcome.timedOut || outcome.exitCode !== 0) {
      const detail =
        outcome.spawnError?.message ??
        (outcome.timedOut
          ? "timed out"
          : outcome.stdout.toString("utf8").trim() || outcome.stderr.toString("utf8").trim());
      throw new Error(`omp-headroom compress failed (exit ${outcome.exitCode}): ${detail}`);
    }
    return JSON.parse(outcome.stdout.toString("utf8")) as HeadroomCompressResult;
  }

  async confirm(input: {
    readonly sessionId: string;
    readonly results: ReadonlyArray<HeadroomConfirmResultEntry>;
    readonly ignoreForeign?: boolean;
  }): Promise<void> {
    const resolved = await this.resolve();
    if (!resolved.available) {
      throw new Error(resolved.reason);
    }
    const payload = JSON.stringify({
      results: input.results,
      ignoreForeign: input.ignoreForeign ?? false,
    });
    const outcome = await spawnHeadroom(
      resolved.binaryPath,
      ["confirm", "--session", normalizeHeadroomSessionId(input.sessionId)],
      payload,
      this.env(),
      this.timeoutMs(),
    );
    if (outcome.spawnError || outcome.timedOut || outcome.exitCode !== 0) {
      const detail =
        outcome.spawnError?.message ??
        (outcome.timedOut
          ? "timed out"
          : outcome.stdout.toString("utf8").trim() || outcome.stderr.toString("utf8").trim());
      throw new Error(`omp-headroom confirm failed (exit ${outcome.exitCode}): ${detail}`);
    }
  }

  async retrieve(
    hash: string,
  ): Promise<{ readonly found: true; readonly text: string } | { readonly found: false }> {
    const resolved = await this.resolve();
    if (!resolved.available) {
      throw new Error(resolved.reason);
    }
    const outcome = await spawnHeadroom(
      resolved.binaryPath,
      ["retrieve", hash],
      undefined,
      this.env(),
      this.timeoutMs(),
    );
    if (outcome.exitCode === 4) {
      return { found: false };
    }
    if (outcome.spawnError || outcome.timedOut || outcome.exitCode !== 0) {
      const detail =
        outcome.spawnError?.message ??
        (outcome.timedOut
          ? "timed out"
          : outcome.stdout.toString("utf8").trim() || outcome.stderr.toString("utf8").trim());
      throw new Error(`omp-headroom retrieve failed (exit ${outcome.exitCode}): ${detail}`);
    }
    // Preserve exact UTF-8 bytes without trimming.
    return { found: true, text: outcome.stdout.toString("utf8") };
  }

  async recordRetrieved(input: {
    readonly sessionId: string;
    readonly occurrenceId: string;
    readonly callId: string;
    readonly hash: string;
    readonly success: boolean;
    readonly returnedTokens: number;
  }): Promise<void> {
    const resolved = await this.resolve();
    if (!resolved.available) {
      throw new Error(resolved.reason);
    }
    const payload = JSON.stringify({
      success: input.success,
      returnedTokens: input.returnedTokens,
    });
    const outcome = await spawnHeadroom(
      resolved.binaryPath,
      [
        "retrieved",
        "--session",
        normalizeHeadroomSessionId(input.sessionId),
        "--occurrence",
        input.occurrenceId,
        "--call",
        input.callId,
        "--hash",
        input.hash,
      ],
      payload,
      this.env(),
      this.timeoutMs(),
    );
    if (outcome.spawnError || outcome.timedOut || outcome.exitCode !== 0) {
      const detail =
        outcome.spawnError?.message ??
        (outcome.timedOut
          ? "timed out"
          : outcome.stdout.toString("utf8").trim() || outcome.stderr.toString("utf8").trim());
      throw new Error(`omp-headroom retrieved failed (exit ${outcome.exitCode}): ${detail}`);
    }
  }

  async stats(sessionId: string): Promise<HeadroomStatsResponse> {
    const resolved = await this.resolve();
    if (!resolved.available) {
      throw new Error(resolved.reason);
    }
    const outcome = await spawnHeadroom(
      resolved.binaryPath,
      ["stats", "--session", normalizeHeadroomSessionId(sessionId)],
      undefined,
      this.env(),
      this.timeoutMs(),
    );
    if (outcome.spawnError || outcome.timedOut || outcome.exitCode !== 0) {
      const detail =
        outcome.spawnError?.message ??
        (outcome.timedOut
          ? "timed out"
          : outcome.stdout.toString("utf8").trim() || outcome.stderr.toString("utf8").trim());
      throw new Error(`omp-headroom stats failed (exit ${outcome.exitCode}): ${detail}`);
    }
    return JSON.parse(outcome.stdout.toString("utf8")) as HeadroomStatsResponse;
  }
}
