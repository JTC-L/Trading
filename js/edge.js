// Edge mode (README.md, "Simulation"): a fill doesn't have to be hedgeable at a
// profit, it has to carry enough edge for its risk.
//
//   Theo: the mid of the tightest market the screen implies; for close-strike verticals, the start-of-day mid;
//   anything the screen can't price, the model's value (which the drift keeps the screen around).
//   Required edge, per side: the least of
//     - no hedge: the instrument's own edge (a x |delta| + b x vega, x sqrt(size / standard) above standard);
//     - a low-risk hedge: for each market showing, the structure left after trading one lot of it against yours —
//       if that's low risk (its edge at most a third of an ATM option's), its edge plus the cost of crossing that
//       market. (Sold the 50 calls; buy the 52s; left short the 50/52 call spread.)
//     - crossing theo on purpose: a market showing through its own theo, traded against yours (and the delta-1 to
//       take out the delta, if that's what makes it low risk), leaves something low risk for good edge. Your side
//       may then go through your own theo: the package needs the structure's edge, net of what that market gives.
//       (The recap's step 6: sell the 52 puts at 3.07 and the future, lift the customer's 1.81 offer in the 50
//       calls: long the 50/52 call spread for 0.77, against 0.84.)
//   The best market is theo -/+ the required edge, rounded outward to the tick; where there's an arbitrage, its
//   market wins (any arbitrage is good, and held to the strictest standard). A side is right if it gives 50%-150%
//   of the required edge; less is a mistake (a big one if there was an arbitrage); more is too wide.
//   After a fill the user hedges until they're delta neutral or in something low risk, and says when they're done.

function isEdgeMode() { return !!APP.script && APP.script.mode === 'edge'; }

const LOW_RISK_SHARE = 1 / 3; // low risk: an edge per lot at most this share of an at-the-money option's
const EDGE_BAND = [0.5, 1.5]; // a side is right if it gives this share of the required edge

// Delta (0-100 a lot), vega (a lot, a vol point) and the vega at risk across strikes (vegaRiskOf, scenario.js) of
// any basis vector (see solver.js).
function vecRisk(v) {
  const S = optionSpot(), T = APP.market.T, s = APP.market.strikes;
  let delta = v[0], vega = 0;
  const vk = s.map(() => 0);
  s.forEach((K, i) => {
    const w = v[1 + i];
    if (!w) return;
    const g = BS.greeks(S, K, T, 0, 0, volFor(K), 'put');
    delta += w * g.delta;
    vega += w * g.vega;
    vk[i] = w * g.vega * 100;
  });
  return { delta: delta * 100, vega: vega * 100, vegaRisk: vegaRiskOf(vk) };
}

// The edge a risk needs, per lot (see edgePerLot in scenario.js).
function edgeForRisk(r, lots) {
  const e = APP.market.edge;
  const base = e.a * Math.abs(r.delta) * currentSpot() / e.F0 + e.b * (r.vegaRisk != null ? r.vegaRisk : Math.abs(r.vega));
  return base * (lots > e.std ? Math.sqrt(lots / e.std) : 1);
}
function atmEdge() { return edgePerLot('call', APP.market.focus[Math.floor(APP.market.focus.length / 2)] || 0, 1); }
function isLowRisk(r) { return edgeForRisk(r, 1) <= LOW_RISK_SHARE * atmEdge() + 1e-12; }

// ---- what the screen says edge is worth (answers of 2026-12-01, "like the recap") ------------------
// The edge model (edgeForRisk) says how edge goes with delta, vega and size; how much a unit of it is worth is
// read off the screen, as a trader would:
//   - an option (anything not low risk) needs what the most comparable market showing charges: the other option at
//     the strike first ("the ATM calls for the same edge, in the same size, as the ATM puts, or a little more": the
//     model scales it by delta and vega), then the same option at the nearest strikes, the other option there, the
//     straddle, then whatever is nearest in risk; with nothing showing, the model as it stands;
//   - a low-risk structure's edge is only known if a low-risk market shows in size, at least LOW_RISK_BENCH_SIZE
//     times the lots (the recap's 48/46 put spread, 2c wide in 500 against a 100-lot request). Without one, low-risk
//     hedges can't make a price: the best hedge is an arbitrage, or none.
const LOW_RISK_BENCH_SIZE = 5;
// A low-risk structure made by trading an outright option against the target (rather than a vertical showing) needs
// this many times the edge the benchmark suggests: the option leg is less certain (answers of 2026-12-01, "Broken":
// the put spread shows 1.5 ticks a side, a call spread made through the 54.5 calls needs 3).
const LEGGED_STRUCTURE_FACTOR = 2;
const isOutright = (kind) => ['call', 'put', 'ps', 'bw'].includes(kind);
const halfWidth = (q) => (q.ask - q.bid) / 2;
const benchSize = (q) => Math.min(q.bidSize, q.askSize) * lotsPerContract(q.kind);
function benchScale(q) {
  const m = edgeForRisk(unitRisk(q.kind, q.idx), benchSize(q));
  return m > 1e-9 ? halfWidth(q) / m : null;
}

// {k, bench}: what a unit of the model's edge is worth for an option, from the most comparable market showing.
function optionEdgeScale(kind, idx, book, quotes) {
  const qs = (quotes || screenQuotes()).filter(q => q.bid != null && q.ask != null && q.kind !== 'stock'
    && !sameInstrument(q, { kind, idx, book }) && !isLowRisk(unitRisk(q.kind, q.idx)));
  const find = (k, i) => qs.find(q => q.kind === k && q.idx === i);
  const other = kind === 'call' ? 'put' : kind === 'put' ? 'call' : null;
  const cands = other ? [find(other, idx), find(kind, idx - 1), find(kind, idx + 1), find(other, idx - 1), find(other, idx + 1), find('straddle', idx)] : [];
  const r = unitRisk(kind, idx);
  const dist = (q) => { const x = unitRisk(q.kind, q.idx); return Math.abs(x.vega - r.vega) / Math.max(Math.abs(r.vega), 1) + Math.abs(Math.abs(x.delta) - Math.abs(r.delta)) / 100; };
  qs.slice().sort((a, b) => dist(a) - dist(b)).forEach(q => cands.push(q));
  for (const q of cands) {
    const k = q && benchScale(q);
    if (k) return { k, bench: q };
  }
  return { k: 1, bench: null };
}

