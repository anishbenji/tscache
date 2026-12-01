import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { Engine } from "../src/engine/engine";
import { createServer } from "../src/entries/worker";
import * as orchestratorModule from "../src/orchestrator/orchestrator";
import { Generations } from "../src/rpc/generations";
import { PortClient } from "../src/rpc/port-client";
import { LIB_VERSION, type MessagePortLike } from "../src/rpc/protocol";
import type { RpcServer } from "../src/rpc/server";
import { deferred } from "./persist-memory-store";
import { fakeChannels } from "./workers-channel";

const { Orchestrator } = orchestratorModule;
const RELATIVE = "../../test/fixtures/fetcher-self-url.js";
const RELATIVE_GATED = "../../test/fixtures/fetcher-gated-self-url.js";
const workerUrl = "https://app.example/workers/w.js";
const workerRelativeUrl = new URL(RELATIVE, workerUrl).href;
const workerName = `tscache:${LIB_VERSION}:${RELATIVE}`;
const fetcherSource =
  "export default { async fetch() { return { timestamps: [], fields: {} }; } };";
const dataUrl = (source: string) =>
  `data:text/javascript,${encodeURIComponent(source)}`;

type Bus = ReturnType<typeof fakeChannels>;
const close: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
});

afterEach(() => {
  for (const dispose of close.splice(0).reverse()) dispose();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

afterAll(() => {
  Reflect.deleteProperty(globalThis, "__tscacheFetcherSelf");
  Reflect.deleteProperty(globalThis, "__tscacheGatedFetcherSelf");
});

function loadedUrl(key = "__tscacheFetcherSelf"): string {
  const url: unknown = Reflect.get(globalThis, key);
  if (typeof url !== "string") {
    throw new Error("The fetcher did not record the URL it was loaded from");
  }
  return url;
}

function shared(bus: Bus, name?: string): RpcServer {
  const channel = bus.open();
  close.push(() => channel.close());
  return createServer(undefined, undefined, undefined, false, {
    channel,
    url: workerUrl,
    startedAt: 1,
    ...(name === undefined ? {} : { name }),
  });
}

async function connect(server: RpcServer, module?: string) {
  const channel = new MessageChannel();
  const port = channel.port1 as MessagePortLike;
  server.attach(port);
  close.push(() => {
    server.detach(port);
    channel.port2.close();
  });
  const client = await PortClient.connect(
    channel.port2 as MessagePortLike,
    module === undefined ? {} : { fetcher: { module } },
  );
  close.push(() => client.dispose());
  const superseded: unknown[] = [];
  client.on((event) => {
    if (event.scope === "client" && event.event === "superseded") {
      superseded.push(event.payload);
    }
  });
  return { client, superseded };
}

/** A round trip delivers everything the server previously sent on this port. */
async function barrier(client: PortClient): Promise<void> {
  await client.request("cache", {
    id: "plain",
    interval: 1,
    fields: { value: "f64" },
    persist: false,
  });
}

function announcePeer(bus: Bus, module: string): void {
  const channel = bus.open();
  close.push(() => channel.close());
  const peer = new Generations(
    channel,
    {
      id: "peer",
      lib: LIB_VERSION,
      url: workerUrl,
      startedAt: 2,
      name: `tscache:${LIB_VERSION}:${module}`,
    },
    { superseded: () => {}, clearAll: () => {} },
  );
  peer.announce(module);
}

it("resolves load with the URL of the module it imported", async () => {
  const orchestrator = new Orchestrator(new Engine(), () => {});
  const url = await orchestrator.load({ module: RELATIVE });
  expect(url).toBe(loadedUrl());
});

it("resolves both pending loads of the same module with its URL", async () => {
  const orchestrator = new Orchestrator(new Engine(), () => {});
  const entered = deferred<void>();
  const release = deferred<void>();
  vi.stubGlobal("__tscacheIdentityGate", {
    entered: entered.resolve,
    wait: release.promise,
  });
  const module = dataUrl(`
    const gate = globalThis.__tscacheIdentityGate;
    gate.entered();
    await gate.wait;
    ${fetcherSource}
  `);

  const first = orchestrator.load({ module });
  await entered.promise;
  const second = orchestrator.load({ module });
  release.resolve();
  expect(await Promise.all([first, second])).toEqual([module, module]);
});

it("resolves both pending loads of a relative module with its imported URL", async () => {
  const orchestrator = new Orchestrator(new Engine(), () => {});
  const entered = deferred<void>();
  const release = deferred<void>();
  // afterEach's unstubAllGlobals removes the gate.
  vi.stubGlobal("__tscacheIdentityGate", {
    entered: entered.resolve,
    wait: release.promise,
  });

  const first = orchestrator.load({ module: RELATIVE_GATED });
  await entered.promise;
  // Joins the pending load: its answer comes from the join path.
  const second = orchestrator.load({ module: RELATIVE_GATED });
  release.resolve();
  const urls = await Promise.all([first, second]);

  const url = loadedUrl("__tscacheGatedFetcherSelf");
  expect(url).not.toBe(RELATIVE_GATED);
  expect(urls).toEqual([url, url]);
});

it("resolves a data URL load with the data URL itself", async () => {
  const orchestrator = new Orchestrator(new Engine(), () => {});
  const module = dataUrl(fetcherSource);
  await expect(orchestrator.load({ module })).resolves.toBe(module);
});

it("announces the URL of the imported fetcher", async () => {
  const bus = fakeChannels();
  const { client } = await connect(shared(bus, workerName), RELATIVE);
  await barrier(client);

  const announces = bus.posts.filter((post) => post.t === "announce");
  expect(announces).toHaveLength(1);
  expect(announces[0]?.fetcher).toBe(loadedUrl());
  expect(announces[0]?.fetcher).not.toBe(workerRelativeUrl);
});

it("supersedes the tab when a later worker loads the module at the worker-relative URL", async () => {
  const bus = fakeChannels();
  const tab = await connect(shared(bus, workerName), RELATIVE);
  announcePeer(bus, workerRelativeUrl);
  await barrier(tab.client);

  expect(tab.superseded).toEqual([{ lib: LIB_VERSION }]);
});

it("warns once and sends no superseded event when a later worker loads the same module", async () => {
  vi.stubEnv("NODE_ENV", "development");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const bus = fakeChannels();
  const tab = await connect(shared(bus, workerName), RELATIVE);
  announcePeer(bus, loadedUrl());
  await barrier(tab.client);

  expect(tab.superseded).toEqual([]);
  // Each worker can warn. Its own key is the first key in its message.
  const workerWarnings = warn.mock.calls.filter(
    ([message]) =>
      typeof message === "string" &&
      message.includes(`under the keys "${workerName}"`),
  );
  expect(workerWarnings).toHaveLength(1);
});

it("answers with the later imported fetcher of an unnamed worker and announces only once", async () => {
  const bus = fakeChannels();
  const server = shared(bus);
  const tab = await connect(server);
  await connect(server, RELATIVE);
  announcePeer(bus, "https://app.example/other-fetcher.js");
  await barrier(tab.client);

  const announces = bus.posts.filter(
    (post) => post.t === "announce" && post.id !== "peer",
  );
  expect(announces).toHaveLength(1);
  expect(announces[0]).not.toHaveProperty("fetcher");
  const presents = bus.posts.filter((post) => post.t === "present");
  expect(presents).toHaveLength(1);
  expect(presents[0]?.fetcher).toBe(loadedUrl());
  expect(tab.superseded).toEqual([{ lib: LIB_VERSION }]);
});

it("keeps the raw specifier when the import resolver throws", async () => {
  // Look up the new export at runtime so its absence fails only this case.
  const importedUrl: unknown = Reflect.get(orchestratorModule, "importedUrl");
  if (typeof importedUrl !== "function") {
    throw new Error("orchestrator.ts does not export importedUrl");
  }

  expect(
    importedUrl(RELATIVE, () => {
      throw new TypeError("import.meta.resolve is unavailable");
    }),
  ).toBe(RELATIVE);

  const url = "https://app.example/resolved-fetcher.js";
  expect(importedUrl(RELATIVE, () => url)).toBe(url);

  const orchestrator = new Orchestrator(new Engine(), () => {});
  await orchestrator.load({ module: RELATIVE });
  expect(importedUrl(RELATIVE)).toBe(loadedUrl());

  // The workers-channel fallback is pinned by generations.test.ts:
  // "posts one announce, with its url and resolved fetcher, at its first init and none later".
});
