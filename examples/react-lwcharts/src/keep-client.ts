// Keeps one connected tscache client for the tab, outside React so the order
// of its steps can be tested on its own (test/keep-client.test.ts). The
// connecting, the replacing of a lost client and the disposing are the
// integration snippets' connection (@tscache/integrations/shared/connection);
// this adds the attachment and its order.

import type { TscacheClient } from "@anishbenji/tscache";
import { connect } from "@tscache/integrations/shared/connection";
import { log, message } from "./log";

/**
 * Connects a client, runs `attach` on it in the same turn as `open`
 * resolves, and only then passes it to `setClient`. A listener `attach`
 * installs so hears what the client delivers before React renders with it:
 * the authInvalid a tab is sent when it connects while credentials are
 * invalid comes on a zero timer after createClient resolves. When the
 * client's worker is lost, the attachment is undone, `setClient` receives
 * undefined and a new client is connected the same way.
 *
 * @param open creates a client
 * @param attach installs what the client needs at once; returns what undoes it
 * @param setClient receives each connected client, and undefined while one
 *   is replaced
 * @returns what stops it: undoes the attachment and disposes of the client
 */
export function keepClient(
  open: () => Promise<TscacheClient>,
  attach: (client: TscacheClient) => () => void,
  setClient: (client: TscacheClient | undefined) => void,
): () => void {
  const connection = connect(open);
  let attached: TscacheClient | undefined;
  let detach: (() => void) | undefined;
  // The connection calls its listeners synchronously, in the turn its
  // client resolves or its worker is lost: that is what lets `attach` run
  // before any event the client delivers on a later turn.
  const unsubscribe = connection.subscribe(() => {
    const state = connection.state;
    if (state.status === "failed") {
      log(`could not connect: ${message(state.error)}`);
      return;
    }
    const next = state.status === "connected" ? state.client : undefined;
    if (next === attached) return;
    detach?.();
    detach = undefined;
    attached = next;
    if (next !== undefined) {
      log(`client connected (${next.mode})`);
      detach = attach(next);
      // Registered after the connection's own handler, so this runs once
      // the attachment is undone and the replacement is connecting.
      next.on("workerLost", ({ reason }) =>
        log(`worker lost (${reason}); connecting a new client`),
      );
    }
    setClient(next);
  });
  return () => {
    unsubscribe();
    detach?.();
    void connection.dispose();
  };
}
