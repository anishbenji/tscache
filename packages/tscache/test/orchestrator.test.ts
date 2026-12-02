import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "../src/client/client";
import { Engine } from "../src/engine/engine";
import { TscacheError } from "../src/errors";
import { sameMaterial } from "../src/orchestrator/auth";
import {
  coalesce,
  importedUrl,
  Orchestrator,
} from "../src/orchestrator/orchestrator";
import { PortClient } from "../src/rpc/port-client";
import type { Evt, MessagePortLike } from "../src/rpc/protocol";
import { RpcServer } from "../src/rpc/server";
import type { FetchRequest, GetResult, Range } from "../src/types";

// Implementer tests (architecture §2.5, §4.9): orchestration through the
// real RPC path with fetcher modules served as data: URLs.

const config = {
  id: "o",
  interval: 10,
  alignmentOffset: 3,
  fields: { price: "f64", volume: "i16" },
} as const;

/** The fetchers record what they were asked on this global. */
interface Log {
  requests: FetchRequest[];
  auth: unknown[];
  mode: "ok" | "fail" | "auth" | "slow" | "bad" | "auth-mutate";
  authError?: string;
  /** The auth hook vandalizes the context it is given. */
  mutateOnAuth?: boolean;
  /** What a stalled fetch does once released. */
  afterRelease?: "auth" | "fail";
  release?: () => void;
  /** updateAuth stalls until releaseAuth is called. */
  slowAuth?: boolean;
  releaseAuth?: () => void;
  /** updateAuth rejects, after its stall when slowAuth is set. */
  rejectAuth?: boolean;
  /** Stalled fetches that have since returned or thrown. */
  done?: number;
  /** A gated module's import has started, and waits for importGate. */
  importing?: boolean;
  importGate?: Promise<void>;
}
const log = (): Log => (globalThis as unknown as { __tsc: Log }).__tsc;
function resetLog(mode: Log["mode"] = "ok"): void {
  (globalThis as unknown as { __tsc: Log }).__tsc = {
    requests: [],
    auth: [],
    mode,
  };
}

/** A fetcher module: answers every aligned slot of the range with price = t, volume = call count. */
const fetcherSource = `
  // Read per call: the module instance is cached across tests.
  const log = () => globalThis.__tsc;
  export default {
    async fetch(req) {
      const g = log();
      g.requests.push(req);
      if (g.mode === "fail") throw new Error("backend down");
      if (g.mode === "bad") return { timestamps: [req.range.start + 1], fields: { price: [1], volume: [1] } };
      if (g.mode === "auth") { const e = new Error(g.authError ?? "401"); e.code = "tscache:auth-invalid"; throw e; }
      if (g.mode === "auth-mutate") {
        // Vandalizes its context, then refuses: the worker's own copy must not change.
        delete req.context.token;
        req.context.fn = () => {};
        const e = new Error("401"); e.code = "tscache:auth-invalid"; throw e;
      }
      if (g.mode === "slow") {
        await new Promise((r) => { g.release = r; });
        g.done = (g.done ?? 0) + 1;
        if (g.afterRelease === "auth") { const e = new Error("401 late"); e.code = "tscache:auth-invalid"; throw e; }
        if (g.afterRelease === "fail") throw new Error("late failure");
      }
      const ts = [];
      for (let t = Math.ceil((req.range.start - req.alignmentOffset) / req.interval) * req.interval + req.alignmentOffset; t <= req.range.end; t += req.interval) ts.push(t);
      const n = g.requests.length;
      const meta = req.context && req.context.version ? { version: req.context.version } : undefined;
      return { timestamps: ts, fields: { price: ts, volume: ts.map(() => n) }, ...(meta ? { meta } : {}) };
    },
    async updateAuth(context) {
      const g = log();
      if (g.slowAuth) await new Promise((r) => { g.releaseAuth = r; });
      if (g.rejectAuth) throw new Error("hook failed");
      g.auth.push(structuredClone(context));
      if (g.mutateOnAuth) { context.token = "vandalized"; context.fn = () => {}; }
    },
  };
`;
const dataUrl = (source: string) =>
  `data:text/javascript,${encodeURIComponent(source)}`;
const fetcherModule = dataUrl(fetcherSource);

function result(
  timestamps: number[],
  coverage: Range[],
  misses: GetResult["misses"],
  volumes: number[],
): GetResult {
  return {
    timestamps: new Float64Array(timestamps),
    fields: {
      price: new Float64Array(timestamps),
      volume: new Int16Array(volumes),
    },
    coverage,
    misses,
  };
}

const open: { dispose(): unknown }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.dispose();
});

/** Two clients on one server, as two tabs share a SharedWorker. */
async function pair(context?: unknown) {
  const server = new RpcServer(new Engine(), "0.0.0");
  const connect = async () => {
    const channel = new MessageChannel();
    server.attach(channel.port1 as MessagePortLike);
    const client = await PortClient.connect(channel.port2 as MessagePortLike, {
      fetcher: {
        module: fetcherModule,
        ...(context !== undefined ? { context } : {}),
      },
    });
    open.push(client);
    return client;
  };
  const a = await connect();
  const b = await connect();
  await a.request("cache", config);
  return { a, b, server };
}

/** Collects every stalled fetch's release function in order. */
function captureReleases(): (() => void)[] {
  const releases: (() => void)[] = [];
  const original = log();
  (globalThis as unknown as { __tsc: Log }).__tsc = new Proxy(original, {
    set(target, key, value) {
      if (key === "release") releases.push(value as () => void);
      else Reflect.set(target, key, value);
      return true;
    },
  });
  return releases;
}

/** Collects every stalled updateAuth's release function in order. */
function captureAuthReleases(): (() => void)[] {
  const releases: (() => void)[] = [];
  const current = (globalThis as unknown as { __tsc: Log }).__tsc;
  current.slowAuth = true;
  (globalThis as unknown as { __tsc: Log }).__tsc = new Proxy(current, {
    set(target, key, value) {
      if (key === "releaseAuth") releases.push(value as () => void);
      else Reflect.set(target, key, value);
      return true;
    },
  });
  return releases;
}

const get = (c: PortClient, range: Range, options?: unknown) =>
  c.request("get", { cacheId: "o", range, options }) as Promise<GetResult>;

/**
 * Waits until `assertion` passes, for an effect the test cannot await: an
 * event on another port, a fetch the worker starts. A sleep would be too
 * short on a busy machine (docs/testing.md); this fails only at the test's
 * timeout.
 */
const eventually = (assertion: () => unknown) =>
  vi.waitFor(assertion, { timeout: 4000, interval: 1 });

/**
 * A round trip on `c`'s port. The server answers a port's messages in
 * order, so what it did with everything sent before has run, including
 * the microtasks of a fetch that has just settled.
 */
const barrier = (c: PortClient) =>
  get(c, { start: 3, end: 3 }, { cacheOnly: true });

/**
 * A fetcher module whose import waits for log().importGate, so a test
 * decides how long the first load lasts instead of a timer.
 */
const gatedModule = (source: string) =>
  dataUrl(
    `const g = globalThis.__tsc; g.importing = true; await g.importGate;\n${source}`,
  );

/** Opens log().importGate: the gated import completes. */
function gateImport(): () => void {
  let open = () => {};
  log().importGate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return open;
}

/** Resolves when the server receives a tab's init on `port`. */
function initOn(port: MessagePort): Promise<void> {
  return new Promise((resolve) => {
    port.addEventListener("message", ({ data }) => {
      if ((data as { t?: string } | undefined)?.t === "init") resolve();
    });
  });
}

describe("coalesce (slots)", () => {
  const grid = { interval: 10, alignmentOffset: 3 };
  it("merges adjacent misses and extends one slot into abutting coverage", () => {
    expect(
      coalesce([{ start: 4, end: 6 }], [{ start: 0, end: 3 }], grid),
    ).toEqual([{ start: 3, end: 6 }]);
    expect(
      coalesce(
        [
          { start: 0, end: 1 },
          { start: 3, end: 4 },
        ],
        [{ start: 2, end: 2 }],
        grid,
      ),
    ).toEqual([{ start: 0, end: 4 }]);
    expect(coalesce([], [], grid)).toEqual([]);
  });

  it("never extends beyond a safe grid point", () => {
    const unit = { interval: 1, alignmentOffset: 0 };
    const top = Number.MAX_SAFE_INTEGER;
    expect(
      coalesce(
        [{ start: top, end: top }],
        [{ start: top + 1, end: top + 1 }],
        unit,
      ),
    ).toEqual([{ start: top, end: top }]);
  });
});

describe("fetcher loading (N30)", () => {
  it("a module that fails to import or lacks fetch() rejects createClient", async () => {
    await expect(
      createClient({
        mode: "in-process",
        fetcher: { module: dataUrl('throw new Error("boom")') },
      }),
    ).rejects.toMatchObject({
      name: "TscacheError",
      message: expect.stringMatching(/failed to load.*boom/s),
    });
    await expect(
      createClient({
        mode: "in-process",
        fetcher: { module: dataUrl("export default {}") },
      }),
    ).rejects.toMatchObject({
      message: expect.stringMatching(/must default-export/),
    });
  });

  it("keeps the raw specifier when the import resolver returns a non-string (step 147)", () => {
    // A bundler's replacement for import.meta.resolve that returns a promise
    // or nothing must not become the worker's announced fetcher.
    const module = "./fetcher.js";
    const returning = (value: unknown) => () => value as string;
    expect(
      importedUrl(module, returning(Promise.resolve("https://a.example/f.js"))),
    ).toBe(module);
    expect(importedUrl(module, returning(undefined))).toBe(module);
    expect(
      importedUrl(module, returning(new URL("https://a.example/f.js"))),
    ).toBe(module);
  });
});

