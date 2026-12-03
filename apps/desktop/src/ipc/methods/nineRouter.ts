import { NineRouterAction, NineRouterResult } from "@t3tools/contracts";
import { shell } from "electron";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { logsFolder, readNineRouterLogs, runNineRouter } from "../../app/NineRouter.ts";
import * as channels from "../channels.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";

export const control = makeIpcMethod({
  channel: channels.NINE_ROUTER_CHANNEL,
  payload: NineRouterAction,
  result: NineRouterResult,
  handler: (action) => Effect.tryPromise(() => runNineRouter(action)),
});
export const logs = makeIpcMethod({
  channel: channels.NINE_ROUTER_LOGS_CHANNEL,
  payload: Schema.Void,
  result: Schema.Array(Schema.String),
  handler: () => Effect.tryPromise(readNineRouterLogs),
});
export const folder = makeIpcMethod({
  channel: channels.NINE_ROUTER_FOLDER_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: () =>
    Effect.tryPromise(async () => {
      const error = await shell.openPath(logsFolder);
      if (error) throw new Error(error);
    }),
});
