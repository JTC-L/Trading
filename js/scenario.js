// Session generator for the scripted engine: the market (future, strikes, vol and skew, multipliers), the
// edge model, and the opening board. The step templates that build each puzzle come later (build plan,
// piece 6); for now a session is just its opening board.
//
// Inputs from the config: tick, number of strikes, delta-1 (futures only for now), the session theme
// (fixed future / fixed vol / neither), spreads and the spread book, starting position, steps.

// How many steps this session has: the configured number step by step; the length times the pace when timed.
function totalSteps() { return (APP.script && APP.script.totalSteps) || APP.config.steps; }

// ---- the market ----------------------------------------------------------------------

// A strike increment about 2% of the price, from a list of round numbers (97 -> 2, as in the worked example).
// Strikes needn't line up the way the mock's did (2 apart on 50): any nice spacing from about 0.8% to 4% of the
// price (answers of 2026-12-01: 0.5, 1, 2, 2.5 apart...), the one nearest 2% if none fits. `wideTo` (a share of the
// price): strikes far apart instead (deltas from about 15 to 85), the nice spacing nearest it.
function scriptedStrikeIncrement(F, wideTo) {
  const nice = [0.5, 1, 2, 2.5, 5, 10, 20, 25, 50, 100];
  if (wideTo) return nice.reduce((best, x) => Math.abs(Math.log(x / (wideTo * F))) < Math.abs(Math.log(best / (wideTo * F))) ? x : best, nice[0]);
  const fits = nice.filter(x => x >= 0.008 * F - 1e-9 && x <= 0.04 * F + 1e-9);
  if (fits.length) return APP.util.choice(fits);
  return nice.reduce((best, x) => Math.abs(Math.log(x / (0.02 * F))) < Math.abs(Math.log(best / (0.02 * F))) ? x : best, nice[0]);
}

// Prices aren't scaled to the tick: a bigger tick makes them higher, but not always much higher.
function scriptedFuturePrice(tick) {
  const lift = tick >= 0.1 - 1e-9 ? APP.util.rand(1.5, 5) : (tick >= 0.05 - 1e-9 ? APP.util.rand(1, 3) : 1);
  return APP.util.rt(Math.round(APP.util.rand(40, 150) * lift / tick) * tick); // anywhere on the tick, not a round number
}

