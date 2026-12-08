# Persistence

A cache created with `persist: true` keeps its covered history in IndexedDB, so a reload or a new tab
starts from what earlier sessions fetched: history that never changes is fetched once per device instead
of once per session. It is off by default, set per cache, and structural: every tab must pass the same
value. The design is §4.10 of the
[architecture](https://github.com/anishbenji/tscache/blob/main/docs/architecture.md).

<<< @/snippets/persistence.ts#opt-in{ts}

## Where it acts

Only the **SharedWorker** hosting persists: every tab of the origin reaches one worker, whose engine is
then the only writer of the database. In the dedicated-worker and in-process hostings (a browser without
`SharedWorker`, a [fallback](/guides/workers), or a pinned `mode`), in Node and for an `Engine` used
directly, `persist: true` is accepted and does nothing, without an event. `client.mode === 'shared'` in a
browser with IndexedDB tells you that the cache persists.

::: warning A page that fell back persists nothing
A page whose SharedWorker failed (a browser without it, a script that did not load, a worker that did
not answer in time) runs a dedicated worker or in-process, and its caches stay in memory: a reload
fetches everything again. Nothing reports it except `client.mode`, which is then `'dedicated'` or
`'in-process'`, and the `modeFallback` events, which are emitted once, just after `createClient`
resolves, to the listeners attached by then. Check `client.mode` if persistence matters to you.
:::

## What is stored, and when

- The covered ranges below the finalized watermark, and the points inside them. The provisional tail
  ([Versions and watermarks](/concepts/freshness)) is never stored, so a reload fetches it again.
- Additions are written behind: about a second after the last change, and at most five seconds after the
  first. A live tail that only rewrites provisional points writes nothing.
- A removal (`invalidate`, `clear`, a watermark moved back, a version change) is written at once, and the
  call that made it answers once the removal is durable or, after the cache's persistence has stopped,
  once the persister releases it
  ([architecture §4.10.1](https://github.com/anishbenji/tscache/blob/main/docs/architecture.md#4101-public-surface-all-additive),
  What can outlive a removal, says what the disk can then hold). `clearAll()` tries to empty the disk and
  resolves once that clear has settled: use it to remove data from the disk. Either call takes at most
  about ten seconds on a failing disk, or about fifteen when it also waited for the persistence module to
  load.
- When the last tab closes, the worker writes what was still waiting. Where the browser supports it
  (Chromium), tscache creates the worker with `extendedLifetime`, which keeps it running about 30 seconds
  after its last tab so that write can land. Elsewhere the option is ignored, and a worker that ends
  first loses the additions still waiting, at most five seconds of them; the disk keeps the earlier state.
  A removal is different: its call waits for the disk as above ([Failures](#failures)).

## Loading

`cache()` of a persisted cache resolves once its records are loaded and applied, so the first `get`
through the handle sees them; on a stalled disk it waits at most five seconds. After a `clearAll`, every
SharedWorker that ran it, the caller's and each one it reached, loads nothing more for the rest of its
life ([Sensitive data and logout](#sensitive-data-and-logout)). A second tab opening the same cache
waits for the same load. A range the records do not cover, an evicted one included, reads as uncached
and is fetched; it never reads as a confirmed gap.

With a memory budget ([Memory](/guides/patterns#memory)), a page the worker evicts leaves the disk too:
its record is deleted by its cache's next successful write-behind flush while the cache still persists.
If persistence stops first ([Failures](#failures), `'superseded'` included) or the worker ends first, the
record can stay in the database, and a later session can load that page. Two workers of one generation (pages
passing two fetcher strings,
[One SharedWorker per generation](/guides/workers#one-sharedworker-per-generation)) both write it, so it
can hold the pages of both until a full rewrite by one deletes the other's. Flushes are per cache, so
another cache's flush can succeed first. Once that flush has succeeded, an evicted range reads as never
fetched, in this session and the next. A load larger than the budget keeps only
its newest pages. Ranges that are covered but hold no bar (confirmed gaps) cost no memory, are never
evicted and keep their small records. Records written under another structure or another `version` are
not loaded, and the cache writes its own over them.

A cache with a [calendar interval](/concepts/grid#calendar-intervals) in a zone checks its stored
pages as it checks a server's snapshot ([Server rendering](/guides/ssr#calendar-caches)): after a
browser update that changed the zone's rules, a page whose range or coverage ends now fall in other
slots is skipped and fetched again. The five seconds bound the disk read; applying the records comes
after it, and its work is bounded: for a very fragmented calendar cache only the newest pages are
applied (UTC has no such bound). It is reached at about 7,280 stored pages of one coverage range and one block
of bars each, or, for example, at about 10,900 ranges with a block each in shared pages; ranges that share a block or hold no bar can
approach 14,500. The older pages are not kept for a later load: the load is followed by a full rewrite
of the cache's records, which deletes the skipped pages from IndexedDB when it succeeds (they can stay on disk if persistence
stops before it commits: the worker closes or is superseded, or a write fails). Their ranges are fetched again when they are read.

## Failures

A persistence failure never rejects a call. The cache stops persisting and goes on in memory, and every
tab hears `persistStopped` with `reason` `'quota-exceeded'` (the origin's storage quota is full: the cache
stops at the first refused write, without retrying, with the `QuotaExceededError`), `'unavailable'` (the
database cannot be opened, or a write or the load did not finish in time) or `'error'` (a write or the load
failed, with the error). A write that fails for a reason other than quota is retried while a
retry fits inside about five seconds of the write being due, and the cache goes on persisting when a
retry succeeds. A write that is refused for quota, or that still fails after those five seconds, stops
the cache. A load whose read fails or does not finish in time stops the cache too, and a database that
cannot be opened, or a persistence module that does not load, stops every persisted cache of the worker.
After the browser closes the database connection, a later load or write stops its cache with `'error'`.
A call that removes coverage from one cache (`invalidate`, `clear`, a watermark moved back, a version
change) answers once the removal is durable or, after the cache's persistence has stopped, once the
persister releases it, at most about ten seconds, or fifteen when it also waits for the persistence
module to load; `clearAll()` answers once its own clear has settled
([Sensitive data and logout](#sensitive-data-and-logout)). What the disk holds when
such a call resolves after a stop, and what a later session can load, is set out in
[architecture §4.10.1](https://github.com/anishbenji/tscache/blob/main/docs/architecture.md#4101-public-surface-all-additive),
What can outlive a removal. A stop while `cache()` loads is emitted before the handle exists, so listen
on the client:

<<< @/snippets/persistence.ts#stopped{ts}

A fourth reason, `'superseded'`, is not a failure: a newer deploy's worker is running in the origin and
owns the records now ([Stale scripts after a deploy](/guides/workers#older-tabs-are-told-superseded)).
The older worker stops writing, for every persisted cache at once, and deletes nothing of its own
accord; a cache it opens later loads nothing. Its `invalidate`, `clear` and other removals still try to
delete the stored pages they withdraw, and their calls answer as above, in at most about five seconds,
or about ten for a cache still waiting for the persistence module to load, since the removal first waits
for that import or its five-second timeout;
the newer worker may fetch a little more again, since a removal deletes whole stored pages.
The withdrawn range can remain, or come back: while the newer worker's own memory holds that range, its
next write of those pages puts them back, and a later load can serve them until the newer worker removes
them too. Make a removal that must leave the disk in a current tab, or use `clearAll()`. If the older
worker could not load its persistence code at all, its removals delete nothing.
`clearAll()` still tries to empty the disk and resolves once that clear has settled. A deletion still waiting when the worker is superseded, for a cache that stopped earlier for
one of the reasons above, does not run, and those records can remain too. The older worker's tabs keep
working from memory until they are reloaded.

## Versions across sessions

A stored range is served in every later session without asking the backend, so a restatement the backend
does not announce lasts across reloads too. Set `version` when the dataset has one: records of another
version are never loaded. Without one, `invalidate` or `clear` on your own clock removes stored ranges as
well ([Expiry and other patterns](/guides/patterns)).

## Keeping the storage

Browsers evict best-effort storage under pressure, an origin at a time; an evicted range is fetched again.
To keep the cache, ask for persistent storage from the page. tscache never asks, since some browsers prompt
the user:

<<< @/snippets/persistence.ts#storage{ts}

## Sensitive data and logout

Stored records are readable by every script of the origin and outlive the session. Keep per-user or
sensitive caches in memory; that is why `persist` is per cache. A logout replaces the context with
`updateAuth`, since the context in place is what the next fetch sends, and then calls `clearAll()`,
which empties every cache and the database. In this order, once the switch succeeds, no fetch the calling
tab's worker or engine issues after the clear carries a credential the earlier session's fetcher
context held, and the clear drops
the responses of fetches issued before it ([Credentials and refresh](/guides/auth)), until the earlier
session's credential is installed again. A credential sent outside the context, such as a session
cookie, needs one more step, below.
Two hazards can bring the earlier credential back after a logout: a tab that read the stored token
before the logout brings it back when it connects afterwards, and a refresh in progress brings it back
when it finishes, since it saves its new tokens and passes them to `updateAuth`. Run the three steps
(remove the stored credential, `updateAuth`, `clearAll`) under the Web Lock the
[refresh snippet](/guides/auth#refreshing-once-across-tabs) takes. For a refresh in a tab that shares
the logging-out tab's worker, the lock orders the two: that refresh finishes first and the logout
overwrites what it installed, and one queued behind the logout finds no refresh token and ends the
session through `onSessionLost`:

<<< @/snippets/persistence.ts#logout{ts}

The lock orders them only when both take the same one: pass `logout` the `lockName` the refresh is
given (both default to `tscache-auth-refresh`). It orders them only because the refresh calls
`updateAuth` before it releases the lock, as the refresh snippet does: a refresh that switches after
releasing it can switch after the logout and bring the earlier session back. Web Locks exist only in
secure contexts (HTTPS, and `localhost`), and the refresh snippet needs them: without them it
refreshes nothing and reports the session lost through `onSessionLost`, and the logout snippet runs
the same steps unlocked. It runs them unlocked too when the lock request is refused before the steps
begin (an opaque origin, a document no longer fully active); a refresh in progress in another tab can
then still bring the earlier session back.

A logout acts on one worker. Its switch reaches the calling tab's worker, or in-process its engine, and
no other: another worker keeps its context until one of its own tabs replaces it, since the `clearAll`
relay empties a worker's caches but leaves its context in place. A tab that connects with another
account's credential, or an `updateAuth` with it, switches the context but drops nothing: what the
earlier account fetched stays cached and is served, and a fetch issued under the earlier credential is
still applied after the switch. So an application that switches accounts in one browser profile without
relying on coordination between its tabs should scope its cache IDs by user or session, for example
with the user's ID in every cache ID (`u/${userId}/candles/ACME/1m`), and bind each fetch to that same
user: either the backend authorises the user the request names, or, with a token credential, the
fetcher refuses a request whose `cacheId` names a user other than its context's, by throwing instead of
fetching. With a session cookie only the backend can check, since the browser, not the fetcher,
attaches the cookie. Without that binding, a worker still holding the earlier account's credential
fetches the earlier account's data into the new account's cache. Scoping isolates reads between
accounts by construction, but it does not delete the earlier account's records, in memory or on disk:
the logout's `clearAll()` does that, and a tab still holding the earlier session can fetch them again
afterwards. A reload does not take the place of the logout or of scoping: it resets only the page, and
a SharedWorker keeps its context and memory while other tabs hold it.

A step that rejects must not hold up the clear, hence the `finally`. A removal that rejects skips the
switch and leaves the stored credential for a tab or a refresh to read again; a fetcher `updateAuth`
hook that rejects leaves the earlier context in place. Either way the logout has not finished: the next
fetch still sends the earlier credential, and its response is stored again after the clear. So treat a rejected removal or switch as a failed logout: retry it until the removal and the
switch both succeed, then call `clearAll()` again (calling `logout` again does all three), before a new
session starts. Closing every tab does not take its place, since persisted records and a worker kept
running after its last tab can remain ([What is stored, and when](#what-is-stored-and-when)). A hook
must accept the signed-out context.

A logout waits for the lock and then for the auth updates queued before its own, and tscache bounds
neither wait. A refresh in progress in any tab holds the lock until it finishes, so the refresh's
`load`, `refresh` and `save` must each be bounded, for example with `AbortSignal.timeout` on a request
they make, as the React example's `refreshTokens` does. A fetcher `updateAuth` hook that never settles
holds up the logout too, since the switch waits for it, so bound the hook's own work, with a timeout on
any request it makes. The logout's own `removeStoredCredential` runs under the same lock, so keep it
local: it removes the credential this browser stores and sends nothing over the network. An
asynchronous removal, such as one from IndexedDB, must also settle within a bound, or it holds up the
logout, its `clearAll` and the refreshes of other tabs. Send any sign-out request to your server after
`logout` resolves, outside the lock: a removal that waited for one would reject on every attempt while
the network is down, skip `updateAuth(undefined)` each time, and leave the earlier session's context
for the next fetch.

`updateAuth(undefined)` revokes nothing the browser or the fetcher sends outside the context, such as
a session cookie. Views that read again after the clear, as the integrations' subscribed views do,
then fetch with that cookie until the server revokes the session, and their responses are stored
again, on disk too for a `persist: true` cache. A `get` already in flight at the clear does the same
even when no view reads again: one that was waiting for a fetch when the clear ran asks once more for
what is missing ([Versions and watermarks](/concepts/freshness#the-dataset-version)), with the
cookie. So with a cookie session, always call `clearAll()` again once the sign-out request has
succeeded (the server confirmed the session is revoked): that clear drops the responses of fetches
issued before it, and a fetch after it no longer carries a session the server accepts. Stopping those
reads before the logout only avoids fetching in between; it does not replace the second clear. That
clear reaches the calling tab's worker or engine and, through the relay below, the SharedWorkers that
take part in the workers' channel, but not another tab's dedicated worker or in-process engine, which
keeps what its own reads fetched with the cookie. So the second clear must run in every tab whose
worker or engine the relay does not reach: in practice, every tab calls `clearAll()` again once it
learns the sign-out request succeeded, and keeps its reads stopped until then. A sign-out that fails
is a failed logout: stop those reads (or keep them stopped), retry it, then call `clearAll()` again.

`updateAuth` reaches the calling client's worker, or in-process its engine, and no other: a tab served
by another worker, or by an engine of its own, replaces its own context at its logout.

From 0.3.0 `clearAll` reaches every SharedWorker of 0.3.0 or later in the origin that takes part in the
workers' channel (see the [workers guide](/guides/workers#what-takes-no-part)), an older deploy's that
other tabs still use included: each clears its memory and the disk too, so none of them writes the data
back. The promise resolves when the calling worker's own clear is done and does not wait for the others.
A worker of tscache 0.1.0 or 0.2.0 is not reached and writes back what it still holds; a worker the
browser has suspended (for example, one whose only tabs sit in the back-forward cache) is also excluded
from `BroadcastChannel` delivery while suspended and keeps its memory if kept alive until its next
`clearAll`. If a `clearAll` cannot empty the disk within five seconds, every persisted cache stops, and
that worker persists nothing more until it ends. When the logout comes while the worker's persistence
module is still loading, as on the worker's first use of persistence or soon after a first `cache()`,
the call waits for that loading first, so it can take up to ten seconds. When the module failed to
load, `clearAll` still tries once to empty the database, and its call waits at most five seconds for
it. When a `clearAll` answers without having emptied the database, records may still be on disk, and a
later worker can load them
([architecture §4.10.1](https://github.com/anishbenji/tscache/blob/main/docs/architecture.md#4101-public-surface-all-additive),
What can outlive a removal).

After a `clearAll`, every SharedWorker that ran it, the caller's and each one it reached, loads nothing
more from the database for the rest of its life: a persisted cache it first opens afterwards starts
empty (the open rule is in §4.10.6 of the
[architecture](https://github.com/anishbenji/tscache/blob/main/docs/architecture.md#4106-the-persister-open-the-writer-write-behind-and-flush-n46-n49-n50-n54-n58-n59-n61),
under Open; see [Coverage and reads](/concepts/coverage) for when a read fetches). So no worker that has
cleared can serve back pre-logout records that a slower worker wrote late. A worker started later loads
as usual.

A client hosted in a dedicated worker or in-process persists nothing, but its `clearAll` empties the
database too, so a logout from any page removes what a SharedWorker session stored, within the limits
above. It loads the clearing code only then, and creates no database where there is none, except in a
browser without `indexedDB.databases()` (Firefox before 126), where it cannot tell and leaves an empty
database behind. From 0.3.0 its `clearAll` reaches the SharedWorkers of 0.3.0 or later that other tabs
still use as well, which clear their memory and so write nothing back. When the clear fails (IndexedDB
unavailable, or refusing the clear for five seconds), the call still resolves, nothing else changes,
and the next `clearAll` tries again.
