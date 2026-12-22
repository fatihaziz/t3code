// oxlint-disable effecttsgo/node-builtin-import -- The connector's Node stdin handle is the lifetime lease shared with the Rust child.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type * as NodeStream from "node:stream";
import * as NodeUtil from "node:util";
import { GuestHostStatus, type GuestHostSetup } from "@t3tools/contracts";
import { makeCloudflaredRelayClient } from "@t3tools/shared/relayClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { DesktopEnvironment } from "./DesktopEnvironment.ts";
import { DesktopManagedPolicy } from "./DesktopManagedPolicy.ts";

const exec = NodeUtil.promisify(NodeChildProcess.execFile);
const empty: GuestHostStatus = { configured: false, hostname: null, port: null, hosts: [] };
type Host = GuestHostStatus["hosts"][number];
type Backend = { pid: number; port: number };
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(GuestHostStatus));

function summary(helper: string, home: string, setup?: GuestHostSetup): Promise<GuestHostStatus> {
  return new Promise((resolve) => {
    const child = NodeChildProcess.execFile(
      helper,
      [setup ? "configure" : "status", "--home", home],
      {
        windowsHide: true,
        timeout: 120_000,
        maxBuffer: 128 * 1024,
        encoding: "utf8",
      },
      (error, stdout) => {
        const result = decode(stdout);
        if (Option.isNone(result)) {
          resolve({
            ...empty,
            errorCode: "helper_failed",
            message: "Guest host setup is unavailable.",
          });
        } else if (error && !result.value.errorCode) {
          resolve({ ...result.value, errorCode: "helper_failed" });
        } else resolve(result.value);
      },
    );
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(setup ? JSON.stringify(setup) : undefined);
  });
}

export function ownsGuestPort(table: string, port: number, pid: number): boolean {
  return table.split(/\r?\n/).some((line) => {
    const [protocol, local, remote, , owner] = line.trim().split(/\s+/);
    return (
      protocol === "TCP" &&
      local === `127.0.0.1:${port}` &&
      remote === "0.0.0.0:0" &&
      owner === String(pid)
    );
  });
}

async function guestListenerReady(backend: Backend, host: Host) {
  if (host.port === backend.port) return false;
  const url = `http://127.0.0.1:${host.port}/guest`;
  try {
    // oxlint-disable-next-line effecttsgo/global-fetch -- Probe only the literal loopback address and forbid redirects.
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(1500) });
    await response.body?.cancel();
    if (!response.ok || response.headers.get("x-t3-guest-origin") !== `https://${host.hostname}`)
      return false;
    const { stdout } = await exec(
      NodePath.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "netstat.exe"),
      ["-ano", "-p", "tcp"],
      {
        windowsHide: true,
        timeout: 5000,
        maxBuffer: 16 * 1024 * 1024,
      },
    );
    return ownsGuestPort(stdout, host.port, backend.pid);
  } catch {
    return false;
  }
}

export class DesktopGuestHosts extends Context.Service<
  DesktopGuestHosts,
  {
    readonly backendReady: (pid: number, port: number) => Effect.Effect<void>;
    readonly backendStopped: Effect.Effect<void>;
    readonly status: Effect.Effect<GuestHostStatus>;
    readonly configure: (input: GuestHostSetup) => Effect.Effect<GuestHostStatus>;
  }
>()("@t3tools/desktop/app/DesktopGuestHosts") {}