function initScriptedMarket() {
  const cfg = APP.config;
  APP.market.delta1 = cfg.delta1 === 'stock' ? 'stock' : 'future';
  APP.market.tick = [0.01, 0.05, 0.1].includes(cfg.tick) ? cfg.tick : 0.05;
  APP.market.counts = {};
  APP.market.rc = 0; // (a stock's r/c is set once T is known, below)
  APP.market._fixedStockQuote = null;
  Math.random(); // (the draw that used to pick the future's multiplier: kept, so sessions stay as they were)
  APP.market.futMult = OPTION_MULTIPLIER; // the future has the options' multiplier (answers of 2026-12-01)
  APP.market.vertical0 = null; APP.market.anchor = null; // (the model, until recordVerticalFairs fixes the verticals)

  const F = scriptedFuturePrice(APP.market.tick);
  // at-the-money straddle about 8-12% of the price (the worked example: 10 on 97), with a put skew
  const vol = APP.util.rand(0.18, 0.35);
  const sigRootT = APP.util.rand(0.10, 0.15);
  // a fifth of sessions have their strikes far apart, most of a standard deviation (answers of
  // 2026-12-01: a wide range of deltas makes verticals less reliable, so everything needs more edge)
  APP.market.wideStrikes = Math.random() < 0.2;
  const incr = scriptedStrikeIncrement(F, APP.market.wideStrikes ? APP.util.rand(0.7, 1.0) * sigRootT : null);
  const N = APP.util.clamp(cfg.numStrikes, 1, 5);
  const strikes = [];
  if (N % 2 === 1) {
    const atm = Math.round(F / incr) * incr;
    for (let t = -(N - 1) / 2; t <= (N - 1) / 2; t++) strikes.push(+(atm + t * incr).toFixed(2));
  } else { // an even count brackets the price
    const base = Math.floor(F / incr) * incr;
    for (let t = -(N / 2 - 1); t <= N / 2; t++) strikes.push(+(base + t * incr).toFixed(2));
  }

  APP.market.T = Math.pow(sigRootT / vol, 2);
  const skew0 = APP.util.rand(0.3, 0.8);
  APP.market.skew = skew0;
  APP.market.spot0 = F;
  APP.market.vol0 = vol * 100;
  APP.market.incr = incr;
  APP.market.strikes = strikes;
  const steps = totalSteps();
  APP.market.lenSec = steps; // the story's paths run on steps (one notch a step)
  // the story: what moves over the session, one notch a step (see pickStory)
  const story = pickStory(cfg.certaintyMode, steps);
  APP.market.story = story;
  APP.market.theme = null; // (the deprecated engine's theme)
  const part = (p) => story.find(s => s.part === p);
  const fut = part('future'), vp = part('vol'), sk = part('skew');
  APP.market.stockNodes = storyPath(F, fut ? fut.dir * F * APP.util.rand(0.01, 0.03) : 0, steps, fut && fut.turn);
  APP.market.volNodes = storyPath(vol * 100, vp ? vp.dir * APP.util.rand(2, 5) : 0, steps, vp && vp.turn);
  APP.market.skewNodes = storyPath(skew0, sk ? Math.max(sk.dir * APP.util.rand(0.15, 0.4), 0.05 - skew0) : 0, steps, sk && sk.turn);
  let atm = 0;
  strikes.forEach((K, i) => { if (Math.abs(K - F) < Math.abs(strikes[atm] - F)) atm = i; });
  APP.market.focus = [atm - 1, atm, atm + 1].filter(i => i >= 0 && i < N);
  APP.market.hotKinds = [];

  // a stock's r/c: its forward less its price (fixed for the session)
  APP.market.rc = isFutureMode() ? 0 : APP.util.rt(F * (Math.exp((APP.CONST.R - APP.CONST.Q) * APP.market.T) - 1));
  APP.instruments.rc.value = APP.market.rc;
  // each risk reversal (and combo) keeps the direction it opens with — (C+) if the call is richer, (P+) if the put is
  APP.market.comboCallsOver = null;
  if (!isFutureMode()) {
    const cb = {};
    strikes.forEach((K, i) => { cb[i] = fairCall(K) >= fairPut(K); });
    APP.market.comboCallsOver = cb;
  }
  APP.market.rrCallsOver = null;
  const rr = {};
  for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) rr[encodePair(i, j)] = fairCall(strikes[j]) >= fairPut(strikes[i]);
  APP.market.rrCallsOver = rr;

  initInstrumentUniverse();
  initSpreadBook();
  initEdgeModel(); // after the universe: it measures the at-the-money call (else a replay's first run differs)
  recordVerticalFairs();
}

// ---- the story ---------------------------------------------------------------------------
// At most two of: the future moves, vol moves, skew changes (widening: lower strikes' vol rises relative to
// higher ones; flattening the other way). A fixed future means a story about vol and skew; a fixed vol, one about
// the future. At most one turning point: sometimes one part moves and then holds still (never back again).
// The informed customers know the story, so they trade the way it says each instrument is heading.

const STORY_LABELS = {
  future: { 1: 'the future rises', '-1': 'the future falls' }, // ("the stock" with a stock: see storyLabel)
  vol: { 1: 'vol rises', '-1': 'vol falls' },
  skew: { 1: 'put skew steepens', '-1': 'put skew flattens' },
};

