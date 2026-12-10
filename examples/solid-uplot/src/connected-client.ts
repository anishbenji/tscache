// The connected client as an async memo, apart from session.ts (which
// imports what only Vite resolves) so it can be tested on its own
// (test/connected-client.test.ts). Connecting, replacing a lost client and
// disposing are the integration snippets' connection
// (@tscache/integrations/shared/connection); this turns its state into a
// memo.

import type { TscacheClient } from "@anishbenji/tscache";
import { connect } from "@tscache/integrations/shared/connection";
import { type Accessor, createMemo, createSignal, onCleanup } from "solid-js";

/**
 * The client `open` connects, as an async memo the calling owner owns. When
 * the worker behind it is lost, as when the tab hosting the SharedWorker
 * crashes (docs/guides/worker-setup.md), the memo is pending again while a
 * new client connects, which starts a new worker with an empty cache, and
 * everything derived from the memo follows. A connect that fails makes the
 * memo throw its error. Disposing the owner disposes the client and drops
 * an attempt still pending, whether it connects or fails.
 *
 * @param log hears each lost worker
 */
export function createConnectedClient(
  open: () => Promise<TscacheClient>,
  log: (text: string) => void,
): Accessor<TscacheClient> {
  const connection = connect(open);
  const [state, setState] = createSignal(connection.state);
  // The connection calls this in the turn its client resolves, so the
  // listener is on the client before the memo hands it out. Registered
  // after the connection's own, it runs once the replacement is connecting.
  const unsubscribe = connection.subscribe(() => {
    const next = connection.state;
    if (next.status === "connected") {
      next.client.on("workerLost", ({ reason }) =>
        log(`worker lost (${reason}); connecting a new client`),
      );
    }
    setState(next);
  });
  onCleanup(() => {
    unsubscribe();
    void connection.dispose();
  });
  return createMemo<TscacheClient>(() => {
    const current = state();
    if (current.status === "failed") throw current.error;
    // Pending until the connection's next client, which runs the memo
    // again; a fresh promise each time, so no run keeps an older one's
    // callbacks.
    if (current.status === "connecting") return new Promise<never>(() => {});
    return current.client;
  });
}
