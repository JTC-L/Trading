// The review's workings (answers of 2026-12-02): the board as it stood at each sub-step of a step (drawn into the
// feedback PDF), and, for every market the user is asked for, how its fair value and edge come out of the screen,
// spelled out with the numbers. Both are taken when the question is asked, so they show what the user saw.

// ---- the board at a moment -----------------------------------------------------------------------

// Every market as it stands: the best price either side from other participants (and its size), and the user's own
// orders. `focus`: the market the step is about (outlined in the drawing).
function captureBoard(label, focus) {
  const best = (arr) => { const l = arr.find(x => x.size > 0); return l ? { px: l.px, size: l.size } : null; };
  const mine = (arr) => { const l = arr.find(x => x.user > 0); return l ? { px: l.px, size: l.user } : null; };
  const cells = {};
  allCells().forEach(({ kind, idx, cell, book }) => {
    if (!cell) return;
    const c = { bid: best(cell.bids), ask: best(cell.asks), myBid: mine(cell.bids), myAsk: mine(cell.asks), asked: !!cell.rfqSide };
    if (c.bid || c.ask || c.myBid || c.myAsk || c.asked) cells[`${kind}_${idx}_${book ? 1 : 0}`] = Object.assign(c, { kind, idx, book: !!book, desc: describeInstrument(kind, idx, book) });
  });
  return {
    label, step: APP.session.step, strikes: APP.market.strikes.slice(), future: isFutureMode(), cells,
    focus: focus ? `${focus.kind}_${focus.idx}_${focus.book ? 1 : 0}` : null,
  };
}
function snapNode(node, label, focus) {
  if (!node) return;
  (node.snaps = node.snaps || []).push(captureBoard(label, focus));
}

// ---- the workings ----------------------------------------------------------------------------------

const f4 = (x) => fmt4(x);
const legName = (l) => describeInstrument(l.kind, l.idx, l.book);
const wTxt = (w) => Math.abs(w - 1) < 1e-9 ? '' : `${+w.toFixed(3)} × `;

// One side of an implied market, as a sum: "buy the 55 Put at 3.21, buy the Future at 55.03, and the strike (-55.00):
// 3.21 + 55.03 - 55.00 = 3.24". `gets`: true for the bid (what selling it synthetically brings in).
function impliedSum(legs, total, gets) {
  let sum = 0;
  const terms = legs.map((l, i) => {
    const sg = (l.side === 'sell') === gets ? 1 : -1;
    sum += sg * l.w * l.px;
    return `${i === 0 ? (sg > 0 ? '' : '−') : (sg > 0 ? ' + ' : ' − ')}${wTxt(l.w)}${fmt(l.px)}`;
  });
  const k = total - sum;
  const kTxt = Math.abs(k) > 1e-9 ? `${k > 0 ? ' + ' : ' − '}${f4(Math.abs(k))}` : '';
  const what = legs.map(l => `${l.side} ${wTxt(l.w)}the ${legName(l)} at ${fmt(l.px)}`).join(', ');
  return `${what}${Math.abs(k) > 1e-9 ? `; the strikes add ${k > 0 ? '+' : '−'}${f4(Math.abs(k))}` : ''}. ${terms.join('')}${kTxt} = ${f4(total)}`;
}

const riskTxt = (r) => `${Math.round(Math.abs(r.delta))} delta, ${(+(r.vegaRisk != null ? r.vegaRisk : Math.abs(r.vega))).toFixed(1)} vega at risk`;