// {k, bench} for low-risk structures, from the low-risk market showing in the most size (if it's enough), or null.
function lowRiskScale(lots, quotes, exclude) {
  let best = null;
  (quotes || screenQuotes()).forEach(q => {
    if (q.bid == null || q.ask == null || q.kind === 'stock' || (exclude && sameInstrument(q, exclude))) return;
    if (!isLowRisk(unitRisk(q.kind, q.idx)) || benchSize(q) < LOW_RISK_BENCH_SIZE * lots - 1e-9) return;
    const k = benchScale(q);
    if (k && (!best || benchSize(q) > benchSize(best.bench))) best = { k, bench: q };
  });
  return best;
}

// Whether the value of the structure a low-risk hedge (or a theo-crossing route) leaves is known (answers of
// 2026-12-01, "MF DOOM": a 97 put's theo from the mid of a 17c-wide 97 call market in 500 isn't something to lean
// on). Known if the target's theo can be leaned on (theoTrusted: narrow, or in size), or the structure left is a vertical
// that's showing, or showed at the start of the session (start-of-day mids are fair for verticals).
function verticalKeysFor(left) {
  const legs = [];
  left.forEach((w, d) => { if (d > 0 && Math.abs(w) > 1e-9) legs.push({ i: d - 1, w }); });
  if (legs.length !== 2 || Math.abs(legs[0].w + legs[1].w) > 1e-9) return [];
  const [i, j] = [legs[0].i, legs[1].i];
  return j === i + 1 ? [`callSpread_${i}_0`, `putSpread_${i}_0`]
    : [`callSpreadWide_${encodePair(i, j)}_1`, `putSpreadWide_${encodePair(i, j)}_1`];
}
function structureKnown(left, theoTrusted, quotes) {
  if (theoTrusted) return true;
  const keys = verticalKeysFor(left);
  if (!keys.length) return false;
  const shown = APP.script.openShown || {};
  if (keys.some(k => shown[k])) return true;
  return quotes.some(q => q.bid != null && q.ask != null && keys.includes(`${q.kind}_${q.idx}_${q.book ? 1 : 0}`));
}
// Whether the target's theo can be leaned on: the tightest implied market is narrow (no wider either side than 1.5x
// the edge the model gives the target, and a tick), or every leg of it shows at least LOW_RISK_BENCH_SIZE times the
// lots (answers of 2026-12-01: "more size in those calls", or "make the market in the outrights narrower").
function theoTrustedFor(kind, idx, book, lots, quotes) {
  const im = impliedMarket(kind, idx, book, quotes);
  if (!im.bidLegs || !im.askLegs) return false;
  if ((im.ask - im.bid) / 2 <= 1.5 * edgeForRisk(unitRisk(kind, idx), lots) + tickSize() + 1e-9) return true;
  const sizeOf = (l) => { const q = quotes.find(x => sameInstrument(x, l)); return q ? (l.side === 'buy' ? q.askSize : q.bidSize) * lotsPerContract(q.kind) / l.w : 0; };
  return im.bidLegs.concat(im.askLegs).every(l => sizeOf(l) >= LOW_RISK_BENCH_SIZE * lots - 1e-9);
}
function recordOpeningShown() {
  APP.script.openShown = {};
  allCells().forEach(({ kind, idx, cell, book }) => { if (hasCustomerMarket(cell)) APP.script.openShown[`${kind}_${idx}_${book ? 1 : 0}`] = true; });
}

// The edge an instrument needs on its own (no hedge), per lot, in `lots`.
function ownEdgeFor(kind, idx, book, lots, quotes) {
  const r = unitRisk(kind, idx);
  const s = isLowRisk(r) ? (lowRiskScale(lots, quotes, { kind, idx, book }) || optionEdgeScale(kind, idx, book, quotes)) : optionEdgeScale(kind, idx, book, quotes);
  return { edge: s.k * edgeForRisk(r, lots), scale: s };
}

// The start of the day: every instrument's value when the session opened (what close-strike verticals are worth).
function recordOpeningTheos() {
  APP.script.openTheo = {};
  allCells().forEach(({ kind, idx, book }) => { if (kind !== 'stock' && replVector(kind, idx)) APP.script.openTheo[rewardKey(kind, idx, book)] = fairMid(kind, idx); });
}

const isVertical = (kind) => ['callSpread', 'putSpread', 'callSpreadWide', 'putSpreadWide'].includes(kind);

// What the screen implies comes first; a close-strike vertical it can't price is worth its start-of-day mid (a
// vertical barely moves in a session); then the instrument's own mid; then the model.
function theoFor(kind, idx, book, quotes) {
  if (kind === 'stock') return currentSpot();
  const im = impliedMarket(kind, idx, book, quotes);
  if (im.bid != null && im.ask != null) return (im.bid + im.ask) / 2;
  if (isVertical(kind) && APP.script.openTheo && APP.script.openTheo[rewardKey(kind, idx, book)] != null) {
    const [i, j] = strikesOf(kind, idx);
    if (j - i === 1) return APP.script.openTheo[rewardKey(kind, idx, book)];
  }
  // nothing else prices it: its own market's mid if it has one (what the user can see), else the model's value
  const own = (quotes || screenQuotes()).find(q => sameInstrument(q, { kind, idx, book }));
  if (own && own.bid != null && own.ask != null) return (own.bid + own.ask) / 2;
  return fairMid(kind, idx);
}

