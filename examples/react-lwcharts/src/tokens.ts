// The tokens every tab of the origin shares, kept in localStorage, and the
// mock backend's sign-in and refresh endpoints. The fetcher context carries
// only the access token; the refresh token never leaves the page.

import type { ExampleContext } from "@examples/mock-backend/fetcher";
import { pageContext } from "@examples/mock-backend/insights";
import type { StoredTokens } from "./auth-refresh";

const KEY = "tscache-example:tokens";

function json(text: string | null): unknown {
  try {
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

function parse(text: string | null): StoredTokens | undefined {
  const value = json(text);
  if (typeof value !== "object" || value === null) return undefined;
  const { access, refresh } = value as Record<string, unknown>;
  if (typeof access !== "string") return undefined;
  if (typeof refresh !== "string" && refresh !== null) return undefined;
  return { access, refresh };
}

/** The shared tokens; throws when no tab is signed in. */
export function loadTokens(): StoredTokens {
  const tokens = parse(localStorage.getItem(KEY));
  if (tokens === undefined) throw new Error("no tab is signed in");
  return tokens;
}

export function saveTokens(tokens: StoredTokens): void {
  localStorage.setItem(KEY, JSON.stringify(tokens));
}

async function post(
  path: string,
  body?: unknown,
  signal: AbortSignal | null = null,
): Promise<Response> {
  const response = await fetch(path, {
    method: "POST",
    body: JSON.stringify(body ?? {}),
    signal,
  });
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return response;
}

/** Clears the stored tokens, signs in and stores the new ones for every tab. */
export async function signIn(): Promise<StoredTokens> {
  localStorage.removeItem(KEY);
  const tokens = (await (await post("/api/auth/login")).json()) as StoredTokens;
  saveTokens(tokens);
  return tokens;
}

/** The stored tokens, or a new sign-in when there are none. */
export async function currentTokens(): Promise<StoredTokens> {
  return parse(localStorage.getItem(KEY)) ?? signIn();
}

/**
 * How long a refresh may take before it fails. A logout waits for a refresh
 * in progress, so the refresh must be bounded. The mock backend answers
 * within its latency, at most 60 s, so the demo never reaches this bound;
 * pick one that fits your backend.
 */
const REFRESH_TIMEOUT_MS = 90_000;

/** Exchanges a refresh token for new tokens; each works once. */
export async function refreshTokens(
  refresh: string,
): Promise<{ access: string; refresh: string }> {
  // The signal bounds the response body too, not only its headers.
  const signal = AbortSignal.timeout(REFRESH_TIMEOUT_MS);
  return (await post("/api/auth/refresh", { refresh }, signal)).json();
}

export function toContext(access: string): ExampleContext {
  return pageContext({ token: access });
}

export function accessOf(context: unknown): string | undefined {
  return (context as ExampleContext | undefined)?.token;
}

/** A short form of a token for the log. */
export function short(token: string | undefined): string {
  return token === undefined ? "none" : `${token.slice(0, 11)}…`;
}