describe("orchestrated get", () => {
  it("fetches the coalesced misses once, applies them as authoritative, and reports nothing missing", async () => {
    resetLog();
    const { a } = await pair({ token: "t1" });
    expect(await get(a, { start: 3, end: 33 })).toEqual(
      result([3, 13, 23, 33], [{ start: 3, end: 33 }], [], [1, 1, 1, 1]),
    );
    expect(log().requests).toEqual([
      {
        cacheId: "o",
        range: { start: 3, end: 33 },
        interval: 10,
        alignmentOffset: 3,
        context: { token: "t1" },
      },
    ]);
    // Covered now: no second fetch, and the flank into coverage is one interval.
    await get(a, { start: 3, end: 33 });
    expect(log().requests).toHaveLength(1);
    await get(a, { start: 43, end: 63 });
    expect(log().requests[1]?.range).toEqual({ start: 33, end: 63 });
  });

  it("cacheOnly skips fetching; without a fetcher get is cache-only", async () => {
    resetLog();
    const { a } = await pair();
    expect(await get(a, { start: 3, end: 13 }, { cacheOnly: true })).toEqual(
      result(
        [],
        [],
        [{ range: { start: 3, end: 13 }, reason: "uncached" }],
        [],
      ),
    );
    expect(log().requests).toEqual([]);
    const plain = await createClient({ mode: "in-process" });
    open.push(plain);
    const cache = await plain.cache(config);
    expect((await cache.get({ start: 3, end: 13 })).misses[0]?.reason).toBe(
      "uncached",
    );
  });

  it("deduplicates identical in-flight ranges across clients (N31)", async () => {
    resetLog("slow");
    const { a, b } = await pair();
    const pa = get(a, { start: 3, end: 23 });
    await eventually(() => expect(log().requests).toHaveLength(1));
    const pb = get(b, { start: 3, end: 23 });
    // The server has taken b's get while a's fetch is still stalled, so the
    // two overlap: b joins the fetch in flight instead of starting one.
    await barrier(b);
    expect(log().requests).toHaveLength(1);
    log().release?.();
    const [ra, rb] = await Promise.all([pa, pb]);
    expect(log().requests).toHaveLength(1);
    expect(ra).toEqual(rb);
    expect(Array.from(ra.fields.volume as Int16Array)).toEqual([1, 1, 1]);
  });

  it("a fetch that throws yields fetch-failed for that get only", async () => {
    resetLog("fail");
    const { a } = await pair();
    expect((await get(a, { start: 3, end: 13 })).misses).toEqual([
      {
        range: { start: 3, end: 13 },
        reason: "fetch-failed",
        error: { name: "Error", message: "backend down" },
      },
    ]);
    log().mode = "ok";
    expect((await get(a, { start: 3, end: 13 })).misses).toEqual([]);
    expect(log().requests).toHaveLength(2);
  });
});

describe("auth (designs b and y)", () => {
  it("broadcasts authInvalid once, answers auth-pending without fetching, and resumes after updateAuth", async () => {
    resetLog("auth");
    const { a, b } = await pair({ token: "old" });
    const seenA: Evt[] = [];
    const seenB: Evt[] = [];
    a.on((e) => seenA.push(e));
    b.on((e) => seenB.push(e));
    const first = await get(a, { start: 3, end: 13 });
    expect(first.misses).toEqual([
      { range: { start: 3, end: 13 }, reason: "auth-pending" },
    ]);
    // While invalid, nothing is fetched and every miss is auth-pending.
    const second = await get(b, { start: 23, end: 33 });
    expect(second.misses[0]?.reason).toBe("auth-pending");
    expect(log().requests).toHaveLength(1);
    const authEvents = (seen: Evt[]) =>
      seen.filter((e) => e.scope === "client" && e.event === "authInvalid");
    await eventually(() => {
      expect(authEvents(seenA)).toHaveLength(1);
      expect(authEvents(seenB)).toHaveLength(1);
    });
    // N33: the event names the context the refused fetch carried.
    expect(authEvents(seenA)[0]?.payload).toEqual({
      error: { name: "Error", message: "401" },
      context: { token: "old" },
    });
    // New material from any tab: the fetcher hears it and fetches resume.
    log().mode = "ok";
    await b.request("updateAuth", { context: { token: "new" } });
    // The second tab's join already delivered {old} once: a cloned context is
    // not the identical value, so it counts as new material.
    expect(log().auth).toEqual([{ token: "old" }, { token: "new" }]);
    const third = await get(a, { start: 3, end: 13 });
    expect(third.misses).toEqual([]);
    expect(log().requests.at(-1)?.context).toEqual({ token: "new" });
  });
});

describe("refused context (N33)", () => {
  it("authInvalid carries the context of the refused fetch, not one it was superseded by", async () => {
    resetLog("slow");
    log().afterRelease = "auth";
    const { a, b } = await pair({ token: "t0" });
    const seen: Evt[] = [];
    b.on((e) => seen.push(e));
    // A fetch goes out under t0 and stalls.
    const stalled = get(a, { start: 3, end: 13 });
    await eventually(() => expect(log().release).toBeDefined());
    expect(log().requests.at(-1)?.context).toEqual({ token: "t0" });
    await b.request("updateAuth", { context: { token: "t1" } });
    // Its refusal comes after t1 replaced t0: it says nothing about t1.
    log().release?.();
    expect((await stalled).misses[0]?.reason).toBe("auth-pending");
    // An event for t0 would reach b's port before the one for t1 below,
    // and fail its exact check.
    expect(seen.filter((e) => e.event === "authInvalid")).toEqual([]);
    // A refusal of t1 is reported with t1.
    log().mode = "auth";
    expect((await get(b, { start: 23, end: 33 })).misses[0]?.reason).toBe(
      "auth-pending",
    );
    await eventually(() =>
      expect(
        seen.filter((e) => e.event === "authInvalid").map((e) => e.payload),
      ).toEqual([
        { error: { name: "Error", message: "401" }, context: { token: "t1" } },
      ]),
    );
  });
});

describe("context copies (adversarial A2-1)", () => {
  it("a fetcher mutating its context changes neither the event nor later fetches", async () => {
    resetLog("auth-mutate");
    const { a, b } = await pair({ token: "t0" });
    const seen: Evt[] = [];
    b.on((e) => seen.push(e));
    expect((await get(a, { start: 3, end: 13 })).misses[0]?.reason).toBe(
      "auth-pending",
    );
    // Still cloneable and still naming the refused token.
    await eventually(() =>
      expect(
        seen.filter((e) => e.event === "authInvalid").map((e) => e.payload),
      ).toEqual([
        { error: { name: "Error", message: "401" }, context: { token: "t0" } },
      ]),
    );
    await b.request("updateAuth", { context: { token: "t1" } });
    log().mode = "ok";
    expect((await get(a, { start: 3, end: 13 })).misses).toEqual([]);
    expect(log().requests.at(-1)?.context).toEqual({ token: "t1" });
  });

  it("an auth hook mutating its argument changes neither later fetches nor the event", async () => {
    resetLog();
    const { a, b } = await pair({ token: "t0" });
    const seen: Evt[] = [];
    a.on((e) => seen.push(e));
    log().mutateOnAuth = true;
    await b.request("updateAuth", { context: { token: "t1" } });
    log().mode = "auth";
    expect((await get(a, { start: 3, end: 13 })).misses[0]?.reason).toBe(
      "auth-pending",
    );
    expect(log().requests.at(-1)?.context).toEqual({ token: "t1" });
    await eventually(() =>
      expect(
        seen.filter((e) => e.event === "authInvalid").map((e) => e.payload),
      ).toEqual([
        { error: { name: "Error", message: "401" }, context: { token: "t1" } },
      ]),
    );
  });
});

describe("version fence (N29)", () => {
  it("drops a response from before a version clear, refetches once, then reports uncached", async () => {
    resetLog("slow");
    const { a } = await pair();
    // A versioned cache: a later, different version clears it (N18).
    await a.request("put", {
      cacheId: "o",
      batch: {
        timestamps: [],
        fields: { price: [], volume: [] },
        meta: { version: "v1" },
      },
    });
    const pending = get(a, { start: 3, end: 13 });
    await eventually(() => expect(log().release).toBeDefined());
    // A newer version arrives while the fetch is in flight.
    await a.request("put", {
      cacheId: "o",
      batch: {
        timestamps: [],
        fields: { price: [], volume: [] },
        meta: { version: "v2" },
      },
    });
    log().mode = "ok";
    log().release?.();
    const got = await pending;
    // The stale answer was dropped and the range fetched again.
    expect(log().requests).toHaveLength(2);
    expect(got.misses).toEqual([]);
    expect(Array.from(got.fields.volume as Int16Array)).toEqual([2, 2]);
  });

  it("a response carrying a newer version clears the cache inside its own put and is not fenced", async () => {
    resetLog();
    const { a } = await pair({ version: "v9" });
    await a.request("put", {
      cacheId: "o",
      batch: {
        timestamps: [43],
        fields: { price: [43], volume: [0] },
        meta: { version: "v1" },
      },
    });
    const got = await get(a, { start: 3, end: 13 });
    expect(got.misses).toEqual([]);
    expect(Array.from(got.timestamps)).toEqual([3, 13]);
    // The old data under v1 is gone.
    expect(
      Array.from(
        (await get(a, { start: 43, end: 43 }, { cacheOnly: true })).timestamps,
      ),
    ).toEqual([]);
  });
});

describe("the ./fetcher entry", () => {
  it("exports the marker and the error class and nothing DOM-bound", async () => {
    const entry = await import("../src/entries/fetcher");
    expect(entry.AUTH_INVALID_CODE).toBe("tscache:auth-invalid");
    const error = new entry.AuthInvalidError("x");
    expect(error).toBeInstanceOf(TscacheError);
    expect(error.code).toBe("tscache:auth-invalid");
  });
});

