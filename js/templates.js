// Step templates: the ladder a scripted session climbs (README.md, "Simulation"). Each template
// puts up the markets its puzzle needs — around fair value, so the screen never holds an arbitrage it didn't
// mean to — and then runs the patterns in patterns.js. The answer is whatever the solver says the screen allows,
// so prices are built backwards from the puzzle rather than hand-picked.
//
//   1 parity1  — a put (or call) from the other option at the strike and the future: 1:1
//   2 parity2  — a put (or call) from the straddle and the future: 2:1, so twice the size; then a customer order
//                through fair in it (improve the straddle to leg against it), then the customer takes the user's
//                other side and the straddle comes back worse
//   3 box      — a customer's wide market in a put, then their bid through fair: improve the next put up and
//                leg through the call spread (a box); then a market in the put spread
//   4 multiLeg — a strangle or risk reversal priced through other legs (no hints) — or, without the spread
//                book, an option priced from the next strike's option and the vertical between them
//   5 fly      — a butterfly, then a customer order through fair in it to leg against
//
// A template that the board can't support (too few strikes, no spreads...) says so before doing anything, and
// the step falls back to an easier one.

const LADDER = ['parity1', 'parity2', 'box', 'multiLeg', 'fly'];

// Which rung a step is on. Up to 10 steps the ladder is spread over all of them (10 steps climbs at half the
// worked example's pace); longer sessions climb at half pace and start again every 10 steps, with new markets.
// (`len`: how many rungs: 5 in arbitrage mode, so a block of 10 steps; 6 in edge mode, a block of 12.)
function ladderPos(step, total, len) {
  len = len || LADDER.length;
  const block = 2 * len;
  if (total <= block) return { index: Math.min(len - 1, Math.floor((step - 1) * len / total)), reset: false };
  const within = (step - 1) % block;
  return { index: Math.min(len - 1, Math.floor(within / 2)), reset: within === 0 && step > 1 };
}

async function runLadderStep(n) {
  const ladder = isEdgeMode() ? EDGE_LADDER : LADDER, temps = isEdgeMode() ? EDGE_TEMPLATES : TEMPLATES; // edgeladder.js
  const { index, reset } = ladderPos(n, totalSteps(), ladder.length);
  if (reset) addResetBatch();
  for (let i = index; i >= 0; i--) {
    if (await temps[ladder[i]]()) { APP.script.lastTemplate = ladder[i]; APP.script.stepTemplates[n] = ladder[i]; return; }
  }
  APP.script.lastTemplate = 'request';
  APP.script.stepTemplates[n] = 'request';
  await requestStep(n); // nothing on the ladder fits this board: a plain request
}

// ---- the board between steps --------------------------------------------------------------

const hasCust = (cell) => cell.bids.some(l => l.size > 0) || cell.asks.some(l => l.size > 0);
// A market a template can use for a request or a crossing order: nobody else is quoting it. (An old quote of the
// user's may be sitting there — a new request replaces it, as it would if a customer asked again.)
// Nor one the user was asked for in each of the last two steps (answers of 2026-12-01: twice in a row is fine, three
// times isn't; follow-ups within a step are the same line of questioning). askedLastStep: asked for in the previous
// step, so the templates try something else first, for variety.
const askedSteps = (kind, idx, book) => (APP.script.asked || {})[rewardKey(kind, idx, book)] || [];
function recentlyAsked(kind, idx, book) {
  const s = askedSteps(kind, idx, book), n = APP.session.step;
  return s.includes(n - 1) && s.includes(n - 2);
}
const askedLastStep = (kind, idx, book) => askedSteps(kind, idx, book).includes(APP.session.step - 1);
const isEmptyCell = (kind, idx, book) => { const c = getCell(kind, idx, book); return !!c && !hasCust(c) && !c.rfqSide && !recentlyAsked(kind, idx, book); };
const stdLots = () => APP.market.edge.std;
const niceLots = (x) => x >= 10 ? Math.floor(x / 10) * 10 : Math.max(1, Math.floor(x));

// An ordinary customer market around fair value (it refreshes when traded out). Leaves any of the user's orders
// in the cell where they are, and doesn't put up a side the user's order is already through.
function addAmbient(kind, idx, book, lots) {
  if (!roomToShow(kind, idx, book)) return false; // at most 2 verticals, 2 straddles, 1 other structure (scenario.js)
  if (nearlyWorthless(kind, idx)) return false; // nobody makes a market in an option worth less than a tick or two
  if (book && !ensureSpreadBookSlot(kind, idx)) return false;
  const cell = getCell(kind, idx, book);
  const q = kind === 'stock' ? { bid: tickDown(currentSpot()), ask: tickUp(currentSpot()) } : quoteAroundFair(kind, idx, lots);
  const cap = storeCap(kind, book);
  [['bid', q.bid], ['ask', q.ask]].forEach(([side, px]) => {
    if (px == null || wouldCross(cell, side, px)) return;
    insertLevel(cell, side, px, lots, 'cust', cap);
    const l = (side === 'bid' ? cell.bids : cell.asks).find(x => Math.abs(x.px - px) < 1e-9);
    if (l) { l.refresh = true; l.origSize = l.size; }
  });
  syncCell(cell);
  return true;
}

