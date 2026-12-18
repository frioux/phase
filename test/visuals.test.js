// Anchoring for the two things a mesh can get wrong without any renderer to
// show it: a body whose feet are not on its origin (so it floats or sinks by
// half a body) and a mover that is offset from its collision rect (so the thing
// you stand on is not the thing you see). Both are pure geometry, so they are
// checked here rather than by eye in a screenshot.

import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { PLAYER_H, PLAYER_W } from "../src/physics.js";
import {
  TILE_INSET,
  createGoalMesh,
  createMoverMesh,
  createPlayerMesh,
} from "../src/visuals.js";

const EPSILON = 1e-6;

// The lit body, as opposed to the additive rim shell that deliberately grows
// past the silhouette by a few percent.
function bodyOf(group) {
  let body = null;
  group.traverse((child) => {
    if (child.isMesh && child.material.isMeshStandardMaterial) body = child;
  });
  return body;
}

test("player geometry is PLAYER_W x PLAYER_H with its base on the origin", () => {
  const geometry = bodyOf(createPlayerMesh().group).geometry;
  geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox;

  // The sim box is the mesh box: if physics changes its AABB, this fails instead
  // of the body silently growing out of its own collision.
  assert.ok(Math.abs(max.x - min.x - PLAYER_W) < EPSILON, `width ${max.x - min.x} != ${PLAYER_W}`);
  assert.ok(Math.abs(max.y - min.y - PLAYER_H) < EPSILON, `height ${max.y - min.y} != ${PLAYER_H}`);

  // group.position.y = player.y is the FEET, so the geometry must start at y=0.
  assert.ok(Math.abs(min.y) < EPSILON, `base is at y=${min.y}, not 0`);
  assert.ok(min.x < 0 && max.x > 0, "the body must straddle x=0");
});

test("player mesh placed at player.y stands on the surface", () => {
  const { group, setState } = createPlayerMesh();
  const floorTop = 3;
  setState({ x: 5, y: floorTop, vy: 0, onGround: true }, 0);
  // Nothing has rendered this group, so its world matrices are still stale.
  group.updateMatrixWorld(true);

  // The first pose is unsquashed, so the feet must already be on the floor
  // rather than half a body below or above it.
  const { min } = new THREE.Box3().setFromObject(bodyOf(group));
  assert.ok(Math.abs(min.y - floorTop) < EPSILON, `feet at ${min.y}, floor at ${floorTop}`);
});

test("mover mesh occupies exactly the inset collision rect", () => {
  const mover = { phase: "amber", x: 14, y: 1, w: 2, h: 0.5 };
  const box = new THREE.Box3().setFromObject(createMoverMesh(mover));

  assert.ok(Math.abs(box.min.x - (mover.x + TILE_INSET)) < EPSILON, `min.x ${box.min.x}`);
  assert.ok(Math.abs(box.max.x - (mover.x + mover.w - TILE_INSET)) < EPSILON, `max.x ${box.max.x}`);
  assert.ok(Math.abs(box.min.y - (mover.y + TILE_INSET)) < EPSILON, `min.y ${box.min.y}`);
  assert.ok(Math.abs(box.max.y - (mover.y + mover.h - TILE_INSET)) < EPSILON, `max.y ${box.max.y}`);
});

test("disposing a goal releases its own materials but never the shared geometry", () => {
  const { group, dispose } = createGoalMesh({ x: 3, y: 2 });
  const meshes = [];
  group.traverse((child) => {
    if (child.isMesh) meshes.push(child);
  });
  assert.equal(meshes.length, 2, "the core and its halo");

  let released = 0;
  for (const mesh of meshes) {
    mesh.material.addEventListener("dispose", () => released++);
  }
  let geometryReleased = false;
  meshes[0].geometry.addEventListener("dispose", () => {
    geometryReleased = true;
  });

  dispose();

  assert.equal(released, meshes.length, "every material the goal allocated is disposed");
  assert.equal(geometryReleased, false, "goalGeometry is module-level and shared");
});
