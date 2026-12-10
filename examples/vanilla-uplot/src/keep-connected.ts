// Keeps one connected tscache client for the page, apart from session.ts
// (which needs a document and the URLs only Vite resolves) so it can be
// tested on its own (test/keep-connected.test.ts). Connecting, replacing a
// lost client and disposing are the integration snippets' connection
// (@tscache/integrations/shared/connection); this adds the page's log and
// the hand-over to `use`.

import type { TscacheClient } from "@anishbenji/tscache";
import { connect } from "@tscache/integrations/shared/connection";

/**
 * Calls `use` with a client `open` connects, and again with a new one
 * whenever the worker behind the current one is lost, as when the tab
 * hosting the SharedWorker crashes (docs/guides/worker-setup.md). The new
 * client starts a new worker, with an empty cache. `use` runs in the turn
 * the client resolves, after its log listeners are on it. A connect that
 * fails is reported (`reportError`).
 *
 * @param log hears each lost worker and each cleared cache
 * @returns what stops it: disposes the client, and drops an attempt still
 *   pending, whether it connects or fails
 */
export function keepConnected(
  open: () => Promise<TscacheClient>,
  use: (client: TscacheClient) => Promise<void>,
  log: (line: string) => void,
): () => void {
  const connection = connect(open);
  // The connection calls this in the turn its client resolves or its
  // worker is lost.
  const unsubscribe = connection.subscribe(() => {
    const state = connection.state;
    if (state.status === "failed") {
      reportError(state.error);
      return;
    }
    if (state.status !== "connected") return;
    const { client } = state;
    // Registered after the connection's own handler, so this runs once the
    // replacement is connecting.
    client.on("workerLost", ({ reason }) => {
      log(`worker lost (${reason}); connecting a new client`);
    });
    client.on("cacheCleared", ({ cacheId, reason }) => {
      log(`cache ${cacheId} cleared (${reason})`);
    });
    void use(client);
  });
  return () => {
    unsubscribe();
    void connection.dispose();
  };
}
