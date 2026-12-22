/**
 * Put validation (docs/architecture.md §2.4, §4.3): checks a consumer batch
 * against the cache's config and converts it to slot terms. A rejected batch
 * is rejected whole, and nothing here mutates or keeps its input.
 */

import { PutError, type PutErrorCode, show } from "../errors";
import {
  describeGrid,
  type Grid,
  gridOf,
  isAligned,
  msOf,
  type SlotRange,
  slotsOf,
  snapIn,
} from "../grid";
import { FIELD_ARRAYS } from "../segment/dtype";
import { getOwn, setOwn } from "../segment/own";
import type { Columns } from "../segment/types";
import type {
  Dtype,
  FieldArray,
  PutBatch,
  Range,
  ResolvedCacheConfig,
} from "../types";

/** A validated batch in slot terms. */
export interface ValidatedBatch {
  points: Columns;
  /**
   * The inward snap of the put's range (N13); undefined when no range was
   * given or the range holds no grid point.
   */
  authority: SlotRange | undefined;
}

type NumericArray = ArrayLike<number>;

/** Structural rejects have no offending timestamp. */
function structural(code: PutErrorCode, message: string): never {
  throw new PutError(message, { code, offenderIndex: -1 });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** A %TypedArray%.prototype getter: it reads the internal slots, which no subclass can override. */
const typedArrayGetter = <T>(key: PropertyKey) =>
  Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(Uint8Array.prototype),
    key,
  )?.get as (this: unknown) => T;

/**
 * The typed-array kind of a value ("Float64Array", …), or undefined. Read
 * from the %TypedArray% tag getter, not `instanceof`, so an array made in
 * another realm (an iframe, a different worker global) is recognized too.
 */
const typedArrayKind = typedArrayGetter<string | undefined>(Symbol.toStringTag);

/** From this many points a batch's own columns are views, not copies. */
export const VIEW_FROM = 16;

const typedArrayBuffer = typedArrayGetter<ArrayBuffer>("buffer");
const typedArrayOffset = typedArrayGetter<number>("byteOffset");

/** A typed array's element count, from the %TypedArray% getter as the tag. */
const typedArrayLength = typedArrayGetter<number>("length");

/**
 * The element count of a `number[]` or a typed array. A typed array's is
 * read through the %TypedArray% getter, so a subclass that overrides
 * `length` cannot make the checks and the copy disagree.
 */
function lengthOf(values: NumericArray): number {
  return Array.isArray(values) ? values.length : typedArrayLength.call(values);
}

/** A `number[]` or a typed array of numbers; BigInt arrays and DataViews are not. */
function isNumericArray(value: unknown): value is NumericArray {
  if (Array.isArray(value)) return true;
  const kind = typedArrayKind.call(value);
  return kind !== undefined && !kind.startsWith("Big");
}

/**
 * Whether other code can change `values` while the put runs: elements of an
 * array may be accessors, and shared memory belongs to every agent. (Another
 * realm's buffer counts as shared, which costs a copy and is safe.)
 */
const mayChange = (values: NumericArray): boolean =>
  Array.isArray(values) ||
  !(typedArrayBuffer.call(values) instanceof ArrayBuffer);

/**
 * The first `n` of timestamps that may change, each read once, so that every
 * check and the conversion see the same values. It ends at the first that is
 * no number, where the conversion stops: an array can be long and empty.
 */
function firstReading(timestamps: NumericArray, n: number): number[] {
  const own: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = timestamps[i] as number;
    own.push(t);
    if (typeof t !== "number") break;
  }
  return own;
}

function timestampsOf(batch: PutBatch): NumericArray {
  if (!isObject(batch)) {
    structural("field-mismatch", `batch must be an object, got ${show(batch)}`);
  }
  const { timestamps } = batch;
  if (
    !Array.isArray(timestamps) &&
    typedArrayKind.call(timestamps) !== "Float64Array"
  ) {
    structural(
      "field-mismatch",
      "batch timestamps must be a number[] or a Float64Array",
    );
  }
  return timestamps;
}

