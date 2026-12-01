// The customers in a scripted session (SIMULATION-REDESIGN.md section 6, "Several customers").
//
// 2 to 5 of them, each one of: informed on vol (they know what the story does to vol and skew), informed on delta
// (what it does to the future), informed on both, or uninformed (no view: either way). Informed customers only
// exist for parts of the story that actually move. Some trade only when a price is right (price sensitive);
// others less so. Each has an impact: how much the markets they trade through react when the user hedges.
//
// Every customer action — a fill, an order through fair, taking the user's other side, a pick-off — is made by
// one of them and logged (APP.script.custActs). The user is never told who; the quiz at the end asks, trade by
// trade, whether it was informed, and then to group the trades by customer.

const CUSTOMER_TYPES = {
  vol: { parts: ['vol', 'skew'], label: 'informed on vol' },
  delta: { parts: ['future'], label: 'informed on delta' },
  both: { parts: ['future', 'vol', 'skew'], label: 'informed on both' },
  uninformed: { parts: [], label: 'uninformed' },
};

function initCustomers() {
  const moving = (APP.market.story || []).map(p => p.part);
  const volInfo = moving.includes('vol') || moving.includes('skew'), deltaInfo = moving.includes('future');
  const informed = [];
  if (volInfo) informed.push('vol');
  if (deltaInfo) informed.push('delta');
  if (volInfo && deltaInfo) informed.push('both');
  const n = APP.util.randInt(2, 5);
  const list = [];
  for (let i = 0; i < n; i++) {
    // at least one informed customer (if anything moves); the rest a mix
    const type = i === 0 && informed.length ? APP.util.choice(informed)
      : (informed.length && Math.random() < 0.55 ? APP.util.choice(informed) : 'uninformed');
    list.push({ id: i, name: String.fromCharCode(65 + i), type, priceSensitive: Math.random() < 0.6, impact: APP.util.rand(0.5, 1.5) });
  }
  APP.script.customers = list;
  APP.script.custActs = [];
}

const customerById = (id) => (APP.script.customers || []).find(c => c.id === id);
const isInformed = (c) => !!c && c.type !== 'uninformed';

// What an instrument is worth at the end of the story if only `parts` of it happen (the rest held where it is now).
function fairWithParts(kind, idx, parts) {
  const saved = { s: APP.market.stockNodes, v: APP.market.volNodes, k: APP.market.skewNodes };
  const now = APP.session.elapsedSec;
  const hold = (nodes) => [{ t: 0, val: valueAt(nodes, now) }, { t: 1e9, val: valueAt(nodes, now) }];
  if (!parts.includes('future')) APP.market.stockNodes = hold(saved.s);
  if (!parts.includes('vol')) APP.market.volNodes = hold(saved.v);
  if (!parts.includes('skew') && saved.k) APP.market.skewNodes = hold(saved.k);
  try { return fairMidAt(kind, idx, totalSteps()); } finally { APP.market.stockNodes = saved.s; APP.market.volNodes = saved.v; APP.market.skewNodes = saved.k; }
}

// Which way a customer trades an instrument: an informed one the way their part of the story takes it (a coin toss
// if it barely moves it), an uninformed one either way.
function customerSide(c, kind, idx) {
  if (!isInformed(c)) return Math.random() < 0.5 ? 'buy' : 'sell';
  const d = fairWithParts(kind, idx, CUSTOMER_TYPES[c.type].parts) - fairMid(kind, idx);
  if (Math.abs(d) < tickSize() / 4) return Math.random() < 0.5 ? 'buy' : 'sell';
  return d > 0 ? 'buy' : 'sell';
}

// How well an instrument suits a customer's view: vol customers trade vega (ATM options, straddles), delta customers
// trade delta (the future, in-the-money options, risk reversals); anyone trades anything now and then.
function suitability(c, kind, idx) {
  if (!isInformed(c)) return 1;
  const r = unitRisk(kind, idx), atm = unitRisk('call', APP.market.focus[Math.floor(APP.market.focus.length / 2)] || 0);
  const vegaShare = atm.vega > 0 ? Math.abs(r.vega) / atm.vega : 0, deltaShare = Math.abs(r.delta) / 100;
  const fit = c.type === 'vol' ? vegaShare : c.type === 'delta' ? deltaShare : Math.max(vegaShare, deltaShare);
  return 0.3 + 3 * Math.min(1, fit);
}

// The customer behind the next action in an instrument, and the side they want: {id, side}.
function pickCustomer(kind, idx) {
  const list = APP.script.customers || [];
  if (!list.length) return { id: null, side: storySide(kind, idx) };
  const c = weightedPick(list.map(x => Object.assign({}, x, { weight: suitability(x, kind, idx) })));
  return { id: c.id, side: customerSide(customerById(c.id), kind, idx) };
}

