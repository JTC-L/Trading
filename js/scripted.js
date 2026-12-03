// The scripted simulation engine (replaces the random-flow engine in simulation.js, which is kept but
// deprecated). A session is a ladder of steps; each step is an async script ("beats") that puts prices up,
// asks the user things through the prompt bar, and waits for what they do on the board.
//
// Build plan (README.md, "Simulation"): the lifecycle, the step runner, the prompt bar and the
// user's own actions are here; the building blocks a step is made of are in patterns.js, and the ladder of
// step templates in templates.js. requestStep / crossingStep below are what a step falls back to when no
// template fits the board.

APP.script = {
  token: 0,       // bumped on every start / stop: anything still waiting from an older session is abandoned
  busy: false,    // a step is running: Next step waits for it
  listeners: [],  // waitForUser() callbacks
  prompt: null,   // {resolve} for the prompt bar's open question
  nodes: [],      // what the review will score, one entry per decision (piece 8)
  rewarded: {},   // instrument -> the side an improvement of the user's was rewarded on (see mayRewardImprovement)
  hideChart: false, // the payoff chart is hidden while the user flattens a mistake
  expectTakes: false, // a step is waiting for the user to take prices (hedging, a second chance)
  baseVec: null,  // the position's basis vector when the session started (flat means back to this)
};

// ---- waiting for the user ------------------------------------------------------------------
// Every user action on the board is announced as an event: {type: 'take' | 'order' | 'pull' | 'market', ...}.

function emitUser(evt) { APP.script.listeners.slice().forEach(l => l(evt)); }

// Resolves with the first event that `pred` accepts. A restart abandons it (it simply never resolves).
function waitForUser(pred) {
  const token = APP.script.token;
  return new Promise(resolve => {
    const l = (evt) => {
      if (token !== APP.script.token || !pred(evt)) return;
      APP.script.listeners = APP.script.listeners.filter(x => x !== l);
      resolve(evt);
    };
    APP.script.listeners.push(l);
  });
}

// ---- the prompt bar ------------------------------------------------------------------------
// One line above the board: what's being asked of the user, with buttons and (optionally) a number box.
//   await ask({ text, buttons: [{label, value, primary}], input: {placeholder} }) -> {value, input}
//   say(text, tone) leaves a message up with nothing to answer; clearPrompt() empties the bar.

function promptEl() { return document.getElementById('promptBar'); }

function ask({ text, buttons, input, tone }) {
  const el = promptEl(), token = APP.script.token;
  const btns = (buttons && buttons.length ? buttons : [{ label: 'OK', value: 'ok', primary: true }]);
  el.className = `prompt-${tone || 'ask'}`;
  el.innerHTML = `<span class="prompt-text">${text}</span>`
    + (input ? `<input id="promptInput" type="number" step="any" placeholder="${input.placeholder || ''}" autocomplete="off">` : '')
    + btns.map((b, i) => `<button class="prompt-btn${b.primary ? ' primary' : ''}" data-i="${i}">${b.label}</button>`).join('');
  return new Promise(resolve => {
    const done = (b) => {
      if (token !== APP.script.token) return;
      const inp = document.getElementById('promptInput');
      const val = inp ? inp.value : null;
      if (input && b.needsInput !== false && (val === '' || val == null)) { inp.focus(); return; }
      el.onclick = null;
      APP.script.prompt = null;
      resolve({ value: b.value, input: val });
    };
    APP.script.prompt = { done, primary: btns.find(b => b.primary) || btns[0] };
    el.onclick = (e) => {
      const btn = e.target.closest('.prompt-btn');
      if (btn) done(btns[parseInt(btn.dataset.i, 10)]);
    };
    const inp = document.getElementById('promptInput');
    if (inp) {
      inp.focus();
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); done(APP.script.prompt.primary); } });
    }
  });
}

function say(text, tone) {
  const el = promptEl();
  if (!el) return;
  el.onclick = null;
  el.className = `prompt-${tone || 'info'}`;
  el.innerHTML = `<span class="prompt-text">${text}</span>`;
}

function clearPrompt() {
  const el = promptEl();
  if (!el) return;
  el.onclick = null;
  el.className = 'hidden';
  el.innerHTML = '';
  APP.script.prompt = null;
}

