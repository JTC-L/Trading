// Cross-strike replication solver for the scripted simulation (futures mode).
//
// arb.js works one strike at a time. A scripted session needs more: a strangle priced through a straddle,
// a vertical and another strike's put; a box out of a put, a put and a call spread. So every instrument is
// written in one basis — the future F and the put at each strike P_0..P_{n-1} — plus a constant:
//     value = v[0]*F + v[1+i]*P_i + ... + c
// (a call is P + F - K, a straddle 2P + F - K, a call spread C_i - C_j, and so on). Payoffs at expiry of F and
// of puts at distinct strikes are linearly independent, so a position is flat (no difference in payoff at
// expiry) exactly when its basis vector is zero.
//
// The cheapest way to buy an instrument out of what's showing is then a small linear programme: choose how
// much of each quote to buy (at its offer) or sell (at its bid) so the package's vector equals the target's,
// at the least cost. Solved with a bounded two-phase simplex below.

const SOLVER_EPS = 1e-9;
const SOLVER_MAX_UNITS = 4; // per unit of target: keeps the programme bounded even if the screen has an arb

// ---- instrument vectors ----------------------------------------------------------

function solverDim() { return APP.market.strikes.length + 1; }

// {v, c} for one unit of an instrument (futures mode). null if the instrument has no vector here.
function replVector(kind, idx) {
  const s = APP.market.strikes, v = new Array(solverDim()).fill(0);
  const rc = isFutureMode() ? 0 : APP.market.rc; // with a stock, C - P = S - K + r/c
  let c = 0;
  const call = (i, w) => { v[0] += w; v[1 + i] += w; c -= w * (s[i] - rc); };
  const put = (i, w) => { v[1 + i] += w; };
  switch (kind) {
    case 'stock': v[0] = 1; break;
    case 'put': put(idx, 1); break;
    case 'call': call(idx, 1); break;
    case 'straddle': call(idx, 1); put(idx, 1); break;
    case 'callSpread': call(idx, 1); call(idx + 1, -1); break;
    case 'putSpread': put(idx + 1, 1); put(idx, -1); break;
    case 'callSpreadWide': { const [i, j] = decodePair(idx); call(i, 1); call(j, -1); break; }
    case 'putSpreadWide': { const [i, j] = decodePair(idx); put(j, 1); put(i, -1); break; }
    case 'strangle': { const [i, j] = decodePair(idx); put(i, 1); call(j, 1); break; }
    case 'riskReversal': {
      const [i, j] = decodePair(idx);
      const w = riskReversalCallsOver(idx) ? 1 : -1; // (C+): long the call, short the put; (P+) the other way
      call(j, w); put(i, -w);
      break;
    }
    case 'butterfly': { const [i, j, k] = decodeTriple(idx); call(i, 1); call(j, -2); call(k, 1); break; }
    case 'condor': { const [i, j, k, l] = decodeQuad(idx); call(i, 1); call(j, -1); call(k, -1); call(l, 1); break; }
    // stock-mode structures, quoted strike-relative: P+S is the call less r/c (stock + put - K); B/W the put plus
    // r/c; a combo the call less the put (calls over) or the other way round
    case 'ps': v[0] += 1; put(idx, 1); c -= s[idx]; break;
    case 'bw': put(idx, 1); c += rc; break;
    case 'combo': { const w = comboCallsOver(idx) ? 1 : -1; call(idx, w); put(idx, -w); break; }
    default: return null;
  }
  return { v, c };
}

// ---- what's on the screen ----------------------------------------------------------

// The best price other participants are showing on each side of every market (a level that is only the
// user's own order can't be traded against). `exclude`: a predicate on {kind, idx, book} to leave out.
function screenQuotes(exclude) {
  const out = [];
  allCells().forEach(({ kind, idx, cell, book }) => {
    if (!cell || (exclude && exclude({ kind, idx, book: !!book }))) return;
    if (!replVector(kind, idx)) return;
    const b = cell.bids.find(l => l.size > 0), a = cell.asks.find(l => l.size > 0);
    if (!b && !a) return;
    out.push({
      kind, idx, book: !!book,
      bid: b ? b.px : null, bidSize: b ? b.size : 0,
      ask: a ? a.px : null, askSize: a ? a.size : 0,
    });
  });
  return out;
}

const sameInstrument = (a, b) => a.kind === b.kind && a.idx === b.idx && !!a.book === !!b.book;

// ---- bounded simplex ----------------------------------------------------------------

