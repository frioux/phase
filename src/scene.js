// Rendering for PHASE. Reads a grid and never mutates it, and knows nothing
// about physics: a tile is solid or it is not, and the scene only draws it.
//
// The two phase layers are PLANES AT DIFFERENT DEPTHS, not two opacities of one
// plane. The solid phase sits in front of the player and the phase you can
// toggle into sits behind; both are opaque lit geometry, so the near plane
// OCCLUDES the far one instead of tinting it, and the perspective camera draws
// the near one larger. A toggle tweens the pair past each other through z = 0,
// where the player stands, so the world slides through the body and the plane
// that was behind comes out in front. Only the picture moves: the phase swap the
// collision sees still happens on the keypress.
//
// Nothing is transparent, so "the far plane is dim" is brightness, never alpha:
// the far plane's material is the same amber recipe scaled down, which is what
// keeps the palette to amber on near-black. Only two colours exist in the whole
// renderer: the background and amber.
//
// Tiles are drawn as one InstancedMesh per phase: a level can be a few thousand
// tiles, and one mesh per tile would collapse the frame rate for no reason.
//
// Everything with a character silhouette — the player, its trail, the goal, the
// hazard stripes and the movers — is built by src/visuals.js and only placed,
// re-materialed and stepped here. Hazards and the goal belong to neither phase,
// so they live at z = 0, the seam the player runs in, and never dim.

import * as THREE from "three";
import { createCameraRig } from "./camera.js";
import { PLAYER_H } from "./physics.js";
import {
  AMBER_SPECULAR,
  createGoalMesh,
  createHazardMaterial,
  createMoverMesh,
  createPlayerMesh,
  createTrail,
  TILE_DEPTH,
  TILE_INSET,
} from "./visuals.js";

const PHASES = ["amber", "black"];

const BACKGROUND = 0x0a0800;
const AMBER = 0xffb000;
const ACTIVE_EMISSIVE = 0x3a2400;

// The lights are WHITE and the amber lives in the materials. Lighting multiplies
// light colour by material colour, so an amber light on an amber surface squares
// the green channel (0.69 x 0.69) and burns the palette's amber down to a
// dull orange. White is not a hue, so this is what makes the amber actually amber.
const LIGHT = 0xffffff;
const AMBIENT_INTENSITY = 0.76;
const KEY_INTENSITY = 2.4;

// How far each plane sits from z = 0, where the player is. This is one of the
// two numbers that set how strong the illusion is, because the parallax between
// the planes — how far apart the near and far grids are drawn — is proportional
// to it. It is also what keeps the picture honest, and both ends of that stop it
// going much further:
//   - the near plane's boxes are TILE_DEPTH deep, so its far face sits
//     PLANE_GAP - TILE_DEPTH / 2 in front of the player. At 0.7 that is 0.1,
//     which is why the floor the player stands on still starts at their feet
//     instead of a visible step below them;
//   - the camera clamps its view to the level's floor, so there is only about a
//     tile of screen under the player's feet. A plane pushed further out spends
//     that band on offset and leaves the standing floor thinner than the far one
//     covering it.
const PLANE_GAP = 0.7;
// Each plane is nudged off the exact crossing point by this much: at the midpoint
// of a tween both layers are at z = 0, and a mirrored level (level 1) has two
// identical layers that would z-fight there.
const PLANE_BIAS = 0.04;
// How long the planes take to trade depths. Long enough to be read as a move,
// short enough that the toggle never feels like latency.
const PLANE_TWEEN_SECONDS = 0.14;
// Brightness of a plane at the back, against 1 at the front. Every channel is
// scaled by the same factor, so the far plane is dim amber, never another hue.
// Doing it in the material rather than with scene fog keeps the contrast a
// constant the framing can be tuned against. Measured off a rendered tile, 0.25
// leaves the far plane at about 0.38 of the near one's light (0.65 of its sRGB
// value): dark enough to read as behind, bright enough to plan a jump into.
const PLANE_DIM = 0.25;

// The incoming layer flares for this long after a toggle. The lift is on the
// emissive only, and it stops where the palette does: a lit tile is already at
// the top of the amber range in red, so all the flare can do is pull the green
// up, and 6 is the gain that lands it on #ffb000 — the brightest amber there is.
// Any more and green keeps climbing while red stays clipped, and the flare turns
// yellow-white, a third colour this renderer does not have.
const FLASH_SECONDS = 0.09;
const FLASH_GAIN = 6;

