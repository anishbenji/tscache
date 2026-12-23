/**
 * What a typed array or a buffer is, from the built-in getters. They read the
 * internal slots, which no subclass, own property or prototype can change, so
 * a check made with them holds for the copy that follows.
 */

type Getter<T> = (this: unknown) => T;

const typedArrayGetter = <T>(key: PropertyKey) =>
  Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(Uint8Array.prototype),
    key,
  )?.get as Getter<T>;

/**
 * The typed-array kind of a value ("Float64Array", …), or undefined. Read
 * from the %TypedArray% tag getter, not `instanceof`, so an array made in
 * another realm (an iframe, a different worker global) is recognized too.
 */
export const typedArrayKind: Getter<string | undefined> = typedArrayGetter(
  Symbol.toStringTag,
);

/** A typed array's element count; throws for anything else. */
export const typedArrayLength: Getter<number> = typedArrayGetter("length");

/** A typed array's buffer, shared or not. */
export const typedArrayBuffer: Getter<ArrayBufferLike> =
  typedArrayGetter("buffer");

/** Where a typed array starts in its buffer, in bytes. */
export const typedArrayOffset: Getter<number> = typedArrayGetter("byteOffset");

/** The size of an ArrayBuffer; throws for anything else, shared memory too. */
export const byteLengthOf: Getter<number> = Object.getOwnPropertyDescriptor(
  ArrayBuffer.prototype,
  "byteLength",
)?.get as Getter<number>;

/**
 * The size of a buffer or an array by one of the getters above: 0 when it is
 * detached, and undefined when it only has the prototype of one, as shared
 * memory or a proxy can.
 */
export function sizeOf(
  value: unknown,
  getter: Getter<number>,
): number | undefined {
  try {
    return getter.call(value);
  } catch {
    return undefined;
  }
}
