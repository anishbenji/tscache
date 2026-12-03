// What a snippet's event listener wrote, for the snippet runner to check
// (step 142, R8-4 and R9-4).

import { inspect } from "node:util";

/**
 * Calls `listener` with `payload` and returns everything it added to
 * `logs`, inspected in full. An async listener can write after an await,
 * so its returned promise is awaited; a listener can also schedule output
 * without returning it, so one macrotask passes before the logs are read.
 * Output behind a longer wait is not seen.
 */
export async function listenerOutput<P>(
  listener: (payload: P) => unknown,
  payload: P,
  logs: readonly unknown[][],
): Promise<string> {
  const before = logs.length;
  await listener(payload);
  await new Promise((resolve) => setTimeout(resolve, 0));
  // Every depth, array item and string length: a credential nested deep in
  // what is logged still counts. Bun.inspect stops at 100 array items and
  // has no option to lift that, so node:util's inspect does the work.
  return inspect(logs.slice(before), {
    depth: Infinity,
    maxArrayLength: Infinity,
    maxStringLength: Infinity,
  });
}
