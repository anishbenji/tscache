// Runs the site's code examples against the examples' mock backend and
// checks what they produce (`bun run docs:run`, after `bun run build`).
// `docs:check` only type-checks them; this catches what compiles but does
// not work: a server fetch with no origin to resolve against (step 29
// R2-1), a listener for an event the backend never sends (R3-1). Every
// snippet runs here, except those in SKIPPED, each with its reason; a
// snippet in neither list fails the check.
//
// Bun is not a browser, so the page's environment is stood in for by
// shims (installShims): the bundler's `?worker&url` and `?fetcher`
// imports, a page origin for relative URLs, an EventSource, Web Locks,
// and no workers, so every client falls back to in-process, as the chain
// does where workers are missing.

import { readdirSync } from "node:fs";
import { inspect } from "node:util";
import {
  type Dtype,
  decodeSnapshot,
  type EncodedSnapshot,
  type GetResult,
  type TscacheClient,
} from "@anishbenji/tscache";
import type { FetchRequest } from "@anishbenji/tscache/fetcher";
import { createBackend } from "@examples/mock-backend/backend";
import {
  COLUMNS_TYPE,
  ColumnsError,
  decodeColumns,
  encodeColumns,
} from "@examples/mock-backend/columns";

const SNIPPETS = new URL("../snippets/", import.meta.url);
const FETCHER = new URL("fetcher.ts", SNIPPETS).href;
const MINUTE = 60_000;

/** Snippets that cannot run here, and why. */
const SKIPPED: Record<string, string> = {
  "env.d.ts": "type declarations only",
};

function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** Every column of a result has one value per timestamp. */
function checkColumns(result: GetResult, fields: readonly string[]): void {
  check(
    Object.keys(result.fields).sort().join() === [...fields].sort().join(),
    `fields ${Object.keys(result.fields).join()}`,
  );
  for (const values of Object.values(result.fields)) {
    check(values.length === result.timestamps.length, "column lengths differ");
  }
}

/** Nothing failed to fetch: every miss is uncached (the provisional tail). */
function checkFetched(result: GetResult): void {
  const failed = result.misses.filter((miss) => miss.reason !== "uncached");
  check(failed.length === 0, `misses ${JSON.stringify(failed)}`);
}

/** `run`'s result, with NODE_ENV "development" while it runs. */
async function developing<T>(run: () => Promise<T>): Promise<T> {
  const mode = process.env.NODE_ENV;
  process.env.NODE_ENV = "development";
  try {
    return await run();
  } finally {
    if (mode === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = mode;
  }
}

/** Resolves when `arm` calls its callback; rejects after `ms`. */
function within(
  ms: number,
  what: string,
  arm: (done: () => void) => () => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let stop = () => {};
    const timer = setTimeout(() => {
      stop();
      reject(new Error(`${what} within ${ms} ms`));
    }, ms);
    stop = arm(() => {
      clearTimeout(timer);
      stop();
      resolve();
    });
  });
}

const backend = createBackend({ latencyMs: 0, pushMs: 200 });
/**
 * Series whose JSON page holds a null, as a JSON backend sends for a missing
 * value: the fetcher snippet must hand it to the cache as NaN in a float
 * field (`close`), and fail the response for an integer field (`volume`, a
 * u32), where N68 rejects both null and NaN.
 */
const NULLS_SERIES = "test/nulls";
const INTEGER_NULLS_SERIES = "test/integer-nulls";
const nullPages: Record<string, unknown> = {
  [NULLS_SERIES]: {
    timestamps: [0, MINUTE],
    fields: { close: [1.5, null] },
    meta: { version: "1", finalizedUntil: 2 * MINUTE },
  },
  [INTEGER_NULLS_SERIES]: {
    timestamps: [0, MINUTE],
    fields: { volume: [7, null] },
    meta: { version: "1", finalizedUntil: 2 * MINUTE },
  },
};
const server = Bun.serve({
  port: 0,
  fetch: async (request) => {
    const series = new URL(request.url).pathname.replace("/api/series/", "");
    const page = nullPages[series];
    if (page !== undefined) return Response.json(page);
    return (
      (await backend(request)) ?? new Response("not found", { status: 404 })
    );
  },
});
const origin = server.url.origin;

/**
 * An EventSource as the spec dispatches: a message with an `event:` field
 * goes to listeners of that type only, and `onmessage` hears only events
 * without one. No reconnection: the check ends its streams itself.
 */
class TestEventSource extends EventTarget {
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  readonly #abort = new AbortController();

  constructor(url: string | URL) {
    super();
    this.#read(new URL(url, origin)).catch(() => {});
  }

  close(): void {
    this.#abort.abort();
  }

  async #read(url: URL): Promise<void> {
    const response = await fetch(url, { signal: this.#abort.signal });
    if (response.body === null) return;
    const reader = response.body
      .pipeThrough(new TextDecoderStream())
      .getReader();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += value;
      for (
        let end = buffer.indexOf("\n\n");
        end >= 0;
        end = buffer.indexOf("\n\n")
      ) {
        this.#dispatch(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
      }
    }
  }

  #dispatch(block: string): void {
    let type = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) type = line.slice(6).trim();
      else if (line.startsWith("data:")) {
        data.push(line.slice(5).replace(/^ /, ""));
      }
    }
    if (data.length === 0) return;
    const event = new MessageEvent(type, { data: data.join("\n") });
    if (type === "message") this.onmessage?.(event);
    this.dispatchEvent(event);
  }
}

/** A lock as a granted request's callback receives it. */
interface TestLock {
  name: string;
}

/**
 * A stand-in for `navigator.locks`: exclusive locks only, granted in request
 * order, and the `ifAvailable` option, whose callback receives null while
 * the name is held or awaited.
 */
