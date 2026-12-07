// tscache without a framework: a series shows the cache's answer for the
// range on screen, and drops answers that a newer range has overtaken. It
// follows the cache's changes, from any tab (shared/changes.ts): an event
// over the range on screen reads it again, at most once per frame. One
// connection (shared/connection.ts) serves every series of the page.

import type { CacheConfig, GetResult, Range } from "@anishbenji/tscache";
import { type Frame, type ReadMode, ViewReads } from "../shared/changes";
import type { Connection } from "../shared/connection";

/** The cache's answer for a range. */
export interface Answer {
  range: Range;
  result: GetResult;
}

export interface SeriesOptions {
  config: CacheConfig;
  /** Draws an answer. Only the answer for the latest range arrives here. */
  render(answer: Answer): void;
  /** A read failed, or the client could not connect. Default: reportError. */
  fail?(error: unknown): void;
  /** For tests: the frame scheduler of the change watch. */
  frame?: Frame;
}

export interface Series {
  /** Reads `range` and renders the answer, unless a later show() overtakes it. */
  show(range: Range): void;
  /**
   * Reads `range` (by default the range on screen) from the cache alone,
   * without fetching: after a put of pushed data, say. It becomes the range
   * on screen. While a fetching read is in flight (a show(), or a fetch
   * after a change), a call for the range being read does nothing more, and
   * one for another range waits until that read settles. Only the latest
   * call waits, and a show() takes its place. If the client is replaced
   * meanwhile, the new client reads the waiting range, with a fetch. When
   * the answer misses bars the memory budget evicted while they were on
   * screen, a fetch follows in the next frame, at most once until the next
   * show() or client. After a new dataset version cleared the cache, none
   * follows until the next fetching read (shared/changes.ts).
   */
  refresh(range?: Range): void;
  /**
   * Stops rendering and following changes; an answer still in flight is
   * dropped, and later show() and refresh() calls (from a callback still
   * pending) do nothing.
   */
  dispose(): void;
}

export function series(
  connection: Connection,
  { config, render, fail = reportError, frame }: SeriesOptions,
): Series {
  let range: Range | undefined;
  let latest = 0;
  /** The request number of the fetching read in flight, or 0. */
  let showing = 0;
  /** The range of a refresh() that waits for that read. */
  let pendingRefresh: Range | undefined;
  let disposed = false;
  // Holds a change during a fetching read, keeps failure labels, and
  // releases after the answer landed (shared/changes.ts).
  const views = new ViewReads({
    shown: () => range,
    interval: config.interval,
    alignmentOffset: config.alignmentOffset ?? 0,
    reread: () => read("auto"),
    ...(frame === undefined ? {} : { frame }),
  });

  function read(mode: ReadMode): void {
    if (disposed) return;
    const state = connection.state;
    if (state.status === "failed") {
      fail(state.error);
      return;
    }
    if (state.status !== "connected" || range === undefined) return;
    const request = ++latest;
    const asked = range;
    const reading = views.read(
      connection.cache(state.client, config),
      asked,
      state,
      mode,
    );
    if (!reading.cacheOnly) showing = request;
    reading.answer
      .then(
        (result) => {
          if (request === latest) render({ range: asked, result });
        },
        (error: unknown) => {
          // A lost worker rejects what was pending; the connection's next
          // client reads again, so only a failure on a live client counts.
          if (request === latest && connection.state === state) fail(error);
        },
      )
      .finally(() => {
        if (showing !== request) return;
        showing = 0;
        if (pendingRefresh !== undefined) refresh();
      });
  }

  function refresh(next = pendingRefresh ?? range): void {
    if (next === undefined) return;
    if (showing !== 0) {
      // The read in flight, and the change it holds, show its own range.
      const same = next.start === range?.start && next.end === range.end;
      pendingRefresh = same ? undefined : next;
      return;
    }
    pendingRefresh = undefined;
    range = next;
    read("cache");
  }

  // A new client (the first, or one replacing a lost worker) reads again,
  // and what a refresh() was waiting to read is part of that.
  const unsubscribe = connection.subscribe(() => {
    range = pendingRefresh ?? range;
    pendingRefresh = undefined;
    read("fetch");
  });
  return {
    show(next) {
      pendingRefresh = undefined;
      range = next;
      read("fetch");
    },
    refresh,
    dispose() {
      disposed = true;
      pendingRefresh = undefined;
      unsubscribe();
      views.dispose();
      latest++;
    },
  };
}
