// Which clients lost their worker, kept apart from Vite's browser-only
// imports so a unit test can drive it (test/lost.test.ts).

import type { TscacheClient } from "@anishbenji/tscache";

/**
 * Wraps `open` so each client it connects is marked lost once its worker
 * is lost. The listener goes on in the turn the client resolves, before
 * the connection that calls `open` registers its own: a loss while the
 * client's cache is still being seeded is never missed, and the client
 * counts as lost before its replacement starts connecting.
 */
export function markLost(open: () => Promise<TscacheClient>): {
  open: () => Promise<TscacheClient>;
  lost: (client: TscacheClient) => boolean;
} {
  const lostClients = new WeakSet<TscacheClient>();
  return {
    async open() {
      const client = await open();
      client.on("workerLost", () => lostClients.add(client));
      return client;
    },
    lost: (client) => lostClients.has(client),
  };
}
