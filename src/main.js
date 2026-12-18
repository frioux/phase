// Entry point for PHASE: boots the renderer, audio, HUD and the run, and owns
// the loop that ties physics, the phase toggle and the level flow together.
//
// Two paths share the page. The default is the game. `?shot=1&level=N&phase=`
// renders exactly one frame of level N and raises `window.__ready`, which is
// what tools/shot.js waits for; it renders the same level data the game does, so
// a screenshot labelled level 3 is level 3.
//
// Physics only ever sees whole 1/120 s steps: requestAnimationFrame time is
// accumulated and handed to fixedSteps, so the simulation is identical on a
// 30 Hz and a 144 Hz display.

import { isHazard, isSolid, mirrorPhase, parseLevel, validateLevel } from "./grid.js";
import {
  PLAYER_H,
  PLAYER_W,
  TUNING,
  aabbOverlap,
  carryDelta,
  createPlayer,
  makeWorld,
  resolveAfterPhaseChange,
  stepMovers,
  stepPlayer,
} from "./physics.js";
import {
  advanceLevel,
  createGame,
  fixedSteps,
  pauseForCard,
  respawn,
  restartLevel,
  resumeFromCard,
  startRun,
  tickClock,
  togglePhase,
} from "./game.js";
import { LEVELS } from "./levels.js";
import { createScene } from "./scene.js";
import { createAudio } from "./audio.js";
import { CARD_FADE_MS, CARD_SECONDS, createUI, formatClock } from "./ui.js";

const STEP = 1 / 120;
// The longest frame the accumulator absorbs. A tab-out reports many seconds at
// once; fixedSteps clamps the substep count, and this keeps the leftover from
// banking a second of simulation.
const MAX_FRAME_DT = 0.1;
// Long enough for the level card and the key prompt to finish their CSS fades
// (160-180 ms), so a screenshot of either is never caught half-faded.
const SHOT_SETTLE_MS = 260;

const LEFT_CODES = new Set(["ArrowLeft", "KeyA"]);
const RIGHT_CODES = new Set(["ArrowRight", "KeyD"]);
const JUMP_CODES = new Set(["Space", "KeyW", "ArrowUp"]);
const TOGGLE_CODES = new Set(["ShiftLeft", "ShiftRight", "KeyX"]);

const params = new URLSearchParams(window.location.search);
const shotMode = params.get("shot") === "1";
const shotPhase = params.get("phase") === "black" ? "black" : "amber";

const canvas = document.getElementById("c");
const view = createScene(canvas);
const audio = createAudio();
const ui = createUI();
const game = createGame(LEVELS.length);

// Replaced by every level load and every respawn, so nothing may hold onto the
// body across a transition.
let player = null;
let grid = null;
// One timeline, stepped once per substep. Each phase world publishes the subset
// of these rects that is solid in it, so a mover carries and collides according
// to the phase the player is in without being simulated twice.
let movers = [];
let worlds = { amber: null, black: null };
// The clock values last handed to the HUD: setTimers is called once per rendered
// frame, not once per fixed step.
let shownLevelTime = -1;
let shownRunTime = -1;
// Keys currently down, by KeyboardEvent.code. Only held state lives here; the
// toggle, restart and mute presses are acted on in the keydown handler, because
// they are edges and a keydown repeat must not fire them again.
const held = new Set();
let last = performance.now();
// Simulated time owed to physics, in seconds.
let accumulator = 0;
// The pending end of a level card's pause. A level transition, a death and an R
// press can all replace the card, so only the newest timer may resume the game.
let cardTimer = null;

// Physics asks `isSolid(tileX, tileY)` in tile coordinates; the grid reads a
// packed array, so the coordinates are floored here as well as in the physics
// sweep. Bounds are required and are what stops a phase push-out ejecting the
// player out of the level sideways.
function worldFor(levelGrid, phase) {
  return makeWorld(
    (x, y) => isSolid(levelGrid, phase, Math.floor(x), Math.floor(y)),
    (x, y) => isHazard(levelGrid, Math.floor(x), Math.floor(y)),
    { minX: 0, maxX: levelGrid.w },
  );
}

// LEVELS is module data every reload reads, and stepMovers mutates the rects it
// is given, so a load works on its own copies rather than the authored objects.
function copyMovers(defs) {
  return (defs ?? []).map((m) => ({
    ...m,
    from: { ...m.from },
    to: { ...m.to },
    t: m.t ?? 0,
    dir: m.dir ?? 1,
  }));
}

// Parsing does not check the authored text: a ragged row or a typo'd character
// parses into empty cells, and the level would then load with a hole where a
// floor was drawn. Loud here, once per load.
function prepareGrid(def) {
  const parsed = parseLevel(def);
  const problems = validateLevel(parsed, def.name);
  if (problems.length > 0) throw new Error(problems.join("\n"));
  if (def.mirrorPhase) mirrorPhase(parsed);
  return parsed;
}