// One-off customer orders (a crossing order, a re-posted mistake, a second chance) belong to their step.
function clearOneOffs() {
  allCells().forEach(({ cell }) => {
    ['bids', 'asks'].forEach(k => {
      cell[k].forEach(l => { if (!l.refresh) l.size = 0; });
      cell[k] = cell[k].filter(l => l.size > 0 || l.user > 0);
    });
    syncCell(cell);
  });
}

// Prices drift with the story: a market that no longer brackets fair value is moved back around it (same size), or
// left stale for a while for the user to pick off.
const STALE_STEPS = 3; // the longest a market stays stale before it's moved back around fair
function recenterAmbient() {
  allCells().forEach(({ kind, idx, cell, book }) => {
    const amb = (arr) => arr.filter(l => l.size > 0 && l.refresh);
    const bids = amb(cell.bids), asks = amb(cell.asks);
    if (!bids.length && !asks.length) return;
    const fair = kind === 'stock' ? currentSpot() : fairMid(kind, idx);
    if (bids.every(l => l.px < fair - 1e-9) && asks.every(l => l.px > fair + 1e-9)) { cell.staleSince = null; return; }
    // some markets stay stale for a while, for the user to pick off (answers of 2026-12-02): about half the time, for
    // up to STALE_STEPS steps, then they're moved back (the delta-1 always keeps up)
    const step = APP.session.step;
    if (kind === 'stock') { recenterCell(kind, idx, book); return; } // (the delta-1 is never stale)
    if (cell.staleSince == null) cell.staleSince = step;
    if (step - cell.staleSince < STALE_STEPS && Math.random() < 0.5) return;
    recenterCell(kind, idx, book, true);
  });
}

// Moves one market back around fair value (same size), and says so, so the history matches the board ("Forever",
// 2026-12-02: a bid logged at 9.35 showed 9.30). `missed`: a stale market the user could have taken and didn't is
// noted for the review (answers of 2026-12-02: mentioned, not scored).
function recenterCell(kind, idx, book, missed) {
  if (missed) noteMissedStale(kind, idx, book);
  const cell = getCell(kind, idx, book), amb = (arr) => arr.filter(l => l.size > 0 && l.refresh);
  const bids = amb(cell.bids), asks = amb(cell.asks);
  cell.staleSince = null; cell.staleChance = false;
  if (!bids.length && !asks.length) return;
  const lots = Math.max(...bids.concat(asks).map(l => l.origSize || l.size));
  const was = `${bids[0] ? fmt(bids[0].px) : '-'} / ${asks[0] ? fmt(asks[0].px) : '-'}`;
  ['bids', 'asks'].forEach(k => { cell[k].forEach(l => { if (l.refresh) l.size = 0; }); cell[k] = cell[k].filter(l => l.size > 0 || l.user > 0); });
  addAmbient(kind, idx, book, lots);
  const b = amb(cell.bids)[0], a = amb(cell.asks)[0], now = `${b ? fmt(b.px) : '-'} / ${a ? fmt(a.px) : '-'}`;
  if (now !== was) logFlow(`The ${describeInstrument(kind, idx, book)} market moves to ${now} (was ${was})`, 'green');
}

function noteMissedStale(kind, idx, book) {
  const o = staleOpportunity(kind, idx, book);
  // only a chance counts: one showing between steps (when takes are allowed) that could then have been taken and
  // flattened at a profit (markStaleChances); one moved back before the step's done never was
  const cell = getCell(kind, idx, book), l = (o && o.side === 'sell' ? cell.bids : cell.asks).find(x => x.size > 0 && x.refresh);
  if (!o || !l || !cell.staleChance) return;
  APP.script.nodes.push({ step: o.since, type: 'missedStale', desc: describeInstrument(kind, idx, book), side: o.side, px: l.px, edge: o.edge });
}

// Whether taking a stale market now could be flattened at a profit against the rest of the screen.
function staleProfitable(kind, idx, book) {
  const o = staleOpportunity(kind, idx, book);
  if (!o) return false;
  const cell = getCell(kind, idx, book), l = (o.side === 'sell' ? cell.bids : cell.asks).find(x => x.size > 0 && x.refresh);
  const im = impliedMarket(kind, idx, book, screenQuotes());
  return !!l && (o.side === 'sell' ? im.ask != null && l.px > im.ask + 1e-9 : im.bid != null && l.px < im.bid - 1e-9);
}