// The low-risk ways to hedge one side of the target: [{kind, idx, book, side, leftover risk, edge needed}], best
// first. `userSide`: 'ask' (the user sells the target and hedges by buying) or 'bid'.
function lowRiskHedges(kind, idx, book, userSide, lots, quotes, lr, theoTrusted) {
  const t = replVector(kind, idx), out = [];
  if (!lr) return out; // a low-risk structure's edge isn't known without a market in size
  quotes = quotes || screenQuotes();
  (quotes || screenQuotes()).forEach(q => {
    if (q.kind === 'stock' || sameInstrument(q, { kind, idx, book })) return;
    const px = userSide === 'ask' ? q.ask : q.bid; // sold the target: buy the hedge (at its offer); bought: sell it
    if (px == null) return;
    const h = replVector(q.kind, q.idx).v;
    const sign = userSide === 'ask' ? -1 : 1; // the user's position in the target
    const left = t.v.map((x, d) => sign * x - sign * h[d]);
    const risk = vecRisk(left);
    if (!isLowRisk(risk) || !structureKnown(left, theoTrusted, quotes)) return; // nor its value
    const cross = userSide === 'ask' ? px - theoFor(q.kind, q.idx, q.book, quotes) : theoFor(q.kind, q.idx, q.book, quotes) - px;
    const f = isOutright(q.kind) ? LEGGED_STRUCTURE_FACTOR : 1;
    // need: the best price's edge (the structure's doubled when legged through an option); needLo: the least that's
    // still right (not doubled) (answers of 2026-12-02: 3c to cross + 1c for the vertical is the least, + 2c just right)
    const se = lr.k * edgeForRisk(risk, lots);
    out.push({ kind: q.kind, idx: q.idx, book: q.book, side: userSide === 'ask' ? 'buy' : 'sell', px, risk, left, need: f * se + Math.max(0, cross), needLo: se + Math.max(0, cross) });
  });
  return out.sort((a, b) => a.need - b.need);
}

// Crossing theo on purpose (answers of 2026-11-19, built 2026-12-01): for each market showing through its own theo
// on the side the user would hedge with (and with the size), the structure left after trading it against one lot of
// the target, delta hedged with the delta-1 if that's what it takes. If that's low risk, the user can afford to go
// through their own theo by what the hedge gives, less the structure's edge:
// [{legs, risk, req (the structure's edge), gain (the hedge's edge net of crossing the delta-1), need: req - gain}],
// best first.
function theoCrossRoutes(kind, idx, book, userSide, lots, quotes, lr, theoTrusted) {
  quotes = quotes || screenQuotes();
  const t = replVector(kind, idx), out = [], half = tickSize() / 2;
  if (!lr) return out;
  const sign = userSide === 'ask' ? -1 : 1; // the user's position in the target
  const fut = quotes.find(q => q.kind === 'stock'), spot = currentSpot();
  const du = vecRisk([1].concat(new Array(t.v.length - 1).fill(0))).delta;
  quotes.forEach(q => {
    if (q.kind === 'stock' || sameInstrument(q, { kind, idx, book })) return;
    const px = userSide === 'ask' ? q.ask : q.bid, size = userSide === 'ask' ? q.askSize : q.bidSize;
    if (px == null || size * lotsPerContract(q.kind) < lots) return;
    // through its theo, and through its fair value too: a customer's order through theo drags the screen's theo of
    // the instruments it prices (their 1.81 offer in the 50 calls makes the 50 puts look dear), which isn't a chance
    const through = (v) => userSide === 'ask' ? v - px : px - v; // bought under it, or sold over it
    const gainH = Math.min(through(theoFor(q.kind, q.idx, q.book, quotes)), through(fairMid(q.kind, q.idx)));
    if (gainH <= half) return;
    const h = replVector(q.kind, q.idx).v;
    const left = t.v.map((x, d) => sign * x - sign * h[d]);
    if (!structureKnown(left, theoTrusted, quotes)) return; // its value isn't known
    let risk = vecRisk(left), cost = 0;
    const legs = [{ kind: q.kind, idx: q.idx, book: q.book, side: userSide === 'ask' ? 'buy' : 'sell', w: 1, px }];
    if (!isLowRisk(risk)) {
      if (!fut) return;
      const f = -risk.delta / du; // the delta-1 per lot that takes the delta out
      const fpx = f > 0 ? fut.ask : fut.bid;
      if (fpx == null) return;
      cost = Math.abs(f) * Math.abs(fpx - spot);
      left[0] += f;
      risk = vecRisk(left);
      if (!isLowRisk(risk)) return;
      legs.push({ kind: 'stock', idx: 0, book: false, side: f > 0 ? 'buy' : 'sell', w: Math.abs(f), px: fpx });
    }
    const se = lr.k * edgeForRisk(risk, lots), req = (isOutright(q.kind) ? LEGGED_STRUCTURE_FACTOR : 1) * se, reqLo = se, gain = gainH - cost;
    out.push({ legs, risk, req, reqLo, gain, need: req - gain, left });
  });
  return out.sort((a, b) => a.need - b.need);
}

// The best price for one side through a theo-crossing route.
function crossRoutePrice(side, theo, r) {
  const t = tickSize();
  return side === 'bid' ? Math.round(Math.floor((theo + r.gain - r.req) / t + 1e-9) * t * 100) / 100
    : Math.round(Math.ceil((theo - r.gain + r.req) / t - 1e-9) * t * 100) / 100;
}

