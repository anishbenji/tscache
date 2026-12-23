# N3: `put` authority range

Row N3 of the decision table in `docs/architecture.md` §8 (N1–N8 user-confirmed 2026-06-11). The text below is that row, moved here unchanged in step 73. Decisions are locked (`AGENTS.md`); the architecture section lists every decision with a one-line summary.

## Resolution

`options.range` optional; **default = batch's own span `[t₀, tₙ]`** (safe, streaming-friendly). Explicit range (validated to contain all points) claims flank emptiness as confirmed real gaps. Orchestrated path passes the fetch's requested range automatically. Rejected: always-required range (ceremony)

## Amendment, 2026-12-23 (step 188)

**Without a range, a put does not claim a vast hole.** When 2^23 (8,388,608) or more slots in a row between two consecutive points of the batch have no point, they are left out of its coverage: 16 years of 1-minute bars, 97 days of 1-second bars. The reason for the default, that it is safe and claims nothing the points do not prove, does not hold for a batch with one bar stamped in microseconds among bars stamped in milliseconds. That batch confirmed the years 2025 to 57,900 as empty, so nothing between was fetched again, and persistence wrote an empty record for each of 897,337 pages at one minute; at one second, with 54 million pages, the process ran out of memory. What such a put leaves unclaimed is fetched once more when it is read, which is the safe direction (N13).

Rejected:

- **Reject the batch.** It would tell the caller about the bad bar, but a batch with a real hole of that size is valid today, and the engine cannot tell the two apart.
- **Store one record for a run of empty pages.** It would also cover a range that the caller names, but a record would no longer be valid on its own page (N55): a page that another writer removed or filled would be confirmed as empty by the run's record.
- **Do not store empty pages.** A weekend of 1-second bars is five of them, and each reload would fetch it again.
- **A limit in pages.** What a cache knows would depend on `segmentSlotCap`, which only tunes the layout.

An explicit range, and a fetch, still claim all they name. Taken by Claude under the standing grant of 2026-11-28.