/** The batch's field arrays in schema order; names must match the schema exactly. */
function fieldArraysOf(batch: PutBatch, names: string[]): NumericArray[] {
  const { fields } = batch;
  if (!isObject(fields)) {
    structural("field-mismatch", "batch fields must be an object");
  }
  const given = Object.keys(fields);
  const extra = given.find((name) => !names.includes(name));
  if (extra !== undefined) {
    structural("field-mismatch", `field "${extra}" is not in the schema`);
  }
  return names.map((name) => {
    const values = getOwn(fields, name);
    if (values === undefined) {
      structural("field-mismatch", `field "${name}" is missing`);
    }
    if (!isNumericArray(values)) {
      structural(
        "field-mismatch",
        `field "${name}" must be a number[] or a typed array of numbers`,
      );
    }
    return values;
  });
}

/**
 * The timestamps as slots, throwing for the first timestamp that breaks a
 * rule: at one index, misalignment is reported before the order. The
 * conversion is one call that decides the grid kind once (§4.3) and stops at
 * that timestamp.
 */
function slotsOfTimestamps(
  timestamps: NumericArray,
  n: number,
  grid: Grid,
): Float64Array {
  const slots = new Float64Array(n);
  const i = slotsOf(timestamps as ArrayLike<number>, n, grid, slots);
  if (i === n) return slots;
  const t = timestamps[i] as number;
  if (isAligned(t, grid)) {
    const previous = timestamps[i - 1] as number;
    const code = t === previous ? "duplicate" : "unsorted";
    throw new PutError(
      `timestamp ${t} at index ${i} ${code === "duplicate" ? "repeats" : "is below"} its predecessor ${previous}`,
      {
        code,
        offenderIndex: i,
        offenderTimestamp: t,
        expected: "timestamps strictly ascending",
      },
    );
  }
  const expected = describeGrid(grid);
  const where =
    grid.calendar === undefined ? `on the grid ${expected}` : expected;
  throw new PutError(`timestamp ${show(t)} at index ${i} is not ${where}`, {
    code: "misaligned",
    offenderIndex: i,
    // A non-number offender has no numeric value to report.
    ...(typeof t === "number" ? { offenderTimestamp: t } : {}),
    expected,
  });
}

/** The rejection of the field value at index `i` (N68). */
function valueError(
  name: string,
  dtype: Dtype,
  i: number,
  slots: Float64Array,
  grid: Grid,
  value: string,
  expected: string,
): never {
  // The checked timestamp, from its slot: a getter run since cannot change it.
  const at = msOf(slots[i] as number, grid);
  throw new PutError(
    `field "${name}" (${dtype}) value ${value} at index ${i}, t = ${at}: expected ${expected}`,
    {
      code: "field-mismatch",
      offenderIndex: i,
      offenderTimestamp: at,
      offenderField: name,
      expected,
    },
  );
}

/**
 * Copies a field that may hold invalid values into `data`, a fresh array of
 * its dtype, throwing for the first value the field cannot hold (N68, §4.3):
 * a non-number in any field; in an integer field, a value that is not an
 * integer inside the dtype's range. The scan and the copy are one pass, so
 * each value is read once.
 */
function scanInto(
  data: FieldArray,
  name: string,
  dtype: Dtype,
  values: NumericArray,
  slots: Float64Array,
  grid: Grid,
): void {
  const float = dtype[0] === "f";
  // An integer dtype's inclusive range, from its element size; a float
  // dtype ("f64", "f32") holds every number.
  const half = 2 ** (data.BYTES_PER_ELEMENT * 8 - 1);
  const min = dtype[0] === "u" ? 0 : -half;
  const max = dtype[0] === "u" ? 2 * half - 1 : half - 1;
  // `data` has the batch's length, which the field's own length matched.
  for (let i = 0; i < data.length; i++) {
    const v: unknown = values[i];
    if (typeof v !== "number") {
      // show() never calls the value's own conversion; the type tells "1" from 1.
      valueError(
        name,
        dtype,
        i,
        slots,
        grid,
        show(v) + (v === null ? "" : ` (${typeof v})`),
        "a number",
      );
    }
    // An integer field takes only integers in its range (N68, decision 38):
    // a fraction fails `Number.isInteger`, as do NaN and ±Infinity,
    // and -0 passes (it is an integer).
    if (!float && !(Number.isInteger(v) && v >= min && v <= max)) {
      valueError(
        name,
        dtype,
        i,
        slots,
        grid,
        `${v}`,
        `an integer in [${min}, ${max}]`,
      );
    }
    data[i] = v;
  }
}