// The end of a step, when the user can take prices: each stale market that could be taken at a profit now is a chance
// (missed if it's moved back before they take it).
function markStaleChances() {
  allCells().forEach(c => {
    if (!c.cell || c.cell.staleSince == null || !staleProfitable(c.kind, c.idx, c.book)) return;
    if (!c.cell.staleChance) c.cell.staleChanceStep = APP.session.step; // (the first chance)
    c.cell.staleChance = true;
  });
}

// A stale market's opportunity: what taking it does ('sell' into a bid above fair, 'buy' an offer below it) and the
// edge per lot against fair, or null.
function staleOpportunity(kind, idx, book) {
  const cell = getCell(kind, idx, book);
  if (!cell || cell.staleSince == null) return null;
  const fair = fairMid(kind, idx);
  const b = cell.bids.find(l => l.size > 0 && l.refresh), a = cell.asks.find(l => l.size > 0 && l.refresh);
  const sell = b && b.px > fair + 1e-9 ? b.px - fair : 0, buy = a && a.px < fair - 1e-9 ? fair - a.px : 0;
  if (!sell && !buy) return null;
  return sell >= buy ? { side: 'sell', edge: sell, since: cell.staleSince } : { side: 'buy', edge: buy, since: cell.staleSince };
}

// The user takes a stale market (answers of 2026-12-02): it and every other stale market correct straight away. What
// they took is scored on whether it was the best opportunity showing (the most edge a lot, of the stale markets that
// could be taken at a profit) and whether they took it at the first chance (the step it went stale, or the first step
// it could be taken at a profit). Called before the take; returns a function to call after it, giving {edge, best,
// isBest, sameStep} (or null if it wasn't a stale opportunity).
function staleTake(kind, idx, book, side) {
  const o = staleOpportunity(kind, idx, book);
  if (!o || o.side !== side) return () => null;
  const opps = allCells().filter(c => c.cell && staleProfitable(c.kind, c.idx, c.book)).map(c => staleOpportunity(c.kind, c.idx, c.book));
  const best = Math.max(o.edge, ...opps.map(x => x.edge));
  const cell = getCell(kind, idx, book), first = cell.staleChance ? cell.staleChanceStep : o.since;
  const res = { edge: o.edge, best, isBest: o.edge >= best - 1e-9, sameStep: first === APP.session.step };
  return () => {
    allCells().forEach(c => { if (c.cell && c.cell.staleSince != null) recenterCell(c.kind, c.idx, c.book); });
    return res;
  };
}

// Before a market is asked for: if it's stale itself it's pulled; stale markets in its best hedge either side move back
// (so it can be priced off current markets); and if the screen still implies it crossed (no price would be right), a
// customer's one-off order in the way is pulled (arbitrage mode). Stale markets elsewhere stay, to be picked off.
function uncrossForRequest(kind, idx, book) {
  // the market asked for is itself stale: say so, and pull it (answers of 2026-12-02)
  const own = getCell(kind, idx, book);
  if (own && own.staleSince != null) {
    noteMissedStale(kind, idx, book);
    ['bids', 'asks'].forEach(k => { own[k].forEach(l => { if (l.refresh) l.size = 0; }); own[k] = own[k].filter(l => l.size > 0 || l.user > 0); });
    own.staleSince = null; own.staleChance = false;
    syncCell(own);
    logFlow(`The ${describeInstrument(kind, idx, book)} market was stale: it's been pulled`, 'green');
  }
  for (let g = 0; g < 20; g++) {
    const im = impliedMarket(kind, idx, book, screenQuotes());
    // the best hedge either side must be made of current markets, so a good market can be worked out (answers of
    // 2026-12-02): stale ones in it move back; stale markets elsewhere stay, to be picked off
    const stale = (im.bidLegs || []).concat(im.askLegs || []).filter(l => { const c = getCell(l.kind, l.idx, l.book); return c && c.staleSince != null; });
    if (stale.length) { stale.forEach(l => recenterCell(l.kind, l.idx, l.book, true)); continue; }
    if (im.bid == null || im.ask == null || im.bid < im.ask - 1e-9) return;
    // arbitrage mode: a customer's one-off order through fair (a picked-off order put back up, say): the customer
    // pulls it. (Edge mode prices through such orders on purpose: theo-crossing routes.)
    const oneOff = !isEdgeMode() && (im.bidLegs || []).concat(im.askLegs || []).find(l => {
      const c = getCell(l.kind, l.idx, l.book), lv = c && (l.side === 'buy' ? c.asks : c.bids).find(x => x.size > 0);
      return lv && !lv.refresh;
    });
    if (oneOff) {
      const c = getCell(oneOff.kind, oneOff.idx, oneOff.book), k = oneOff.side === 'buy' ? 'asks' : 'bids';
      c[k].forEach(x => { if (!x.refresh) x.size = 0; });
      c[k] = c[k].filter(x => x.size > 0 || x.user > 0);
      syncCell(c);
      logFlow(`The customer pulls their ${describeInstrument(oneOff.kind, oneOff.idx, oneOff.book)} ${oneOff.side === 'buy' ? 'offer' : 'bid'}`, 'green');
      continue;
    }
    const any = allCells().find(c => c.cell && c.cell.staleSince != null);
    if (!any) return;
    recenterCell(any.kind, any.idx, any.book, true);
  }
}

