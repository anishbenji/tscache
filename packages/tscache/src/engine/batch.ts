/**
 * Put validation (docs/architecture.md §2.4, §4.3): checks a consumer batch
 * against the cache's config and converts it to slot terms. A rejected batch
 * is rejected whole, and nothing here mutates its input. The result may view
 * it (`assertIntact`).
 */

import { PutError, type PutErrorCode, show } from "../errors";
import {
  describeGrid,
  type Grid,
  gridOf,
  msOf,
  type SlotRange,
  slotsOf,
  snapIn,
} from "../grid";
import { FIELD_ARRAYS, type FieldArrayConstructor } from "../segment/dtype";
import {
  byteLengthOf,
  sizeOf,
  typedArrayBuffer,
  typedArrayKind,
  typedArrayLength,
  typedArrayOffset,
} from "../segment/intrinsic";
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
 * that timestamp. It reads each once, and what follows goes by the slots: an
 * accessor may answer differently the next time.
 */
function slotsOfTimestamps(
  timestamps: NumericArray,
  n: number,
  grid: Grid,
): Float64Array {
  const slots = new Float64Array(n);
  const bad = slotsOf(timestamps as ArrayLike<number>, n, grid, slots);
  if (bad === undefined) return slots;
  const i = bad.index;
  const slot = slots[i] as number;
  if (!Number.isNaN(slot)) {
    const t = msOf(slot, grid);
    const previous = msOf(slots[i - 1] as number, grid);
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
  const t = bad.timestamp;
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

/**
 * Throws for the first timestamp outside `range`, whose grid points are
 * `inside`. By slot: on a zoned grid, a timestamp converted back may cost
 * lookups again, so only the one reported is.
 */
function assertInside(
  slots: Float64Array,
  grid: Grid,
  range: Range,
  inside: SlotRange | undefined,
): void {
  const n = slots.length;
  if (n === 0) return;
  // Slots are ascending, so only the two ends can fall outside.
  let i = -1;
  if (inside === undefined || (slots[0] as number) < inside.start) i = 0;
  else if ((slots[n - 1] as number) > inside.end) {
    i = slots.findIndex((slot) => slot > inside.end);
  }
  if (i === -1) return;
  const t = msOf(slots[i] as number, grid);
  throw new PutError(
    `timestamp ${t} at index ${i} is outside the put range [${range.start}, ${range.end}]`,
    {
      code: "range-mismatch",
      offenderIndex: i,
      offenderTimestamp: t,
      expected: `${range.start} <= t <= ${range.end}`,
    },
  );
}

function resized(name: string): never {
  structural(
    "length-mismatch",
    `field "${name}" changed length during the put`,
  );
}

/** From this many points a column may be a view; a shorter one costs as much to view as to copy. */
const VIEW_FROM = 16;

/**
 * A view of a typed array that already is what `Field` stores, so that a long
 * column is copied once, into the segments, and not twice. Undefined when it
 * is in shared memory, which another agent can change between the checks and
 * the copy. Nothing else can: only code run by this call could, and none of
 * the application's runs after `assertIntact` until the values are stored.
 * What a clear starts there is the shipped store opener, which only imports.
 */
function viewOf(
  values: NumericArray,
  Field: FieldArrayConstructor,
  n: number,
): FieldArray | undefined {
  const buffer = typedArrayBuffer.call(values);
  return sizeOf(buffer, byteLengthOf) === undefined
    ? undefined
    : new Field(buffer as ArrayBuffer, typedArrayOffset.call(values), n);
}

/**
 * Throws when a column that is a view of the caller's array has lost its
 * length: a getter of the batch detached or shrank it after its turn. One that
 * grew still shows the values that were checked, as a copy would. To be called
 * after the last read of the batch and before anything changes.
 */
export function assertIntact({ slots, fields }: Columns): void {
  if (slots.length < VIEW_FROM) return;
  for (const name of Object.keys(fields)) {
    if (getOwn(fields, name)?.length !== slots.length) resized(name);
  }
}

/**
 * A few values of a typed array for a float field, which takes each as it is.
 * By element: a live feed puts one bar at a time, and calls of the built-in
 * getters and of `set` would cost more than the bar. A typed array that a
 * getter detached or resized shows as an element too few or too many.
 */
function shortColumn(
  values: NumericArray,
  name: string,
  data: FieldArray,
): FieldArray {
  const n = data.length;
  for (let i = 0; i < n; i++) data[i] = values[i] ?? resized(name);
  if (values[n] !== undefined) resized(name);
  return data;
}

/** One field's checked values as an array of its dtype: a fresh one, or a view. */
function columnOf(
  values: NumericArray,
  name: string,
  dtype: Dtype,
  slots: Float64Array,
  grid: Grid,
): FieldArray {
  const n = slots.length;
  const Field = FIELD_ARRAYS[dtype];
  // Anything but a number[] is a numeric typed array (fieldArraysOf), whose
  // every element is a number: a float field takes it as it is, and an
  // integer field's own storage array holds only valid values. The element
  // type is the tag (§4.3), never `constructor`, which a caller can redefine;
  // the tag also recognizes an array from another realm. Every other array is
  // scanned.
  const typed = !Array.isArray(values);
  const float = dtype[0] === "f";
  if (typed && float && n < VIEW_FROM) {
    return shortColumn(values, name, new Field(n));
  }
  // A getter read since the lengths were compared may have detached or
  // resized it.
  if (typed && typedArrayLength.call(values) !== n) resized(name);
  const same = typed && typedArrayKind.call(values) === Field.name;
  const view = same && n >= VIEW_FROM ? viewOf(values, Field, n) : undefined;
  if (view !== undefined) return view;
  const data = new Field(n);
  // An empty one, which may be detached, is not touched.
  if (n === 0) return data;
  if (same || (typed && float)) data.set(values);
  else scanInto(data, name, dtype, values, slots, grid);
  return data;
}

/**
 * Validates a consumer batch and converts it to slot terms. Throws PutError
 * naming the first offender, or InvalidRangeError for a malformed range.
 * Field values are checked (N68) and given as arrays of the schema's dtypes,
 * of which a long one may be a view of the caller's (`assertIntact`). `meta`
 * is not looked at here.
 */
export function validateBatch(
  batch: PutBatch,
  config: ResolvedCacheConfig,
  range?: Range,
  grid: Grid = gridOf(config),
): ValidatedBatch {
  const names = Object.keys(config.fields);
  const timestamps = timestampsOf(batch);
  const arrays = fieldArraysOf(batch, names);
  const n = lengthOf(timestamps);
  names.forEach((name, c) => {
    const length = lengthOf(arrays[c] as NumericArray);
    if (length !== n) {
      structural(
        "length-mismatch",
        `field "${name}" has ${length} values for ${n} timestamps`,
      );
    }
  });
  // Slots now, before any field array is read: a field's getter may rewrite
  // the timestamps, and the batch is converted with the ones checked here.
  const slots = slotsOfTimestamps(timestamps, n, grid);
  // Its ends are read once, after the timestamps, whose errors come first.
  const inside = isObject(range)
    ? { start: range.start, end: range.end }
    : range;
  let authority: SlotRange | undefined;
  if (inside !== undefined) {
    authority = snapIn(inside, grid);
    assertInside(slots, grid, inside, authority);
  }

  // (5) Values (N68): field by field in schema order, before anything is kept.
  const fields: Record<string, FieldArray> = {};
  names.forEach((name, c) => {
    const dtype = config.fields[name] as Dtype;
    const values = arrays[c] as NumericArray;
    setOwn(fields, name, columnOf(values, name, dtype, slots, grid));
  });
  return { points: { slots, fields }, authority };
}