function pickStory(mode, steps) {
  const pool = mode === 'stock' ? ['vol', 'skew'] : mode === 'vol' ? ['future'] : ['future', 'vol', 'skew'];
  const n = Math.min(pool.length, APP.util.choice([1, 2]));
  const parts = pool.slice().sort(() => Math.random() - 0.5).slice(0, n)
    .map(p => ({ part: p, dir: Math.random() < 0.5 ? -1 : 1 }));
  if (steps >= 5 && Math.random() < 0.4) { // one part moves for a while, then holds
    parts[0].turn = APP.util.randInt(Math.ceil(steps * 0.4), Math.floor(steps * 0.7));
  }
  return parts;
}

function storyLabel(story) {
  return (story || []).map(p => STORY_LABELS[p.part][p.dir].replace('the future', `the ${delta1Name().toLowerCase()}`) + (p.turn ? ` until step ${p.turn}, then holds` : '')).join('; ');
}

// A path over the steps: from `start`, moving `total` evenly up to the turning point (or the end) and flat after.
function storyPath(start, total, steps, turn) {
  const end = turn || steps;
  const nodes = [{ t: 0, val: start }, { t: end, val: start + total }];
  if (end < steps) nodes.push({ t: steps, val: start + total });
  return nodes;
}

// Which way a customer who knows the story trades an instrument: 'buy' if the story takes its value up,
// 'sell' if down (a coin toss if it barely moves).
function storySide(kind, idx) {
  const d = fairMidAt(kind, idx, totalSteps()) - fairMid(kind, idx);
  if (Math.abs(d) < tickSize() / 4) return Math.random() < 0.5 ? 'buy' : 'sell';
  return d > 0 ? 'buy' : 'sell';
}

// ---- the edge model ------------------------------------------------------------------------
// Edge per lot = a x |delta| x (price / opening price) + b x vega, x sqrt(size / standard) above the standard
// size. Anchored on the recap (future 50: the future 1c, the ATM call 5c, a near vertical about 1c), but a and
// b are picked per session — the user only needs to be roughly aware of them, from the opening markets.

// The vega that's really at risk across strikes (answers of 2026-12-01: verticals with strikes far apart are less
// reliable): legs at different strikes only offset each other as much as their vols move together, which falls off
// with how many standard deviations apart they are (exp(-d / VEGA_DECORRELATION)). One strike, or close strikes:
// about the net vega; strikes far apart: more. `vk`: each strike's vega.
const VEGA_DECORRELATION = 20;
function vegaRiskOf(vk) {
  const s = APP.market.strikes, sd = (APP.market.vol0 / 100) * Math.sqrt(APP.market.T) || 0.12;
  let q = 0;
  vk.forEach((a, i) => { if (!a) return; vk.forEach((b, j) => { if (b) q += a * b * Math.exp(-Math.abs(Math.log(s[i] / s[j])) / sd / VEGA_DECORRELATION); }); });
  return Math.sqrt(Math.max(0, q));
}

// Delta (per lot, in the 0-100 convention) and vega (per lot, per vol point) of any instrument: the basis
// vector says how much future and how many puts at each strike it's made of. vegaRisk: the vega at risk (above).
function unitRisk(kind, idx) {
  const r = replVector(kind, idx);
  if (!r) return { delta: 0, vega: 0, vegaRisk: 0 };
  const S = optionSpot(), T = APP.market.T, s = APP.market.strikes;
  let delta = r.v[0], vega = 0;
  const vk = s.map(() => 0);
  s.forEach((K, i) => {
    const w = r.v[1 + i];
    if (!w) return;
    const g = BS.greeks(S, K, T, 0, 0, volFor(K), 'put');
    delta += w * g.delta;
    vega += w * g.vega;
    vk[i] = w * g.vega * 100;
  });
  return { delta: delta * 100, vega: vega * 100, vegaRisk: vegaRiskOf(vk) };
}

