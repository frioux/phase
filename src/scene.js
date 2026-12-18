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

import * as THREE from "three";

const PHASES = ["amber", "black"];

const BACKGROUND = 0x0a0800;
const AMBER = 0xffb000;
const ACTIVE_EMISSIVE = 0x3a2400;

const GHOST_OPACITY = 0.12;
const TILE_DEPTH = 1.2;
// Each tile is inset from its cell, so the gap between neighbours shows the
// seams that make the grid readable.
const TILE_INSET = 0.02;

// The incoming layer flares for this long after a toggle.
const FLASH_SECONDS = 0.09;
const FLASH_GAIN = 5;

const SHAKE_DECAY = 12;
const SHAKE_FREQUENCY = 38;

// How much of the level one tile of empty space the fixed camera keeps around
// the level bounds, and how far it sits above the level centre.
const FRAME_MARGIN = 1;
const FRAME_TILT = 0.22;

export function createScene(canvas) {
  // A half-resolution buffer upscaled by the canvas' `image-rendering:
  // pixelated`, which is where the deliberately chunky look comes from.
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
  renderer.setPixelRatio(0.5);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(BACKGROUND);

  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 200);
  scene.add(new THREE.AmbientLight(AMBER, 0.4));
  const key = new THREE.DirectionalLight(AMBER, 3);
  key.position.set(2, 6, 8);
  scene.add(key);

  // Shared across every level build: buildLevel disposes instance buffers, not
  // these, so rebuilding a level never reallocates GPU geometry.
  const tileGeometry = new THREE.BoxGeometry(
    1 - TILE_INSET * 2,
    1 - TILE_INSET * 2,
    TILE_DEPTH,
  );
  const goalGeometry = new THREE.OctahedronGeometry(0.35, 0);
  const scratch = new THREE.Object3D();

  const activeMaterial = new THREE.MeshStandardMaterial({
    color: AMBER,
    emissive: ACTIVE_EMISSIVE,
    flatShading: true,
    roughness: 0.55,
    metalness: 0.15,
  });
  const ghostMaterial = new THREE.MeshBasicMaterial({
    color: AMBER,
    transparent: true,
    opacity: GHOST_OPACITY,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  // Hazards are outside the phase system: always drawn, always bright. The
  // shrunken box is what stops them reading as somewhere to stand.
  const hazardMaterial = new THREE.MeshStandardMaterial({
    color: AMBER,
    emissive: AMBER,
    emissiveIntensity: 0.5,
    roughness: 0.4,
    flatShading: true,
  });
  const goalMaterial = new THREE.MeshStandardMaterial({
    color: AMBER,
    emissive: AMBER,
    emissiveIntensity: 0.7,
    flatShading: true,
  });

  const levelGroup = new THREE.Group();
  scene.add(levelGroup);

  let phase = "amber";
  let phaseMeshes = { amber: null, black: null };
  let flash = 0;
  let shakeAmplitude = 0;
  let shakeTime = 0;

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

  function buildLevel(grid) {
    disposeLevel();

    for (const name of PHASES) {
      phaseMeshes[name] = buildTileMesh(grid, name);
      if (phaseMeshes[name]) levelGroup.add(phaseMeshes[name]);
    }

    const hazards = buildHazardMesh(grid);
    if (hazards) levelGroup.add(hazards);

    const goal = buildGoal(grid);
    if (goal) levelGroup.add(goal);

    // Rebuilt meshes start on the active material, so reapply the current phase
    // and point the camera at the new level.
    applyPhaseMaterials();
    frameCamera(grid);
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

  function buildGoal(grid) {
    if (!grid.goal) return null;
    const goal = new THREE.Mesh(goalGeometry, goalMaterial);
    goal.name = "goal";
    goal.position.set(grid.goal.x + 0.5, grid.goal.y + 0.5, 0);
    goal.rotation.set(0.35, 0.6, 0);
    return goal;
  }

  // Drops the previous level's meshes and their instance buffers. The shared
  // geometry and materials survive, so the next level rebuilds for free.
  function disposeLevel() {
    for (const child of levelGroup.children) {
      if (child.isInstancedMesh) child.dispose();
    }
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

  function shake(amount) {
    if (!Number.isFinite(amount) || amount <= 0) return;
    shakeAmplitude = Math.max(shakeAmplitude, amount);
  }

  // A fixed camera that fits the whole level. The follow rig replaces this; it
  // never rotates.
  function frameCamera(grid) {
    const halfFov = (camera.fov * Math.PI) / 360;
    const tan = Math.tan(halfFov);
    const fitHeight = (grid.h / 2 + FRAME_MARGIN) / tan;
    const fitWidth = (grid.w / 2 + FRAME_MARGIN) / (tan * camera.aspect);
    const distance = Math.max(fitHeight, fitWidth);
    const cx = grid.w / 2;
    const cy = grid.h / 2;

    camera.position.set(cx, cy + distance * FRAME_TILT, distance);
    camera.lookAt(cx, cy, 0);
    camera.updateProjectionMatrix();
  }

  function render(dt) {
    const step = Number.isFinite(dt) && dt > 0 ? dt : 0;

    flash = Math.max(0, flash - step);
    activeMaterial.emissiveIntensity = 1 + FLASH_GAIN * (flash / FLASH_SECONDS);

    let offsetX = 0;
    let offsetY = 0;
    if (shakeAmplitude > 0) {
      shakeTime += step;
      offsetX = Math.sin(shakeTime * SHAKE_FREQUENCY) * shakeAmplitude;
      offsetY = Math.cos(shakeTime * SHAKE_FREQUENCY * 0.7) * shakeAmplitude * 0.6;
      shakeAmplitude *= Math.exp(-SHAKE_DECAY * step);
      if (shakeAmplitude < 1e-3) shakeAmplitude = 0;
    }

    // The offset is around the camera's own position, and it is undone after
    // the draw so nothing else has to know shake exists.
    camera.position.x += offsetX;
    camera.position.y += offsetY;
    renderer.render(scene, camera);
    camera.position.x -= offsetX;
    camera.position.y -= offsetY;
  }

  return {
    scene,
    camera,
    renderer,
    // Everything a level build puts in the scene, so a caller can add the
    // player or re-material a subset without rebuilding the level.
    levelGroup,
    buildLevel,
    setPhase,
    toggleFlash,
    shake,
    render,
  };
}
