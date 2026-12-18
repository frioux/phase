// Character-scale visuals for PHASE: the player, the trail it drags, the goal,
// the hazard stripes and the moving platforms.
//
// Every factory places geometry in the simulation's coordinate space: level
// units, y up, and rectangles anchored at their BOTTOM-LEFT (the player at its
// bottom-centre). The simulation owns those numbers; nothing here writes them,
// so a mesh that floats or sinks is a translation bug here, not a physics bug.
//
// z is the scene's business, not the simulation's: the two phase planes sit at
// different depths around z = 0, where the player stands, and the constants
// below are all measured from that seam. The buffer is half resolution, so
// shapes are chunky and the silhouette does the work. Only two colours exist in
// the whole renderer: the background and amber, separable only by brightness
// and by what is drawn in front of what — which is why the player is the one
// black object in the game and why its black is a hole in the amber, not a
// dimmer amber.

import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { PLAYER_H, PLAYER_W } from "./physics.js";

const AMBER = 0xffb000;

// Shared by the tile layer and by movers, so a moving platform is inset from its
// collision rect and as deep as a tile instead of reading as a different object.
export const TILE_INSET = 0.02;
export const TILE_DEPTH = 1.2;

// The body is exactly the simulation's AABB (imported, so the two cannot drift)
// and its geometry is translated to stand on its own origin, because player.y is
// the BOTTOM of the box: a mesh centred on player.y floats or sinks by half a
// body.
const PLAYER_DEPTH = 0.34;
const PLAYER_CORNER = 0.12;
const PLAYER_SEGMENTS = 3;

// The body is a shallow slab sitting exactly on z = 0, the seam between the two
// phase planes: it is the only thing in the scene that belongs to neither
// world, and the toggle slides both planes past it. The trail hangs just behind
// it, so the body hides the newest quads and only the tail shows, and so the
// near plane never clips it.
const PLAYER_Z = 0;
const TRAIL_Z = -0.3;
// A back-face shell this much bigger than the body reads as a rim of light
// around the whole silhouette.
const RIM_GROWTH = 1.26;
const RIM_OPACITY = 0.85;

// Landing squash: the body starts flattened and is back to full height in
// 0.12 s, recovering fastest on the first frame so the landing feels like an
// impact rather than a settle.
const SQUASH_SECONDS = 0.12;
const SQUASH_MIN_Y = 0.7;
const STRETCH_Y = 1.07;

const TRAIL_SEGMENTS = 12;
const TRAIL_LIFETIME = 0.3;
// A point is recorded only once the body has moved: standing still must not
// stack twelve quads into one bright blob.
const TRAIL_MIN_STEP = 0.06;
// Smaller than the body, so the newest quad hides behind it and only the tail
// shows; additive amber over an amber tile only ever goes yellower, so the trail
// stays small and gets its punch from opacity rather than from area.
const TRAIL_SIZE = 0.36;
const TRAIL_OPACITY = 0.5;

// Stripes are evaluated in the box's own coordinates at a frequency whose period
// divides one tile, so the bands run on across tile boundaries instead of
// restarting at every seam.
const STRIPE_FREQUENCY = 2;
const STRIPE_DARK = 0.12;
const STRIPE_LIT = 1.0;
// Radians per second: roughly one wave per second, so hazards breathe rather
// than strobe.
const PULSE_RATE = 6;
const PULSE_MIN = 0.75;
const PULSE_MAX = 1.15;

const GOAL_RADIUS = 0.42;
const GOAL_SPIN_RATE = 0.9;
const GOAL_HALO = 1.15;
const GOAL_HALO_OPACITY = 0.25;

// Emissive gains, measured against the rendered pixel: the sum of a lit amber
// diffuse and the emissive must stay at or under 1.0 in red, or both channels
// clip and amber turns yellow-white.
const GOAL_EMISSIVE = 0.62;
const HAZARD_EMISSIVE = 0.08;
// Small, and amber where a material can tint it: a dielectric's highlight is
// white by default, which would be the renderer's third colour. Exported because
// the tile material in scene.js has to make the same choice.
export const AMBER_SPECULAR = 0.12;

// GLSL float literals need a decimal point; every injected number goes through
// this so 1 cannot become an int and fail to compile.
function glsl(value) {
  return value.toFixed(4);
}

// A lit amber surface whose specular lobe is amber too. `MeshPhysicalMaterial`
// is used only for `specularColor`: a dielectric's highlight is white by
// default, and white over amber is the third colour the renderer must not have.
function amberSurface({ color, emissiveIntensity, roughness, flatShading = false }) {
  return new THREE.MeshPhysicalMaterial({
    color,
    emissive: AMBER,
    emissiveIntensity,
    roughness,
    metalness: 0,
    flatShading,
    specularColor: AMBER,
    specularIntensity: AMBER_SPECULAR,
  });
}