export function createScene(canvas) {
  // A half-resolution buffer upscaled by the canvas' `image-rendering:
  // pixelated`, which is where the deliberately chunky look comes from.
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
  renderer.setPixelRatio(0.5);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(BACKGROUND);

  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 200);
  // The camera is a follow rig: it never rotates, and it clamps itself so the
  // view cannot leave the level the bounds describe.
  const cameraRig = createCameraRig(camera);
  scene.add(new THREE.AmbientLight(LIGHT, AMBIENT_INTENSITY));
  const key = new THREE.DirectionalLight(LIGHT, KEY_INTENSITY);
  key.position.set(2, 6, 8);
  scene.add(key);

  // Shared across every level build: buildLevel disposes instance buffers, not
  // these, so rebuilding a level never reallocates GPU geometry. Each tile is
  // inset from its cell, so the gap between neighbours shows the seams that make
  // the grid readable.
  const tileGeometry = new THREE.BoxGeometry(
    1 - TILE_INSET * 2,
    1 - TILE_INSET * 2,
    TILE_DEPTH,
  );
  const scratch = new THREE.Object3D();
  const amberColor = new THREE.Color(AMBER);

  // Physical (not Standard) for one reason: `specularColor` is the only knob
  // that tints the specular lobe, and a white highlight over an amber tile is
  // the third colour the renderer is not allowed to have.
  function createPlaneMaterial() {
    return new THREE.MeshPhysicalMaterial({
      color: AMBER,
      emissive: ACTIVE_EMISSIVE,
      flatShading: true,
      roughness: 0.55,
      metalness: 0,
      specularColor: AMBER,
      specularIntensity: AMBER_SPECULAR,
    });
  }
  // One material per phase, because the two planes are lit to different
  // brightnesses and swap those brightnesses as they swap depths. Both are
  // opaque: the far plane is dimmed, never ghosted, so it reads as behind the
  // near one rather than as switched off.
  const planeMaterials = { amber: createPlaneMaterial(), black: createPlaneMaterial() };
  // Hazards are outside the phase system: always drawn, always bright, and
  // striped so they never read as somewhere to stand.
  const hazardMaterial = createHazardMaterial();

  const levelGroup = new THREE.Group();
  scene.add(levelGroup);

  // The player and its trail outlive a level build: every level places the same
  // body and resets the same trail.
  const playerMesh = createPlayerMesh();
  playerMesh.group.visible = false;
  scene.add(playerMesh.group);

  const trail = createTrail();
  scene.add(trail.group);

  let phase = "amber";
  let phaseMeshes = { amber: null, black: null };
  let moverMeshes = [];
  let goalVisual = null;
  // Where each phase's plane is now, where it started this tween and where it is
  // going; tweenT is 1 whenever nothing is moving.
  let planeZ = { amber: 0, black: 0 };
  let tweenFrom = { amber: 0, black: 0 };
  let tweenTo = { amber: 0, black: 0 };
  let tweenT = 1;
  // The flare on the plane that just became solid, and whether it is waiting for
  // the planes to finish crossing before it fires.
  let flash = 0;
  let flashPhase = "amber";
  let flashArmed = false;
  // Accumulated render time, which is what the hazard pulse and the goal spin
  // run on.
  let elapsed = 0;
  // The extent of the level in world units, which is what the camera clamps
  // inside of. Zero until a level is built, which parks the camera on the origin.
  let levelBounds = { width: 0, height: 0 };

  // Where a phase's plane belongs once a toggle has settled: the solid phase in
  // front of the player, the other one behind.
  function settledDepth(name) {
    const base = name === phase ? PLANE_GAP : -PLANE_GAP;
    return base + (name === "amber" ? PLANE_BIAS : -PLANE_BIAS);
  }

  // Puts every phase-tagged mesh on its plane and lights it by that plane's
  // depth: full amber in front, dim amber behind. Runs every frame, because both
  // the depth and the brightness are part of the tween.
  function applyPlaneDepths() {
    const flare = flash > 0 ? FLASH_GAIN * (flash / FLASH_SECONDS) : 0;

    for (const name of PHASES) {
      const mesh = phaseMeshes[name];
      if (mesh) mesh.position.z = planeZ[name];

      // 0 at the back of the swing, 1 at the front.
      const near = (planeZ[name] + PLANE_GAP) / (2 * PLANE_GAP);
      const brightness = PLANE_DIM + (1 - PLANE_DIM) * near;
      const material = planeMaterials[name];
      material.color.copy(amberColor).multiplyScalar(brightness);
      material.emissiveIntensity = brightness + (name === flashPhase ? flare : 0);
    }

    for (const { mover, mesh } of moverMeshes) {
      const name = mover.phase ?? "amber";
      mesh.position.set(mover.x ?? mover.from.x, mover.y ?? mover.from.y, planeZ[name]);
    }
  }

  // A level build starts with the planes already settled for the phase in play,
  // so a respawn is never a tween that is not happening.
  function settlePlanes() {
    tweenT = 1;
    flashArmed = false;
    flash = 0;
    for (const name of PHASES) {
      tweenTo[name] = settledDepth(name);
      tweenFrom[name] = tweenTo[name];
      planeZ[name] = tweenTo[name];
    }
  }

  function resize() {
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    // The CSS box stays 100vw/100vh; only the drawing buffer is resized.
    renderer.setSize(width, height, false);
  }
  resize();
  window.addEventListener("resize", resize);

  // `movers` is the list physics steps, not the authored grid's: the caller owns
  // that timeline, and drawing the authored originals would pin every platform
  // to its start while its collision rect slid to the far end.
  function buildLevel(grid, movers = []) {
    disposeLevel();
    levelBounds = { width: grid.w, height: grid.h };

    for (const name of PHASES) {
      phaseMeshes[name] = buildTileMesh(grid, name);
      if (phaseMeshes[name]) levelGroup.add(phaseMeshes[name]);
    }

    const hazards = buildHazardMesh(grid);
    if (hazards) levelGroup.add(hazards);

    buildMovers(movers);

    goalVisual = grid.goal ? createGoalMesh(grid.goal) : null;
    if (goalVisual) levelGroup.add(goalVisual.group);

    // Rebuilt meshes land on whatever phase is in play, and the planes are
    // placed before the first render so a one-frame screenshot is settled.
    settlePlanes();
    applyPlaneDepths();
    placePlayer(grid);
  }

  function buildTileMesh(grid, name) {
    const solids = grid.solids[name];
    const mesh = buildInstanceGrid(grid, solids, tileGeometry, planeMaterials[name]);
    if (!mesh) return null;
    mesh.name = `tiles-${name}`;
    return mesh;
  }

  function buildHazardMesh(grid) {
    const cells = new Uint8Array(grid.w * grid.h);
    for (const i of grid.hazards) cells[i] = 1;

    const mesh = buildInstanceGrid(grid, cells, tileGeometry, hazardMaterial, 0.7);
    if (!mesh) return null;
    mesh.name = "hazards";
    return mesh;
  }

  // One instanced box per set cell of `cells`. Returns null for an empty cell
  // set rather than allocating a zero-instance mesh.
  function buildInstanceGrid(grid, cells, geometry, material, scale = 1) {
    let count = 0;
    for (let i = 0; i < cells.length; i++) if (cells[i] === 1) count++;
    if (count === 0) return null;

    const mesh = new THREE.InstancedMesh(geometry, material, count);
    let next = 0;

    for (let y = 0; y < grid.h; y++) {
      for (let x = 0; x < grid.w; x++) {
        if (cells[y * grid.w + x] !== 1) continue;
        // Tile (x, y) covers world x..x+1 and y..y+1, with y growing upward.
        scratch.position.set(x + 0.5, y + 0.5, 0);
        scratch.scale.setScalar(scale);
        scratch.rotation.set(0, 0, 0);
        scratch.updateMatrix();
        mesh.setMatrixAt(next++, scratch.matrix);
      }
    }

    mesh.instanceMatrix.needsUpdate = true;
    // Tiles never move once built.
    mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    return mesh;
  }

  // Movers keep their own phase, so a mover in the far plane dims exactly like
  // the tiles around it, and a mover in the near plane occludes them. Their
  // geometry is sized per rect, so it is the one thing a level build has to
  // allocate.
  function buildMovers(movers) {
    for (const mover of movers) {
      const mesh = createMoverMesh(mover);
      // The plane's own material, so a mover far from the camera dims with the
      // tiles around it instead of keeping the white an unmaterialed mesh gets.
      mesh.material = planeMaterials[mover.phase ?? "amber"];
      moverMeshes.push({ mover, mesh });
      levelGroup.add(mesh);
    }
  }

  // The start tile is empty and its bottom edge is the surface to stand on, so
  // the player's feet belong exactly on it: player.y is the bottom of the box and
  // the mesh is built to match.
  function placePlayer(grid) {
    trail.reset();
    if (!grid.start) {
      playerMesh.group.visible = false;
      return;
    }
    playerMesh.group.visible = true;
    // `onGround` is not optional here: pose() normalises a missing flag to false,
    // and a body that spawns airborne fires a landing squash on its first
    // grounded frame, on a player who never moved.
    const spawn = pose({ x: grid.start.x + 0.5, y: grid.start.y, onGround: true });
    playerMesh.setState(spawn, 0);
    resetCamera(spawn);
  }

  // One pose for every call site: the body reads y and the trail reads the body's
  // centre, so a caller that omits `h` must still get a sensible height instead
  // of a NaN trail position.
  function pose(player) {
    return {
      x: player.x,
      y: player.y,
      vy: player.vy ?? 0,
      onGround: player.onGround === true,
      h: player.h ?? PLAYER_H,
    };
  }

  // Drops the previous level's meshes and their buffers. The shared geometry and
  // materials survive, so the next level rebuilds for free.
  function disposeLevel() {
    for (const child of levelGroup.children) {
      if (child.isInstancedMesh) child.dispose();
    }
    for (const { mesh } of moverMeshes) mesh.geometry.dispose();
    moverMeshes = [];
    // The goal's materials are allocated per goal; its geometry is shared and
    // module-level, so only `dispose` (which knows both) is allowed to touch it.
    if (goalVisual) goalVisual.dispose();
    goalVisual = null;
    levelGroup.clear();
    phaseMeshes = { amber: null, black: null };
  }

  // `tween` is the toggle: the planes trade depths through the player over
  // PLANE_TWEEN_SECONDS. A level load and a screenshot take the default, which
  // puts each plane straight where it belongs so the first frame is settled.
  function setPhase(next, { tween = false } = {}) {
    if (!PHASES.includes(next)) {
      throw new TypeError(`setPhase: expected 'amber' or 'black', got ${next}`);
    }
    phase = next;

    for (const name of PHASES) {
      const depth = settledDepth(name);
      tweenTo[name] = depth;
      tweenFrom[name] = tween ? planeZ[name] : depth;
      if (!tween) planeZ[name] = depth;
    }
    tweenT = tween ? 0 : 1;

    applyPlaneDepths();
  }

  // Called on every toggle: the plane that is coming forward flares as it
  // lands. The tween is just starting at this point, so the flare is armed and
  // fires on the frame the two planes finish crossing.
  function toggleFlash() {
    flashPhase = phase;
    flashArmed = tweenT < 1;
    flash = flashArmed ? 0 : FLASH_SECONDS;
  }

  // The rig owns the shake offset and its decay, so a shake can never shift the
  // camera permanently.
  function shake(amount) {
    cameraRig.shake(amount);
  }

  // Where the camera should aim for this body: its middle rather than its feet,
  // the horizontal speed that drives the lookahead, and the level the view has to
  // stay inside. Accepts the render pose as well as the simulation player, which
  // is why nothing here assumes `vx` exists.
  function cameraTarget(body) {
    return {
      x: body.x,
      y: body.y + (body.h ?? PLAYER_H) / 2,
      vx: body.vx ?? 0,
      bounds: levelBounds,
    };
  }

  // Snaps the camera onto `body`: a level start or a respawn must not sweep the
  // view across the level. Following with dt 0 only records the aim; reset() is
  // what jumps the camera to it.
  function resetCamera(body) {
    cameraRig.follow(cameraTarget(body), 0);
    cameraRig.reset();
  }

  // The player is simulation state, so the caller that steps physics is the one
  // that drives it: this mirrors the body, feeds the trail the body's centre,
  // which is what the quads are drawn around, and moves the camera after it.
  // `dt` is RENDER-FRAME time: call this once per frame, not once per physics
  // substep.
  function updatePlayer(player, dt) {
    const current = pose(player);
    playerMesh.group.visible = true;
    playerMesh.setState(current, dt);
    trail.push(current.x, current.y + current.h / 2);
    trail.update(dt);
    // The rig eases and decays its shake on render time, so it gets the same dt
    // as the body and the trail.
    cameraRig.follow(cameraTarget(player), dt);
  }

  function render(dt) {
    const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
    elapsed += step;

    if (tweenT < 1) {
      tweenT = Math.min(1, tweenT + step / PLANE_TWEEN_SECONDS);
      for (const name of PHASES) {
        planeZ[name] = tweenFrom[name] + (tweenTo[name] - tweenFrom[name]) * easeTween(tweenT);
      }
      if (tweenT === 1 && flashArmed) {
        flashArmed = false;
        flash = FLASH_SECONDS;
      }
    }

    flash = Math.max(0, flash - step);
    applyPlaneDepths();

    hazardMaterial.userData.uTime.value = elapsed;
    if (goalVisual) goalVisual.update(step);

    renderer.render(scene, camera);
  }

  return {
    scene,
    camera,
    renderer,
    // Everything a level build puts in the scene. The player, its trail and the
    // camera are separate, and are driven through the methods above.
    levelGroup,
    buildLevel,
    updatePlayer,
    resetCamera,
    setPhase,
    toggleFlash,
    shake,
    render,
  };
}

// Smoothstep, so the two planes ease off and onto their marks instead of
// starting and stopping dead. It is symmetric about t = 0.5, which is what makes
// the two planes cross exactly at the midpoint of the tween.
function easeTween(t) {
  return t * t * (3 - 2 * t);
}
