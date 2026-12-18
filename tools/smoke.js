// Smoke test for a DEPLOYED build. tools/drive.js reads window.__phase, which
// production compiles out on purpose; this checks only what a player can see —
// no page errors, the canvas actually rendered amber, and the world kept
// animating after a keypress. Run against a URL:
//
//   node tools/smoke.js https://frioux.github.io/phase/
//   node tools/smoke.js http://localhost:5173
//
// Exit 0 means the deployed artifact boots, renders and runs.

import { chromium } from "playwright";

const url = process.argv[2] ?? "http://localhost:5173";
const failures = [];
const browser = await chromium.launch({
  channel: "chrome",
  args: ["--enable-unsafe-swiftshader", "--use-gl=angle"],
});

// Amber pixels: red channel lit and strictly dominant. A black canvas, a blank
// page, or a WebGL context that failed to start all score zero here.
function amberPixels(png) {
  let lit = 0;
  // Skip the PNG header; decode cheaply by sampling the raw compressed stream is
  // not possible, so use the browser's own canvas readback instead. This helper
  // only runs on the page.screenshot buffer via a fresh <img>, below.
  return lit;
}

try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  page.on("pageerror", (e) => failures.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") failures.push(`console: ${m.text()}`);
  });

  await page.goto(url, { waitUntil: "load" });

  // WebGL up and a frame drawn.
  const glUp = await page.waitForFunction(
    () => {
      const canvas = document.querySelector("canvas");
      if (!canvas) return false;
      const ctx = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
      return Boolean(ctx);
    },
    { timeout: 20000 },
  );
  if (!glUp) failures.push("no WebGL context on the canvas");

  // Count lit amber pixels by reading the canvas back inside the page. The
  // renderer is created without preserveDrawingBuffer, so sample via a
  // screenshot decoded by the page itself.
  const sample = async () => {
    const shot = await page.screenshot();
    const b64 = shot.toString("base64");
    return page.evaluate(async (data) => {
      const img = new Image();
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = `data:image/png;base64,${data}`;
      });
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const { data: px } = ctx.getImageData(0, 0, c.width, c.height);
      let amber = 0;
      const hash = [];
      for (let i = 0; i < px.length; i += 4) {
        const r = px[i];
        const g = px[i + 1];
        const b = px[i + 2];
        if (r > 60 && r > g * 1.3 && b < 40) amber++;
        if (i % 4000 === 0) hash.push(r + g + b);
      }
      return { amber, hash: hash.join(",") };
    }, b64);
  };

  // Start the run: the title spends the first keypress.
  await page.keyboard.press("Space");
  await page.waitForTimeout(1800); // the 1.1 s level card clears

  const first = await sample();
  if (first.amber < 2000)
    failures.push(`only ${first.amber} amber pixels — the level did not render`);

  // The title says level 01 once a level is loaded.
  const hud = await page.evaluate(() => document.body.innerText);
  if (!/01/.test(hud)) failures.push(`HUD does not show level 01: ${JSON.stringify(hud.slice(0, 120))}`);

  // Hold right and toggle: the frame must change, proving the loop is running
  // and the toggle repaints rather than the page being a static first frame.
  await page.keyboard.down("ArrowRight");
  await page.waitForTimeout(400);
  await page.keyboard.down("Shift");
  await page.waitForTimeout(120);
  await page.keyboard.up("Shift");
  await page.waitForTimeout(400);
  await page.keyboard.up("ArrowRight");

  const second = await sample();
  if (second.hash === first.hash) failures.push("the frame never changed — the game loop is not running");

  await page.screenshot({ path: "shots/deployed-smoke.png" });
  console.log(
    `smoke: ${first.amber} amber px, frame changed: ${second.hash !== first.hash}, url: ${url}`,
  );
} catch (error) {
  failures.push(`${error?.name ?? "error"}: ${error?.message ?? error}`);
} finally {
  await browser.close();
}

if (failures.length) {
  for (const failure of failures) console.error(`smoke failed: ${failure}`);
  process.exit(1);
}
console.log("smoke passed");
