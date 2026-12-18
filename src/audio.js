// Synthesized audio for PHASE. There are no asset files: every sound in the game
// is an oscillator or a noise burst built on demand, so this module is the whole
// soundtrack.
//
// The design is short, dry and punchy — blips with fast gain envelopes, no
// reverb tail, nothing past a quarter second except the goal arpeggio. The
// toggle is the loudest sound in the game because it is the only one the player
// is asked to understand: a band-filtered noise whoosh sweeping upward, so
// flipping which world is solid feels like the world inverting.
//
// Two hard runtime rules. A browser refuses to start an AudioContext outside a
// user gesture, so the context is created by the first pointer or key event — a
// sound asked for before that still schedules fine, it simply stays suspended
// until the gesture arrives. And audio is a garnish: every path that touches Web
// Audio is guarded, so a browser without it, or a context that never resumes, can
// never break the game loop.

const MASTER_GAIN = 0.32;

// Fast attack and exponential decay, in seconds. Short enough that a jump reads
// as a click of pitch rather than a note.
const ATTACK = 0.006;
// Exponential ramps cannot reach zero, and this is quiet enough to be silence.
const SILENCE = 0.0001;

// The pure part: how each event is voiced. `freq` is the starting pitch in Hz,
// `type` is an oscillator waveform — or 'noise' for the filtered-noise burst the
// toggle is made of — and `dur` is the full length in seconds. The goal's
// duration covers its four notes, which is why it is the one sound allowed past
// a quarter second.
const BLIP_SPECS = Object.freeze({
  jump: Object.freeze({ freq: 560, type: "square", dur: 0.09 }),
  land: Object.freeze({ freq: 180, type: "triangle", dur: 0.08 }),
  toggle: Object.freeze({ freq: 1200, type: "noise", dur: 0.22 }),
  die: Object.freeze({ freq: 440, type: "sawtooth", dur: 0.25 }),
  goal: Object.freeze({ freq: 523.25, type: "square", dur: 0.6 }),
});

// The goal is a four-note major arpeggio built from its starting pitch.
const GOAL_STEPS = [1, 1.25, 1.5, 2];
const GOAL_NOTE_GAP = 0.09;
const GOAL_NOTE_DUR = 0.16;

export function blipSpec(name) {
  return Object.hasOwn(BLIP_SPECS, name) ? BLIP_SPECS[name] : undefined;
}

