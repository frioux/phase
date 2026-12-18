# PHASE — design

A monochrome (black + amber) 2.5D platformer in Three.js. One extra button
toggles which of two overlaid versions of the level is solid, so a hole in one
color is a bridge in the other.

## Intent

The toggle should feel like a *second jump* once you're good: a mid-air press is
how you rescue a bad jump, not just a door you open while standing still. Level 1
is plain platforming. Level 2 is where the floor stops being trustworthy. Levels
3–5 are built to make you combine running, jumping, and toggling at speed.

Success: five levels you can finish in one sitting, where level 2 gets a small
"oh" out of the player and level 5 makes them press the toggle without thinking.

## The mechanic

Every tile has a phase, `amber` or `black`. Exactly one phase is solid at a time;
the other is drawn as a dim ghost so you can always see what you're about to
switch into. That ghost is the whole design: the level is legible in both states,
so it's a planning puzzle, not a memorization puzzle.

Rules:

- The player is phase-neutral. They stand on whichever layer is currently solid.
- Toggling is instant, unlimited, has no cooldown, and works mid-air.
- If you toggle while standing on a tile that goes hollow, you fall. That's your
  problem and it's the point.
- If a solid tile appears where the player is, they're pushed out along the
  shortest axis — except when falling and the up-push is short (≤0.45), where it
  resolves upward instead. That's the catch that makes level 5's toggle chain
  feel like skill rather than luck. Ratcheting upward by spamming toggle against
alternating tiles is a known, acceptable speedrun trick.
- The player collides only with solid tiles. Ghost tiles are never collidable.

Hazards are their own tile set, outside the phase system entirely: never solid,
**always dangerous, always visible**, drawn with a pulsing striped emissive so
they read as "don't touch" rather than "stand here". Touching one respawns you.

The toggle cannot save you from a hazard, which is the point — hazards force
movement, phase puzzles force timing, and the two together is what level 4 is.
A level error if a hazard and a phase tile ever claim the same cell.

## Visual direction

One color. Background near-black, everything else amber at varying intensity.

- **Active layer:** solid extruded boxes, flat-shaded amber, lit by one
  directional light plus a little emissive so faces stay readable.
- **Inactive layer:** never an opacity trick. The two layers are *planes at
  different depths*: the solid one sits in front of the player and the other
  behind it, both fully drawn. The near plane occludes the far one and the
  perspective camera draws it larger, and the far plane's material is the same
  amber scaled down, so it reads as *behind* rather than as switched off.
- **Toggle:** the two planes trade depths over ~140ms and cross at the midpoint,
  so the world slides through the player — who never moves in z. The collision
  swap still happens on the keypress; only the picture eases. The incoming plane
  flares for ~90ms as it lands, with a vignette pulse on the same beat. No camera
  shake on a toggle: at frame-rate toggling it is the loudest motion in the game.
- **Player:** the only black object in the renderer, rimmed in amber light, so the
  body can never be confused with the floor it stands on.
- **Rendering:** render at half resolution and upscale nearest-neighbour for a
  chunky CRT look; CSS scanlines + vignette on top. Cheap, and it hides that the
  geometry is simple boxes.

Camera is a fixed-angle perspective follow with lag and slight lookahead. It does
not rotate or roll — the toggle already inverts enough.

## Feel

Good platforming is 90% tuning, so the constants matter as much as the levels:

- variable jump height (release early = shorter jump)
- coyote time ~100ms and jump buffer ~100ms
- separate ground/air acceleration, so air control is real but not floaty
- landing squash, subtle camera shake on hard landings and on death
- a fading trail behind the player
- a per-level timer and a run timer, because a platformer with a clock is a
  different, better game

Jump apex should reach ~2.4 tiles so a three-tile gap is comfortable and a
four-tile gap is a commitment.

Audio is synthesized in WebAudio — no asset files. Square/triangle blips for
jump and land, filtered noise for the toggle, a low crunch for death, an arpeggio
for the goal. Muted by default-visible mute key.

## Levels

Authored as two ASCII grids per level (one per phase), one character per tile,
extruded into 3D boxes. This keeps authoring to text editing and makes collision
queries trivial. A separate array holds moving platforms.

| # | Name | Teaches |
|---|------|---------|
| 1 | Calibration | Move, jump. Plain amber platforming. Deliberately boring: gaps are short, every landing is generous. |
| 2 | First Light | The toggle exists. A pit that is empty in amber and floored in black. Then a wide gap you clear by toggling mid-air to catch an amber ledge. |
| 3 | Pendulum | Alternating amber/black floor strips you run across by toggling on rhythm, then a vertical climb up alternating-colored ledges. First hazards. |
| 4 | Crosscut | Moving platforms tagged to a phase — timed with the toggle. A hazard gauntlet that needs a mid-air toggle to survive. |
| 5 | Blackout | Everything at once, ending in a toggle chain: fall, and toggle to catch each rung as it becomes solid. |

Level 1 must not hint that the toggle is *useful*, and must not punish pressing
it. So level 1 is authored with `mirrorPhase: true`: the loader copies its amber
solids into the black layer, and the ghost of the floor you're standing on is
visible from the first second. Pressing toggle there swaps two identical worlds
to no effect — harmless, and it quietly teaches that a second world exists without
spending a death on it. Level 2 is where the two layers first disagree.

If a hand-typed grid ever leaves a level with no solid path from start to goal,
the loader should fail loudly rather than produce an unclearable map.

## Moving platforms

Records, not grid cells: `{ phase, from:[x,y], to:[x,y], speed, w, h }`, ping-pong.
They update on the fixed step *before* the player integrates, and they **carry**
the player — a mover's per-step delta is added to a standing player's position
before their own X-then-Y resolve. A mover whose phase goes ghost drops whoever
was standing on it (same rule as every other tile); a mover solidifying on the
player goes through the same push-out.

## Timers

Two clocks. The run clock starts when the run starts and never resets for the
rest of the session, level restarts included — that's what makes dying cost
something. The level clock resets on death and on R. Both are shown small in the
HUD; neither ticks during the title, level cards, or transitions. Nothing is
persisted between sessions.

## Build

No framework, no build ceremony beyond Vite.

```
index.html          canvas + CSS scanline/vignette overlay
src/main.js         boot, fixed-timestep loop, mode/state machine
src/level.js        ASCII → meshes, phase swap, collision queries, movers
src/levels.js       the five levels as data
src/player.js       AABB physics, coyote/buffer, squash, trail
src/camera.js       follow with lag
src/audio.js        WebAudio synth
src/ui.js           HUD, level cards, transitions
```

Physics: 2D AABB (side-scroller in a 3D scene). Move X then resolve, move Y then
resolve, against the active phase's tile set. Fixed timestep 120Hz accumulator so
tuning is frame-rate independent.

State machine: `title → playing → dead/respawning → levelComplete → next`, with a
final `runComplete` that shows total time.

## My calls (cheap to change, flag them if you disagree)

- Keyboard only, desktop browser. WASD/arrows, Space to jump, Shift or X to toggle,
  R to restart, M to mute.
- Respawn at level start, not at checkpoints — levels are under a minute.
- No lives, no fail state beyond respawning. Dying costs time, nothing else.
- Levels are text data in a JS module, not a level editor. Authoring by hand.
- Tiles are 1 unit, player is 0.6 × 0.9, so levels stay a sane grid size.

## Non-goals

3D movement, mouse camera control, level editor, persistence, mobile/touch,
multiplayer, asset pipeline. No TODO placeholders: five complete, finishable
levels or it isn't done.
