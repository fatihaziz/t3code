import type { DesktopBridge, GuestHostStatus } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CheckIcon, GlobeIcon, PlusIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { SettingsRow } from "./settingsLayout";

export function GuestHostsSettings({
  hosts,
  managed,
}: {
  readonly hosts: NonNullable<DesktopBridge["guestHosts"]>;
  readonly managed?: string | undefined;
}) {
  const gt = useGT();
  const [status, setStatus] = useState<GuestHostStatus | null>(null);
  const [hostname, setHostname] = useState("");
  const [token, setToken] = useState("");
  const [project, setProject] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const normalized = hostname.trim().toLowerCase();
  const valid =
    normalized.length <= 253 &&
    /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(
      normalized,
    );
  const existing = status?.hosts.find((host) => host.hostname === normalized);
  const credentials =
    status?.errorCode === "missing_credentials" || status?.errorCode === "permission_denied";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh while the desktop waits for a Cloudflare registration.
  useEffect(() => {
    if (busy || managed || failed) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const next = await hosts.status();
        if (!current) return;
        setStatus((previous) =>
          previous?.errorCode && !next.errorCode ? { ...previous, hosts: next.hosts } : next,
        );
        setFailed(false);
        if (next.hosts.length > 0)
          timer = setTimeout(
            () => void refresh(),
            next.hosts.some((host) => host.state === "connecting") ? 1500 : 10_000,
          );
      } catch {
        if (current) setFailed(true);
      }
    };
    void refresh();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [hosts, busy, managed, failed]);

  async function configure() {
    if (busy || !valid || managed || existing?.state === "ready") return;
    setBusy(true);
    setFailed(false);
    try {
      const pending = hosts.configure({
        hostname: normalized,
        ...(credentials && token ? { apiToken: token } : {}),
        ...(credentials && project.trim() ? { credentialProject: project.trim() } : {}),
      });
      setToken("");
      const result = await pending;
      setStatus(result);
      if (!result.errorCode) {
        setHostname("");
        setProject("");
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <SettingsRow
      title={gt`Cloudflare guest hostnames`}
      description={gt`Use these hostnames for single-thread guest links.`}
      managed={managed}
    >
      {!managed && (
        <div className="space-y-3">
          {status?.hosts.length ? (
            <ul className="space-y-1">
              {status.hosts.map((host) => (
                <li key={host.hostname} className="flex items-center gap-2 text-sm">
                  <GlobeIcon className="size-4" />
                  <span className="min-w-0 break-all">{host.hostname}</span>
                  <span className="ms-auto text-xs text-muted-foreground">
                    {host.state === "ready"
                      ? gt`Ready`
                      : host.state === "connecting"
                        ? gt`Connecting…`
                        : gt`Unavailable`}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          {status === null && !failed ? <Spinner aria-label={gt`Loading…`} /> : null}
          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              void configure();
            }}
          >
            <label className="grid gap-1 text-xs">
              <T>Guest hostname</T>
              <Input
                autoCapitalize="none"
                spellCheck={false}
                autoComplete="off"
                placeholder="guest.example.com"
                value={hostname}
                onChange={(event) => {
                  setHostname(event.target.value);
                  setToken("");
                }}
                disabled={busy}
                aria-invalid={!!normalized && !valid}
              />
            </label>
            {normalized && !valid && (
              <p className="text-xs text-destructive">
                <T>Enter a hostname without a protocol, port, or path.</T>
              </p>
            )}
            {credentials && (
              <div className="grid gap-2">
                <label className="grid gap-1 text-xs">
                  <T>Credential project</T>
                  <Input
                    autoComplete="off"
                    value={project}
                    onChange={(e) => setProject(e.target.value)}
                    disabled={busy}
                  />
                </label>
                <label className="grid gap-1 text-xs">
                  <T>Cloudflare API token</T>
                  <Input
                    type="password"
                    autoComplete="new-password"
                    spellCheck={false}
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    disabled={busy}
                  />
                </label>
              </div>
            )}
            {!!status?.errorCode && (
              <p role="alert" className="text-xs text-destructive">
                {status.message ?? gt`Could not set up the guest hostname.`}
              </p>
            )}
            {failed && (
              <p role="alert" className="text-xs text-destructive">
                <T>Could not reach the local guest host helper.</T>
              </p>
            )}
            <Button
              type="submit"
              variant="outline"
              size="sm"
              disabled={!valid || busy || existing?.state === "ready" || !status}
            >
              {busy ? <Spinner /> : existing?.state === "ready" ? <CheckIcon /> : <PlusIcon />}
              {busy
                ? gt`Setting up…`
                : existing?.state === "ready"
                  ? gt`Ready`
                  : gt`Set up hostname`}
            </Button>
            {failed && (
              <Button type="button" size="sm" variant="ghost" onClick={() => setFailed(false)}>
                <T>Retry</T>
              </Button>
            )}
          </form>
        </div>
      )}
    </SettingsRow>
  );
}
