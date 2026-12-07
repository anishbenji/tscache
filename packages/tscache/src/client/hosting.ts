/**
 * The three hostings (docs/architecture.md §2.1, §4.8): each yields a
 * connected PortClient or throws a HostingError, which the fallback chain
 * treats as "step down". Any other error propagates as is.
 */

import { nameFor, TscacheError } from "../errors";
import { lockManager, watchLifetimeLock } from "../rpc/lifetime";
import { PortClient } from "../rpc/port-client";
import {
  type FetcherConfig,
  LIB_VERSION,
  type MessagePortLike,
} from "../rpc/protocol";
import type { HostingMode } from "../types";

/**
 * A hosting could not be established (N25). `createClient` steps down to the
 * next hosting and, once it resolves, reports each step as a `modeFallback`
 * event on the client. It rejects with this error only when the last one,
 * in-process, fails because its chunk cannot be loaded; no step is reported
 * then.
 */
export class HostingError extends TscacheError {
  override name: string = nameFor(this, HostingError, "HostingError");
}

export interface Hosting {
  mode: HostingMode;
  client: PortClient;
  /**
   * Releases what this client owns (a dedicated worker, a queued lock
   * request); never a SharedWorker. Idempotent.
   */
  terminate(): void;
}

/** The worker-like globals, looked up at call time so tests can stub them. */
interface WorkerGlobals {
  SharedWorker?: new (
    url: string | object,
    options?: { type?: "module"; extendedLifetime?: boolean; name?: string },
  ) => { port: MessagePortLike } & ErrorSource;
  Worker?: new (
    url: string | URL,
    options?: { type?: "module" },
  ) => MessagePortLike & ErrorSource & { terminate(): void };
}

interface ErrorSource {
  addEventListener(type: "error", listener: (event: unknown) => void): void;
  removeEventListener(type: "error", listener: (event: unknown) => void): void;
}

/**
 * Completes the handshake. `timeoutMs` bounds only the wait for hello
 * (N25): once hello arrives the timer stops, and the rest (the worker
 * loading the fetcher module, init-ok or init-err) takes as long as it
 * takes. A worker `error` at any point before init-ok (script failed to
 * load, threw at top level) or the timeout aborts the handshake: its
 * listeners go and this side's port closes, so a late hello completes
 * nothing (the SharedWorker itself is untouched). `onHello` runs when hello
 * arrives, with `hello.lock` and a `fail` that aborts the handshake the same
 * way, for a failure only the hosting can see. `init` is what the init
 * carries: the fetcher config and, from a SharedWorker, its constructor URL.
 */
async function handshake(
  port: MessagePortLike,
  source: ErrorSource,
  init: { fetcher?: FetcherConfig; script?: string },
  timeoutMs: number,
  what: string,
  onHello?: (
    lock: string | undefined,
    fail: (error: HostingError) => void,
  ) => void,
): Promise<PortClient> {
  const controller = new AbortController();
  const onError = (event: unknown) => {
    controller.abort(
      new HostingError(`${what} failed to start: ${describe(event)}`),
    );
  };
  source.addEventListener("error", onError);
  const timer = setTimeout(
    () =>
      controller.abort(
        new HostingError(`${what} did not answer within ${timeoutMs} ms`),
      ),
    timeoutMs,
  );
  try {
    return await PortClient.connect(port, init, controller.signal, (lock) => {
      clearTimeout(timer);
      onHello?.(lock, (error) => controller.abort(error));
    });
  } finally {
    clearTimeout(timer);
    source.removeEventListener("error", onError);
  }
}

/** The message of a worker error event, if it has one. */
function describe(event: unknown): string {
  return typeof event === "object" && event !== null && "message" in event
    ? String((event as { message: unknown }).message)
    : "worker error";
}

function globals(): WorkerGlobals {
  return globalThis as unknown as WorkerGlobals;
}

/** The fetcher config as an init's field, absent when there is none. */
function withFetcher(fetcher: FetcherConfig | undefined): {
  fetcher?: FetcherConfig;
} {
  return fetcher === undefined ? {} : { fetcher };
}