describe("round 1 regressions", () => {
  it("concurrent inits with different modules: the first wins, the other is a ConfigError; the same module shares one load", async () => {
    resetLog();
    const server = new RpcServer(new Engine(), "0.0.0");
    const connect = (module: string) => {
      const channel = new MessageChannel();
      server.attach(channel.port1 as MessagePortLike);
      return PortClient.connect(channel.port2 as MessagePortLike, {
        fetcher: { module },
      });
    };
    const other = dataUrl(
      `export default { async fetch() { return { timestamps: [], fields: { price: [], volume: [] } }; } };`,
    );
    const [first, second, third] = await Promise.allSettled([
      connect(fetcherModule),
      connect(other),
      connect(fetcherModule),
    ]);
    expect(first.status).toBe("fulfilled");
    expect(third.status).toBe("fulfilled");
    expect(second.status).toBe("rejected");
    expect((second as PromiseRejectedResult).reason).toMatchObject({
      name: "ConfigError",
      message: expect.stringMatching(/already runs fetcher/),
    });
    for (const r of [first, third]) {
      if (r.status === "fulfilled") open.push(r.value);
    }
  });

  it("the fence retry covers a dropped range even when an earlier fetch of the same get applied", async () => {
    resetLog();
    const { a } = await pair();
    await a.request("put", {
      cacheId: "o",
      batch: {
        timestamps: [23, 33, 43, 53],
        fields: { price: [23, 33, 43, 53], volume: [0, 0, 0, 0] },
        meta: { version: "v1" },
      },
      options: { range: { start: 23, end: 53 } },
    });
    // Two misses: [3,13] and [63,73]; the fetcher stalls on every call, so
    // both fetches are in flight when the version changes.
    log().mode = "slow";
    const releases = captureReleases();
    const pending = get(a, { start: 3, end: 73 });
    await eventually(() => expect(releases).toHaveLength(2));
    expect(releases).toHaveLength(2);
    // First fetch applies, then a newer version clears, then the second
    // fetch answers and must be dropped and re-requested.
    releases[0]?.();
    await eventually(async () =>
      expect(
        (await get(a, { start: 3, end: 13 }, { cacheOnly: true })).misses,
      ).toEqual([]),
    );
    await a.request("put", {
      cacheId: "o",
      batch: {
        timestamps: [],
        fields: { price: [], volume: [] },
        meta: { version: "v2" },
      },
    });
    log().mode = "ok";
    releases[1]?.();
    const got = await pending;
    expect(got.misses).toEqual([]);
    expect(log().requests.length).toBeGreaterThanOrEqual(3);
  });

  it("a covered single-slot read at the safe-integer boundary does not throw with a fetcher loaded", async () => {
    resetLog();
    const server = new RpcServer(new Engine(), "0.0.0");
    const channel = new MessageChannel();
    server.attach(channel.port1 as MessagePortLike);
    const client = await PortClient.connect(channel.port2 as MessagePortLike, {
      fetcher: { module: fetcherModule },
    });
    open.push(client);
    const unit = {
      id: "edge",
      interval: 1,
      fields: { price: "f64", volume: "i16" },
    };
    await client.request("cache", unit);
    const t = Number.MAX_SAFE_INTEGER;
    await client.request("put", {
      cacheId: "edge",
      batch: { timestamps: [t], fields: { price: [1], volume: [1] } },
    });
    const got = (await client.request("get", {
      cacheId: "edge",
      range: { start: t, end: t },
    })) as GetResult;
    expect(Array.from(got.timestamps)).toEqual([t]);
    expect(got.misses).toEqual([]);
    expect(log().requests).toEqual([]);
  });

  it("warnings from an orchestrated fetch reach subscribers once, under the get's requestId", async () => {
    resetLog();
    const { a, b } = await pair();
    await a.request("cache", { ...config, id: "w", warnOnOverlapDiff: true });
    await a.request("put", {
      cacheId: "w",
      batch: { timestamps: [3], fields: { price: [999], volume: [0] } },
    });
    const seenA: Evt[] = [];
    const seenB: Evt[] = [];
    a.on((e) => seenA.push(e));
    b.on((e) => seenB.push(e));
    // The fetch extends into the covered slot 3 and returns price 3 there.
    await a.request("get", { cacheId: "w", range: { start: 13, end: 13 } });
    const warnings = (seen: Evt[]) =>
      seen.filter((e) => e.event === "mergeWarning");
    await eventually(() => {
      expect(warnings(seenA)).toEqual([
        expect.objectContaining({
          scope: "request",
          cacheId: "w",
          requestId: expect.stringMatching(/^c1:\d+$/),
          payload: expect.objectContaining({
            range: { start: 3, end: 3 },
            fields: ["price", "volume"],
          }),
        }),
      ]);
      expect(warnings(seenB)).toHaveLength(1);
    });
  });

  it("an auth failure under superseded credentials does not invalidate the new ones", async () => {
    resetLog("slow");
    const { a } = await pair({ token: "old" });
    const releases = captureReleases();
    const first = get(a, { start: 3, end: 13 });
    const second = get(a, { start: 43, end: 53 });
    await eventually(() => expect(releases).toHaveLength(2));
    expect(releases).toHaveLength(2);
    // The first stalled fetch fails with 401: auth goes invalid.
    log().afterRelease = "auth";
    releases[0]?.();
    expect((await first).misses[0]?.reason).toBe("auth-pending");
    // New credentials arrive while the second old-token fetch is still out.
    await a.request("updateAuth", { context: { token: "new" } });
    releases[1]?.();
    expect((await second).misses[0]?.reason).toBe("auth-pending");
    // Its late 401 must not have invalidated the new credentials.
    log().mode = "ok";
    const third = await get(a, { start: 63, end: 73 });
    expect(third.misses).toEqual([]);
    expect(log().requests.at(-1)?.context).toEqual({ token: "new" });
  });
});

describe("round 2 regressions", () => {
  it("an aligned single-slot read near the safe boundary on an offset grid probes safely", async () => {
    resetLog();
    const { a } = await pair();
    const t = Number.MAX_SAFE_INTEGER - 8; // ≡ 3 (mod 10)
    const got = await get(a, { start: t, end: t });
    expect(got.misses).toEqual([]);
    expect(Array.from(got.timestamps)).toEqual([t]);
    expect(log().requests).toHaveLength(1);
  });

  it("after a failed fetch and a fenced one, the retry asks for aligned ranges and labels each piece", async () => {
    resetLog("slow");
    const { a } = await pair();
    await a.request("put", {
      cacheId: "o",
      batch: {
        timestamps: [23, 33, 43, 53],
        fields: { price: [23, 33, 43, 53], volume: [0, 0, 0, 0] },
        meta: { version: "v1" },
      },
      options: { range: { start: 23, end: 53 } },
    });
    const releases = captureReleases();
    const pending = get(a, { start: 3, end: 73 });
    await eventually(() => expect(releases).toHaveLength(2));
    expect(releases).toHaveLength(2);
    // Left fetch [3,23] fails; a version clear fences the right one [53,73].
    log().afterRelease = "fail";
    releases[0]?.();
    // The failure is handled before the clear below fences anything.
    await eventually(() => expect(log().done).toBe(1));
    await barrier(a);
    delete log().afterRelease;
    await a.request("put", {
      cacheId: "o",
      batch: {
        timestamps: [],
        fields: { price: [], volume: [] },
        meta: { version: "v2" },
      },
    });
    releases[1]?.();
    await eventually(() => expect(log().requests).toHaveLength(3));
    // The retry covers what is still uncached minus the failed range, on grid.
    const retry = log().requests[2];
    expect(retry?.range).toEqual({ start: 33, end: 73 });
    // Fence the retry too: the get then reports each piece by its own fate.
    await a.request("put", {
      cacheId: "o",
      batch: {
        timestamps: [],
        fields: { price: [], volume: [] },
        meta: { version: "v3" },
      },
    });
    releases[2]?.();
    const got = await pending;
    expect(got.misses).toEqual([
      {
        range: { start: 3, end: 23 },
        reason: "fetch-failed",
        error: { name: "Error", message: "late failure" },
      },
      { range: { start: 33, end: 73 }, reason: "uncached" },
    ]);
  });

  it("a get after updateAuth does not join a fetch started under the old credentials", async () => {
    resetLog("slow");
    const { a, b } = await pair({ token: "old" });
    const releases = captureReleases();
    const first = get(a, { start: 3, end: 13 });
    const second = get(a, { start: 43, end: 53 });
    await eventually(() => expect(releases).toHaveLength(2));
    log().afterRelease = "auth";
    releases[0]?.();
    await first;
    await b.request("updateAuth", { context: { token: "new" } });
    // Same range as the still-pending old-token fetch: a fresh fetch starts.
    const third = get(b, { start: 43, end: 53 });
    await eventually(() => expect(releases).toHaveLength(3));
    expect(releases).toHaveLength(3);
    expect(log().requests[2]?.context).toEqual({ token: "new" });
    releases[1]?.();
    expect((await second).misses[0]?.reason).toBe("auth-pending");
    delete log().afterRelease;
    releases[2]?.();
    expect((await third).misses).toEqual([]);
  });
});

describe("round 3 regressions", () => {
  // Step 44 changed this test's setup to T17's (docs/reviews/step-44.md,
  // contract-test changes): with in-flight subtraction, b's get over a
  // range whose misses lie inside a's fetch now joins it (§4.9.1 rule 2)
  // instead of fetching the flanks the old setup relied on. The intent
  // stands: a plan after a clear never joins a fetch issued before it.
  it("a get after a clear does not join a fetch that the same clear already made stale", async () => {
    resetLog("slow");
    const { a, b } = await pair();
    await a.request("put", {
      cacheId: "o",
      batch: {
        timestamps: [],
        fields: { price: [], volume: [] },
        meta: { version: "v1" },
      },
    });
    const releases = captureReleases();
    const wide = get(a, { start: 3, end: 73 });
    // Port order: the server has planned the get before it answers this.
    await get(a, { start: 3, end: 3 }, { cacheOnly: true });
    expect(releases).toHaveLength(1);
    // A version clear makes the stalled [3,73] stale.
    await a.request("put", {
      cacheId: "o",
      batch: {
        timestamps: [],
        fields: { price: [], volume: [] },
        meta: { version: "v2" },
      },
    });
    const fresh = get(b, { start: 3, end: 73 });
    await get(b, { start: 3, end: 3 }, { cacheOnly: true });
    // b's get must be a fresh fetch, not the stale [3,73] still in flight.
    expect(log().requests.map((q) => q.range)).toEqual([
      { start: 3, end: 73 },
      { start: 3, end: 73 },
    ]);
    releases[1]?.();
    expect((await fresh).misses).toEqual([]);
    // The stale fetch lands after it, is dropped, and its get re-plans
    // over what is now covered: no further fetch.
    releases[0]?.();
    expect((await wide).misses).toEqual([]);
    expect(log().requests).toHaveLength(2);
  });

  it("a get during a slow updateAuth answers auth-pending at once instead of fetching with half-swapped credentials", async () => {
    resetLog();
    const { a } = await pair({ token: "old" });
    const authReleases = captureAuthReleases();
    const updating = a.request("updateAuth", { context: { token: "new" } });
    await eventually(() => expect(authReleases).toHaveLength(1));
    // With the hook stalled, a get that waited for it would never resolve.
    const during = await get(a, { start: 3, end: 13 });
    expect(during.misses[0]?.reason).toBe("auth-pending");
    expect(log().requests).toHaveLength(0);
    authReleases[0]?.();
    await updating;
    const next = await get(a, { start: 3, end: 13 });
    expect(next.misses).toEqual([]);
    expect(log().requests[0]?.context).toEqual({ token: "new" });
  });

  it("concurrent updateAuth calls apply one at a time; a 401 under the latest credentials stays invalid", async () => {
    resetLog();
    const { a, b } = await pair({ token: "t0" });
    const authReleases = captureAuthReleases();
    // Two tabs update at once. Their ports are independent, so the server
    // may see either first; what matters is one transition at a time.
    const updates = Promise.all([
      a.request("updateAuth", { context: { token: "t1" } }),
      b.request("updateAuth", { context: { token: "t2" } }),
    ]);
    await eventually(() => expect(authReleases).toHaveLength(1));
    expect(authReleases).toHaveLength(1);
    authReleases[0]?.();
    await eventually(() => expect(authReleases).toHaveLength(2));
    expect(authReleases).toHaveLength(2);
    authReleases[1]?.();
    await updates;
    expect(
      log()
        .auth.map((c) => (c as { token: string }).token)
        .sort(),
    ).toEqual(["t0", "t1", "t2"]);
    const latest = log().auth.at(-1);
    log().mode = "auth";
    const seen: Evt[] = [];
    a.on((e) => seen.push(e));
    expect((await get(a, { start: 3, end: 13 })).misses[0]?.reason).toBe(
      "auth-pending",
    );
    log().mode = "ok";
    // Still invalid: nothing fetches until a newer update arrives.
    expect((await get(b, { start: 23, end: 33 })).misses[0]?.reason).toBe(
      "auth-pending",
    );
    expect(log().requests).toHaveLength(1);
    expect(log().requests[0]?.context).toEqual(latest);
    await eventually(() =>
      expect(seen.filter((e) => e.event === "authInvalid")).toHaveLength(1),
    );
  });
});