/** Timestamps are ascending, so only the two ends can fall outside. */
function assertInside(timestamps: NumericArray, n: number, range: Range): void {
  if (n === 0) return;
  const first = timestamps[0] as number;
  const last = timestamps[n - 1] as number;
  let i = -1;
  if (first < range.start) i = 0;
  else if (last > range.end) {
    // First timestamp past the end.
    i = n - 1;
    while (i > 0 && (timestamps[i - 1] as number) > range.end) i--;
  }
  if (i === -1) return;
  throw new PutError(
    `timestamp ${timestamps[i]} at index ${i} is outside the put range [${range.start}, ${range.end}]`,
    {
      code: "range-mismatch",
      offenderIndex: i,
      offenderTimestamp: timestamps[i] as number,
      expected: `${range.start} <= t <= ${range.end}`,
    },
  );
}

/**
 * Validates a consumer batch and converts it to slot terms. Throws PutError
 * naming the first offender, or InvalidRangeError for a malformed range.
 * Field values are checked (N68) and come back in the schema's dtypes: fresh
 * arrays, or, for a long column already of its dtype, a view of the batch's
 * own, which the caller copies from. `meta` is not looked at here.
 */
export function validateBatch(
  batch: PutBatch,
  config: ResolvedCacheConfig,
  range?: Range,
  grid: Grid = gridOf(config),
): ValidatedBatch {
  const names = Object.keys(config.fields);
  const given = timestampsOf(batch);
  const arrays = fieldArraysOf(batch, names);
  const n = lengthOf(given);
  names.forEach((name, c) => {
    const length = lengthOf(arrays[c] as NumericArray);
    if (length !== n) {
      structural(
        "length-mismatch",
        `field "${name}" has ${length} values for ${n} timestamps`,
      );
    }
  });
  // Read once and first: an end's getter could change a value checked below.
  const inside = isObject(range)
    ? { start: range.start, end: range.end }
    : range;
  const timestamps = mayChange(given) ? firstReading(given, n) : given;
  // Slots now, before any field array is read: a field's getter may rewrite
  // the timestamps, and the batch is converted with the ones checked here.
  const slots = slotsOfTimestamps(timestamps, n, grid);
  let authority: SlotRange | undefined;
  if (inside !== undefined) {
    authority = snapIn(inside, grid);
    assertInside(timestamps, n, inside);
  }

  // (5) Values (N68): field by field in schema order, each converted
  // before anything is stored.
  const fields: Record<string, FieldArray> = {};
  names.forEach((name, c) => {
    const dtype = config.fields[name] as Dtype;
    const values = arrays[c] as NumericArray;
    const Field = FIELD_ARRAYS[dtype];
    // A getter read since the lengths were compared may have detached or
    // resized a typed array.
    if (!Array.isArray(values) && typedArrayLength.call(values) !== n) {
      structural(
        "length-mismatch",
        `field "${name}" changed length during the put`,
      );
    }
    let data: FieldArray;
    if (
      n >= VIEW_FROM &&
      !mayChange(values) &&
      typedArrayKind.call(values) === Field.name
    ) {
      // The field's own storage type holds only valid values, and the store
      // copies what it keeps: a plain view, which no subclass can redefine.
      data = new Field(
        typedArrayBuffer.call(values),
        typedArrayOffset.call(values),
        n,
      );
    } else {
      data = new Field(n);
      // Anything but a number[] is a numeric typed array (fieldArraysOf),
      // whose every element is a number: a float field takes it as it is, and
      // an integer field's own storage array holds only valid values. The
      // element type is the tag (§4.3), never `constructor`, which a caller
      // can redefine; the tag also recognizes an array from another realm.
      // Every other array is scanned.
      if (
        !Array.isArray(values) &&
        (dtype[0] === "f" || typedArrayKind.call(values) === Field.name)
      ) {
        data.set(values);
      } else scanInto(data, name, dtype, values, slots, grid);
    }
    setOwn(fields, name, data);
  });
  return { points: { slots, fields }, authority };
}
