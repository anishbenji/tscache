// How the page's client connects, apart from React and Vite's browser-only
// imports, so unit tests can drive it (test/connecting.test.ts). Connecting,
// replacing a client whose worker was lost, and disposing are the integration
// snippets' connection (@tscache/integrations/shared/connection); this adds
// the preparation each client gets before the page uses it, and drops the
// outcome of a preparation whose client no longer counts.

import type { TscacheClient } from "@anishbenji/tscache";
import { connect } from "@tscache/integrations/shared/connection";

/** What the connection reports. */
export interface Outcomes<T> {
  /** A client that still counts was prepared. */
  connected(result: T): void;
  /** A client's worker was lost before the connection was stopped. */
  lost(reason: string): void;
  /** A client failed to connect, or one that still counts to prepare. */
  failed(error: unknown): void;
}

/**
 * Connects with `open`, and again each time a client's worker is lost,
 * until the returned function stops it and disposes the client. Each client
 * is handed to `prepare` in the turn `open` resolves, with its workerLost
 * listener already on it: the worker can be lost while the client is still
 * being prepared. `live` tells `prepare` whether its client still counts:
 * the connection's current client, its worker not lost, and the connection
 * not stopped. One that no longer counts says nothing of its seeding; its
 * result is dropped and its failure not reported. A preparation that fails
 * while its client counts disposes the client, so no replacement follows.
 */
export function keepConnected<T>(
  open: () => Promise<TscacheClient>,
  prepare: (client: TscacheClient, live: () => boolean) => Promise<T>,
  on: Outcomes<T>,
): () => void {
  const connection = connect(open);
  let stopped = false;
  // The connection calls this synchronously, in the turn its client
  // resolves, and its own workerLost handler is registered before this
  // runs: by the time `on.lost` hears a loss, the replacement is connecting.
  const unsubscribe = connection.subscribe(() => {
    const state = connection.state;
    if (state.status === "failed") return on.failed(state.error);
    if (state.status !== "connected") return;
    const { client } = state;
    const live = () => {
      const now = connection.state;
      return !stopped && now.status === "connected" && now.client === client;
    };
    client.on("workerLost", ({ reason }) => {
      if (!stopped) on.lost(reason);
    });
    prepare(client, live).then(
      (result) => {
        if (live()) on.connected(result);
      },
      (error: unknown) => {
        if (!live()) return;
        void client.dispose();
        on.failed(error);
      },
    );
  });
  return () => {
    if (stopped) return;
    stopped = true;
    unsubscribe();
    void connection.dispose();
  };
}

/**
 * Calls `stop` when the page is hidden for good: a `pagehide` outside the
 * back/forward cache. tscache disposes the client itself on that event, so
 * its pending calls, `hydrate` included, reject with "client disposed" and
 * no workerLost fires; once stopped, a preparation that resolves anyway is
 * dropped rather than reported as connected. A page entering the
 * back/forward cache keeps its client. Returns the function that stops
 * listening.
 */
export function untilPageGone(page: EventTarget, stop: () => void): () => void {
  const hide = (event: Event) => {
    if ((event as { persisted?: unknown }).persisted !== true) stop();
  };
  page.addEventListener("pagehide", hide);
  return () => page.removeEventListener("pagehide", hide);
}
