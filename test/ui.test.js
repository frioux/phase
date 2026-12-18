// The only part of the HUD that can be judged without a DOM: the clock string.
// Its whole job is to be a fixed width, so a digit rolling over moves nothing on
// screen. jsdom is not a dependency, so the widgets themselves are verified by
// screenshot instead.

import { test } from "node:test";
import assert from "node:assert/strict";
import { formatClock } from "../src/ui.js";

test("the clock renders minutes, seconds and hundredths", () => {
  assert.equal(formatClock(0), "00:00.00");
  assert.equal(formatClock(12.345), "00:12.35");
  assert.equal(formatClock(60.004), "01:00.00");
  assert.equal(formatClock(75.5), "01:15.50");
});

// Ten minutes used to render `10:00.00` against a seven-character column, which
// widened the block mid-run.
test("the clock pads the minutes to two digits", () => {
  assert.equal(formatClock(600), "10:00.00");
  assert.equal(formatClock(599.999), "10:00.00");
});

test("every clock value is eight characters wide", () => {
  for (const seconds of [0, 0.5, 9.994, 12.345, 59.999, 60, 61, 599, 600, 3599.999]) {
    assert.equal(formatClock(seconds).length, 8, `${seconds} -> ${formatClock(seconds)}`);
  }
});

// A clock fed a broken timer shows zero rather than `NaN` or `undefined`.
test("a non-finite or negative time renders as zero", () => {
  for (const bad of [undefined, null, NaN, -1, Infinity, "12"]) {
    assert.equal(formatClock(bad), "00:00.00", String(bad));
  }
});
