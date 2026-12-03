// The edge-mode ladder (README.md, "Simulation"), modelled on the live mock:
//
//   1 edgeAtm      — a market in an at-the-money option, standard size. Theo comes through a wide market in the
//                    other option at the strike; a neighbouring option is there as a low-risk hedge.
//   2 edgeLarge    — the same in large size (the edge scales with the square root of the size).
//   3 edgeRepeat   — a fill with no low-risk hedge to be had (the user keeps the vol), then the same customer asks
//                    about the neighbouring option: the user's market should deflect.
//   4 edgeRealPrice — a customer has just sold at X elsewhere, and now offers higher. Their real offer is X: a bid at
//                    or above X trades at once; a little below and they offer just above the bid.
//   5 edgeCrossing — a customer order through theo, but not by enough to trade outright; improving the neighbouring
//                    option lets the user leg into a vertical (low risk) for enough edge.
//   6 edgeNoHedge  — a market with nothing to hedge against: customers have pulled the neighbouring markets.
//   7 edgeWideVertical — a market in a wider vertical in the spread book (two or more strikes wide), priced through
//                    the options at its strikes (answers of 2026-12-01).
//
// Like the arbitrage ladder, a rung the board can't support falls back to an easier one.

// (the wider vertical comes twice: the spread book in the middle of a session as well as at the end)
const EDGE_LADDER = ['edgeAtm', 'edgeLarge', 'edgeWideVertical', 'edgeRepeat', 'edgeRealPrice', 'edgeCrossing', 'edgeNoHedge', 'edgeWideVertical'];

// A market around fair, wider than anyone would trade on: enough to price the strike, too wide to hedge through.
function wideMarket(kind, idx, lots) {
  const t = tickSize(), f = fairMid(kind, idx), e = edgePerLot(kind, idx, lots);
  const w = e + Math.max(3 * t, 2 * e);
  const bid = Math.round(Math.floor((f - w) / t) * t * 100) / 100;
  return { bid: Math.max(bid, t), ask: Math.round(Math.ceil((f + w) / t) * t * 100) / 100 };
}

// A low-risk market in size, so the edge on a low-risk hedge is known (the recap's 48/46 put spread, 2c wide in
// 500): a vertical nobody is quoting, away from strike k, LOW_RISK_BENCH_SIZE times `lots`, around fair (edge.js);
// or, with 2 verticals showing already (the cap), more size in one of those.
function ensureLowRiskBenchmark(lots, k) {
  if (lowRiskScale(lots)) return true;
  if (!APP.config.spreadsOn) return false;
  const size = niceLots(LOW_RISK_BENCH_SIZE * lots), cands = [];
  for (let i = 0; i < APP.market.strikes.length - 1; i++) {
    if (i === k || i + 1 === k) continue;
    ['callSpread', 'putSpread'].forEach(kind => { if (getCell(kind, i, false) && isEmptyCell(kind, i, false)) cands.push({ kind, idx: i }); });
  }
  for (const c of cands.sort(() => Math.random() - 0.5)) {
    addAmbient(c.kind, c.idx, false, size);
    if (lowRiskScale(lots)) return true;
  }
  // no room for another vertical (at most 2 show): customers show size in one that's up already, at its price
  const up = [];
  for (let i = 0; i < APP.market.strikes.length - 1; i++) {
    if (i === k || i + 1 === k) continue;
    ['callSpread', 'putSpread'].forEach(kind => { const c = getCell(kind, i, false); if (c && hasCust(c) && !c.rfqSide) up.push({ kind, idx: i, cell: c }); });
  }
  for (const c of up.sort(() => Math.random() - 0.5)) {
    [c.cell.bids, c.cell.asks].forEach(arr => { const l = arr.find(x => x.size > 0); if (l) { l.size = Math.max(l.size, size); l.origSize = Math.max(l.origSize || 0, size); } });
    syncCell(c.cell);
    if (lowRiskScale(lots)) return true;
  }
  return false;
}

// The neighbouring strikes of k, nearest the money first.
function neighbours(k) { const N = APP.market.strikes.length; return [k - 1, k + 1].filter(j => j >= 0 && j < N); }

// Customers pull their own markets in a cell (they can cancel their inserts). The user's orders stay.
function customersPull(kind, idx, book) {
  const cell = getCell(kind, idx, book);
  if (!cell) return;
  ['bids', 'asks'].forEach(k => { cell[k].forEach(l => { l.size = 0; }); cell[k] = cell[k].filter(l => l.user > 0); });
  syncCell(cell);
}