/**
 * The URL the browser finds a SharedWorker by (step 158): `url` parsed as
 * the constructor parses it. In a document that is an anchor element's
 * `href`, which applies the document's base URL (a `<base href>` included)
 * and encodes the query in the document's encoding, as the constructor does
 * (security lane 1 of step 158); the anchor is made in the XHTML namespace,
 * so it is one in an SVG or other XML document too (round 1). Without a
 * document, `new URL` against `location.href`. Undefined when the URL does
 * not parse, a relative one without a base included, when `url` is a
 * TrustedScriptURL, which the constructor reads without converting it, so
 * a conversion here may differ (round 3), when a Trusted Types default
 * policy exists, since it may rewrite the URL the constructor uses
 * (round 1), and when a page whose origin is https (a frame that inherits
 * it counts, round 3) resolves an http URL, since a browser that upgrades
 * insecure requests opens the worker on the https URL (round 2): the worker
 * then announces the URL it was served from.
 */
function constructorUrl(url: string | object): string | undefined {
  if (typeof url !== "string") return undefined;
  const page = globalThis as {
    document?: { baseURI?: unknown; createElementNS?: unknown };
    location?: { href?: unknown; protocol?: unknown };
    origin?: unknown;
    trustedTypes?: { defaultPolicy?: unknown };
  };
  if (page.trustedTypes?.defaultPolicy) return undefined;
  const document = page.document;
  let href: string;
  try {
    if (typeof document?.createElementNS === "function") {
      const anchor = (
        document.createElementNS as (
          namespace: "http://www.w3.org/1999/xhtml",
          tag: "a",
        ) => { href: string }
      ).call(document, "http://www.w3.org/1999/xhtml", "a");
      anchor.href = url;
      // An anchor whose URL does not parse returns the string unchanged.
      href = anchor.href;
      new URL(href);
    } else {
      const base = document?.baseURI ?? page.location?.href;
      href = new URL(url, typeof base === "string" ? base : undefined).href;
    }
  } catch {
    return undefined;
  }
  // An about:blank, srcdoc or blob: frame has its own protocol but its
  // creator's origin, and with it the creator's upgrade of insecure requests.
  const secure =
    page.location?.protocol === "https:" ||
    (typeof page.origin === "string" && page.origin.startsWith("https:"));
  return secure && href.startsWith("http:") ? undefined : href;
}

/**
 * The page's generation key (N125, N126): the SharedWorker's name. A
 * SharedWorker is found by its URL and its name together, so pages that
 * differ in the library version or in the fetcher module string never share
 * a worker, and a deploy that changes either starts a worker of its own.
 * `module` is the string that crosses the wire, as the worker compares it.
 */
function generationKey(fetcher: FetcherConfig | undefined): string {
  return `tscache:${LIB_VERSION}:${fetcher?.module ?? ""}`;
}

/**
 * A SharedWorker on `url` under `name`, the running one when a page already
 * created it with both, and the value it was constructed with; HostingError
 * when none can be created.
 *
 * `url` is converted here once, as the constructor would convert it, and
 * the result is the only form of it used after (round 3 of step 158): a
 * string and a genuine TrustedScriptURL as given, anything else through
 * `String()`, so `toString()` decides, as it does for the constructor, and
 * a URL from another realm is converted the same way. A conversion that
 * throws fails this hosting like a constructor that throws.
 */
function createSharedWorker(
  url: string | URL,
  name: string,
): {
  worker: InstanceType<NonNullable<WorkerGlobals["SharedWorker"]>>;
  opened: string | object;
} {
  const Ctor = globals().SharedWorker;
  if (typeof Ctor !== "function") {
    throw new HostingError("SharedWorker is not available");
  }
  try {
    // Markup can clobber the global without native Trusted Types (a form
    // named "trustedTypes"), so isScriptURL is called only when it is a
    // function (security lane 5 of step 158).
    const trustedTypes = (
      globalThis as { trustedTypes?: { isScriptURL?: unknown } }
    ).trustedTypes;
    const opened: string | object =
      typeof url === "string" ||
      (typeof trustedTypes?.isScriptURL === "function" &&
        trustedTypes.isScriptURL(url))
        ? url
        : String(url);
    // extendedLifetime keeps the worker about 30 s after its last tab, so the
    // final flush can land (§4.10.8, N50); a browser without the option
    // ignores it. Every tab of a generation passes the same options and the
    // same name, so they reach one worker.
    const worker = new Ctor(opened, {
      type: "module",
      extendedLifetime: true,
      name,
    });
    return { worker, opened };
  } catch (error) {
    throw new HostingError(
      `SharedWorker could not be created: ${String(error)}`,
    );
  }
}

