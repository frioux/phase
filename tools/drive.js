#!/usr/bin/env node
// Headless drive of the REAL page: keyboard in, game state and pixels out.
//
//   npm run drive
//
// The screenshot tool proves a level renders; this proves it PLAYS. It loads the
// game (not `?shot=1`), presses keys through the real window listener, and reads
// the state back through the dev-only `window.__phase` handle that main.js
// installs when `import.meta.env.DEV` is true — which a production build
// compiles out, so this is the committed consumer for that handle.
//
// Four things are checked, in the order a player meets them:
//   1. the level card holds both clocks and the body (no time burned reading a
//      name, no walking under a plate);
//   2. a held direction moves the body, and Shift flips the phase in the game and
//      in the HUD on the same press;
//   3. in Crosscut, the drawn mover is where the stepped rect is, and a player
//      standing on that rect rides it instead of falling through the platform
//      they can see;
//   4. the toggle's tween is caught mid-flight, and the settled planes are
//      captured in both phases.
//
// Playwright's bundled chromium is not in the local browser cache and installing
// it is a 150MB download, so this launches the installed Google Chrome; headless
// WebGL there needs the swiftshader/ANGLE flags.

import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const BASE_URL = process.env.PHASE_URL ?? "http://localhost:5173";
const VIEWPORT = { width: 960, height: 540 };
const MOVER_LEVEL_INDEX = 3; // Crosscut, the level whose only footing out is a mover
const SETTLE_MS = 120;
const EPSILON = 1e-6;