// A strike and option type for an edge request: the option free to ask about, theo from the other option at
// the strike (a wide market if nobody shows one). Returns {type, k} or null.
function edgeTarget(filter) {
  // something not asked for last step first (variety); the same again only if nothing else fits
  for (const fresh of [true, false]) {
    for (const k of strikesByMoney()) {
      for (const type of ['call', 'put'].sort(() => Math.random() - 0.5)) {
        if (!isEmptyCell(type, k, false) || (fresh && askedLastStep(type, k, false))) continue;
        if (filter && !filter(type, k)) continue;
        return { type, k };
      }
    }
  }
  return null;
}
function ensureTheoRoute(type, k) {
  if (!hasCust(getCell(otherType(type), k, false))) setWide(otherType(type), k);
}
// For a rung that teaches a low-risk hedge: the market theo comes from can be leaned on (answers of 2026-12-01: "we
// either need more size in those calls", or "make the market in the outrights narrower"): half the time it shows
// LOW_RISK_BENCH_SIZE times the lots, half the time it's an ordinary, narrow market.
function sizeTheoRoute(type, k, lots) {
  const kind = otherType(type), cell = getCell(kind, k, false);
  if (Math.random() < 0.5) {
    const l = cell.bids.concat(cell.asks).find(x => x.size > 0), size = l ? (l.origSize || l.size) : lots;
    customersPull(kind, k, false);
    addAmbient(kind, k, false, size);
    return;
  }
  const size = niceLots(LOW_RISK_BENCH_SIZE * lots);
  [cell.bids, cell.asks].forEach(arr => { const l = arr.find(x => x.size > 0); if (l) { l.size = Math.max(l.size, size); l.origSize = Math.max(l.origSize || 0, size); } });
  syncCell(cell);
}
function setWide(kind, idx) {
  const cell = getCell(kind, idx, false);
  const q = wideMarket(kind, idx, stdLots());
  [['bid', q.bid], ['ask', q.ask]].forEach(([side, px]) => {
    if (wouldCross(cell, side, px)) return;
    insertLevel(cell, side, px, stdLots(), 'cust', storeCap(kind, false));
    const l = (side === 'bid' ? cell.bids : cell.asks).find(x => Math.abs(x.px - px) < 1e-9);
    if (l) { l.refresh = true; l.origSize = l.size; }
  });
  syncCell(cell);
}

// A request in edge mode, sized `lots`: {kind, idx} -> the standard pattern, if the best market makes sense.
async function edgeRequest(type, k, lots, opts) {
  const B = edgeBestFor(type, k, false, lots);
  if (B.bid == null || B.ask == null || B.bid < tickSize() - 1e-9 || B.ask - B.bid > scriptedMaxWidth() + 1e-9) return null;
  renderAll();
  const pc = (opts && opts.customer != null) ? { id: opts.customer, side: customerSide(customerById(opts.customer), type, k) } : pickCustomer(type, k);
  return standardPattern({ kind: type, idx: k, book: false, size: lots, custSide: pc.side, customer: pc.id });
}