describe("round 4 regressions", () => {
  it("while auth is invalid a get answers auth-pending at once, even with an updateAuth hook in progress", async () => {
    resetLog("auth");
    const { a } = await pair({ token: "old" });
    expect((await get(a, { start: 3, end: 13 })).misses[0]?.reason).toBe(
      "auth-pending",
    );
    const authReleases = captureAuthReleases();
    const updating = a.request("updateAuth", { context: { token: "new" } });
    // The hook is stalled; this get must not wait for it.
    const quick = await get(a, { start: 23, end: 33 });
    expect(quick.misses[0]?.reason).toBe("auth-pending");
    log().mode = "ok";
    authReleases[0]?.();
    await updating;
    expect((await get(a, { start: 23, end: 33 })).misses).toEqual([]);
  });

  it("a joining tab's context goes through the auth transition, so an old fetch's late 401 is ignored", async () => {
    resetLog("slow");
    const server = new RpcServer(new Engine(), "0.0.0");
    const connect = async (context: unknown) => {
      const channel = new MessageChannel();
      server.attach(channel.port1 as MessagePortLike);
      const client = await PortClient.connect(
        channel.port2 as MessagePortLike,
        {
          fetcher: { module: fetcherModule, context },
        },
      );
      open.push(client);
      return client;
    };
    const a = await connect({ token: "old" });
    await a.request("cache", config);
    const releases = captureReleases();
    const stale = get(a, { start: 3, end: 13 });
    await eventually(() => expect(releases).toHaveLength(1));
    expect(releases).toHaveLength(1);
    // A second tab joins with fresh credentials and asks for the same range.
    const b = await connect({ token: "new" });
    const fresh = get(b, { start: 3, end: 13 });
    await eventually(() => expect(releases).toHaveLength(2));
    expect(releases).toHaveLength(2);
    expect(log().requests[1]?.context).toEqual({ token: "new" });
    log().afterRelease = "auth";
    releases[0]?.();
    expect((await stale).misses[0]?.reason).toBe("auth-pending");
    delete log().afterRelease;
    releases[1]?.();
    expect((await fresh).misses).toEqual([]);
  });

  it("a malformed fetcher response is fetch-failed with the PutError, caches nothing, and the next get retries", async () => {
    resetLog("bad");
    const { a } = await pair();
    const got = await get(a, { start: 3, end: 13 });
    expect(got.misses).toEqual([
      {
        range: { start: 3, end: 13 },
        reason: "fetch-failed",
        error: {
          name: "PutError",
          message: expect.stringMatching(/not on the grid/),
        },
      },
    ]);
    expect(Array.from(got.timestamps)).toEqual([]);
    log().mode = "ok";
    expect((await get(a, { start: 3, end: 13 })).misses).toEqual([]);
    expect(log().requests).toHaveLength(2);
  });
});

describe("round 5 regressions", () => {
  it("a 401 landing during a stalled hook does not disturb the transition; the get issued meanwhile is answered at once", async () => {
    resetLog("slow");
    const { a } = await pair({ token: "old" });
    const releases = captureReleases();
    const authReleases = captureAuthReleases();
    const stale = get(a, { start: 3, end: 13 });
    await eventually(() => expect(releases).toHaveLength(1));
    const updating = a.request("updateAuth", { context: { token: "new" } });
    await eventually(() => expect(authReleases).toHaveLength(1));
    const during = await get(a, { start: 43, end: 53 });
    expect(during.misses[0]?.reason).toBe("auth-pending");
    log().afterRelease = "auth";
    releases[0]?.();
    expect((await stale).misses[0]?.reason).toBe("auth-pending");
    authReleases[0]?.();
    await updating;
    delete log().afterRelease;
    log().mode = "ok";
    expect((await get(a, { start: 63, end: 73 })).misses).toEqual([]);
    expect(log().requests.at(-1)?.context).toEqual({ token: "new" });
  });

  it("joining contexts that are not the identical value are treated as new material", async () => {
    resetLog();
    const server = new RpcServer(new Engine(), "0.0.0");
    const connect = async (context: unknown) => {
      const channel = new MessageChannel();
      server.attach(channel.port1 as MessagePortLike);
      const client = await PortClient.connect(
        channel.port2 as MessagePortLike,
        {
          fetcher: { module: fetcherModule, context },
        },
      );
      open.push(client);
      return client;
    };
    await connect(new Map([["token", "old"]]));
    await connect(new Map([["token", "new"]]));
    expect(log().auth).toHaveLength(1);
    expect((log().auth[0] as Map<string, string>).get("token")).toBe("new");
  });

  it("a tab joining while the module is still importing has its context delivered after the load", async () => {
    resetLog();
    const slowModule = gatedModule(
      `export * from ${JSON.stringify(fetcherModule)};
       export { default } from ${JSON.stringify(fetcherModule)};`,
    );
    const openImport = gateImport();
    const server = new RpcServer(new Engine(), "0.0.0");
    const connect = (context: unknown) => {
      const channel = new MessageChannel();
      server.attach(channel.port1 as MessagePortLike);
      const inited = initOn(channel.port1);
      const client = PortClient.connect(channel.port2 as MessagePortLike, {
        fetcher: { module: slowModule, context },
      });
      return { inited, client };
    };
    const first = connect({ token: "old" });
    await eventually(() => expect(log().importing).toBe(true));
    const second = connect({ token: "new" });
    // The second tab joins while the first load is still importing.
    await second.inited;
    openImport();
    const [a, b] = await Promise.all([first.client, second.client]);
    open.push(a, b);
    expect(log().auth).toEqual([{ token: "new" }]);
    await a.request("cache", config);
    await get(a, { start: 3, end: 13 });
    expect(log().requests[0]?.context).toEqual({ token: "new" });
  });
});

describe("round 6 regression", () => {
  it("updateAuth before any fetcher is loaded is inert and leaves nothing for a later fetcher", async () => {
    resetLog();
    const server = new RpcServer(new Engine(), "0.0.0");
    const channel = new MessageChannel();
    server.attach(channel.port1 as MessagePortLike);
    const pull = await PortClient.connect(channel.port2 as MessagePortLike);
    open.push(pull);
    await pull.request("updateAuth", { context: { token: "old" } });
    // A later tab brings the worker's first fetcher, without any context.
    const other = new MessageChannel();
    server.attach(other.port1 as MessagePortLike);
    const fetching = await PortClient.connect(other.port2 as MessagePortLike, {
      fetcher: { module: fetcherModule },
    });
    open.push(fetching);
    await fetching.request("cache", config);
    const got = await get(fetching, { start: 3, end: 13 });
    expect(got.misses).toEqual([]);
    expect(log().requests[0]?.context).toBeUndefined();
    expect(log().auth).toEqual([]);
  });
});

describe("round 7 regressions", () => {
  const slowModule = () =>
    gatedModule(`export { default } from ${JSON.stringify(fetcherModule)};`);

  it("updateAuth during the first import waits for it, so the fetcher's hook hears the material", async () => {
    resetLog();
    const server = new RpcServer(new Engine(), "0.0.0");
    const connect = (init?: { fetcher: { module: string } }) => {
      const channel = new MessageChannel();
      server.attach(channel.port1 as MessagePortLike);
      return PortClient.connect(channel.port2 as MessagePortLike, init);
    };
    const pull = await connect();
    open.push(pull);
    const openImport = gateImport();
    const loading = connect({ fetcher: { module: slowModule() } });
    await eventually(() => expect(log().importing).toBe(true));
    const updating = pull.request("updateAuth", {
      context: { token: "fresh" },
    });
    // The server has taken the update before the import completes.
    await pull.request("cache", config);
    openImport();
    await updating;
    const fetching = await loading;
    open.push(fetching);
    expect(log().auth).toEqual([{ token: "fresh" }]);
    await fetching.request("cache", config);
    await get(fetching, { start: 3, end: 13 });
    expect(log().requests[0]?.context).toEqual({ token: "fresh" });
  });

  it("a failed first load leaves no context behind for the next first load", async () => {
    resetLog();
    const server = new RpcServer(new Engine(), "0.0.0");
    const connect = (init?: {
      fetcher: { module: string; context?: unknown };
    }) => {
      const channel = new MessageChannel();
      server.attach(channel.port1 as MessagePortLike);
      return PortClient.connect(channel.port2 as MessagePortLike, init);
    };
    const pull = await connect();
    open.push(pull);
    await expect(
      connect({
        fetcher: {
          module: dataUrl('throw new Error("broken")'),
          context: { token: "old" },
        },
      }),
    ).rejects.toBeInstanceOf(TscacheError);
    const fetching = await connect({ fetcher: { module: fetcherModule } });
    open.push(fetching);
    await fetching.request("cache", config);
    await get(fetching, { start: 3, end: 13 });
    expect(log().requests[0]?.context).toBeUndefined();
  });
});