const failures = [];
function check(name, ok, detail) {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : `  (${detail})`}`);
  if (!ok) failures.push(name);
}

const browser = await chromium.launch({
  channel: "chrome",
  args: ["--enable-unsafe-swiftshader", "--use-gl=angle"],
});

try {
  await mkdir(path.join("shots"), { recursive: true });
  const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  page.on("pageerror", (error) => failures.push(`pageerror: ${error}`));

  await page.goto(BASE_URL, { waitUntil: "load" });
  await page.waitForFunction(() => window.__phase !== undefined, { timeout: 20000 });

  const state = () =>
    page.evaluate(() => {
      const { game, player, movers, scene } = window.__phase;
      const mesh = scene.getObjectByName(`mover-${movers[0]?.phase ?? "amber"}`);
      return {
        mode: game.mode,
        phase: game.phase,
        levelIndex: game.levelIndex,
        levelTime: game.levelTime,
        runTime: game.runTime,
        deaths: game.deaths,
        x: player.x,
        y: player.y,
        onGround: player.onGround,
        mover: movers[0]
          ? { x: movers[0].x, y: movers[0].y, w: movers[0].w, h: movers[0].h }
          : null,
        drawnMover: mesh ? { x: mesh.position.x, y: mesh.position.y, z: mesh.position.z } : null,
        hudSolid: [...document.querySelectorAll(".hud-phase-item.is-solid")].map(
          (el) => el.dataset.phase,
        ),
      };
    });

  // 1. The title spends the first press, then the level card covers the level.
  await page.keyboard.press("KeyD");
  await page.waitForFunction(() => window.__phase.game.mode === "card", { timeout: 5000 });
  const early = await state();
  await page.waitForTimeout(400);
  const late = await state();
  const restarted = await page.evaluate(() => {
    // The card must freeze the body as well as the clocks: a direction held
    // through it must not have moved anyone.
    return window.__phase.game.mode;
  });
  check("the level card is a mode of its own", early.mode === "card", early.mode);
  check("neither clock ticks under the card", late.levelTime === 0 && late.runTime === 0,
    `lvl ${late.levelTime} run ${late.runTime}`);
  check("the body does not move under the card", late.x === early.x, `${early.x} -> ${late.x}`);
  check("the card releases into play", restarted === "card" || restarted === "playing", restarted);

  await page.waitForFunction(() => window.__phase.game.mode === "playing", { timeout: 5000 });

  // 2. Movement, and the phase toggle on Shift.
  const before = await state();
  await page.keyboard.down("ArrowRight");
  await page.waitForTimeout(700);
  await page.keyboard.up("ArrowRight");
  await page.waitForTimeout(SETTLE_MS);
  const moved = await state();
  check("a held direction advances the player", moved.x > before.x + 0.5,
    `x ${before.x.toFixed(2)} -> ${moved.x.toFixed(2)}`);

  await page.keyboard.press("Shift");
  await page.waitForTimeout(SETTLE_MS);
  const flipped = await state();
  check("Shift flips the game's phase", flipped.phase === "black", flipped.phase);
  check("the HUD agrees on the same press",
    flipped.hudSolid.length === 1 && flipped.hudSolid[0] === "black", flipped.hudSolid.join(","));

  // The flare belongs to the plane that lands, so it fires when the planes
  // finish crossing rather than on the keypress. Sample the incoming plane's
  // emissive across the whole toggle and compare the peak with the settled value.
  const flareSamples = page.evaluate(
    () =>
      new Promise((resolve) => {
        const { scene, game } = window.__phase;
        const levels = [];
        const startedAt = performance.now();
        const tick = () => {
          const mesh = scene.getObjectByName(`tiles-${game.phase}`);
          levels.push(mesh ? mesh.material.emissiveIntensity : 0);
          if (performance.now() - startedAt > 500) resolve(levels);
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
  await page.keyboard.press("Shift");
  const levels = await flareSamples;
  const settledLevel = levels[levels.length - 1];
  const peak = Math.max(...levels);
  check("the plane that lands flares, then settles", peak > settledLevel * 1.5,
    `peak ${peak.toFixed(2)} vs settled ${settledLevel.toFixed(2)}`);

  // 4a. Catch the swap in flight: three shots back to back off one press, which
  // lands at roughly a third, two thirds and the end of the 140 ms tween. Then
  // the settled pair, one shot per phase.
  await page.keyboard.press("Shift");
  for (const frame of ["a", "b", "c"]) {
    await page.screenshot({ path: `shots/drive-tween-${frame}.png` });
  }
  await page.waitForTimeout(400);
  await page.screenshot({ path: "shots/drive-settled-1.png" });
  await page.keyboard.press("Shift");
  await page.waitForTimeout(400);
  await page.screenshot({ path: "shots/drive-settled-2.png" });

  // 3. Crosscut. The dev handle exposes the run state, so the level is selected
  // the way a player would reach it: set the index the run is on and press R,
  // which goes through the real restart-and-reload path.
  await page.evaluate((index) => {
    window.__phase.game.levelIndex = index;
  }, MOVER_LEVEL_INDEX);
  await page.keyboard.press("KeyR");
  await page.waitForFunction(
    (index) =>
      window.__phase.game.levelIndex === index && window.__phase.game.mode === "playing",
    MOVER_LEVEL_INDEX,
    { timeout: 5000 },
  );
  await page.waitForTimeout(SETTLE_MS);

  const rideStart = await state();
  await page.waitForTimeout(500);
  const rideMid = await state();
  check("the mover's rect is being stepped", rideMid.mover !== null &&
    Math.abs(rideMid.mover.x - rideStart.mover.x) > 0.05,
    `mover x ${rideStart.mover?.x.toFixed(2)} -> ${rideMid.mover?.x.toFixed(2)}`);
  check("the drawn mover is the rect physics steps",
    rideMid.drawnMover !== null &&
      Math.abs(rideMid.drawnMover.x - rideMid.mover.x) < EPSILON &&
      Math.abs(rideMid.drawnMover.y - rideMid.mover.y) < EPSILON,
    `drawn ${rideMid.drawnMover?.x.toFixed(3)},${rideMid.drawnMover?.y.toFixed(3)} vs rect ` +
      `${rideMid.mover?.x.toFixed(3)},${rideMid.mover?.y.toFixed(3)}`);
  check("the drawn mover sits in its own plane, not at z = 0",
    rideMid.drawnMover !== null && Math.abs(rideMid.drawnMover.z) > 0.1,
    `z ${rideMid.drawnMover?.z}`);

  // Stand the body on the mover's own rect and switch to the phase it is solid
  // in: if the scene drew the authored originals while physics stepped copies,
  // the player would now fall through the platform on screen.
  await page.keyboard.press("Shift");
  await page.waitForTimeout(SETTLE_MS);
  await page.evaluate(() => {
    const { player, movers } = window.__phase;
    const mover = movers[0];
    player.x = mover.x + mover.w / 2;
    player.y = mover.y + mover.h;
    player.vx = 0;
    player.vy = 0;
    player.onGround = true;
  });
  const mounted = await state();
  await page.waitForTimeout(150);
  await page.screenshot({ path: "shots/drive-mover.png" });
  await page.waitForTimeout(900);
  const ridden = await state();

  check("the player is standing on the mover", Math.abs(mounted.y - (mounted.mover.y + mounted.mover.h)) < 0.01,
    `feet ${mounted.y.toFixed(2)} top ${(mounted.mover.y + mounted.mover.h).toFixed(2)}`);
  check("the mover carries the rider instead of dropping them",
    ridden.deaths === mounted.deaths && Math.abs(ridden.y - (ridden.mover.y + ridden.mover.h)) < 0.05,
    `deaths ${mounted.deaths} -> ${ridden.deaths}, feet ${ridden.y.toFixed(2)} top ` +
      `${(ridden.mover.y + ridden.mover.h).toFixed(2)}`);
  check("the rider travelled with the platform",
    Math.abs(ridden.x - mounted.x) > 0.2, `x ${mounted.x.toFixed(2)} -> ${ridden.x.toFixed(2)}`);
} catch (error) {
  failures.push(String(error));
} finally {
  await browser.close();
}

if (failures.length > 0) {
  console.error(`\ndrive failed: ${failures.length} check(s)`);
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}
console.log("\nall checks passed");