// Verticals keep their start-of-session fair value (answers of 2026-12-02): the vol curve isn't flat, and a vertical is so
// low risk that the story's vol and skew changes should leave it largely unchanged. They're valued on the vol curve as it
// was at the start (market.js: frozenCall), so only the future moves them; the options are built on them from the
// at-the-money call (anchoredCall), which keeps the board free of arbitrage between options and verticals. Only with
// strikes close together: far apart, a vertical carries real vega and skew risk, and its value follows the model.
function recordVerticalFairs() {
  APP.market.vertical0 = null;
  APP.market.anchor = null;
  if (APP.market.wideStrikes) return;
  const s = APP.market.strikes, N = s.length, a = APP.market.focus[Math.floor(APP.market.focus.length / 2)] || 0;
  const parityOk = s.every(K => Math.abs(fairCall(K) - fairPut(K) - (optionSpot() - K)) < 1e-9); // (no discounting)
  if (N < 2 || !parityOk) return;
  APP.market.vertical0 = { vol: currentVol(), skew: currentSkew() };
  APP.market.anchor = { idx: a };
}

function initEdgeModel() {
  const t = APP.market.tick;
  const std = APP.util.choice([100, 200, 500]);
  const a = t / 100; // the future: one tick of edge
  // the at-the-money call: 1.5 to 4 ticks of edge at a 0.01 tick (a bigger tick is a barrier of its own)
  const atmEdge = Math.max(t, APP.util.rand(0.015, 0.04) * Math.sqrt(t / 0.01));
  APP.market.edge = { a, b: 0, std, F0: APP.market.spot0 };
  const atmCall = unitRisk('call', APP.market.focus[Math.floor(APP.market.focus.length / 2)] || 0);
  APP.market.edge.b = Math.max(0, (atmEdge - a * Math.abs(atmCall.delta)) / Math.max(atmCall.vega, 1e-6));
}

function edgePerLot(kind, idx, lots) {
  const e = APP.market.edge, r = unitRisk(kind, idx);
  const base = e.a * Math.abs(r.delta) * currentSpot() / e.F0 + e.b * (r.vegaRisk != null ? r.vegaRisk : Math.abs(r.vega));
  return base * (lots > e.std ? Math.sqrt(lots / e.std) : 1);
}

// ---- quotes ------------------------------------------------------------------------------

// A customer market around fair value, `edge` either side (at least a tick): bid strictly below fair and
// offer strictly above, so markets built this way never make an arbitrage between them.
function quoteAroundFair(kind, idx, lots) {
  const t = tickSize(), fair = fairMid(kind, idx);
  // verticals are quoted tight, whatever the size: half the model's edge for standard size (answers of 2026-12-02)
  const hw = Math.max(t, isVerticalKind(kind) ? 0.5 * edgePerLot(kind, idx, APP.market.edge.std) : edgePerLot(kind, idx, lots));
  const bid = Math.round(Math.floor((fair - hw) / t + 1e-9) * t * 100) / 100;
  const ask = Math.round(Math.ceil((fair + hw) / t - 1e-9) * t * 100) / 100;
  return { bid: Math.max(bid, priceFloorFor(kind, idx)), ask };
}

// A level a customer has put up. `refresh`: when the user trades it out it comes back (same price, same size);
// a scripted order that's there to be traded once doesn't.
function custLevel(px, size, refresh) { return { px, size, user: 0, refresh: refresh !== false, origSize: size }; }

// At most this many of each kind of market showing at once (answers of 2026-12-01): with more, everything else is
// too easy to price. Verticals; straddles (at the money too); anything else in the spread book (a strangle, a fly...).
const SHOW_CAPS = { vertical: 2, straddle: 2, alt: 1 };
function capClass(kind, book) {
  if (isVerticalKind(kind)) return 'vertical';
  if (kind === 'straddle') return 'straddle';
  return book ? 'alt' : null;
}
const hasCustomerMarket = (cell) => !!cell && (cell.bids.some(l => l.size > 0) || cell.asks.some(l => l.size > 0));
function roomToShow(kind, idx, book) {
  const cls = capClass(kind, book);
  if (!cls) return true;
  let n = 0;
  allCells().forEach(c => {
    if (capClass(c.kind, c.book) !== cls || (c.kind === kind && c.idx === idx && !!c.book === !!book)) return;
    if (hasCustomerMarket(c.cell)) n++;
  });
  return n < SHOW_CAPS[cls];
}