// Everything a level entry has to happen in the same order: world, body, scene,
// HUD. The body's y is its AABB bottom, so the start tile's bottom edge is
// exactly where the feet belong, and the row under 'P' is solid, which is why it
// opens grounded.
function loadLevel(index, { announce = true } = {}) {
  const def = LEVELS[index];
  grid = prepareGrid(def);

  movers = copyMovers(grid.movers);
  // An unstepped mover has no rect yet, and both the scene and the physics read
  // one from `m.x`/`m.y`.
  stepMovers(movers, 0);

  worlds = { amber: worldFor(grid, "amber"), black: worldFor(grid, "black") };
  worlds.amber.movers = movers.filter((m) => (m.phase ?? "amber") === "amber");
  worlds.black.movers = movers.filter((m) => (m.phase ?? "amber") === "black");

  player = createPlayer(grid.start.x + 0.5, grid.start.y);
  player.onGround = true;

  game.phase = "amber";
  view.setPhase("amber");
  // Rebuilds the level, stands the body on the start tile and snaps the camera
  // onto it; a level entry must never sweep the view across the level. The
  // stepped mover list is what gets drawn, so the platform on screen is the rect
  // physics collides with.
  view.buildLevel(grid, movers);
  ui.setLevel(index + 1, def.name);
  ui.setPhase("amber");
  ui.setDeaths(game.deaths);
  // Force the clocks to be written on the next frame, which is what makes a
  // level change and a respawn show 00:00.00 instead of the previous attempt.
  shownLevelTime = -1;
  shownRunTime = -1;

  if (announce) {
    // The card covers the level, so the attempt waits for it: the mode stops
    // both clocks and the body, and the pause outlasts the card's fade so play
    // never starts under a half-transparent plate.
    pauseForCard(game);
    ui.showCard(`Level ${index + 1}`, def.name);
    // Only level 2 authors a hint; the field is absent everywhere else.
    if (def.hint) ui.hint(def.hint);
    clearTimeout(cardTimer);
    cardTimer = setTimeout(() => resumeFromCard(game), CARD_SECONDS * 1000 + CARD_FADE_MS);
  } else {
    clearTimeout(cardTimer);
    cardTimer = null;
    ui.hideCard();
  }
}

// Toggling is legal at any moment, mid-air included: the layer that just became
// solid pushes the body out of it now, rather than waiting for the next step to
// resolve an overlap the player never saw coming. The swap is instant — only the
// picture is animated, by the scene, which slides the two planes past each other.
function toggle() {
  if (game.mode !== "playing") return;
  togglePhase(game);
  resolveAfterPhaseChange(player, worlds[game.phase]);
  view.setPhase(game.phase, { tween: true });
  view.toggleFlash();
  ui.setPhase(game.phase);
  ui.flash();
  audio.toggle();
}

// The first 'die' event of a step is the death; physics repeats it on every
// substep the body stays lethal, so the caller acts once and respawns.
function die() {
  audio.die();
  view.shake(0.6);
  respawn(game);
  // A reload is the whole respawn: fresh movers, body back on the start tile,
  // camera snapped, and no card over the attempt the player just lost.
  loadLevel(game.levelIndex, { announce: false });
}

function reachGoal() {
  audio.goal();
  advanceLevel(game);

  if (game.mode === "runComplete") {
    ui.showCard("Run complete", `${formatClock(game.runTime)}  ·  ${game.deaths} deaths`, 0);
    return;
  }
  loadLevel(game.levelIndex, { announce: true });
}

function atGoal() {
  if (!grid.goal) return false;
  return aabbOverlap(
    { x: player.x - PLAYER_W / 2, y: player.y, w: PLAYER_W, h: PLAYER_H },
    { x: grid.goal.x, y: grid.goal.y, w: 1, h: 1 },
  );
}

function readInput() {
  return {
    left: [...LEFT_CODES].some((code) => held.has(code)),
    right: [...RIGHT_CODES].some((code) => held.has(code)),
    jump: [...JUMP_CODES].some((code) => held.has(code)),
  };
}

// One frame of simulation as `steps` whole fixed steps: movers first, then the
// body, which is the order that lets a standing player be carried before their
// own X-then-Y resolve runs.
function simulate(steps) {
  const input = readInput();

  for (let i = 0; i < steps; i++) {
    tickClock(game, STEP);

    stepMovers(movers, STEP);
    const world = worlds[game.phase];
    const carried = carryDelta(player, world.movers);
    player.x += carried.dx;
    player.y += carried.dy;

    // The landing sound reads the speed the body arrives with, which is its
    // velocity before this step's gravity and resolve.
    const fallSpeed = -player.vy;
    const events = stepPlayer(player, input, world, STEP);

    for (const event of events) {
      if (event === "jump") audio.jump();
      else if (event === "land") audio.land(clamp01(fallSpeed / TUNING.MAX_FALL));
      else if (event === "die") {
        die();
        return;
      }
    }

    if (atGoal()) {
      reachGoal();
      return;
    }
  }
}