// Which way an informed customer's view takes an instrument, without a coin toss: 'buy', 'sell' or null (no view).
function customerView(c, kind, idx) {
  if (!isInformed(c)) return null;
  const d = fairWithParts(kind, idx, CUSTOMER_TYPES[c.type].parts) - fairMid(kind, idx);
  return Math.abs(d) < tickSize() / 4 ? null : (d > 0 ? 'buy' : 'sell');
}

// A customer who'd believably make a trade that's already decided (`side` in an instrument): anyone uninformed, or
// an informed customer whose view agrees. Keeps the quiz honest: an informed vol customer never sells straddles
// while the story has vol rising.
function customerTaking(kind, idx, side) {
  const ok = (APP.script.customers || []).filter(c => { const v = customerView(c, kind, idx); return !isInformed(c) || v === side || v === null; });
  if (!ok.length) return null;
  return weightedPick(ok.map(c => Object.assign({}, c, { weight: suitability(c, kind, idx) }))).id;
}

// Someone other than `id` (for a mistake traded by "another customer"), preferring the uninformed.
function otherCustomer(id) {
  const others = (APP.script.customers || []).filter(c => c.id !== id);
  if (!others.length) return id;
  const un = others.filter(c => !isInformed(c));
  return APP.util.choice(un.length ? un : others).id;
}

// A customer for an action that doesn't come from a template's choice (a pick-off): price-sensitive ones pick off.
function pickOffCustomer() {
  const list = (APP.script.customers || []).filter(c => c.priceSensitive);
  const all = APP.script.customers || [];
  return (list.length ? APP.util.choice(list) : (all.length ? APP.util.choice(all) : { id: null })).id;
}

// The record the quiz is built from: what a customer did, as the user saw it. `quiz`: false for actions that say
// nothing about a view (picking off a mispriced order, trading a mistake): they're logged, not asked about.
function logCustomerAct(id, text, quiz) {
  if (id == null || !APP.script.custActs) return;
  APP.script.custActs.push({ step: APP.session.step, customer: id, text, quiz: quiz !== false });
}

// ---- impact ------------------------------------------------------------------------------------
// After the user hedges an informed customer's fill, the markets they hedged through come back worse: whoever
// makes them knows size just went through. (An uninformed customer's flow: they refresh as they were.) Moves only
// ever widen a market, so they can't create an arbitrage.

function widenAgainst(kind, idx, book, side, ticks) {
  const cell = getCell(kind, idx, book);
  const arr = side === 'ask' ? cell.asks : cell.bids;
  const l = arr.find(x => x.size > 0 && x.refresh);
  if (!l || ticks <= 0) return null;
  const px = APP.util.rt(l.px + (side === 'ask' ? 1 : -1) * ticks * tickSize());
  if (side === 'bid' && px < tickSize() - 1e-9 && !canBeNegative(kind)) return null;
  l.px = px;
  arr.sort((a, b) => side === 'ask' ? a.px - b.px : b.px - a.px);
  syncCell(cell);
  return px;
}

// The hedge markets the user just traded through (takes during a hedge): {key: {kind, idx, book, side}}.
function impactAfterHedge(customerId, takes) {
  const c = customerById(customerId);
  if (!isInformed(c)) return;
  const seen = {};
  takes.forEach(t => {
    const key = `${t.kind}_${t.idx}_${t.book ? 1 : 0}_${t.side}`;
    if (seen[key] || t.kind === 'stock' && APP.config.certaintyMode === 'stock') return; // a fixed future doesn't move
    seen[key] = true;
    const side = t.side === 'buy' ? 'ask' : 'bid'; // they bought from the offer: the offer comes back higher
    // a vertical comes back the same, or at most a tick wider (answers of 2026-12-01)
    const ticks = isVerticalKind(t.kind) ? APP.util.randInt(0, 1) : Math.max(1, Math.round(c.impact * APP.util.randInt(1, 2)));
    const px = widenAgainst(t.kind, t.idx, t.book, side, ticks);
    if (px != null) logFlow(`The ${describeInstrument(t.kind, t.idx, t.book)} ${side === 'ask' ? 'offer' : 'bid'} comes back at ${fmt(px)}`, 'green');
  });
  renderAll();
}

// Now and then an informed customer's fill moves the market the user needs to hedge in before they can react:
// the side they need goes away a tick or two. Returns a description, or null.
function suddenMove(customerId, legs) {
  const c = customerById(customerId);
  if (!isInformed(c) || !legs || !legs.length || Math.random() > 0.15 * c.impact) return null;
  const l = APP.util.choice(legs);
  if (l.kind === 'stock' && APP.config.certaintyMode === 'stock') return null;
  const side = l.side === 'buy' ? 'ask' : 'bid';
  const px = widenAgainst(l.kind, l.idx, l.book, side, isVerticalKind(l.kind) ? 1 : APP.util.randInt(1, 2));
  if (px == null) return null;
  const text = `The ${describeInstrument(l.kind, l.idx, l.book)} ${side === 'ask' ? 'offer' : 'bid'} moved to ${fmt(px)} before you could hedge`;
  logFlow(text, 'green');
  renderAll();
  return text;
}
