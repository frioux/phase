// Player and mover simulation for PHASE. Pure: no DOM, no three.js, and no
// knowledge of how solids are stored — collision asks `world.isSolid(tileX,
// tileY)` with integer tile coordinates only.
//
// vy is positive upward: a jump is vy > 0, falling is vy < 0, and DEATH_Y is
// below the level. y is the bottom-centre of the player's AABB, so the feet of
// a player standing on a tile whose top is T sit at exactly y = T.
//
// Level worlds MUST pass `bounds` to makeWorld: the phase push-out refuses any
// escape that would eject the player out of the level sideways, and a world
// built without bounds cannot honour that.

export const TUNING = Object.freeze({
  GRAVITY: 60,
  JUMP_V: 17,
  MAX_FALL: 35,
  MOVE_SPEED: 7.5,
  GROUND_ACCEL: 60,
  AIR_ACCEL: 40,
  GROUND_FRICTION: 50,
  AIR_FRICTION: 5,
  COYOTE: 0.1,
  JUMP_BUFFER: 0.1,
  JUMP_CUT: 0.4,
  CATCH_UP_MAX: 0.45,
  DEATH_Y: -8,
});

// A mover's top this close to the player's feet still counts as standing on it.
const CARRY_TOP_EPSILON = 1e-3;
const EPSILON = 1e-9;

// `getSolid(tileX, tileY)` receives floored integer tile coordinates and must
// answer for the tile at that index; `getHazard(tileX, tileY)` does the same for
// lethal cells. `bounds` (`{minX, maxX}`) is required: level worlds must pass
// their extent, because it is what stops a push-out ejecting the player out of
// the level sideways. Pass `null` explicitly for an unbounded world.
export function makeWorld(getSolid, getHazard = () => false, bounds) {
  if (bounds === undefined) {
    throw new TypeError('makeWorld: bounds is required; pass null for an unbounded world');
  }
  return { isSolid: getSolid, isHazard: getHazard, movers: [], bounds };
}

// The player's AABB, in the units physics uses. Exported so a renderer that
// draws a body of this size cannot drift away from the box the sim collides.
export const PLAYER_W = 0.6;
export const PLAYER_H = 0.9;

export function createPlayer(x, y) {
  return {
    x,
    y,
    vx: 0,
    vy: 0,
    w: PLAYER_W,
    h: PLAYER_H,
    onGround: false,
    coyote: 0,
    jumpBuffer: 0,
    facing: 1,
    jumpHeld: false,
    trail: [],
  };
}