describe("adversarial regressions", () => {
  it("a fetcher that mutates its request range cannot widen the authoritative write", async () => {
    resetLog();
    const mutating = dataUrl(`
      export default {
        async fetch(req) {
          globalThis.__tsc.requests.push(req);
          req.range.end = req.range.end + 100;
          return { timestamps: [req.range.start], fields: { price: [1], volume: [1] } };
        },
      };
    `);
    const server = new RpcServer(new Engine(), "0.0.0");
    const channel = new MessageChannel();
    server.attach(channel.port1 as MessagePortLike);
    const client = await PortClient.connect(channel.port2 as MessagePortLike, {
      fetcher: { module: mutating },
    });
    open.push(client);
    await client.request("cache", config);
    await client.request("put", {
      cacheId: "o",
      batch: { timestamps: [103], fields: { price: [103], volume: [0] } },
    });
    await get(client, { start: 3, end: 3 });
    // Slot 103 survives and only [3,3] became authoritative.
    const after = await get(
      client,
      { start: 3, end: 103 },
      { cacheOnly: true },
    );
    expect(Array.from(after.timestamps)).toEqual([3, 103]);
    expect(after.coverage).toEqual([
      { start: 3, end: 3 },
      { start: 103, end: 103 },
    ]);
  });

  it("a get waiting on several fetches is released when one of them invalidates auth", async () => {
    resetLog("slow");
    const { a } = await pair({ token: "t" });
    await a.request("put", {
      cacheId: "o",
      batch: {
        timestamps: [23, 33, 43],
        fields: { price: [23, 33, 43], volume: [0, 0, 0] },
      },
      options: { range: { start: 23, end: 43 } },
    });
    const releases = captureReleases();
    const pending = get(a, { start: 3, end: 73 });
    await eventually(() => expect(releases).toHaveLength(2));
    // The left fetch fails with 401; the right one stays out.
    log().afterRelease = "auth";
    releases[0]?.();
    // The right fetch is never released before this: a get still waiting
    // on it would never resolve.
    const got = await pending;
    expect(got.misses.map((m) => m.reason)).toEqual([
      "auth-pending",
      "auth-pending",
    ]);
    delete log().afterRelease;
    releases[1]?.();
  });
});

describe("round 10 and 11 regressions", () => {
  it("successful gets leave no auth waiters behind", async () => {
    const engine = new Engine();
    const o = new Orchestrator(engine, () => {});
    (globalThis as { __dbg?: unknown }).__dbg = {
      async fetch(req: FetchRequest) {
        return {
          timestamps: [req.range.start],
          fields: { price: [1], volume: [1] },
        };
      },
    };
    // Each test imports a distinct URL: the module cache would otherwise
    // hand the second test the first test's fetcher.
    await o.load({
      module:
        "data:text/javascript,export default globalThis.__dbg; // waiters",
    });
    engine.cache(config);
    for (let i = 0; i < 50; i++) {
      await o.get("o", { start: 3 + i * 10, end: 3 + i * 10 });
    }
    expect(o.authWaiters).toBe(0);
  });

  it("a fetch that fails synchronously with the auth marker still releases a get waiting on another", async () => {
    resetLog("slow");
    const engine = new Engine();
    const o = new Orchestrator(engine, () => {});
    let stalled: (() => void) | undefined;
    (globalThis as { __dbg?: unknown }).__dbg = {
      fetch(req: FetchRequest) {
        if (req.range.start === 3) {
          const e = new Error("401") as Error & { code: string };
          e.code = "tscache:auth-invalid";
          throw e; // synchronously, not a rejected promise
        }
        return new Promise((r) => {
          stalled = () =>
            r({ timestamps: [], fields: { price: [], volume: [] } });
        });
      },
    };
    await o.load({
      module: "data:text/javascript,export default globalThis.__dbg; // sync",
    });
    engine.cache(config);
    engine.put(
      "o",
      {
        timestamps: [23, 33, 43],
        fields: { price: [23, 33, 43], volume: [0, 0, 0] },
      },
      { range: { start: 23, end: 43 } },
    );
    // The stalled fetch is released only after: a get still waiting on it
    // would never resolve.
    const got = await o.get("o", { start: 3, end: 73 });
    expect(got.misses.map((m) => m.reason)).toEqual([
      "auth-pending",
      "auth-pending",
    ]);
    stalled?.();
  });
});

/** Connects one more tab to `server`, with `context` if one is given. */
async function join(server: RpcServer, context?: unknown) {
  const channel = new MessageChannel();
  server.attach(channel.port1 as MessagePortLike);
  const client = await PortClient.connect(channel.port2 as MessagePortLike, {
    fetcher: {
      module: fetcherModule,
      ...(context !== undefined ? { context } : {}),
    },
  });
  open.push(client);
  return client;
}

/** A worker whose first tab has had its fetch refused: auth is invalid. */
async function invalidated(context: unknown, engine = new Engine()) {
  resetLog("auth");
  const server = new RpcServer(engine, "0.0.0");
  const a = await join(server, context);
  await a.request("cache", config);
  const seen: Evt[] = [];
  a.on((e) => seen.push(e));
  expect((await get(a, { start: 3, end: 13 })).misses[0]?.reason).toBe(
    "auth-pending",
  );
  const refusals = () => seen.filter((e) => e.event === "authInvalid");
  await eventually(() => expect(refusals()).toHaveLength(1));
  expect(log().requests).toHaveLength(1);
  return { server, a, refusals };
}

/** The refusal payloads posted to a joining port before its barrier. */
async function kept(c: PortClient): Promise<unknown[]> {
  await barrier(c);
  return c
    .takeKept(() => {})
    .filter((e) => e.event === "authInvalid")
    .map((e) => e.payload);
}

const refusedPayload = (context: unknown) => ({
  error: { name: "Error", message: "401" },
  context,
});

