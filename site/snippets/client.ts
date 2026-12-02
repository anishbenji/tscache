import {
  type ClientOptions,
  createClient,
  type TscacheClient,
} from "@anishbenji/tscache";
import workerUrl from "@anishbenji/tscache/worker?worker&url";
import fetcherModule from "./fetcher.ts?fetcher";

/** The application's own banner; here it only logs. */
function showReloadPrompt(message: string): void {
  console.info(message);
}

// #region options
const options: ClientOptions = {
  workerUrl,
  // Where the chain starts: "shared" (default), "dedicated" or "in-process".
  mode: "shared",
  // How long a hosting may take to say hello before the chain steps down.
  handshakeTimeoutMs: 5000,
  fetcher: { module: fetcherModule, context: { token: "initial-token" } },
};
const client = await createClient(options);
// #endregion options

// #region fallback
client.on("modeFallback", ({ from, to, reason }) => {
  console.warn(`tscache: ${from} failed (${reason}); using ${to}`);
});
// #endregion fallback

// #region superseded
// A newer deploy's worker is running. This tab keeps working, but its
// worker persists nothing more: ask the user to reload, never reload for
// them. Attached right after createClient, the listener also hears of a
// worker that was superseded before this tab connected. Code that runs
// later reads `client.superseded` instead.
client.on("superseded", ({ lib }) => {
  showReloadPrompt(`A new version is available (tscache ${lib}).`);
});
// #endregion superseded

// #region in-process
// No worker at all: server code, Node, tests. Each such client has an
// engine of its own.
const local = await createClient({ mode: "in-process" });
// #endregion in-process

// #region lost
let current: TscacheClient = client;
function recover(): void {
  void createClient(options).then((next) => {
    current = next;
    current.on("workerLost", recover);
  });
}
current.on("workerLost", recover);
// #endregion lost

// #region auth
const stop = client.on("authInvalid", () => {
  // Never log the refused context: it holds the credential.
  console.log("credentials refused");
  // Refresh the credential, then hand it to this client's worker; the
  // listener of each tab does the same for its own worker.
  void client.updateAuth({ token: "fresh-token" });
});
// on() returns the unsubscribe: call stop() at teardown; off(event, fn)
// works too.
// #endregion auth
stop();

// #region clear-all
// Empties every cache of the worker: with a SharedWorker, for every tab.
await client.clearAll();
// #endregion clear-all

// #region dispose
await local.dispose(); // idempotent; later calls reject with TscacheError
// #endregion dispose
