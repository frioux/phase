#!/usr/bin/env node
// Headless playtester for PHASE. It plays a level with the REAL simulation —
// stepPlayer/stepMovers/carryDelta from src/physics.js, driven by a search over
// inputs — and returns the input trace of a route from start to goal.
//
// A found witness proves a level IS completable. The absence of one proves
// nothing: the search is a beam search, so beams get pruned and states get
// merged by a coarse hash. That is why a failed search reports 'UNVERIFIED' and
// this file never says a level is unplayable.
//
// The search: one decision frame is 1/30 s (four 1/120 s substeps), sixteen
// actions per frame, and a beam of the best-scoring states per depth.
//
// Every level is validated before it is searched: exactly one P and one G, and
// both layers sized like the amber layer. That is stricter than mirrorPhase
// authoring tolerates, where a layer's own marker copy or a short row only
// looks harmless.
//
// Usage: node tools/playtest.js [levelIndex] [--trace] [--budget=<ms>]

import { pathToFileURL } from 'node:url';
import { parseLevel, mirrorPhase, isSolid, isHazard, validateLevel } from '../src/grid.js';
import {
  TUNING,
  PLAYER_W,
  PLAYER_H,
  aabbOverlap,
  carryDelta,
  createPlayer,
  makeWorld,
  resolveAfterPhaseChange,
  stepMovers,
  stepPlayer,
} from '../src/physics.js';
import { LEVELS } from '../src/levels.js';

// Exported for tests: a replay must step with the same substep the search used.
export const STEP = 1 / 120;
// Beam bucketing granularity, in units/s of vertical velocity: about a fifth of a
// second of gravity's pull, so a jump's rise, crest and fall land in different
// buckets.
const VY_BAND = 3;
const JUMP_APEX = (TUNING.JUMP_V * TUNING.JUMP_V) / (2 * TUNING.GRAVITY);
// One decision frame is 1/30 s, which is two frames of a 60 Hz display: fine
// enough to jump and toggle deliberately, coarse enough to search.
export const SUBSTEPS = 4;

// Four horizontal combinations (left, right, both, neither) crossed with jump
// held or released, each with the toggle pressed and released: sixteen distinct
// actions per decision frame. Both-direction input is included because physics
// cancels it to zero, which is a useful "stand still with momentum" intent.
// Toggle is a
// modifier rather than an action of its own because the game flips the phase
// without letting go of the stick, so a direction held across a toggle is a
// reachable input the search has to be able to express.
export const ACTIONS = [];
for (const left of [false, true]) {
  for (const right of [false, true]) {
    for (const jump of [false, true]) {
      for (const toggle of [false, true]) {
        ACTIONS.push({ left, right, jump, toggle });
      }
    }
  }
}

// The world lookup physics asks, in grid terms. isSolid/isHazard take integer
// tile coordinates; physics floors before calling.
function worldFor(grid, phase) {
  return makeWorld(
    (x, y) => isSolid(grid, phase, x, y),
    (x, y) => isHazard(grid, x, y),
    { minX: 0, maxX: grid.w },
  );
}

// Level data is shared and stepMovers mutates its movers, so a solve gets its
// own copy; otherwise running two levels (or two tests) would inherit each
// other's mover positions. t and dir default here rather than in stepMovers: a
// mover authored without them would step to NaN, and a NaN rect silently stops
// colliding.
function copyMovers(movers) {
  return movers.map((m) => ({
    ...m,
    from: { ...m.from },
    to: { ...m.to },
    t: m.t ?? 0,
    dir: m.dir ?? 1,
  }));
}

function copyPlayer(p) {
  return {
    x: p.x,
    y: p.y,
    vx: p.vx,
    vy: p.vy,
    w: p.w,
    h: p.h,
    onGround: p.onGround,
    coyote: p.coyote,
    jumpBuffer: p.jumpBuffer,
    facing: p.facing,
    jumpHeld: p.jumpHeld,
    trail: [],
  };
}

// Mover positions depend only on how many substeps have run, not on the player,
// so one timeline per depth serves every state in the beam. Recording the
// pre-step top as well is what carryDelta needs, and writing all four fields
// back per substep makes replaying the timeline idempotent for each state.
//
// `before` is the pose the movers held when the frame began. A toggle's push-out
// must see that pose, because it is the pose the game holds at the instant the
// key is pressed — not whatever substep of this frame the previously expanded
// sibling left the shared movers on.
function advanceMovers(movers, steps) {
  const before = movers.map((m) => ({ x: m.x, y: m.y, prevX: m.prevX, prevY: m.prevY, t: m.t, dir: m.dir }));
  const timeline = [];
  for (let i = 0; i < steps; i++) {
    stepMovers(movers, STEP);
    timeline.push(
      movers.map((m) => ({ x: m.x, y: m.y, prevX: m.prevX, prevY: m.prevY, t: m.t, dir: m.dir })),
    );
  }
  return { before, timeline };
}