// Step 133, report (d): a tab that opens while auth is invalid (§4.9 Auth
// and Loading). A joining tab whose context is the same material as the
// refused one (sameMaterial), or that brings no context, changes nothing:
// auth stays invalid until the next updateAuth (§4.9.1 rule 4). One with
// other material reaches the fetcher's hook and switches the context, but
// since step 142 a join never restores auth (#106 C). The same holds when
// auth flips to invalid while the join's own hook is running.
describe("a tab joining while auth is invalid (step 133)", () => {
  it("a tab without a context leaves auth invalid: nothing is fetched for any tab", async () => {
    const { server, a, refusals } = await invalidated({ token: "old" });
    const c = await join(server);
    expect((await get(c, { start: 23, end: 33 })).misses).toEqual([
      { range: { start: 23, end: 33 }, reason: "auth-pending" },
    ]);
    expect((await get(a, { start: 43, end: 53 })).misses[0]?.reason).toBe(
      "auth-pending",
    );
    expect(log().requests).toHaveLength(1);
    expect(log().auth).toEqual([]);
    // A second refusal would be broadcast before the barrier's answer on a.
    await barrier(a);
    expect(refusals()).toHaveLength(1);
  });

  it("a tab with the identical context leaves auth invalid: nothing is fetched for any tab", async () => {
    // A primitive survives the structured clone as the identical value.
    const { server, a } = await invalidated("old-token");
    const c = await join(server, "old-token");
    expect((await get(c, { start: 23, end: 33 })).misses[0]?.reason).toBe(
      "auth-pending",
    );
    expect((await get(a, { start: 43, end: 53 })).misses[0]?.reason).toBe(
      "auth-pending",
    );
    expect(log().requests).toHaveLength(1);
    expect(log().auth).toEqual([]);
  });

  it("a clone of the refused context leaves auth invalid: nothing is fetched and nothing is reported again", async () => {
    // Through a SharedWorker an object context is always a clone, never the
    // identical value: a tab that read the same expired token at startup.
    const { server, a, refusals } = await invalidated({ token: "old" });
    const c = await join(server, { token: "old" });
    expect((await get(c, { start: 23, end: 33 })).misses).toEqual([
      { range: { start: 23, end: 33 }, reason: "auth-pending" },
    ]);
    expect((await get(a, { start: 43, end: 53 })).misses[0]?.reason).toBe(
      "auth-pending",
    );
    expect(log().requests).toHaveLength(1);
    // Same material: the fetcher's hook does not hear it again.
    expect(log().auth).toEqual([]);
    // A second refusal would be broadcast before the barrier's answer on a.
    await barrier(a);
    expect(refusals()).toHaveLength(1);
    // New material from any tab still restores auth.
    log().mode = "ok";
    await c.request("updateAuth", { context: { token: "new" } });
    expect((await get(a, { start: 43, end: 53 })).misses).toEqual([]);
    expect(log().requests.at(-1)?.context).toEqual({ token: "new" });
  });

  it("a clone of a nested refused context, keys in another order, leaves auth invalid too", async () => {
    const { server } = await invalidated({
      token: "old",
      scopes: ["read", "write"],
      user: { id: 7, tags: [] },
    });
    const c = await join(server, {
      user: { tags: [], id: 7 },
      scopes: ["read", "write"],
      token: "old",
    });
    expect((await get(c, { start: 23, end: 33 })).misses[0]?.reason).toBe(
      "auth-pending",
    );
    expect(log().requests).toHaveLength(1);
    expect(log().auth).toEqual([]);
  });

  it("a context that differs anywhere, even deep inside, is new material: the hook hears it, auth stays invalid", async () => {
    const { server } = await invalidated({ token: "old", user: { id: 7 } });
    log().mode = "ok";
    const c = await join(server, { token: "old", user: { id: 8 } });
    expect(log().auth).toEqual([{ token: "old", user: { id: 8 } }]);
    // #106 C, step 142: only an explicit updateAuth restores auth.
    expect((await get(c, { start: 23, end: 33 })).misses).toEqual([
      { range: { start: 23, end: 33 }, reason: "auth-pending" },
    ]);
  });

  it("a cyclic context is new material, and the join completes", async () => {
    const cyclic = (): { token: string; self?: unknown } => {
      const value: { token: string; self?: unknown } = { token: "old" };
      value.self = value;
      return value;
    };
    const { server } = await invalidated(cyclic());
    log().mode = "ok";
    const c = await join(server, cyclic());
    expect(log().auth).toHaveLength(1);
    // #106 C, step 142: only an explicit updateAuth restores auth.
    expect((await get(c, { start: 23, end: 33 })).misses).toEqual([
      { range: { start: 23, end: 33 }, reason: "auth-pending" },
    ]);
  });

  it("a join queued while auth is valid does not restore auth that a refusal flipped during its hook", async () => {
    // Pre-review P1, security S1.2: the check at load time is not enough.
    resetLog("slow");
    const server = new RpcServer(new Engine(), "0.0.0");
    const a = await join(server, { token: "old" });
    await a.request("cache", config);
    const seen: Evt[] = [];
    a.on((e) => seen.push(e));
    const refusals = () => seen.filter((e) => e.event === "authInvalid");
    const releases = captureReleases();
    const stalled = get(a, { start: 3, end: 13 });
    await eventually(() => expect(releases).toHaveLength(1));
    const authReleases = captureAuthReleases();
    // C joins with a clone while auth is still valid: its hook stalls.
    const joining = join(server, { token: "old" });
    await eventually(() => expect(authReleases).toHaveLength(1));
    // A's fetch is refused under the unchanged generation: auth flips.
    log().afterRelease = "auth";
    releases[0]?.();
    expect((await stalled).misses[0]?.reason).toBe("auth-pending");
    await eventually(() => expect(refusals()).toHaveLength(1));
    // The hook ends; the refused material must not switch back in.
    authReleases[0]?.();
    const c = await joining;
    log().mode = "auth";
    expect((await get(c, { start: 23, end: 33 })).misses).toEqual([
      { range: { start: 23, end: 33 }, reason: "auth-pending" },
    ]);
    expect(log().requests).toHaveLength(1);
    // A second refusal would be broadcast before the barrier's answer on a.
    await barrier(a);
    expect(refusals()).toHaveLength(1);
  });

  it("a join queued behind a refresh does not switch the refused material back in", async () => {
    // Pre-review 2 P1: auth is valid again by the join's turn, so a check of
    // the current state let the refused context replace the new one.
    const { server, a, refusals } = await invalidated({ token: "old" });
    const authReleases = captureAuthReleases();
    // A's refresh: its hook stalls.
    const updating = a.request("updateAuth", { context: { token: "new" } });
    await eventually(() => expect(authReleases).toHaveLength(1));
    // Any later hook runs at once, so a wrong switch shows in the log.
    log().slowAuth = false;
    // C opens with the token it read before the refresh; its join queues.
    const channel = new MessageChannel();
    server.attach(channel.port1 as MessagePortLike);
    const arrived = initOn(channel.port1);
    const joining = PortClient.connect(channel.port2 as MessagePortLike, {
      fetcher: { module: fetcherModule, context: { token: "old" } },
    });
    await arrived;
    await barrier(a);
    authReleases[0]?.();
    await updating;
    const c = await joining;
    open.push(c);
    expect(await kept(c)).toEqual([]);
    // The fetcher heard only the refresh, and fetches carry it.
    expect(log().auth).toEqual([{ token: "new" }]);
    log().mode = "ok";
    expect((await get(c, { start: 23, end: 33 })).misses).toEqual([]);
    expect(log().requests.at(-1)?.context).toEqual({ token: "new" });
    expect(refusals()).toHaveLength(1);
  });

  it("the remembered material is the last refusal's: a later refusal replaces it", async () => {
    const { server, a, refusals } = await invalidated({ token: "old" });
    await a.request("updateAuth", { context: { token: "new" } });
    // The refresh is refused too: "new" is now the refused material.
    expect((await get(a, { start: 23, end: 33 })).misses[0]?.reason).toBe(
      "auth-pending",
    );
    await eventually(() => expect(refusals()).toHaveLength(2));
    const c = await join(server, { token: "new" });
    expect((await get(c, { start: 43, end: 53 })).misses[0]?.reason).toBe(
      "auth-pending",
    );
    expect(log().requests).toHaveLength(2);
    expect(log().auth).toEqual([{ token: "new" }]);
  });

  it("an explicit re-send of the refused material does not make a later join with it new", async () => {
    const { server, a } = await invalidated({ token: "old" });
    log().mode = "ok";
    // The client vouches for "old" again, then refreshes to "new".
    await a.request("updateAuth", { context: { token: "old" } });
    await a.request("updateAuth", { context: { token: "new" } });
    const c = await join(server, { token: "old" });
    expect(log().auth).toEqual([{ token: "old" }, { token: "new" }]);
    expect((await get(c, { start: 23, end: 33 })).misses).toEqual([]);
    expect(log().requests.at(-1)?.context).toEqual({ token: "new" });
  });

  it("an explicit updateAuth with the refused material still restores auth, as §4.9 Auth says", async () => {
    // Only a join compares material; a client's updateAuth is always applied.
    const { a } = await invalidated({ token: "old" });
    log().mode = "ok";
    await a.request("updateAuth", { context: { token: "old" } });
    expect(log().auth).toEqual([{ token: "old" }]);
    expect((await get(a, { start: 23, end: 33 })).misses).toEqual([]);
  });
});

