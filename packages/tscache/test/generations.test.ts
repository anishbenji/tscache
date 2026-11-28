import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type Announcement,
  Generations,
  outranks,
  sameGeneration,
} from "../src/rpc/generations";
import { clearPoster } from "../src/rpc/workers-channel";
import { rng } from "./cache-model";
import { fakeChannels } from "./workers-channel";

// Implementer tests for the workers' channel (docs/design/m5-deploy-skew.md
// §6 tests 11, 12, 14 and the posting half of 16; architecture §4.7,
// Generations; N127, N128, N135, N140). The rank and the same-generation
// rule are pure, so their tests are properties over seeded announcements.

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const url = "https://app.example/dist/worker.js";

function worker(overrides: Partial<Announcement> = {}): Announcement {
  return { id: "w", lib: "0.3.0", url, startedAt: 1000, ...overrides };
}

const LIBS = [
  "0.2.0",
  "0.3.0-alpha",
  "0.3.0-alpha.1",
  "0.3.0-alpha.beta",
  "0.3.0-beta.2",
  "0.3.0-beta.11",
  "0.3.0-rc.1",
  "0.3.0",
  "0.9.0",
  "0.10.0",
  "1.0.0-0",
  "1.0.0",
];
const FETCHERS = [undefined, "/fetcher.js", "./fetcher.js", "/fetcher-b.js"];
// At the root, so that "./fetcher.js" and "/fetcher.js" are one module.
const ROOT = "https://app.example/worker.js";
const URLS = [ROOT, `${ROOT}?build=b`];

/** Announcements with distinct ids, the rest drawn from small sets. */
function announcements(seed: number, count: number): Announcement[] {
  const r = rng(seed);
  return Array.from({ length: count }, (_, i) => {
    const fetcher = r.pick(FETCHERS);
    return worker({
      id: `tscache-worker:${String(r.int(0, 9))}-${String(i)}`,
      lib: r.pick(LIBS),
      url: r.pick(URLS),
      startedAt: r.int(1, 4),
      ...(fetcher === undefined ? {} : { fetcher }),
    });
  });
}

