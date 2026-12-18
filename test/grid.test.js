import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLevel, isSolid, isHazard, isFree, mirrorPhase, validateLevel, phaseOf } from '../src/grid.js';

const DEF = {
  name: 'test',
  amber: ['.....', '..P..', '#####'],
  black: ['.....', '..G..', '.....'],
};

test('row 0 is the top row', () => {
  const g = parseLevel(DEF);
  assert.equal(g.h, 3);
  assert.equal(isSolid(g, 'amber', 0, 0), true);   // bottom-left
  assert.equal(isSolid(g, 'amber', 0, 2), false);  // top-left
});

test('start and goal are not solid', () => {
  const g = parseLevel(DEF);
  assert.deepEqual(g.start, { x: 2, y: 1 });
  assert.deepEqual(g.goal, { x: 2, y: 1 });
  assert.equal(isSolid(g, 'amber', 2, 1), false);
});

test('phases are independent', () => {
  const g = parseLevel(DEF);
  assert.equal(isSolid(g, 'amber', 1, 0), true);   // black layer is empty here
  assert.equal(isSolid(g, 'black', 1, 0), false);
  assert.equal(phaseOf(g, 1, 0), 'amber');
  assert.equal(isFree(g, 'black', 1, 0), true);
  assert.equal(isFree(g, 'amber', 1, 0), false);
});

test('hazards are lethal in both phases and never solid', () => {
  const g = parseLevel({ name: 'h', amber: ['^'], black: ['^'] });
  assert.equal(isHazard(g, 0, 0), true);
  assert.equal(isSolid(g, 'amber', 0, 0), false);
  assert.equal(isSolid(g, 'black', 0, 0), false);
  assert.equal(isFree(g, 'amber', 0, 0), false);
});

test('out of bounds reads false', () => {
  const g = parseLevel(DEF);
  assert.equal(isSolid(g, 'amber', -1, 0), false);
  assert.equal(isSolid(g, 'amber', 99, 0), false);
});

test('mirrorPhase copies amber solids into black', () => {
  const g = mirrorPhase(parseLevel(DEF));
  assert.equal(isSolid(g, 'black', 1, 0), true);
});

test('validateLevel rejects ragged grids, unknown characters and missing start or goal', () => {
  assert.ok(validateLevel(parseLevel({ name: 'r', amber: ['###', '#'], black: [] }), 'r').length > 0);
  assert.ok(validateLevel(parseLevel({ name: 's', amber: ['...'], black: ['...'] }), 's').length > 0);
  assert.ok(validateLevel(parseLevel({ name: 'u', amber: ['P?G'], black: ['P?G'] }), 'u').length > 0);
  assert.deepEqual(validateLevel(parseLevel(DEF), 'test'), []);
});