// Worth less than two ticks over its floor (an option far out of the money, or anything deep in it, with strikes far
// apart): no room for a market around fair, so customers don't quote it.
function nearlyWorthless(kind, idx) {
  if (kind === 'stock' || canBeNegative(kind)) return false;
  return fairMid(kind, idx) - Math.max(0, APP.util.ct(intrinsicFor(kind, idx))) < 2 * tickSize() - 1e-9;
}

function setCustomerMarket(kind, idx, book, q, bidSize, askSize) {
  const cell = getCell(kind, idx, book);
  if (!roomToShow(kind, idx, book)) return false; // no more of these on the board
  if (book && !ensureSpreadBookSlot(kind, idx)) return false;
  cell.markBid = null; cell.markAsk = null;
  cell.bids = q.bid != null ? [custLevel(q.bid, bidSize)] : [];
  cell.asks = q.ask != null ? [custLevel(q.ask, askSize != null ? askSize : bidSize)] : [];
  syncCell(cell);
  return true;
}

// The future: one tick either side of its price; far deeper when the session holds it fixed.
function futureSize() {
  const lots = APP.config.certaintyMode === 'stock' ? APP.util.choice([5000, 10000, 20000]) : APP.util.choice([100, 200, 500, 1000, 2000]);
  return Math.max(1, Math.round(lots / lotsPerContract('stock')));
}
function seedFuture() {
  const t = tickSize(), F = currentSpot();
  const size = futureSize();
  setCustomerMarket('stock', 0, false, { bid: APP.util.rt(F - t), ask: APP.util.rt(F + t) }, size, size);
  APP.market._d1Quote = { bid: APP.util.rt(F - t), ask: APP.util.rt(F + t) };
}

// ---- the opening board ----------------------------------------------------------------------
// The future plus a few markets. The step templates put up what their puzzles need, so the opening markets stay
// out of their way: verticals, straddles and options away from the money — the options near it are left for
// the ladder to ask about.
function seedOpeningBoard() {
  seedFuture();
  const f = APP.market.focus, std = APP.market.edge.std, N = APP.market.strikes.length;
  const pool = [];
  for (let i = 0; i < N; i++) {
    if (isFutureMode()) pool.push({ kind: 'straddle', idx: i }); // (with a stock, straddles live in the spread book)
    if (!f.includes(i)) mainOptionKinds().filter(k => k !== 'straddle').forEach(kind => pool.push({ kind, idx: i }));
  }
  if (APP.config.spreadsOn) {
    for (let i = 0; i < N - 1; i++) { pool.push({ kind: 'callSpread', idx: i }); pool.push({ kind: 'putSpread', idx: i }); }
  }
  let shown = 0;
  pool.sort(() => Math.random() - 0.5).forEach(({ kind, idx }) => {
    if (shown >= 4 || nearlyWorthless(kind, idx)) return;
    // the opening verticals show in size (LOW_RISK_BENCH_SIZE times standard): a low-risk benchmark from the start
    const lots = kind === 'straddle' ? std * APP.util.choice([1, 2]) : isVerticalKind(kind) ? LOW_RISK_BENCH_SIZE * std : std;
    if (setCustomerMarket(kind, idx, false, quoteAroundFair(kind, idx, lots), lots, lots)) shown++; // (within the caps)
  });
}

