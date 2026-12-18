export const LEGEND = { EMPTY: '.', SOLID: '#', HAZARD: '^', START: 'P', GOAL: 'G' };

const KNOWN_CHARS = new Set(Object.values(LEGEND));
const PHASES = ['amber', 'black'];

// Tile (col, row) is authored top-down but stored y-up: y = h - 1 - row.
export function parseLevel(def) {
  const amberRows = [...(def.amber ?? [])];
  const blackRows = [...(def.black ?? [])];
  // Amber supplies w and h, so an empty amber layer has no shape to parse into.
  if (amberRows.length === 0) throw new Error(`${def.name ?? '<unnamed>'}: amber has no rows`);
  const w = amberRows[0].length; // amber is the authoritative width
  const h = amberRows.length;

  const grid = {
    w,
    h,
    // Authored text is kept so validateLevel can report ragged rows and
    // miscounted P/G, which the packed solids arrays cannot encode.
    rows: { amber: amberRows, black: blackRows },
    solids: { amber: new Uint8Array(w * h), black: new Uint8Array(w * h) },
    hazards: new Set(),
    start: null,
    goal: null,
    movers: def.movers ?? [],
  };

  // Amber first, so a start or goal authored in both layers resolves to amber.
  writeLayer(grid, 'amber');
  writeLayer(grid, 'black');
  return grid;
}

function writeLayer(grid, phase) {
  const rows = grid.rows[phase];
  const solids = grid.solids[phase];
  const lastRow = Math.min(rows.length, grid.h);

  for (let row = 0; row < lastRow; row++) {
    const y = grid.h - 1 - row;
    const chars = rows[row];
    const lastCol = Math.min(chars.length, grid.w);

    for (let col = 0; col < lastCol; col++) {
      const ch = chars[col];
      const i = y * grid.w + col;

      if (ch === LEGEND.SOLID) solids[i] = 1;
      else if (ch === LEGEND.HAZARD) grid.hazards.add(i);
      else if (ch === LEGEND.START && grid.start === null) grid.start = { x: col, y };
      else if (ch === LEGEND.GOAL && grid.goal === null) grid.goal = { x: col, y };
    }
  }
}

function inBounds(grid, x, y) {
  return x >= 0 && y >= 0 && x < grid.w && y < grid.h;
}

export function isSolid(grid, phase, x, y) {
  if (!inBounds(grid, x, y)) return false;
  return grid.solids[phase][y * grid.w + x] === 1;
}

export function isHazard(grid, x, y) {
  if (!inBounds(grid, x, y)) return false;
  return grid.hazards.has(y * grid.w + x);
}

export function isFree(grid, phase, x, y) {
  if (!inBounds(grid, x, y)) return false;
  return !isSolid(grid, phase, x, y) && !isHazard(grid, x, y);
}

export function mirrorPhase(grid) {
  grid.rows.black = [...grid.rows.amber];
  grid.solids.black.set(grid.solids.amber);
  return grid;
}

// A hazard belongs to neither phase, so hazard and empty cells both read null.
export function phaseOf(grid, x, y) {
  if (isHazard(grid, x, y)) return null;
  if (isSolid(grid, 'amber', x, y)) return 'amber';
  if (isSolid(grid, 'black', x, y)) return 'black';
  return null;
}

// Parsing is lenient (an unknown character just becomes an empty cell), so the
// authored rows are what get checked: a hand-typed level typo must be loud here.
export function validateLevel(grid, name) {
  const problems = [];
  let starts = 0;
  let goals = 0;

  for (const phase of PHASES) {
    const rows = grid.rows[phase];

    if (rows.length !== grid.h) {
      problems.push(`${name}: ${phase} has ${rows.length} rows, amber has ${grid.h}`);
    }

    for (let row = 0; row < rows.length; row++) {
      const chars = rows[row];

      if (chars.length !== grid.w) {
        problems.push(`${name}: ${phase} row ${row} is ${chars.length} wide, expected ${grid.w}`);
      }

      for (let col = 0; col < chars.length; col++) {
        const ch = chars[col];
        if (!KNOWN_CHARS.has(ch)) {
          problems.push(`${name}: unknown character '${ch}' in ${phase} at row ${row} col ${col}`);
        } else if (ch === LEGEND.START) starts++;
        else if (ch === LEGEND.GOAL) goals++;
      }
    }
  }

  // Each layer is a separate string, so a lone '^' can still land on a cell that
  // the other layer made '#'. Hazards are lethal yet never solid, so flag those.
  for (const i of grid.hazards) {
    const col = i % grid.w;
    const y = Math.floor(i / grid.w);
    const row = grid.h - 1 - y;

    for (const phase of PHASES) {
      if (isSolid(grid, phase, col, y)) {
        problems.push(`${name}: hazard at row ${row} col ${col} is solid in ${phase}`);
      }
    }
  }

  if (starts !== 1) problems.push(`${name}: expected exactly one '${LEGEND.START}', found ${starts}`);
  if (goals !== 1) problems.push(`${name}: expected exactly one '${LEGEND.GOAL}', found ${goals}`);

  return problems;
}
