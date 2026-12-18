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
  assert.equal(phaseOf(g, 0, 2), null);  // empty in both layers
});

test('hazards are lethal in both phases and never solid', () => {
  const g = parseLevel({ name: 'h', amber: ['^'], black: ['.'] });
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
  const ragged = validateLevel(parseLevel({ name: 'r', amber: ['###', '#'], black: [] }), 'r');
  assert.ok(ragged.some(p => p.includes('wide')));

  const empty = validateLevel(parseLevel({ name: 's', amber: ['...'], black: ['...'] }), 's');
  assert.ok(empty.some(p => p.includes("exactly one 'P'")));
  assert.ok(empty.some(p => p.includes("exactly one 'G'")));

  const unknown = validateLevel(parseLevel({ name: 'u', amber: ['P?G'], black: ['P?G'] }), 'u');
  assert.ok(unknown.some(p => p.includes("unknown character '?'")));

  assert.deepEqual(validateLevel(parseLevel(DEF), 'test'), []);
});

test('validateLevel isolates a duplicated start', () => {
  const g = parseLevel({ name: 'd', amber: ['P.G'], black: ['P..'] });
  assert.deepEqual(validateLevel(g, 'd'), ["d: expected exactly one 'P', found 2"]);
});

test('validateLevel rejects a hazard that is solid in another layer', () => {
  const g = parseLevel({ name: 'z', amber: ['P#G'], black: ['.^.'] });
  assert.equal(isSolid(g, 'amber', 1, 0), true);
  assert.equal(isHazard(g, 1, 0), true);
  const problems = validateLevel(g, 'z');
  assert.equal(problems.length, 1);
  assert.match(problems[0], /hazard at row 0 col 1 is solid in amber/);
});

test('parseLevel names the level when amber has no rows', () => {
  assert.throws(() => parseLevel({ name: 'e', amber: [] }), /e: amber has no rows/);
});
