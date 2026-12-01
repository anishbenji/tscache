// Waits at the test's gate, so a second load can join the pending one, then
// records the URL it was loaded from. A fixture of its own: module evaluation
// is cached by URL, so fetcher-self-url.js has already run by then.
const gate = globalThis.__tscacheIdentityGate;
gate.entered();
await gate.wait;
globalThis.__tscacheGatedFetcherSelf = import.meta.url;

export default {
  async fetch() {
    return { timestamps: [], fields: {} };
  },
};
