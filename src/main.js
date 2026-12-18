// Entry point for PHASE. This stage wires the level data into the render path:
// `?shot=1&level=N&phase=` renders exactly one frame of LEVELS[N-1] and raises
// `window.__ready` for tools/shot.js. There is no fixture and no second copy of
// any level, so a screenshot labelled level 3 is level 3.
//
// The game loop (input, fixed steps, death and goal handling) replaces the
// single-frame path in the next stage.

import { mirrorPhase, parseLevel, validateLevel } from "./grid.js";
import { stepMovers } from "./physics.js";
import { LEVELS } from "./levels.js";
import { createScene } from "./scene.js";
import { createUI } from "./ui.js";

// Long enough for the level card and the key prompt to finish their CSS fades
// (160-180 ms), so a screenshot of either is never caught half-faded.
const SHOT_SETTLE_MS = 260;

const params = new URLSearchParams(window.location.search);
const phase = params.get("phase") === "black" ? "black" : "amber";
const canvas = document.getElementById("c");

// `?level=N` is 1-based and out-of-range falls back to the first level, which is
// what a hand-typed URL gets instead of a blank page.
const requested = Number(params.get("level"));
const index =
  Number.isInteger(requested) && requested >= 1 && requested <= LEVELS.length ? requested - 1 : 0;

const def = LEVELS[index];
const grid = parseLevel(def);
// Parsing is lenient: a ragged row or a typo'd character becomes an empty cell,
// and the shot would then show a hole where a floor was drawn. Checked before
// mirroring, because a mirrored layer carries its own copy of the start and goal.
const problems = validateLevel(grid, def.name);
if (problems.length > 0) throw new Error(problems.join("\n"));
if (def.mirrorPhase) mirrorPhase(grid);
// A mover has no rect until it has been stepped once, and the scene draws it
// from that rect; a zero step lands it on its authored `from` point.
stepMovers(grid.movers, 0);

const view = createScene(canvas);
const ui = createUI();

view.setPhase(phase);
view.buildLevel(grid);
ui.setLevel(index + 1, def.name);
ui.setTimers(0, 0);
ui.setPhase(phase);
ui.setDeaths(0);

// `?px=` puts the body at that column, which pins the camera against either level
// edge and proves the clamp; the camera briefly eases, so it is snapped onto the
// final pose instead of being left behind.
const px = params.get("px");
if (px !== null && Number.isFinite(Number(px))) {
  const body = { x: Number(px), y: grid.start.y, vy: 0, onGround: true };
  view.updatePlayer(body, 0);
  view.resetCamera(body);
}

// `?card=1` and `?hint=1` raise the two DOM layers a canvas capture could not
// otherwise show. The card is told to keep itself up: the capture waits on a
// fade, and a 1.1 s card would expire under a slow screenshot.
const card = params.get("card") === "1";
const hint = params.get("hint") === "1";
if (hint) ui.hint("shift to toggle  ·  space to jump");
if (card) ui.showCard(`Level ${index + 1}`, def.name, 0);

// One frame is all a screenshot needs, and drawing it inside a frame callback is
// what lets the compositor capture the buffer.
requestAnimationFrame(() => {
  view.render(0);
  if (card || hint) setTimeout(() => (window.__ready = true), SHOT_SETTLE_MS);
  else window.__ready = true;
});