// Minimise cost·x subject to A x = b and 0 <= x <= ub. Returns {x, obj} or null if infeasible.
// Dense tableau, Bland's rule (the programmes here are tiny, so clarity beats speed).
function lpMinimize(cost, A, b, ub) {
  const n = cost.length, m = A.length;
  const N = 2 * n + m; // x, upper-bound slacks, artificials
  const rows = [], basis = [];
  for (let i = 0; i < m; i++) {
    const sg = b[i] < 0 ? -1 : 1;
    const r = new Array(N + 1).fill(0);
    for (let j = 0; j < n; j++) r[j] = sg * A[i][j];
    r[2 * n + i] = 1;
    r[N] = sg * b[i];
    rows.push(r); basis.push(2 * n + i);
  }
  for (let j = 0; j < n; j++) {
    const r = new Array(N + 1).fill(0);
    r[j] = 1; r[n + j] = 1; r[N] = ub[j];
    rows.push(r); basis.push(n + j);
  }

  const pivot = (pr, pc) => {
    const p = rows[pr][pc];
    for (let k = 0; k <= N; k++) rows[pr][k] /= p;
    rows.forEach((r, i) => {
      if (i === pr || Math.abs(r[pc]) < SOLVER_EPS) return;
      const f = r[pc];
      for (let k = 0; k <= N; k++) r[k] -= f * rows[pr][k];
    });
    basis[pr] = pc;
  };
  const run = (c, allowed) => {
    for (let iter = 0; iter < 5000; iter++) {
      let enter = -1;
      for (let j = 0; j < N && enter < 0; j++) {
        if (!allowed(j) || basis.includes(j)) continue;
        let z = c[j];
        rows.forEach((r, i) => { z -= c[basis[i]] * r[j]; });
        if (z < -SOLVER_EPS) enter = j;
      }
      if (enter < 0) return true;
      let leave = -1, best = Infinity;
      rows.forEach((r, i) => {
        if (r[enter] <= SOLVER_EPS) return;
        const ratio = r[N] / r[enter];
        if (ratio < best - SOLVER_EPS || (Math.abs(ratio - best) <= SOLVER_EPS && basis[i] < basis[leave])) { best = ratio; leave = i; }
      });
      if (leave < 0) return false; // unbounded (can't happen with every x bounded)
      pivot(leave, enter);
    }
    return false;
  };

  // phase 1: drive the artificials to zero
  const c1 = new Array(N).fill(0);
  for (let i = 0; i < m; i++) c1[2 * n + i] = 1;
  run(c1, () => true);
  const infeas = rows.reduce((s, r, i) => s + (basis[i] >= 2 * n ? r[N] : 0), 0);
  if (infeas > 1e-7) return null;
  // an artificial left in the basis at zero would be free to grow in phase 2 (it can't enter, but nothing stops it
  // rising once in), breaking A x = b: pivot each one out on any real column (a row with none is redundant)
  rows.forEach((r, i) => {
    if (basis[i] < 2 * n) return;
    for (let j = 0; j < 2 * n; j++) if (!basis.includes(j) && Math.abs(r[j]) > 1e-7) { pivot(i, j); return; }
  });
  // phase 2: the real objective, artificials barred from re-entering
  const c2 = new Array(N).fill(0);
  for (let j = 0; j < n; j++) c2[j] = cost[j];
  if (!run(c2, j => j < 2 * n)) return null;
  const x = new Array(n).fill(0);
  rows.forEach((r, i) => { if (basis[i] < n) x[basis[i]] = r[N]; });
  // (a check: the answer must meet every constraint)
  if (A.some((row, i) => Math.abs(row.reduce((s, a, j) => s + a * x[j], 0) - b[i]) > 1e-6) || x.some((xi, j) => xi < -1e-7 || xi > ub[j] + 1e-7)) return null;
  return { x, obj: x.reduce((s, xi, j) => s + xi * cost[j], 0) };
}

// ---- replication ----------------------------------------------------------------------

// The cheapest way to put on the vector {v, c} out of `quotes`: buy some at their offers, sell some at their
// bids. Returns {cost, legs:[{kind, idx, book, side, w, px}]} or null if it can't be built from the screen.
// `unitsPerLot` (optional): how many units of `target` one lot (one option-sized lot of 100) is — given, each leg
// is held to the size actually showing, as a trader hedging a real position would be.
function cheapestPackage(target, quotes, unitsPerLot) {
  const cols = [], cost = [], ub = [];
  const cap = (q, size) => unitsPerLot ? size * lotsPerContract(q.kind) / unitsPerLot : SOLVER_MAX_UNITS;
  quotes.forEach(q => {
    const r = replVector(q.kind, q.idx);
    if (q.ask != null) { cols.push({ q, side: 'buy', v: r.v, px: q.ask }); cost.push(q.ask - r.c); ub.push(cap(q, q.askSize)); }
    if (q.bid != null) { cols.push({ q, side: 'sell', v: r.v.map(x => -x), px: q.bid }); cost.push(-q.bid + r.c); ub.push(cap(q, q.bidSize)); }
  });
  if (!cols.length) return target.v.every(x => Math.abs(x) < SOLVER_EPS) ? { cost: target.c, legs: [] } : null;
  const A = target.v.map((_, d) => cols.map(col => col.v[d]));
  const sol = lpMinimize(cost, A, target.v, ub);
  if (!sol) return null;
  const legs = [];
  sol.x.forEach((w, j) => {
    if (w < 1e-7) return;
    const { q, side, px } = cols[j];
    legs.push({ kind: q.kind, idx: q.idx, book: q.book, side, w, px });
  });
  return { cost: target.c + sol.obj, legs };
}