// The best market in edge mode, and why: {theo, bid, ask, req: {bid, ask}, how: {bid, ask} ('arb' | 'cross' |
// 'lowRisk' | 'none'), hedges: {bid, ask}, cross: {bid, ask} (theo-crossing routes; `crossRoute` the one used),
// arb (the arbitrage market, if any), impliedBid, impliedAsk}.
function edgeBestFor(kind, idx, book, lots) {
  const quotes = screenQuotes();
  const theo = theoFor(kind, idx, book, quotes);
  const ownE = ownEdgeFor(kind, idx, book, lots, quotes), own = ownE.edge;
  const lr = lowRiskScale(lots, quotes, { kind, idx, book });
  const theoTrusted = theoTrustedFor(kind, idx, book, lots, quotes);
  const arb = perfectMarket(kind, idx, book, quotes);
  // with a position open, the market's centre moves the protective way (deflection, below)
  const defl = isEdgeMode() ? expectedDeflection(kind, idx) : 0;
  const R = { kind, theo: theo + defl, theo0: theo, deflect: defl, req: {}, how: {}, hedges: {}, cross: {}, crossRoute: {}, arb, impliedBid: arb.implied.bid, impliedAsk: arb.implied.ask, lots, own, ownBench: ownE.scale.bench, lowRiskBench: lr && lr.bench };
  ['bid', 'ask'].forEach(side => {
    const hs = lowRiskHedges(kind, idx, book, side, lots, quotes, lr, theoTrusted);
    R.hedges[side] = hs;
    // with an arbitrage there, no hedge (keeping the vol) loses to it anyway: what competes with it is the low-risk
    // hedge, even if keeping the vol would price tighter ("Broken", 2026-12-01)
    const arbHere = side === 'bid' ? arb.bid != null : arb.ask != null;
    const useHedge = hs.length && (hs[0].need < own || arbHere);
    R.req[side] = useHedge ? hs[0].need : own;
    (R.reqLo = R.reqLo || {})[side] = useHedge ? hs[0].needLo : null; // the least edge that's still right (legged: not doubled)
    R.how[side] = useHedge ? 'lowRisk' : 'none';
  });
  const t = tickSize();
  R.bid = Math.round(Math.floor((R.theo - R.req.bid) / t + 1e-9) * t * 100) / 100;
  R.ask = Math.round(Math.ceil((R.theo + R.req.ask) / t - 1e-9) * t * 100) / 100;
  // crossing theo on purpose, where that's more aggressive than the hedges above
  ['bid', 'ask'].forEach(side => {
    const rs = theoCrossRoutes(kind, idx, book, side, lots, quotes, lr, theoTrusted);
    R.cross[side] = rs;
    if (!rs.length) return;
    const px = crossRoutePrice(side, R.theo, rs[0]);
    if (side === 'bid' ? px <= R.bid + 1e-9 : px >= R.ask - 1e-9) return;
    R[side] = px; R.how[side] = 'cross'; R.crossRoute[side] = rs[0];
  });
  // a theo-crossing side can pass the other side's price: the other side gives way, a tick off it
  if (R.bid >= R.ask - 1e-9 && R.how.ask === 'cross' && R.how.bid !== 'cross') R.bid = Math.round((R.ask - t) * 100) / 100;
  else if (R.bid >= R.ask - 1e-9 && R.how.bid === 'cross' && R.how.ask !== 'cross') R.ask = Math.round((R.bid + t) * 100) / 100;
  if (R.bid >= R.ask - 1e-9) {
    R.bid = Math.round(Math.floor(R.theo / t - 1e-6) * t * 100) / 100;
    R.ask = Math.round(Math.ceil(R.theo / t + 1e-6) * t * 100) / 100;
  }
  // an arbitrage against the edge rule decides how to hedge, not where to price (answers of 2026-12-01): the best
  // price is the more aggressive of the two (the arbitrage where they're level). The edge rule's price and how it
  // would hedge are kept (edgeRule, edgeHow: 'cross' | 'lowRisk' | 'none').
  R.edgeRule = { bid: R.bid, ask: R.ask };
  R.edgeHow = { bid: R.how.bid, ask: R.how.ask };
  // with no hedge but the delta (keeping the vol), an arbitrage is the better hedge whatever the price
  if (arb.bid != null && (R.how.bid === 'none' || arb.bid >= R.bid - 1e-9)) { R.bid = arb.bid; R.how.bid = 'arb'; }
  if (arb.ask != null && (R.how.ask === 'none' || arb.ask <= R.ask + 1e-9)) { R.ask = arb.ask; R.how.ask = 'arb'; }
  // an arbitrage that would cross the other side's price gives way: that side goes back to the edge rule's
  if (R.bid >= R.ask - 1e-9 && (R.how.bid === 'arb') !== (R.how.ask === 'arb')) {
    const s = R.how.bid === 'arb' ? 'bid' : 'ask';
    R[s] = R.edgeRule[s]; R.how[s] = R.edgeHow[s];
  }
  // never inverted: if the rules cross, a tick either side of theo
  if (R.bid >= R.ask - 1e-9) {
    R.bid = Math.round(Math.floor(R.theo / t - 1e-6) * t * 100) / 100;
    R.ask = Math.round(Math.ceil(R.theo / t + 1e-6) * t * 100) / 100;
  }
  return R;
}

// One side of the user's market in edge mode: 'perfect' (in the band), 'wide', 'veryWide' or 'wrong' (too little
// edge — `big` if it gave up edge where there was an arbitrage). The best price is the most aggressive one that can
// be hedged (an arbitrage, a low-risk hedge, crossing theo on purpose); anything less aggressive is wide. Quoting
// too wide for an arbitrage isn't a missed one (only an arbitrage left on the board is: see noteBoardArb).
function judgeEdgeSide(side, px, B) {
  const v = judgeEdgeSideRules(side, px, B);
  if (v.verdict !== 'wrong') return v;
  // a side through theo isn't a mistake if a theo-crossing route makes the package right
  return crossRescue(side, px, B) || v;
}

