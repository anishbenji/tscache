// The tscache client and the sensor's cache as async memos. When the worker
// is lost (docs/guides/worker-setup.md), the client memo connects a new
// client (@tscache/integrations/solid/connected-client); the cache memo and
// the chart data derive from it, so they follow with the new client's
// worker and its empty cache.

import {
  type CacheConfig,
  type CacheHandle,
  createClient,
  type TscacheClient,
} from "@anishbenji/tscache";
import workerUrl from "@anishbenji/tscache/worker?worker&url";
import { datasets } from "@examples/mock-backend/datasets";
import fetcherModule from "@examples/mock-backend/fetcher?fetcher";
import { pageContext } from "@examples/mock-backend/insights";
import { createConnectedClient } from "@tscache/integrations/solid/connected-client";
import { type Accessor, createMemo } from "solid-js";
import { log } from "./log";

export const INTERVAL = 10_000;

const config: CacheConfig = {
  id: "sensor/greenhouse",
  interval: INTERVAL,
  fields: datasets.sensor.fields,
};

interface Session {
  client: Accessor<TscacheClient>;
  cache: Accessor<CacheHandle>;
}

/** Creates the memos under the calling component, which owns them. */
export function createSession(): Session {
  const client = createConnectedClient(
    () =>
      createClient({
        workerUrl,
        fetcher: { module: fetcherModule, context: pageContext({}) },
      }),
    log,
  );
  const cache = createMemo<CacheHandle>(() => client().cache(config));
  return { client, cache };
}