// The start of every step: last step's one-off orders go, and the story moves the markets on a notch.
function beginStepMarkets() {
  clearOneOffs();
  recenterAmbient();
  renderAll();
}

// Every 10 steps in a long session the ladder starts again: the customers pull their old option markets near the
// money (they can cancel their own orders) and a batch of new markets goes up, which the next rungs build on.
function addResetBatch() {
  allCells().forEach(({ kind, idx, cell }) => {
    if (!['call', 'put', 'straddle'].includes(kind) || !APP.market.focus.includes(idx)) return;
    ['bids', 'asks'].forEach(k => { cell[k].forEach(l => { l.size = 0; }); cell[k] = cell[k].filter(l => l.user > 0); });
    syncCell(cell);
  });
  const cells = enumerateBoardCells().filter(c => c.kind !== 'stock' && isEmptyCell(c.kind, c.idx, false) && !(isFocusKind(c.kind, c.idx) && ['call', 'put'].includes(c.kind)));
  cells.sort(() => Math.random() - 0.5).slice(0, 4).forEach(c => addAmbient(c.kind, c.idx, false, stdLots()));
  logFlow('The customers have pulled their old markets near the money; new markets have gone up', 'green');
  renderAll();
}

// A market the user can be asked for: the best market exists on both sides, isn't too wide, and is
// hedgeable in at least a lot. Returns the size to ask for (up to `want`), or 0.
function askableSize(kind, idx, book, want) {
  const b = bestFor(kind, idx, book);
  if (b.bid == null || b.ask == null || b.ask - b.bid > scriptedMaxWidth() + 1e-9) return 0;
  if (b.bid < tickSize() - 1e-9 && kind !== 'riskReversal' && kind !== 'combo') return 0;
  // a round number that both sides' hedges can do in whole lots
  const g = lcmOf(hedgeGranularity(b.bidLegs), hedgeGranularity(b.askLegs));
  const most = Math.floor(Math.min(want, b.bidCap, b.askCap) / g) * g;
  const round = lcmOf(g, 10);
  return most >= round ? Math.floor(most / round) * round : most;
}
function lcmOf(a, b) { const gcd = (x, y) => y ? gcd(y, x % y) : x; return a * b / gcd(a, b); }

// Strikes nearest the money first (ties in random order).
function strikesByMoney() {
  const F = currentSpot();
  return APP.market.strikes.map((K, i) => ({ i, d: Math.abs(K - F) + Math.random() * 1e-6 })).sort((a, b) => a.d - b.d).map(x => x.i);
}
const otherType = (type) => type === 'put' ? 'call' : 'put';
// With a stock, straddles live in the spread book; everything else a template uses is on the board.
const bookOf = (kind) => kind === 'straddle' && !isFutureMode();

// A market in a wider vertical in the spread book (answers of 2026-12-01: "ask for other verticals in the spread
// book, maybe with more strikes between"; never there at the start of a session): two or more strikes wide, one leg
// near the money. Each end is priced by an option (or its parity partner) at the strike; if nothing shows there, an
// ordinary market goes up in the option. `request(kind, idx, size)` asks for it (arbitrage: the standard pattern;
// edge: edgeRequest). Returns whether a request was made.
async function wideVerticalRequest(request) {
  const N = APP.market.strikes.length;
  if (!APP.config.spreadBookOn || N < 3) return false;
  const near = strikesByMoney().slice(0, 2);
  // a structure type at random (answers of 2026-12-02: an even mix, not only verticals), then one of that type near
  // the money; each strike it uses is priced by an option there (an ordinary market goes up if nothing shows)
  const types = {
    vertical: [], strangle: [], riskReversal: [], butterfly: [],
  };
  for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) {
    if (!near.includes(i) && !near.includes(j)) continue;
    if (j >= i + 2) ['callSpreadWide', 'putSpreadWide'].forEach(kind => types.vertical.push({ kind, idx: encodePair(i, j), ks: [i, j], type: kind === 'callSpreadWide' ? 'call' : 'put' }));
    types.strangle.push({ kind: 'strangle', idx: encodePair(i, j), ks: [i, j], type: 'call' });
    types.riskReversal.push({ kind: 'riskReversal', idx: encodePair(i, j), ks: [i, j], type: 'call' });
    for (let k = j + 1; k < N; k++) if (k - j === j - i) types.butterfly.push({ kind: 'butterfly', idx: encodeTriple(i, j, k), ks: [i, j, k], type: 'call' });
  }
  const order = Object.keys(types).sort(() => Math.random() - 0.5);
  for (const ty of order) {
    for (const o of types[ty].filter(x => isEmptyCell(x.kind, x.idx, true)).sort(() => Math.random() - 0.5)) {
      if (!ensureSpreadBookSlot(o.kind, o.idx)) continue;
      const snap = snapshotBoard();
      o.ks.forEach(k => {
        const shows = ['call', 'put'].some(t => hasCust(getCell(t, k, false))) || (isFutureMode() && hasCust(getCell('straddle', k, false)));
        if (!shows && isEmptyCell(o.type, k, false)) addAmbient(o.type, k, false, stdLots());
      });
      renderAll();
      if (await request(o.kind, o.idx)) return true;
      restoreBoard(snap);
    }
  }
  return false;
}
const xSideFor = (custSide) => custSide === 'buy' ? 'bid' : 'ask'; // where a customer's order sits