class TestLocks {
  /** The requests that wait for their lock, by name; probes are not listed. */
  readonly requested: string[] = [];
  readonly #tails = new Map<string, Promise<unknown>>();
  /** Requests per name that hold the lock or wait for it. */
  readonly #live = new Map<string, number>();

  request<T>(name: string, callback: () => T | Promise<T>): Promise<T>;
  request<T>(
    name: string,
    options: { ifAvailable: true },
    callback: (lock: TestLock | null) => T | Promise<T>,
  ): Promise<T>;
  request<T>(
    name: string,
    ...args:
      | [() => T | Promise<T>]
      | [{ ifAvailable: true }, (lock: TestLock | null) => T | Promise<T>]
  ): Promise<T> {
    if (args.length === 1) {
      this.requested.push(name);
      return this.#exclusive(name, args[0]);
    }
    const callback = args[1];
    if ((this.#live.get(name) ?? 0) > 0) {
      return Promise.resolve().then(() => callback(null));
    }
    return this.#exclusive(name, () => callback({ name }));
  }

  #exclusive<T>(name: string, callback: () => T | Promise<T>): Promise<T> {
    this.#live.set(name, (this.#live.get(name) ?? 0) + 1);
    // The lock is released as the callback settles, before its caller
    // resumes.
    const hold = async () => {
      try {
        return await callback();
      } finally {
        this.#live.set(name, (this.#live.get(name) ?? 1) - 1);
      }
    };
    const result = (this.#tails.get(name) ?? Promise.resolve()).then(
      hold,
      hold,
    );
    this.#tails.set(
      name,
      result.then(
        () => undefined,
        () => undefined,
      ),
    );
    return result;
  }
}

function installShims(): void {
  // What a bundler gives these imports: a worker URL nothing will load
  // (there are no workers below), and the fetcher module's file URL.
  Bun.plugin({
    name: "docs-snippet-imports",
    setup(build) {
      // Bun resolves the file and keeps the query on its path.
      build.onLoad({ filter: /\?(worker&url|fetcher)$/ }, (args) => ({
        contents: `export default ${JSON.stringify(args.path.endsWith("?fetcher") ? FETCHER : "/worker.js")};`,
        loader: "js",
      }));
    },
  });
  const page = globalThis as Record<string, unknown>;
  // No SharedWorker, no Worker: the chain steps down to in-process.
  for (const name of ["SharedWorker", "Worker"]) {
    Object.defineProperty(page, name, { value: undefined, configurable: true });
  }
  // The page's origin is the backend's, as with the examples' dev server.
  const realFetch = globalThis.fetch;
  const pageFetch = (input: RequestInfo | URL, init?: RequestInit) =>
    realFetch(
      typeof input === "string" && input.startsWith("/")
        ? new URL(input, origin)
        : input,
      init,
    );
  globalThis.fetch = Object.assign(pageFetch, realFetch);
  page.EventSource = TestEventSource;
  // Web Locks, one holder at a time per name, in request order: the logout
  // snippet takes the lock the refresh snippet takes.
  Object.defineProperty(navigator, "locks", {
    value: new TestLocks(),
    configurable: true,
  });
}

/** The last six hours, ending on the bar forming now. */
const now = Math.floor(Date.now() / MINUTE) * MINUTE;
const sixHours = { start: now - 6 * 60 * MINUTE, end: now };
const CANDLE_FIELDS = ["open", "high", "low", "close", "volume"];
const CANDLES = {
  open: "f64",
  high: "f64",
  low: "f64",
  close: "f64",
  volume: "u32",
} as const;
const load = (file: string) => import(new URL(file, SNIPPETS).href);

/** Each run gets what its snippets logged, in order. */
type Run = (logs: unknown[][]) => Promise<void>;

/**
 * What each field accepts, as site/concepts/grid.md ("Batches") documents it
 * (N68), against an in-process engine: when the engine's rules change, this
 * fails until the page says what they are. Each case puts one value into one
 * field (the others get 0) and expects either the stored number or a
 * rejection with `PutError` `'field-mismatch'`.
 */
