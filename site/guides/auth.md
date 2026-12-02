# Credentials and refresh

## Cookies need nothing

Cookie-based authentication needs no tscache code: cookies go with the worker's fetches, as with any
same-origin request. Since `updateAuth` does not revoke a cookie, a logout takes one more step
([Sensitive data and logout](/guides/persistence#sensitive-data-and-logout)).

## Tokens

With tokens, the flow is:

1. The page passes the token in the fetcher's `context` (`createClient({ fetcher: { module, context } })`).
2. The fetcher sends it, and **throws `AuthInvalidError`** when the backend refuses it.
3. The worker marks credentials invalid and **broadcasts `authInvalid` to every tab connected to it**,
   once each time credentials become invalid, with the `context` the refused fetch carried. With a
   SharedWorker those are the tabs that share that worker, not always every tab of the origin: a
   deploy's two generations run separate SharedWorkers, and so do pages that name the fetcher module by
   different strings ([One SharedWorker per generation](/guides/workers#one-sharedworker-per-generation));
   in a fallback it is one tab (see below).
4. While credentials are invalid, no fetch runs: `get` does not wait, and the affected ranges come back
   at once as misses with reason `'auth-pending'`. A tab that connects to that worker while credentials
   are still invalid gets `'auth-pending'` too, and hears the same `authInvalid` once, right after it connects (a
   listener attached right after `await createClient(...)` receives it), so its own handler refreshes
   or adopts the current tokens. A tab waits for the auth updates already queued when it connects, and
   hears nothing if they restore the credentials. Opening a tab never makes credentials valid again,
   whatever context it brings: only `updateAuth` does, or a `clearAll`. A `clearAll` while credentials
   are invalid makes them valid again and forgets the current refusal, so a tab opened after the clear
   has run in its worker is not sent that refusal. It keeps
   the context in place, and the next fetch carries it: a later refusal of that context, by the next
   fetch or by one in flight at the clear, starts a new episode whose `authInvalid` names it again, to
   the tabs connected then and to a tab that connects while that episode is still open. A
   logout therefore replaces the context with `updateAuth` before it clears with `clearAll`, since the
   context in place is what the next fetch sends: no fetch issued after the switch carries the earlier
   session's context, and a refusal that arrives after it, of a fetch issued before it, is ignored, as
   below. A tab that connects afterwards with the earlier context, because it read the stored token
   before the logout, brings that context back, and so does a refresh that finishes after the switch,
   since it passes the tokens it saved to `updateAuth`. So log out in every tab, and in each remove the
   stored credential, call `updateAuth` and then `clearAll` under the refresh's Web Lock, by the same
   `lockName` ([below](#refreshing-once-across-tabs)): the lock closes the race with a refresh in
   progress, since the refresh calls `updateAuth` before it releases the lock. It does not cover a tab
   still starting unless the tab takes it too: one that read the stored token before the logout
   brings it back when it connects, and never logs out if the logout was announced before it had a
   client. So each tab starts under that lock: in one hold it reads the stored credential, awaits
   `createClient` with it and attaches its listener for the logout announcement, which a logout sends
   no earlier than it takes the lock. Inside that hold it neither logs out nor awaits a refresh, since
   the lock is not re-entrant. A sign-in that replaces a stored credential follows a logout, or stores
   the new one and calls `updateAuth` under the same lock, or it can land between a starting tab's
   read and its connection ([Sensitive data and logout](/guides/persistence#sensitive-data-and-logout)).
   The refresh snippet
   needs Web Locks, so a secure context; without them it reports the session lost instead of
   refreshing, and the logout's steps and a starting tab's connection run unlocked, which leaves both
   races open. A rejected removal or switch is a failed logout: retry it, then call
   `clearAll()` again. A logout waits for a refresh in progress, for a tab starting under the lock and
   for its own credential removal, so the refresh's `load`, `refresh` and `save` must each be bounded,
   for example with `AbortSignal.timeout`, and so must an asynchronous removal, the fetcher module's
   loading and its `updateAuth` hook, which `createClient` can wait for; a timeout that releases the
   lock early does not help, since a late connection still installs the credential the tab read. Keep
   the removal local, and send any sign-out request to the server after the logout resolves, so that an offline network cannot skip
   the switch. A session cookie, or any credential sent outside the context, survives
   `updateAuth(undefined)`, and views that read again after the clear send it until the server revokes
   the session, as does a `get` already in flight at the clear when it asks once more for what is
   missing. So call `clearAll()` again once the sign-out request has succeeded (the server confirmed
   the session is revoked), even if you stop those reads before the logout, which only avoids fetching
   in between. That clear does not reach another tab's dedicated worker or in-process engine, so in
   practice every tab clears again once it learns the sign-out request succeeded, and keeps its reads
   stopped until then; a sign-out that fails is a failed logout — stop those reads (or keep them stopped), retry
   it, then call `clearAll()` again ([Sensitive data and logout](/guides/persistence#sensitive-data-and-logout)).
5. Any tab refreshes and calls `client.updateAuth(newContext)`. The fetcher's optional `updateAuth` hook
   runs, the new context takes effect, and fetching resumes.
6. Tabs read again; the ranges that were `'auth-pending'` are fetched.

<<< @/snippets/client.ts#auth{ts}

A `get` never waits for a human: nothing is retried on behalf of a `get` that already returned.

The detection is by marker, `error.code === 'tscache:auth-invalid'`, never `instanceof`, so a fetcher
bundled with its own copy of the class works. A failure from a fetch that started under credentials
since replaced is ignored, so a late refusal of an old token does not undo a refresh.

::: info In a dedicated worker or in-process, auth is per tab
The dedicated-worker hosting runs one worker per tab, and the in-process hosting, which has no worker,
gives each client an engine of its own ([Workers and fallback](/guides/workers)). There the credential
state belongs to that tab alone: `authInvalid` reaches only the tab whose fetch was refused, and
`updateAuth` restores only that tab's worker, or in-process that client's engine. The other tabs
keep fetching with their own context until the backend refuses it, and each then hears its own
`authInvalid`. The refresh snippet below still converges, one tab at a time: a tab that takes the lock
after another tab's refresh finds newer stored tokens and adopts them. `client.mode` tells which
hosting a tab has.
:::

## Refreshing once across tabs

With a SharedWorker, every tab connected to it hears `authInvalid`. With a rotating refresh token, each refresh token works once, and many
servers revoke the whole session when a spent one comes back; if every tab refreshed, all but the first
would present a spent token. The examples' snippet refreshes under a Web Lock, one tab at a time: a tab
that gets the lock after another's refresh compares the stored access token with the refused one (the
event's `context`) and adopts the new tokens instead of refreshing again. It calls `updateAuth` before
it releases the lock, so a logout under the same lock overwrites what it installed. Web Locks exist only
in secure contexts (HTTPS, and `localhost`): without them the snippet refreshes nothing and ends the
session through `onSessionLost`, since tabs refreshing unlocked would present one refresh token twice.
It does the same when the browser refuses the lock request before the refresh begins (an opaque
origin, or a document no longer fully active); a rejected `updateAuth` after the refresh is reported
instead.

<<< ../../examples/react-lwcharts/src/auth-refresh.ts{ts}

Its main assumption is that a refresh issues a **new** access token. A backend that renews an access
token in place returns the refused string again, so each tab that heard the refusal refreshes once in
turn, always with the current refresh token: the session survives, at the cost of one redundant refresh
per extra tab.

<figure class="demo-video">
  <video autoplay muted loop playsinline controls width="960" height="600" aria-describedby="demo-refresh" style="width: 100%; height: auto">
    <source src="/media/credential-refresh.webm" type="video/webm" />
    <source src="/media/credential-refresh.mp4" type="video/mp4" />
  </video>
  <figcaption id="demo-refresh">Two tabs of one origin share one access token. The backend expires it; tab 1 scrolls back, and the backend refuses its fetches. One tab refreshes the token under the lock and the other adopts it: the backend counts one refresh, both tabs stay signed in, and tab 1 receives the history it asked for. Recorded headless with Playwright from the demo hub's vanilla reference client; the counters above the page are its mock backend's. The two tabs are two frames of one page, which share the SharedWorker, the Web Lock and localStorage as two tabs do.</figcaption>
</figure>

The reference clients use the same scheme, `updateAuth` inside the lock included, with a sign-in flow
around it
([`reference/shared/src/auth.ts`](https://github.com/anishbenji/tscache/blob/main/reference/shared/src/auth.ts)),
under a lock name of their own, `tscache-reference:auth-refresh`, which a logout there must pass as
`lockName`. Their refresh request is bounded with `AbortSignal.timeout`, as the React example's is.
They assume Web Locks, since they run on `localhost` or HTTPS, so they leave out the snippet's
`"locks" in navigator` fallback. Their storage-event adoption (`onTokensStored`, which lets a signed-out tab recover when
another tab stores tokens) calls `updateAuth` outside that lock with the tokens the event carried, so
an app that adds a logout to them must make that adoption re-read the stored tokens under the same
lock and call `updateAuth` inside it, or an event queued before the logout can install its tokens
after it.

## Why broadcast

The architecture compared three designs: tell only the tab whose read failed (other tabs stay silently
stale), broadcast to all (simple; the lock prevents a stampede), and a worker-elected handler that fails
over when its tab dies (cleanest, but election and failover are complex; on the roadmap). Version 1
broadcasts (§6.2 of the [architecture document](https://github.com/anishbenji/tscache/blob/main/docs/architecture.md)).
