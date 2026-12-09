import { GuestHostSetup, GuestHostStatus } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { DesktopGuestHosts } from "../../app/DesktopGuestHosts.ts";
import { DesktopEnvironment } from "../../app/DesktopEnvironment.ts";
import { getDesktopOrigin } from "../../electron/ElectronProtocol.ts";
import { GUEST_HOSTS_STATUS, GUEST_HOSTS_CONFIGURE } from "../channels.ts";
import { makeIpcMethod, type DesktopIpcInvokeEvent } from "../DesktopIpc.ts";
class GuestHostIpcError extends Schema.TaggedError<GuestHostIpcError>()("GuestHostIpcError", {
  message: Schema.String,
}) {}

const owner = Effect.fnUntraced(function* (event?: DesktopIpcInvokeEvent) {
  const env = yield* DesktopEnvironment;
  const frame = event?.senderFrame;
  const url =
    frame && typeof frame === "object" && "url" in frame && typeof frame.url === "string"
      ? URL.parse(frame.url)
      : null;
  if (
    !env.isPackaged ||
    env.platform !== "win32" ||
    !url ||
    `${url.protocol}//${url.host}` !== getDesktopOrigin(false) ||
    /^\/guest(?:[/.]|$)/i.test(url.pathname)
  )
    return yield* new GuestHostIpcError({ message: "Local owner window required." });
  const hosts = yield* Effect.serviceOption(DesktopGuestHosts);
  if (Option.isNone(hosts))
    return yield* new GuestHostIpcError({ message: "Guest host setup is unavailable." });
  return hosts.value;
});
const decodeGuestHostSetup = Schema.decodeUnknownOption(GuestHostSetup);
export const status = makeIpcMethod({
  channel: GUEST_HOSTS_STATUS,
  payload: Schema.Void,
  result: GuestHostStatus,
  handler: (_, event) => owner(event).pipe(Effect.flatMap((hosts) => hosts.status)),
});
export const configure = makeIpcMethod({
  channel: GUEST_HOSTS_CONFIGURE,
  payload: Schema.Unknown,
  result: GuestHostStatus,
  handler: Effect.fn("desktop.ipc.guestHosts.configure")(function* (raw, event) {
    const hosts = yield* owner(event);
    // A schema error shown by Electron could contain the submitted credential.
    const input = decodeGuestHostSetup(raw);
    if (Option.isNone(input))
      return yield* new GuestHostIpcError({ message: "Invalid guest host settings." });
    return yield* hosts.configure(input.value);
  }),
});
