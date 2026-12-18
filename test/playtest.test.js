import { test } from 'node:test';
import assert from 'node:assert/strict';
import { solve } from '../tools/playtest.js';

// The search is heuristic, so a witness is a proof of completability and its
// absence is only a failure to find one: 'UNVERIFIED', never 'UNPLAYABLE'.
const STATUSES = new Set(['SOLVED', 'UNVERIFIED', 'TIMEOUT']);

test('solver crosses a trivial gap', () => {
  // The floor matters: a one-row level has no surface, so the player only has
  // the one jump's worth of time inside the goal's row band and can never reach
  // a goal five columns away (measured: ~4.4 units of travel in 0.615 s).
  const def = { name: 't', amber: ['P....G', '######'] };
  const result = solve(def, { maxDepth: 120, beamWidth: 120, timeBudgetMs: 1000 });

  assert.equal(result.status, 'SOLVED');
  assert.ok(Array.isArray(result.trace) && result.trace.length === result.frames);
  assert.ok(result.frames > 0);
});

// Sealed by a full-height wall between start and goal, with a floor to stand on
// and a ceiling to jump into, so no route exists for the search to miss. Both
// layers are the same wall: a level with an empty black layer dissolves the
// moment it is toggled, and this one has to stay shut in either phase.
const WALL_ROWS = ['#####', 'P#G##', '#####'];
const WALLED = { name: 'w', amber: WALL_ROWS, black: WALL_ROWS };

test('solver reports a walled level unverified, not unplayable', () => {
  const result = solve(WALLED, { maxDepth: 60, beamWidth: 60, timeBudgetMs: 1000 });

  assert.equal(result.status, 'UNVERIFIED');
  assert.equal(result.trace, null);
  assert.ok(STATUSES.has(result.status));
});