// Whether the user already has an order on that side of a market (a new one would have to go behind it).
function userSideBusy(y) {
  const c = getCell(y.kind, y.idx, y.book);
  return !!c && (y.side === 'bid' ? c.bids : c.asks).some(l => l.user > 0);
}

// ---- finding a crossing order ------------------------------------------------------------------
// A customer order in X through fair value, not an arbitrage on its own, that opens MIN_ROOM to MAX_ROOM ticks
// of room to improve some market Y (`ys`: the ones to try, {kind, idx, book, side}; default every two-sided
// customer market, either side). Returns {x, y, room, k} or null — preferring prices that leave room to nudge.
function findCrossing(x0, size, ys) {
  if (!roomToShow(x0.kind, x0.idx, x0.book)) return null; // a customer's order counts towards the caps (scenario.js)
  const t = tickSize(), quotes = screenQuotes();
  const lim = crossingLimit(x0);
  const fair = fairMid(x0.kind, x0.idx);
  if (lim == null || !pxBetter(x0.side, lim, fair)) return null;
  const yList = (ys || quotes.filter(q => q.kind !== 'stock' && q.bid != null && q.ask != null && !sameInstrument(q, x0))
    .reduce((a, q) => a.concat([{ kind: q.kind, idx: q.idx, book: q.book, side: 'bid' }, { kind: q.kind, idx: q.idx, book: q.book, side: 'ask' }]), []))
    .filter(y => mayRewardImprovement(y.kind, y.idx, y.book, y.side)) // never a puzzle the guard won't pay out on
    .filter(y => !userSideBusy(y)); // nor where an old order of the user's is in the way
  const found = [];
  for (let k = 0; k < 6; k++) {
    const px = APP.util.rt(lim - sideSign(x0.side) * k * t);
    if (!pxBetter(x0.side, px, fair)) break;
    if (x0.side === 'bid' && px < t - 1e-9 && !canBeNegative(x0.kind)) break;
    if (x0.side === 'ask' && px < t - 1e-9 && !canBeNegative(x0.kind)) break;
    const mine = quotes.find(q => sameInstrument(q, x0));
    const xq = Object.assign({ kind: x0.kind, idx: x0.idx, book: !!x0.book, bid: null, ask: null, bidSize: 0, askSize: 0 }, mine || {});
    if (x0.side === 'bid') { xq.bid = px; xq.bidSize = size; } else { xq.ask = px; xq.askSize = size; }
    const q2 = quotes.filter(q => !sameInstrument(q, x0)).concat([xq]);
    yList.forEach(y => {
      if (sameInstrument(y, x0)) return;
      const band = improvementBand(y.kind, y.idx, y.book, y.side, x0, q2);
      if (!band || band.cur == null) return;
      const room = Math.round(Math.abs(band.limit - band.cur) / t);
      if (room >= MIN_ROOM && room <= MAX_ROOM) found.push({ x: Object.assign({}, x0, { px, size }), y, room, k });
    });
  }
  if (!found.length) return null;
  const roomy = found.filter(f => f.k > 0);
  return APP.util.choice(roomy.length ? roomy : found);
}

async function runCrossing(setup, customer) {
  return crossingPattern({ x: setup.x, intended: setup.y, customer });
}

// ---- the templates ---------------------------------------------------------------------------

