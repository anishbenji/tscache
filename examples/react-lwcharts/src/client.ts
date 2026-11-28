// The tab's tscache client, as React state. When the worker behind it is
// lost, as when the tab hosting the SharedWorker crashes, the client is
// replaced by a new one, which starts a new worker with an empty cache
// (docs/guides/worker-setup.md). Everything built on the client (the
// refresh snippet, the cache, the polling) depends on this state and is
// rebuilt by its own effect, except the refresh snippet: `attach` installs
// it before the client is set, in the same turn as createClient resolves, so
// it hears the authInvalid a tab is sent when it connects while credentials
// are invalid.

import { createClient, type TscacheClient } from "@anishbenji/tscache";
import workerUrl from "@anishbenji/tscache/worker?worker&url";
import fetcherModule from "@examples/mock-backend/fetcher?fetcher";
import { useEffect, useState } from "react";
import { log, message } from "./log";
import { currentTokens, toContext } from "./tokens";

async function connect(): Promise<TscacheClient> {
  const { access } = await currentTokens();
  return createClient({
    workerUrl,
    fetcher: { module: fetcherModule, context: toContext(access) },
  });
}

/**
 * The connected client; undefined while connecting or reconnecting.
 * `attach` (stable across renders) runs on each new client before it is set
 * and returns what undoes it, run when that client is lost or unmounted.
 */
export function useClient(
  attach: (client: TscacheClient) => () => void,
): TscacheClient | undefined {
  const [client, setClient] = useState<TscacheClient>();
  useEffect(() => {
    let mounted = true;
    let current: TscacheClient | undefined;
    let detach: (() => void) | undefined;
    const start = () => {
      connect().then(
        (next) => {
          if (!mounted) return void next.dispose();
          current = next;
          log(`client connected (${next.mode})`);
          detach = attach(next);
          next.on("workerLost", ({ reason }) => {
            log(`worker lost (${reason}); connecting a new client`);
            detach?.();
            detach = undefined;
            setClient(undefined);
            start();
          });
          setClient(next);
        },
        (error) => log(`could not connect: ${message(error)}`),
      );
    };
    start();
    return () => {
      mounted = false;
      detach?.();
      void current?.dispose();
    };
  }, [attach]);
  return client;
}