// ---- lifecycle --------------------------------------------------------------------------------

// `seed`: replay that session (blank: the code typed on the config screen, or else a new one).
function startScriptedSession(seed) {
  clearAllTimers();
  APP.script.token += 1;
  if (seed == null) seed = parseSessionCode(APP.config.sessionCode);
  APP.script.seed = seed != null ? seed : newSessionSeed();
  useSeed(APP.script.seed); // seed.js: everything from here on is the same for the same session
  APP.script.listeners = [];
  APP.script.busy = false;
  APP.script.nodes = [];
  APP.script.stepTemplates = {};
  APP.script.rewarded = {};
  APP.script.hideChart = false;
  APP.script.open = null; // edge mode: a position carried after a fill (edge.js: deflection)
  APP.script.quiet = null; // an improvement watched without a prompt (templates.js)
  APP.script.mispricing = null; // an early mispricing on the opening board (scenario.js)
  APP.script.asked = {}; // the step each market was last asked for in (templates.js: recentlyAsked)
  APP.session.engine = 'scripted';
  APP.script.mode = APP.config.sessionType === 'edge' ? 'edge' : 'arb'; // edge.js
  APP.session.stepMode = APP.config.mode === 'steps';
  APP.script.totalSteps = isStepMode() ? APP.config.steps : timedStepCount();
  APP.session.step = 0; APP.session.elapsedSec = 0; // before the market's built: it prices at the session's start
  APP.script.idbSteps = idbStepsFor(APP.script.seed, APP.script.totalSteps); // idb.js: when the broker calls
  initScriptedMarket();
  initCustomers(); // customers.js: who trades in this session, and what they know
  closeTicket();
  buildSkeleton();
  APP.position.legs = [];
  APP.idb.log = [];
  APP.idb.active = null;
  APP.history = [];
  resetReview(); // the deprecated review still listens to addTrade; harmless, and replaced in piece 8
  APP.session.rfqActive = null;
  APP.session.rfqQueue = [];
  APP.session.step = 0;
  APP.session.stepQueue = [];
  APP.session.phase = 'flow';
  APP.session.status = 'running';
  APP.session.startEpoch = Date.now();
  APP.session.elapsedSec = 0;
  APP.session.boardFrozen = false;
  APP.session.lastActivity = Date.now();
  if (APP.config.startWithPosition) generateStartingPosition();
  APP.script.baseVec = positionVector();
  APP.script.expectTakes = false;
  seedOpeningBoard();
  recordOpeningTheos(); // edge.js: the start-of-day values
  recordOpeningShown(); // edge.js: which markets showed at the start (their mids are known)
  seedOpeningMispricing(); // scenario.js: sometimes, one opening market out of line
  APP.script.openSnap = captureBoard('The opening board'); // explain.js: for the feedback report
  renderAll();
  const notes = [];
  if (isEdgeMode()) notes.push('edge mode: every fill needs enough edge for its risk');
  say(`Session <b>${escapeHtml(sessionLabel())}</b>. ${isFutureMode() ? `Options and the future are ×${OPTION_MULTIPLIER}` : `Options are ×${OPTION_MULTIPLIER}, the stock trades in shares (r/c ${fmtSigned(APP.market.rc)})`}. `
    + (isStepMode() ? 'Press <b>Next step</b> (or space) to begin.' : `${totalSteps()} steps in ${APP.config.simLengthMin} minutes: the first is coming in now.`)
    + (notes.length ? ` <span class="prompt-note">(${capFirst(notes.join('; '))}.)</span>` : ''));
  if (!isStepMode()) startScriptedClock();
}

// What the prompt bar says between steps.
function idlePrompt() {
  const last = APP.session.step >= totalSteps();
  if (isStepMode()) return last ? 'That was the last step: press <b>Finish</b> to see how you did.' : 'Press <b>Next step</b> (or space) when you\'re ready.';
  if (last) return 'That was the last step: the session ends when the clock runs out.';
  return `The next step comes in about ${Math.max(0, Math.round(APP.script.nextDue - scriptedClockSec()))} s. You can trade the board meanwhile.`;
}