// The player: a black slab with a rim of light, squashed on landing and
// stretched while rising.
export function createPlayerMesh() {
  // Translated so the geometry's base is the group origin, which is where the
  // simulation says the feet are.
  const geometry = new RoundedBoxGeometry(
    PLAYER_W,
    PLAYER_H,
    PLAYER_DEPTH,
    PLAYER_SEGMENTS,
    PLAYER_CORNER,
  );
  geometry.translate(0, PLAYER_H / 2, 0);

  const body = new THREE.Mesh(
    geometry,
    new THREE.MeshPhysicalMaterial({
      // Pure black, and a dielectric's specular is WHITE by default, which would
      // be the renderer's third colour: this body has to have no highlight at
      // all. It is also the only object in the game that does not take the
      // scene's light, which is what makes it read as a silhouette cut out of an
      // amber world rather than one more lit surface.
      color: 0x000000,
      emissive: 0x000000,
      roughness: 1,
      metalness: 0,
      specularIntensity: 0,
    }),
  );

  // Back faces only, so the shell is invisible behind the body and shows up as a
  // border of light wherever the body stops.
  const rim = new THREE.Mesh(
    geometry,
    new THREE.MeshBasicMaterial({
      color: AMBER,
      side: THREE.BackSide,
      transparent: true,
      opacity: RIM_OPACITY,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  rim.scale.setScalar(RIM_GROWTH);
  // The shell grows about the body's centre rather than its feet, so the rim
  // surrounds the silhouette instead of capping it.
  rim.position.y = (PLAYER_H * (1 - RIM_GROWTH)) / 2;

  // Squash scales this group, and its origin is the feet: the body flattens onto
  // the floor it landed on instead of sinking into it.
  const shape = new THREE.Group();
  shape.add(rim, body);

  const group = new THREE.Group();
  group.position.z = PLAYER_Z;
  group.add(shape);

  let squashLeft = 0;
  let wasOnGround = true;

  // `dt` is RENDER-FRAME time: call this once per frame, not once per physics
  // substep, or the squash and the trail's lifetime age several times too fast.
  function setState(player, dt) {
    const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
    group.position.x = player.x;
    group.position.y = player.y;

    if (player.onGround && !wasOnGround) squashLeft = SQUASH_SECONDS;
    wasOnGround = player.onGround;

    let scaleY = 1;
    if (squashLeft > 0) {
      squashLeft = Math.max(0, squashLeft - step);
      const t = 1 - squashLeft / SQUASH_SECONDS; // 0 on the landing, 1 settled
      scaleY = SQUASH_MIN_Y + (1 - SQUASH_MIN_Y) * (1 - (1 - t) * (1 - t));
    } else if (!player.onGround && player.vy > 0) {
      scaleY = STRETCH_Y;
    }

    // Widening as it flattens keeps the body's mass rather than shrinking it.
    const scaleXZ = 1 / Math.sqrt(scaleY);
    shape.scale.set(scaleXZ, scaleY, scaleXZ);
  }

  return { group, setState };
}

// The trail: fading quads at the player's past positions, newest and largest
// first, drawn dim and just behind the body so it reads as where the player was
// rather than as another lit thing in the world. Sprites are used for the quads
// because they face the camera at any camera angle and each needs its own
// opacity.
export function createTrail() {
  const group = new THREE.Group();
  group.position.z = TRAIL_Z;

  const sprites = [];
  for (let i = 0; i < TRAIL_SEGMENTS; i++) {
    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        color: AMBER,
        transparent: true,
        opacity: 0,
        // Normal, not additive: the tiles are already at the top of the amber
        // range, so anything additive on top of one clips red first and turns
        // the pip yellow-white.
        depthWrite: false,
      }),
    );
    sprite.visible = false;
    group.add(sprite);
    sprites.push(sprite);
  }

  // Newest first, so sprites[i] is always the i-th most recent point.
  const points = [];

  function push(x, y) {
    const newest = points[0];
    if (newest && Math.hypot(x - newest.x, y - newest.y) < TRAIL_MIN_STEP) return;
    points.unshift({ x, y, age: 0 });
    if (points.length > TRAIL_SEGMENTS) points.pop();
  }

  function update(dt) {
    const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
    for (const point of points) point.age += step;
    while (points.length > 0 && points[points.length - 1].age >= TRAIL_LIFETIME) {
      points.pop();
    }

    for (let i = 0; i < sprites.length; i++) {
      const sprite = sprites[i];
      const point = points[i];
      if (!point) {
        sprite.visible = false;
        continue;
      }

      const life = 1 - point.age / TRAIL_LIFETIME; // 1 fresh, 0 dead
      sprite.visible = true;
      sprite.position.set(point.x, point.y, 0);
      const size = TRAIL_SIZE * (0.3 + 0.7 * life);
      sprite.scale.set(size, size, 1);
      sprite.material.opacity = TRAIL_OPACITY * Math.pow(life, 1.5);
    }
  }

  function reset() {
    points.length = 0;
    for (const sprite of sprites) sprite.visible = false;
  }

  return { group, push, update, reset };
}

