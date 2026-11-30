// Refresh-token rotation across tabs, driven by tscache's authInvalid event.
//
// tscache tells every open tab when the fetcher reports an expired token,
// and names the fetcher context that was refused. With refresh-token
// rotation each refresh token works once: if every tab refreshed, all but
// the first would present a spent token, and many servers answer that by
// revoking the whole session. Here one tab refreshes while the others wait
// on a Web Lock; a tab that gets the lock afterwards finds the refused token
// already replaced and uses the new tokens instead of refreshing again.
//
// A refresh token is never presented twice: it is cleared from storage
// before it is spent, so if the refresh or the save of the new tokens fails,
// every tab ends the session through onSessionLost instead of retrying with
// it.
//
// It assumes a refresh issues a new access token. A backend that renews an
// access token in place (an opaque token whose expiry the refresh extends)
// returns the refused string again, so every tab that heard the refusal
// finds it still stored and refreshes once in turn. Each refresh presents the
// current refresh token, never a spent one, so the session survives; the
// cost is one redundant refresh per extra tab.
//
// A SharedWorker from a tscache version that did not name the refused
// context yet (kept alive by a tab opened before an upgrade) sends the event
// without one. The refused token is then unknown, so the tab refreshes: tabs
// may rotate once each, always with the current refresh token.
//
// It needs Web Locks, which exist only in secure contexts (HTTPS, and
// localhost). Without them it refreshes nothing and ends the session through
// onSessionLost: tabs refreshing unlocked would present one refresh token
// several times.
//
// The browser can also refuse the lock request itself (an opaque origin, or
// a document no longer fully active); it then ends the session the same way.

import type { TscacheClient } from "@anishbenji/tscache";

export interface StoredTokens {
  access: string;
  refresh: string | null;
}

export interface RefreshOptions {
  load: () => StoredTokens | Promise<StoredTokens>;
  save: (tokens: StoredTokens) => void | Promise<void>;
  refresh: (
    refreshToken: string,
  ) => Promise<{ access: string; refresh: string }>;
  toContext: (access: string) => unknown;
  accessOf: (context: unknown) => string | undefined;
  onSessionLost: (error: unknown) => void;
  lockName?: string;
}

/**
 * A logout waits for a refresh in progress, since it takes the same lock, so
 * `load`, `save` and `refresh` must each settle within a bound.
 *
 * @param client the tscache client of this tab
 * @param options.load returns the tokens all tabs share, `{ access, refresh }`
 *   (from localStorage, say); may return a promise, which must settle within
 *   a bound
 * @param options.save stores tokens where `load` finds them; may return a
 *   promise, which must reject if they were not stored and settle within a
 *   bound
 * @param options.refresh exchanges a refresh token for new tokens; must
 *   settle within a bound, with a timeout on its request
 *   (`AbortSignal.timeout` on a `fetch`)
 * @param options.toContext builds the fetcher context for an access token
 * @param options.accessOf returns the access token in a fetcher context
 *   (the inverse of `toContext`)
 * @param options.onSessionLost called with the error when the session cannot
 *   be recovered (send the user to sign in)
 * @param options.lockName the Web Lock a refresh runs under,
 *   `tscache-auth-refresh` by default; a logout must take the same one
 * @returns the unsubscribe function
 */
export function refreshOnAuthInvalid(
  client: TscacheClient,
  {
    load,
    save,
    refresh,
    toContext,
    accessOf,
    onSessionLost,
    lockName = "tscache-auth-refresh",
  }: RefreshOptions,
): () => void {
  return client.on("authInvalid", ({ context }) => {
    if (!("locks" in navigator)) {
      onSessionLost(new Error("refreshing needs Web Locks (a secure context)"));
      return;
    }
    let started = false;
    void navigator.locks
      .request(lockName, async () => {
        started = true;
        let tokens: StoredTokens;
        try {
          tokens = await load();
          if (tokens.refresh === null) {
            throw new Error("the session ended in another tab");
          }
          // Otherwise another tab already replaced the refused token.
          if (context === undefined || tokens.access === accessOf(context)) {
            await save({ access: tokens.access, refresh: null });
            tokens = await refresh(tokens.refresh);
            await save(tokens);
          }
        } catch (error) {
          onSessionLost(error);
          return;
        }
        // Tabs sharing a SharedWorker would recover from one tab's update,
        // but tabs on their own workers (after a fallback) each need theirs.
        await client.updateAuth(toContext(tokens.access));
      })
      .catch((error: unknown) => {
        // A lock refused before the refresh began loses the session; a
        // rejected updateAuth is reported.
        if (started) reportError(error);
        else onSessionLost(error);
      })
      .catch(reportError);
  });
}