// ---- timed sessions ---------------------------------------------------------------------------
// Steps arrive on a clock: the first straight away, the rest about every 60 / pace seconds (two minutes at the
// default pace, give or take ten seconds). A step that comes due while the user is still busy with the last one
// waits; the clock doesn't. The session ends when the clock runs out (finishing the step in progress first).
// The story still moves one notch a step.

function stepsPerMinute() { return APP.config.tradesPerMinute / 2; } // the pace slider: 1.0 is 0.5 steps a minute
function timedStepCount() { return Math.max(1, Math.round(APP.config.simLengthMin * stepsPerMinute())); }
function scriptedClockSec() { return (Date.now() - APP.script.clockStart) / 1000; }
function scriptedSessionSec() { return APP.config.simLengthMin * 60; }

function startScriptedClock() {
  APP.script.clockStart = Date.now();
  APP.script.nextDue = APP.script.mispricing ? 20 : 0; // a mispriced opening board gets a moment to be traded
  scriptedClockTick();
}

function scriptedClockTick() {
  if (!running() || isStepMode()) return;
  const t = scriptedClockSec();
  if (!APP.script.busy) {
    if (t >= scriptedSessionSec()) { endScriptedSession(); return; }
    if (APP.session.step < totalSteps() && t >= APP.script.nextDue) {
      const iv = 60 / stepsPerMinute(), jitter = Math.min(10, iv * 0.1);
      APP.script.nextDue = t + iv + APP.util.rand(-jitter, jitter);
      startNextStep();
    } else if (APP.script.prompt == null && /next step comes in/.test(promptEl().textContent)) {
      say(idlePrompt()); // keep the countdown current
    }
  }
  renderClock();
  later(scriptedClockTick, 500);
}

function endScriptedSession() {
  APP.session.status = 'ended';
  APP.script.endedAt = Date.now(); // the feedback report's date and time (report.js)
  APP.script.token += 1;
  useNativeRandom();
  clearAllTimers();
  closeTicket();
  clearPrompt();
  checkBoardArb(); // edge.js
  renderAll();
  showScriptedResults(); // scriptreview.js: the quiz, then the review
  showScreen('simResults');
}

// ---- steps -------------------------------------------------------------------------------------

function scriptedNextBlocked() { return !running() || APP.script.busy; }

function scriptedAdvanceStep() {
  if (scriptedNextBlocked()) {
    if (running()) toast('Finish what this step is asking first.');
    return;
  }
  if (APP.session.step >= totalSteps()) { endScriptedSession(); return; }
  startNextStep();
}

function startNextStep() {
  closeTicket();
  APP.session.step += 1;
  useSeed(stepSeed(APP.script.seed, APP.session.step)); // a step goes the same way, whatever happened before it
  APP.session.elapsedSec = APP.session.step; // the story's paths move one notch a step
  runStep(APP.session.step);
}

async function runStep(n) {
  const token = APP.script.token;
  APP.script.busy = true;
  renderAll();
  try {
    endQuietWatch();      // templates.js: an improvement nobody asked for is only watched until the next step
    checkBoardArb();      // edge.js: an arbitrage left on the board last step, not traded?
    checkOpeningMispricing(); // scenario.js: did the user take the opening board's mispricing before step 1?
    beginStepMarkets();   // the story moves the markets on a notch; last step's one-off orders go
    await processPickoffs(); // ... which may have left an order of the user's mispriced (offscript.js)
    await runLadderStep(n); // templates.js
    await processPickoffs(); // anything mispriced the user put in during the step
    const ib = APP.script.idbSteps.indexOf(n);
    if (ib >= 0) { // idb.js: a broker asks for a quote (next step, if there's nothing to ask about)
      if (await idbCall()) await processPickoffs(); else if (n < totalSteps()) APP.script.idbSteps[ib] = n + 1;
    }
    noteBoardArb();       // edge.js: is there an arbitrage on the board now the step's work is done?
    markStaleChances();   // templates.js: stale markets the user could now take at a profit
  } finally {
    if (token === APP.script.token) {
      APP.script.busy = false;
      say(idlePrompt());
      renderAll();
    }
  }
}