// ---- an early mispricing ------------------------------------------------------------------------
// Often (about half the time: it's tried in 70% of sessions, and needs a market the rest of the board can price),
// one opening market is out of line with the rest: one side through what the other markets say it's worth, so it
// can be traded away for a profit before the first step (off script: take it, then flatten). Never a vertical
// (answers of 2026-12-01: verticals are always right at the start); a straddle or a spread-book structure only
// against the outright options (and the delta-1) showing. Once it's traded, or when the first step starts, it
// comes in to the right price (correctMispricing). Taking it is scored.
function seedOpeningMispricing() {
  APP.script.mispricing = null;
  if (Math.random() < 0.3) return;
  const t = tickSize();
  const quotes = screenQuotes();
  const outright = quotes.filter(q => ['call', 'put', 'stock', 'ps', 'bw'].includes(q.kind));
  const cands = quotes.filter(q => q.kind !== 'stock' && !isVerticalKind(q.kind) && q.bid != null && q.ask != null);
  for (const q of cands.sort(() => Math.random() - 0.5)) {
    // an option against anything showing; a straddle or a spread-book structure against the outright options only
    const im = impliedMarket(q.kind, q.idx, q.book, capClass(q.kind, q.book) ? outright : quotes);
    const cell = getCell(q.kind, q.idx, q.book);
    let side = null, px = null;
    if (im.bid != null) { side = 'ask'; px = APP.util.rt(Math.floor(im.bid / t - 1e-6) * t - APP.util.randInt(0, 1) * t); } // offered under what it sells for
    else if (im.ask != null) { side = 'bid'; px = APP.util.rt(Math.ceil(im.ask / t + 1e-6) * t + APP.util.randInt(0, 1) * t); } // bid over what it costs
    if (side == null) continue;
    if (side === 'ask' && (px < t - 1e-9 && !canBeNegative(q.kind))) continue;
    // move that side (and the other, so the market stays the same width) through
    const w = q.ask - q.bid;
    const bid = side === 'ask' ? APP.util.rt(px - w) : px, ask = side === 'ask' ? px : APP.util.rt(px + w);
    if (bid < 0 && !canBeNegative(q.kind)) continue;
    cell.bids = [Object.assign(custLevel(bid, q.bidSize, false), { retreat: true })];
    cell.asks = [Object.assign(custLevel(ask, q.askSize, false), { retreat: true })];
    syncCell(cell);
    APP.script.mispricing = { kind: q.kind, idx: q.idx, book: q.book, side, px, desc: describeInstrument(q.kind, q.idx, q.book) };
    return;
  }
}

// The mispriced market comes in to the right price: around fair, the same size, refreshing like any other.
function correctMispricing(kind, idx, book) {
  const cell = getCell(kind, idx, book);
  const wrong = cell.bids.concat(cell.asks).filter(l => l.retreat);
  if (!wrong.length) return;
  const size = Math.max(...wrong.map(l => l.origSize || l.size));
  cell.bids = cell.bids.filter(l => !l.retreat);
  cell.asks = cell.asks.filter(l => !l.retreat);
  syncCell(cell);
  addAmbient(kind, idx, book, size); // (templates.js)
  logFlow(`The ${describeInstrument(kind, idx, book)} comes in to ${fmt(cell.bids[0] ? cell.bids[0].px : NaN)} / ${fmt(cell.asks[0] ? cell.asks[0].px : NaN)}`, 'green');
}

// At the first step: was it taken (an off-script trade in it that made money)? The node goes in the review.
function checkOpeningMispricing() {
  const m = APP.script.mispricing;
  if (!m || APP.session.step !== 1) return;
  correctMispricing(m.kind, m.idx, m.book); // (if it wasn't traded, it comes in now)
  const took = APP.script.nodes.some(n => n.type === 'offScript' && n.desc === m.desc && n.pnl > 1e-6);
  APP.script.nodes.push({ step: 0, type: 'openingArb', desc: m.desc, side: m.side, px: m.px, score: took ? 1 : 0 });
  APP.script.mispricing = null;
}
