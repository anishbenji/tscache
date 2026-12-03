// Keeps one connected tscache client for the tab, outside React so the order
// of its steps can be tested on its own (test/keep-client.test.ts).

import type { TscacheClient } from "@anishbenji/tscache";
import { log, message } from "./log";

/**
 * Connects a client, runs `attach` on it in the same turn as `connect`
 * resolves, and only then passes it to `setClient`. A listener `attach`
 * installs so hears what the client delivers before React renders with it:
 * the authInvalid a tab is sent when it connects while credentials are
 * invalid comes on a zero timer after createClient resolves. When the
 * client's worker is lost, the attachment is undone, `setClient` receives
 * undefined and a new client is connected the same way.
 *
 * @param connect creates a client
 * @param attach installs what the client needs at once; returns what undoes it
 * @param setClient receives each connected client, and undefined while one
 *   is replaced
 * @returns what stops it: undoes the attachment and disposes of the client
 */
export function keepClient(
  connect: () => Promise<TscacheClient>,
  attach: (client: TscacheClient) => () => void,
  setClient: (client: TscacheClient | undefined) => void,
): () => void {
  let mounted = true;
  let current: TscacheClient | undefined;
  let detach: (() => void) | undefined;
  const start = () => {
    connect().then(
      (next) => {
        if (!mounted) return void next.dispose();
        current = next;
        log(`client connected (${next.mode})`);
        detach = attach(next);
        next.on("workerLost", ({ reason }) => {
          log(`worker lost (${reason}); connecting a new client`);
          detach?.();
          detach = undefined;
          setClient(undefined);
          start();
        });
        setClient(next);
      },
      (error) => log(`could not connect: ${message(error)}`),
    );
  };
  start();
  return () => {
    mounted = false;
    detach?.();
    void current?.dispose();
  };
}
