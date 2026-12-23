import { expect, it } from "vitest";
import {
  batch,
  engine,
  ID,
  NY,
  nyOffset,
  persisted,
  probe,
  span,
  utc,
} from "./calendar-contract-helpers";
import { fakeTime } from "./persist-harness";
import { requireCache } from "./persist-test-helpers";

// Implementer tests added after pre-review 1 and security lane 1 of step
// 129 (docs/reviews/step-129.md): each pins a behaviour that no test did.

fakeTime();

const daily = { unit: "day", zone: NY, at: "09:30" } as const;
const march6 = utc("2026-03-06T14:30Z");

// B4 (architecture §4.10.5 step 2): a calendar cache sets a stored
// watermark its grid rejects aside and keeps the record's pages.
it.each([
  { name: "beyond Date's range", watermark: 9_000_000_000_000_000 },
  { name: "past the outer bound", watermark: utc("+010000-01-03T00:00Z") },
  { name: "in slot kMax + 1", watermark: utc("+010000-01-02T00:00Z") },
  { name: "before the domain", watermark: utc("0000-06-01T00:00Z") },
  { name: "NaN", watermark: Number.NaN },
  { name: "Infinity", watermark: Number.POSITIVE_INFINITY },
])(
  "B4: a stored watermark $name is set aside, and the page is applied and kept",
  async ({ watermark }) => {
    const writer = engine(daily, { persist: true }, probe(nyOffset).context);
    const source = await persisted(writer);
    writer.put(ID, batch([march6], [7]));
    await source.flush();
    const stored = source.records();
    expect(stored.pages).toHaveLength(1);

    const target = engine(daily, { persist: true }, probe(nyOffset).context);
    const disk = await persisted(target, {
      ...stored,
      cache: { ...requireCache(stored), finalizedUntil: watermark },
    });
    // The page was applied: its point and its coverage are read back.
    expect(target.get(ID, span(march6))).toEqual({
      timestamps: new Float64Array([march6]),
      fields: { value: new Float64Array([7]) },
      coverage: [span(march6)],
      misses: [],
    });
    expect(target.snapshot(ID, span(march6))).not.toHaveProperty(
      "finalizedUntil",
    );
    // The rewrite keeps the page and drops the watermark: the records are
    // those the writer stored.
    await disk.flush();
    expect(disk.records()).toEqual(stored);
  },
);
