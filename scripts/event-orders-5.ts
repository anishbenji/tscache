// Runs the six persistence event-order enumerations in parallel under Bun
// (persister and hosted × openA, openB, clearAll) at TSCACHE_EVENT_ORDERS
// (default 5). Prints each case as it finishes so review-watch.sh sees live
// progress, and fails if any worker crashes, skips orders, or reports a rule
// failure.

import { existsSync } from "node:fs";
import { join } from "node:path";

const WORKER = join(
  import.meta.dir,
  "..",
  "packages",
  "tscache",
  "test",
  "run-orders-fast.ts",
);

const CASES: readonly (readonly [string, string])[] = [
  ["persister", "openA"],
  ["persister", "openB"],
  ["persister", "clearAll"],
  ["hosted", "openA"],
  ["hosted", "openB"],
  ["hosted", "clearAll"],
];

interface CaseResult {
  mode: string;
  first: string;
  bound: number;
  orders: number;
  reached131: number;
  failedRules: string[];
  missing131: boolean;
}

interface Outcome {
  ok: boolean;
  orders: number;
}

function matchesRequest(
  parsed: CaseResult,
  mode: string,
  first: string,
  bound: number,
): boolean {
  return (
    parsed.mode === mode && parsed.first === first && parsed.bound === bound
  );
}

function isValidResult(
  parsed: CaseResult,
  mode: string,
  first: string,
  bound: number,
): boolean {
  if (!matchesRequest(parsed, mode, first, bound)) return false;
  return (
    parsed.orders > 0 && parsed.failedRules.length === 0 && !parsed.missing131
  );
}

function parseWorkerOutput(
  stdout: string,
  mode: string,
  first: string,
  bound: number,
): CaseResult | null {
  const lastLine = stdout
    .trim()
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .at(-1);
  if (lastLine === undefined) return null;
  try {
    const parsed = JSON.parse(lastLine) as CaseResult;
    return isValidResult(parsed, mode, first, bound) ? parsed : null;
  } catch {
    return null;
  }
}

async function runCase(
  mode: string,
  first: string,
  bound: number,
): Promise<Outcome> {
  const proc = Bun.spawn(["bun", WORKER, mode, first, String(bound)], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const parsed =
    exitCode === 0 ? parseWorkerOutput(stdout, mode, first, bound) : null;
  if (parsed === null) {
    console.error(`FAIL ${mode} starting with ${first} (exit ${exitCode})`);
    if (stderr.trim().length > 0) console.error(stderr.trim());
    return { ok: false, orders: 0 };
  }
  console.log(
    `PASS ${mode} starting with ${first}: ${parsed.orders.toLocaleString()} orders (reached131=${parsed.reached131})`,
  );
  return { ok: true, orders: parsed.orders };
}

if (!existsSync(WORKER)) {
  console.error(`event-orders worker missing: ${WORKER}`);
  process.exit(1);
}

const rawBound = process.argv[2] ?? process.env.TSCACHE_EVENT_ORDERS ?? "5";
const bound = Number(rawBound);
if (!Number.isInteger(bound) || bound < 1) {
  console.error(`invalid bound: ${rawBound}`);
  process.exit(2);
}

const results = await Promise.all(
  CASES.map(([mode, first]) => runCase(mode, first, bound)),
);
const passed = results.filter((r) => r.ok).length;
const totalOrders = results.reduce((sum, r) => sum + r.orders, 0);

if (passed !== CASES.length) {
  console.error(
    `event-orders (bound ${bound}): ${passed}/${CASES.length} cases passed`,
  );
  process.exit(1);
}

console.log(
  `event-orders (bound ${bound}): ${passed}/${CASES.length} cases passed (${totalOrders.toLocaleString()} orders total)`,
);
