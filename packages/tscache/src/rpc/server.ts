/**
 * Worker-side RPC shell (docs/architecture.md §3, §4.7): one Engine, any
 * number of ports. Each port gets a hello with its clientId, must answer
 * with a matching init, and from then on its requests are dispatched to the
 * engine while events fan out to every ready port, except cacheChanged,
 * which goes only to the ports subscribed to its cache (N74).
 *
 * Two calls come from the worker's entry, for what it hears on the workers'
 * channel (§4.7, step 135): `supersede`, when a newer generation's worker
 * runs, and `channelClear`, for another worker's clearAll.
 */

import type { ReaderChange } from "../engine/cache";
import {
  applyMemoryBudget,
  cacheGridOf,
  type Engine,
  observeCaches,
} from "../engine/engine";
import { ProtocolMismatchError, show, TscacheError } from "../errors";
import { toMs } from "../grid";
import { authInvalidEvt } from "../orchestrator/auth";
import { Orchestrator } from "../orchestrator/orchestrator";
import type {
  CacheConfig,
  ClientEvents,
  GetOptions,
  GetResult,
  PutBatch,
  PutOptions,
  PutResult,
  Range,
  Snapshot,
  WorkerFeature,
} from "../types";
import {
  type Bye,
  type Evt,
  type FetcherConfig,
  type Hello,
  type InitResult,
  listen,
  type MessagePortLike,
  type Op,
  PROTOCOL_VERSION,
  type Req,
  type Res,
  type ToClient,
  type ToServer,
  toWireError,
  transferablesOf,
  type WireError,
} from "./protocol";

/** The optional features every server offers, listed in its hello (N79). */
const HELLO_FEATURES: readonly WorkerFeature[] = [
  "cacheChanged",
  "memoryBudget",
  "calendar-grid",
];

interface Connection {
  port: MessagePortLike;
  clientId: string;
  ready: boolean;
  /** Removes the port's message and close listeners. */
  unlisten: () => void;
}

