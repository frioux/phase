// Follow camera for PHASE. The camera never rotates: its angle is a constant, so
// every frame is a translation and no input can yaw, pitch or roll the view. The
// phase toggle already turns the world over under the player; a camera that
// turned on top of that would be nauseating.
//
// The framing is deliberately wider than a close follow: the two phase planes
// are read against each other, so the player has to be able to see the ledge in
// the layer they are about to switch into, and that ledge can be most of a jump
// away. It is still not a diagram — half a level in frame would leave the tiles
// too small to read as boxes at the renderer's 0.5 pixel ratio.
//
// Each follow picks an aim point (the player's middle, pushed along its velocity
// as a lookahead), clamps that aim so the visible slice of the level stays inside
// the level, eases towards it exponentially, and then places the camera at a
// fixed offset from the eased point. Clamping the aim rather than the eased
// position is what keeps the camera from drifting past a level edge and having to
// be dragged back: a convex combination of legal aims is always legal.
//
// Shake is a translation of the camera position applied after the look direction
// is set, so it never rotates the view and never reaches the eased position: it
// decays to nothing and leaves no permanent offset behind.

// How far in front of the aim point the camera sits (its z), and how much of that
// distance it rises. The tilt is the ~12 degree downward look the level-wide
// camera used: enough to show the tops of the tiles, not enough to read as a
// diagram. The distance sets how much of the level is in frame — about seventeen
// tiles across on a 16:9 window — and the two phase planes are a fixed offset in
// z, so a camera that backed off much further would flatten the depth read that
// the toggle is built on.
const DISTANCE = 11;
const TILT = 0.22;

// Lookahead along the player's horizontal velocity, in seconds: at full speed it
// pushes the aim almost two units ahead, which is what keeps the view readable
// while running rather than standing still.
const LOOKAHEAD = 0.25;

// Exponential smoothing rate, in 1/s: one time constant is 0.1 s, so the camera
// covers 63% of the gap left per tenth of a second and trails a full-speed player
// by v / rate, under a unit.
const FOLLOW_RATE = 10;

// The visible slice must stop this far inside the level's edges. Tiles are inset
// from their cells, so a camera clamped exactly onto an edge would show a hairline
// of background beside the outermost tile.
const EDGE_MARGIN = 0.25;

const SHAKE_DECAY = 12;
const SHAKE_FREQUENCY = 38;
// The vertical shake runs at a slightly different rate and a smaller amplitude,
// so it is a wobble rather than a straight diagonal.
const SHAKE_RATIO_Y = 0.7;
const SHAKE_SCALE_Y = 0.6;
// Below this the remaining shake is smaller than a pixel and is dropped, so it
// cannot leave the camera ringing forever.
const SHAKE_FLOOR = 1e-3;

export function createCameraRig(camera) {
  // Where the rig is aiming, already clamped to the level: the eased position
  // converges on it and reset() snaps to it.
  let aimX = 0;
  let aimY = 0;
  // The eased position, which is what the camera is placed from. Shake is never
  // written here, so it cannot accumulate.
  let easeX = 0;
  let easeY = 0;
  let shakeAmplitude = 0;
  let shakeTime = 0;

  // The world rectangle the view covers on the z = 0 plane the level lives on,
  // measured from the point the camera aims at. The plane is not perpendicular to
  // the view axis — the camera looks down at it — so the reach above the aim and
  // the reach below differ: the near half is compressed and the far half
  // stretched. The aim itself still projects onto the centre of the screen, which
  // is what lets the rig aim straight at the player.
  //
  // Read from the camera's own fov and aspect every call rather than cached, so a
  // resize cannot leave the clamp working to last frame's view.
  function visibleExtent() {
    const tanHalf = Math.tan((camera.fov * Math.PI) / 360);
    // The camera's z is DISTANCE and it rises DISTANCE * TILT, so a ray leaving it
    // travels DISTANCE * sqrt(1 + TILT^2) to reach the plane before any fov
    // spread; halfWidth is that reach times the tangent of the horizontal
    // half-fov. The vertical reaches solve the same ray against the tilted plane,
    // which is why they are not simply reach * tanHalf.
    const reach = DISTANCE * Math.sqrt(1 + TILT * TILT);

    return {
      halfWidth: reach * tanHalf * camera.aspect,
      top: DISTANCE * (TILT + (tanHalf - TILT) / (1 + tanHalf * TILT)),
      bottom: DISTANCE * ((TILT + tanHalf) / (1 - tanHalf * TILT) - TILT),
    };
  }

  // `target` is `{ x, y, vx, bounds }`: the world point to keep centred (the
  // body's middle, not its feet), the horizontal speed that drives the lookahead,
  // and the level's extent as `{ width, height }` in world units from the origin.
  // `dt` is RENDER-FRAME time, as everywhere else: call this once per frame.
  function follow(target, dt) {
    const bounds = target.bounds;
    if (!bounds) {
      throw new TypeError("follow: target.bounds is required; the camera clamps to the level");
    }

    const { halfWidth, top, bottom } = visibleExtent();
    const vx = Number.isFinite(target.vx) ? target.vx : 0;

    aimX = clampAxis(
      target.x + vx * LOOKAHEAD,
      halfWidth + EDGE_MARGIN,
      bounds.width - halfWidth - EDGE_MARGIN,
    );
    aimY = clampAxis(target.y, bottom + EDGE_MARGIN, bounds.height - top - EDGE_MARGIN);

    const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
    const eased = 1 - Math.exp(-FOLLOW_RATE * step);
    easeX += (aimX - easeX) * eased;
    easeY += (aimY - easeY) * eased;

    place(step);
  }

  // A snap, not an ease: a level start or a respawn must not sweep the view across
  // the level. It also drops any shake still owed to the death that caused the
  // respawn, so the new attempt starts with a still camera.
  function reset() {
    easeX = aimX;
    easeY = aimY;
    shakeAmplitude = 0;
    shakeTime = 0;
    place(0);
  }

  // The strongest shake asked for since the last frame wins; from there it decays.
  function shake(amount) {
    if (!Number.isFinite(amount) || amount <= 0) return;
    shakeAmplitude = Math.max(shakeAmplitude, amount);
  }

  function place(step) {
    camera.position.set(easeX, easeY + DISTANCE * TILT, DISTANCE);
    // The look direction is set from the UNSHAKEN position, and the shake offset is
    // added to the position afterwards without aiming again: the view jolts
    // sideways instead of swinging around, and the camera keeps its fixed angle.
    camera.lookAt(easeX, easeY, 0);
    if (shakeAmplitude <= 0) return;

    shakeTime += step;
    camera.position.x += Math.sin(shakeTime * SHAKE_FREQUENCY) * shakeAmplitude;
    camera.position.y +=
      Math.cos(shakeTime * SHAKE_FREQUENCY * SHAKE_RATIO_Y) * shakeAmplitude * SHAKE_SCALE_Y;

    shakeAmplitude *= Math.exp(-SHAKE_DECAY * step);
    if (shakeAmplitude < SHAKE_FLOOR) shakeAmplitude = 0;
  }

  return { follow, shake, reset };
}

// Clamp to [low, high], and centre the axis when the view is larger than the level
// there (low > high), which is the only way a bounded view can show all of a level
// that does not fill it.
function clampAxis(value, low, high) {
  if (low >= high) return (low + high) / 2;
  return Math.min(high, Math.max(low, value));
}
