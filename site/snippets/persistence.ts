import type { TscacheClient } from "@anishbenji/tscache";

const MINUTE = 60_000;

// #region opt-in
export async function openCandles(client: TscacheClient) {
  const cache = await client.cache({
    id: "candles/ACME/1m",
    interval: MINUTE,
    fields: { close: "f64", volume: "f64" },
    version: "2026-10", // stored records of another version are never loaded
    persist: true, // kept in IndexedDB when the client is hosted 'shared'
  });
  // Elsewhere (dedicated, in-process, Node) the flag does nothing.
  const persisted =
    client.mode === "shared" && typeof indexedDB !== "undefined";
  return { cache, persisted };
}
// #endregion opt-in

// #region stopped
export function watchPersistence(client: TscacheClient): () => void {
  // A stop while cache() loads comes before the handle exists: listen on
  // the client. The cache goes on in memory.
  return client.on("persistStopped", ({ cacheId, reason, error }) => {
    console.warn(`${cacheId} is no longer persisted (${reason})`, error);
  });
}
// #endregion stopped

// #region storage
export async function keepStorage(): Promise<boolean> {
  // Best-effort storage can be evicted under pressure; ask to keep it.
  // Some browsers prompt the user, so tscache never asks on its own.
  return (await navigator.storage?.persist?.()) ?? false;
}
// #endregion storage

// #region logout
export async function logout(
  client: TscacheClient,
  removeStoredCredential: () => void | Promise<void>,
  // The refresh's lock: the same default as refreshOnAuthInvalid's.
  { lockName = "tscache-auth-refresh" }: { lockName?: string } = {},
): Promise<void> {
  const steps = async () => {
    try {
      // First the stored credential, so that no tab or refresh reads it
      // again, then the signed-out context (here none; pass yours if the
      // fetcher needs one): the context in place is what the next fetch
      // sends. A rejection of either is a failed logout, to retry.
      await removeStoredCredential();
      await client.updateAuth(undefined);
    } finally {
      // Then, even when a step rejected, empty every cache and, from a
      // client of any hosting, the database too: resolves once the records
      // are gone, or the clear gave up.
      await client.clearAll();
    }
  };
  // Without Web Locks (an insecure context) the steps run unlocked; the
  // refresh snippet refreshes nothing there.
  if (!("locks" in navigator)) return steps();
  // Under the lock the refresh takes: a refresh in progress finishes first,
  // and one on this client's worker is overwritten here; one queued behind
  // this finds no refresh token and ends the session. So this waits as long
  // as that refresh.
  let started = false;
  try {
    await navigator.locks.request(lockName, () => {
      started = true;
      return steps();
    });
  } catch (error) {
    // A step's rejection is the logout's. A lock refused before the steps
    // began (an opaque origin, a document no longer fully active) runs
    // them unlocked, and a refresh in progress may then undo the switch.
    if (started) throw error;
    await steps();
  }
}
// #endregion logout