const TEMPLATES = {
  // 1. The other option at the strike plus the future: 1:1.
  async parity1() {
    const opts = [];
    const pairs = [['put', 'call'], ['call', 'put']].concat(mainOptionKinds().includes('ps') ? [['ps', 'call'], ['bw', 'put'], ['call', 'ps'], ['put', 'bw']] : []);
    strikesByMoney().forEach(k => pairs.forEach(([type, other]) => {
      if (!isEmptyCell(type, k, false)) return;
      opts.push({ type, other, k });
    }));
    for (const o of opts.sort(() => Math.random() - 0.5)) {
      const snap = snapshotBoard();
      if (!hasCust(getCell(o.other, o.k, false))) addAmbient(o.other, o.k, false, stdLots());
      const size = askableSize(o.type, o.k, false, stdLots());
      if (!size) { restoreBoard(snap); continue; }
      renderAll();
      const pc = pickCustomer(o.type, o.k);
      await standardPattern({ kind: o.type, idx: o.k, book: false, size, custSide: pc.side, customer: pc.id });
      return true;
    }
    return false;
  },

  // 2. The straddle plus the future: 2:1. The customer then posts an order through fair in the same option
  //    instead of trading; improving the straddle legs against it. Then they take the user's other side and
  //    rest an order there, the user flattens, and the straddle comes back worse.
  async parity2() {
    const opts = [];
    strikesByMoney().forEach(k => ['put', 'call'].forEach(type => {
      if (!isEmptyCell(type, k, false) || hasCust(getCell(otherType(type), k, false))) return; // 1:1 would be easier
      opts.push({ type, k });
    }));
    for (const o of opts.sort(() => Math.random() - 0.5)) {
      const snap = snapshotBoard();
      const stLots = APP.util.choice([1, 2]) * stdLots();
      if (!hasCust(getCell('straddle', o.k, bookOf('straddle')))) addAmbient('straddle', o.k, bookOf('straddle'), stLots);
      const size = askableSize(o.type, o.k, false, 2 * stLots);
      if (!size) { restoreBoard(snap); continue; }
      renderAll();
      const pc = pickCustomer(o.type, o.k), custSide = pc.side;
      const req = await standardPattern({ kind: o.type, idx: o.k, book: false, size, custSide, customer: pc.id, onPerfect: 'none' });
      const x0 = { kind: o.type, idx: o.k, book: false, side: xSideFor(custSide) };
      const setup = findCrossing(x0, size, [{ kind: 'straddle', idx: o.k, book: bookOf('straddle'), side: x0.side }]) || findCrossing(x0, size);
      if (setup) await runCrossing(setup, pc.id);
      await takeUsersOtherSide(o.type, o.k, custSide, size, req, pc.id);
      return true;
    }
    return false;
  },

  // 3. A customer's wide market in one option, then their order through fair in it: improve the neighbouring
  //    option on the same side and leg through the vertical of the other type — a box. Then a market in the
  //    vertical of the same type.
  async box() {
    const N = APP.market.strikes.length;
    if (!APP.config.spreadsOn || N < 2) return false;
    const opts = [];
    for (let i = 0; i < N - 1; i++) {
      if (!APP.market.focus.includes(i) && !APP.market.focus.includes(i + 1)) continue;
      ['put', 'call'].forEach(type => {
        const r = type === 'put'
          ? { x: ['put', i], y: ['put', i + 1], v: ['callSpread', i], t: ['putSpread', i] }
          : { x: ['call', i + 1], y: ['call', i], v: ['putSpread', i], t: ['callSpread', i] };
        if (!isEmptyCell(r.x[0], r.x[1], false) || !isEmptyCell(r.t[0], r.t[1], false)) return;
        opts.push(r);
      });
    }
    for (const r of opts.sort(() => Math.random() - 0.5)) {
      const snap = snapshotBoard();
      [r.y, r.v].forEach(([kd, ix]) => { if (!hasCust(getCell(kd, ix, bookOf(kd)))) addAmbient(kd, ix, bookOf(kd), stdLots()); });
      // the customer's own market in X: wider than anyone would trade on
      const [xk, xi] = r.x;
      const q = quoteAroundFair(xk, xi, stdLots()), t = tickSize();
      const extra = Math.max(2 * t, (q.ask - q.bid));
      const wide = { bid: APP.util.rt(Math.max(q.bid - extra, t)), ask: APP.util.rt(q.ask + extra) };
      postCustomerOrder({ kind: xk, idx: xi, book: false, side: 'bid', px: wide.bid, size: stdLots() });
      postCustomerOrder({ kind: xk, idx: xi, book: false, side: 'ask', px: wide.ask, size: stdLots() });
      const pc = pickCustomer(xk, xi);
      const x0 = { kind: xk, idx: xi, book: false, side: xSideFor(pc.side) };
      const setup = findCrossing(x0, stdLots(), [{ kind: r.y[0], idx: r.y[1], book: false, side: x0.side }]) || findCrossing(x0, stdLots());
      if (!setup) { restoreBoard(snap); continue; }
      await runCrossing(setup, pc.id);
      const size = askableSize(r.t[0], r.t[1], false, stdLots());
      const pt = pickCustomer(r.t[0], r.t[1]);
      if (size) await standardPattern({ kind: r.t[0], idx: r.t[1], book: false, size, custSide: pt.side, customer: pt.id });
      return true;
    }
    return false;
  },

  // 4. A strangle or risk reversal priced through other legs, no hints. Without the spread book: an option
  //    priced from the next strike's option and the vertical between them.
  async multiLeg() {
    const N = APP.market.strikes.length, s = APP.market.strikes, F = currentSpot();
    if (N < 2) return false;
    if (Math.random() < 0.4 && await wideVerticalRequest(async (kind, idx) => {
      const size = askableSize(kind, idx, true, stdLots());
      if (!size) return false;
      const pc = pickCustomer(kind, idx);
      await standardPattern({ kind, idx, book: true, size, custSide: pc.side, customer: pc.id });
      return true;
    })) return true;
    if (APP.config.spreadBookOn) {
      const opts = [];
      for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) {
        if (s[i] > F + APP.market.incr || s[j] < F - APP.market.incr) continue; // around the money
        ['strangle', 'riskReversal'].forEach(kind => { if (isEmptyCell(kind, encodePair(i, j), true)) opts.push({ kind, i, j }); });
      }
      if (!isFutureMode()) for (let i = 0; i < N; i++) if (APP.market.focus.includes(i) && isEmptyCell('combo', i, true)) opts.push({ kind: 'combo', i, j: i });
      for (const o of opts.sort(() => Math.random() - 0.5)) {
        const idx = o.kind === 'combo' ? o.i : encodePair(o.i, o.j);
        if (!ensureSpreadBookSlot(o.kind, idx)) continue;
        const snap = snapshotBoard();
        // price the put at i and the call at j through something other than themselves
        const routes = [
          [['call', o.i], ['straddle', o.i]],
          [['put', o.j], ['straddle', o.j]].concat(o.j > 0 && APP.config.spreadsOn ? [['callSpread', o.j - 1]] : []),
        ];
        routes.forEach(rs => {
          const usable = rs.filter(([kd]) => !bookOf(kd)); // (the spread book's two slots are for the request)
          if (!usable.length) return;
          const [kd, ix] = APP.util.choice(usable);
          if (!hasCust(getCell(kd, ix, bookOf(kd)))) addAmbient(kd, ix, bookOf(kd), stdLots());
        });
        if (o.j > 0 && APP.config.spreadsOn && !hasCust(getCell('call', o.j - 1, false)) && !hasCust(getCell('put', o.j - 1, false)) && !hasCust(getCell('straddle', o.j - 1, false))) {
          if (isEmptyCell('call', o.j - 1, false)) addAmbient('call', o.j - 1, false, stdLots());
        }
        const size = askableSize(o.kind, idx, true, stdLots());
        if (!size) { restoreBoard(snap); continue; }
        renderAll();
        const pc = pickCustomer(o.kind, idx);
        await standardPattern({ kind: o.kind, idx, book: true, size, custSide: pc.side, customer: pc.id });
        return true;
      }
    }
    if (!APP.config.spreadsOn) return false;
    const opts = [];
    for (let j = 0; j < N; j++) [j - 1, j + 1].forEach(i => {
      if (i < 0 || i >= N || !APP.market.focus.includes(j)) return;
      ['call', 'put'].forEach(type => {
        if (!isEmptyCell(type, j, false) || hasCust(getCell(otherType(type), j, false)) || hasCust(getCell('straddle', j, bookOf('straddle')))) return;
        const v = [type === 'call' ? 'callSpread' : 'putSpread', Math.min(i, j)];
        opts.push({ type, i, j, v });
      });
    });
    for (const o of opts.sort(() => Math.random() - 0.5)) {
      const snap = snapshotBoard();
      [[o.type, o.i], o.v].forEach(([kd, ix]) => { if (!hasCust(getCell(kd, ix, bookOf(kd)))) addAmbient(kd, ix, bookOf(kd), stdLots()); });
      const size = askableSize(o.type, o.j, false, stdLots());
      if (!size) { restoreBoard(snap); continue; }
      renderAll();
      const pc = pickCustomer(o.type, o.j);
      await standardPattern({ kind: o.type, idx: o.j, book: false, size, custSide: pc.side, customer: pc.id });
      return true;
    }
    return false;
  },

  // 5. A butterfly, then a customer order through fair in it to leg against.
  async fly() {
    if (!APP.config.spreadBookOn) return false;
    const opts = spreadBookIdentities().filter(x => x.kind === 'butterfly' && APP.market.focus.includes(decodeTriple(x.idx)[1]) && isEmptyCell('butterfly', x.idx, true));
    for (const o of opts.sort(() => Math.random() - 0.5)) {
      if (!ensureSpreadBookSlot('butterfly', o.idx)) continue;
      const snap = snapshotBoard();
      const [i, j, k] = decodeTriple(o.idx);
      // enough around the body to price the wings and the body, through different routes
      const pool = [['call', i], ['put', i], ['straddle', j], ['call', j], ['put', k], ['call', k]].filter(([kd]) => !bookOf(kd));
      if (APP.config.spreadsOn) { if (j === i + 1) pool.push(['callSpread', i]); if (k === j + 1) pool.push(['putSpread', j]); }
      for (const [kd, ix] of pool.sort(() => Math.random() - 0.5)) {
        if (askableSize('butterfly', o.idx, true, stdLots())) break;
        if (!hasCust(getCell(kd, ix, bookOf(kd)))) addAmbient(kd, ix, bookOf(kd), stdLots());
      }
      const size = askableSize('butterfly', o.idx, true, stdLots());
      if (!size) { restoreBoard(snap); continue; }
      renderAll();
      const pc = pickCustomer('butterfly', o.idx), custSide = pc.side;
      await standardPattern({ kind: 'butterfly', idx: o.idx, book: true, size, custSide, customer: pc.id });
      const setup = findCrossing({ kind: 'butterfly', idx: o.idx, book: true, side: xSideFor(custSide) }, size);
      if (setup) await runCrossing(setup, pc.id);
      return true;
    }
    return false;
  },
};