// The tightest market the other books imply for an instrument: `ask` is what it costs to buy it synthetically,
// `bid` what you get for selling it synthetically. Either may be null (can't be built from the screen).
function impliedMarket(kind, idx, book, quotes) {
  const t = replVector(kind, idx);
  if (!t) return { bid: null, ask: null };
  const others = (quotes || screenQuotes()).filter(q => !sameInstrument(q, { kind, idx, book }));
  const buy = cheapestPackage(t, others);
  const sell = cheapestPackage({ v: t.v.map(x => -x), c: -t.c }, others);
  return {
    ask: buy ? buy.cost : null, askLegs: buy ? buy.legs : null,
    bid: sell ? -sell.cost : null, bidLegs: sell ? sell.legs : null,
  };
}

// The best market the user can show and still hedge every fill at a strictly positive profit: one tick
// inside the arbitrage on each side (a 2:1 replication can land on a half tick, e.g. 5.445 -> 5.44).
function perfectMarket(kind, idx, book, quotes) {
  const im = impliedMarket(kind, idx, book, quotes);
  const t = tickSize();
  const bid = im.bid != null ? Math.round(Math.floor(im.bid / t - 1e-6) * t * 100) / 100 : null;
  const ask = im.ask != null ? Math.round(Math.ceil(im.ask / t + 1e-6) * t * 100) / 100 : null;
  return { bid, ask, implied: im };
}

// Weights are per unit of price, i.e. per option-sized lot (100). A future with a bigger multiplier covers
// that many more lots per contract: one 500 future hedges five option lots' worth of delta.
function lotsPerContract(kind) { return kind === 'stock' ? delta1Multiplier() / OPTION_MULTIPLIER : 1; }

// Hedges are in whole lots of every leg. The smallest number of lots of the target a package hedges exactly:
// a 2:1 straddle hedge needs an even number of options; a future of 1,000 (ten option lots of delta) needs
// the futures leg in multiples of ten.
function hedgeGranularity(legs) {
  const gcd = (a, b) => b ? gcd(b, a % b) : a;
  let g = 1;
  (legs || []).forEach(l => {
    const perLot = l.w / lotsPerContract(l.kind); // contracts of this leg per lot of the target
    let m = 1;
    while (m < 1000 && Math.abs(m * perLot - Math.round(m * perLot)) > 1e-6) m++;
    g = g * m / gcd(g, m);
  });
  return g;
}
// The most lots, up to `qty`, that the package hedges in whole lots.
function hedgeableLots(qty, legs) { const g = hedgeGranularity(legs); return Math.floor(qty / g + 1e-9) * g; }

// How many lots of the target a package can hedge, given the size showing on each of its legs (in whole lots).
function packageCapacity(legs) {
  let cap = Infinity;
  (legs || []).forEach(l => {
    const cell = getCell(l.kind, l.idx, l.book);
    const lvl = cell && (l.side === 'buy' ? cell.asks : cell.bids).find(x => x.size > 0);
    cap = Math.min(cap, lvl ? lvl.size * lotsPerContract(l.kind) / l.w : 0);
  });
  return cap === Infinity ? 0 : hedgeableLots(Math.floor(cap + 1e-9), legs);
}

// The most profitable riskless package on the screen right now, or null if there is none. The programme
// scales an arb up to the cap, so it's scaled back down until its smallest leg is one unit:
// {profit, legs} for that package.
function findScreenArb(quotes) {
  const zero = { v: new Array(solverDim()).fill(0), c: 0 };
  const p = cheapestPackage(zero, quotes || screenQuotes());
  if (!p || p.cost > -1e-7 || !p.legs.length) return null;
  const unit = Math.min(...p.legs.map(l => l.w));
  return { profit: -p.cost / unit, legs: p.legs.map(l => Object.assign({}, l, { w: l.w / unit })) };
}

// ---- the user's position -----------------------------------------------------------

// The position's basis vector (in shares: a contract is 100). Flat means it's all zero.
function positionVector() {
  const s = APP.market.strikes, v = new Array(solverDim()).fill(0);
  APP.position.legs.forEach(l => {
    if (l.type === 'stock') { v[0] += l.qty; return; }
    const i = s.indexOf(l.strike);
    if (i < 0) return;
    v[1 + i] += l.qty * 100;
    if (l.type === 'call') v[0] += l.qty * 100;
  });
  return v;
}
function isFlat() { return positionVector().every(x => Math.abs(x) < 1e-6); }