/** What a request may carry; the engine validates the values. */
interface Params {
  cacheId?: string;
  range?: Range;
  batch?: PutBatch;
  options?: PutOptions & GetOptions;
  t?: number;
  context?: unknown;
  snapshot?: Snapshot;
  all?: unknown;
  bytes?: unknown;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * What a subscribe or unsubscribe names (N74): a cache id, or undefined
 * for every cache. Anything but `{ cacheId: string }` or `{ all: true }`
 * throws TscacheError.
 */
function subscriptionOf(p: Params, op: string): string | undefined {
  if (p.all === true && p.cacheId === undefined) return undefined;
  if (typeof p.cacheId === "string" && p.all === undefined) return p.cacheId;
  throw new TscacheError(
    `${op}: params must be { cacheId: string } or { all: true }`,
  );
}

/** The public RequestId of a connection's request (§2.7). */
function idOf(connection: Connection, req: Req): string {
  return `${connection.clientId}:${req.id}`;
}

/**
 * The hosting's persistence, as the server uses it (§4.10.8): in the
 * SharedWorker `persist/hosted.ts`, which loads the persister lazily; in
 * the dedicated-worker and in-process hostings, where the realm has
 * IndexedDB, `persist/clear-only.ts`, which persists nothing and only
 * empties the disk at `clearAll` (§4.10.7, N66). Without one, `clearAll`
 * clears memory only.
 */
export interface Persistence {
  /** Starts persisting a cache; settles once its load has settled. */
  open(cacheId: string): Promise<void>;
  /**
   * Runs an op that names a cache. When it recorded a removal, or another
   * op did meanwhile, it answers, success or failure, once that removal is
   * durable or, after the cache's persistence has stopped, once the
   * persister releases it (§4.10.1, which says what the answer guarantees
   * after a stop; N58).
   */
  durably(cacheId: string, op: () => unknown): unknown;
  /**
   * Empties every cache and the disk in one synchronous step (N54);
   * answers once the disk is empty or the clear failed (in the SharedWorker,
   * every persisted cache has then stopped; N66 for the other hostings).
   * `clearMemory` empties the caches (default `Engine.clearAll`): the
   * server passes its own, so a deferred clear still names its request.
   * `fromClearId` is the clear id of the channel message the clear runs
   * for, when another worker's `clearAll` caused it (N135).
   */
  clearAll(clearMemory?: () => void, fromClearId?: string): unknown;
  /**
   * The worker is superseded (N129): nothing persists any more. Absent
   * where a hosting is never superseded (N138).
   */
  supersede?(): void;
  /** The last connection went: writes what the debounce still holds. */
  flush(): void;
}

export interface ServerOptions {
  /**
   * The optional features this server lists in its hello (N79). Default:
   * `'cacheChanged'`, `'memoryBudget'` and `'calendar-grid'`, which every
   * hosting offers. A SharedWorker that takes part in finding newer
   * generations adds `'superseded'` (N132): only such a worker can ever send
   * that event.
   */
  features?: readonly WorkerFeature[];
  /**
   * Called once, right after the first `init-ok`, with the URL of the
   * fetcher module the worker has installed by then (what
   * `Orchestrator.load` resolved with), if any (usually the one that
   * connection named; one whose loading connection ended first counts
   * too), and the first `script` an init brought, if any, whatever became
   * of its connection (step 158): the SharedWorker announces itself to the
   * other workers then (N127).
   */
  onFirstInit?: (
    fetcher: string | undefined,
    script: string | undefined,
  ) => void;
  /**
   * Called once, with that module's URL, as soon as the worker installs its
   * first fetcher module, when that happens after the first `init-ok`
   * reported none (an unnamed worker, step 135 gate rounds 5 and 6), whether
   * or not the connection that loaded it is still there: the SharedWorker
   * then answers other workers with that module.
   */
  onFirstFetcher?: (fetcher: string) => void;
}

export class RpcServer {
  readonly #engine: Engine;
  readonly #orchestrator: Orchestrator;
  readonly #lib: string;
  readonly #lock: string | undefined;
  readonly #persistence: Persistence | undefined;
  readonly #features: readonly WorkerFeature[];
  #onFirstInit: ServerOptions["onFirstInit"];
  #onFirstFetcher: ServerOptions["onFirstFetcher"];
  /** The first fetcher module the orchestrator installed, once it has. */
  #module: string | undefined;
  /**
   * The first constructor URL of any init that passed the protocol check,
   * one refused for its fetcher included (step 158).
   */
  #script: string | undefined;
  /** Set once this worker is superseded (N132): sent to later connections. */
  #superseded: ClientEvents["superseded"] | undefined;
  readonly #connections = new Set<Connection>();
  #nextClient = 0;
  /** Per cache, the connections subscribed to its cacheChanged (N74). */
  readonly #readers = new Map<string, Set<Connection>>();
  /** The connections subscribed to every cache's cacheChanged. */
  readonly #allReaders = new Set<Connection>();
  /** The request whose engine call is running: what caused a change (N75). */
  #cause: string | undefined;