// After parity2's crossing order: the customer takes the user's other side (if it's still the best there),
// rests an order at that price, and the user flattens. If the customer is informed, the markets the user
// flattens through come back worse (customers.js: impactAfterHedge).
async function takeUsersOtherSide(type, k, custSide, size, req, customer) {
  const cell = getCell(type, k, false);
  const arr = custSide === 'buy' ? cell.asks : cell.bids;
  const lvl = arr[0];
  if (!lvl || lvl.user <= 0) return;
  const px = lvl.px, qty = lvl.user + lvl.size;
  const before = positionVector();
  customerTrade(type, k, false, cell, custSide, qty);
  postCustomerOrder({ kind: type, idx: k, book: false, side: xSideFor(custSide), px, size });
  logCustomerAct(customer, `${custSide === 'buy' ? 'lifted your offer' : 'hit your bid'} in ${describeInstrument(type, k, false)} at ${fmt(px)}, and ${custSide === 'buy' ? 'bid' : 'offered'} it again for ${size}`);
  const desc = describeInstrument(type, k, false);
  const node = { step: APP.session.step, type: 'flatten', desc, px, qty, score: 0 };
  APP.script.nodes.push(node);
  node.hedged = await hedgeUntilFlat(before,
    `The customer ${custSide === 'buy' ? 'bought' : 'sold'} your ${fmt(px)} ${custSide === 'buy' ? 'offer' : 'bid'} in <b>${desc}</b> and ${custSide === 'buy' ? 'bids' : 'offers'} ${fmt(px)} for ${size} more. Flatten.`);
  node.score = node.hedged ? 1 : 0;
  say(node.hedged ? 'Flat — locked in.' : 'Left unhedged.', node.hedged ? 'good' : 'bad');
  // the markets they flattened through come back worse if the customer was informed (customers.js)
  if (node.hedged) impactAfterHedge(customer, APP.script.lastHedgeTakes || []);
  // the straddle can now be improved to leg against the customer's resting order: scored, but not pushed
  watchQuietImprovement({ kind: 'straddle', idx: k, book: bookOf('straddle'), side: xSideFor(custSide) },
    { kind: type, idx: k, book: false, side: xSideFor(custSide), px, size });
}