function applyPose(movers, pose) {
  for (let i = 0; i < movers.length; i++) {
    const m = movers[i];
    const s = pose[i];
    m.x = s.x;
    m.y = s.y;
    m.prevX = s.prevX;
    m.prevY = s.prevY;
    // t and dir are the clock, not the pose: without them the shared movers
    // keep advancing through 64 x beamSize substeps per depth, and the next
    // depth's timeline is generated from that drifted t.
    m.t = s.t;
    m.dir = s.dir;
  }
}

// Rounded hard enough that near-identical states merge, fine enough that the
// velocity and jump-held flag (which decides whether the next press is a fresh
// edge) survive.
function hashOf(player, phase) {
  return [
    Math.round(player.x * 4),
    Math.round(player.y * 4),
    Math.round(player.vx * 2),
    Math.round(player.vy * 2),
    player.onGround ? 1 : 0,
    player.jumpHeld ? 1 : 0,
    phase,
  ].join(',');
}

function atGoal(player, goal) {
  return aabbOverlap(
    { x: player.x - PLAYER_W / 2, y: player.y, w: PLAYER_W, h: PLAYER_H },
    { x: goal.x, y: goal.y, w: 1, h: 1 },
  );
}

// Anything solid within three rows under the feet: a proxy for "standing on
// something or about to be". Ghost tiles are not solid, so footing is asked of
// the state's own phase world, and the movers published as solid in that phase
// count too — a platform rider has footing exactly when a mover carries them.
function hasFooting(world, player) {
  // The probe reaches a hair above the feet, so a mover whose top is exactly at
  // the feet — the definition of standing on it — registers.
  const feet = { x: player.x - PLAYER_W / 2, y: player.y - 3, w: PLAYER_W, h: 3 + 1e-6 };
  for (const mover of world.movers) {
    if (aabbOverlap(feet, mover)) return true;
  }

  const x0 = Math.floor(player.x - PLAYER_W / 2);
  const x1 = Math.floor(player.x + PLAYER_W / 2);
  const bottom = Math.floor(player.y) - 1;

  for (let ty = bottom; ty > bottom - 3; ty--) {
    for (let tx = x0; tx <= x1; tx++) {
      if (world.isSolid(tx, ty)) return true;
    }
  }
  return false;
}

// Higher is better, and the units are tiles of remaining work.
//
// The vertical term only punishes being so far BELOW the goal that no jump from
// here reaches it. Penalising height itself is what kills a jump arc: every
// state on the way up is momentarily further from the goal line than the state
// that never left the ground, so a closeness score prunes the whole arc and the
// beam ends up holding nothing but one-frame-old hops. One apex of height is
// free, therefore, and everything above it is free too.
function scoreOf(player, world, goal) {
  const climb = Math.max(0, goal.cy - (player.y + JUMP_APEX));
  let score = -Math.abs(goal.cx - player.x) - 2 * climb;
  if (!hasFooting(world, player)) score -= 0.5;
  return score;
}

// One decision frame for one state. Returns null when the state has to be
// dropped: a 'die' event can repeat across substeps, so the first one is
// terminal for this branch. Toggling happens at the top of the frame, exactly
// as the game does it — the new layer is pushed out of before the frame runs.
function stepFrame(node, action, frame, worlds, movers) {
  const player = copyPlayer(node.player);
  let phase = node.phase;

  if (action.toggle) {
    phase = phase === 'amber' ? 'black' : 'amber';
    applyPose(movers, frame.before);
    resolveAfterPhaseChange(player, worlds[phase]);
  }

  const world = worlds[phase];
  const input = { left: action.left, right: action.right, jump: action.jump };

  for (let i = 0; i < SUBSTEPS; i++) {
    applyPose(movers, frame.timeline[i]);
    const carried = carryDelta(player, world.movers);
    player.x += carried.dx;
    player.y += carried.dy;
    const events = stepPlayer(player, input, world, STEP);
    if (events.includes('die')) return null;
  }

  return { player, phase, action, parent: node };
}