async function checkConversions(): Promise<void> {
  const { createClient } = await import("@anishbenji/tscache");
  const client = await createClient({ mode: "in-process" });
  const fields = {
    float: "f64",
    single: "f32",
    int: "i32",
    byte: "u8",
  } as const;
  const cache = await client.cache({
    id: "test/conversions",
    interval: MINUTE,
    fields,
  });
  const rejected = "rejected";
  const nonNumbers: [unknown, typeof rejected][] = [
    [null, rejected],
    [undefined, rejected],
    ["1", rejected],
  ];
  const documented: Record<
    keyof typeof fields,
    [unknown, number | typeof rejected][]
  > = {
    float: [
      ...nonNumbers,
      [Number.NaN, Number.NaN],
      [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
      [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY],
      [1.5, 1.5],
    ],
    single: [
      ...nonNumbers,
      [Number.NaN, Number.NaN],
      [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
      [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY],
      [1e40, Number.POSITIVE_INFINITY],
    ],
    int: [...nonNumbers, [Number.NaN, rejected], [1.5, rejected], [2, 2]],
    byte: [
      ...nonNumbers,
      [Number.NaN, rejected],
      [300, rejected],
      [-1, rejected],
      [1.5, rejected],
    ],
  };
  let t = 0;
  for (const [name, cases] of Object.entries(documented)) {
    for (const [value, expected] of cases) {
      t += MINUTE;
      const columns = Object.fromEntries(
        Object.keys(fields).map((f) => [f, [f === name ? value : 0]]),
      ) as unknown as Record<string, number[]>;
      let outcome: number | string;
      try {
        await cache.put({ timestamps: [t], fields: columns });
        const read: GetResult = await cache.get(
          { start: t, end: t },
          { cacheOnly: true },
        );
        outcome = read.fields[name]?.[0] ?? "missing";
      } catch (error) {
        const { name: kind, code } = error as {
          name?: unknown;
          code?: unknown;
        };
        outcome =
          kind === "PutError" && code === "field-mismatch"
            ? rejected
            : `${String(kind)} ${String(code)}`;
      }
      check(
        Object.is(outcome, expected),
        `${name} given ${String(value)}: ${String(outcome)}, the docs say ${String(expected)}`,
      );
    }
  }
  await client.dispose();
}

const RUNS: Record<string, Run> = {
  async "fetcher.ts"() {
    const { default: fetcher } = await import(FETCHER);
    // Five days of one-minute bars: more than one page of the backend's.
    const request: FetchRequest = {
      cacheId: "crypto/BTC",
      range: { start: now - 5 * 24 * 60 * MINUTE, end: now - 60 * MINUTE },
      interval: MINUTE,
      alignmentOffset: 0,
      context: { origin },
    };
    const response = await fetcher.fetch(request);
    check(
      response.timestamps.length > 5000,
      `${response.timestamps.length} points, expected several pages`,
    );
    for (const name of CANDLE_FIELDS) {
      check(
        response.fields[name]?.length === response.timestamps.length,
        `field ${name}`,
      );
    }
    check(typeof response.meta?.version === "string", "no version");
    check(typeof response.meta?.finalizedUntil === "number", "no watermark");
    // A JSON null, a missing value, comes back as NaN (site/guides/fetcher.md).
    const nulls = await fetcher.fetch({
      ...request,
      cacheId: NULLS_SERIES,
      range: { start: 0, end: MINUTE },
    });
    const close = nulls.fields.close as number[];
    check(
      close.length === 2 && close[0] === 1.5 && Number.isNaN(close[1]),
      `null mapped to ${JSON.stringify(close)}`,
    );
    // In an integer field the fetcher fails the response instead.
    let refused: unknown;
    try {
      await fetcher.fetch({
        ...request,
        cacheId: INTEGER_NULLS_SERIES,
        range: { start: 0, end: MINUTE },
      });
    } catch (error) {
      refused = error;
    }
    check(
      refused instanceof Error && refused.message.includes("volume"),
      `an integer field's null gave ${String(refused)}`,
    );
  },
  async "fetcher-columns.ts"() {
    const { default: json } = await import(FETCHER);
    const { default: columns } = await load("fetcher-columns.ts");
    // Several pages, joined, hold what the JSON fetcher reads.
    const request: FetchRequest = {
      cacheId: "crypto/BTC",
      range: { start: now - 5 * 24 * 60 * MINUTE, end: now - 60 * MINUTE },
      interval: MINUTE,
      alignmentOffset: 0,
      context: { origin },
    };
    const [binary, text] = await Promise.all([
      columns.fetch(request),
      json.fetch(request),
    ]);
    check(binary.timestamps instanceof Float64Array, "timestamps not typed");
    check(
      binary.fields.volume instanceof Uint32Array,
      "volume not a u32 column",
    );
    check(
      binary.timestamps.length > 5000 &&
        binary.timestamps.join() === text.timestamps.join(),
      "the timestamps differ from the JSON fetcher's",
    );
    for (const name of CANDLE_FIELDS) {
      check(
        Array.from(binary.fields[name] as ArrayLike<number>).join() ===
          (text.fields[name] as number[]).join(),
        `field ${name} differs from the JSON fetcher's`,
      );
    }
    // The watermark follows the clock, which may tick between the two.
    check(binary.meta?.version === text.meta?.version, "the versions differ");
    check(typeof binary.meta?.finalizedUntil === "number", "no watermark");
    // One page: its columns are views over the one body fetched.
    const hour = await columns.fetch({
      ...request,
      range: { start: now - 2 * 60 * MINUTE, end: now - 60 * MINUTE },
    });
    const buffers = new Set(
      [hour.timestamps, ...Object.values(hour.fields)].map(
        (view) => (view as Float64Array).buffer,
      ),
    );
    check(buffers.size === 1, `one page decoded into ${buffers.size} buffers`);
    // The join's rule table (columns.ts), against the guide's fetcher with
    // the pages served in hand: mixed dtypes and mixed formats widen to
    // float64 and keep every value (a u16 300 never reads 44: step 42 R1-1;
    // a range answered partly as JSON still joins: R3-1), and names built to
    // collide in a delimited signature are refused (R2-1).
    type Column = [string, Dtype, number];
    /** A page as a columns body, or as JSON when `json` is set. */
    const serve = (columns: Column[], t: number, json: boolean) => {
      const meta = { version: "v1", finalizedUntil: now };
      const members = t === now ? { meta } : { meta, next: now };
      const fields = Object.fromEntries(columns.map(([n, , v]) => [n, [v]]));
      return json
        ? Response.json({ timestamps: [t], fields, ...members })
        : new Response(
            encodeColumns(
              {
                timestamps: [t],
                fields,
                dtypes: Object.fromEntries(columns.map(([n, d]) => [n, d])),
              },
              members,
            ),
            { headers: { "content-type": COLUMNS_TYPE } },
          );
    };
    const odd = "a:u8\u0000a";
    /** What, both pages (columns, JSON?), and the volume or error expected. */
    const cases: [
      string,
      [Column[], boolean],
      [Column[], boolean],
      number[] | "refused",
    ][] = [
      [
        "u8 then u16",
        [[["v", "u8", 1]], false],
        [[["v", "u16", 300]], false],
        [1, 300],
      ],
      [
        "columns then JSON",
        [[["v", "u8", 1]], false],
        [[["v", "f64", 300.5]], true],
        [1, 300.5],
      ],
      [
        "JSON then columns",
        [[["v", "f64", 300.5]], true],
        [[["v", "u8", 1]], false],
        [300.5, 1],
      ],
      [
        "colliding names",
        [
          [
            ["a", "u8", 1],
            [odd, "u16", 2],
          ],
          false,
        ],
        [
          [
            [odd, "u8", 3],
            ["a", "u16", 300],
          ],
          false,
        ],
        "refused",
      ],
    ];
    const pageFetch = globalThis.fetch;
    try {
      for (const [
        what,
        [first, firstJson],
        [second, secondJson],
        expected,
      ] of cases) {
        const pages = [
          serve(first, now - MINUTE, firstJson),
          serve(second, now, secondJson),
        ];
        globalThis.fetch = Object.assign(async () => pages.shift(), pageFetch);
        const got = await columns
          .fetch({ ...request, range: { start: now - MINUTE, end: now } })
          .then(
            (response: { fields: Record<string, ArrayLike<number>> }) =>
              response.fields,
            (error: unknown) => error,
          );
        if (expected === "refused") {
          check(
            got instanceof ColumnsError,
            `pages of ${what} gave ${String(got)}, not a ColumnsError`,
          );
          continue;
        }
        const volume = (got as Record<string, ArrayLike<number>>).v;
        check(
          volume instanceof Float64Array &&
            Array.from(volume).join() === expected.join(),
          `pages of ${what} gave ${got instanceof Error ? got.message : Array.from(volume ?? []).join()}, not Float64Array ${expected.join()}`,
        );
      }
    } finally {
      globalThis.fetch = pageFetch;
    }
    // Under Bun as under Node (Vitest): a Buffer at an unaligned offset of
    // its pool decodes, from a copy (R2-2).
    const bytes = encodeColumns({
      timestamps: [now],
      fields: { close: [1.5] },
      dtypes: { close: "f64" },
    });
    const pool = Buffer.alloc(bytes.byteLength + 3);
    pool.set(bytes, 3);
    const fromBuffer = decodeColumns(pool.subarray(3));
    check(
      fromBuffer.timestamps[0] === now && fromBuffer.fields.close?.[0] === 1.5,
      "an unaligned Buffer did not decode",
    );
  },
  async "getting-started.ts"() {
    const { result } = await load("getting-started.ts");
    check(result.coverage.length > 0, "nothing covered");
    checkFetched(result);
    checkColumns(result, CANDLE_FIELDS);
  },
  async "client.ts"(logs) {
    // Its authInvalid listener is stopped before any read, so it never
    // hears a refusal here: keep it as on() registers it, to call it below.
    const { createClient } = await import("@anishbenji/tscache");
    const probe = await createClient({ mode: "in-process" });
    await probe.dispose();
    const client = Object.getPrototypeOf(probe) as TscacheClient;
    type Listener = (payload: unknown) => void;
    type On = (this: TscacheClient, event: string, fn: Listener) => () => void;
    const on = client.on;
    const listeners: Listener[] = [];
    const recording: On = function (event, fn) {
      if (event === "authInvalid") listeners.push(fn);
      return (on as unknown as On).call(this, event, fn);
    };
    client.on = recording as unknown as TscacheClient["on"];
    try {
      await load("client.ts");
    } finally {
      client.on = on;
    }
    // Its modeFallback listener reports each step down to in-process; the
    // client delivers those steps on a timer after createClient resolves.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const steps = logs.filter((line) => String(line[0]).startsWith("tscache:"));
    check(
      steps.length === 2 && String(steps[1]?.[0]).endsWith("using in-process"),
      `logged ${JSON.stringify(logs)}`,
    );
    // The listener logs a refusal without its context, which holds the
    // credential (step 142, R7-3 and R8-4).
    const secret = "sentinel-secret-token-r8";
    const before = logs.length;
    check(listeners.length === 1, `${listeners.length} authInvalid listeners`);
    listeners[0]?.({
      error: { name: "Error", message: "401" },
      context: { token: secret },
    });
    // Every depth, array item and string length: a credential nested deep
    // in what is logged still counts. Bun.inspect stops at 100 array items
    // and has no option to lift that, so node:util's inspect does the work.
    const said = inspect(logs.slice(before), {
      depth: Infinity,
      maxArrayLength: Infinity,
      maxStringLength: Infinity,
    });
    check(
      said.includes("credentials refused") && !said.includes(secret),
      `the authInvalid listener logged ${said}`,
    );
  },
  async "cache.ts"() {
    const { result } = await load("cache.ts");
    check(
      result.timestamps.length === 2,
      `${result.timestamps.length} points, expected the range put's 2`,
    );
    check(
      result.coverage.length === 1 && result.misses.length === 0,
      "the hour is not covered",
    );
    checkColumns(result, ["temperature", "errors"]);
  },
  async "errors.ts"(logs) {
    await load("errors.ts");
    // The ConfigError and the InvalidRangeError, each caught and logged.
    check(
      logs.filter((line) => line[0] === true).length === 2,
      `logged ${JSON.stringify(logs)}`,
    );
  },
  async "engine.ts"() {
    const { week, other } = await load("engine.ts");
    check(week.timestamps.length === 2, `${week.timestamps.length} points`);
    check(
      week.coverage.length === 1 && week.misses.length === 0,
      "the week is not covered",
    );
    const copied = other.get("daily", week.coverage[0]);
    check(
      copied.timestamps.length === 2,
      "the hydrated engine lacks the points",
    );
  },
  async "grid.ts"(logs) {
    const { forming, gauge, months, next, sessions, shown, week, weekly } =
      await load("grid.ts");
    const snapped = week.misses[0]?.range;
    check(
      snapped?.start === Date.UTC(2026, 9, 25, 14, 30) &&
        snapped.end === Date.UTC(2026, 9, 30, 14, 30),
      `snapped to ${JSON.stringify(snapped)}`,
    );
    // The calendar grid: the New York session opens of both seasons were
    // accepted, and a read returns them at those instants.
    const opens = [Date.UTC(2026, 2, 6, 14, 30), Date.UTC(2026, 2, 9, 13, 30)];
    const daily: GetResult = await sessions.get(
      { start: opens[0] as number, end: opens[1] as number },
      { cacheOnly: true },
    );
    check(
      daily.timestamps.join() === opens.join() &&
        daily.coverage.length === 1 &&
        daily.misses.length === 0,
      `daily bars at ${daily.timestamps.join()}`,
    );
    // The grid entry agrees with what the cache reads.
    check(
      shown.start === opens[0] &&
        shown.end === Date.UTC(2026, 2, 10, 13, 30) &&
        forming === opens[1] &&
        next === Date.UTC(2026, 2, 10, 13, 30),
      `the grid entry gave ${JSON.stringify({ shown, forming, next })}`,
    );
    const mondays: GetResult = await weekly.get(
      { start: Date.UTC(2026, 10, 1), end: Date.UTC(2026, 10, 15) },
      { cacheOnly: true },
    );
    check(
      mondays.timestamps.length === 2 &&
        [...mondays.timestamps].every((t) => new Date(t).getUTCDay() === 1),
      `weekly bars at ${mondays.timestamps.join()}`,
    );
    check(
      months.timestamps.join() ===
        [Date.UTC(2026, 8, 1), Date.UTC(2026, 9, 1)].join(),
      `monthly bars at ${months.timestamps.join()}`,
    );
    check(
      JSON.stringify(logs.at(-1)?.[0]) ===
        JSON.stringify([
          "2026-09-01T00:00:00.000Z",
          "2026-10-01T00:00:00.000Z",
        ]),
      `months logged as ${JSON.stringify(logs.at(-1))}`,
    );
    // The months of the request the cache holds nothing for are misses on
    // the calendar: January to August, and November to December.
    check(
      months.misses.length === 2 &&
        months.misses[0]?.range.start === Date.UTC(2026, 0, 1) &&
        months.misses[1]?.range.end === Date.UTC(2026, 11, 1),
      `monthly misses ${JSON.stringify(months.misses)}`,
    );
    const load1m: GetResult = await gauge.get(
      { start: Date.UTC(2026, 10, 10, 12), end: Date.UTC(2026, 10, 10, 12, 1) },
      { cacheOnly: true },
    );
    check(
      load1m.timestamps.join() ===
        [Date.UTC(2026, 10, 10, 12), Date.UTC(2026, 10, 10, 12, 1)].join() &&
        [...(load1m.fields.load ?? [])].join() === "0.5,0.25",
      `jittered samples stored as ${load1m.timestamps.join()} / ${[
        ...(load1m.fields.load ?? []),
      ].join()}`,
    );
    await checkConversions();
  },
  async "live.ts"() {
    const { cache, followStream, startPolling } = await load("live.ts");
    // The first streamed batch reaches the cache, then the stream closes.
    await within(5000, "no streamed bar reached the cache", (done) =>
      followStream(cache, done),
    );
    const pushed: GetResult = await cache.get(
      { start: now - MINUTE, end: now + MINUTE },
      { cacheOnly: true },
    );
    check(pushed.timestamps.length > 0, "the streamed bar is not in the cache");
    // One poll fetches the newest bars.
    await within(5000, "no poll answered", (done) =>
      startPolling(cache, done, 50),
    );
    const polled: GetResult = await cache.get(
      { start: now - 5 * MINUTE, end: now },
      { cacheOnly: true },
    );
    check(
      polled.timestamps.length >= 5,
      `the poll left ${polled.timestamps.length} bars`,
    );
  },
  async "patterns.ts"() {
    const { forgetYesterday, readWithRetry } = await load("patterns.ts");
    const { createClient } = await import("@anishbenji/tscache");
    const client = await createClient({
      mode: "in-process",
      fetcher: { module: FETCHER, context: { origin } },
    });
    const cache = await client.cache({
      id: "crypto/BTC",
      interval: MINUTE,
      fields: CANDLES,
    });
    const result: GetResult = await readWithRetry(cache, sixHours);
    check(result.timestamps.length > 300, `${result.timestamps.length} points`);
    checkFetched(result);
    await forgetYesterday(cache);
  },
  async "persistence.ts"(logs) {
    const { keepStorage, logout, openCandles, watchPersistence } =
      await load("persistence.ts");
    const { createClient } = await import("@anishbenji/tscache");
    // No workers here: the client is in-process, where persist does nothing.
    const client = await createClient({ mode: "in-process" });
    const unsubscribe = watchPersistence(client);
    const { cache, persisted } = await openCandles(client);
    check(!persisted, "an in-process client claims to persist");
    await cache.put({ timestamps: [0], fields: { close: [1], volume: [2] } });
    check(typeof (await keepStorage()) === "boolean", "no answer to persist()");
    const locks = navigator.locks as unknown as TestLocks;
    // The client as the logout sees it, recording its steps in order and,
    // at each, whether a request for the lock the logout should hold would
    // be granted (an ifAvailable probe).
    let steps: string[] = [];
    let lockName = "tscache-auth-refresh";
    let free: boolean[] = [];
    // The context each switch was given: a logout signs out, so it must pass
    // undefined, never the previous session's context.
    let contexts: unknown[] = [];
    const signedOut = () => {
      const given = contexts.map((context) =>
        context === undefined ? "undefined" : JSON.stringify(context),
      );
      check(
        contexts.length === 1 && contexts[0] === undefined,
        `the logout switched to ${given.join() || "nothing"}`,
      );
    };
    const step = async (name: string) => {
      steps.push(name);
      free.push(
        await locks.request(lockName, { ifAvailable: true }, (lock) => !!lock),
      );
    };
    // A step the runner holds open settles only when the runner releases it.
    const holds: { updateAuth?: Promise<void>; clearAll?: Promise<void> } = {};
    const recorded = {
      updateAuth: async (context: unknown) => {
        contexts.push(context);
        await step("updateAuth");
        await holds.updateAuth;
        return client.updateAuth(context);
      },
      clearAll: async () => {
        await step("clearAll");
        await holds.clearAll;
        return client.clearAll();
      },
    } as unknown as TscacheClient;
    const remove = () => step("remove");
    const allSteps = "remove,updateAuth,clearAll";
    // A refresh holds the lock: the logout waits for it, then holds the
    // lock itself through every step, so no refresh runs in between.
    let release = () => {};
    const refreshing = locks.request(
      lockName,
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const loggingOut = logout(recorded, remove);
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    check(
      steps.length === 0,
      `the logout ran ${steps.join()} during a refresh`,
    );
    release();
    await refreshing;
    await loggingOut;
    check(steps.join() === allSteps, `the logout ran ${steps.join()}`);
    signedOut();
    check(
      free.every((granted) => !granted),
      `the logout released its lock before a step: ${JSON.stringify(free)}`,
    );
    check(
      locks.requested.join() === "tscache-auth-refresh,tscache-auth-refresh",
      `the logout took the locks ${JSON.stringify(locks.requested)}`,
    );
    // The refresh's own lock name, when the app passes one.
    steps = [];
    contexts = [];
    free = [];
    lockName = "app-refresh";
    await logout(recorded, remove, { lockName });
    check(steps.join() === allSteps, `the logout ran ${steps.join()}`);
    signedOut();
    check(
      free.every((granted) => !granted),
      `the logout released its lock before a step: ${JSON.stringify(free)}`,
    );
    check(
      locks.requested.at(-1) === "app-refresh",
      `the logout took the locks ${JSON.stringify(locks.requested)}`,
    );
    // The logout holds the lock until each step has settled, not only while
    // it enters them: with the switch, then the clear, held open, the logout
    // stays pending and a second request for the lock stays queued. Every
    // stand-in settles on microtasks, so a macrotask turn lets anything that
    // is not held run to its end.
    const drained = () => new Promise<void>((resolve) => setImmediate(resolve));
    steps = [];
    contexts = [];
    free = [];
    lockName = "tscache-auth-refresh";
    let releaseSwitch = () => {};
    holds.updateAuth = new Promise<void>((resolve) => {
      releaseSwitch = resolve;
    });
    let releaseClear = () => {};
    holds.clearAll = new Promise<void>((resolve) => {
      releaseClear = resolve;
    });
    // How the logout settled, read through a function: a check() narrows a
    // variable it compares, which the callbacks below change later.
    let settledAs = "pending";
    const loggedOut = () => settledAs;
    const heldLogout = logout(recorded, remove).then(
      () => {
        settledAs = "resolved";
      },
      (error: unknown) => {
        settledAs = `rejected: ${String(error)}`;
      },
    );
    await drained();
    let competed = false;
    const competing = locks.request(lockName, () => {
      competed = true;
    });
    await drained();
    check(
      steps.join() === "remove,updateAuth",
      `with the switch held, the logout ran ${steps.join()}`,
    );
    check(
      loggedOut() === "pending",
      `with the switch held, the logout ${loggedOut()}`,
    );
    check(!competed, "a second lock request ran while the switch was held");
    releaseSwitch();
    await drained();
    check(
      steps.join() === allSteps,
      `with the clear held, the logout ran ${steps.join()}`,
    );
    check(
      loggedOut() === "pending",
      `with the clear held, the logout ${loggedOut()}`,
    );
    check(!competed, "a second lock request ran while the clear was held");
    releaseClear();
    await heldLogout;
    await competing;
    check(loggedOut() === "resolved", `the released logout ${loggedOut()}`);
    signedOut();
    check(competed, "the second lock request never ran");
    check(
      free.every((granted) => !granted),
      `the logout released its lock before a step: ${JSON.stringify(free)}`,
    );
    delete holds.updateAuth;
    delete holds.clearAll;
    // A removal that rejects skips the switch, still clears under the lock,
    // and rejects.
    steps = [];
    free = [];
    const failure = new Error("the store refused");
    const outcome = await logout(recorded, async () => {
      await step("remove");
      throw failure;
    }).then(
      () => "resolved",
      (error: unknown) => error,
    );
    check(outcome === failure, `the failed logout settled with ${outcome}`);
    check(steps.join() === "remove,clearAll", `the logout ran ${steps.join()}`);
    check(
      free.every((granted) => !granted),
      `the logout released its lock before a step: ${JSON.stringify(free)}`,
    );
    // A switch that rejects still clears under the lock, and the logout
    // rejects with it: the earlier context may still be in place.
    steps = [];
    contexts = [];
    free = [];
    const switchFailure = new Error("the switch failed");
    const refusingSwitch = {
      updateAuth: async (context: unknown) => {
        contexts.push(context);
        await step("updateAuth");
        throw switchFailure;
      },
      clearAll: recorded.clearAll,
    } as unknown as TscacheClient;
    const switched = await logout(refusingSwitch, remove).then(
      () => "resolved",
      (error: unknown) => error,
    );
    check(
      switched === switchFailure,
      `the logout whose switch failed settled with ${switched}`,
    );
    check(steps.join() === allSteps, `the logout ran ${steps.join()}`);
    signedOut();
    check(
      free.every((granted) => !granted),
      `the logout released its lock before a step: ${JSON.stringify(free)}`,
    );
    // Without Web Locks (an insecure context) the same steps run unlocked.
    const taken = locks.requested.length;
    Reflect.deleteProperty(navigator, "locks");
    try {
      check(!("locks" in navigator), "navigator.locks is still there");
      steps = [];
      contexts = [];
      await logout(recorded, remove);
      check(steps.join() === allSteps, `the logout ran ${steps.join()}`);
      signedOut();
    } finally {
      Object.defineProperty(navigator, "locks", {
        value: locks,
        configurable: true,
      });
    }
    check(locks.requested.length === taken, "the unlocked logout took a lock");
    // A lock request refused before the steps began (an opaque origin, a
    // document no longer fully active) runs the same steps unlocked.
    const refused = new DOMException("no lock here", "SecurityError");
    Object.defineProperty(navigator, "locks", {
      value: { request: () => Promise.reject(refused) },
      configurable: true,
    });
    try {
      steps = [];
      contexts = [];
      const settled = await logout(recorded, remove).then(
        () => "resolved",
        (error: unknown) => error,
      );
      check(
        settled === "resolved",
        `the refused logout settled with ${settled}`,
      );
      check(steps.join() === allSteps, `the logout ran ${steps.join()}`);
      signedOut();
    } finally {
      Object.defineProperty(navigator, "locks", {
        value: locks,
        configurable: true,
      });
    }
    unsubscribe();
    check(logs.length === 0, `unexpected output: ${JSON.stringify(logs)}`);
  },
  async "vite-config.ts, vite-logger.ts"(logs) {
    const { default: config, iifeConfig } = await load("vite-config.ts");
    check(
      config.plugins?.[0]?.name === "tscache:fetcher-url",
      "the plugin is not configured",
    );
    check(
      config.worker?.format === "es",
      "the worker is not built as an ES module",
    );
    // The IIFE app's logger is Vite's own, which writes to the console: it
    // drops tscache's IIFE warning and logs every other message.
    check(
      iifeConfig.plugins?.[0]?.name === "tscache:fetcher-url",
      "the IIFE app's plugin is not configured",
    );
    const logger = iifeConfig.customLogger;
    logger.warn("[tscache] Vite builds workers as IIFE (worker.format 'iife')");
    const dropped = logs.length;
    check(dropped === 0, `logged ${JSON.stringify(logs)}`);
    logger.warn("another warning");
    check(
      logs.length === 1 && String(logs[0]?.[0]).includes("another warning"),
      `logged ${JSON.stringify(logs)}`,
    );
    check(logger.hasWarned, "the logger does not record that it warned");
  },
  async "snapshots-server.ts, snapshots-browser.ts, snapshots-page.ts"(logs) {
    const { createRenderer } = await load("snapshots-server.ts");
    const render = await createRenderer({ fetcherModule: FETCHER, origin });
    const html: string = await render(sixHours);
    const text =
      /<script id="tscache-snapshot" type="application\/json">(.*)<\/script>/s.exec(
        html,
      )?.[1];
    check(text !== undefined, "the page carries no snapshot");
    const snapshot = decodeSnapshot(JSON.parse(text) as EncodedSnapshot);
    check(snapshot.segments.length > 0, "the server read no points");
    check(snapshot.coverage.length > 0, "the server's snapshot covers nothing");
    // The browser's half, in-process here, against the same backend.
    const { startCache } = await load("snapshots-browser.ts");
    const result: GetResult = await startCache(
      { mode: "in-process", fetcher: { module: FETCHER, context: { origin } } },
      sixHours,
      text,
    );
    check(
      result.timestamps.length > 300,
      `the browser read ${result.timestamps.length} points`,
    );
    // Only the provisional tail may be missing: it is never covered, so it
    // is reported 'uncached' even after its fetch.
    const tailOnly = result.misses.every(
      (miss) => miss.reason === "uncached" && miss.range.end === sixHours.end,
    );
    check(tailOnly, `misses ${JSON.stringify(result.misses)}`);
    checkColumns(result, CANDLE_FIELDS);
    // A snapshot that fails to apply (its one segment given twice, which
    // hydrate refuses as overlapping) leaves the cache not seeded: the read
    // fetches, and a development build warns once, naming the error.
    const encoded = JSON.parse(text) as EncodedSnapshot;
    const corrupt = JSON.stringify({
      ...encoded,
      segments: [...encoded.segments, ...encoded.segments],
    });
    const warned = logs.length;
    const fetched: GetResult = await developing(() =>
      startCache(
        {
          mode: "in-process",
          fetcher: { module: FETCHER, context: { origin } },
        },
        sixHours,
        corrupt,
      ),
    );
    check(
      fetched.timestamps.length > 300,
      `after a failed seed, the browser read ${fetched.timestamps.length} points`,
    );
    const warning = logs.slice(warned);
    // The error's name only: its message can quote the snapshot.
    check(
      warning.length === 1 &&
        warning[0]?.length === 1 &&
        String(warning[0]?.[0]).includes("(TscacheError)") &&
        !String(warning[0]?.[0]).includes("invalid snapshot"),
      `after a failed seed, logged ${JSON.stringify(warning)}`,
    );
    // Snapshots that are refused: one encoded twice, which decodeSnapshot
    // refuses as a string (naming its type only, step 146), and one whose
    // field lost its opening quote, which JSON.parse quotes in part. The
    // read fetches, and the one warning carries none of the snapshot.
    const MARKER = "SECRETMARKER";
    for (const spoiled of [
      JSON.stringify(`${text}${MARKER}`),
      text.replace('"mask":"', `"mask":${MARKER}`),
    ]) {
      check(spoiled.includes(MARKER), "the marker is not in the snapshot");
      const before = logs.length;
      const answer: GetResult = await developing(() =>
        startCache(
          {
            mode: "in-process",
            fetcher: { module: FETCHER, context: { origin } },
          },
          sixHours,
          spoiled,
        ),
      );
      check(
        answer.timestamps.length > 300,
        `after a spoiled snapshot, the browser read ${answer.timestamps.length} points`,
      );
      const said = logs.slice(before);
      check(
        said.length === 1 && !JSON.stringify(said).includes(MARKER),
        `after a spoiled snapshot, logged ${JSON.stringify(said)}`,
      );
    }
    // A worker lost while hydrate is pending fails hydrate, and every later
    // call: that is no news about the snapshot, so nothing is warned, and
    // startCache rejects. The port is told the worker left (a "bye") in
    // place of the hydrate request.
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (
      this: MessagePort,
      message: unknown,
      ...rest: never[]
    ) {
      if ((message as { op?: unknown } | null)?.op !== "hydrate") {
        return post.call(this, message, ...rest);
      }
      this.dispatchEvent(new MessageEvent("message", { data: { t: "bye" } }));
    };
    const lostAt = logs.length;
    try {
      const outcome: string = await developing(() =>
        startCache(
          {
            mode: "in-process",
            fetcher: { module: FETCHER, context: { origin } },
          },
          sixHours,
          text,
        ).then(
          () => "resolved",
          (error: unknown) => String(error),
        ),
      );
      check(
        outcome.includes("port closed"),
        `with the worker lost during hydrate, startCache gave ${outcome}`,
      );
    } finally {
      MessagePort.prototype.postMessage = post;
    }
    check(
      logs.length === lostAt,
      `with the worker lost during hydrate, logged ${JSON.stringify(logs.slice(lostAt))}`,
    );
    // A pagehide outside the back/forward cache while hydrate is pending:
    // the client disposes itself, which fails hydrate and fires no
    // workerLost. That is no news about the snapshot either: nothing is
    // warned, and startCache rejects. Only the client startCache creates
    // hears the event: its pagehide listener is caught as it is added, and
    // called once the hydrate request is posted.
    const scope = globalThis as unknown as {
      addEventListener: (type: string, listener: unknown) => void;
    };
    const listen = scope.addEventListener;
    const hiders: ((event: Event) => void)[] = [];
    scope.addEventListener = function (type: string, listener: unknown) {
      if (type === "pagehide") hiders.push(listener as (event: Event) => void);
      return listen.call(this, type, listener);
    };
    MessagePort.prototype.postMessage = function (
      this: MessagePort,
      message: unknown,
      ...rest: never[]
    ) {
      post.call(this, message, ...rest);
      if ((message as { op?: unknown } | null)?.op === "hydrate") {
        for (const hide of hiders) hide(new Event("pagehide"));
      }
    };
    const hiddenAt = logs.length;
    try {
      const outcome: string = await developing(() =>
        startCache(
          {
            mode: "in-process",
            fetcher: { module: FETCHER, context: { origin } },
          },
          sixHours,
          text,
        ).then(
          () => "resolved",
          (error: unknown) => String(error),
        ),
      );
      check(
        hiders.length === 1,
        `startCache's client added ${hiders.length} pagehide listeners`,
      );
      check(
        outcome.includes("client disposed"),
        `with the page hidden during hydrate, startCache gave ${outcome}`,
      );
    } finally {
      MessagePort.prototype.postMessage = post;
      scope.addEventListener = listen;
    }
    check(
      logs.length === hiddenAt,
      `with the page hidden during hydrate, logged ${JSON.stringify(logs.slice(hiddenAt))}`,
    );
    // The page entry, with the server's script element in its document.
    const page = globalThis as Record<string, unknown>;
    page.document = {
      getElementById: (id: string) =>
        id === "tscache-snapshot" ? { textContent: text } : null,
    };
    try {
      const before = logs.length;
      await load("snapshots-page.ts");
      const points = logs.slice(before).at(-1)?.[0];
      check(
        typeof points === "number" && points > 300,
        `the page read ${String(points)} points`,
      );
    } finally {
      delete page.document;
    }
  },
};

installShims();
const covered = new Set([
  ...Object.keys(RUNS).flatMap((name) => name.split(", ")),
  ...Object.keys(SKIPPED),
]);
const unlisted = readdirSync(SNIPPETS).filter((file) => !covered.has(file));
let failed = unlisted.length > 0;
for (const file of unlisted) {
  console.error(
    `✗ ${file}: neither run nor skipped; add it to RUNS or SKIPPED`,
  );
}
// The snippets log what they show, through any console method (log, info,
// debug, warn, error, dir, table, trace and the rest): collect it for the
// runs to check, and keep the output to the verdicts. `Console` is the
// constructor, not an output method.
const sink = console as unknown as Record<string, unknown>;
const methods = Object.entries(sink).filter(
  ([key, value]) => key !== "Console" && typeof value === "function",
);
const log = console.log;
const error = console.error;
for (const [name, run] of Object.entries(RUNS)) {
  const logs: unknown[][] = [];
  for (const [key] of methods) {
    sink[key] = (...line: unknown[]) => logs.push(line);
  }
  let print = log;
  let verdict = `ok   ${name}`;
  try {
    await run(logs);
  } catch (failure) {
    failed = true;
    print = error;
    verdict = `✗ ${name}: ${failure instanceof Error ? failure.message : String(failure)}`;
  } finally {
    for (const [key, value] of methods) {
      sink[key] = value;
    }
  }
  print(verdict);
}
for (const [name, reason] of Object.entries(SKIPPED)) {
  log(`skip ${name}: ${reason}`);
}
server.stop(true);
// In-process clients hold their message ports open: end the process here.
process.exit(failed ? 1 : 0);