export function stepPlayer(player, input, world, dt) {
  const events = [];
  const jump = input.jump === true;
  // Both edges are read before jumpHeld is updated for this frame.
  const jumpPressed = jump && !player.jumpHeld;
  const jumpReleased = !jump && player.jumpHeld;
  const wasOnGround = player.onGround;

  // 1. Derive the press edge: a buffered press survives a few frames of air.
  if (jumpPressed) player.jumpBuffer = TUNING.JUMP_BUFFER;
  else player.jumpBuffer = Math.max(0, player.jumpBuffer - dt);
  player.jumpHeld = jump;

  // 2. Horizontal acceleration, or friction back to a full stop.
  const dir = (input.right === true ? 1 : 0) - (input.left === true ? 1 : 0);

  if (dir === 0) {
    const friction = (player.onGround ? TUNING.GROUND_FRICTION : TUNING.AIR_FRICTION) * dt;
    if (player.vx > 0) player.vx = Math.max(0, player.vx - friction);
    else if (player.vx < 0) player.vx = Math.min(0, player.vx + friction);
  } else {
    const accel = (player.onGround ? TUNING.GROUND_ACCEL : TUNING.AIR_ACCEL) * dt;
    player.vx += dir * accel;
    player.facing = dir;
  }
  player.vx = Math.max(-TUNING.MOVE_SPEED, Math.min(TUNING.MOVE_SPEED, player.vx));

  // 3. Spend the buffered press while grounded or inside coyote time.
  // `jumpSpent` keeps the two cuts exclusive: a jump is cut at most once, so a
  // release edge landing on the frame the buffer spends cannot cut it again.
  let jumpSpent = false;
  if (player.jumpBuffer > 0 && (player.onGround || player.coyote > 0)) {
    player.vy = TUNING.JUMP_V;
    // A press released while still airborne is a tap: its release edge has
    // already passed, so the cut comes from the button not being held now.
    if (!jump) player.vy *= TUNING.JUMP_CUT;
    jumpSpent = true;
    player.jumpBuffer = 0;
    player.coyote = 0;
    player.onGround = false;
    events.push('jump');
  }

  // 4. The release edge cuts the rest of the rise once; a single multiply is
  // the cut, so repeating it on every rising frame would compound instead. A
  // jump that step 3 already cut is skipped here, which leaves a held-then-
  // released arc cut exactly once on its release edge.
  if (jumpReleased && !jumpSpent && player.vy > 0) player.vy *= TUNING.JUMP_CUT;

  // 5. Gravity.
  player.vy = Math.max(-TUNING.MAX_FALL, player.vy - TUNING.GRAVITY * dt);

  // 6. Move X, then resolve.
  player.x += player.vx * dt;
  for (const rect of solidRects(player, world)) {
    if (aabbOverlap(playerRect(player), rect)) pushOutX(player, world, rect);
  }

  // 7. Move Y, then resolve.
  player.y += player.vy * dt;
  let floor = false;
  let ceiling = false;

  for (const rect of solidRects(player, world)) {
    const pen = penetrations(player, rect);
    if (pen === null) continue;
    if (pen.up <= pen.down) {
      player.y += pen.up;
      floor = true;
    } else {
      player.y -= pen.down;
      ceiling = true;
    }
  }

  if (floor) {
    player.vy = Math.max(0, player.vy);
    player.onGround = true;
    if (!wasOnGround) events.push('land');
  } else {
    player.onGround = false;
  }

  if (ceiling && player.vy > 0) {
    player.vy = 0;
    events.push('bonk');
  }

  // 8. Grounded refresh, otherwise coyote decays.
  if (player.onGround) player.coyote = TUNING.COYOTE;
  else player.coyote = Math.max(0, player.coyote - dt);

  // 9. Lethal cells and the bottom of the world. This may repeat on every
  // frame the player stays lethal (a caller stepping several substeps can count
  // one death many times); the caller respawns on the first 'die'.
  if (player.y < TUNING.DEATH_Y || touchesHazard(player, world)) events.push('die');

  return events;
}

// Called on the frame the solid layer changed. Anything the player is now
// inside gets pushed out, except that a falling player whose feet are at most
// CATCH_UP_MAX below a top is caught on top of it instead of shoved sideways.
export function resolveAfterPhaseChange(player, world) {
  let pushed = false;

  for (const rect of solidRects(player, world)) {
    const pen = penetrations(player, rect);
    if (pen === null) continue;
    pushed = true;

    if (player.vy < 0 && pen.up <= TUNING.CATCH_UP_MAX) {
      player.y += pen.up;
      player.vy = 0;
      player.onGround = true;
      continue;
    }

    // Cheapest escape wins; ties prefer the axis/direction that leaves the
    // player standing, then sideways, and push down only as a last resort.
    let best = 'up';
    let cost = pen.up;
    if (pen.left < cost && xFits(world, player, rect, -1)) {
      best = 'left';
      cost = pen.left;
    }
    if (pen.right < cost && xFits(world, player, rect, 1)) {
      best = 'right';
      cost = pen.right;
    }
    if (pen.down < cost) best = 'down';

    if (best === 'up') {
      player.y += pen.up;
      player.vy = 0;
      player.onGround = true;
    } else if (best === 'down') {
      player.y -= pen.down;
      if (player.vy > 0) player.vy = 0;
    } else {
      player.x += best === 'left' ? -pen.left : pen.right;
      player.vx = 0;
    }
  }

  return pushed;
}

