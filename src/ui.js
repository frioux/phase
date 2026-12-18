// The DOM half of PHASE: the HUD, the level card, the key hint and the toggle's
// vignette pulse. Plain DOM, no framework, and only two colours plus black and
// white alpha.
//
// Every widget is authored in index.html and merely driven from here, so nothing
// this module does allocates or rebuilds nodes during a frame. All text sits in
// the top band or along the bottom edge: the middle of the screen is the play
// area, and a HUD that drifts into it hides the thing the game is about.

// How long a level card stays up. Long enough to read a name and one line,
// short enough that it never feels like a gate.
const CARD_SECONDS = 1.1;
const CARD_MS = CARD_SECONDS * 1000;

const PHASES = ["amber", "black"];

export function createUI() {
  const levelNum = element("hud-level-num");
  const levelName = element("hud-level-name");
  const levelTime = element("hud-level-time");
  const runTime = element("hud-run-time");
  const deaths = element("hud-deaths");
  const hintEl = element("hud-hint");
  const flashEl = element("hud-flash");
  const card = element("card");
  const cardTitle = element("card-title");
  const cardSub = element("card-sub");

  const phaseItems = new Map();
  for (const phase of PHASES) {
    const item = document.querySelector(`.hud-phase-item[data-phase="${phase}"]`);
    if (!item) throw new Error(`createUI: index.html has no .hud-phase-item for '${phase}'`);
    phaseItems.set(phase, item);
  }

  let cardTimer = null;

  function setLevel(number, name) {
    setText(levelNum, String(number).padStart(2, "0"));
    setText(levelName, name ?? "");
  }

  function setTimers(level, run) {
    setText(levelTime, formatClock(level));
    setText(runTime, formatClock(run));
  }

  // The solid layer is bright and the ghosted one is the same amber dimmed: a
  // phase readout must never need a colour of its own.
  function setPhase(phase) {
    if (!PHASES.includes(phase)) {
      throw new TypeError(`setPhase: expected 'amber' or 'black', got ${phase}`);
    }
    for (const [name, item] of phaseItems) {
      item.classList.toggle("is-solid", name === phase);
    }
  }

  // A key prompt for a level that introduces a button. An empty or missing text
  // clears it: the caller owns how long a hint stays up.
  function hint(text) {
    if (typeof text === "string" && text.length > 0) {
      setText(hintEl, text);
      hintEl.classList.add("is-visible");
      return;
    }
    hintEl.classList.remove("is-visible");
  }

  function showCard(title, sub) {
    setText(cardTitle, title ?? "");
    setText(cardSub, sub ?? "");
    card.classList.add("is-visible");
    clearTimeout(cardTimer);
    cardTimer = setTimeout(hideCard, CARD_MS);
  }

  function hideCard() {
    clearTimeout(cardTimer);
    cardTimer = null;
    card.classList.remove("is-visible");
  }

  // Restarting the animation is what makes a fast toggle spam pulse instead of
  // firing once: removing the class, reading layout so the removal commits, then
  // adding it back restarts the same keyframes.
  function flash() {
    flashEl.classList.remove("is-firing");
    void flashEl.offsetWidth;
    flashEl.classList.add("is-firing");
  }

  function setDeaths(count) {
    setText(deaths, String(count));
  }

  return {
    setLevel,
    setTimers,
    setPhase,
    hint,
    showCard,
    hideCard,
    flash,
    setDeaths,
  };
}

// Minutes and hundredths, always seven characters, so the clocks line up as a
// column and a digit never shifts anything around it.
function formatClock(seconds) {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 100) / 100 : 0;
  const minutes = Math.floor(total / 60);
  const rest = total - minutes * 60;
  return `${minutes}:${rest.toFixed(2).padStart(5, "0")}`;
}

// Assigning the same string every frame would invalidate style for nothing, and
// the clocks only change on a hundredth of a second.
function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function element(id) {
  const node = document.getElementById(id);
  if (!node) throw new Error(`createUI: index.html is missing #${id}`);
  return node;
}
