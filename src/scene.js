// Rendering for PHASE. Reads a grid and never mutates it, and knows nothing
// about physics: a tile is solid or it is not, and the scene only draws it.
//
// Exactly one phase is solid amber. The other is the same geometry at 12%
// additive alpha with depth writing off, so it reads as a hologram of the world
// you are about to toggle into and never as something you can stand on. Only
// two colours exist in the whole renderer: the background and amber.
//
// Tiles are drawn as one InstancedMesh per phase: a level can be a few thousand
// tiles, and one mesh per tile would collapse the frame rate for no reason.
//
// Everything with a character silhouette — the player, its trail, the goal, the
// hazard stripes and the movers — is built by src/visuals.js and only placed,
// re-materialed and stepped here.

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

const GHOST_OPACITY = 0.12;

// The incoming layer flares for this long after a toggle.
const FLASH_SECONDS = 0.09;
const FLASH_GAIN = 5;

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

  // Physical (not Standard) for one reason: `specularColor` is the only knob
  // that tints the specular lobe, and a white highlight over an amber tile is
  // the third colour the renderer is not allowed to have.
  const activeMaterial = new THREE.MeshPhysicalMaterial({
    color: AMBER,
    emissive: ACTIVE_EMISSIVE,
    flatShading: true,
    roughness: 0.55,
    metalness: 0,
    specularColor: AMBER,
    specularIntensity: AMBER_SPECULAR,
  });
  const ghostMaterial = new THREE.MeshBasicMaterial({
    color: AMBER,
    transparent: true,
    opacity: GHOST_OPACITY,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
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
  let flash = 0;
  // Accumulated render time, which is what the hazard pulse and the goal spin
  // run on.
  let elapsed = 0;
  // The extent of the level in world units, which is what the camera clamps
  // inside of. Zero until a level is built, which parks the camera on the origin.
  let levelBounds = { width: 0, height: 0 };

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

    // Rebuilt meshes start on the active material, so reapply the current phase
    // and stand the player on the new level's start, which also snaps the camera
    // onto them.
    applyPhaseMaterials();
    placePlayer(grid);
  }

  function buildTileMesh(grid, name) {
    const solids = grid.solids[name];
    const mesh = buildInstanceGrid(grid, solids, tileGeometry, activeMaterial);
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

  // Movers keep their own phase, so a mover in the inactive layer ghosts exactly
  // like the tiles around it. Their geometry is sized per rect, so it is the one
  // thing a level build has to allocate.
  function buildMovers(movers) {
    for (const mover of movers) {
      const mesh = createMoverMesh(mover);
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

  function applyPhaseMaterials() {
    for (const name of PHASES) {
      const mesh = phaseMeshes[name];
      if (!mesh) continue;
      mesh.material = name === phase ? activeMaterial : ghostMaterial;
      // Ghosts draw after the solids so the additive layer blends over them.
      mesh.renderOrder = name === phase ? 0 : 1;
    }

    for (const { mover, mesh } of moverMeshes) {
      const solid = mover.phase === phase;
      mesh.material = solid ? activeMaterial : ghostMaterial;
      mesh.renderOrder = solid ? 0 : 1;
    }
  }

  function setPhase(next) {
    if (!PHASES.includes(next)) {
      throw new TypeError(`setPhase: expected 'amber' or 'black', got ${next}`);
    }
    phase = next;
    applyPhaseMaterials();
  }

  // Called on every toggle: the layer that just became solid flares and settles.
  function toggleFlash() {
    flash = FLASH_SECONDS;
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

    flash = Math.max(0, flash - step);
    activeMaterial.emissiveIntensity = 1 + FLASH_GAIN * (flash / FLASH_SECONDS);

    hazardMaterial.userData.uTime.value = elapsed;
    if (goalVisual) goalVisual.update(step);
    // Movers are stepped by the caller's physics, so the mesh follows the rect
    // rather than animating itself.
    for (const { mover, mesh } of moverMeshes) {
      mesh.position.set(mover.x ?? mover.from.x, mover.y ?? mover.from.y, 0);
    }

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
