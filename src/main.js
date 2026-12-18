// Entry point. Task 5 only needs the render path: a placeholder fixture level
// drawn by src/scene.js, plus the `?shot=1` mode that renders exactly one frame
// and raises `window.__ready` for tools/shot.js. The real game loop replaces
// this file once the simulation is wired up.
//
// Until src/levels.js exists, the fixture below stands in for level data: a
// floor, platforms in both layers, one hazard and one mover.

import { parseLevel, validateLevel } from "./grid.js";
import { createPlayer, stepMovers } from "./physics.js";
import { createScene } from "./scene.js";
import { createUI } from "./ui.js";

const FIXTURE = {
  name: "fixture",
  amber: [
    "........................",
    "........................",
    "..............####......",
    "........................",
    "......####..............",
    "........................",
    "....................###.",
    "........................",
    "......P............G....",
    "########################",
  ],
  black: [
    "........................",
    "........................",
    "........................",
    "......####..............",
    "........................",
    "................####....",
    "........................",
    "........................",
    "..........^^^...........",
    "########....############",
  ],
  movers: [
    // A slab that slides along the floor. Its bottom edge is exactly the floor's
    // top surface, so a screenshot shows whether a mover is anchored at its
    // bottom-left corner.
    {
      phase: "amber",
      from: { x: 14, y: 1 },
      to: { x: 18, y: 1 },
      speed: 2,
      w: 2,
      h: 0.5,
      t: 0.35,
      dir: 1,
    },
  ],
};

const params = new URLSearchParams(window.location.search);
const canvas = document.getElementById("c");
// Long enough for the level card and the key prompt to finish their CSS fades
// (160-180 ms), so a screenshot of either is never caught half-faded. Only shot
// mode waits on it.
const SHOT_SETTLE_MS = 260;
const grid = parseLevel(FIXTURE);

// A hand-typed fixture is only worth anything if it parses into the shape it
// looks like, so a typo is loud here rather than a strange screenshot.
const problems = validateLevel(grid, FIXTURE.name);
if (problems.length > 0) throw new Error(problems.join("\n"));

const view = createScene(canvas);
const ui = createUI();
view.setPhase(params.get("phase") === "black" ? "black" : "amber");
// The loop steps movers before the player, so a build needs one step to place
// them at their starting t instead of leaving their rect unset.
stepMovers(grid.movers, 0);
view.buildLevel(grid);

if (params.get("shot") === "1") {
  // One frame has no history behind it, so the trail is fed the fall that led to
  // the spawn: without it a screenshot could never show whether the trail reads.
  // The arc is a stand-in for the simulation, which the game loop owns.
  //
  // `?px=` moves where that arc lands, so a shot can put the player at either end
  // of the level and prove the camera's clamp. The camera is snapped onto the final
  // pose instead of left easing behind the stand-in arc.
  const px = params.get("px");
  const landX = px !== null && Number.isFinite(Number(px)) ? Number(px) : grid.start.x + 0.5;
  const pose = createPlayer(landX + 2.4, grid.start.y);
  const frames = 14;
  for (let i = 0; i <= frames; i++) {
    const t = i / frames; // 0 at the top of the arc, 1 standing on the start
    pose.x = landX + 2.4 * (1 - t);
    pose.y = grid.start.y + 1.6 * (1 - t) * (1 - t);
    view.updatePlayer(pose, 1 / 60);
  }
  view.resetCamera(pose);

  // The HUD is populated from the same fixture the shot renders, so a screenshot
  // shows the real widgets rather than empty boxes. The game loop feeds these
  // calls from the simulation in Task 12; when it does, this block is deletable
  // on its own.
  ui.setLevel(1, FIXTURE.name);
  ui.setTimers(0, 0);
  ui.setPhase(params.get("phase") === "black" ? "black" : "amber");
  ui.setDeaths(0);

  // `?card=1` and `?hint=1` raise the two DOM layers shot mode can otherwise not
  // show. They are raised before the render so they sit over a drawn frame.
  const card = params.get("card") === "1";
  const hint = params.get("hint") === "1";
  if (hint) ui.hint("shift to toggle  ·  space to jump");
  if (card) ui.showCard("Level 1", "the amber world is solid. the ghost is not.");

  // One frame is all a screenshot needs, and drawing it inside a frame callback
  // is what lets the compositor capture the buffer.
  requestAnimationFrame(() => {
    view.render(0);
    // A fading layer must be finished before the shot is taken, or the card would
    // be captured half-transparent.
    if (card || hint) setTimeout(() => (window.__ready = true), SHOT_SETTLE_MS);
    else window.__ready = true;
  });
} else {
  let last = performance.now();
  const loop = () => {
    const now = performance.now();
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    view.render(dt);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