describe("a tab that joins while auth is invalid is told (step 142, #106 C)", () => {
  it("C1a: a tab without a context is told once", async () => {
    const { server, a, refusals } = await invalidated({ token: "old" });
    const c = await join(server);

    expect(await kept(c)).toEqual([refusedPayload({ token: "old" })]);
    expect((await get(c, { start: 23, end: 33 })).misses).toEqual([
      { range: { start: 23, end: 33 }, reason: "auth-pending" },
    ]);
    expect(log().requests).toHaveLength(1);
    expect(log().auth).toEqual([]);
    await barrier(a);
    expect(refusals()).toHaveLength(1);
  });

  it("C1b: a tab with the identical primitive is told once", async () => {
    const { server } = await invalidated("old-token");
    const c = await join(server, "old-token");

    expect(await kept(c)).toEqual([refusedPayload("old-token")]);
    expect(log().requests).toHaveLength(1);
    expect(log().auth).toEqual([]);
  });

  it("C1c: a tab with a clone of the refused context is told once", async () => {
    const { server } = await invalidated({ token: "old" });
    const c = await join(server, { token: "old" });

    expect(await kept(c)).toEqual([refusedPayload({ token: "old" })]);
    expect(log().requests).toHaveLength(1);
    expect(log().auth).toEqual([]);
  });

  it("a tab with other material reaches the hook but does not restore auth", async () => {
    // C1d flips the step 133 pin under #106 C, step 142.
    const { server, a, refusals } = await invalidated({ token: "old" });
    log().mode = "ok";
    const c = await join(server, { token: "fresh" });
    expect(log().auth).toEqual([{ token: "fresh" }]);
    expect((await get(a, { start: 3, end: 13 })).misses).toEqual([
      { range: { start: 3, end: 13 }, reason: "auth-pending" },
    ]);
    expect((await get(c, { start: 23, end: 33 })).misses).toEqual([
      { range: { start: 23, end: 33 }, reason: "auth-pending" },
    ]);
    expect(log().requests).toHaveLength(1);
    expect(await kept(c)).toEqual([refusedPayload({ token: "old" })]);
    await barrier(a);
    expect(refusals()).toHaveLength(1);

    await c.request("updateAuth", { context: { token: "fresh" } });
    expect((await get(a, { start: 3, end: 13 })).misses).toEqual([]);
    expect(log().requests.at(-1)?.context).toEqual({ token: "fresh" });
  });

  it("an invalid join with other material switches the context the next fetch carries", async () => {
    // Codex round 2, R2-4: no updateAuth before the fetch, so the context
    // read is the one the join installed (N142).
    const { server, a } = await invalidated({ token: "old" });
    log().mode = "ok";
    await join(server, { token: "fresh" });
    await a.request("clearAll", {});

    expect((await get(a, { start: 23, end: 33 })).misses).toEqual([]);
    expect(log().auth).toEqual([{ token: "fresh" }]);
    expect(log().requests.at(-1)?.context).toEqual({ token: "fresh" });
  });

  it("an invalid join with other material starts a new generation: an older refusal is ignored", async () => {
    // Codex round 2, R2-4: a fetch under the old context, still in flight
    // when the join switches it, is refused after a clearAll.
    resetLog("slow");
    log().afterRelease = "auth";
    const server = new RpcServer(new Engine(), "0.0.0");
    const a = await join(server, { token: "old" });
    await a.request("cache", config);
    const seen: Evt[] = [];
    a.on((e) => seen.push(e));
    const refusals = () => seen.filter((e) => e.event === "authInvalid");
    const stalled = get(a, { start: 3, end: 13 });
    await eventually(() => expect(log().release).toBeDefined());
    // A first refusal of "old" makes auth invalid.
    log().mode = "auth";
    expect((await get(a, { start: 43, end: 53 })).misses[0]?.reason).toBe(
      "auth-pending",
    );
    await eventually(() => expect(refusals()).toHaveLength(1));
    await join(server, { token: "fresh" });
    await a.request("clearAll", {});

    log().release?.();
    await stalled;
    expect(log().done).toBe(1);
    log().mode = "ok";
    expect((await get(a, { start: 23, end: 33 })).misses).toEqual([]);
    expect(log().requests.at(-1)?.context).toEqual({ token: "fresh" });
    await barrier(a);
    expect(refusals()).toHaveLength(1);
  });

  it("C2: the joining tab is told only of the last refusal", async () => {
    const { server, a, refusals } = await invalidated({ token: "old" });
    await a.request("updateAuth", { context: { token: "new" } });
    // A refusal of its own, so the replay cannot pair the first refusal's
    // error with the second's context (Codex round 2, R2-5).
    log().authError = "401 again";
    expect((await get(a, { start: 23, end: 33 })).misses).toEqual([
      { range: { start: 23, end: 33 }, reason: "auth-pending" },
    ]);
    expect(refusals()).toHaveLength(2);

    const c = await join(server);
    expect(await kept(c)).toEqual([
      {
        error: { name: "Error", message: "401 again" },
        context: { token: "new" },
      },
    ]);
  });

  it("C3: a tab that joins after auth is restored hears no refusal", async () => {
    const { server, a } = await invalidated({ token: "old" });
    log().mode = "ok";
    await a.request("updateAuth", { context: { token: "new" } });

    const c = await join(server);
    expect(await kept(c)).toEqual([]);
    expect((await get(c, { start: 23, end: 33 })).misses).toEqual([]);
  });

  it("C4: a refusal during the joining tab's hook is replayed once", async () => {
    resetLog("slow");
    const server = new RpcServer(new Engine(), "0.0.0");
    const a = await join(server, { token: "old" });
    await a.request("cache", config);
    const seen: Evt[] = [];
    a.on((e) => seen.push(e));
    const refusals = () => seen.filter((e) => e.event === "authInvalid");
    const releases = captureReleases();
    const stalled = get(a, { start: 3, end: 13 });
    await eventually(() => expect(releases).toHaveLength(1));
    const authReleases = captureAuthReleases();
    const joining = join(server, { token: "fresh" });
    await eventually(() => expect(authReleases).toHaveLength(1));

    log().afterRelease = "auth";
    releases[0]?.();
    expect((await stalled).misses).toEqual([
      { range: { start: 3, end: 13 }, reason: "auth-pending" },
    ]);
    expect(refusals()).toHaveLength(1);
    authReleases[0]?.();
    const c = await joining;
    log().mode = "auth";

    const replay = await kept(c);
    expect((await get(c, { start: 23, end: 33 })).misses).toEqual([
      { range: { start: 23, end: 33 }, reason: "auth-pending" },
    ]);
    await barrier(a);
    expect(log().requests).toHaveLength(1);
    expect(refusals()).toHaveLength(1);
    expect(log().auth).toEqual([{ token: "fresh" }]);
    expect(replay).toEqual([
      {
        error: { name: "Error", message: "401 late" },
        context: { token: "old" },
      },
    ]);
  });

  it("C5: a tab without a context waits for a queued refresh before init-ok", async () => {
    const { server, a } = await invalidated({ token: "old" });
    const authReleases = captureAuthReleases();
    const updating = a.request("updateAuth", { context: { token: "new" } });
    await eventually(() => expect(authReleases).toHaveLength(1));
    log().slowAuth = false;

    const channel = new MessageChannel();
    const port = channel.port1 as MessagePortLike;
    const posted: string[] = [];
    server.attach({
      postMessage(message, transfer) {
        posted.push((message as { t: string }).t);
        port.postMessage(message, transfer);
      },
      addEventListener: port.addEventListener.bind(port),
      removeEventListener: port.removeEventListener.bind(port),
      start: () => port.start?.(),
      close: () => port.close?.(),
    });
    const arrived = initOn(channel.port1);
    const connecting = PortClient.connect(channel.port2 as MessagePortLike, {
      fetcher: { module: fetcherModule },
    });
    await arrived;
    await barrier(a);
    const beforeRefresh = [...posted];
    authReleases[0]?.();
    await updating;
    const c = await connecting;
    open.push(c);
    expect(await kept(c)).toEqual([]);
    log().mode = "ok";
    expect((await get(c, { start: 23, end: 33 })).misses).toEqual([]);
    expect(log().requests.at(-1)?.context).toEqual({ token: "new" });
    expect(beforeRefresh).toEqual(["hello"]);
  });

  it("C8: a tab that names no fetcher waits for a queued refresh before init-ok", async () => {
    // Security lane 1, S1.2: without a fetcher the init loads nothing, and
    // still waits for the auth updates queued before it (N142).
    const { server, a } = await invalidated({ token: "old" });
    const authReleases = captureAuthReleases();
    const updating = a.request("updateAuth", { context: { token: "new" } });
    await eventually(() => expect(authReleases).toHaveLength(1));
    log().slowAuth = false;

    const channel = new MessageChannel();
    const port = channel.port1 as MessagePortLike;
    const posted: string[] = [];
    server.attach({
      postMessage(message, transfer) {
        posted.push((message as { t: string }).t);
        port.postMessage(message, transfer);
      },
      addEventListener: port.addEventListener.bind(port),
      removeEventListener: port.removeEventListener.bind(port),
      start: () => port.start?.(),
      close: () => port.close?.(),
    });
    const arrived = initOn(channel.port1);
    const connecting = PortClient.connect(channel.port2 as MessagePortLike);
    await arrived;
    await barrier(a);
    const beforeRefresh = [...posted];
    authReleases[0]?.();

    await updating;
    const c = await connecting;
    open.push(c);
    expect(await kept(c)).toEqual([]);
    log().mode = "ok";
    expect((await get(c, { start: 23, end: 33 })).misses).toEqual([]);
    expect(log().requests.at(-1)?.context).toEqual({ token: "new" });
    expect(beforeRefresh).toEqual(["hello"]);
  });

  it("C5b: a tab with the identical primitive waits for a queued refresh and hears no refusal", async () => {
    // Codex round 3, R3-5: the identical value takes the same wait as no
    // context, so a refusal the refresh is about to cure is not replayed.
    const { server, a } = await invalidated("old-token");
    const authReleases = captureAuthReleases();
    const updating = a.request("updateAuth", { context: "new-token" });
    await eventually(() => expect(authReleases).toHaveLength(1));
    log().slowAuth = false;

    const { posted, arrived, connecting } = spiedJoin(server, {
      fetcher: { module: fetcherModule, context: "old-token" },
    });
    await arrived;
    await barrier(a);
    const beforeRefresh = [...posted];
    authReleases[0]?.();
    await updating;
    const c = await connecting;
    open.push(c);
    expect(await kept(c)).toEqual([]);
    log().mode = "ok";
    expect((await get(c, { start: 23, end: 33 })).misses).toEqual([]);
    expect(log().requests.at(-1)?.context).toBe("new-token");
    expect(log().auth).toEqual(["new-token"]);
    expect(beforeRefresh).toEqual(["hello"]);
  });

  it.each([
    ["C5c: a tab without a context", { fetcher: { module: fetcherModule } }],
    ["C8b: a tab that names no fetcher", undefined],
  ])(
    "%s completes init after a queued refresh rejects, and hears the refusal once",
    async (_, init) => {
      // Codex round 3, R3-5: the queue the join waits for never rejects, so
      // a rejected hook neither fails the join nor withholds init-ok.
      const { server, a } = await invalidated({ token: "old" });
      const authReleases = captureAuthReleases();
      const updating = a.request("updateAuth", { context: { token: "new" } });
      await eventually(() => expect(authReleases).toHaveLength(1));
      log().slowAuth = false;
      log().rejectAuth = true;

      const { posted, arrived, connecting } = spiedJoin(server, init);
      await arrived;
      await barrier(a);
      const beforeRefresh = [...posted];
      authReleases[0]?.();
      await expect(updating).rejects.toThrow("hook failed");
      const c = await connecting;
      open.push(c);
      expect(beforeRefresh).toEqual(["hello"]);
      expect(await kept(c)).toEqual([refusedPayload({ token: "old" })]);
      expect((await get(c, { start: 23, end: 33 })).misses).toEqual([
        { range: { start: 23, end: 33 }, reason: "auth-pending" },
      ]);
      expect(log().requests).toHaveLength(1);
      expect(log().auth).toEqual([]);
    },
  );

  it("C9: a join during the first import waits only for the updates queued before it", async () => {
    // Codex round 8, R8-2: an updateAuth queued after the join's init, while
    // the first import is still running, does not hold up its init-ok (N142:
    // the updates "queued before it").
    resetLog();
    // A source of its own: a data: URL imported before is not imported again.
    const slowModule = gatedModule(
      `export { default } from ${JSON.stringify(fetcherModule)}; // C9`,
    );
    const server = new RpcServer(new Engine(), "0.0.0");
    const channel = new MessageChannel();
    server.attach(channel.port1 as MessagePortLike);
    const pull = await PortClient.connect(channel.port2 as MessagePortLike);
    open.push(pull);
    const openImport = gateImport();
    const first = spiedJoin(server, { fetcher: { module: slowModule } });
    await eventually(() => expect(log().importing).toBe(true));
    const joining = spiedJoin(server, { fetcher: { module: slowModule } });
    await joining.arrived;

    const authReleases = captureAuthReleases();
    const updating = pull.request("updateAuth", { context: { token: "new" } });
    // The server has taken the update before the import completes.
    await pull.request("cache", config);
    openImport();
    await eventually(() => expect(authReleases).toHaveLength(1));
    await eventually(() => expect(joining.posted).toContain("init-ok"));
    expect(log().auth).toEqual([]);

    authReleases[0]?.();
    await updating;
    open.push(await first.connecting, await joining.connecting);
    expect(log().auth).toEqual([{ token: "new" }]);
  });

  it("C9b: a join with other material during the first import comes before a later updateAuth", async () => {
    // Post-round-8 settle, SR8-F1: the join's update is queued when its init
    // arrives, so an updateAuth taken later, while the import still runs,
    // comes after it: the hook hears the join first, the later material is
    // the one left in place, and the join's init-ok does not wait for it.
    resetLog();
    const slowModule = gatedModule(
      `export { default } from ${JSON.stringify(fetcherModule)}; // C9b`,
    );
    const server = new RpcServer(new Engine(), "0.0.0");
    const channel = new MessageChannel();
    server.attach(channel.port1 as MessagePortLike);
    const pull = await PortClient.connect(channel.port2 as MessagePortLike);
    open.push(pull);
    const openImport = gateImport();
    const first = spiedJoin(server, { fetcher: { module: slowModule } });
    await eventually(() => expect(log().importing).toBe(true));
    const authReleases = captureAuthReleases();
    const joining = spiedJoin(server, {
      fetcher: { module: slowModule, context: { token: "join" } },
    });
    await joining.arrived;

    const updating = pull.request("updateAuth", {
      context: { token: "later" },
    });
    // The server has taken the update before the import completes.
    await pull.request("cache", config);
    openImport();
    await eventually(() => expect(authReleases).toHaveLength(1));
    authReleases[0]?.();
    await eventually(() => expect(authReleases).toHaveLength(2));
    await eventually(() => expect(joining.posted).toContain("init-ok"));
    expect(log().auth).toEqual([{ token: "join" }]);

    authReleases[1]?.();
    await updating;
    open.push(await first.connecting, await joining.connecting);
    expect(log().auth).toEqual([{ token: "join" }, { token: "later" }]);
    expect((await get(pull, { start: 23, end: 33 })).misses).toEqual([]);
    expect(log().requests.at(-1)?.context).toEqual({ token: "later" });
  });

  it("C9c: a join's context from a first import that fails is not kept", async () => {
    // Post-round-8 settle, SR8-F1, a pin: the join's update, queued while
    // the import runs, changes nothing once the import fails, and the next
    // first load starts with its own context (none here).
    resetLog();
    const failing = gatedModule('throw new Error("boom"); // C9c');
    const server = new RpcServer(new Engine(), "0.0.0");
    const openImport = gateImport();
    const first = spiedJoin(server, { fetcher: { module: failing } });
    await eventually(() => expect(log().importing).toBe(true));
    const joining = spiedJoin(server, {
      fetcher: { module: failing, context: { token: "join" } },
    });
    await joining.arrived;
    openImport();
    await Promise.all([
      expect(first.connecting).rejects.toBeInstanceOf(TscacheError),
      expect(joining.connecting).rejects.toBeInstanceOf(TscacheError),
    ]);

    const channel = new MessageChannel();
    server.attach(channel.port1 as MessagePortLike);
    const c = await PortClient.connect(channel.port2 as MessagePortLike, {
      fetcher: { module: fetcherModule },
    });
    open.push(c);
    await c.request("cache", config);
    expect((await get(c, { start: 23, end: 33 })).misses).toEqual([]);
    expect(log().requests).toHaveLength(1);
    expect(log().requests[0]?.context).toBeUndefined();
    expect(log().auth).toEqual([]);
  });
});