export function createAudio() {
  let context = null;
  let master = null;
  let noise = null;
  let muted = false;

  // Creates the context, or resumes a suspended one. Deliberately independent of
  // `muted`: muting silences playback rather than blocking the gesture that is
  // allowed to start audio, so unmuting later does not need a second click.
  function createContext() {
    if (context) {
      // A context that was created outside a gesture, or suspended by the
      // browser, makes no sound until it is resumed. `resume()` rejects rather
      // than throws when the browser refuses, so the rejection is swallowed here:
      // a refused resume is silence, not an error in the game loop.
      if (context.state === "suspended") {
        try {
          const resumed = context.resume();
          if (resumed && typeof resumed.catch === "function") resumed.catch(() => {});
        } catch {
          // Same as a refused resume: silence now, the next call retries.
        }
      }
      return context;
    }

    const AudioContext = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!AudioContext) return null;
    try {
      context = new AudioContext();
      master = context.createGain();
      master.gain.value = MASTER_GAIN;
      master.connect(context.destination);
    } catch {
      context = null;
      master = null;
      return null;
    }
    return context;
  }

  // Created once per context: a noise buffer is a quarter second of random
  // samples, which is cheap but pointless to allocate per toggle.
  function noiseBuffer(ctx) {
    if (noise) return noise;
    const frames = Math.ceil(ctx.sampleRate * 0.25);
    noise = ctx.createBuffer(1, frames, ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < frames; i++) data[i] = Math.random() * 2 - 1;
    return noise;
  }

  // One voiced note: the waveform, a pitch ramp, and a gain envelope that starts
  // at silence and decays exponentially, which is what makes it dry. `freq`
  // defaults to the spec's pitch and is overridden note by note in the arpeggio.
  //
  // `onended` is the cleanup: a session makes an unbounded number of one-shot
  // nodes, and a stopped node that is still connected stays in the graph.
  function tone(ctx, spec, at, { freq = spec.freq, freqEnd, peak, dur = spec.dur }) {
    const start = ctx.currentTime + at;
    const oscillator = ctx.createOscillator();
    oscillator.type = spec.type;
    oscillator.frequency.setValueAtTime(freq, start);
    if (freqEnd !== undefined) {
      oscillator.frequency.exponentialRampToValueAtTime(freqEnd, start + dur);
    }

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(SILENCE, start);
    gain.gain.exponentialRampToValueAtTime(peak, start + ATTACK);
    gain.gain.exponentialRampToValueAtTime(SILENCE, start + dur);

    oscillator.onended = () => {
      oscillator.disconnect();
      gain.disconnect();
    };
    oscillator.connect(gain).connect(master);
    oscillator.start(start);
    oscillator.stop(start + dur + 0.02);
  }

  // The toggle: white noise through a band-pass that sweeps up two octaves and a
  // half, with a slow attack compared to a blip so it reads as a whoosh. This is
  // the loudest sound in the game.
  function whoosh(ctx, spec) {
    const start = ctx.currentTime;
    const source = ctx.createBufferSource();
    source.buffer = noiseBuffer(ctx);

    const band = ctx.createBiquadFilter();
    // Wide (Q below 1) because a narrow band eats most of the noise energy and
    // the whoosh has to be the loudest thing in the game.
    band.type = "bandpass";
    band.Q.value = 0.6;
    band.frequency.setValueAtTime(spec.freq * 0.3, start);
    band.frequency.exponentialRampToValueAtTime(spec.freq * 1.7, start + spec.dur * 0.65);
    band.frequency.exponentialRampToValueAtTime(spec.freq * 0.55, start + spec.dur);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(SILENCE, start);
    // The band-pass strips most of the amplitude, so the peak is well above 1 to
    // land it louder than a jump without clipping the master bus.
    gain.gain.exponentialRampToValueAtTime(2.6, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(SILENCE, start + spec.dur);

    source.connect(band).connect(gain).connect(master);
    // The source owns the teardown for the whole graph it fed, filter included.
    source.onended = () => {
      source.disconnect();
      band.disconnect();
      gain.disconnect();
    };
    source.start(start);
    source.stop(start + spec.dur + 0.02);
  }

  function play(name, options) {
    if (muted) return;
    const spec = blipSpec(name);
    const ctx = spec && createContext();
    if (!ctx) return;

    try {
      switch (name) {
        case "jump":
          // Upward chirp: the pitch ramp is the jump.
          tone(ctx, spec, 0, { freqEnd: spec.freq * 1.5, peak: 0.7 });
          break;
        case "land": {
          // Harder landings are louder and lower, so a small step down off a
          // ledge and a long fall do not sound the same.
          const intensity = clamp01(options.intensity);
          tone(ctx, spec, 0, {
            freqEnd: spec.freq * (0.7 - 0.25 * intensity),
            peak: 0.18 + 0.42 * intensity,
          });
          break;
        }
        case "toggle":
          whoosh(ctx, spec);
          break;
        case "die":
          // A saw dropping three octaves: the pitch fall is the slump.
          tone(ctx, spec, 0, { freqEnd: 55, peak: 0.55 });
          break;
        case "goal":
          GOAL_STEPS.forEach((step, i) => {
            tone(ctx, spec, i * GOAL_NOTE_GAP, {
              freq: spec.freq * step,
              peak: 0.45,
              dur: GOAL_NOTE_DUR,
            });
          });
          break;
      }
    } catch {
      // A failed node graph must not take the frame down with it.
    }
  }

  // The context may only be created inside a gesture. Registering three passive
  // one-shot listeners costs nothing and covers a keyboard start as well as a
  // mouse start, and `once` keeps them from piling up.
  if (typeof globalThis.addEventListener === "function") {
    const unlock = () => createContext();
    for (const type of ["pointerdown", "keydown", "touchstart"]) {
      globalThis.addEventListener(type, unlock, { once: true, passive: true });
    }
  }

  return {
    jump() {
      play("jump");
    },
    land(intensity) {
      play("land", { intensity });
    },
    toggle() {
      play("toggle");
    },
    die() {
      play("die");
    },
    goal() {
      play("goal");
    },
    setMuted(next) {
      muted = Boolean(next);
    },
    get muted() {
      return muted;
    },
  };
}

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}
