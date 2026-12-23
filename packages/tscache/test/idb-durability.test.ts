import { IDBDatabase, IDBFactory } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import { openIdbStore } from "../src/persist/idb-store";
import { fixture, requireCache } from "./persist-test-helpers";

// Implementer tests (step 192): a removal must be on disk before it is
// answered (architecture §4.10.3), which only the transaction's `durability`
// asks of the browser. The records look the same either way, so the option
// itself is what a test can see.

afterEach(() => vi.restoreAllMocks());

/** Runs `use` on an open store; returns the durability of each write it made. */
async function durabilities(
  use: (
    store: NonNullable<Awaited<ReturnType<typeof openIdbStore>>>,
  ) => Promise<void>,
): Promise<unknown[]> {
  const store = await openIdbStore(new IDBFactory());
  if (store === undefined) throw new Error("the store did not open");
  const transaction = vi.spyOn(IDBDatabase.prototype, "transaction");
  try {
    await use(store);
    return transaction.mock.calls
      .filter(([, mode]) => mode === "readwrite")
      .map(([, , options]) => options?.durability);
  } finally {
    store.close();
  }
}

it.each([
  { strict: true, durability: "strict" },
  { strict: false, durability: "relaxed" },
])(
  "a write with strict $strict asks for $durability durability",
  async ({ strict, durability }) => {
    const data = fixture({}, [0]);
    expect(
      await durabilities((store) =>
        store.write("persist", {
          deletePages: [],
          putPages: data.pages,
          putCache: requireCache(data),
          strict,
        }),
      ),
    ).toEqual([durability]);
  },
);

it("clearing every cache asks for strict durability", async () => {
  expect(await durabilities((store) => store.clearAll())).toEqual(["strict"]);
});