/**
 * Connects one more tab to `server` through a port that records the type
 * of every message the server posts, without waiting for its init-ok.
 */
function spiedJoin(
  server: RpcServer,
  init?: Parameters<typeof PortClient.connect>[1],
) {
  const channel = new MessageChannel();
  const port = channel.port1 as MessagePortLike;
  const posted: string[] = [];
  server.attach({
    postMessage(message, transfer) {
      posted.push((message as { t: string }).t);
      port.postMessage(message, transfer);
    },
    addEventListener: port.addEventListener.bind(port),
    removeEventListener: port.removeEventListener.bind(port),
    start: () => port.start?.(),
    close: () => port.close?.(),
  });
  const arrived = initOn(channel.port1);
  const connecting = PortClient.connect(channel.port2 as MessagePortLike, init);
  return { posted, arrived, connecting };
}

describe("clearAll ends the auth episode (step 142, S1.1)", () => {
  it("A: the next session fetches with its own context and hears no old refusal", async () => {
    const { server, a } = await invalidated({ token: "session-a" });
    await a.request("clearAll", {});
    log().mode = "ok";

    const context = { token: "session-b" };
    const b = await join(server, context);
    const { misses } = await get(b, { start: 23, end: 33 });
    expect({
      refusals: await kept(b),
      misses,
      fetchedWith: log()
        .requests.slice(1)
        .map((req) => req.context),
    }).toEqual({ refusals: [], misses: [], fetchedWith: [context] });
  });

  it("A2: a join can supply material refused before clearAll", async () => {
    const context = { token: "session-a" };
    const { server, a } = await invalidated(context);
    await a.request("clearAll", {});
    log().mode = "ok";
    await join(server, { token: "session-b" });

    // Keeping the refusal hidden while valid would still reject this material.
    const c = await join(server, context);
    expect(log().auth).toEqual([{ token: "session-b" }, context]);
    expect((await get(c, { start: 23, end: 33 })).misses).toEqual([]);
    expect(log().requests.at(-1)?.context).toEqual(context);
  });

  it("B: a tab that brings no context hears no refusal after clearAll", async () => {
    const { server, a } = await invalidated({ token: "session-a" });
    await a.request("clearAll", {});

    const b = await join(server);
    expect(await kept(b)).toEqual([]);
  });

  it("B2: a clearAll whose cacheCleared listener throws still ends the episode", async () => {
    // Codex round 5, R5-1: the episode ends before the memory clear, so a
    // listener error the clear rethrows (N22) cannot leave the refusal to
    // be replayed to the next tab.
    const engine = new Engine();
    const { server, a } = await invalidated({ token: "session-a" }, engine);
    engine.on("cacheCleared", () => {
      throw new Error("listener");
    });
    await expect(a.request("clearAll", {})).rejects.toThrow("listener");

    const c = await join(server);
    expect(await kept(c)).toEqual([]);
    // Codex round 8, R8-3: auth is valid again too, so the next get fetches.
    log().mode = "ok";
    expect((await get(c, { start: 23, end: 33 })).misses).toEqual([]);
    expect(log().requests).toHaveLength(2);
  });

  it("C: the next fetch can start a new auth episode for the tabs already present", async () => {
    resetLog("auth");
    const context = { token: "session-a" };
    const { a, b } = await pair(context);
    const range = { start: 3, end: 13 };
    const pending = [{ range, reason: "auth-pending" }];
    expect((await get(a, range)).misses).toEqual(pending);
    await a.request("clearAll", {});

    log().authError = "401 after clearAll";
    expect((await get(a, range)).misses).toEqual(pending);
    expect((await get(b, range)).misses).toEqual(pending);
    const expected = [
      refusedPayload(context),
      { error: { name: "Error", message: "401 after clearAll" }, context },
    ];
    expect([await kept(a), await kept(b)]).toEqual([expected, expected]);
    expect(log().requests.map((req) => req.context)).toEqual([
      context,
      context,
    ]);
  });

  it("E: a fetch in flight at clearAll and refused after it starts a new episode", async () => {
    // Codex round 3, R3-6: the context is unchanged, so the refusal is
    // about the credential in place, and the cache generation the clear
    // advanced does not drop it (architecture §4.9, Auth).
    resetLog("slow");
    const context = { token: "session-a" };
    const { a, b, server } = await pair(context);
    const releases = captureReleases();
    const held = get(a, { start: 3, end: 13 });
    await eventually(() => expect(releases).toHaveLength(1));
    log().mode = "auth";
    expect((await get(b, { start: 23, end: 33 })).misses).toEqual([
      { range: { start: 23, end: 33 }, reason: "auth-pending" },
    ]);
    await a.request("clearAll", {});

    log().afterRelease = "auth";
    releases[0]?.();
    expect((await held).misses).toEqual([
      { range: { start: 3, end: 13 }, reason: "auth-pending" },
    ]);
    expect(log().done).toBe(1);
    const late = {
      error: { name: "Error", message: "401 late" },
      context,
    };
    const expected = [refusedPayload(context), late];
    expect([await kept(a), await kept(b)]).toEqual([expected, expected]);
    const c = await join(server);
    expect(await kept(c)).toEqual([late]);
  });

  it("D: clearAll while auth is valid preserves the current material", async () => {
    resetLog();
    const context = { token: "session-a" };
    const a = await join(new RpcServer(new Engine(), "0.0.0"), context);
    await a.request("cache", config);
    const range = { start: 3, end: 13 };
    expect((await get(a, range)).misses).toEqual([]);

    await a.request("clearAll", {});
    expect((await get(a, range)).misses).toEqual([]);
    expect(await kept(a)).toEqual([]);
    expect(log().requests.map((req) => req.context)).toEqual([
      context,
      context,
    ]);
    expect(log().auth).toEqual([]);
  });

  it("D2: clearAll while auth is valid keeps the refusal, so a join cannot bring it back", async () => {
    // Codex round 1, R1-3: an episode that an updateAuth already ended is
    // not ended again, so the step 133 refused-material rule still holds.
    const { server, a } = await invalidated({ token: "old" });
    log().mode = "ok";
    await a.request("updateAuth", { context: { token: "new" } });
    await a.request("clearAll", {});

    const c = await join(server, { token: "old" });
    expect(log().auth).toEqual([{ token: "new" }]);
    expect((await get(c, { start: 23, end: 33 })).misses).toEqual([]);
    expect(log().requests.at(-1)?.context).toEqual({ token: "new" });
  });
});

describe("sameMaterial (step 133)", () => {
  it("is true only when it is sure: plain values, member by member", () => {
    expect(sameMaterial("t", "t")).toBe(true);
    expect(sameMaterial(Number.NaN, Number.NaN)).toBe(true);
    expect(sameMaterial({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(sameMaterial({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    expect(sameMaterial(Object.create(null), {})).toBe(true);
  });

  it("answers false for anything it cannot be sure of", () => {
    expect(sameMaterial({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(sameMaterial([1], [1, 2])).toBe(false);
    // A hole and an undefined element clone differently: not the same.
    const holed = [1, 2, 3];
    delete holed[1];
    expect(sameMaterial(holed, [1, undefined, 3])).toBe(false);
    expect(sameMaterial([], {})).toBe(false);
    expect(sameMaterial(0, -0)).toBe(false);
    expect(sameMaterial(new Map([["t", 1]]), new Map([["t", 1]]))).toBe(false);
    expect(sameMaterial(new Date(0), new Date(0))).toBe(false);
    expect(sameMaterial(new Uint8Array([1]), new Uint8Array([1]))).toBe(false);
    const deep = (n: number): unknown => (n === 0 ? 1 : { d: deep(n - 1) });
    expect(sameMaterial(deep(10), deep(10))).toBe(true);
    expect(sameMaterial(deep(40), deep(40))).toBe(false);
    const a: Record<string, unknown> = {};
    a.self = a;
    const b: Record<string, unknown> = {};
    b.self = b;
    expect(sameMaterial(a, b)).toBe(false);
  });

  it("compares a context that shares references once per pair, so a deep DAG finishes", () => {
    // Pre-review P2, security S1.1: structured clone keeps shared
    // references, and a walk that follows every path is exponential (2^30
    // paths here). Only a walk linear in the pairs it compares returns.
    const dag = (levels: number, leaf: unknown): unknown => {
      let node: unknown = { leaf };
      for (let i = 0; i < levels; i++) node = { l: node, r: node };
      return node;
    };
    expect(sameMaterial(dag(30, "t"), dag(30, "t"))).toBe(true);
    expect(sameMaterial(dag(30, "t"), dag(30, "u"))).toBe(false);
    // Shared on one side, separate equal copies on the other.
    const shared = { token: "t" };
    expect(
      sameMaterial(
        { x: shared, y: shared },
        { x: { token: "t" }, y: { token: "t" } },
      ),
    ).toBe(true);
  });

  it("gives up, answering false, past its member budget", () => {
    const wide = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, i]));
    expect(sameMaterial(wide(1000), wide(1000))).toBe(true);
    expect(sameMaterial(wide(20_000), wide(20_000))).toBe(false);
  });
});
