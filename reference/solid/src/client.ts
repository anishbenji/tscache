// The browser's client: the worker and the fetcher as Vite serves them,
// with the stored access token as the fetcher's context. A client that
// replaces a lost one is created the same way, with the token stored then.

import { createClient, type TscacheClient } from "@anishbenji/tscache";
import workerUrl from "@anishbenji/tscache/worker?worker&url";
import fetcherModule from "@examples/mock-backend/fetcher?fetcher";
import { fetcherContext } from "@reference/shared/auth";
import type { WorkerIdentity } from "@reference/shared/live";

/** The worker the client runs on, which the live feed is shared by. */
export const worker: WorkerIdentity = { workerUrl, fetcherModule };

export async function openClient(): Promise<TscacheClient> {
  return createClient({
    workerUrl,
    fetcher: { module: fetcherModule, context: await fetcherContext() },
  });
}