// ---- an improvement nobody asks for ------------------------------------------------------------
// After parity2 (the worked example's step 2: "the user may try to improve the straddle bid (to 10.10 at most)
// without being given the trade"): if the user improves `y` into the band against `x` before the next step, it's
// scored — but they aren't prompted, and nobody trades. Missing it scores nothing.
function watchQuietImprovement(y, x) {
  endQuietWatch();
  const band = improvementBand(y.kind, y.idx, y.book, y.side, x);
  if (!band) return;
  const node = { step: APP.session.step, type: 'quietImprove', y, desc: describeInstrument(y.kind, y.idx, y.book), xdesc: describeInstrument(x.kind, x.idx, x.book), side: y.side, x, band: { qualify: band.qualify, limit: band.limit, cur: band.cur }, score: 0 };
  APP.script.nodes.push(node);
  const token = APP.script.token;
  const l = (ev) => {
    if (token !== APP.script.token || ev.type !== 'order' || !sameInstrument(ev, y) || ev.side !== y.side) return;
    const j = judgeImprovement(ev, x);
    if (j.verdict === 'inBand') { node.score = 1; node.px = ev.px; }
    else if (node.score === 0) node.px = ev.px;
  };
  APP.script.listeners.push(l);
  APP.script.quiet = { node, l };
}
function endQuietWatch() {
  const q = APP.script.quiet;
  if (!q) return;
  APP.script.listeners = APP.script.listeners.filter(x => x !== q.l);
  APP.script.quiet = null;
}
