import { describe, expect, it, vi } from "vitest";
import { Engine } from "../src/engine/engine";
import { durably, Persister } from "../src/persist/persister";
import type { PageRecord } from "../src/persist/records";
import type { PersistStore, WritePlan } from "../src/persist/store";
import { MemoryStore } from "./persist-memory-store";
import {
  allPages,
  batch,
  config,
  deletionLayout,
  fixture,
  requireCache,
  requirePage,
} from "./persist-test-helpers";

async function idbFactory(): Promise<IDBFactory> {
  const { IDBFactory: Factory } = await import("fake-indexeddb");
  return new Factory();
}
async function openIdbStore(
  factory: IDBFactory,
  options?: { name?: string; ifExists?: boolean },
): Promise<PersistStore | undefined> {
  const adapter = await import("../src/persist/idb-store");
  return adapter.openIdbStore(factory, options);
}

function conformance(label: string, make: () => Promise<PersistStore>): void {
  describe(`${label}: PersistStore §4.10.3`, () => {
    it("unknown reads empty; records, negative pages, masks, buffers and NaN survive", async () => {
      const s = await make();
      try {
        expect(await s.read("missing")).toEqual({
          cache: undefined,
          pages: [],
        });
        const data = fixture({}, [-1, 0, 4]);
        const page = requirePage(data, 1);
        const field = page.snapshot.segments[0]?.fields[0];
        if (field === undefined) throw new Error("fixture missing field");
        new Float64Array(field.data)[0] = Number.NaN;
        await s.write("persist", {
          deletePages: [],
          putPages: [...data.pages].reverse(),
          putCache: requireCache(data),
          strict: false,
        });
        expect(await s.read("persist")).toEqual(data);
        expect(
          (await s.read("persist")).pages.map((p: PageRecord) => p.page),
        ).toEqual([-1, 0, 1]);
        expect(
          requirePage(await s.read("persist"), 1).snapshot.segments[0]?.mask,
        ).toBeInstanceOf(Uint8Array);
        expect(
          requirePage(await s.read("persist"), 1).snapshot.segments[0]
            ?.fields[0]?.data,
        ).toBeInstanceOf(ArrayBuffer);
      } finally {
        s.close();
      }
    });
    it("page ranges include both ends, infinities and each overlap only once", async () => {
      const s = await make();
      try {
        const data = fixture({}, [-8, -4, 0, 4, 8]);
        await s.write("persist", {
          deletePages: [],
          putPages: data.pages,
          putCache: requireCache(data),
          strict: false,
        });
        for (const [ranges, expected] of [
          [[{ start: -1, end: 1 }], [-1, 0, 1]],
          [
            [
              { start: -Infinity, end: -1 },
              { start: -1, end: 0 },
            ],
            [-2, -1, 0],
          ],
          [[{ start: 1, end: Infinity }], [1, 2]],
          [[], []],
        ] as const)
          expect(
            (await s.read("persist", [...ranges])).pages.map(
              (p: PageRecord) => p.page,
            ),
          ).toEqual(expected);
        await s.write("persist", {
          deletePages: [{ start: -1, end: 0 }],
          putPages: [requirePage(data, 2)],
          putCache: requireCache(data),
          strict: true,
        });
        expect(
          (await s.read("persist")).pages.map((p: PageRecord) => p.page),
        ).toEqual([-2, 0, 1, 2]);
      } finally {
        s.close();
      }
    });
    it("deletes then replaces pages atomically, null deletes the cache only; other ids stay", async () => {
      const s = await make();
      try {
        const a = fixture();
        const b = fixture({ id: "other" });
        for (const [id, data] of [
          ["persist", a],
          ["other", b],
        ] as const)
          await s.write(id, {
            deletePages: [],
            putPages: data.pages,
            putCache: requireCache(data),
            strict: false,
          });
        const replacement = requirePage(a, 1);
        await s.write("persist", {
          deletePages: allPages,
          putPages: [replacement],
          putCache: null,
          strict: true,
        });
        expect(await s.read("persist")).toEqual({
          cache: undefined,
          pages: [replacement],
        });
        expect(await s.read("other")).toEqual(b);
        await s.clearAll();
        expect(await s.read("persist")).toEqual({
          cache: undefined,
          pages: [],
        });
        expect(await s.read("other")).toEqual({ cache: undefined, pages: [] });
      } finally {
        s.close();
      }
    });
    it("C13: undefined putCache leaves an existing record or its absence intact", async () => {
      const s = await make();
      try {
        const data = fixture({}, [0, 4, 8]);
        await s.write("persist", {
          deletePages: [],
          putPages: data.pages,
          putCache: requireCache(data),
          strict: false,
        });
        const replacement = requirePage(fixture({}, [5]), 0);
        await s.write("persist", {
          deletePages: [{ start: 0, end: 1 }],
          putPages: [replacement],
          putCache: undefined,
          strict: true,
        });
        expect(await s.read("persist")).toEqual({
          cache: data.cache,
          pages: [replacement, requirePage(data, 2)],
        });

        await s.write("missing", {
          deletePages: allPages,
          putPages: [],
          putCache: undefined,
          strict: true,
        });
        expect(await s.read("missing")).toEqual({
          cache: undefined,
          pages: [],
        });
        if (s instanceof MemoryStore)
          expect(s.caches.has("missing")).toBe(false);
      } finally {
        s.close();
      }
    });
    it("S1.1: a layout-checked deletion uses the cache record from its own transaction", async () => {
      const store = await make();
      try {
        const original = fixture({}, [0, 4, 8]);
        const replacement = fixture(
          { segmentSlotCap: 8, version: "v2", finalizedUntil: 32 },
          [0, 8],
        );
        const other = fixture({ id: "other" });
        const replace = (id: string, data: typeof original) =>
          store.write(id, {
            deletePages: allPages,
            putPages: data.pages,
            putCache: requireCache(data),
            strict: false,
          });
        const { config, format } = requireCache(original);
        const plan: WritePlan = {
          deleteAllOnConfigMismatch: { config, format },
          deletePages: [{ start: 1, end: 1 }],
          putPages: [],
          putCache: undefined,
          strict: true,
        };

        await replace("other", other);
        await replace("persist", original);
        await store.write("persist", plan);
        expect(await store.read("persist")).toEqual({
          cache: original.cache,
          pages: [requirePage(original, 0), requirePage(original, 2)],
        });

        // The newer write follows the deletion transaction. A separate
        // lookup could let this replacement slip between lookup and deletion.
        const deletion = store.write("persist", plan);
        await Promise.all([deletion, replace("persist", replacement)]);
        expect(await store.read("persist")).toEqual(replacement);

        const transactions =
          store instanceof MemoryStore
            ? undefined
            : vi.spyOn(
                (await import("fake-indexeddb")).IDBDatabase.prototype,
                "transaction",
              );
        try {
          await store.write("persist", plan);
          if (transactions !== undefined)
            expect(transactions.mock.calls.map(([, mode]) => mode)).toEqual([
              "readwrite",
            ]);
        } finally {
          transactions?.mockRestore();
        }
        expect(await store.read("persist")).toEqual({
          cache: replacement.cache,
          pages: [],
        });
        expect(await store.read("other")).toEqual(other);
      } finally {
        store.close();
      }
    });

    it("R1-1: a superseded deletion with no cache record removes every page of that cache", async () => {
      const store = await make();
      try {
        const orphaned = fixture({ segmentSlotCap: 2 }, [0, 9]);
        const other = fixture({ id: "other" });
        await store.write("persist", {
          deletePages: [],
          putPages: orphaned.pages,
          putCache: null,
          strict: true,
        });
        await store.write("other", {
          deletePages: [],
          putPages: other.pages,
          putCache: requireCache(other),
          strict: false,
        });
        expect(await store.read("persist")).toEqual({
          cache: undefined,
          pages: orphaned.pages,
        });

        // The read queues behind the write while its layout lookup is pending.
        const deletion = store.write("persist", {
          deleteAllOnConfigMismatch: deletionLayout(),
          deletePages: [{ start: 2, end: 2 }],
          putPages: [],
          putCache: undefined,
          strict: true,
        });
        const [, after] = await Promise.all([deletion, store.read("persist")]);
        expect(await store.read("other")).toEqual(other);
        expect(after.cache).toBeUndefined();
        expect(after.pages.map(({ page }) => page)).toEqual([]);
      } finally {
        store.close();
      }
    });

    it("DataCloneError stores none of a plan, including its preceding deletions", async () => {
      const s = await make();
      try {
        const data = fixture();
        await s.write("persist", {
          deletePages: [],
          putPages: data.pages,
          putCache: requireCache(data),
          strict: false,
        });
        const bad = { ...requireCache(data), uncloneable: () => {} };
        await expect(
          s.write("persist", {
            deletePages: allPages,
            putPages: [],
            putCache: bad,
            strict: true,
          }),
        ).rejects.toMatchObject({ name: "DataCloneError" });
        expect(await s.read("persist")).toEqual(data);
      } finally {
        s.close();
      }
    });
    it("copies inputs at write and outputs at read", async () => {
      const s = await make();
      try {
        const data = fixture();
        const expected = structuredClone(data);
        const plan: WritePlan = {
          deletePages: [],
          putPages: data.pages,
          putCache: requireCache(data),
          strict: false,
        };
        const pending = s.write("persist", plan);
        (requireCache(data).config as { interval: number }).interval = 17;
        requirePage(data).snapshot.coverage.length = 0;
        await pending;
        expect(await s.read("persist")).toEqual(expected);
        const output = await s.read("persist");
        requirePage(output).snapshot.segments[0]?.mask?.fill(0);
        const field = requirePage(output).snapshot.segments[0]?.fields[0];
        if (field !== undefined) new Uint8Array(field.data).fill(0);
        requireCache(output).config.fields.value = "i8";
        expect(await s.read("persist")).toEqual(expected);
        // With deletions the store has a walk to make before its puts; the
        // inputs are still copied when write() is called, not when it ends.
        const replacement = structuredClone(requirePage(expected, 1));
        const cache = structuredClone(requireCache(expected));
        const replaced = {
          cache: structuredClone(cache),
          pages: [structuredClone(replacement)],
        };
        const replacing = s.write("persist", {
          deletePages: allPages,
          putPages: [replacement],
          putCache: cache,
          strict: true,
        });
        (cache.config as { interval: number }).interval = 17;
        replacement.snapshot.coverage.length = 0;
        replacement.snapshot.segments[0]?.mask?.fill(0);
        await replacing;
        expect(await s.read("persist")).toEqual(replaced);
      } finally {
        s.close();
      }
    });
    it("close makes read/write/clearAll reject InvalidStateError", async () => {
      const s = await make();
      s.close();
      await expect(s.read("persist")).rejects.toMatchObject({
        name: "InvalidStateError",
      });
      await expect(
        s.write("persist", {
          deletePages: [],
          putPages: [],
          putCache: null,
          strict: true,
        }),
      ).rejects.toMatchObject({ name: "InvalidStateError" });
      await expect(s.clearAll()).rejects.toMatchObject({
        name: "InvalidStateError",
      });
    });
  });
}
conformance("MemoryStore", async () => new MemoryStore());
conformance("IndexedDB", async () => {
  const store = await openIdbStore(await idbFactory());
  if (store === undefined) throw new Error("normal open must return store");
  return store;
});
function database(
  factory: IDBFactory,
  name: string,
  version: number,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = factory.open(name, version);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
describe("IndexedDB layout and lifecycle (§4.10.2–3)", () => {
  it.each([undefined, "custom-persist"])(
    "uses database %s, version 1 and exact unindexed key paths",
    async (name) => {
      const factory = await idbFactory();
      const store = await openIdbStore(
        factory,
        name === undefined ? undefined : { name },
      );
      const db = await database(factory, name ?? "tscache", 1);
      try {
        expect(db.name).toBe(name ?? "tscache");
        expect(db.version).toBe(1);
        expect([...db.objectStoreNames]).toEqual(["caches", "pages"]);
        const tx = db.transaction(["caches", "pages"]);
        expect(tx.objectStore("caches").keyPath).toBe("cacheId");
        expect(tx.objectStore("pages").keyPath).toEqual(["cacheId", "page"]);
        expect([...tx.objectStore("pages").indexNames]).toEqual([]);
        expect([...tx.objectStore("caches").indexNames]).toEqual([]);
      } finally {
        db.close();
        store?.close();
      }
    },
  );
  it("ifExists creates nothing; an existing database opens", async () => {
    const factory = await idbFactory();
    expect(await openIdbStore(factory, { ifExists: true })).toBeUndefined();
    expect(await factory.databases()).toEqual([]);
    const first = await openIdbStore(factory);
    first?.close();
    const second = await openIdbStore(factory, { ifExists: true });
    expect(second).toBeDefined();
    second?.close();
  });
  it("a superseded per-cache deletion leaves an origin without a database empty", async () => {
    const factory = await idbFactory();
    const openStore = vi.fn((options?: { ifExists?: boolean }) =>
      openIdbStore(factory, options),
    );
    const engine = new Engine();
    const persister = new Persister(engine, openStore);
    const { id } = config();
    engine.cache(config());
    persister.supersede();
    await persister.open(id);
    engine.put(id, batch([4]));

    try {
      await durably(persister, id, () =>
        engine.invalidate(id, { start: 4, end: 4 }),
      );
      expect.soft(openStore.mock.calls).toEqual([[{ ifExists: true }]]);
      expect(await factory.databases()).toEqual([]);
    } finally {
      await persister.close();
    }
  });

  it("a newer database rejects VersionError", async () => {
    const factory = await idbFactory();
    (await database(factory, "tscache", 2)).close();
    await expect(openIdbStore(factory)).rejects.toMatchObject({
      name: "VersionError",
    });
  });
  it("versionchange closes the old store so an upgrade completes", async () => {
    const factory = await idbFactory();
    const store = await openIdbStore(factory);
    const newer = await database(factory, "tscache", 2);
    try {
      await expect(store?.read("persist")).rejects.toMatchObject({
        name: "InvalidStateError",
      });
    } finally {
      newer.close();
      store?.close();
    }
  });
  it("a connection the browser closes makes read/write/clearAll reject InvalidStateError", async () => {
    const { forceCloseDatabase } = await import("fake-indexeddb");
    const factory = await idbFactory();
    // The adapter keeps its connection private: take it from the open request.
    let db: IDBDatabase | undefined;
    const open = factory.open.bind(factory);
    factory.open = (name: string, version?: number) => {
      const request = open(name, version);
      request.addEventListener("success", () => {
        db = request.result;
      });
      return request;
    };
    const store = await openIdbStore(factory);
    if (store === undefined || db === undefined) {
      throw new Error("normal open must return store and connection");
    }
    const connection = db;
    const closed = new Promise<void>((resolve) => {
      connection.addEventListener("close", () => resolve());
    });
    // fake-indexeddb 6.2.7 types the parameter as the class (`typeof
    // FDBDatabase`); at run time it takes the connection, an instance.
    forceCloseDatabase(
      connection as unknown as Parameters<typeof forceCloseDatabase>[0],
    );
    await closed;
    await expect(store.read("persist")).rejects.toMatchObject({
      name: "InvalidStateError",
    });
    await expect(
      store.write("persist", {
        deletePages: [],
        putPages: [],
        putCache: null,
        strict: true,
      }),
    ).rejects.toMatchObject({ name: "InvalidStateError" });
    await expect(store.clearAll()).rejects.toMatchObject({
      name: "InvalidStateError",
    });
  });
});

describe("IndexedDB request failures (§4.10.3)", () => {
  it("an asynchronous request failure aborts the whole write, deletions included", async () => {
    const { IDBObjectStore: Store } = await import("fake-indexeddb");
    const store = await openIdbStore(await idbFactory());
    if (store === undefined) throw new Error("normal open must return store");
    const put = Store.prototype.put;
    try {
      const data = fixture();
      await store.write("persist", {
        deletePages: [],
        putPages: data.pages,
        putCache: requireCache(data),
        strict: false,
      });
      // One page put becomes an add of a key that exists: the request fails
      // asynchronously with a ConstraintError, after the deletions ran.
      let injected = false;
      Store.prototype.put = function (
        this: IDBObjectStore,
        value: unknown,
        key?: IDBValidKey,
      ) {
        if (this.name === "pages" && !injected) {
          injected = true;
          return this.add(value, key);
        }
        return put.call(this, value, key);
      } as typeof put;
      await expect(
        store.write("persist", {
          deletePages: [{ start: -1, end: 0 }],
          putPages: [requirePage(data, 2)],
          putCache: { ...requireCache(data), version: "next" },
          strict: true,
        }),
      ).rejects.toMatchObject({ name: "ConstraintError" });
      expect(injected).toBe(true);
      Store.prototype.put = put;
      expect(await store.read("persist")).toEqual(data);
    } finally {
      Store.prototype.put = put;
      store.close();
    }
  });
});

// Step 132 close-out, residual 2 (user decision #145 A): `failureOf` reports
// a value whose `message` getter throws as `{ Error, Error }`, which loses a
// quota error's name. The shipped adapter cannot reach that: every rejection
// it surfaces is a DOMException whose name and message read as strings. This
// test pins that guard for each way the adapter rejects.
describe("IndexedDB rejections keep a readable name and message (§4.10.6 Failures)", () => {
  it("an aborted write, an uncloneable plan, a closed store and a newer database", async () => {
    const { IDBObjectStore: Store } = await import("fake-indexeddb");
    const { failureOf } = await import("../src/persist/failure");
    const factory = await idbFactory();
    const store = await openIdbStore(factory);
    if (store === undefined) throw new Error("normal open must return store");
    const rejections: unknown[] = [];
    const caught = (error: unknown) => {
      rejections.push(error);
    };
    const put = Store.prototype.put;
    try {
      const data = fixture();
      const plan: WritePlan = {
        deletePages: [],
        putPages: data.pages,
        putCache: requireCache(data),
        strict: false,
      };
      await store.write("persist", plan);
      // A request that fails asynchronously aborts the transaction: the
      // path a quota or abort error takes (`settled`).
      Store.prototype.put = function (
        this: IDBObjectStore,
        value: unknown,
        key?: IDBValidKey,
      ) {
        return this.name === "pages"
          ? this.add(value, key)
          : put.call(this, value, key);
      } as typeof put;
      await store.write("persist", plan).catch(caught);
      Store.prototype.put = put;
      const bad = { ...requireCache(data), uncloneable: () => {} };
      await store
        .write("persist", { ...plan, putPages: [], putCache: bad })
        .catch(caught);
      store.close();
      await store.read("persist").catch(caught);
      await store.write("persist", plan).catch(caught);
      await store.clearAll().catch(caught);
    } finally {
      Store.prototype.put = put;
      store.close();
    }
    (await database(factory, "tscache", 2)).close();
    await openIdbStore(factory).catch(caught);
    expect(rejections.map((e) => failureOf(e).name)).toEqual([
      "ConstraintError",
      "DataCloneError",
      "InvalidStateError",
      "InvalidStateError",
      "InvalidStateError",
      "VersionError",
    ]);
    for (const error of rejections) {
      expect(error).toBeInstanceOf(DOMException);
      const { message } = error as DOMException;
      expect(typeof message).toBe("string");
      expect(failureOf(error)).toEqual({
        name: (error as DOMException).name,
        message,
      });
    }
  });
});

describe("MemoryStore controls used by the contracts (§4.10.3)", () => {
  it("injects the next n failures, then recovers; every-call failures are explicit", async () => {
    const s = new MemoryStore();
    s.fail("read", 2, "SecurityError", "denied");
    for (let i = 0; i < 2; i++)
      await expect(s.read("persist")).rejects.toMatchObject({
        name: "SecurityError",
        message: "denied",
      });
    expect(await s.read("persist")).toEqual({ cache: undefined, pages: [] });
    s.fail("clearAll", Infinity);
    for (let i = 0; i < 3; i++)
      await expect(s.clearAll()).rejects.toMatchObject({
        name: "UnknownError",
      });
    s.recover("clearAll");
    await s.clearAll();
    expect(s.log.map((c) => c.kind)).toEqual([
      "read",
      "read",
      "read",
      "clearAll",
      "clearAll",
      "clearAll",
      "clearAll",
    ]);
  });
  it("read gates hold the captured records; late results cannot read a later rewrite", async () => {
    const s = new MemoryStore();
    s.seed("persist", fixture({}, [0]));
    const gate = s.gate("read");
    const reading = s.read("persist");
    await gate.entered;
    await s.clearAll();
    gate.release();
    expect(await reading).toEqual(fixture({}, [0]));
    expect(s.records("persist")).toEqual({ cache: undefined, pages: [] });
  });
  it("a cleanup queued after a held abandoned write commits after it", async () => {
    const s = new MemoryStore();
    const data = fixture({}, [0]);
    const gate = s.gate("write");
    const old = s.write("persist", {
      deletePages: [],
      putPages: data.pages,
      putCache: requireCache(data),
      strict: false,
    });
    await gate.entered;
    const cleanup = s.write("persist", {
      deletePages: allPages,
      putPages: [],
      putCache: null,
      strict: true,
    });
    expect(
      s.log.filter((c) => c.kind === "write").every((c) => !c.settled),
    ).toBe(true);
    gate.release();
    await Promise.all([old, cleanup]);
    expect(s.records("persist")).toEqual({ cache: undefined, pages: [] });
  });
  it("a gate can reject a chosen call without changing records", async () => {
    const s = new MemoryStore();
    const data = fixture({}, [0]);
    s.seed("persist", data);
    const gate = s.gate("clearAll");
    const clearing = s.clearAll();
    const rejection = expect(clearing).rejects.toMatchObject({
      name: "QuotaExceededError",
    });
    await gate.entered;
    gate.reject(new DOMException("quota", "QuotaExceededError"));
    await rejection;
    expect(s.records("persist")).toEqual(data);
  });
});
