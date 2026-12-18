// Screenshot tool for the dev server.
//
//   npm run shot -- 1                  -> shots/level-1.png   (amber solid)
//   npm run shot -- 1 --phase=black    -> shots/level-1-black.png
//   npm run shot -- 1 --px=1           -> the player stands at x = 1, which pins
//                                         the camera against the level's left
//                                         edge; --px=23 does the right edge.
//   npm run shot -- 1 --card=1         -> the level card over the level; it is
//                                         mostly black by design, so it needs
//                                         --min-lit to pass the blankness guard.
//
// The page is loaded with `?shot=1&level=N`, which renders exactly one frame
// against a fixed fixture and then sets `window.__ready`. This waits for that
// flag before capturing, and fails on a page error, a timeout, or an
// essentially black image, so a dead WebGL context or a bad camera cannot pass
// as a screenshot.
//
// Playwright's bundled chromium revision is missing from the local browser
// cache and installing it is a 150MB download, so this launches the installed
// Google Chrome instead. Headless WebGL there needs the swiftshader/ANGLE flags.

import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const LEVEL_TIMEOUT_MS = 20000;
const VIEWPORT = { width: 960, height: 540 };
// Only genuinely lit pixels count: the CSS scanline overlay alone lights a
// third of the rows at a quarter brightness, so a black canvas would otherwise
// look "not black".
const LIT_THRESHOLD = 90;
// Below this share of lit pixels the canvas is blank, not a level. A DOM layer
// that is meant to be nearly black (the level card) needs a lower floor, which
// is what --min-lit sets.
const MIN_LIT_FRACTION = 0.01;
// The floor --min-lit may not go below: a tenth of the default. Zero would accept
// an entirely black canvas, which is the one thing this guard exists to reject.
const MIN_LIT_FLOOR = MIN_LIT_FRACTION / 10;

const argv = process.argv.slice(2);
const level = argv.find((arg) => !arg.startsWith("--")) ?? "1";
const phase = readFlag(argv, "phase") ?? "amber";
const px = readFlag(argv, "px");
// `--card=1` and `--hint=1` raise shot mode's level card and key prompt. They are
// DOM layers over the canvas, so a canvas-only capture could never show them.
const card = readFlag(argv, "card");
const hint = readFlag(argv, "hint");
const minLit = Number(readFlag(argv, "min-lit") ?? MIN_LIT_FRACTION);

if (!Number.isFinite(minLit) || minLit < MIN_LIT_FLOOR) {
  console.error(
    `--min-lit must be a number of at least ${MIN_LIT_FLOOR}, got ${readFlag(argv, "min-lit")}`,
  );
  process.exit(1);
}
const baseUrl = process.env.PHASE_URL ?? "http://localhost:5173";
const outPath =
  readFlag(argv, "out") ??
  path.join("shots", phase === "amber" ? `level-${level}.png` : `level-${level}-${phase}.png`);

if (phase !== "amber" && phase !== "black") {
  console.error(`--phase must be amber or black, got ${phase}`);
  process.exit(1);
}

const url =
  `${baseUrl}/?level=${encodeURIComponent(level)}&shot=1&phase=${phase}` +
  (px === undefined ? "" : `&px=${encodeURIComponent(px)}`) +
  (card === undefined ? "" : `&card=${encodeURIComponent(card)}`) +
  (hint === undefined ? "" : `&hint=${encodeURIComponent(hint)}`);
await mkdir(path.dirname(outPath), { recursive: true });

const failures = [];
let exitCode = 0;
const browser = await chromium.launch({
  channel: "chrome",
  args: ["--enable-unsafe-swiftshader", "--use-gl=angle"],
});

try {
  const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  page.on("pageerror", (error) => failures.push(String(error)));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    // The page declares no favicon, so its 404 lands here on every load and says
    // nothing about whether anything rendered.
    if ((message.location()?.url ?? "").endsWith("/favicon.ico")) return;
    failures.push(message.text());
  });

  await page.goto(url, { waitUntil: "load" });
  await page.waitForFunction(() => window.__ready === true, { timeout: LEVEL_TIMEOUT_MS });

  const png = await page.screenshot({ path: outPath });
  const stats = await measure(page, png);

  if (stats.litFraction < minLit) {
    failures.push(
      `${outPath} is essentially black: only ${(stats.litFraction * 100).toFixed(2)}% of pixels are lit`,
    );
  } else {
    console.log(
      `wrote ${outPath} (${stats.width}x${stats.height}, ` +
        `${(stats.litFraction * 100).toFixed(1)}% lit, ` +
        `${(stats.amberFraction * 100).toFixed(1)}% amber)`,
    );
  }
} catch (error) {
  failures.push(String(error));
} finally {
  await browser.close();
}

if (failures.length > 0) {
  exitCode = 1;
  for (const message of failures) console.error(`shot failed: ${message}`);
}

process.exit(exitCode);

function readFlag(args, name) {
  const prefix = `--${name}=`;
  const hit = args.find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

// Decode the PNG in the still-open page rather than adding an image library:
// the browser already has a decoder, and the caller needs a number, not pixels.
function measure(page, png) {
  return page.evaluate(
    async ({ base64, litThreshold }) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);

      let lit = 0;
      let amber = 0;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        if (Math.max(r, g, b) < litThreshold) continue;
        lit++;
        if (r > g && g > b) amber++;
      }

      const total = data.length / 4;
      return {
        width: canvas.width,
        height: canvas.height,
        litFraction: lit / total,
        amberFraction: amber / total,
      };
    },
    { base64: png.toString("base64"), litThreshold: LIT_THRESHOLD },
  );
}
