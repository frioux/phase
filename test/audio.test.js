// The one part of audio a headless test can actually judge: the spec table every
// sound is voiced from. The sounds themselves are synthesized and cannot be
// heard here, so this pins the data instead of the noise.

import { test } from "node:test";
import assert from "node:assert/strict";
import { blipSpec, createAudio } from "../src/audio.js";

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

// There is no audio in Node, so these stand a recording graph in for Web Audio:
// every node remembers whether it was disconnected, and the test ends the source
// by hand the way the browser would. What is checked is the teardown, not the
// sound — a session builds an unbounded number of one-shot nodes, and a stopped
// node that is still connected stays in the graph.
function fakeAudio() {
  const created = [];
  const param = () => ({ value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} });

  class Node {
    constructor(kind) {
      this.kind = kind;
      this.onended = null;
      this.disconnected = false;
      created.push(this);
    }
    connect(target) {
      return target;
    }
    disconnect() {
      this.disconnected = true;
    }
    start() {}
    stop() {}
  }

  class FakeAudioContext {
    constructor() {
      this.destination = { kind: "destination" };
      this.state = "running";
      this.sampleRate = 48000;
      this.currentTime = 0;
    }
    createGain() {
      const node = new Node("gain");
      node.gain = param();
      return node;
    }
    createOscillator() {
      const node = new Node("oscillator");
      node.frequency = param();
      return node;
    }
    createBiquadFilter() {
      const node = new Node("filter");
      node.frequency = param();
      node.Q = param();
      return node;
    }
    createBufferSource() {
      return new Node("source");
    }
    createBuffer(channels, frames) {
      return { getChannelData: () => new Float32Array(frames) };
    }
  }

  return { FakeAudioContext, created };
}

// Plays one event through the recording graph and returns the nodes it built,
// minus the master gain, which belongs to the context rather than the event.
function playRecorded(event) {
  const { FakeAudioContext, created } = fakeAudio();
  const hadAudioContext = Object.hasOwn(globalThis, "AudioContext");
  const previous = globalThis.AudioContext;
  globalThis.AudioContext = FakeAudioContext;
  try {
    const audio = createAudio();
    audio[event](1);
  } finally {
    if (hadAudioContext) globalThis.AudioContext = previous;
    else delete globalThis.AudioContext;
  }
  assert.ok(created.length > 1, `${event} built no nodes`);
  return created.slice(1);
}

test("a blip disconnects its oscillator and gain when the source ends", () => {
  const nodes = playRecorded("jump");
  const oscillator = nodes.find((node) => node.kind === "oscillator");
  const gain = nodes.find((node) => node.kind === "gain");
  assert.equal(typeof oscillator.onended, "function", "the source must own the teardown");

  oscillator.onended();
  assert.ok(oscillator.disconnected, "the oscillator stayed in the graph");
  assert.ok(gain.disconnected, "the gain stayed in the graph");
});

test("the toggle's whoosh disconnects its source, filter and gain", () => {
  const nodes = playRecorded("toggle");
  const source = nodes.find((node) => node.kind === "source");
  const filter = nodes.find((node) => node.kind === "filter");
  const gain = nodes.find((node) => node.kind === "gain");
  assert.equal(typeof source.onended, "function", "the source must own the teardown");

  source.onended();
  for (const node of [source, filter, gain]) {
    assert.ok(node.disconnected, `the ${node.kind} stayed in the graph`);
  }
});