  /**
   * `lock`: the Web Lock the worker holds for its lifetime, sent in hello
   * (N32). `persistence`: the SharedWorker hosting's persister (§4.10.8),
   * or in the dedicated-worker and in-process hostings the clear-only
   * `ClearOnlyPersistence` (N66), which persists nothing and only empties
   * the disk at `clearAll`; without one, `persist: true` does nothing and
   * every op answers as before persistence.
   */
  constructor(
    engine: Engine,
    lib: string,
    lock?: string,
    persistence?: Persistence,
    options: ServerOptions = {},
  ) {
    this.#engine = engine;
    this.#lib = lib;
    this.#lock = lock;
    this.#persistence = persistence;
    this.#features = options.features ?? HELLO_FEATURES;
    this.#onFirstInit = options.onFirstInit;
    this.#onFirstFetcher = options.onFirstFetcher;
    this.#orchestrator = new Orchestrator(
      engine,
      (evt) => this.#broadcast(evt),
      (requestId, call) => this.#caused(requestId, call),
    );
    observeCaches(engine, {
      onChange: () => {},
      onMutate: () => {},
      hasReaders: (cacheId) =>
        this.#allReaders.size > 0 || this.#readers.has(cacheId),
      onReaderChange: (cacheId, change) => this.#changed(cacheId, change),
    });
    engine.on("cacheCleared", (payload) => {
      this.#broadcast({
        t: "evt",
        scope: "cache",
        cacheId: payload.cacheId,
        event: "cacheCleared",
        payload,
      });
    });
  }

  /** Starts the handshake on a port. */
  attach(port: MessagePortLike): void {
    const connection: Connection = {
      port,
      clientId: `c${++this.#nextClient}`,
      ready: false,
      unlisten: () => {},
    };
    connection.unlisten = listen(port, {
      onMessage: (data) => this.#receive(connection, data),
      // The peer closed (client disposed, tab gone): forget it quietly.
      onClose: () => this.#drop(connection, false),
    });
    this.#connections.add(connection);
    const hello: Hello = {
      t: "hello",
      protocol: PROTOCOL_VERSION,
      lib: this.#lib,
      clientId: connection.clientId,
      features: [...this.#features],
    };
    if (this.#lock !== undefined) hello.lock = this.#lock;
    this.#send(connection, hello);
  }

  /**
   * Tells every ready port that a cache's persistence stopped (§4.10.8):
   * the persistence's `onStopped`.
   */
  persistStopped(payload: ClientEvents["persistStopped"]): void {
    this.#broadcast({
      t: "evt",
      scope: "cache",
      cacheId: payload.cacheId,
      event: "persistStopped",
      payload,
    });
  }

  /**
   * This worker is superseded (N132): a worker of a newer generation runs
   * in the origin, with library version `payload.lib`. Tells every ready
   * connection, and each later one right after its init-ok, then stops the
   * persistence (N129), so the stop's persistStopped events follow the
   * superseded event on every port. No cache changes. Only the first call
   * acts.
   */
  supersede(payload: ClientEvents["superseded"]): void {
    if (this.#superseded !== undefined) return;
    this.#superseded = { lib: payload.lib };
    this.#broadcast(this.#supersededEvt(this.#superseded));
    this.#persistence?.supersede?.();
  }

  #supersededEvt(payload: ClientEvents["superseded"]): Evt {
    return { t: "evt", scope: "client", event: "superseded", payload };
  }

  /**
   * A clearAll heard from another worker (N135): empties every cache, and
   * with persistence the disk, as the clearAll op does, but under no
   * request, so the events it causes carry no requestId. The persistence
   * relays it once for `clearId`. Nobody awaits it: a listener error the
   * memory clear rethrows (N22) has no caller to reach.
   */
  channelClear(clearId: string): void {
    const clearMemory = () => this.#clearMemory(undefined);
    const persistence = this.#persistence;
    try {
      if (persistence === undefined) clearMemory();
      else {
        void Promise.resolve(persistence.clearAll(clearMemory, clearId)).catch(
          () => {},
        );
      }
    } catch {
      // Every cache was cleared anyway (N22).
    }
  }

  /** Attached ports still alive (for tests and diagnostics). */
  get connections(): number {
    return this.#connections.size;
  }

  detach(port: MessagePortLike): void {
    for (const connection of this.#connections) {
      if (connection.port === port) this.#drop(connection);
    }
  }

  /**
   * Forgets a connection. `notify` posts a bye first, for a controlled
   * detach: a browser MessagePort fires no close event, so the client would
   * otherwise never learn that its pending requests are orphaned.
   */
  #drop(connection: Connection, notify = true): void {
    if (!this.#connections.delete(connection)) return;
    this.#unsubscribeAll(connection);
    if (notify) {
      try {
        connection.port.postMessage({ t: "bye" } satisfies Bye);
      } catch {
        // The port is already gone; nothing to tell.
      }
    }
    connection.unlisten();
    connection.port.close?.();
    // The last tab is gone: write what the debounce still holds (§4.10.8).
    if (this.#connections.size === 0) this.#persistence?.flush();
  }

  /**
   * Posts a message. A message that cannot be cloned is answered, when it
   * was a response, with a plain generic error that always can be; if even
   * that fails, the port is unusable and is dropped.
   */
  #send(
    connection: Connection,
    message: ToClient,
    transfer: Transferable[] = [],
  ): void {
    try {
      connection.port.postMessage(message, transfer);
    } catch (error) {
      if (message.t !== "res") return;
      const fallback: Res = {
        t: "res",
        id: message.id,
        ok: false,
        error: {
          name: "Error",
          message: `reply could not be sent: ${show(error)}`,
        },
      };
      try {
        connection.port.postMessage(fallback);
      } catch {
        this.#drop(connection);
      }
    }
  }

  #receive(connection: Connection, data: unknown): void {
    if (!isObject(data)) return;
    const message = data as ToServer;
    if (message.t === "init") {
      void this.#init(
        connection,
        message.protocol,
        message.fetcher,
        message.script,
      );
      return;
    }
    if (message.t === "req") void this.#request(connection, message);
  }

  async #init(
    connection: Connection,
    protocol: number,
    fetcher: FetcherConfig | undefined,
    script: unknown,
  ): Promise<void> {
    if (protocol !== PROTOCOL_VERSION) {
      const error = new ProtocolMismatchError(
        `client speaks protocol ${show(protocol)}, worker speaks ${PROTOCOL_VERSION}`,
        {
          clientProtocol: typeof protocol === "number" ? protocol : Number.NaN,
          workerProtocol: PROTOCOL_VERSION,
        },
      );
      const reply: InitResult = { t: "init-err", error: toWireError(error) };
      this.#send(connection, reply);
      this.#drop(connection);
      return;
    }
    // Kept however this connection ends, as the fetcher module is (R6-3).
    if (this.#script === undefined && typeof script === "string") {
      this.#script = script;
    }
    // A fetcher that fails to load is a startup error (N30).
    if (isObject(fetcher) && typeof fetcher.module === "string") {
      let url: string;
      try {
        url = await this.#orchestrator.load(fetcher);
      } catch (error) {
        const reply: InitResult = { t: "init-err", error: toWireError(error) };
        this.#send(connection, reply);
        this.#drop(connection);
        return;
      }
      // Installed, whether or not this connection is still there.
      this.#installed(url);
    } else {
      // No fetcher named: the auth updates queued before this init still
      // decide what it is told after init-ok (N142, security lane 1).
      await this.#orchestrator.settled();
    }
    if (!this.#connections.has(connection)) return;
    connection.ready = true;
    const reply: InitResult = { t: "init-ok" };
    this.#send(connection, reply);
    this.#afterInit(connection);
  }

  /**
   * The orchestrator holds the module now; `module` is its URL as `load()`
   * resolved it (step 147). The worker's fetcher identity is the first
   * module installed, however the connection that loaded it ends (step 135,
   * gate rounds 5 and 6). Before the first init-ok it waits
   * for `onFirstInit`; after it, `onFirstFetcher` hears it once.
   */
  #installed(module: string): void {
    if (this.#module !== undefined) return;
    this.#module = module;
    if (this.#onFirstInit !== undefined) return;
    const onFirstFetcher = this.#onFirstFetcher;
    this.#onFirstFetcher = undefined;
    onFirstFetcher?.(module);
  }

  /**
   * What follows an init-ok (step 135): a connection that joins a
   * superseded worker is told right away, and one that joins while auth is
   * invalid is sent the last refusal's authInvalid after it (step 142). Both
   * run in the step that makes the connection ready, so it hears each flip
   * once: from the broadcast or from this replay. The server's first init is
   * reported to its entry, with the fetcher module installed by then and the
   * first constructor URL, if any. A module installed later is reported by
   * `#installed`.
   */
  #afterInit(connection: Connection): void {
    if (this.#superseded !== undefined) {
      this.#send(connection, this.#supersededEvt(this.#superseded));
    }
    const refusal = this.#orchestrator.authRefusal;
    if (refusal !== undefined) this.#send(connection, authInvalidEvt(refusal));
    const onFirstInit = this.#onFirstInit;
    if (onFirstInit === undefined) return;
    this.#onFirstInit = undefined;
    if (this.#module !== undefined) this.#onFirstFetcher = undefined;
    onFirstInit(this.#module, this.#script);
  }

  async #request(connection: Connection, req: Req): Promise<void> {
    if (!connection.ready) {
      this.#reply(connection, req.id, new TscacheError("not initialized"));
      return;
    }
    let result: unknown;
    try {
      result = await this.#dispatch(connection, req);
    } catch (error) {
      this.#reply(connection, req.id, error);
      return;
    }
    // The port may have gone while an orchestrated get was in flight.
    if (!this.#connections.has(connection)) return;
    const res: Res = { t: "res", id: req.id, ok: true, result };
    const transfer =
      req.op === "get" ? transferablesOf(result as GetResult) : [];
    this.#send(connection, res, transfer);
    // The acknowledgement must leave before the port goes.
    if (req.op === "dispose") this.#drop(connection);
  }

  /** Every request is answered, whatever the error looks like. */
  #reply(connection: Connection, id: number, error: unknown): void {
    let wire: WireError;
    try {
      wire = toWireError(error);
    } catch {
      wire = { name: "Error", message: "unserializable error" };
    }
    this.#send(connection, { t: "res", id, ok: false, error: wire });
  }

  /** One op, one engine call; the engine validates every value. */
  #dispatch(connection: Connection, req: Req): unknown {
    // Own properties only: "toString" is not an op.
    if (typeof req.op !== "string" || !Object.hasOwn(this.#handlers, req.op)) {
      throw new TscacheError(`unknown op ${show(req.op)}`);
    }
    const handler = this.#handlers[req.op as Op];
    const p = (isObject(req.params) ? req.params : {}) as Params;
    return handler(connection, req, p);
  }

  readonly #handlers: Record<
    Op,
    (connection: Connection, req: Req, p: Params) => unknown
  > = {
    cache: (_c, req) => this.#cache(req.params as CacheConfig),
    get: (c, req, p) =>
      this.#durably(p.cacheId, () =>
        this.#orchestrator.get(
          p.cacheId as string,
          p.range as Range,
          p.options,
          `${c.clientId}:${req.id}`,
        ),
      ),
    put: (c, req, p) =>
      this.#durably(p.cacheId, () =>
        this.#caused(idOf(c, req), () =>
          this.#put(c, req.id, p.cacheId as string, p),
        ),
      ),
    invalidate: (c, req, p) =>
      this.#durably(p.cacheId, () =>
        this.#caused(idOf(c, req), () =>
          this.#orchestrator.invalidate(p.cacheId as string, p.range as Range),
        ),
      ),
    clear: (c, req, p) =>
      this.#durably(p.cacheId, () =>
        this.#caused(idOf(c, req), () =>
          this.#engine.clear(p.cacheId as string),
        ),
      ),
    clearAll: (c, req) => this.#clearAll(idOf(c, req)),
    setFinalizedUntil: (c, req, p) =>
      this.#durably(p.cacheId, () =>
        this.#caused(idOf(c, req), () =>
          this.#engine.setFinalizedUntil(p.cacheId as string, p.t as number),
        ),
      ),
    hydrate: (c, req, p) =>
      this.#durably(p.cacheId, () =>
        this.#caused(idOf(c, req), () =>
          this.#engine.hydrate(p.cacheId as string, p.snapshot as Snapshot),
        ),
      ),
    updateAuth: (_c, _r, p) => this.#orchestrator.updateAuth(p.context),
    // They touch no data, so they never wait for the persistence.
    subscribe: (c, _r, p) => this.#subscribe(c, p, true),
    unsubscribe: (c, _r, p) => this.#subscribe(c, p, false),
    // Acknowledged first; #request detaches the port afterwards.
    dispose: () => undefined,
    // §2.9, §3.2 (N101); additive, announced in hello.features. The answer
    // is the budget in force: the first the engine took, or none (N88, N103).
    memoryBudget: (_c, _r, p) => {
      const budget = applyMemoryBudget(this.#engine, p.bytes);
      return budget === undefined ? {} : { budget };
    },
    memoryStats: () => this.#engine.memoryStats(),
  };

  /**
   * Get-or-create; a persisted cache answers once its load settled, so no
   * call through a handle reaches a cache whose load is pending (§4.10.5).
   * `open` is called in the same synchronous step that creates the cache.
   */
  #cache(config: CacheConfig): unknown {
    const resolved = this.#engine.cache(config);
    const persistence = this.#persistence;
    if (persistence === undefined || !resolved.persist) return resolved;
    return persistence.open(resolved.id).then(() => resolved);
  }

  /** Runs an op that names a cache, through the persistence when there is one (N58). */
  #durably(cacheId: unknown, op: () => unknown): unknown {
    const persistence = this.#persistence;
    if (persistence === undefined || typeof cacheId !== "string") return op();
    return persistence.durably(cacheId, op);
  }

  /**
   * Empties every cache, and with persistence the disk (N54). The memory
   * clear runs under the request's id, also when the persistence defers it.
   */
  #clearAll(requestId: string): unknown {
    const clearMemory = () => this.#clearMemory(requestId);
    const persistence = this.#persistence;
    return persistence === undefined
      ? clearMemory()
      : persistence.clearAll(clearMemory);
  }

  /**
   * A clearAll's memory clear, of this worker or relayed (N135): it ends
   * the auth episode first (step 142, S1.1), so a listener error the clear
   * rethrows (N22) cannot skip that, then empties every cache under
   * `requestId`.
   */
  #clearMemory(requestId: string | undefined): void {
    this.#orchestrator.endAuthEpisode();
    this.#caused(requestId, () => this.#engine.clearAll());
  }

  /** Runs an engine call with `requestId` as the cause of its changes. */
  #caused<T>(requestId: string | undefined, call: () => T): T {
    const outer = this.#cause;
    this.#cause = requestId;
    try {
      return call();
    } finally {
      this.#cause = outer;
    }
  }

  /**
   * subscribe / unsubscribe (N74): `{ cacheId }` or `{ all: true }`.
   * Idempotent; a connection holds each subscription at most once.
   */
  #subscribe(connection: Connection, p: Params, on: boolean): undefined {
    const cacheId = subscriptionOf(p, on ? "subscribe" : "unsubscribe");
    if (cacheId === undefined) {
      if (on) this.#allReaders.add(connection);
      else this.#allReaders.delete(connection);
      return undefined;
    }
    const readers = this.#readers.get(cacheId) ?? new Set<Connection>();
    if (on) readers.add(connection);
    else readers.delete(connection);
    if (readers.size === 0) this.#readers.delete(cacheId);
    else this.#readers.set(cacheId, readers);
    return undefined;
  }

  /** A dropped connection's subscriptions go with it. */
  #unsubscribeAll(connection: Connection): void {
    this.#allReaders.delete(connection);
    for (const [cacheId, readers] of this.#readers) {
      if (readers.delete(connection) && readers.size === 0) {
        this.#readers.delete(cacheId);
      }
    }
  }

  /**
   * One mutating call's reader change → one cacheChanged, in ms, to each
   * subscribed ready connection, once even if it holds both subscriptions.
   */
  #changed(cacheId: string, change: ReaderChange): void {
    const grid = cacheGridOf(this.#engine, cacheId);
    const payload: ClientEvents["cacheChanged"] = {
      cacheId,
      written: change.written.map((range) => toMs(range, grid)),
      removed: change.removed.map((range) => toMs(range, grid)),
      cleared: change.cleared,
    };
    if (change.evicted !== undefined && change.evicted.length > 0) {
      payload.evicted = change.evicted.map((range) => toMs(range, grid));
    }
    if (this.#cause !== undefined) payload.requestId = this.#cause;
    const evt: Evt = {
      t: "evt",
      scope: "cache",
      cacheId,
      event: "cacheChanged",
      payload,
    };
    const targets = new Set(this.#allReaders);
    for (const connection of this.#readers.get(cacheId) ?? []) {
      targets.add(connection);
    }
    for (const connection of targets) {
      if (connection.ready) this.#send(connection, evt);
    }
  }

  /** put, then the request-scoped mergeWarning events (N21). */
  #put(
    connection: Connection,
    reqId: number,
    cacheId: string,
    p: Params,
  ): PutResult {
    const result = this.#engine.put(cacheId, p.batch as PutBatch, p.options);
    const requestId = `${connection.clientId}:${reqId}`;
    for (const warning of result.warnings) {
      this.#broadcast({
        t: "evt",
        scope: "request",
        cacheId,
        requestId,
        event: "mergeWarning",
        payload: { cacheId, requestId, ...warning },
      });
    }
    return result;
  }

  #broadcast(evt: Evt): void {
    for (const connection of [...this.#connections]) {
      if (connection.ready) this.#send(connection, evt);
    }
  }
}