describe("11: rank (N128)", () => {
  it("orders the library versions by semantic version, whatever the start times", () => {
    for (let low = 0; low < LIBS.length; low++) {
      for (let high = low + 1; high < LIBS.length; high++) {
        const older = worker({
          id: "z",
          lib: LIBS[low] as string,
          startedAt: 9,
        });
        const newer = worker({
          id: "a",
          lib: LIBS[high] as string,
          startedAt: 1,
        });
        expect([LIBS[high], outranks(newer, older)]).toEqual([
          LIBS[high],
          true,
        ]);
        expect([LIBS[low], outranks(older, newer)]).toEqual([LIBS[low], false]);
      }
    }
  });

  it("compares numeric prerelease identifiers beyond 2^53 exactly, by length and then digits (semver §11; gate round 5, R5-3)", () => {
    const higher = worker({
      id: "z",
      lib: "0.3.0-9007199254740993",
      startedAt: 1,
    });
    const lower = worker({
      id: "a",
      lib: "0.3.0-9007199254740992",
      startedAt: 9,
    });
    expect(outranks(higher, lower)).toBe(true);
    expect(outranks(lower, higher)).toBe(false);
    // A longer number is the larger one, whatever its digits.
    const longer = worker({ id: "a", lib: "0.3.0-10000000000000000000" });
    const shorter = worker({ id: "z", lib: "0.3.0-9999999999999999999" });
    expect(outranks(longer, shorter)).toBe(true);
    expect(outranks(shorter, longer)).toBe(false);
    // Leading zeros (not valid semver) do not count: 0010 is 10, above 9,
    // and equal to 10, where the later start decides.
    const padded = worker({ id: "a", lib: "0.3.0-0010", startedAt: 1 });
    const plain = worker({ id: "z", lib: "0.3.0-9", startedAt: 9 });
    expect(outranks(padded, plain)).toBe(true);
    expect(outranks(plain, padded)).toBe(false);
    const same = worker({ id: "z", lib: "0.3.0-10", startedAt: 9 });
    expect(outranks(same, padded)).toBe(true);
    expect(outranks(padded, same)).toBe(false);
  });

  // Gate round 6 (R6-4), the class: every numeric part of a version, core
  // and prerelease alike, compares exactly at any size through one rule.
  const BIG = "9007199254740992"; // 2^53
  const BIGGER = "9007199254740993"; // 2^53 + 1, the same Number as 2^53
  const PARTS: [string, (n: string) => string][] = [
    ["major", (n) => `${n}.0.0`],
    ["minor", (n) => `0.${n}.0`],
    ["patch", (n) => `0.3.${n}`],
    ["numeric prerelease identifier", (n) => `0.3.0-rc.${n}`],
  ];

  it.each(PARTS)(
    "compares the %s exactly at and above 2^53, in both directions (gate round 6, R6-4)",
    (_part, lib) => {
      const pairs = [
        [BIGGER, BIG],
        [BIG, "9007199254740991"],
        ["10000000000000000000", "9999999999999999999"],
      ];
      for (const [high, low] of pairs) {
        for (const [highStart, lowStart] of [
          [1, 9],
          [9, 1],
        ]) {
          const higher = worker({
            id: "a",
            lib: lib(high as string),
            startedAt: highStart as number,
          });
          const lower = worker({
            id: "z",
            lib: lib(low as string),
            startedAt: lowStart as number,
          });
          expect([lib(high as string), outranks(higher, lower)]).toEqual([
            lib(high as string),
            true,
          ]);
          expect([lib(low as string), outranks(lower, higher)]).toEqual([
            lib(low as string),
            false,
          ]);
        }
      }
    },
  );

  it.each(PARTS)(
    "reads leading zeros in the %s as the same number, so the start decides (gate round 6, R6-4)",
    (_part, lib) => {
      const padded = worker({
        id: "a",
        lib: lib(`000${BIGGER}`),
        startedAt: 1,
      });
      const plain = worker({ id: "z", lib: lib(BIGGER), startedAt: 9 });
      expect(outranks(plain, padded)).toBe(true);
      expect(outranks(padded, plain)).toBe(false);
      const below = worker({ id: "z", lib: lib(BIG), startedAt: 9 });
      expect(outranks(padded, below)).toBe(true);
      expect(outranks(below, padded)).toBe(false);
    },
  );

  it("ranks a release above each of its prereleases, at any size (gate round 6, R6-4)", () => {
    const core = `${BIGGER}.${BIGGER}.${BIGGER}`;
    const release = worker({ id: "a", lib: core, startedAt: 1 });
    for (const pre of ["0", BIGGER, "rc.1", `rc.${BIGGER}`, "zzz"]) {
      const prerelease = worker({
        id: "z",
        lib: `${core}-${pre}`,
        startedAt: 9,
      });
      expect([pre, outranks(release, prerelease)]).toEqual([pre, true]);
      expect([pre, outranks(prerelease, release)]).toEqual([pre, false]);
      // Its own core one above 2^53 lower ranks below it, prerelease or not.
      const lowerCore = worker({
        id: "z",
        lib: `${BIGGER}.${BIGGER}.${BIG}`,
        startedAt: 9,
      });
      expect(outranks(prerelease, lowerCore)).toBe(true);
    }
  });

  it("for one library takes the later start, and for one start the greater id", () => {
    const first = worker({ id: "b", startedAt: 1 });
    expect(outranks(worker({ id: "a", startedAt: 2 }), first)).toBe(true);
    expect(outranks(first, worker({ id: "a", startedAt: 2 }))).toBe(false);
    expect(outranks(worker({ id: "c", startedAt: 1 }), first)).toBe(true);
    expect(outranks(first, worker({ id: "c", startedAt: 1 }))).toBe(false);
    // Build metadata takes no part in the order: the start decides.
    const built = worker({ id: "a", lib: "0.3.0+build.7", startedAt: 2 });
    expect(outranks(built, first)).toBe(true);
    expect(outranks(first, built)).toBe(false);
  });

  it.each([1, 0xc0ffee, 0xdeadbeef])(
    "is a strict total order on workers with different ids (seed %i)",
    (seed) => {
      const workers = announcements(seed, 40);
      for (const a of workers) {
        expect(outranks(a, a)).toBe(false);
        for (const b of workers) {
          if (a === b) continue;
          // Antisymmetric and total: both sides of a pair agree on one winner.
          expect(outranks(a, b)).toBe(!outranks(b, a));
          for (const c of workers) {
            if (outranks(a, b) && outranks(b, c)) {
              expect(outranks(a, c)).toBe(true);
            }
          }
        }
      }
    },
  );
});