// A side judged by a theo-crossing route: right if the package (the side, the hedge through its theo, the delta-1)
// gives 50%-150% of the structure's edge. {verdict, cross: route} or null.
function crossRescue(side, px, B) {
  for (const r of (B.cross && B.cross[side]) || []) {
    const e = judgeEdgeRule(side, px, crossView(side, B, r), crossRoutePrice(side, B.theo, r), APP.market.wideStrikes ? 'band' : structureShape(r.left));
    if (e.verdict === 'perfect') return { verdict: 'perfect', cross: r };
  }
  return null;
}
// The best market seen through a route: theo moved by what the hedge gives, the structure's edge required.
function crossView(side, B, r) {
  return Object.assign({}, B, { theo: side === 'bid' ? B.theo + r.gain : B.theo - r.gain, req: Object.assign({}, B.req, { [side]: r.req }), reqLo: Object.assign({}, B.reqLo, { [side]: r.reqLo != null ? r.reqLo : null }) });
}

function judgeEdgeSideRules(side, px, B) {
  if (B.how[side] === 'cross') {
    const r = B.crossRoute[side];
    const e = judgeEdgeRule(side, px, crossView(side, B, r), B[side], APP.market.wideStrikes ? 'band' : structureShape(r.left));
    return e.verdict === 'perfect' ? Object.assign(e, { cross: r }) : e;
  }
  if (B.how[side] === 'arb') {
    const best = side === 'bid' ? B.bid : B.ask, implied = side === 'bid' ? B.impliedBid : B.impliedAsk;
    const v = judgeSide(side, px, best, implied);
    if (v !== 'wrong') return { verdict: v, arb: true }; // the arbitrage's price, or less aggressive (wide)
    const viaCross = B.edgeHow[side] === 'cross';
    const e = judgeEdgeRule(side, px, viaCross ? crossView(side, B, B.crossRoute[side]) : B, B.edgeRule[side]);
    if (viaCross && e.verdict === 'perfect') e.cross = B.crossRoute[side];
    if (e.verdict === 'wrong') return { verdict: 'wrong', big: true };
    // tighter than the best market (the arbitrage's) with at least the edge needed: right, never "too wide"
    // ("pwergh", 2026-12-02: 2.38 / 2.46 called too wide against a best of 2.36 / 2.47)
    return { verdict: 'perfect', cross: e.cross };
  }
  return judgeEdgeRule(side, px, B, side === 'bid' ? B.bid : B.ask);
}

// What a side is priced into, for how tight it must be (answers of 2026-12-02): 'vertical' (legging into one, or quoting
// one), 'fly' (likewise), or 'band' (an outright with no hedge, anything else, and everything when strikes are far
// apart). `left`: the structure a hedge or route leaves, by the strikes it holds.
function structureShape(left) {
  const legs = (left || []).filter((w, d) => d > 0 && Math.abs(w) > 1e-9).length;
  return legs === 2 ? 'vertical' : legs === 3 ? 'fly' : 'band';
}
function sideMode(B, side) {
  if (APP.market.wideStrikes) return 'band';
  const how = B.how[side] === 'arb' ? (B.edgeHow || B.how)[side] : B.how[side];
  if (how === 'lowRisk') return structureShape(((B.hedges || {})[side] || [])[0] && B.hedges[side][0].left);
  if (how === 'cross') return structureShape(((B.crossRoute || {})[side] || {}).left);
  return isVerticalKind(B.kind) ? 'vertical' : B.kind === 'butterfly' ? 'fly' : 'band';
}

// The edge rule on its own. 'band' (an outright with no hedge; strikes far apart): right if it gives 50%-150% of the
// edge needed. 'vertical': from the least edge needed to 2 ticks more (comparable verticals 2c wide: 1c, plus 0-2c
// after legging in). 'fly': from the least edge needed to a tick more. Less than that is a mistake.
function judgeEdgeRule(side, px, B, best, mode) {
  const t = tickSize();
  mode = mode || sideMode(B, side);
  const edge = side === 'bid' ? B.theo - px : px - B.theo;
  const bestEdge = side === 'bid' ? B.theo - best : best - B.theo;
  // (legged through an option, the least edge is the structure's own, not doubled: a tick or so tighter than the best)
  const loEdge = B.reqLo && B.reqLo[side] != null ? Math.min(bestEdge, B.reqLo[side]) : bestEdge;
  const lo = mode === 'band' ? Math.min(EDGE_BAND[0] * B.req[side], bestEdge) : loEdge;
  const hi = mode === 'band' ? Math.max(EDGE_BAND[1] * B.req[side], bestEdge) : bestEdge + (mode === 'fly' ? 1 : 2) * t;
  if (edge < lo - 1e-9) return { verdict: 'wrong', big: edge < -1e-9 && !!(side === 'bid' ? B.arb.bid : B.arb.ask) };
  if (edge <= hi + 1e-9) return { verdict: 'perfect' };
  return { verdict: Math.abs(px - best) > VERY_WIDE_TICKS * t + 1e-9 + (hi - bestEdge) ? 'veryWide' : 'wide' };
}

// ---- an arbitrage left on the board ----------------------------------------------------------
// Edge mode (answers of 2026-12-01): when a step's work is done, an arbitrage among the other participants' prices
// is noted; if the user didn't trade any of its legs before the next step (or the end), the review points out the
// missed arbitrage. The opening board's mispricing is scored on its own (scenario.js).

function noteBoardArb() {
  APP.script.boardArb = null;
  if (!isEdgeMode() || APP.script.mispricing) return;
  const a = findScreenArb();
  if (!a) return;
  const legs = a.legs.map(l => ({ side: l.side, w: l.w, px: l.px, desc: describeInstrument(l.kind, l.idx, l.book) }));
  APP.script.boardArb = { step: APP.session.step, profit: a.profit, legs };
}

function checkBoardArb() {
  const a = APP.script.boardArb;
  APP.script.boardArb = null;
  if (!a) return;
  const descs = a.legs.map(l => l.desc);
  const traded = APP.script.nodes.some(n => n.type === 'offScript' && n.step === a.step && descs.includes(n.desc));
  if (!traded) APP.script.nodes.push({ step: a.step, type: 'missedBoardArb', profit: a.profit, legs: a.legs });
}