// The lines for a market the user is asked for, worked out from the screen as it is now. `B`: edgeBestFor (edge
// mode) or bestFor (arbitrage mode).
function explainBest(kind, idx, book, lots, B) {
  const quotes = screenQuotes(), desc = describeInstrument(kind, idx, book), lines = [];
  const im = impliedMarket(kind, idx, book, quotes);
  const pm = (side) => side === 'bid' ? 'bid' : 'offer';
  // what the screen implies (the arbitrage, if it makes money)
  if (im.bidLegs) lines.push(`Selling the ${desc} synthetically (what a bid can hedge against): ${impliedSum(im.bidLegs, im.bid, true)}.`);
  if (im.askLegs) lines.push(`Buying the ${desc} synthetically (what an offer can hedge against): ${impliedSum(im.askLegs, im.ask, false)}.`);
  if (!im.bidLegs && !im.askLegs) lines.push(`Nothing on the screen prices the ${desc}.`);
  if (B.theo == null) { // arbitrage mode: the best market is a tick inside what the screen implies
    lines.push(`Every fill must hedge at a profit: the best market is a tick inside that, ${fmt(B.bid)} / ${fmt(B.ask)}.`);
    return lines;
  }
  // theo
  if (im.bid != null && im.ask != null) lines.push(`Theo: the middle of that, (${f4(im.bid)} + ${f4(im.ask)}) / 2 = ${f4(B.theo0)}${B.deflect ? `, deflected ${B.deflect > 0 ? 'up' : 'down'} ${f4(Math.abs(B.deflect))} for your open position: ${f4(B.theo)}` : ''}.`);
  else lines.push(`Theo ${f4(B.theo0)}: the screen only prices one side, so ${isVertical(kind) ? 'the start-of-day mid' : 'its own market\'s mid, or the model'}${B.deflect ? `; deflected to ${f4(B.theo)}` : ''}.`);
  // its own edge
  const rX = unitRisk(kind, idx), bq = B.ownBench;
  if (bq) {
    const sz = benchSize(bq), hw = (bq.ask - bq.bid) / 2, rB = unitRisk(bq.kind, bq.idx);
    const ratio = edgeForRisk(rX, lots) / edgeForRisk(rB, sz);
    lines.push(`Its own edge: the ${legName(bq)} shows ${fmt(bq.bid)} / ${fmt(bq.ask)} in ${sz}, ${f4(hw)} a side. By the model the ${desc} (${riskTxt(rX)}) in ${lots} needs ${ratio.toFixed(2)} times what the ${legName(bq)} (${riskTxt(rB)}) in ${sz} does: ${f4(hw)} × ${ratio.toFixed(2)} = ${f4(B.own)}.`);
  } else lines.push(`Its own edge: nothing comparable shows, so the model's ${f4(B.own)} (${riskTxt(rX)}, ${lots} lots).`);
  // low-risk hedges
  const lb = B.lowRiskBench;
  ['bid', 'ask'].forEach(side => {
    const h = (B.hedges[side] || [])[0];
    if (!h) return;
    const th = theoFor(h.kind, h.idx, h.book, quotes), cross = h.side === 'buy' ? h.px - th : th - h.px;
    const structure = h.need - Math.max(0, cross), f = isOutright(h.kind) ? LEGGED_STRUCTURE_FACTOR : 1;
    lines.push(`Low-risk hedge for your ${pm(side)}: ${h.side} the ${legName(h)} at ${fmt(h.px)} (theo ${f4(th)}, ${f4(Math.max(0, cross))} to cross). What's left (${riskTxt(h.risk)}) is low risk; its edge comes from the ${lb ? `${legName(lb)} (${fmt(lb.bid)} / ${fmt(lb.ask)} in ${benchSize(lb)})` : 'benchmark'}${f > 1 ? ', doubled as it\'s legged through an option' : ''}: ${f4(structure)}. In all ${f4(Math.max(0, cross))} + ${f4(structure)} = ${f4(h.need)}.`);
  });
  if (!(B.hedges.bid || []).length && !(B.hedges.ask || []).length) {
    lines.push(!lb ? 'No low-risk hedge counts: no low-risk market shows in 5 times your size, so a vertical\'s edge isn\'t known.'
      : 'No low-risk hedge counts: what it would leave has no known value (the theo isn\'t narrow or in 5 times your size, and the vertical neither shows nor showed at the start).');
  }
  // theo-crossing routes
  ['bid', 'ask'].forEach(side => {
    const r = (B.cross[side] || [])[0];
    if (!r) return;
    lines.push(`Crossing theo for your ${pm(side)}: ${r.legs.map(l => `${l.side} the ${legName(l)} at ${fmt(l.px)}`).join(', ')} gains ${f4(r.gain)}, and what's left needs ${f4(r.req)}: as far as ${fmt(crossRoutePrice(side, B.theo, r))}.`);
  });
  // the answer
  const why = (side) => ({ arb: 'the arbitrage', lowRisk: 'the low-risk hedge', cross: 'crossing theo', none: 'its own edge' })[B.how[side]];
  const band = (side) => {
    if (B.how[side] === 'arb') { // the arbitrage's price, or tighter with at least half the edge it needs
      const lim = side === 'bid' ? B.theo - 0.5 * B.req[side] : B.theo + 0.5 * B.req[side];
      return (side === 'bid' ? lim > B[side] + 1e-9 : lim < B[side] - 1e-9) ? `${pm(side)} ${fmt(B[side])}, or tighter as far as ${f4(lim)}` : `${pm(side)} ${fmt(B[side])}`;
    }
    const r = B.how[side] === 'cross' ? B.crossRoute[side] : null;
    const th = r ? (side === 'bid' ? B.theo + r.gain : B.theo - r.gain) : B.theo, req = r ? r.req : B.req[side];
    const mode = sideMode(B, side), t = tickSize();
    if (mode !== 'band') { // from the best price (the least edge needed) to 2 ticks wider for a vertical, 1 for a fly
      const k = mode === 'fly' ? 1 : 2, far = side === 'bid' ? B[side] - k * t : B[side] + k * t;
      const lo = B.reqLo && B.reqLo[side] != null ? B.reqLo[side] : null; // legged through an option: the undoubled edge
      const near = lo != null ? (side === 'bid' ? Math.floor((th - lo) / t + 1e-9) * t : Math.ceil((th + lo) / t - 1e-9) * t) : B[side];
      return `${pm(side)} ${fmt(far)} to ${fmt(near)}, best ${fmt(B[side])} (into a ${mode}: ${lo != null ? 'the structure\'s edge at least, double it just right, ' : 'the least edge needed, '}up to ${k} tick${k > 1 ? 's' : ''} more)`;
    }
    const lo = side === 'bid' ? th - 1.5 * req : th + 0.5 * req, hi = side === 'bid' ? th - 0.5 * req : th + 1.5 * req;
    return `${pm(side)} ${f4(lo)} to ${f4(hi)} (half to one and a half times the edge needed)`;
  };
  lines.push(`Best: ${fmt(B.bid)} (${why('bid')}) / ${fmt(B.ask)} (${why('ask')}). Right: ${band('bid')}, ${band('ask')}.`);
  return lines;
}