describe("12: same generation (N140)", () => {
  it.each([1, 0xc0ffee, 0xdeadbeef])(
    "holds exactly for one script, one library and compatible fetchers (seed %i)",
    (seed) => {
      const workers = announcements(seed, 40);
      // An independent oracle: both fetcher strings of the sets name one URL.
      const module = (w: Announcement) =>
        w.fetcher === undefined ? undefined : w.fetcher.replace(/^\.?\//, "");
      for (const a of workers) {
        for (const b of workers) {
          const fa = module(a);
          const fb = module(b);
          const expected =
            a.url === b.url &&
            a.lib === b.lib &&
            (fa === undefined || fb === undefined || fa === fb);
          expect(sameGeneration(a, b)).toBe(expected);
          expect(sameGeneration(b, a)).toBe(expected);
        }
      }
    },
  );

  it("takes two strings that resolve to one URL against the worker's as equal", () => {
    const a = worker({ id: "a", fetcher: "./fetcher.js" });
    const b = worker({ id: "b", fetcher: "/dist/fetcher.js" });
    expect(sameGeneration(a, b)).toBe(true);
    expect(sameGeneration(a, worker({ id: "c", fetcher: "/fetcher.js" }))).toBe(
      false,
    );
  });

  it("ranks two worker builds with one key: a different url is another generation", () => {
    const a = worker({ id: "a", fetcher: "/fetcher.js" });
    const b = worker({
      id: "b",
      fetcher: "/fetcher.js",
      url: `${url}?build=b`,
    });
    expect(sameGeneration(a, b)).toBe(false);
    expect(outranks(b, a)).toBe(true);
  });
});

/** A worker on the bus, with what its hooks were called with. */
function joined(
  bus: ReturnType<typeof fakeChannels>,
  self: Omit<Announcement, "fetcher">,
) {
  const superseded: string[] = [];
  const cleared: string[] = [];
  const generations = new Generations(bus.open(), self, {
    superseded: (lib) => superseded.push(lib),
    clearAll: (clearId) => cleared.push(clearId),
  });
  return { generations, superseded, cleared };
}

describe("14: announce and present (N127)", () => {
  it("posts one announce, with its url and resolved fetcher, at its first init and none later", () => {
    const bus = fakeChannels();
    const a = joined(
      bus,
      worker({ id: "a", name: "tscache:0.3.0:./fetcher.js" }),
    );
    expect(bus.posts).toEqual([]);
    a.generations.announce("./fetcher.js");
    a.generations.announce("./fetcher.js");
    a.generations.announce(undefined);
    expect(bus.posts).toEqual([
      {
        t: "announce",
        v: 1,
        id: "a",
        lib: "0.3.0",
        url,
        fetcher: "https://app.example/dist/fetcher.js",
        name: "tscache:0.3.0:./fetcher.js",
        startedAt: 1000,
      },
    ]);
  });

  it("announces no fetcher when its first connection named none", () => {
    const bus = fakeChannels();
    joined(bus, worker({ id: "a" })).generations.announce(undefined);
    expect(bus.posts).toEqual([
      { t: "announce", v: 1, id: "a", lib: "0.3.0", url, startedAt: 1000 },
    ]);
    // No key at all, not one holding undefined, which a worker of this
    // release would take as malformed.
    expect(Object.keys(bus.posts[0] as object).sort()).toEqual([
      "id",
      "lib",
      "startedAt",
      "t",
      "url",
      "v",
    ]);
  });

  it("answers another worker's announce with one present, and never its own messages", () => {
    const bus = fakeChannels();
    const a = joined(bus, worker({ id: "a" }));
    a.generations.announce("/fetcher.js");
    const b = joined(bus, worker({ id: "b" }));
    b.generations.announce("/fetcher.js");
    expect(bus.posts.map(({ t, id }) => [t, id])).toEqual([
      ["announce", "a"],
      ["announce", "b"],
      ["present", "a"],
    ]);
    // Same generation: neither is superseded.
    expect([a.superseded, b.superseded]).toEqual([[], []]);
    // A message that carries the worker's own id is not answered or compared.
    const posted = (id: string) => bus.posts.filter((m) => m.id === id).length;
    const before = posted("b");
    bus.open().postMessage({ ...bus.posts[1], startedAt: 5000, lib: "9.0.0" });
    expect(posted("b")).toBe(before + 1);
    expect(b.superseded).toEqual([]);
  });

  it("neither answers nor compares before its own announce", () => {
    const bus = fakeChannels();
    const late = joined(bus, worker({ id: "late", lib: "0.2.0" }));
    const a = joined(bus, worker({ id: "a" }));
    a.generations.announce("/fetcher.js");
    expect(bus.posts.map(({ t, id }) => [t, id])).toEqual([["announce", "a"]]);
    expect(late.superseded).toEqual([]);

    // Its own announce brings the present of the worker that is running.
    late.generations.announce("/fetcher.js");
    expect(bus.posts.map(({ t, id }) => [t, id])).toEqual([
      ["announce", "a"],
      ["announce", "late"],
      ["present", "a"],
    ]);
    expect(late.superseded).toEqual(["0.3.0"]);
    expect(a.superseded).toEqual([]);
  });

  it("ignores a message with an unknown t or v, or a field of the wrong type", () => {
    const bus = fakeChannels();
    const a = joined(bus, worker({ id: "a" }));
    a.generations.announce("/fetcher.js");
    const before = bus.posts.length;
    const other = bus.open();
    const newer = {
      t: "announce",
      v: 1,
      id: "n",
      lib: "9.0.0",
      url,
      startedAt: 9,
    };
    for (const message of [
      null,
      "announce",
      { ...newer, v: 2 },
      { ...newer, t: "hello" },
      { ...newer, t: undefined },
      { ...newer, id: 7 },
      { ...newer, lib: 9 },
      { ...newer, url: undefined },
      { ...newer, startedAt: "9" },
      { ...newer, startedAt: Number.NaN },
      { t: "clearAll", v: 2, id: "n", clear: "x" },
      { t: "clearAll", v: 1, id: "n" },
      { t: "clearAll", v: 1, id: "n", clear: 7 },
      { t: "clearAll", v: 1, id: 7, clear: "x" },
    ]) {
      other.postMessage(message);
    }
    const answers = bus.posts
      .slice(before)
      .filter((m) => (m as { id?: unknown } | null)?.id === "a");
    expect(answers).toEqual([]);
    expect(a.superseded).toEqual([]);
    expect(a.cleared).toEqual([]);
    // The well-formed one is answered and supersedes.
    other.postMessage(newer);
    expect(bus.posts.at(-1)).toMatchObject({ t: "present", id: "a" });
    expect(a.superseded).toEqual(["9.0.0"]);
  });

  // Treated as absent, a malformed optional field would rank the sender as
  // another, newer generation and supersede this worker for its life (gate
  // round 3, R3-1). Each such message is ignored: not answered, not compared.
  it.each(
    ["announce", "present"].flatMap((t) =>
      [
        { fetcher: 123 },
        { fetcher: { href: "/fetcher.js" } },
        { fetcher: null },
        // A present key holds a string: structured clone keeps an undefined
        // property, and it is not an absent one (gate round 4, R4-1).
        { fetcher: undefined },
        { name: 7 },
        { name: ["tscache:9.0.0:"] },
        { name: null },
        { name: undefined },
        { served: 7 },
        { served: null },
        { served: undefined },
      ].map((malformed) => ({ t, malformed })),
    ),
  )("ignores a $t with $malformed", ({ t, malformed }) => {
    const bus = fakeChannels();
    const a = joined(bus, worker({ id: "a" }));
    a.generations.announce("/fetcher.js");
    const before = bus.posts.length;
    const other = bus.open();
    const newer = { v: 1, id: "n", lib: "9.0.0", url, startedAt: 9 };
    other.postMessage({ ...newer, t, ...malformed });
    const answers = bus.posts
      .slice(before)
      .filter((m) => (m as { id?: unknown } | null)?.id === "a");
    expect(answers).toEqual([]);
    expect(a.superseded).toEqual([]);
    // The same message with both fields well formed is taken.
    other.postMessage({
      ...newer,
      t,
      fetcher: "/fetcher.js",
      name: "tscache:9.0.0:/fetcher.js",
    });
    expect(a.superseded).toEqual(["9.0.0"]);
  });

  it("is superseded once, by the first higher-ranked worker of another generation", () => {
    const bus = fakeChannels();
    const a = joined(bus, worker({ id: "a" }));
    a.generations.announce("/fetcher.js");
    const b = joined(bus, worker({ id: "b", startedAt: 2000 }));
    b.generations.announce("/fetcher-b.js");
    const c = joined(bus, worker({ id: "c", lib: "0.4.0", startedAt: 1 }));
    c.generations.announce("/fetcher-b.js");
    // b started later than a; c's library is higher than both.
    expect(a.superseded).toEqual(["0.3.0"]);
    expect(b.superseded).toEqual(["0.4.0"]);
    expect(c.superseded).toEqual([]);
  });

  it("warns once in development on a worker of its generation under another key, and sends no event", () => {
    vi.stubEnv("NODE_ENV", "development");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bus = fakeChannels();
    const a = joined(
      bus,
      worker({ id: "a", name: "tscache:0.3.0:/fetcher.js" }),
    );
    a.generations.announce("/fetcher.js");
    // A closing worker's successor has the same key: nothing to say.
    const successor = joined(
      bus,
      worker({ id: "s", name: "tscache:0.3.0:/fetcher.js", startedAt: 2000 }),
    );
    successor.generations.announce("/fetcher.js");
    expect(warn).not.toHaveBeenCalled();

    // A page without a fetcher has another key and is one generation.
    const plain = joined(
      bus,
      worker({ id: "p", name: "tscache:0.3.0:", startedAt: 3000 }),
    );
    plain.generations.announce(undefined);
    // a and its successor each warn of `plain`, and `plain` of the first it hears.
    expect(warn).toHaveBeenCalledTimes(3);
    expect(warn.mock.calls[0]?.[0]).toContain('"tscache:0.3.0:/fetcher.js"');
    expect(warn.mock.calls[0]?.[0]).toContain('"tscache:0.3.0:"');
    expect([a.superseded, successor.superseded, plain.superseded]).toEqual([
      [],
      [],
      [],
    ]);
    // Once per worker: a second such worker prints nothing more in `a`.
    const other = joined(
      bus,
      worker({ id: "q", name: "tscache:0.3.0:./fetcher.js", startedAt: 4000 }),
    );
    other.generations.announce("./fetcher.js");
    expect(warn).toHaveBeenCalledTimes(4);
  });

  it("prints nothing in a production build", () => {
    vi.stubEnv("NODE_ENV", "production");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bus = fakeChannels();
    joined(bus, worker({ id: "a", name: "one" })).generations.announce("/f.js");
    joined(bus, worker({ id: "b", name: "two" })).generations.announce(
      undefined,
    );
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("16: clearAll on the channel (N135)", () => {
  it("hands another worker's clear ids to the hook, before its own announce too, and not its own posts", () => {
    const bus = fakeChannels();
    const a = joined(bus, worker({ id: "a" }));
    const b = joined(bus, worker({ id: "b" }));
    b.generations.postClear("b:1");
    b.generations.postClear("b:1");
    expect(bus.posts).toEqual([
      { t: "clearAll", v: 1, id: "b", clear: "b:1" },
      { t: "clearAll", v: 1, id: "b", clear: "b:1" },
    ]);
    expect(a.cleared).toEqual(["b:1", "b:1"]);
    expect(b.cleared).toEqual([]);
  });

  it("a posting hosting opens the channel at the first post and closes it after the second", () => {
    const bus = fakeChannels();
    bus.install();
    const a = joined(bus, worker({ id: "a" }));
    const post = clearPoster();
    expect(bus.counts).toEqual({ opened: 1, open: 1 });

    post?.("logout");
    expect(bus.counts).toEqual({ opened: 2, open: 2 });
    post?.("other");
    expect(bus.counts).toEqual({ opened: 3, open: 3 });
    post?.("logout");
    expect(bus.counts).toEqual({ opened: 3, open: 2 });
    post?.("other");
    expect(bus.counts).toEqual({ opened: 3, open: 1 });

    expect(a.cleared).toEqual(["logout", "other", "logout", "other"]);
    const ids = new Set(bus.posts.map(({ id }) => id));
    expect(ids.size).toBe(1);
    expect([...ids][0]).toMatch(/^[0-9a-f]{32}$/);
    // The next clear opens a channel of its own.
    post?.("again");
    expect(bus.counts).toEqual({ opened: 4, open: 2 });
  });

  it("there is no poster in a realm without BroadcastChannel", () => {
    expect(clearPoster()).toBeUndefined();
  });
});

describe("39: fetchers resolve against the served URL", () => {
  const served = "https://app.example/assets/worker.js";
  const script = "https://app.example/v1/worker.js";

  // Accept the optional constructor URL while exercising the current method on main.
  const announce: (
    this: Generations,
    fetcher: string | undefined,
    script?: string,
  ) => void = Generations.prototype.announce;

  it("39a: announces the constructor URL and resolves the fetcher against the served URL", () => {
    const bus = fakeChannels();
    const a = joined(bus, worker({ url: served }));
    announce.call(a.generations, "./fetcher.js", script);
    expect(bus.posts).toMatchObject([
      {
        t: "announce",
        url: script,
        fetcher: "https://app.example/assets/fetcher.js",
      },
    ]);
  });

  it("39b: answers a peer with the constructor URL and the late fetcher resolved against the served URL", () => {
    const bus = fakeChannels();
    const a = joined(bus, worker({ id: "a", url: served }));
    announce.call(a.generations, undefined, script);
    a.generations.fetcherLoaded("./late.js");
    bus.open().postMessage({ ...worker({ id: "b" }), t: "announce", v: 1 });

    expect(bus.posts.map(({ t }) => t)).toEqual([
      "announce",
      "announce",
      "present",
    ]);
    expect(bus.posts[2]).toMatchObject({
      t: "present",
      url: script,
      fetcher: "https://app.example/assets/late.js",
    });
  });

  it("39c: uses the served URL for both when no constructor URL is given", () => {
    const bus = fakeChannels();
    joined(bus, worker({ url: served })).generations.announce("./fetcher.js");
    expect(bus.posts).toMatchObject([
      {
        t: "announce",
        url: served,
        fetcher: "https://app.example/assets/fetcher.js",
      },
    ]);
  });

  it.each([
    {
      label:
        "supersedes across different constructor URLs of the same served script",
      otherServed: served,
      otherScript: "https://app.example/v2/worker.js",
      superseded: ["0.3.0"],
    },
    {
      label:
        "keeps both workers of one constructor URL with different served scripts",
      otherServed: "https://app.example/assets/worker-b.js",
      otherScript: script,
      superseded: [],
    },
  ])("39d: $label", ({ otherServed, otherScript, superseded }) => {
    const bus = fakeChannels();
    const a = joined(bus, worker({ id: "a", url: served, startedAt: 1 }));
    const b = joined(bus, worker({ id: "b", url: otherServed, startedAt: 2 }));
    announce.call(a.generations, undefined, script);
    announce.call(b.generations, undefined, otherScript);
    expect([a.superseded, b.superseded]).toEqual([superseded, []]);
  });
});

describe("step 158, pre-review 1: pages with and without a constructor URL", () => {
  // A page of 0.2.0 (or an unnamed worker of the same script) sends no
  // `script`, so its worker knows only its served URL; a page of 0.3.0 at a
  // redirected constructor URL sends one. The browser routes both by the
  // constructor URL, but only one of the two announcements can name it, so
  // they compare on the served URL, as main does.
  const served = "https://app.example/assets/worker.js";
  const script = "https://app.example/worker.js";

  it("announces the served URL beside the constructor URL, and only with one", () => {
    const bus = fakeChannels();
    joined(bus, worker({ id: "a", url: served })).generations.announce(
      "./fetcher.js",
      script,
    );
    joined(bus, worker({ id: "b", url: served })).generations.announce(
      "./fetcher.js",
    );
    expect(bus.posts).toMatchObject([
      { t: "announce", id: "a", url: script, served },
      { t: "announce", id: "b", url: served },
      { t: "present", id: "a", url: script, served },
    ]);
    expect(bus.posts[1]).not.toHaveProperty("served");
  });

  it("compares on the constructor URL when both carry one, else on the served URL", () => {
    const withScript = worker({ id: "a", url: script, served });
    const without = worker({ id: "b", url: served });
    expect(sameGeneration(withScript, without)).toBe(true);
    expect(sameGeneration(without, withScript)).toBe(true);
    // Both name a constructor URL: two of them are two generations (R11-2).
    const other = worker({ id: "c", url: `${script}?v=2`, served });
    expect(sameGeneration(withScript, other)).toBe(false);
    // One constructor URL of two served scripts stays one generation.
    const moved = worker({ id: "d", url: script, served: `${served}?b` });
    expect(sameGeneration(withScript, moved)).toBe(true);
    // Without a constructor URL on one side, another served URL is another.
    expect(sameGeneration(moved, without)).toBe(false);
  });

  it("resolves an announced relative fetcher against the served URL", () => {
    const a = worker({ id: "a", url: script, served, fetcher: "./f.js" });
    const b = worker({ id: "b", url: served, fetcher: "/assets/f.js" });
    expect(sameGeneration(a, b)).toBe(true);
  });

  it.each([
    { label: "the script worker first", scriptFirst: true },
    { label: "the script-less worker first", scriptFirst: false },
  ])(
    "keeps both workers at one redirected URL with equal lib ($label)",
    ({ scriptFirst }) => {
      const bus = fakeChannels();
      const a = joined(bus, worker({ id: "a", url: served, startedAt: 1 }));
      const b = joined(bus, worker({ id: "b", url: served, startedAt: 2 }));
      const withScript = () => a.generations.announce("/fetcher.js", script);
      const without = () => b.generations.announce("/fetcher.js");
      if (scriptFirst) {
        withScript();
        without();
      } else {
        without();
        withScript();
      }
      expect([a.superseded, b.superseded]).toEqual([[], []]);
    },
  );

  it("keeps a worker beside an announcement that has only a url (a build before step 158)", () => {
    const bus = fakeChannels();
    const a = joined(bus, worker({ id: "a", url: served, startedAt: 1 }));
    a.generations.announce("/fetcher.js", script);
    bus.open().postMessage({
      t: "announce",
      v: 1,
      id: "old",
      lib: "0.3.0",
      url: served,
      fetcher: "https://app.example/fetcher.js",
      startedAt: 9,
    });
    expect(bus.posts.at(-1)).toMatchObject({ t: "present", id: "a" });
    expect(a.superseded).toEqual([]);
  });
});
