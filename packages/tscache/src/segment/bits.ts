/**
 * Ranges of a presence bitmask (docs/architecture.md §4.2): slot `i` is bit
 * `i & 7` of byte `i >> 3`. Each works a byte at a time, because a put or a
 * read covers thousands of slots and a test per slot dominated both.
 * Ranges are half-open bit indices inside the mask.
 */

/** Set bits per byte value. */
const ONES: Uint8Array = new Uint8Array(256);
for (let i = 1; i < 256; i++) ONES[i] = (i & 1) + (ONES[i >> 1] as number);

export function countBits(mask: Uint8Array, from: number, to: number): number {
  let count = 0;
  for (let i = from; i < to; ) {
    const byte = mask[i >> 3] as number;
    if ((i & 7) === 0 && to - i > 7) {
      count += ONES[byte] as number;
      i += 8;
    } else {
      count += (byte >> (i & 7)) & 1;
      i++;
    }
  }
  return count;
}

/** Sets or clears every bit of the range. */
export function fillBits(
  mask: Uint8Array,
  from: number,
  to: number,
  present: boolean,
): void {
  for (let i = from; i < to; ) {
    const whole = (i & 7) === 0 && to - i > 7;
    const bits = whole ? 0xff : 1 << (i & 7);
    const old = mask[i >> 3] as number;
    mask[i >> 3] = present ? old | bits : old & ~bits;
    i += whole ? 8 : 1;
  }
}

/**
 * Copies `count` bits of `source` from bit `from` into `target` from bit
 * `to`, whose bits there must be clear.
 */
export function copyBits(
  source: Uint8Array,
  from: number,
  count: number,
  target: Uint8Array,
  to: number,
): void {
  let done = 0;
  while (done < count) {
    const at = to + done;
    const n = Math.min(8 - (at & 7), count - done);
    const s = from + done;
    // Up to eight bits from `s`, which may straddle two source bytes.
    const two = (source[s >> 3] as number) | ((source[(s >> 3) + 1] ?? 0) << 8);
    const bits = (two >> (s & 7)) & (0xff >> (8 - n));
    (target[at >> 3] as number) |= bits << (at & 7);
    done += n;
  }
}
