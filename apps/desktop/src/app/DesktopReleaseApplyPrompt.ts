// oxlint-disable effecttsgo/node-builtin-import -- Watches the managed Windows release root with native fs.watch so staged release restarts prompt in-app before closing T3 Code.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export interface ReleaseApplyPromptPayload {
  readonly id: string;
  readonly commit: string;
}

const REQUEST_FILE = "pending-apply.json";
const ACK_FILE = "pending-apply.ack.json";
const RESPONSE_FILE = "pending-apply.response.json";
const REQUEST_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/;

let tmpSequence = 0;

export function resolveManagedReleaseRoot(
  execPath = process.execPath,
  overrideRoot = process.env.T3_RELEASE_ROOT,
): string | null {
  const explicit = overrideRoot?.trim();
  if (explicit) {
    return NodeFS.existsSync(explicit) ? explicit : null;
  }
  const appDir = NodePath.dirname(execPath);
  const currentDir = NodePath.dirname(appDir);
  if (
    NodePath.basename(appDir).toLowerCase() !== "app" ||
    NodePath.basename(currentDir).toLowerCase() !== "current"
  ) {
    return null;
  }
  const lockPath = NodePath.join(currentDir, "release.lock.json");
  if (!NodeFS.existsSync(lockPath)) {
    return null;
  }
  return NodePath.dirname(currentDir);
}

export function parseReleaseApplyRequest(raw: string): ReleaseApplyPromptPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  if (typeof record.id !== "string" || !REQUEST_ID_PATTERN.test(record.id)) return null;
  if (typeof record.commit !== "string" || !COMMIT_SHA_PATTERN.test(record.commit)) return null;
  return { id: record.id, commit: record.commit };
}

function writeAtomicJson(filePath: string, value: unknown): void {
  tmpSequence += 1;
  const tmpPath = `${filePath}.${process.pid}.${tmpSequence}.tmp`;
  NodeFS.writeFileSync(tmpPath, JSON.stringify(value), "utf8");
  NodeFS.renameSync(tmpPath, filePath);
}

function readRequest(releaseRoot: string): ReleaseApplyPromptPayload | null {
  try {
    const raw = NodeFS.readFileSync(NodePath.join(releaseRoot, REQUEST_FILE), "utf8");
    return parseReleaseApplyRequest(raw);
  } catch {
    return null;
  }
}

export function startReleaseApplyPromptWatcher(
  sendPrompt: (prompt: ReleaseApplyPromptPayload) => boolean,
  options?: { readonly releaseRoot?: string | null },
): () => void {
  const releaseRoot =
    options?.releaseRoot !== undefined ? options.releaseRoot : resolveManagedReleaseRoot();
  if (!releaseRoot) return () => {};

  const handledIds = new Set<string>();
  let closed = false;

  const checkPending = () => {
    if (closed) return;
    const prompt = readRequest(releaseRoot);
    if (!prompt || handledIds.has(prompt.id)) return;
    if (!sendPrompt(prompt)) return;
    handledIds.add(prompt.id);
    try {
      writeAtomicJson(NodePath.join(releaseRoot, ACK_FILE), {
        id: prompt.id,
        pid: process.pid,
      });
    } catch {
      // Best effort: without an ack file, t3_release falls back to its native prompt.
    }
  };

  let watcher: NodeFS.FSWatcher | null = null;
  try {
    watcher = NodeFS.watch(releaseRoot, (_event, filename) => {
      if (filename && filename.toString() !== REQUEST_FILE) return;
      checkPending();
    });
    watcher.on("error", () => {
      // Never crash desktop if the release directory disappears or becomes temporarily unavailable.
    });
  } catch {
    return () => {};
  }

  checkPending();

  return () => {
    closed = true;
    watcher?.close();
    watcher = null;
  };
}

export function writeReleaseApplyResponse(
  id: string,
  confirmed: boolean,
  options?: { readonly releaseRoot?: string | null },
): boolean {
  if (!REQUEST_ID_PATTERN.test(id)) return false;
  const releaseRoot =
    options?.releaseRoot !== undefined ? options.releaseRoot : resolveManagedReleaseRoot();
  if (!releaseRoot) return false;
  const current = readRequest(releaseRoot);
  if (current?.id !== id) {
    return false;
  }
  try {
    writeAtomicJson(NodePath.join(releaseRoot, RESPONSE_FILE), { id, confirmed });
    const after = readRequest(releaseRoot);
    if (after?.id === id) {
      NodeFS.unlinkSync(NodePath.join(releaseRoot, REQUEST_FILE));
    }
    return true;
  } catch {
    return false;
  }
}