function syncTimers() {
  if (game.levelTime === shownLevelTime && game.runTime === shownRunTime) return;
  shownLevelTime = game.levelTime;
  shownRunTime = game.runTime;
  ui.setTimers(game.levelTime, game.runTime);
}

function beginRun() {
  if (game.mode !== "title") return;
  // The keyboard is the game's; the title is the only place a click means
  // anything, and that click is also the gesture Web Audio needs.
  ui.hideCard();
  startRun(game);
  loadLevel(game.levelIndex, { announce: true });
}

function onKeyDown(event) {
  const code = event.code;

  if (game.mode === "title") {
    // The start press is spent on the title, so a Space that starts the game
    // does not also become a jump on the first step.
    event.preventDefault();
    beginRun();
    return;
  }

  if (TOGGLE_CODES.has(code)) {
    event.preventDefault();
    if (!event.repeat) toggle();
    return;
  }

  if (code === "KeyR") {
    event.preventDefault();
    if (event.repeat || game.mode === "runComplete") return;
    restartLevel(game);
    loadLevel(game.levelIndex, { announce: false });
    return;
  }

  if (code === "KeyM") {
    if (!event.repeat) audio.setMuted(!audio.muted);
    return;
  }

  if (LEFT_CODES.has(code) || RIGHT_CODES.has(code) || JUMP_CODES.has(code)) {
    // Arrows and Space scroll the page, which is never what this page wants.
    event.preventDefault();
    held.add(code);
  }
}

function onKeyUp(event) {
  held.delete(event.code);
}

function frame(now) {
  const frameDt = Math.min(Math.max((now - last) / 1000, 0), MAX_FRAME_DT);
  last = now;

  if (game.mode === "playing") {
    accumulator += frameDt;
    const steps = fixedSteps(accumulator);
    simulate(steps);
    accumulator = Math.max(0, accumulator - steps * STEP);
  } else {
    accumulator = 0;
  }

  // The body, the trail and the camera run on render time, once per frame; the
  // simulation above owns everything that has to be deterministic.
  view.updatePlayer(player, frameDt);
  view.render(frameDt);
  syncTimers();
  requestAnimationFrame(frame);
}

if (shotMode) {
  const requested = Number(params.get("level"));
  const index =
    Number.isInteger(requested) && requested >= 1 && requested <= LEVELS.length ? requested - 1 : 0;

  loadLevel(index, { announce: false });
  // The phase is set after the load, which always opens on amber, so a shot of
  // `phase=black` shows the black layer solid.
  view.setPhase(shotPhase);
  ui.setPhase(shotPhase);
  ui.setTimers(0, 0);
  ui.setDeaths(0);

  // `?px=` puts the body at that column, which pins the camera against either
  // level edge and proves the clamp; the camera briefly eases, so it is snapped
  // onto the final pose instead of being left behind.
  const px = params.get("px");
  if (px !== null && Number.isFinite(Number(px))) {
    player.x = Number(px);
    view.updatePlayer(player, 0);
    view.resetCamera(player);
  } else {
    view.updatePlayer(player, 0);
  }

  // `?card=1` and `?hint=1` raise the two DOM layers a canvas capture could not
  // otherwise show. The card is told to keep itself up: the capture waits on a
  // fade, and a 1.1 s card would expire under a slow screenshot.
  const card = params.get("card") === "1";
  const hint = params.get("hint") === "1";
  if (hint) ui.hint("shift to toggle  ·  space to jump");
  if (card) ui.showCard(`Level ${index + 1}`, LEVELS[index].name, 0);

  requestAnimationFrame(() => {
    view.render(0);
    if (card || hint) setTimeout(() => (window.__ready = true), SHOT_SETTLE_MS);
    else window.__ready = true;
  });
} else {
  loadLevel(0, { announce: false });
  ui.showCard("PHASE", "any key to start", 0);

  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("pointerdown", beginRun);
  // A key held when the window loses focus never delivers its keyup, and a stuck
  // direction would run the player off the level the moment they come back.
  window.addEventListener("blur", () => held.clear());

  // Dev-only handle for the headless browser drive in tools/drive.js: the HUD
  // reports the phase and the clocks, but nothing else exposes the simulated
  // body, the stepped movers, or what the scene actually drew. `import.meta.env.DEV`
  // is a literal `false` in a production build, so this block is compiled out of
  // the bundle rather than shipped with live game objects on the page.
  if (import.meta.env.DEV) {
    window.__phase = {
      game,
      get player() {
        return player;
      },
      get movers() {
        return movers;
      },
      get scene() {
        return view.scene;
      },
    };
  }

  requestAnimationFrame(frame);
}

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}