// The fallback step: a customer asks for a market in something nobody is quoting that the screen can price and
// hedge on both sides, near the money if possible.
function requestCandidates() {
  const t = tickSize(), std = APP.market.edge.std, out = [];
  const board = enumerateBoardCells().filter(c => c.kind !== 'stock').map(c => ({ kind: c.kind, idx: c.idx, book: false }));
  const book = APP.config.spreadBookOn ? spreadBookIdentities().map(s => ({ kind: s.kind, idx: s.idx, book: true })) : [];
  board.concat(book).forEach(c => {
    const cell = getCell(c.kind, c.idx, c.book);
    if (!cell || hasCust(cell) || cell.rfqSide || !replVector(c.kind, c.idx) || recentlyAsked(c.kind, c.idx, c.book)) return; // (an old quote of yours is replaced)
    const best = bestFor(c.kind, c.idx, c.book);
    if (best.bid == null || best.ask == null || best.ask - best.bid > scriptedMaxWidth() + 1e-9) return;
    // only a risk reversal is really worth less than nothing: nobody asks for a vertical or a fly you can't bid
    if (best.bid < t - 1e-9 && c.kind !== 'riskReversal' && c.kind !== 'combo') return;
    const cap = Math.min(best.bidCap, best.askCap);
    if (cap < 1) return;
    const want = Math.min(cap, APP.util.choice([std, 2 * std]));
    const size = want >= 10 ? Math.floor(want / 10) * 10 : want;
    out.push(Object.assign(c, { size, weight: (isFocusKind(c.kind, c.idx) ? 3 : 1) * (askedLastStep(c.kind, c.idx, c.book) ? 0.25 : 1) }));
  });
  return out;
}

// In the fallback, every other step is a crossing order: a customer order in X through
// fair value, not an arbitrage on its own, that opens at least MIN_ROOM ticks of room to improve some market Y
// that's quoted on both sides (the "right answer" is improving Y, but anything that legs against X counts).
const MIN_ROOM = 3, MAX_ROOM = 10;
function crossingSetups() {
  const out = [];
  enumerateBoardCells().filter(c => c.kind !== 'stock' && isFocusKind(c.kind, c.idx) && !c.cell.rfqSide).forEach(c => {
    ['bid', 'ask'].forEach(side => {
      const found = findCrossing({ kind: c.kind, idx: c.idx, book: false, side }, 2 * APP.market.edge.std);
      if (found) out.push(found);
    });
  });
  return out;
}

async function crossingStep(n) {
  const setups = crossingSetups();
  if (!setups.length) return false;
  // prefer setups that don't need the most aggressive price (k > 0 leaves room for the nudge)
  const pick = APP.util.choice(setups.filter(s => s.k > 0).length ? setups.filter(s => s.k > 0) : setups);
  const who = customerTaking(pick.x.kind, pick.x.idx, pick.x.side === 'bid' ? 'buy' : 'sell');
  await crossingPattern({ x: pick.x, intended: pick.y, customer: who });
  return true;
}

async function requestStep(n) {
  if (n % 2 === 0 && await crossingStep(n)) return;
  const cands = requestCandidates();
  while (cands.length) {
    const pick = weightedPick(cands);
    cands.splice(cands.indexOf(pick), 1);
    if (pick.book && !ensureSpreadBookSlot(pick.kind, pick.idx)) continue;
    const pc = pickCustomer(pick.kind, pick.idx);
    await standardPattern(Object.assign({}, pick, { custSide: pc.side, customer: pc.id }));
    return;
  }
  logFlow(`Step ${n}: nothing to ask for`, 'gray');
  await ask({ text: `Step ${n}: nobody wants a market right now.`, buttons: [{ label: 'Continue', value: 'ok', primary: true }] });
}

// ---- the user's own actions (the board's Mine / Yours / quote / Pull buttons) ----------------------

// A customer level the user has traded out comes back, same price and same size, if it's one that refreshes.
function refreshLevel(cell, side, lvl) {
  if (!lvl.refresh || lvl.size > 0) return;
  const arr = side === 'buy' ? cell.asks : cell.bids;
  const at = arr.findIndex(l => Math.abs(l.px - lvl.px) < 1e-9);
  if (at >= 0) { arr[at].size = lvl.origSize; return; }
  arr.unshift(custLevel(lvl.px, lvl.origSize));
}