// How a fill at `px` on the user's `side` is best hedged: 'arb' if that price still captures the arbitrage, else
// how the edge rule would ('lowRisk' | 'none').
function edgeFillHow(B, side, px) {
  const implied = side === 'bid' ? B.impliedBid : B.impliedAsk;
  if (implied != null && (side === 'bid' ? px < implied - 1e-9 : px > implied + 1e-9)) return 'arb'; // can hedge both ways: do the arb
  const how = B.how[side] === 'arb' ? B.edgeHow[side] : B.how[side];
  if (how === 'cross') return 'cross';
  return crossRescue(side, px, B) ? 'cross' : how;
}

function judgeEdgeMarket(m, B) {
  // deflection: judge the sides around the user's own deflected centre if it's in the band, else the expected one
  let d = null;
  if (B.deflect) {
    d = judgeDeflection(m, { deflect: B.deflect, theo: B.theo0 });
    B = Object.assign({}, B, { theo: B.theo0 + (d.ok ? d.S : B.deflect) });
  }
  const b = judgeEdgeSide('bid', m.bid, B), a = judgeEdgeSide('ask', m.ask, B);
  // a market that's an arbitrage both sides is right whatever the open position: its deflection isn't scored
  if (b.arb && a.arb) d = null;
  const verdict = (b.verdict === 'wrong' || a.verdict === 'wrong') ? 'wrong'
    : (b.verdict === 'veryWide' || a.verdict === 'veryWide') ? 'veryWide'
    : (b.verdict === 'perfect' && a.verdict === 'perfect') ? 'perfect' : 'wide';
  return { bid: b.verdict, ask: a.verdict, verdict, big: b.big || a.big, deflect: d };
}

// ---- hedging a fill in edge mode ------------------------------------------------------------------
// Delta neutral, or into something low risk; the user says when they're done (they may be happy to keep the vol
// edge they were paid). Scored: low risk (or flat) 1; delta neutral 1 if there was no low-risk hedge to be had,
// 1/2 if there was; anything else 0.

function residualRisk(before, qty) {
  const pos = positionVector();
  const per = pos.map((x, i) => (x - before[i]) / (Math.max(1, qty) * OPTION_MULTIPLIER)); // per lot of the fill
  return vecRisk(per);
}
// Within 5 deltas a lot of the fill — or half a futures contract, if that's more (a future of 1,000 can't get any
// closer).
function isDeltaNeutral(r, qty) {
  const halfContract = delta1Multiplier() / (2 * Math.max(1, qty || 1));
  return Math.abs(r.delta) <= Math.max(5, halfContract) + 1e-9;
}

// With an arbitrage there to hedge through (`arbAvailable`), completing it is the hedge: flat 1; low risk or delta
// neutral only 1/2 (answers of 2026-12-01: if you can hedge with both, do the arb).
async function hedgeEdge(before, qty, text, lowRiskAvailable, arbAvailable) {
  APP.script.hedgeTarget = before;
  APP.script.expectTakes = true;
  const takes = [];
  APP.script.lastHedgeTakes = takes;
  const flat = waitForUser(ev => { if (ev.type === 'take') takes.push(ev); return ev.type === 'take' && vecEqual(positionVector(), before); }).then(() => 'flat');
  const done = ask({ text, tone: 'warn', buttons: [{ label: 'Done hedging', value: 'done', primary: true }] }).then(r => r.value);
  const how = await Promise.race([flat, done]);
  APP.script.hedgeTarget = null;
  APP.script.expectTakes = false;
  const r = residualRisk(before, qty);
  const result = { flat: how === 'flat' || vecEqual(positionVector(), before), lowRisk: isLowRisk(r), deltaNeutral: isDeltaNeutral(r, qty), residual: r, lowRiskAvailable, arbAvailable: !!arbAvailable };
  result.score = result.flat ? 1 : arbAvailable ? ((result.lowRisk || result.deltaNeutral) ? 0.5 : 0)
    : result.lowRisk ? 1 : result.deltaNeutral ? (lowRiskAvailable ? 0.5 : 1) : 0;
  return result;
}

// ---- deflection --------------------------------------------------------------------------------
// After a fill the user has only delta hedged, they're carrying risk, and their next markets should move the
// protective way: long vega, lower mids on anything long vega; short, higher. How far: the edge charged on the
// fill (scaled up a little for size), times how much of the open risk the instrument shares — measured on delta,
// and on vega spread over nearby strikes, so an at-the-money position moves every option and its neighbours most.
// Right if the mid moves 20%-180% of that, the right way. Only while the position is open.

const DEFLECT_BAND = [0.2, 1.8];

// Risk features of a basis vector: delta, and vega by strike smoothed over the strikes around it.
function riskFeatures(v) {
  const e = APP.market.edge, s = APP.market.strikes, S = optionSpot(), T = APP.market.T;
  const r = vecRisk(v);
  const vk = s.map((K, i) => (v[1 + i] || 0) * BS.greeks(S, K, T, 0, 0, volFor(K), 'put').vega * 100);
  const width = 1.5 * (APP.market.incr || 1);
  const smooth = s.map((Kj) => vk.reduce((acc, x, k) => acc + x * Math.exp(-Math.abs(Kj - s[k]) / width), 0));
  return [e.a * r.delta * S / e.F0].concat(smooth.map(x => e.b * x));
}
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);

// The open position, if there is one: what was filled, at what edge, how big; null once it's flat or low risk.
function openPosition() {
  const o = APP.script.open;
  if (!o) return null;
  const base = APP.script.baseVec || positionVector().map(() => 0);
  const per = positionVector().map((x, i) => (x - base[i]) / (o.qty * OPTION_MULTIPLIER));
  if (isLowRisk(vecRisk(per))) { APP.script.open = null; return null; }
  o.per = per;
  return o;
}

