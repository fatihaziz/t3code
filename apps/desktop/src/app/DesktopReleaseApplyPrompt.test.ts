// oxlint-disable effecttsgo/node-builtin-import -- Exercises native fs.watch release prompt handshakes against a temp directory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  parseReleaseApplyRequest,
  resolveManagedReleaseRoot,
  startReleaseApplyPromptWatcher,
  writeReleaseApplyResponse,
} from "./DesktopReleaseApplyPrompt.ts";

const COMMIT = "a47ee4aa738ea575e68f8320609a96ffd7f68fec";
const tempDirs: Array<string> = [];

function makeTempDir(prefix: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("DesktopReleaseApplyPrompt", () => {
  it("resolves managed release root from current/app executable when release.lock.json exists", () => {
    const root = makeTempDir("t3-release-root-");
    const appDir = NodePath.join(root, "current", "app");
    NodeFS.mkdirSync(appDir, { recursive: true });
    const exePath = NodePath.join(appDir, "T3 Code (Beta).exe");

    expect(resolveManagedReleaseRoot(exePath, undefined)).toBeNull();

    NodeFS.writeFileSync(NodePath.join(root, "current", "release.lock.json"), "{}", "utf8");
    expect(resolveManagedReleaseRoot(exePath, undefined)).toBe(root);
    expect(
      resolveManagedReleaseRoot(NodePath.join(root, "other", "app.exe"), undefined),
    ).toBeNull();
    expect(resolveManagedReleaseRoot(NodePath.join(root, "other", "app.exe"), root)).toBe(root);
  });

  it("validates apply request payloads strictly", () => {
    expect(parseReleaseApplyRequest(JSON.stringify({ id: "req-1", commit: COMMIT }))).toEqual({
      id: "req-1",
      commit: COMMIT,
    });
    expect(parseReleaseApplyRequest(JSON.stringify({ id: "../bad", commit: COMMIT }))).toBeNull();
    expect(parseReleaseApplyRequest(JSON.stringify({ id: "req-1", commit: "short" }))).toBeNull();
    expect(parseReleaseApplyRequest("not json")).toBeNull();
  });

  it("watches pending-apply.json, writes ack, deduplicates by id, and persists confirm/cancel response", async () => {
    const root = makeTempDir("t3-release-watch-");
    const received: Array<{ id: string; commit: string }> = [];
    const stop = startReleaseApplyPromptWatcher(
      (prompt) => {
        received.push(prompt);
        return true;
      },
      { releaseRoot: root },
    );

    try {
      NodeFS.writeFileSync(
        NodePath.join(root, "pending-apply.json"),
        JSON.stringify({ id: "req-abc", commit: COMMIT }),
        "utf8",
      );

      await vi.waitFor(() => {
        expect(received).toEqual([{ id: "req-abc", commit: COMMIT }]);
      });

      const ack = JSON.parse(
        NodeFS.readFileSync(NodePath.join(root, "pending-apply.ack.json"), "utf8"),
      ) as { id: string; pid: number };
      expect(ack.id).toBe("req-abc");
      expect(ack.pid).toBe(process.pid);

      expect(writeReleaseApplyResponse("req-abc", false, { releaseRoot: root })).toBe(true);

      const response = JSON.parse(
        NodeFS.readFileSync(NodePath.join(root, "pending-apply.response.json"), "utf8"),
      ) as { id: string; confirmed: boolean };
      expect(response).toEqual({ id: "req-abc", confirmed: false });
      expect(NodeFS.existsSync(NodePath.join(root, "pending-apply.json"))).toBe(false);

      // Confirming an already-expired or consumed request must fail cleanly without leaving a stale response.
      NodeFS.rmSync(NodePath.join(root, "pending-apply.response.json"), { force: true });
      expect(writeReleaseApplyResponse("req-abc", true, { releaseRoot: root })).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(root, "pending-apply.response.json"))).toBe(false);
    } finally {
      stop();
    }
  });
});