// The user lifts the offer (side 'buy') or hits the bid ('sell') at the best level other participants show.
function scriptedTake(kind, idx, book, side, qty) {
  if (!running()) return { error: 'Session is not running.' };
  const cell = getCell(kind, idx, book);
  if (!cell) return { error: 'No such market.' };
  if (cell.rfqSide) return { error: 'Answer the request in the red box first.' };
  const arr = side === 'buy' ? cell.asks : cell.bids;
  const lvl = arr[0];
  if (!lvl) return { error: 'No live price to take.' };
  if (lvl.size <= 0) return { error: 'That level is your own order.' };
  if (!Number.isInteger(qty) || qty <= 0) return { error: 'Size must be a positive whole number.' };
  const allow = takeAllowed(); // off-script rules (offscript.js)
  if (allow.error) return { error: allow.error };
  const before = positionVector(), pnlBefore = payoffAt(currentSpot());
  const afterStale = lvl.refresh ? staleTake(kind, idx, book, side) : () => null; // templates.js
  const q = Math.min(qty, lvl.size);
  const px = lvl.px;
  lvl.size -= q;
  addTrade(kind, idx, side, q, px, 'take');
  logFlow(`You ${side === 'buy' ? 'bought' : 'sold'} ${q} ${describeInstrument(kind, idx, book)} at ${fmt(px)}`, 'blue', true);
  flashCell(kind, idx, book, 'red');
  if (lvl.size <= 0) {
    if (lvl.refresh) refreshLevel(cell, side, lvl);
    else if (lvl.user <= 0) arr.shift();
    // a customer who just picked off a mistake put the same order back up: trade it out again and it comes
    // back bigger (once)
    if (lvl.comeback) {
      const big = custLevel(px, lvl.origSize * lvl.comeback, false);
      if (lvl.user > 0) { lvl.size = big.size; lvl.origSize = big.size; lvl.comeback = null; } else arr.unshift(big);
    }
  }
  syncCell(cell);
  const stale = afterStale();
  markActivity();
  renderAll();
  const ev = { type: 'take', kind, idx, book: !!book, side, qty: q, px, stale };
  emitUser(ev);
  if (allow.offScript) offScriptTake(ev, before, pnlBefore, lvl);
  return { ok: true, qty: q };
}

// The single-price view's Yours / Mine: take everything at the best price.
function scriptedTakeAll(kind, idx, book, side) {
  const cell = getCell(kind, idx, book);
  const lvl = cell && (side === 'buy' ? cell.asks : cell.bids)[0];
  if (!lvl || lvl.size <= 0) return;
  const r = scriptedTake(kind, idx, book, side, lvl.size);
  if (r.error) toast(r.error);
}

// An order of the user's own. Off-script orders are never rewarded with a trade, but a mispriced one is picked off.
function scriptedPlaceOrder(kind, idx, book, side, px, size) {
  if (APP.session.boardFrozen) return { error: "You're on the phone to the broker: give them your price in the IDB panel first." }; // idb.js
  const r = restUserOrder(kind, idx, book, side, px, size);
  if (r.error) return r;
  renderAll();
  emitUser({ type: 'order', kind, idx, book: !!book, side, px: r.px, size });
  checkOrderBetweenSteps(); // a mispriced order gets picked off (offscript.js)
  return { ok: true };
}

function scriptedPull(kind, idx, book, side, px) {
  pullUserMarkets(kind, idx, book, side, px);
  emitUser({ type: 'pull', kind, idx, book: !!book, side, px });
}

// The Pull button under a top-of-book cell: the user's orders you can see there.
function scriptedHandlePull(kind, idx, book) {
  if (!running()) return;
  const cell = getCell(kind, idx, book);
  if (!cell) return;
  ['bid', 'ask'].forEach(s => {
    const lvl = (s === 'bid' ? cell.bids : cell.asks).find(l => l.user > 0);
    if (lvl) scriptedPull(kind, idx, book, s, lvl.px);
  });
}
