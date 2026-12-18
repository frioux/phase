// Entry point. Task 5 only needs the render path: a placeholder fixture level
// drawn by src/scene.js, plus the `?shot=1` mode that renders exactly one frame
// and raises `window.__ready` for tools/shot.js. The real game loop replaces
// this file once the simulation is wired up.
//
// Until src/levels.js exists, the fixture below stands in for level data: a
// floor, platforms in both layers, and one hazard.

import { parseLevel, validateLevel } from "./grid.js";
import { createScene } from "./scene.js";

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
    ".P....................G.",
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
};

const params = new URLSearchParams(window.location.search);
const canvas = document.getElementById("c");
const grid = parseLevel(FIXTURE);

// A hand-typed fixture is only worth anything if it parses into the shape it
// looks like, so a typo is loud here rather than a strange screenshot.
const problems = validateLevel(grid, FIXTURE.name);
if (problems.length > 0) throw new Error(problems.join("\n"));

const view = createScene(canvas);
view.setPhase(params.get("phase") === "black" ? "black" : "amber");
view.buildLevel(grid);

if (params.get("shot") === "1") {
  // One frame is all a screenshot needs, and drawing it inside a frame callback
  // is what lets the compositor capture the buffer.
  requestAnimationFrame(() => {
    view.render(0);
    window.__ready = true;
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
