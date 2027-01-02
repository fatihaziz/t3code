import { useGT } from "gt-react";
import { useEffect, useRef } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { stackedThreadToast, toastManager } from "../ui/toast";

/**
 * Displays T3 Code's standard destructive restart confirmation dialog when the Windows release
 * helper requests applying a staged update to a running desktop session.
 */
export function DesktopReleaseApplyCoordinator() {
  const gt = useGT();
  const handledIdsRef = useRef(new Set<string>());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to Electron main-process staged release restart prompts
  useEffect(() => {
    const subscribe = window.desktopBridge?.onReleaseApplyPrompt;
    const respond = window.desktopBridge?.respondReleaseApplyPrompt;
    if (!subscribe || !respond) return;

    return subscribe((prompt) => {
      if (handledIdsRef.current.has(prompt.id)) return;
      handledIdsRef.current.add(prompt.id);
      const shortCommit = prompt.commit.slice(0, 10);
      void (async () => {
        let confirmed = false;
        try {
          confirmed =
            (await requestConfirmDialog(
              gt`Restart T3 Code? Running local tasks may be interrupted.\nStaged update ${{ commit: shortCommit }} is ready to apply.`,
              { variant: "destructive" },
            )) ?? false;
        } finally {
          await respond(prompt.id, confirmed).catch(() => {
            if (confirmed) {
              toastManager.add(
                stackedThreadToast({ type: "error", title: gt`Could not restart T3 Code.` }),
              );
            }
          });
        }
      })();
    });
  }, [gt]);

  return null;
}
