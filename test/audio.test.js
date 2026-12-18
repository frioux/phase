// The one part of audio a headless test can actually judge: the spec table every
// sound is voiced from. The sounds themselves are synthesized and cannot be
// heard here, so this pins the data instead of the noise.

import { test } from "node:test";
import assert from "node:assert/strict";
import { blipSpec } from "../src/audio.js";

const EVENTS = ["jump", "land", "toggle", "die", "goal"];
const OSCILLATOR_TYPES = ["sine", "square", "sawtooth", "triangle"];

test("every event has a synth spec", () => {
  for (const e of EVENTS) assert.ok(blipSpec(e)?.freq > 0);
});

test("every spec has a usable pitch, voicing and duration", () => {
  for (const e of EVENTS) {
    const spec = blipSpec(e);
    assert.ok(Number.isFinite(spec.freq) && spec.freq > 0, `${e} freq ${spec.freq}`);
    assert.ok(
      spec.type === "noise" || OSCILLATOR_TYPES.includes(spec.type),
      `${e} type ${spec.type}`,
    );
    assert.ok(Number.isFinite(spec.dur) && spec.dur > 0, `${e} dur ${spec.dur}`);
  }
});

// Everything is short and dry except the goal fanfare, which is the one sound
// allowed past a quarter second so it can land four notes.
test("no sound is longer than a quarter second except the goal", () => {
  for (const e of EVENTS.filter((name) => name !== "goal")) {
    assert.ok(blipSpec(e).dur <= 0.25, `${e} dur ${blipSpec(e).dur}`);
  }
  assert.ok(blipSpec("goal").dur > 0.25);
});

test("unknown events have no spec", () => {
  assert.equal(blipSpec("nope"), undefined);
  assert.equal(blipSpec("toString"), undefined);
});

test("the spec table cannot be mutated into an unplayable state", () => {
  const spec = blipSpec("jump");
  assert.throws(() => {
    "use strict";
    spec.freq = -1;
  });
  assert.ok(blipSpec("jump").freq > 0);
});