// The deflection expected on an instrument's mid (signed, per lot), or 0 if it has nothing to do with the position.
function expectedDeflection(kind, idx) {
  const o = openPosition();
  if (!o) return 0;
  const p = riskFeatures(o.per), pp = dot(p, p);
  if (pp < 1e-12) return 0;
  const proj = dot(riskFeatures(replVector(kind, idx).v), p) / pp;
  const size = Math.sqrt(Math.min(9, o.qty / APP.market.edge.std));
  const E = -proj * o.edge * Math.max(1, size);
  return Math.abs(E) < tickSize() / 2 ? 0 : E;
}

// After an edge-mode hedge: anything that isn't flat or low risk stays open.
function noteOpenPosition(node, userSide, qty) {
  const h = node.edgeHedge;
  if (!h || h.flat || h.lowRisk) { APP.script.open = null; return; }
  APP.script.open = { kind: node.kind, idx: node.idx, book: node.book, desc: node.desc, userSide, qty, edge: node.best.req[userSide] };
}

// How the user's mid moved against what was expected: {E, S, ratio, ok, direction}.
function judgeDeflection(m, B) {
  const E = B.deflect, S = (m.bid + m.ask) / 2 - B.theo;
  const ratio = S / E, half = tickSize() / 2;
  const ok = S * E > 0 && Math.abs(S) >= DEFLECT_BAND[0] * Math.abs(E) - half && Math.abs(S) <= DEFLECT_BAND[1] * Math.abs(E) + half;
  return { E, S, ratio, ok, direction: S * E > 0 };
}

// ---- legging into a vertical against a customer's order -------------------------------------------
// A customer's order in X through theo, but not by enough to trade outright (less than half the edge X needs).
// Trading it and the other way in a neighbouring option Y leaves a vertical: low risk, needing much less edge.
// The user should improve Y so that, filled there and trading X, the two together carry the vertical's edge.

const ceilTick = (x) => { const t = tickSize(); return Math.round(Math.ceil(x / t - 1e-9) * t * 100) / 100; };
const floorTick = (x) => { const t = tickSize(); return Math.round(Math.floor(x / t + 1e-9) * t * 100) / 100; };

// The band for the user's order on `side` of Y, legging against x's order: the same shape as improvementBand's,
// or null if it doesn't leave something low risk with edge to spare.
function edgeImprovementBand(ykind, yidx, ybook, side, x, quotes) {
  if (!x || x.px == null) return null;
  const q = (quotes || screenQuotes()).filter(z => !sameInstrument(z, x));
  const theoX = theoFor(x.kind, x.idx, x.book, q);
  const edgeX = x.side === 'ask' ? theoX - x.px : x.px - theoX; // what trading X's order gives the user
  if (edgeX <= 0) return null;
  const sx = x.side === 'ask' ? 1 : -1, sy = side === 'ask' ? -1 : 1;
  if (sx === sy) return null; // the two legs have to make a spread
  const vx = replVector(x.kind, x.idx).v, vy = replVector(ykind, yidx).v;
  const leftV = vx.map((a, d) => sx * a + sy * vy[d]), risk = vecRisk(leftV);
  if (!isLowRisk(risk)) return null;
  if (!structureKnown(leftV, theoTrustedFor(x.kind, x.idx, x.book, x.size || APP.market.edge.std, q), q)) return null; // its value isn't known
  const lr = lowRiskScale(x.size || APP.market.edge.std, quotes, x);
  if (!lr) return null; // the vertical's edge isn't known without a low-risk market in size
  const req = (isOutright(x.kind) && isOutright(ykind) ? LEGGED_STRUCTURE_FACTOR : 1) * lr.k * edgeForRisk(risk, x.size || APP.market.edge.std);
  const theoY = theoFor(ykind, yidx, ybook, q);
  const limit = side === 'ask' ? ceilTick(theoY + req - edgeX) : floorTick(theoY - req + edgeX);
  const cur = othersBest(getCell(ykind, yidx, ybook), side);
  if (cur != null && !pxBetter(side, limit, cur)) return null;
  const base = cur != null ? cur : theoY;
  let qualify = limit;
  if (pxBetter(side, limit, base)) {
    const half = base + (limit - base) / 2, t = tickSize();
    qualify = side === 'bid' ? Math.round(Math.ceil(half / t - 1e-6) * t * 100) / 100 : Math.round(Math.floor(half / t + 1e-6) * t * 100) / 100;
  }
  return { side, cur, limit, qualify, legs: [{ kind: x.kind, idx: x.idx, book: !!x.book, side: x.side === 'ask' ? 'buy' : 'sell', w: 1 }], cap: x.size || APP.market.edge.std, edge: true, req, edgeX };
}

// A price for the customer's order in X (through theo by less than half X's edge, and not an arbitrage on its own)
// that leaves MIN_ROOM-MAX_ROOM ticks of room to improve one of `ys`: {x, y, room} or null.
function findEdgeCrossing(x0, size, ys) {
  if (!roomToShow(x0.kind, x0.idx, x0.book)) return null; // a customer's order counts towards the caps (scenario.js)
  const t = tickSize(), quotes = screenQuotes();
  const theoX = theoFor(x0.kind, x0.idx, x0.book, quotes);
  const reqX = ownEdgeFor(x0.kind, x0.idx, x0.book, size, quotes).edge;
  const lim = crossingLimit(x0);
  const found = [];
  for (let k = 0; k < 12; k++) {
    const px = x0.side === 'ask' ? APP.util.rt(floorTick(theoX - 1e-9) - k * t) : APP.util.rt(ceilTick(theoX + 1e-9) + k * t);
    const edgeX = x0.side === 'ask' ? theoX - px : px - theoX;
    if (edgeX >= 0.5 * reqX) break; // that would be enough to trade outright
    if (edgeX <= 0 || px < t - 1e-9) continue;
    if (lim != null && pxBetter(x0.side, px, lim)) continue; // an arbitrage on its own
    const xq = Object.assign({ kind: x0.kind, idx: x0.idx, book: !!x0.book, bid: null, ask: null, bidSize: 0, askSize: 0 }, quotes.find(q => sameInstrument(q, x0)) || {});
    if (x0.side === 'bid') { xq.bid = px; xq.bidSize = size; } else { xq.ask = px; xq.askSize = size; }
    const q2 = quotes.filter(q => !sameInstrument(q, x0)).concat([xq]);
    const x = Object.assign({}, x0, { px, size });
    ys.forEach(y => {
      if (!mayRewardImprovement(y.kind, y.idx, y.book, y.side) || userSideBusy(y)) return;
      const band = edgeImprovementBand(y.kind, y.idx, y.book, y.side, x, q2);
      if (!band || band.cur == null) return;
      const room = Math.round(Math.abs(band.limit - band.cur) / t);
      if (room >= MIN_ROOM && room <= MAX_ROOM) found.push({ x, y, room });
    });
  }
  return found.length ? APP.util.choice(found) : null;
}

