# N3: `put` authority range

Row N3 of the decision table in `docs/architecture.md` §8 (N1–N8 user-confirmed 2026-06-11). The text below is that row, moved here unchanged in step 73. Decisions are locked (`AGENTS.md`); the architecture section lists every decision with a one-line summary.

## Resolution

`options.range` optional; **default = batch's own span `[t₀, tₙ]`** (safe, streaming-friendly). Explicit range (validated to contain all points) claims flank emptiness as confirmed real gaps. Orchestrated path passes the fetch's requested range automatically. Rejected: always-required range (ceremony)

## Amendment, 2026-12-23 (step 188)

**Without a range, a put does not touch a vast hole.** 2^23 (8,388,608) or more slots in a row without a point, between two consecutive points of the batch, are not part of its span: 16 years of 1-minute bars, 97 days of 1-second bars, 2.3 hours at 1 ms. The put acts on the runs around such holes as if each had been put on its own, in one call: it covers and reports them, and leaves the hole as it was. Overlap warnings are not affected: they follow the consecutive points of the batch, as before (§4.3). The reason for the default, that it is safe and claims nothing the points do not prove, does not hold for a batch with one bar stamped in microseconds among bars stamped in milliseconds. That batch confirmed the years 2025 to 57,900 as empty, so nothing between was fetched again, and persistence wrote an empty record for each of 897,337 pages at one minute; at one second, with 54 million pages, the process ran out of memory. A real hole of that size is fetched once when it is read, which is the safe direction (N13).

The limit is a bound on the damage, not a check of the unit: a wrong timestamp whose hole is smaller is still confirmed. Seconds among milliseconds are caught at one minute, not at five; microseconds are caught up to an interval of about 2.4 days.

Rejected:

- **Leave the hole uncovered, but still report the whole span as written.** The first form of this step. A put drops what it reports as written from the evicted index (N104), so with a memory budget a view of an evicted page inside the hole no longer heard a later removal there.
- **Reject the batch.** It would tell the caller about the bad bar, but a batch with a real hole of that size is valid today, and the engine cannot tell the two apart.
- **Store one record for a run of empty pages.** It would also cover a range that the caller names, but a record would no longer be valid on its own page (N55): a page that another writer removed or filled would be confirmed as empty by the run's record.
- **Do not store empty pages.** A weekend of 1-second bars is five of them, and each reload would fetch it again.
- **A limit in pages.** What a cache knows would depend on `segmentSlotCap`, which only tunes the layout.

An explicit range, and a fetch, still claim all they name. Taken by Claude under the standing grant of 2026-11-28.