const EDGE_TEMPLATES = {
  async edgeAtm(mult) {
    const t = edgeTarget();
    if (!t) return false;
    const snap = snapshotBoard();
    ensureTheoRoute(t.type, t.k);
    neighbours(t.k).slice(0, 1).forEach(j => { if (!hasCust(getCell(t.type, j, false))) addAmbient(t.type, j, false, stdLots()); });
    const lots = niceLots(stdLots() * (mult || 1));
    if (Math.random() < 0.5 && ensureLowRiskBenchmark(lots, t.k)) sizeTheoRoute(t.type, t.k, lots); // else: hedge by arbitrage
    const node = await edgeRequest(t.type, t.k, lots);
    if (!node) { restoreBoard(snap); return false; }
    return true;
  },

  async edgeLarge() { return EDGE_TEMPLATES.edgeAtm(APP.util.choice([4, 6, 9])); },

  async edgeRepeat() {
    // two neighbouring strikes, the same option type free at both, nothing near to hedge the first with
    const t = edgeTarget((type, k) => neighbours(k).some(j => isEmptyCell(type, j, false)));
    if (!t) return false;
    const j = neighbours(t.k).find(x => isEmptyCell(t.type, x, false));
    const snap = snapshotBoard();
    neighbours(t.k).concat(neighbours(j)).forEach(s => { if (s !== t.k && s !== j) customersPull(t.type, s, false); });
    ensureTheoRoute(t.type, t.k);
    ensureTheoRoute(t.type, j);
    const pc = pickCustomer(t.type, t.k);
    const first = await edgeRequest(t.type, t.k, stdLots(), { customer: pc.id });
    if (!first) { restoreBoard(snap); return false; }
    // the same customer, the neighbouring option
    await edgeRequest(t.type, j, stdLots(), { customer: pc.id });
    return true;
  },

  async edgeRealPrice() {
    // the user buys from the customer at their real price and sells the neighbouring option: a vertical
    const t = edgeTarget((type, k) => neighbours(k).length > 0);
    if (!t) return false;
    const snap = snapshotBoard();
    ensureTheoRoute(t.type, t.k);
    const j = neighbours(t.k)[0];
    if (!hasCust(getCell(t.type, j, false))) addAmbient(t.type, j, false, stdLots());
    ensureLowRiskBenchmark(stdLots(), t.k);
    sizeTheoRoute(t.type, t.k, stdLots());
    const B = edgeBestFor(t.type, t.k, false, stdLots());
    if (B.edgeHow.bid !== 'lowRisk' || B.edgeRule.bid < tickSize() - 1e-9) { restoreBoard(snap); return false; }
    const who = customerTaking(t.type, t.k, 'sell');
    await realPricePattern({ kind: t.type, idx: t.k, book: false, X: B.edgeRule.bid, size: stdLots(), printSize: APP.util.choice([5, 9]) * stdLots(), customer: who, best: B });
    return true;
  },

  async edgeCrossing() {
    for (const k of strikesByMoney()) {
      for (const type of ['call', 'put']) {
        if (!isEmptyCell(type, k, false)) continue;
        const ys = neighbours(k).filter(j => !getCell(type, j, false).rfqSide);
        if (!ys.length) continue;
        // the markets it's priced from must be current (templates.js): stale ones at these strikes move back first
        [k].concat(ys).forEach(j => {
          ['call', 'put', 'straddle'].forEach(kd => { const c = getCell(kd, j, false); if (c && c.staleSince != null) recenterCell(kd, j, false, true); });
          ['callSpread', 'putSpread'].forEach(kd => [j - 1, j].forEach(i => { const c = i >= 0 && getCell(kd, i, false); if (c && c.staleSince != null) recenterCell(kd, i, false, true); }));
        });
        const snap = snapshotBoard();
        ensureTheoRoute(type, k);
        ys.forEach(j => { if (!hasCust(getCell(type, j, false))) addAmbient(type, j, false, stdLots()); });
        ensureLowRiskBenchmark(stdLots(), k);
        sizeTheoRoute(type, k, stdLots());
        const pc = pickCustomer(type, k);
        const x0 = { kind: type, idx: k, book: false, side: xSideFor(pc.side) };
        const ySide = x0.side === 'ask' ? 'ask' : 'bid'; // they offer X: you buy it and sell Y (improve Y's offer)
        const setup = findEdgeCrossing(x0, stdLots(), ys.map(j => ({ kind: type, idx: j, book: false, side: ySide })));
        if (!setup) { restoreBoard(snap); continue; }
        await crossingPattern({ x: setup.x, intended: setup.y, customer: pc.id });
        return true;
      }
    }
    return false;
  },

  async edgeWideVertical() {
    return wideVerticalRequest(async (kind, idx) => {
      const B = edgeBestFor(kind, idx, true, stdLots());
      if (B.bid == null || B.ask == null || B.bid < tickSize() - 1e-9 || B.ask - B.bid > scriptedMaxWidth() + 1e-9) return false;
      const pc = pickCustomer(kind, idx);
      await standardPattern({ kind, idx, book: true, size: stdLots(), custSide: pc.side, customer: pc.id });
      return true;
    });
  },

  async edgeNoHedge() {
    const t = edgeTarget();
    if (!t) return false;
    const snap = snapshotBoard();
    // customers pull what's near (they can cancel their inserts): nothing low risk to hedge with
    neighbours(t.k).forEach(j => { customersPull(t.type, j, false); customersPull(otherType(t.type), j, false); });
    ['callSpread', 'putSpread'].forEach(v => [t.k - 1, t.k].forEach(i => { if (i >= 0 && i < APP.market.strikes.length - 1) customersPull(v, i, false); }));
    customersPull('straddle', t.k, !isFutureMode());
    ensureTheoRoute(t.type, t.k);
    const B = edgeBestFor(t.type, t.k, false, stdLots());
    if (B.edgeHow.bid !== 'none' || B.edgeHow.ask !== 'none') { restoreBoard(snap); return false; }
    if (!(await edgeRequest(t.type, t.k, stdLots()))) { restoreBoard(snap); return false; }
    return true;
  },
};