export async function openShared(
  url: string | URL,
  fetcher: FetcherConfig | undefined,
  timeoutMs: number,
): Promise<Hosting> {
  // The constructor and the identity use one conversion of `url` (round 3 of
  // step 158), so the worker opened and the URL announced cannot differ.
  const { worker, opened } = createSharedWorker(url, generationKey(fetcher));
  const script = constructorUrl(opened);
  // The worker can die with the tab hosting it and nothing else would tell
  // this one (N32): queue on its lifetime lock, granted only once it is gone.
  // The watch starts at hello, because the time to init-ok (the fetcher
  // load) has no timeout (N25): a grant before init-ok fails the hosting,
  // and the same request then watches the connected client.
  const watch = new AbortController();
  const locks = lockManager();
  let connected: PortClient | undefined;
  let client: PortClient;
  try {
    client = await handshake(
      worker.port,
      worker,
      { ...withFetcher(fetcher), ...(script === undefined ? {} : { script }) },
      timeoutMs,
      "SharedWorker",
      (lock, fail) => {
        if (lock === undefined || locks === undefined) return;
        watchLifetimeLock(locks, lock, watch.signal, () => {
          if (connected === undefined) {
            fail(
              new HostingError(
                "SharedWorker stopped running during the handshake (its lifetime lock was released)",
              ),
            );
          } else {
            connected.abort(
              new TscacheError(
                "SharedWorker stopped running (its lifetime lock was released)",
              ),
            );
          }
        });
      },
    );
  } catch (error) {
    // Withdraw the queued request: nothing is left to watch.
    watch.abort();
    throw error;
  }
  connected = client;
  // Never terminated by one client: other tabs may be using it.
  return { mode: "shared", client, terminate: () => watch.abort() };
}

export async function openDedicated(
  url: string | URL,
  fetcher: FetcherConfig | undefined,
  timeoutMs: number,
): Promise<Hosting> {
  const Ctor = globals().Worker;
  if (typeof Ctor !== "function") {
    throw new HostingError("Worker is not available");
  }
  let worker: InstanceType<NonNullable<WorkerGlobals["Worker"]>>;
  try {
    worker = new Ctor(url, { type: "module" });
  } catch (error) {
    throw new HostingError(`Worker could not be created: ${String(error)}`);
  }
  let client: PortClient;
  try {
    client = await handshake(
      worker,
      worker,
      withFetcher(fetcher),
      timeoutMs,
      "Worker",
    );
  } catch (error) {
    worker.terminate();
    throw error;
  }
  // A Worker reports a fatal error but never a port closure: keep watching
  // for the hosting's lifetime so pending requests do not hang.
  const onFatal = (event: unknown) =>
    client.abort(new TscacheError(`Worker failed: ${describe(event)}`));
  worker.addEventListener("error", onFatal);
  return {
    mode: "dedicated",
    client,
    terminate: () => {
      worker.removeEventListener("error", onFatal);
      worker.terminate();
    },
  };
}

/**
 * The in-process hosting (N27), loaded on first use: the engine is a chunk
 * of its own, which a page served by a worker never fetches. A chunk that
 * fails to load fails this hosting like any other, so `createClient`
 * rejects with this HostingError (it is the last of the chain).
 */
export async function openInProcess(
  fetcher: FetcherConfig | undefined,
): Promise<Hosting> {
  let connect: (fetcher: FetcherConfig | undefined) => Promise<Hosting>;
  try {
    const { connectInProcess } = await import("./in-process");
    connect = connectInProcess;
  } catch (error) {
    throw new HostingError(
      `the in-process hosting could not be loaded: ${String(error)}`,
    );
  }
  return connect(fetcher);
}