// ---- the customer's real price --------------------------------------------------------------------
// A customer has just sold at X elsewhere and now offers higher. Their real offer is X: a bid at or above X
// trades at once (exactly X is best); a bid up to 60% of the edge below X brings their offer down to the bid plus
// 20% of the edge (both scaled by the square root of the tick) — a second chance; anything lower, nothing.

async function realPricePattern(o) {
  const desc = describeInstrument(o.kind, o.idx, o.book), t = tickSize();
  // the option's edge as the screen prices it (ownEdgeFor), not the bare model: at the recap's 5c, a bid up to 3c under
  // X gets an offer 1c above it ("pwergh", 2026-12-01: 2c under 7.24 got nothing on the bare model's 2c)
  const e = ownEdgeFor(o.kind, o.idx, o.book, o.size).edge;
  const window = Math.max(t, floorTick(0.6 * e)), step = Math.max(t, ceilTick(0.2 * e));
  const shown = APP.util.rt(o.X + 3 * t);
  const node = { step: APP.session.step, type: 'realPrice', kind: o.kind, idx: o.idx, book: !!o.book, desc, X: o.X, shown, window, stepPx: step, score: 0, outcome: 'miss', best: o.best };
  APP.script.nodes.push(node);
  logFlow(`A customer sold ${o.printSize} ${desc} at ${fmt(o.X)} elsewhere`, 'yellow');
  logCustomerAct(o.customer, `sold ${o.printSize} ${desc} at ${fmt(o.X)} elsewhere, then offered ${fmt(shown)}`);
  clearUserLevels(getCell(o.kind, o.idx, o.book)); // an old quote of yours there goes (as when you're asked again)
  postCustomerOrder({ kind: o.kind, idx: o.idx, book: o.book, side: 'ask', px: shown, size: o.size });
  snapNode(node, `A customer sold ${o.printSize} at ${fmt(o.X)} elsewhere, now offers ${fmt(shown)}`, o);
  const nothing = ask({
    text: `A customer just sold ${o.printSize} ${desc} at ${fmt(o.X)} elsewhere, and now offers <b>${fmt(shown)}</b> in ${o.size}. Any markets you'd improve?`,
    buttons: [{ label: 'No further improvements', value: 'nothing' }],
  }).then(() => ({ type: 'nothing' }));
  const cell = getCell(o.kind, o.idx, o.book);
  for (;;) {
    const ev = await Promise.race([nothing, waitForUser(x => x.type === 'order')]);
    if (ev.type === 'nothing') { say('No improvement made.', 'info'); return node; }
    if (!sameInstrument(ev, o) || ev.side !== 'bid') continue;
    node.bidAt = ev.px;
    snapNode(node, `You bid ${fmt(ev.px)}`, o);
    if (ev.px >= o.X - 1e-9) { // their real offer: they sell at once
      const lvl = cell.bids.find(l => Math.abs(l.px - ev.px) < 1e-9);
      const qty = Math.min(lvl ? lvl.user : 0, o.size);
      node.score = ev.px <= o.X + 1e-9 ? 1 : 0.5; // exactly their price is the most you needed to pay
      node.outcome = 'traded';
      const before = positionVector();
      customerTrade(o.kind, o.idx, o.book, cell, 'sell', qty);
      await realPriceHedge(node, ev.px, qty, before);
      return node;
    }
    if (ev.px >= o.X - window - 1e-9) { // close: they offer just above your bid
      const px2 = APP.util.rt(Math.min(shown - t, ev.px + step));
      postCustomerOrder({ kind: o.kind, idx: o.idx, book: o.book, side: 'ask', px: px2, size: o.size });
      node.secondChance = px2;
      APP.script.expectTakes = true;
      const before = positionVector();
      const pass = ask({ text: `The customer now offers <b>${fmt(px2)}</b> in ${o.size} ${desc}.`, buttons: [{ label: 'Pass', value: 'pass' }] }).then(() => ({ type: 'pass' }));
      const ev2 = await Promise.race([pass, waitForUser(x => x.type === 'take' && sameInstrument(x, o) && x.side === 'buy')]);
      APP.script.expectTakes = false;
      if (ev2.type === 'pass') { say('Passed.', 'info'); return node; }
      node.score = 0.5; node.outcome = 'secondChance';
      await realPriceHedge(node, ev2.px, ev2.qty, before);
      return node;
    }
  }
}

// Bought from the customer: hedge it into something low risk (the neighbouring option makes a vertical).
async function realPriceHedge(node, px, qty, before) {
  node.traded = { qty, px };
  node.edgeHedge = await hedgeEdge(before, qty, `You bought <b>${qty} ${node.desc}</b> at ${fmt(px)}. Hedge it: get delta neutral, or into something low risk — then press Done.`, true);
  node.hedged = node.edgeHedge.score > 0;
  noteOpenPosition(node, 'bid', qty);
}