export const layer = Layer.effect(
  DesktopGuestHosts,
  Effect.gen(function* () {
    const environment = yield* DesktopEnvironment;
    const policy = yield* DesktopManagedPolicy;
    const relay = yield* makeCloudflaredRelayClient({ baseDir: environment.baseDir });
    const scope = yield* Effect.scope;
    const operations = yield* Semaphore.make(1);
    const helper = NodePath.join(environment.resourcesPath, "guest-host", "t3-guest-host.exe");
    const supported = environment.isPackaged && environment.platform === "win32";
    let backend: Backend | undefined;
    let saved = empty;
    let cachedExecutable: Option.Option<string> = Option.none();
    let retryDelayMs = 15_000;
    const MAX_RETRY_DELAY_MS = 120_000;
    type Lease = {
      child: NodeChildProcess.ChildProcessByStdio<NodeStream.Writable, NodeStream.Readable, null>;
      ready: boolean;
      closed: Promise<void>;
    };
    const leases = new Map<string, Lease>();
    const failed = new Set<string>();
    const allowed = policy.read.pipe(
      Effect.map((found) => {
        const clients = found?.document.limits?.clients;
        const flag = found?.document.settings?.guestSharingEnabled;
        return (!clients || clients.includes("remote")) && !(flag?.locked && flag.value === false);
      }),
      Effect.orElseSucceed(() => false),
    );

    const stop = Effect.promise(async () => {
      backend = undefined;
      const closing = [...leases.values()];
      for (const lease of closing) lease.child.stdin.end();
      for (const lease of closing) await lease.closed;
      failed.clear();
    });
    yield* Effect.addFinalizer(() => stop);

    const start = Effect.fnUntraced(function* (target: Backend, host: Host, executable: string) {
      if (leases.has(host.hostname) || backend !== target) return;
      for (let attempt = 0; attempt < 12; attempt++) {
        if (backend !== target) return;
        if (yield* Effect.promise(() => guestListenerReady(target, host))) {
          if (backend !== target || leases.has(host.hostname)) return;
          const child = NodeChildProcess.spawn(
            helper,
            [
              "run",
              "--home",
              environment.baseDir,
              "--hostname",
              host.hostname,
              "--cloudflared",
              executable,
            ],
            {
              windowsHide: true,
              stdio: ["pipe", "pipe", "ignore"],
            },
          );
          child.stdin.on("error", () => undefined);
          const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
          const lease = { child, ready: false, closed };
          leases.set(host.hostname, lease);
          let line = "";
          const readReady = (chunk: string) => {
            line += chunk;
            if (line.length > 256 || line.includes("\n")) {
              child.stdout.off("data", readReady);
              lease.ready = line.trim() === '{"ready":true}';
              if (!lease.ready) child.stdin.end();
            }
          };
          child.stdout.setEncoding("utf8").on("data", readReady);
          child.on("error", () => undefined);
          void closed.then(() => {
            if (leases.get(host.hostname) === lease) leases.delete(host.hostname);
            if (!lease.ready) cachedExecutable = Option.none();
            if (backend === target) failed.add(host.hostname);
          });
          return;
        }
        yield* Effect.sleep("500 millis");
      }
      if (backend === target) failed.add(host.hostname);
    });

    const withState = (result: GuestHostStatus): GuestHostStatus => ({
      ...result,
      hosts: result.hosts.map((host) => ({
        ...host,
        state: leases.get(host.hostname)?.ready
          ? "ready"
          : failed.has(host.hostname) || !backend
            ? "unavailable"
            : "connecting",
      })),
    });
    const unavailable = (message: string): GuestHostStatus => ({
      ...withState(saved),
      errorCode: "unavailable",
      message,
    });
    const refresh = (input?: GuestHostSetup) =>
      operations.withPermit(
        Effect.gen(function* () {
          const target = backend;
          if (!supported || !target)
            return unavailable("The local Windows backend is unavailable.");
          if (!(yield* allowed)) return unavailable("Guest hosting is disabled by managed policy.");
          // Provision only after the relay client is usable. Both its version and release checksum are verified by the installer.
          const limits = (yield* policy.read.pipe(Effect.orElseSucceed(() => undefined)))?.document
            .limits;
          const resolveClient = Effect.fnUntraced(function* (forceVerify: boolean) {
            if (!forceVerify && Option.isSome(cachedExecutable)) {
              if (NodeFS.existsSync(cachedExecutable.value)) {
                return Option.some({ executablePath: cachedExecutable.value });
              }
              cachedExecutable = Option.none();
            }
            const resolved = yield* limits?.connect === false
              ? relay.resolve.pipe(
                  Effect.map((client) =>
                    client.status === "available" ? Option.some(client) : Option.none(),
                  ),
                )
              : relay.install.pipe(Effect.option);
            if (Option.isSome(resolved)) {
              cachedExecutable = Option.some(resolved.value.executablePath);
            }
            return resolved;
          });
          const client = input ? yield* resolveClient(true) : Option.none();
          if (input && Option.isNone(client))
            return unavailable("Could not install the Cloudflare tunnel client.");
          if (backend !== target) return unavailable("The local Windows backend changed.");
          const result = yield* Effect.promise(() => summary(helper, environment.baseDir, input));
          if (result.errorCode) return withState(result);
          saved = result;
          const pending = result.hosts.filter((host) => !leases.has(host.hostname));
          if (!pending.length || backend !== target) {
            retryDelayMs = 15_000;
            return withState(result);
          }
          const executable = Option.isSome(client) ? client : yield* resolveClient(false);
          if (Option.isNone(executable))
            return unavailable("Could not install the Cloudflare tunnel client.");
          if (input) retryDelayMs = 15_000;
          yield* Effect.forEach(
            pending,
            (host) => {
              failed.delete(host.hostname);
              return start(target, host, executable.value.executablePath);
            },
            { concurrency: 4, discard: true },
          );
          return withState(result);
        }),
      );
    return DesktopGuestHosts.of({
      backendReady: Effect.fn("DesktopGuestHosts.backendReady")(function* (pid, port) {
        if (!supported) return;
        const target = { pid, port };
        backend = target;
        yield* Effect.forkIn(
          Effect.gen(function* () {
            yield* refresh();
            for (;;) {
              yield* Effect.sleep(`${retryDelayMs} millis`);
              if (backend !== target) return;
              if (saved.hosts.some((host) => !leases.has(host.hostname))) {
                yield* refresh();
                retryDelayMs = Math.min(retryDelayMs * 2, MAX_RETRY_DELAY_MS);
              } else {
                retryDelayMs = 15_000;
              }
            }
          }),
          scope,
        );
      }),
      backendStopped: stop,
      status: Effect.suspend(() =>
        backend && supported && !saved.configured
          ? operations.withPermit(
              Effect.gen(function* () {
                if (!(yield* allowed))
                  return unavailable("Guest hosting is disabled by managed policy.");
                return withState(yield* Effect.promise(() => summary(helper, environment.baseDir)));
              }),
            )
          : Effect.succeed(withState(saved)),
      ),
      configure: refresh,
    });
  }),
);