// Rectangles are `{x, y, w, h}` anchored at the bottom-left; the player's AABB
// reaches here through playerRect(). Touching edges are not an overlap.
export function aabbOverlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function stepMovers(movers, dt) {
  for (const m of movers) {
    const span = Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y);
    const startX = m.x ?? m.from.x;
    const startY = m.y ?? m.from.y;

    if (span > 0) {
      m.t += (m.dir * m.speed * dt) / span;
      // Reflect at the ends so a step that overshoots keeps its leftover travel.
      while (m.t > 1 || m.t < 0) {
        if (m.t > 1) {
          m.t = 2 - m.t;
          m.dir = -1;
        } else {
          m.t = -m.t;
          m.dir = 1;
        }
      }
    }

    m.prevX = startX;
    m.prevY = startY;
    m.x = m.from.x + (m.to.x - m.from.x) * m.t;
    m.y = m.from.y + (m.to.y - m.from.y) * m.t;
  }
}

// The offset that carries the player with the mover whose top they were
// standing on at the start of this step, so the caller can move the player
// before they integrate. Contact is tested against the PRE-step top: stepMovers
// has already run, and a descending mover has moved its top away from the
// player's feet by then. `dy` lands the feet on the new top rather than adding
// the mover's travel, because adding the travel leaves the feet a rounding
// error inside the mover, which the X pass would resolve as a wall.
export function carryDelta(player, movers) {
  const left = player.x - player.w / 2;
  const right = player.x + player.w / 2;

  for (const m of movers) {
    const prevX = m.prevX ?? m.from.x;
    const prevY = m.prevY ?? m.from.y;
    if (Math.abs(prevY + m.h - player.y) > CARRY_TOP_EPSILON) continue;
    if (right <= prevX || left >= prevX + m.w) continue;
    return { dx: m.x - prevX, dy: m.y + m.h - player.y };
  }

  return { dx: 0, dy: 0 };
}

// The player's AABB as a bottom-left rectangle, the shape collision works in.
function playerRect(player) {
  return { x: player.x - player.w / 2, y: player.y, w: player.w, h: player.h };
}

// Every solid rect the player's AABB touches: the tiles under it plus whatever
// movers the caller has published as solid for this phase.
function solidRects(player, world) {
  const rects = [];
  const r = playerRect(player);
  const x0 = Math.floor(r.x);
  const x1 = Math.floor(r.x + r.w);
  const y0 = Math.floor(r.y);
  const y1 = Math.floor(r.y + r.h);

  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      if (world.isSolid(tx, ty)) rects.push({ x: tx, y: ty, w: 1, h: 1 });
    }
  }

  for (const m of world.movers) rects.push(m);
  return rects;
}

// How far the player must move to leave `rect` on each of its four sides, or
// null when the two do not overlap.
function penetrations(player, rect) {
  const r = playerRect(player);
  if (!aabbOverlap(r, rect)) return null;
  return {
    up: rect.y + rect.h - r.y,
    down: r.y + r.h - rect.y,
    left: r.x + r.w - rect.x,
    right: rect.x + rect.w - r.x,
  };
}

// Would pushing `dir` (-1 left, 1 right) out of `rect` keep the player inside
// the level bounds? Unbounded worlds always allow it.
function xFits(world, player, rect, dir) {
  if (!world.bounds) return true;
  if (dir < 0) return rect.x - player.w >= world.bounds.minX - EPSILON;
  return rect.x + rect.w + player.w <= world.bounds.maxX + EPSILON;
}

function pushOutX(player, world, rect) {
  const pen = penetrations(player, rect);
  const canLeft = xFits(world, player, rect, -1);
  const canRight = xFits(world, player, rect, 1);
  const moveLeft = canLeft === canRight ? pen.left <= pen.right : canLeft;

  player.x += moveLeft ? -pen.left : pen.right;
  player.vx = 0;
}

function touchesHazard(player, world) {
  const r = playerRect(player);
  const x0 = Math.floor(r.x);
  const x1 = Math.floor(r.x + r.w);
  const y0 = Math.floor(r.y);
  const y1 = Math.floor(r.y + r.h);

  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      // The sampled range is inclusive, so it also covers cells the player's
      // edge merely touches; only a real overlap is lethal.
      if (!aabbOverlap(r, { x: tx, y: ty, w: 1, h: 1 })) continue;
      if (world.isHazard(tx, ty)) return true;
    }
  }

  return false;
}
