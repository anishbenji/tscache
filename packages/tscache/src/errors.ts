/**
 * Error taxonomy — programmer errors reject; data-availability never does
 * (docs/architecture.md §2.6). This module must stay import-free: the
 * './fetcher' entry re-exports from it into worker-side fetcher bundles.
 */

/**
 * Text for an untrusted value in an error message. `String()` and template
 * interpolation call the value's own conversion, which throws for a
 * null-prototype object (and interpolation throws for a symbol): the
 * TypeError would then replace the error being built. Primitives print as
 * themselves; anything else is only named by kind.
 */
export function show(value: unknown): string {
  if (typeof value === "function") return "a function";
  if (typeof value !== "object" || value === null) return String(value);
  return Array.isArray(value) ? "an array" : "an object";
}

/**
 * `error.name` for an instance being built by `cls`: the documented literal
 * when `cls` is the class actually constructed, the constructor's own name
 * for a subclass outside the library. The literal is written out because a
 * minifier renames class identifiers, and with them `constructor.name`.
 */
export function nameFor(
  error: Error,
  cls: abstract new (...args: never) => Error,
  name: string,
): string {
  return error.constructor === cls ? name : error.constructor.name;
}

export class TscacheError extends Error {
  constructor(message: string) {
    super(message);
    this.name = nameFor(this, TscacheError, "TscacheError");
  }
}

/**
 * What a `ConfigError` reports, where the library gives it an identity of
 * its own (N141). `'fetcher-conflict'`: a worker already runs one fetcher
 * module and a connection named another.
 */
export type ConfigErrorCode = "fetcher-conflict";

/**
 * A configuration the library refuses: an invalid CacheConfig, or a cache()
 * config in structural conflict with the existing cache of the same id (N4);
 * a calendar interval on a worker too old
 * to support it (N119); an invalid client or engine option, such as
 * `memoryBudget`; or a second fetcher module for a worker that already runs
 * one (`code` `'fetcher-conflict'`, N141).
 */
export class ConfigError extends TscacheError {
  override name: string = nameFor(this, ConfigError, "ConfigError");
  /**
   * Set only on the refusal of a second fetcher module (N141); unset on
   * every other ConfigError. Recognise that refusal by this code, not by
   * the message.
   */
  declare readonly code?: ConfigErrorCode;

  constructor(message: string, code?: ConfigErrorCode) {
    super(message);
    if (code !== undefined) this.code = code;
  }
}

/** NaN/inverted range endpoints. Unaligned endpoints snap, not reject (N1). */
export class InvalidRangeError extends TscacheError {
  override name: string = nameFor(this, InvalidRangeError, "InvalidRangeError");
}

export class UnknownCacheError extends TscacheError {
  override name: string = nameFor(this, UnknownCacheError, "UnknownCacheError");
}

export type PutErrorCode =
  | "misaligned"
  | "unsorted"
  | "duplicate"
  | "field-mismatch"
  | "length-mismatch"
  /** options.range does not contain every batch timestamp. */
  | "range-mismatch";

/** Atomic batch reject, naming the first offender. */
export class PutError extends TscacheError {
  override name: string = nameFor(this, PutError, "PutError");
  readonly code: PutErrorCode;
  readonly offenderIndex: number;
  readonly offenderTimestamp?: number;
  /** The field of a rejected value (N68); unset for every other reject. */
  readonly offenderField?: string;
  /** Human-readable expectation, e.g. "t ≡ 0 (mod 60000)". */
  readonly expected?: string;

  constructor(
    message: string,
    opts: {
      code: PutErrorCode;
      offenderIndex: number;
      offenderTimestamp?: number;
      offenderField?: string;
      expected?: string;
    },
  ) {
    super(message);
    this.code = opts.code;
    this.offenderIndex = opts.offenderIndex;
    if (opts.offenderTimestamp !== undefined)
      this.offenderTimestamp = opts.offenderTimestamp;
    if (opts.offenderField !== undefined)
      this.offenderField = opts.offenderField;
    if (opts.expected !== undefined) this.expected = opts.expected;
  }
}

/** Handshake refusal: package skew or stale cached worker script. */
export class ProtocolMismatchError extends TscacheError {
  override name: string = nameFor(
    this,
    ProtocolMismatchError,
    "ProtocolMismatchError",
  );
  readonly clientProtocol: number;
  readonly workerProtocol: number;

  constructor(
    message: string,
    opts: { clientProtocol: number; workerProtocol: number },
  ) {
    super(message);
    this.clientProtocol = opts.clientProtocol;
    this.workerProtocol = opts.workerProtocol;
  }
}

/** Marker for cross-bundle auth-failure detection (N6/N8). */
export const AUTH_INVALID_CODE: "tscache:auth-invalid" = "tscache:auth-invalid";

/**
 * Distinguished auth-failure signal — fetchers THROW this from fetch() (N8).
 * Detection is marker-based, never instanceof: the fetcher module is a
 * separate bundle and may carry its own copy of the class.
 */
export class AuthInvalidError extends TscacheError {
  override name: string = nameFor(this, AuthInvalidError, "AuthInvalidError");
  readonly code: typeof AUTH_INVALID_CODE = AUTH_INVALID_CODE;
}

/** Cross-bundle-safe check used by the orchestrator on fetcher throws. */
export function isAuthInvalidError(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { code?: unknown }).code === AUTH_INVALID_CODE
  );
}
