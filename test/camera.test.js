// The rig's two jobs that a screenshot cannot pin down: it never turns the camera,
// and its clamp keeps the visible slice of the level inside the level. Both are
// checked through three's own projection rather than against the rig's arithmetic,
// so a wrong formula cannot agree with itself.

import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { createCameraRig } from "../src/camera.js";

const ASPECT = 16 / 9;
const LEVEL = { width: 24, height: 10 };
const EPSILON = 1e-6;

function makeRig() {
  const camera = new THREE.PerspectiveCamera(45, ASPECT, 0.1, 200);
  return { camera, rig: createCameraRig(camera) };
}

function target(x, y, vx = 0) {
  return { x, y, vx, bounds: LEVEL };
}

// Sixty frames is six of the rig's time constants, which is where the easing has
// settled and the clamp should be holding.
function settle(rig, point) {
  for (let i = 0; i < 60; i++) rig.follow(point, 1 / 60);
}

// Where a corner of the screen lands on the z = 0 plane the level lives on,
// straight through the camera's projection matrix: the independent check on what
// the rig thinks its view covers.
function cornerOnPlane(camera, ndcX, ndcY) {
  camera.updateMatrixWorld();
  const dir = new THREE.Vector3(ndcX, ndcY, 0.5).unproject(camera).sub(camera.position);
  const t = -camera.position.z / dir.z;
  return {
    x: camera.position.x + dir.x * t,
    y: camera.position.y + dir.y * t,
  };
}

test("the rig never rotates the camera, whatever it follows or shakes", () => {
  const { camera, rig } = makeRig();
  rig.follow(target(12, 5), 0);
  rig.reset();
  const resting = camera.quaternion.clone();

  for (const [x, vx] of [[2, -7.5], [12, 0], [22, 7.5], [0.5, -7.5]]) {
    rig.shake(0.4);
    for (let i = 0; i < 20; i++) rig.follow(target(x, 5, vx), 1 / 60);
    const turned = camera.quaternion.angleTo(resting);
    assert.ok(turned < 1e-9, `the view turned by ${turned} rad while following x=${x}`);
  }

  // Roll would show up as the camera's own right axis leaving the world x axis.
  camera.updateMatrixWorld();
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
  assert.ok(Math.abs(right.y) < EPSILON, `rolled: right is ${right.toArray()}`);
  assert.ok(Math.abs(right.z) < EPSILON, `rolled: right is ${right.toArray()}`);
});

test("the view is a slice of the level, not the whole level", () => {
  const { camera, rig } = makeRig();
  rig.follow(target(LEVEL.width / 2, LEVEL.height / 2), 0);
  rig.reset();

  const left = cornerOnPlane(camera, -1, 0).x;
  const right = cornerOnPlane(camera, 1, 0).x;
  const bottom = cornerOnPlane(camera, 0, -1).y;
  const top = cornerOnPlane(camera, 0, 1).y;

  assert.ok(right - left < LEVEL.width, `the view is ${right - left} wide, the level ${LEVEL.width}`);
  assert.ok(top - bottom < LEVEL.height, `the view is ${top - bottom} tall, the level ${LEVEL.height}`);
});

test("the view never shows past the level's edges, at either end", () => {
  for (const x of [0.5, LEVEL.width - 0.5]) {
    const { camera, rig } = makeRig();
    rig.follow(target(x, 1.45), 0);
    rig.reset();
    settle(rig, target(x, 1.45));

    const left = cornerOnPlane(camera, -1, 0);
    const right = cornerOnPlane(camera, 1, 0);
    const bottom = cornerOnPlane(camera, 0, -1);
    const top = cornerOnPlane(camera, 0, 1);

    assert.ok(left.x >= -EPSILON, `x=${x}: the view reaches ${left.x}, past the left edge`);
    assert.ok(right.x <= LEVEL.width + EPSILON, `x=${x}: the view reaches ${right.x}, past the right edge`);
    assert.ok(bottom.y >= -EPSILON, `x=${x}: the view reaches ${bottom.y}, below the floor`);
    assert.ok(top.y <= LEVEL.height + EPSILON, `x=${x}: the view reaches ${top.y}, above the ceiling`);
  }
});

test("the follow eases behind the aim and looks ahead of the player", () => {
  const { camera, rig } = makeRig();
  rig.follow(target(12, 5), 0);
  rig.reset();
  assert.ok(Math.abs(camera.position.x - 12) < EPSILON, "a reset sits exactly on the aim");

  // Full speed to the right: the camera must end up past the player (the
  // lookahead) yet short of the aim (the easing lag behind it).
  settle(rig, target(12, 5, 7.5));
  assert.ok(camera.position.x > 12, `the view must lead the player, got ${camera.position.x}`);
  assert.ok(camera.position.x < 12 + 7.5 * 0.25, `the easing must trail the aim, got ${camera.position.x}`);

  settle(rig, target(12, 5, -7.5));
  assert.ok(camera.position.x < 12, `the view must lead leftwards too, got ${camera.position.x}`);
  assert.ok(camera.position.x > 12 - 7.5 * 0.25, `the easing must trail the aim, got ${camera.position.x}`);
});

test("reset snaps to the aim instead of easing to it", () => {
  const { camera, rig } = makeRig();
  rig.follow(target(12, 5), 0);
  rig.reset();

  // The target has to be one the clamp allows: the view is wider than the
  // fixture's half-width, so asking for x = 16 would be clamped back to the
  // level's edge and the reset would land there instead.
  rig.follow(target(13, 5), 1 / 60);
  const eased = camera.position.x;
  assert.ok(eased > 12 && eased < 13, `one frame should close part of the gap, got ${eased}`);

  rig.reset();
  assert.ok(Math.abs(camera.position.x - 13) < EPSILON, `reset landed on ${camera.position.x}`);
});

test("shake decays and leaves no permanent offset", () => {
  const calm = makeRig();
  const shaken = makeRig();
  for (const { rig } of [calm, shaken]) {
    rig.follow(target(12, 5), 0);
    rig.reset();
  }

  shaken.rig.shake(0.5);
  shaken.rig.follow(target(12, 5), 1 / 60);
  assert.ok(
    Math.abs(shaken.camera.position.x - calm.camera.position.x) > 0.05,
    "the shake must move the view",
  );

  // Two seconds is far longer than the decay needs, so both rigs must end up
  // exactly where the follow alone would have put the camera.
  for (let i = 0; i < 120; i++) {
    calm.rig.follow(target(12, 5), 1 / 60);
    shaken.rig.follow(target(12, 5), 1 / 60);
  }
  assert.equal(shaken.camera.position.x, calm.camera.position.x, "a settled shake moved the camera");
  assert.equal(shaken.camera.position.y, calm.camera.position.y, "a settled shake moved the camera");
});

test("a missing or non-finite dt holds the camera still", () => {
  const { camera, rig } = makeRig();
  rig.follow(target(12, 5), 0);
  rig.reset();
  const resting = [camera.position.x, camera.position.y, camera.position.z];

  for (const dt of [NaN, undefined, -1, 0]) {
    rig.follow(target(16, 6), dt);
    assert.deepEqual([camera.position.x, camera.position.y, camera.position.z], resting, `dt=${dt}`);
  }
});

test("follow without level bounds is a contract error, not a silent void", () => {
  const { rig } = makeRig();
  assert.throws(() => rig.follow({ x: 1, y: 1, vx: 0 }, 1 / 60), TypeError);
});