// Ranking one generation by score alone collapses the beam. Every state at a
// depth has been alive the same number of frames and mostly shares the same top
// horizontal speed, so x differs by centimetres and the ranking is a coin toss —
// and a coin toss throws away every state that is mid-jump, which is every state
// a gap can be crossed from.
//
// So the generation is bucketed by vertical velocity (and phase), and each band
// keeps its own best states by score. States inside a band have the same
// vertical motion and are therefore comparable by progress; across bands each
// keeps a foothold in the beam, so a jump taking off, cresting and landing all
// survive to be chosen between later. Leftover slots go to the best scores.
function pickBeam(entries, beamWidth) {
  const buckets = new Map();
  for (const entry of entries) {
    const band = Math.round(entry.node.player.vy / VY_BAND);
    const key = `${band}:${entry.node.phase}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(entry);
    else buckets.set(key, [entry]);
  }

  // One slot per band, floored so quota * buckets never exceeds the beam: with a
  // ceiling it overshoots whenever the band count does not divide the beam, and
  // the score-only fallback below then fired on almost every depth, which is the
  // collapse this function exists to prevent. Floored, the overflow list fills
  // the remainder. The fallback is left for the degenerate case of more bands
  // than slots, where one each is already over budget.
  const quota = Math.max(1, Math.floor(beamWidth / Math.max(1, buckets.size)));
  const picked = [];
  const overflow = [];
  for (const bucket of buckets.values()) {
    bucket.sort((a, b) => b.score - a.score);
    picked.push(...bucket.slice(0, quota));
    overflow.push(...bucket.slice(quota));
  }

  if (picked.length > beamWidth) {
    return picked.sort((a, b) => b.score - a.score).slice(0, beamWidth).map((e) => e.node);
  }

  overflow.sort((a, b) => b.score - a.score);
  picked.push(...overflow.slice(0, beamWidth - picked.length));
  return picked.map((entry) => entry.node);
}

function traceOf(node) {
  const trace = [];
  for (let n = node; n.parent !== null; n = n.parent) trace.push(n.action);
  return trace.reverse();
}

// Returns {status, trace, frames, expanded, solved}. `frames` is the depth the
// search reached — the witness length on 'SOLVED', the depth at which a branch
// died out on 'UNVERIFIED', and the depth the clock cut on 'TIMEOUT'.
export function solve(levelDef, options = {}) {
  const { maxDepth = 900, beamWidth = 400, timeBudgetMs = 4000 } = options;

  const grid = parseLevel(levelDef);

  // Parsing is lenient, so a ragged row or a typo'd character would otherwise be
  // searched as the empty cell it parsed into and reported as a search failure.
  // Checked before mirroring: a mirrored layer carries its own copy of the start
  // and goal, which would look like a duplicated one.
  const problems = validateLevel(grid, levelDef.name ?? '<unnamed>');
  if (problems.length > 0) throw new Error(problems.join('\n'));

  if (levelDef.mirrorPhase) mirrorPhase(grid);

  const movers = copyMovers(grid.movers ?? []);
  // A mover keeps its own phase, so one that starts unplaced (no x yet) needs a
  // zero step to land on its `from` point before anything reads its rect.
  stepMovers(movers, 0);

  const worlds = { amber: worldFor(grid, 'amber'), black: worldFor(grid, 'black') };
  // physics collides against every mover the caller publishes, so each world
  // only gets the movers solid in its own phase.
  worlds.amber.movers = movers.filter((m) => (m.phase ?? 'amber') === 'amber');
  worlds.black.movers = movers.filter((m) => (m.phase ?? 'amber') === 'black');

  const goal = { x: grid.goal.x, y: grid.goal.y, cx: grid.goal.x + 0.5, cy: grid.goal.y + 0.5 };
  const start = createPlayer(grid.start.x + 0.5, grid.start.y);
  // The spawn tile's bottom edge is a surface to stand on, so the player opens
  // the level grounded — otherwise a jump could never leave the first frame.
  start.onGround = true;

  const root = { player: start, phase: 'amber', action: null, parent: null };
  let expanded = 0;
  const startedAt = performance.now();
  const outOfTime = () => performance.now() - startedAt > timeBudgetMs;

  if (atGoal(start, goal)) {
    return { status: 'SOLVED', solved: true, trace: [], frames: 0, expanded };
  }

  let beam = [root];
  let depth = 0;

  while (depth < maxDepth) {
    // The clock is checked per depth on top of the per-action check below, so a
    // wide beam cannot overshoot the budget by more than one generation.
    if (outOfTime()) return { status: 'TIMEOUT', solved: false, trace: null, frames: depth, expanded };
    depth += 1;

    const frame = advanceMovers(movers, SUBSTEPS);
    const bestByHash = new Map();

    for (const node of beam) {
      for (const action of ACTIONS) {
        expanded += 1;
        if ((expanded & 1023) === 0 && outOfTime()) {
          return { status: 'TIMEOUT', solved: false, trace: null, frames: depth - 1, expanded };
        }

        const child = stepFrame(node, action, frame, worlds, movers);
        if (child === null) continue;

        if (atGoal(child.player, goal)) {
          const trace = traceOf(child);
          return { status: 'SOLVED', solved: true, trace, frames: trace.length, expanded };
        }

        const hash = hashOf(child.player, child.phase);
        const score = scoreOf(child.player, worlds[child.phase], goal);
        const incumbent = bestByHash.get(hash);
        // Same rounded state, so the futures are the same shape: keep the more
        // promising one rather than expanding both.
        if (incumbent === undefined || score > incumbent.score) {
          bestByHash.set(hash, { node: child, score });
        }
      }
    }

    // An action that died mid-frame left the shared movers part-way through
    // the timeline; the next depth's `before` has to be the frame-end pose.
    applyPose(movers, frame.timeline[SUBSTEPS - 1]);
    beam = pickBeam([...bestByHash.values()], beamWidth);

    // Every branch died: no witness at this depth, and nothing deeper either.
    if (beam.length === 0) {
      return { status: 'UNVERIFIED', solved: false, trace: null, frames: depth, expanded };
    }
  }

  return { status: 'UNVERIFIED', solved: false, trace: null, frames: depth, expanded };
}

// The per-level table. A row is only 'SOLVED' when a witness exists, so the exit
// code is 0 exactly when every selected level was actually played to its goal.
function formatRow(level, index, result, ms) {
  return [
    String(index + 1).padStart(2),
    level.name.padEnd(12),
    result.status.padEnd(11),
    String(result.frames).padStart(5),
    String(result.expanded).padStart(9),
    `${ms.toFixed(0)}ms`.padStart(7),
  ].join('  ');
}

// One token per decision frame: '-' for no horizontal input, 'L'/'R'/'LR', then
// 'J' when jump is held and 'T' when the phase flips that frame.
function actionToken(action) {
  const horizontal =
    action.left && action.right ? 'LR' : action.left ? 'L' : action.right ? 'R' : '-';
  return `${horizontal}${action.jump ? 'J' : ''}${action.toggle ? 'T' : ''}`;
}

function main(argv) {
  const usage =
    `usage: node tools/playtest.js [levelIndex 0-${LEVELS.length - 1}] ` +
    '[--trace] [--budget=<ms>]';
  let indices = LEVELS.map((_, i) => i);
  let showTrace = false;
  let budgetMs;

  for (const arg of argv.slice(2)) {
    if (arg === '--trace') {
      showTrace = true;
    } else if (arg.startsWith('--budget=')) {
      budgetMs = Number(arg.slice('--budget='.length));
      if (!Number.isFinite(budgetMs) || budgetMs <= 0) {
        console.error(usage);
        return 2;
      }
    } else {
      const levelIndex = Number(arg);
      if (!Number.isInteger(levelIndex) || levelIndex < 0 || levelIndex >= LEVELS.length) {
        console.error(usage);
        return 2;
      }
      indices = [levelIndex];
    }
  }

  console.log(['LV', 'NAME'.padEnd(12), 'STATUS'.padEnd(11), 'FRAMES', 'EXPANDED', 'TIME'].join('  '));

  let allSolved = true;
  for (const index of indices) {
    const level = LEVELS[index];
    const startedAt = performance.now();
    let result;
    try {
      result = solve(level, budgetMs === undefined ? {} : { timeBudgetMs: budgetMs });
    } catch (error) {
      // A level that does not validate is an authoring bug, not a search result,
      // so it gets its message rather than a stack trace.
      // validateLevel already prefixes the level name.
      console.error(error.message);
      allSolved = false;
      continue;
    }
    console.log(formatRow(level, index, result, performance.now() - startedAt));
    if (showTrace && result.trace) console.log(result.trace.map(actionToken).join(' '));
    if (result.status !== 'SOLVED') allSolved = false;
  }

  return allSolved ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.argv));
}