// Hazards: amber stripes under a slow pulse, patched into the lit amber surface
// so they keep the scene's lighting and only the pattern is new. The bands, not
// the colour, are what stop a hazard reading as a tile worth standing on.
export function createHazardMaterial() {
  const uniforms = { uTime: { value: 0 } };
  const material = amberSurface({
    // Dimmer than a tile, because the stripe gain below multiplies the result:
    // at full amber the lit bands would clip red and read as yellow.
    color: 0xd99900,
    emissiveIntensity: HAZARD_EMISSIVE,
    roughness: 0.35,
    flatShading: true,
  });

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;

    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vHazardLocal;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvHazardLocal = position;");

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
uniform float uTime;
varying vec3 vHazardLocal;`,
      )
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
float hazardBand = step(0.5, fract((vHazardLocal.x + vHazardLocal.y) * ${glsl(STRIPE_FREQUENCY)}));
float hazardPulse = ${glsl(PULSE_MIN)} + ${glsl(PULSE_MAX - PULSE_MIN)} *
  (0.5 + 0.5 * sin(uTime * ${glsl(PULSE_RATE)}));
float hazardGain = mix(${glsl(STRIPE_DARK)}, ${glsl(STRIPE_LIT)}, hazardBand) * hazardPulse;
diffuseColor.rgb *= hazardGain;
totalEmissiveRadiance *= hazardGain;`,
      );
  };

  // The scene advances the pulse; the uniform object is shared with the compiled
  // shader, so writing here reaches the GPU without a recompile.
  material.userData.uTime = uniforms.uTime;
  return material;
}

// A moving platform: a box sized to its collision rect, with the geometry
// translated to its bottom-left corner so mover.x/mover.y place it directly.
// Which material it carries, and therefore how it dims, is the scene's call.
export function createMoverMesh(mover) {
  const geometry = new THREE.BoxGeometry(
    mover.w - TILE_INSET * 2,
    mover.h - TILE_INSET * 2,
    TILE_DEPTH,
  );
  geometry.translate(mover.w / 2, mover.h / 2, 0);

  const mesh = new THREE.Mesh(geometry);
  mesh.name = `mover-${mover.phase}`;
  mesh.position.set(mover.x ?? mover.from.x, mover.y ?? mover.from.y, 0);
  return mesh;
}

// The goal: a turning octahedron, haloed so it reads as a destination from
// across the level rather than as one more tile. Its size is fixed, so the one
// geometry is shared by every goal and by both of its meshes.
const goalGeometry = new THREE.OctahedronGeometry(GOAL_RADIUS, 0);

export function createGoalMesh(goal) {
  const core = new THREE.Mesh(
    goalGeometry,
    amberSurface({
      // The same recipe as the player: at a dozen buffer pixels a faceted
      // diamond only reads by its silhouette, so the fill stays one flat amber.
      color: 0x8a5f00,
      emissiveIntensity: GOAL_EMISSIVE,
      roughness: 0.5,
      flatShading: true,
    }),
  );

  const haloMaterial = new THREE.MeshBasicMaterial({
    color: AMBER,
    side: THREE.BackSide,
    transparent: true,
    opacity: GOAL_HALO_OPACITY,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const halo = new THREE.Mesh(goalGeometry, haloMaterial);
  halo.scale.setScalar(GOAL_HALO);

  // The spin turns about the octahedron's own vertical, so the diamond's width
  // opens and closes while the silhouette stays a diamond. It is deliberately
  // never tilted: a tilt turns the silhouette into a hexagon, and a hexagon at a
  // dozen buffer pixels is a lump.
  const spinner = new THREE.Group();
  spinner.add(halo, core);

  const group = new THREE.Group();
  group.name = "goal";
  // The goal cell's centre, which is where the octahedron belongs.
  group.position.set(goal.x + 0.5, goal.y + 0.5, 0);
  group.add(spinner);

  function update(dt) {
    const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
    spinner.rotation.y += GOAL_SPIN_RATE * step;
  }

  // The two materials are allocated per goal, so a level rebuild must release
  // them. The geometry is module-level and shared by every goal: never dispose
  // it.
  function dispose() {
    core.material.dispose();
    haloMaterial.dispose();
  }

  return { group, update, dispose };
}
