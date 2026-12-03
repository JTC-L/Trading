// The building blocks a scripted step is made of (README.md, "Simulation"). So far:
//   standardPattern — ask for a market, judge it against the best one the screen allows, up to three tries,
//                     trade with the user if they got there on the first or second, then have them hedge.
//   mistakeFlow     — a market that can't be hedged at a profit gets traded; the user flattens with the
//                     payoff chart hidden, says exactly what they lost per lot, and the markets are put back.
//   hedgeUntilFlat  — wait until the user has completed the other legs (or says they can't).
//   crossingPattern — a customer posts an order through fair; the user should improve another market so
//                     they can leg against it, and is traded with if they give up at least half the edge.
//   mayRewardImprovement — the guard every improvement reward goes through.

// The widest market the user may show: 0.3 at a 0.01 tick, 1.5 at 0.05, 3 at 0.10.
function scriptedMaxWidth() { const t = tickSize(); return t >= 0.1 - 1e-9 ? 3 : (t >= 0.05 - 1e-9 ? 1.5 : 0.3); }

const VERY_WIDE_TICKS = 5; // more than this many ticks outside the best market on a side: no trade, whatever

// ---- the request box --------------------------------------------------------------------

function armRequest(kind, idx, book, size) {
  if (book && !ensureSpreadBookSlot(kind, idx)) return false;
  const cell = getCell(kind, idx, book);
  clearUserLevels(cell); // asked again: your new market replaces whatever you had there
  cell.rfqSide = 'both';
  cell.rfqVolume = size;
  cell._refBid = null; cell._refAsk = null;
  cell._domRfq = false;
  syncCell(cell);
  APP.session.rfqActive = { type: 'board', kind, idx, book: !!book };
  const asked = (APP.script.asked = APP.script.asked || {}), key = rewardKey(kind, idx, book);
  (asked[key] = asked[key] || []).push(APP.session.step); // (templates.js: recentlyAsked)
  renderAll();
  flashCell(kind, idx, book, 'red');
  return true;
}

// Takes the user's own orders off a cell (between tries, the old quote goes before the new one is asked for).
function clearUserLevels(cell) {
  cell.bids.forEach(l => { l.user = 0; });
  cell.asks.forEach(l => { l.user = 0; });
  cell.bids = cell.bids.filter(l => l.size > 0);
  cell.asks = cell.asks.filter(l => l.size > 0);
  syncCell(cell);
}

// The request box's Confirm. An invalid market (not on the tick, too wide...) is sent back with an error and
// doesn't count as a try; a valid one rests on the board as the user's orders and goes to the step's script.
function scriptedSubmitMarket(kind, idx, book, bid, ask, bidSize, askSize) {
  if (!running()) return { error: 'Session is not running.' };
  const cell = getCell(kind, idx, book);
  if (!cell || !cell.rfqSide) return { error: 'Nobody is asking for this market.' };
  if (APP.session.boardFrozen) return { error: "You're on the phone to the broker: give them your price in the IDB panel first." }; // idb.js
  if (isNaN(bid) || isNaN(ask)) return { error: 'Enter both a bid and an offer.' };
  if (!Number.isInteger(bidSize) || bidSize <= 0 || !Number.isInteger(askSize) || askSize <= 0) return { error: 'Sizes must be positive whole numbers.' };
  const t = tickSize();
  if ([bid, ask].some(p => Math.abs(p / t - Math.round(p / t)) > 1e-6)) return { error: `Prices go in ticks of ${fmt(t)}.` };
  bid = APP.util.rt(bid); ask = APP.util.rt(ask);
  if (bid < 0 && !canBeNegative(kind)) return { error: 'The bid can\'t be negative.' };
  if (ask <= bid) return { error: 'The offer must be above the bid.' };
  const maxW = Math.max(scriptedMaxWidth(), cell.rfqMaxW || 0); // (wider when the screen allows nothing tighter)
  if (Math.round((ask - bid) * 100) / 100 > maxW + 1e-9) return { error: `Too wide: at most ${fmt(maxW)} wide.` };

  const cap = storeCap(kind, book);
  cell.rfqSide = null; cell.rfqVolume = null;
  insertLevel(cell, 'bid', bid, bidSize, 'user', cap);
  insertLevel(cell, 'ask', ask, askSize, 'user', cap);
  cell.markBid = null; cell.markAsk = null;
  syncCell(cell);
  APP.session.rfqActive = null;
  logFlow(`You made ${describeInstrument(kind, idx, book)} ${fmt(bid)} x${bidSize} / ${fmt(ask)} x${askSize}`, 'gray', true);
  markActivity();
  renderAll();
  emitUser({ type: 'market', kind, idx, book: !!book, bid, ask, bidSize, askSize });
  return { ok: true };
}

// ---- judging a market ---------------------------------------------------------------------

// One side of the user's market against the best the screen allows:
//   'perfect' — exactly the best price (one tick inside where the hedge stops making money)
//   'wrong'   — can't be hedged at a profit (at or through the implied price)
//   'veryWide' — more than VERY_WIDE_TICKS outside the best
//   'wide'    — hedgeable, but there was room to tighten
function judgeSide(side, px, best, implied) {
  const t = tickSize();
  if (side === 'bid') {
    if (px >= implied - 1e-9) return 'wrong';
    if (Math.abs(px - best) < 1e-9) return 'perfect';
    return best - px > VERY_WIDE_TICKS * t + 1e-9 ? 'veryWide' : 'wide';
  }
  if (px <= implied + 1e-9) return 'wrong';
  if (Math.abs(px - best) < 1e-9) return 'perfect';
  return px - best > VERY_WIDE_TICKS * t + 1e-9 ? 'veryWide' : 'wide';
}

// The best market for an instrument right now (from the other participants' prices), and how many lots each
// side could be hedged in.
function bestFor(kind, idx, book) {
  const pm = perfectMarket(kind, idx, book);
  return {
    bid: pm.bid, ask: pm.ask, impliedBid: pm.implied.bid, impliedAsk: pm.implied.ask,
    bidCap: packageCapacity(pm.implied.bidLegs), askCap: packageCapacity(pm.implied.askLegs),
    bidLegs: pm.implied.bidLegs, askLegs: pm.implied.askLegs,
  };
}

function judgeMarket(m, best) {
  const bid = judgeSide('bid', m.bid, best.bid, best.impliedBid);
  const ask = judgeSide('ask', m.ask, best.ask, best.impliedAsk);
  const verdict = (bid === 'wrong' || ask === 'wrong') ? 'wrong'
    : (bid === 'veryWide' || ask === 'veryWide') ? 'veryWide'
    : (bid === 'perfect' && ask === 'perfect') ? 'perfect' : 'wide';
  return { bid, ask, verdict };
}

// Did they show the size they could? The right size on a side is what was asked for, or less if the hedge
// can't take that much. More than the hedge can take is a mistake; less than they could is a missed chance.
function judgeSize(shown, asked, cap) {
  const right = Math.min(asked, cap);
  return shown > cap ? 'tooBig' : (shown < right ? 'tooSmall' : 'right');
}

// ---- waiting for the hedge -------------------------------------------------------------

const vecEqual = (a, b) => a.every((x, i) => Math.abs(x - b[i]) < 1e-6);

// Waits until the position is back to `target` (its basis vector: what it was before the fill), i.e. the
// fill is fully hedged — or the user says they can't. Resolves true if hedged.
async function hedgeUntilFlat(target, text) {
  if (vecEqual(positionVector(), target)) return true;
  APP.script.hedgeTarget = target; // (what flat means right now: also lets an automated player find it)
  APP.script.expectTakes = true;   // takes now are part of the step
  const takes = [];                // the markets hedged through (customers.js: impactAfterHedge)
  APP.script.lastHedgeTakes = takes;
  const flat = waitForUser(ev => { if (ev.type === 'take') takes.push(ev); return (ev.type === 'take' || ev.type === 'order') && vecEqual(positionVector(), target); }).then(() => 'flat');
  const gaveUp = ask({ text, tone: 'warn', buttons: [{ label: 'I can\'t flatten', value: 'giveUp' }] }).then(r => r.value);
  const how = await Promise.race([flat, gaveUp]);
  APP.script.hedgeTarget = null;
  APP.script.expectTakes = false;
  return how === 'flat';
}

// ---- improvement rewards ---------------------------------------------------------------
// A trade for improving a market only ever comes from a step's script (piece 5), never just for tightening.
// And once an improvement on one side of an instrument has been rewarded, improving the other side of it
// gets nothing: otherwise you could bid and offer inside the market and be filled on both, over and over.

function rewardKey(kind, idx, book) { return `${kind}_${idx}_${book ? 1 : 0}`; }

function mayRewardImprovement(kind, idx, book, side) {
  const done = APP.script.rewarded[rewardKey(kind, idx, book)];
  return !done || done === side;
}
function noteRewardedImprovement(kind, idx, book, side) {
  APP.script.rewarded[rewardKey(kind, idx, book)] = side;
}

// ---- putting the markets back ---------------------------------------------------------------

// Everyone else's prices on every market (not the user's own orders), so they can be put back as they were.
function snapshotBoard() {
  return allCells().map(({ kind, idx, cell, book }) => ({
    kind, idx, book: !!book, staleSince: cell.staleSince, // (a stale market put back is still stale)
    bids: cell.bids.filter(l => l.size > 0).map(l => Object.assign({}, l, { user: 0 })),
    asks: cell.asks.filter(l => l.size > 0).map(l => Object.assign({}, l, { user: 0 })),
  }));
}

// "Refreshed": everyone else's prices back exactly as they were (same price, same size); the user's own
// orders stay where they are.
function restoreBoard(snap) {
  snap.forEach(s => {
    const cell = getCell(s.kind, s.idx, s.book);
    if (!cell) return;
    const mine = (arr) => arr.filter(l => l.user > 0).map(l => ({ px: l.px, user: l.user }));
    const userBids = mine(cell.bids), userAsks = mine(cell.asks);
    cell.bids = s.bids.map(l => Object.assign({}, l));
    cell.asks = s.asks.map(l => Object.assign({}, l));
    cell.staleSince = s.staleSince;
    const cap = storeCap(s.kind, s.book);
    userBids.forEach(l => insertLevel(cell, 'bid', l.px, l.user, 'user', cap));
    userAsks.forEach(l => insertLevel(cell, 'ask', l.px, l.user, 'user', cap));
    syncCell(cell);
  });
  renderAll();
}

// ---- the mistake flow --------------------------------------------------------------------
// The user showed a price that can't be hedged at a profit. A customer trades it — the step's customer if
// it's the side they want, another customer if not — and puts the same order straight back up at that price
// (trade it again and it comes back five times the size). The user flattens with the payoff chart hidden,
// then says exactly how much they lost per lot of the instrument; the chart comes back and everyone else's
// markets are put back as they were before the trade.

const COMEBACK_MULTIPLE = 5;

function setChartHidden(hidden) { APP.script.hideChart = hidden; renderAll(); }

async function mistakeFlow(node, opts, m, j, snap) {
  const { kind, idx, book } = opts;
  const cell = getCell(kind, idx, book);
  const bookSideOf = (custSide) => custSide === 'buy' ? 'ask' : 'bid';
  const storySide = opts.custSide;
  const side = storySide && j[bookSideOf(storySide)] === 'wrong' ? storySide : (j.ask === 'wrong' ? 'buy' : 'sell');
  const who = side === storySide ? 'The customer' : 'Another customer';
  const whoId = side === storySide ? opts.customer : otherCustomer(opts.customer);
  const lvl = side === 'buy' ? cell.asks[0] : cell.bids[0];
  const rec = { side, who, px: lvl.px, qty: lvl.user, customer: whoId };
  node.mistakes.push(rec);
  logCustomerAct(whoId, `${side === 'buy' ? 'bought' : 'sold'} ${lvl.user} ${node.desc} at ${fmt(lvl.px)} (your mistake)`, false);

  const before = positionVector(), ST = currentSpot(), pnlBefore = payoffAt(ST);
  rec.legsFrom = APP.position.legs.length; // (the trade's legs: the fill and everything done after it)
  if (isEdgeMode()) customerTrade(kind, idx, book, cell, side, lvl.user); // (no order put back: nothing to flatten against)
  else pickOffLevel(kind, idx, book, side, lvl.user);
  const verb = side === 'buy' ? 'bought' : 'sold';
  snapNode(node, `${who} ${verb} ${rec.qty} at ${fmt(rec.px)} (your mistake)`, { kind, idx, book });
  const yours = side === 'buy' ? 'offer' : 'bid';
  await flattenAndGiveLoss(rec, before, pnlBefore, ST,
    `${who} ${verb} <b>${rec.qty} ${node.desc}</b> ${verb === 'bought' ? 'from' : 'to'} you at ${fmt(rec.px)} — that ${yours} ${isEdgeMode() && node.best.theo != null && node.best.how[side === 'buy' ? 'ask' : 'bid'] !== 'arb' ? 'gave up too much edge' : "couldn't be hedged at a profit"}. Flatten your position (the payoff chart is hidden until you have).`,
    isEdgeMode() ? 'Make the market again (nobody will trade with you this time).' : 'The markets are back as they were — make the market again (nobody will trade with you this time).',
    isEdgeMode() ? node.best.theo : null);
  if (!isEdgeMode()) restoreBoard(snap); // (edge mode: the markets you traded through stay as they are)
  return rec;
}

// A customer trades the user's whole order on one side of a market and puts the same order straight back up at
// that price — trade it out again and it comes back five times the size. `custSide`: 'buy' lifts the user's
// offer, 'sell' hits their bid.
function pickOffLevel(kind, idx, book, custSide, qty) {
  const cell = getCell(kind, idx, book);
  const px = (custSide === 'buy' ? cell.asks : cell.bids)[0].px;
  customerTrade(kind, idx, book, cell, custSide, qty);
  // (not if that would make a third vertical, straddle or second structure showing: scenario.js's caps)
  const back = roomToShow(kind, idx, book) ? insertLevel(cell, custSide === 'buy' ? 'bid' : 'ask', px, qty, 'cust', storeCap(kind, book)) : { placed: false };
  const put = (custSide === 'buy' ? cell.bids : cell.asks).find(l => Math.abs(l.px - px) < 1e-9);
  if (back.placed && put) { put.refresh = false; put.comeback = COMEBACK_MULTIPLE; put.origSize = qty; }
  syncCell(cell);
  renderAll();
}

// The user flattens with the payoff chart hidden, then says exactly how much they made on the whole trade, in total
// (answers of 2026-12-03: every leg, the fill and the hedges; points times lots, no multiplier). Two goes; the answer
// is shown after. `after`: what to say once it's done. Fills in rec.flattened, made, loss (= -made), answers,
// lossRight (1 or 2: which go it was right on; 0 if neither).
// Edge mode (`theo` given: Ayham's "o45vso", 2026-12-02): no exact flatten. The user hedges as after any fill (delta
// neutral, or legging into something low risk, which can be the better trade). What's left is valued as one package
// at its theo (tradeMade). (Forcing a flatten kept him trading the same outright prices over and over.)
async function flattenAndGiveLoss(rec, before, pnlBefore, ST, text, after, theo) {
  const edge = isEdgeMode() && theo != null;
  if (edge) {
    const h = await hedgeEdge(before, rec.qty, text.replace(/Flatten your position[^.]*\./, 'Hedge it: get delta neutral (legging into something low risk is fine), then press Done.'), true);
    rec.edgeHedge = h;
    rec.flattened = h.flat || h.lowRisk || h.deltaNeutral;
    if (!rec.flattened) return;
  } else {
    setChartHidden(true);
    rec.flattened = await hedgeUntilFlat(before, text);
    if (!rec.flattened) { setChartHidden(false); return; }
  }
  rec.made = Math.round(tradeMade(rec.legsFrom, before) * 1e4) / 1e4;
  rec.loss = -rec.made;
  rec.answers = [];
  for (let k = 0; k < 2; k++) {
    const r = await ask({
      text: k === 0 ? `${edge ? 'Hedged' : 'Flat'}. How much did you make on the whole trade, in total (every leg, points times lots, no multiplier; negative if you lost)?${edge ? ' Value what you\'re left with at its theo.' : ''}`
        : 'Not quite. Try again: how much did you make in total?',
      tone: k === 0 ? 'ask' : 'warn', input: { placeholder: 'e.g. -2.50' },
      buttons: [{ label: 'Answer', value: 'ok', primary: true }],
    });
    const given = parseFloat(r.input);
    rec.answers.push(given);
    if (madeRight(given, rec.made)) break;
  }
  rec.lossRight = madeRight(rec.answers[rec.answers.length - 1], rec.made) ? rec.answers.length : 0;
  setChartHidden(false);
  await ask({
    text: `${rec.lossRight ? 'Right' : 'Not quite'}: you ${rec.made >= 0 ? 'made' : 'lost'} ${fmt4(Math.abs(rec.made))} in total. ${after || ''}`,
    tone: rec.lossRight ? 'good' : 'bad', buttons: [{ label: 'Continue', value: 'ok', primary: true }],
  });
}

// What a trade made in total (answers of 2026-12-03), in points times lots (no multiplier): the cash on every leg since
// `legsFrom` (the fill and the hedges), plus what's left (the position now less `before`) valued as one package at its
// theo: the middle of what the screen implies for it as a whole (so a vertical you legged into is valued as the
// vertical). Flat, that's just the trade's P&L.
function tradeMade(legsFrom, before) {
  const legs = APP.position.legs.slice(legsFrom || 0), M = OPTION_MULTIPLIER;
  const cash = legs.reduce((t, l) => t - (l.type === 'stock' ? l.qty / M : l.qty) * l.entryPrice, 0);
  return cash + residualTheo(legs, before);
}
// The theo of what a trade leaves, `legs` (in lots: no multiplier). Flat, it's just the strikes' constant.
function residualTheo(legs, before) {
  const M = OPTION_MULTIPLIER, now = positionVector(), v = now.map((x, i) => (x - before[i]) / M);
  const rc = isFutureMode() ? 0 : APP.market.rc; // (a call is a put plus the delta-1, less the strike: replVector)
  const c = legs.reduce((t, l) => t + (l.type === 'call' ? -l.qty * (l.strike - rc) : 0), 0);
  const scale = Math.max(...v.map(Math.abs));
  if (scale < 1e-9) return c; // flat: what's left is just the strikes (a conversion is worth its strike)
  const q = screenQuotes(), t = { v: v.map(x => x / scale), c: c / scale };
  const buy = cheapestPackage(t, q), sell = cheapestPackage({ v: t.v.map(x => -x), c: -t.c }, q);
  if (buy && sell) return scale * (buy.cost - sell.cost) / 2; // (sell.cost is minus what selling it brings in)
  // nothing prices it both ways: its fair value
  return legs.reduce((t2, l) => t2 + (l.type === 'stock' ? l.qty / M * currentSpot() : l.qty * (l.type === 'call' ? fairCall(l.strike) : fairPut(l.strike))), 0);
}
// Right to the cent (a mid can land on a half tick: the nearest cent either way is fine).
function madeRight(given, made) { return isFinite(given) && Math.abs(given - made) <= 0.0051 + 1e-9; }

// Up to 4 decimals without trailing zeros past the cent: 0.01, 0.005, 0.0125.
function fmt4(x) { const s = (Math.round(x * 1e4) / 1e4).toFixed(4); return s.replace(/(\.\d\d\d*?)0+$/, '$1'); }

// ---- the standard pattern ----------------------------------------------------------------
// opts: {kind, idx, book, size, custSide ('buy': the customer lifts the user's offer | 'sell': hits the bid),
//        onPerfect: 'trade' (default) | 'none' (the step does something else instead)}
// Returns the node it recorded for the review.

async function standardPattern(opts) {
  const { kind, idx, book, size } = opts;
  const desc = describeInstrument(kind, idx, book);
  const node = { step: APP.session.step, type: 'request', kind, idx, book: !!book, desc, size, tries: [], mistakes: [], score: 0, traded: false, hedged: null };
  APP.script.nodes.push(node);
  const cell = getCell(kind, idx, book);
  let mayTrade = true; // after a mistake, the retry is without being traded with

  for (let attempt = 1; attempt <= 3; attempt++) {
    uncrossForRequest(kind, idx, book); // templates.js: no stale market may leave it crossed
    // arbitrage mode: the best hedgeable market; edge mode (edge.js): theo and the edge the risk needs
    const best = isEdgeMode() ? Object.assign(edgeBestFor(kind, idx, book, size), { bidCap: Infinity, askCap: Infinity }) : bestFor(kind, idx, book);
    cell.rfqMaxW = best.bid != null && best.ask != null ? Math.round((best.ask - best.bid) * 100) / 100 : null; // the best market always fits
    const snap = snapshotBoard();
    if (attempt === 1) { node.best = best; node.calc = explainBest(kind, idx, book, size, best); } // explain.js
    // the board moved since the step chose it (stale markets corrected): nobody asks for what can't be priced
    const unaskable = best.bid == null || best.ask == null || best.bid >= best.ask - 1e-9 || (best.bid < tickSize() - 1e-9 && !canBeNegative(kind));
    if (unaskable || !armRequest(kind, idx, book, size)) { // (or no room in the spread book for it): nobody asks after all
      node.skipped = true;
      say(`No market needed in ${desc} after all.`, 'info');
      return node;
    }
    snapNode(node, attempt === 1 ? `Make me a market in ${size} ${desc}` : !mayTrade ? `Make the market again (try ${attempt})` : `Can you tighten? (try ${attempt})`, { kind, idx, book });
    // the user can always say no and move on (answers of 2026-12-01): scored as wrong
    const passed = ask({ text: attempt === 1 ? `Make me a market in <b>${size} ${desc}</b> — the red box.`
      : !mayTrade ? `Make your market in <b>${size} ${desc}</b> again.`
      : attempt === 2 ? `Can you tighten your market in <b>${desc}</b>?`
      : `Last chance: can you tighten <b>${desc}</b>?`, buttons: [{ label: attempt === 1 ? 'No market' : 'No — move on', value: 'pass' }] }).then(() => 'pass');
    const m = await Promise.race([waitForUser(ev => ev.type === 'market' && ev.kind === kind && ev.idx === idx && ev.book === !!book), passed]);
    if (m === 'pass') {
      node.passed = true;
      node.score = 0;
      cell.rfqSide = null; cell.rfqVolume = null;
      syncCell(cell);
      APP.session.rfqActive = null;
      renderAll();
      say(`No market in ${desc}.`, 'info');
      return node;
    }
    snapNode(node, `Your market: ${fmt(m.bid)} / ${fmt(m.ask)}`, { kind, idx, book });
    const j = isEdgeMode() ? judgeEdgeMarket(m, best) : judgeMarket(m, best);
    if (j.big) node.bigMistake = true; // gave up edge where there was an arbitrage
    const sizes = { bid: judgeSize(m.bidSize, size, best.bidCap), ask: judgeSize(m.askSize, size, best.askCap) };
    node.tries.push({ bid: m.bid, ask: m.ask, bidSize: m.bidSize, askSize: m.askSize, judged: j, sizes });

    if (j.verdict === 'perfect') {
      if (attempt <= 2) node.score = attempt === 1 ? 1 : 0.5;
      if (attempt <= 2 && mayTrade && opts.onPerfect !== 'none') await rewardTrade(node, opts, m);
      return node;
    }
    // a customer who isn't very price sensitive trades a market that's only a little wide, first time
    const cust = customerById(opts.customer);
    // (arbitrage mode only: in edge mode the user is asked to tighten until they're right, answers of 2026-12-02)
    if (!isEdgeMode() && j.verdict === 'wide' && attempt === 1 && cust && !cust.priceSensitive && mayTrade && opts.onPerfect !== 'none') {
      node.score = 0.5; // traded, but tighter was possible
      node.wideTraded = true;
      await rewardTrade(node, opts, m);
      return node;
    }
    if (j.verdict === 'wrong') {
      if (!mayTrade) { // after a mistake the retry isn't traded with (Ayham's "o45vso", 2026-12-02: every try was)
        clearUserLevels(cell);
        if (attempt < 3) {
          const r = await ask({ text: `That ${j.bid === 'wrong' ? 'bid' : 'offer'} still gives too much away. Nobody trades this time: try again.`, tone: 'warn', buttons: [{ label: 'Try again', value: 'ok', primary: true }, { label: 'No — move on', value: 'pass' }] });
          if (r.value === 'pass') {
            node.passed = true;
            cell.rfqSide = null; cell.rfqVolume = null; syncCell(cell); APP.session.rfqActive = null; renderAll();
            say(`No market in ${desc}.`, 'info');
            return node;
          }
        }
        continue;
      }
      await mistakeFlow(node, opts, m, j, snap);
      clearUserLevels(cell);
      mayTrade = false;
      continue;
    }
    if (j.verdict === 'veryWide') {
      node.veryWide = true;
      clearUserLevels(cell);
      if (attempt < 3) {
        const r = await ask({ text: `That's very wide: nobody trades on it.`, tone: 'warn', buttons: [{ label: 'Try again', value: 'ok', primary: true }, { label: 'No — move on', value: 'pass' }] });
        if (r.value === 'pass') { // (scored as wrong)
          node.passed = true;
          node.score = 0;
          cell.rfqSide = null; cell.rfqVolume = null;
          syncCell(cell);
          APP.session.rfqActive = null;
          renderAll();
          say(`No market in ${desc}.`, 'info');
          return node;
        }
      }
      continue;
    }
    if (attempt < 3) clearUserLevels(cell); // 'wide': ask again (the third time, it just stays up)
  }
  say(`No trade in ${desc}.`, 'info');
  return node;
}

// The customer trades the whole side they want (up to what was asked for), then the user hedges.
async function rewardTrade(node, opts, m) {
  const { kind, idx, book, size } = opts;
  const custSide = opts.custSide || (Math.random() < 0.5 ? 'buy' : 'sell');
  const cell = getCell(kind, idx, book);
  const lvl = custSide === 'buy' ? cell.asks[0] : cell.bids[0];
  if (!lvl || lvl.user <= 0) return; // they pulled it
  // the customer takes what was asked for, in a quantity the hedge can do in whole lots
  const userSide = custSide === 'buy' ? 'ask' : 'bid';
  const how = isEdgeMode() ? edgeFillHow(node.best, userSide, lvl.px) : null;
  const legs = !isEdgeMode() ? node.best[`${userSide}Legs`]
    : how === 'arb' ? node.best.arb.implied[`${userSide}Legs`]
    : how === 'cross' ? (node.best.crossRoute[userSide] || (crossRescue(userSide, lvl.px, node.best) || {}).cross || { legs: [] }).legs
    : (node.best.hedges[userSide] || []).slice(0, 1);
  const qty = isEdgeMode() ? Math.min(lvl.user, size) : (hedgeableLots(Math.min(lvl.user, size), legs) || Math.min(lvl.user, size));
  const before = positionVector();
  customerTrade(kind, idx, book, cell, custSide, qty);
  node.traded = { side: custSide, qty, px: lvl.px, customer: opts.customer };
  const verb = custSide === 'buy' ? 'bought' : 'sold';
  snapNode(node, `The customer ${verb} ${qty} at ${fmt(lvl.px)}`, { kind, idx, book });
  logCustomerAct(opts.customer, `${verb} ${qty} ${node.desc} at ${fmt(lvl.px)}`);
  node.suddenMove = suddenMove(opts.customer, legs); // rarely, the hedge moves before you can react
  if (isEdgeMode()) { // delta neutral, or into something low risk (edge.js)
    node.edgeHedge = await hedgeEdge(before, qty,
      `The customer ${verb} <b>${qty} ${node.desc}</b> ${verb === 'bought' ? 'from' : 'to'} you at ${fmt(lvl.px)}.${node.suddenMove ? ` ${node.suddenMove}.` : ''} Hedge it: get delta neutral, or into something low risk — then press Done.`,
      how !== 'none', how === 'arb');
    node.hedged = node.edgeHedge.score > 0;
    noteOpenPosition(node, userSide, qty); // kept the vol? the next markets should deflect (edge.js)
  } else node.hedged = await hedgeUntilFlat(before,
    `The customer ${verb} <b>${qty} ${node.desc}</b> ${verb === 'bought' ? 'from' : 'to'} you at ${fmt(lvl.px)}.${node.suddenMove ? ` ${node.suddenMove}.` : ''} Hedge it: complete the other legs until you're flat.`);
  snapNode(node, 'After your hedge', { kind, idx, book });
  if (node.hedged) impactAfterHedge(opts.customer, APP.script.lastHedgeTakes || []);
  say(node.hedged ? `Hedged — that's locked in.` : `Left unhedged.`, node.hedged ? 'good' : 'bad');
}

// ---- a crossing order, and improving another market to leg against it ------------------------------
// A customer posts an order in one market (X) through fair value. On its own it isn't an arbitrage, but it
// moves what another market (Y) is worth: improve Y far enough and, if you're filled, you can complete the
// other legs (one of them X's order) for a profit.
//
//   Y's bid is worth improving up to `limit`: the highest tick that still hedges at a profit. Giving up at
//   least half of the edge on offer — a bid of at least cur + (limit - cur) / 2, rounded up to the tick, where
//   cur is the best bid anyone else shows — gets a customer trading with you. (Mirror image for offers.)
//   A real improvement that isn't enough: a customer shows the other side of Y at that qualifying price — a
//   second chance to do it — and not taking it is a miss.
//   Nothing improved: the customer pushes X a couple of ticks further and asks again; nothing again is a miss.

const sideSign = (side) => side === 'bid' ? 1 : -1;
const pxBetter = (side, a, b) => side === 'bid' ? a > b + 1e-9 : a < b - 1e-9;
const tickDown = (x) => { const t = tickSize(); return Math.round(Math.floor(x / t - 1e-6) * t * 100) / 100; };
const tickUp = (x) => { const t = tickSize(); return Math.round(Math.ceil(x / t + 1e-6) * t * 100) / 100; };

// The best price everyone else shows on one side of a market (not the user's own orders).
function othersBest(cell, side) {
  const l = (side === 'bid' ? cell.bids : cell.asks).find(x => x.size > 0);
  return l ? l.px : null;
}

// The band a user's order on `side` of Y must land in to be traded with — {side, cur, limit, qualify, legs,
// cap} — or null if Y can't be legged against x's order at all.
// In edge mode, where there's no arbitrage band (or no room in it), legging into a vertical may still do (edge.js).
function improvementBand(ykind, yidx, ybook, side, x, quotes) {
  const arb = arbImprovementBand(ykind, yidx, ybook, side, x, quotes);
  return arb || (isEdgeMode() ? edgeImprovementBand(ykind, yidx, ybook, side, x, quotes) : null);
}

function arbImprovementBand(ykind, yidx, ybook, side, x, quotes) {
  const im = impliedMarket(ykind, yidx, ybook, quotes || screenQuotes());
  const legs = side === 'bid' ? im.bidLegs : im.askLegs;
  const implied = side === 'bid' ? im.bid : im.ask;
  if (implied == null || !legs || !legs.some(l => sameInstrument(l, x))) return null; // X isn't part of the hedge
  const limit = side === 'bid' ? tickDown(implied) : tickUp(implied); // strictly inside: a profit, however small
  const cur = othersBest(getCell(ykind, yidx, ybook), side);
  if (cur != null && !pxBetter(side, limit, cur)) return null; // no room to improve
  // half the edge from the best price showing — or, with nobody else on that side, from fair value
  const base = cur != null ? cur : fairMid(ykind, yidx);
  let qualify = limit;
  if (pxBetter(side, limit, base)) {
    const half = base + (limit - base) / 2, t = tickSize();
    qualify = side === 'bid' ? Math.round(Math.ceil(half / t - 1e-6) * t * 100) / 100 : Math.round(Math.floor(half / t + 1e-6) * t * 100) / 100;
  }
  return { side, cur, limit, qualify, legs, cap: packageCapacity(legs) };
}

// Where a user's order stands against the band: 'inBand', 'short' (a real improvement, not enough),
// 'through' (past the limit: no profit hedging it), or 'none' (not an improvement on anything relevant).
function judgeImprovement(ev, x) {
  if (sameInstrument(ev, x)) return { verdict: 'none' };
  const band = improvementBand(ev.kind, ev.idx, ev.book, ev.side, x);
  if (!band) return { verdict: 'none' };
  if (band.cur != null && !pxBetter(ev.side, ev.px, band.cur)) return { verdict: 'none', band };
  if (pxBetter(ev.side, ev.px, band.limit)) return { verdict: 'through', band };
  return { verdict: pxBetter(ev.side, band.qualify, ev.px) ? 'short' : 'inBand', band };
}

function postCustomerOrder(o) {
  if (!roomToShow(o.kind, o.idx, o.book)) return false; // at most 2 verticals, 2 straddles, 1 other structure (scenario.js)
  if (o.book && !ensureSpreadBookSlot(o.kind, o.idx)) return false;
  const cell = getCell(o.kind, o.idx, o.book);
  const r = insertLevel(cell, o.side, o.px, o.size, 'cust', storeCap(o.kind, o.book));
  syncCell(cell);
  logFlow(`Customer ${o.side === 'bid' ? 'bid' : 'offered'} ${fmt(o.px)} x${o.size} in ${describeInstrument(o.kind, o.idx, o.book)}`, 'green');
  flashCell(o.kind, o.idx, o.book, 'green');
  renderAll();
  return r.placed;
}

// Moves a resting customer order to a new price (the nudge).
function moveCustomerOrder(o, px) {
  const cell = getCell(o.kind, o.idx, o.book);
  const arr = o.side === 'bid' ? cell.bids : cell.asks;
  const at = arr.findIndex(l => Math.abs(l.px - o.px) < 1e-9 && l.size > 0);
  if (at >= 0) { arr[at].size = Math.max(0, arr[at].size - o.size); if (arr[at].size <= 0 && arr[at].user <= 0) arr.splice(at, 1); }
  syncCell(cell);
  o.px = px;
  postCustomerOrder(o);
}

// The furthest a customer order in X can go without being an arbitrage on its own: a tick inside what the
// other books say X is worth, and not through X's own other side.
function crossingLimit(x) {
  const im = impliedMarket(x.kind, x.idx, x.book, screenQuotes(q => sameInstrument(q, x)));
  const cell = getCell(x.kind, x.idx, x.book);
  const oppLvl = (x.side === 'bid' ? cell.asks : cell.bids)[0]; // anyone's, the user's included: it would trade
  const opp = oppLvl ? oppLvl.px : null;
  const t = tickSize();
  const lims = [];
  if (x.side === 'bid') { if (im.ask != null) lims.push(tickDown(im.ask)); if (opp != null) lims.push(APP.util.rt(opp - t)); return lims.length ? Math.min(...lims) : null; }
  if (im.bid != null) lims.push(tickUp(im.bid)); if (opp != null) lims.push(APP.util.rt(opp + t));
  return lims.length ? Math.max(...lims) : null;
}

// opts: {x: {kind, idx, book, side ('bid' | 'ask'), px, size}, nudgeTicks (default 2), noTrade (score it,
//        but nobody trades), intended (the market the step had in mind: for the review)}. Returns the node.
async function crossingPattern(opts) {
  const x = Object.assign({}, opts.x);
  const desc = describeInstrument(x.kind, x.idx, x.book);
  const node = { step: APP.session.step, type: 'improve', x: Object.assign({ desc }, x), intended: opts.intended || null, rounds: [], score: 0, outcome: 'miss' };
  APP.script.nodes.push(node);
  postCustomerOrder(x);
  snapNode(node, `A customer ${x.side === 'bid' ? 'bids' : 'offers'} ${fmt(x.px)} in ${x.size} ${desc}`, x);
  node.customer = opts.customer;
  logCustomerAct(opts.customer, `${x.side === 'bid' ? 'bid' : 'offered'} ${fmt(x.px)} in ${x.size} ${desc}`);
  const noteBand = () => { // the band the step had in mind, for the review
    const y = opts.intended, b = y && improvementBand(y.kind, y.idx, y.book, y.side, x);
    if (b) node.intendedBand = { desc: describeInstrument(y.kind, y.idx, y.book), side: y.side, qualify: b.qualify, limit: b.limit, cur: b.cur };
  };
  noteBand();

  for (let round = 1; round <= 2; round++) {
    const r = await improveWindow(node, x, round, opts);
    node.rounds.push(r);
    if (r.result === 'rewarded') { node.score = round === 1 ? 1 : 0.5; node.outcome = round === 1 ? 'first' : 'afterNudge'; return node; }
    if (r.result === 'short') {
      const took = await secondChance(node, r);
      node.score = took && round === 1 ? 0.5 : 0;
      node.outcome = took ? 'secondChance' : 'miss';
      return node;
    }
    // nothing improved: push X further (still not an arbitrage on its own) and ask once more
    if (round === 1) {
      const lim = crossingLimit(x);
      let px = APP.util.rt(x.px + sideSign(x.side) * tickSize() * (opts.nudgeTicks || 2));
      if (lim != null && pxBetter(x.side, px, lim)) px = lim;
      if (!pxBetter(x.side, px, x.px)) break; // no room to nudge
      moveCustomerOrder(x, px);
      node.nudgedTo = px;
      logCustomerAct(opts.customer, `moved their ${x.side === 'bid' ? 'bid' : 'offer'} in ${desc} to ${fmt(px)}`);
      noteBand();
    }
  }
  say('No improvement made.', 'info');
  return node;
}

// One round: "any markets you'd improve?" Every order the user puts in is judged; the round ends on an
// improvement in the band (traded with), a relevant one that's short (second chance), or "nothing to improve".
async function improveWindow(node, x, round, opts) {
  const desc = describeInstrument(x.kind, x.idx, x.book);
  const nothing = ask({
    text: `${round === 1 ? 'A customer' : 'The customer now'} ${x.side === 'bid' ? 'bids' : 'offers'} <b>${fmt(x.px)}</b> in ${x.size} ${desc}. Any markets you'd improve?`,
    buttons: [{ label: 'No further improvements', value: 'nothing' }],
  }).then(() => ({ type: 'nothing' }));
  const others = [];
  for (;;) {
    const ev = await Promise.race([nothing, waitForUser(e => e.type === 'order')]);
    if (ev.type === 'nothing') return { result: 'nothing', others };
    const j = judgeImprovement(ev, x);
    if (j.verdict === 'inBand') {
      if (!mayRewardImprovement(ev.kind, ev.idx, ev.book, ev.side)) { others.push({ ev, verdict: 'guarded' }); continue; }
      await rewardImprovement(node, ev, j.band, opts);
      return { result: 'rewarded', ev, band: j.band, others };
    }
    if (j.verdict === 'short') return { result: 'short', ev, band: j.band, others };
    others.push({ ev, verdict: j.verdict }); // nothing to do with X (a missed opportunity if it's all they do)
  }
}

// A customer trades the user's improved order (up to what the hedge can take), then the user completes the legs.
async function rewardImprovement(node, ev, band, opts) {
  const cell = getCell(ev.kind, ev.idx, ev.book);
  const lvl = (ev.side === 'bid' ? cell.bids : cell.asks).find(l => Math.abs(l.px - ev.px) < 1e-9);
  const ydesc = describeInstrument(ev.kind, ev.idx, ev.book);
  node.improvedIn = { kind: ev.kind, idx: ev.idx, book: ev.book, side: ev.side, px: ev.px, desc: ydesc };
  if (opts.noTrade) { say('Good price.', 'good'); return; }
  const qty = hedgeableLots(Math.min(lvl ? lvl.user : 0, band.cap), band.legs);
  if (qty <= 0) return;
  const before = positionVector();
  const custSide = ev.side === 'bid' ? 'sell' : 'buy';
  customerTrade(ev.kind, ev.idx, ev.book, cell, custSide, qty);
  noteRewardedImprovement(ev.kind, ev.idx, ev.book, ev.side);
  const who = customerTaking(ev.kind, ev.idx, custSide);
  node.traded = { qty, px: ev.px, customer: who };
  logCustomerAct(who, `${custSide === 'buy' ? 'bought' : 'sold'} ${qty} ${ydesc} at ${fmt(ev.px)}`);
  snapNode(node, `A customer ${custSide === 'buy' ? 'bought' : 'sold'} ${qty} ${ydesc} at ${fmt(ev.px)} ${custSide === 'buy' ? 'from' : 'to'} you`, ev); // explain.js
  if (band.edge) { // edge mode: trade the customer's order and be left with a vertical (edge.js)
    node.edgeHedge = await hedgeEdge(before, qty,
      `A customer ${ev.side === 'bid' ? 'sold you' : 'bought'} <b>${qty} ${ydesc}</b> ${ev.side === 'bid' ? '' : 'from you '}at ${fmt(ev.px)}. Now trade the customer's order to leave something low risk — then press Done.`, true);
    node.hedged = node.edgeHedge.score > 0;
  } else node.hedged = await hedgeUntilFlat(before,
    `A customer ${ev.side === 'bid' ? 'sold you' : 'bought'} <b>${qty} ${ydesc}</b> ${ev.side === 'bid' ? '' : 'from you '}at ${fmt(ev.px)}. Complete the other legs until you're flat.`);
  if (node.hedged) impactAfterHedge(who, APP.script.lastHedgeTakes || []);
  say(node.hedged ? 'Legged — that\'s locked in.' : 'Left unhedged.', node.hedged ? 'good' : 'bad');
}

// The user improved the right market, but not far enough: a customer shows the other side of it at the
// qualifying price. Taking it (and completing the legs) is the second chance.
async function secondChance(node, r) {
  const { ev, band } = r;
  const o = { kind: ev.kind, idx: ev.idx, book: ev.book, side: ev.side === 'bid' ? 'ask' : 'bid', px: band.qualify, size: Math.max(1, band.cap) };
  postCustomerOrder(o);
  node.secondChance = Object.assign({ desc: describeInstrument(o.kind, o.idx, o.book) }, o);
  const who = customerTaking(o.kind, o.idx, o.side === 'bid' ? 'buy' : 'sell');
  logCustomerAct(who, `${o.side === 'ask' ? 'offered' : 'bid'} ${fmt(o.px)} in ${o.size} ${node.secondChance.desc}`);
  const before = positionVector();
  const pass = ask({
    text: `A customer ${o.side === 'ask' ? 'offers' : 'bids'} <b>${fmt(o.px)}</b> in ${o.size} ${node.secondChance.desc}.`,
    buttons: [{ label: 'Pass', value: 'pass' }],
  }).then(() => ({ type: 'pass' }));
  APP.script.expectTakes = true;
  const ev2 = await Promise.race([pass, waitForUser(e => e.type === 'take' && sameInstrument(e, o) && e.side === (o.side === 'ask' ? 'buy' : 'sell'))]);
  APP.script.expectTakes = false;
  if (ev2.type === 'pass') { say('Passed.', 'info'); return false; }
  node.hedged = await hedgeUntilFlat(before, `You ${ev2.side === 'buy' ? 'bought' : 'sold'} ${ev2.qty} ${node.secondChance.desc} at ${fmt(ev2.px)}. Complete the other legs until you're flat.`);
  say(node.hedged ? 'Legged — that\'s locked in.' : 'Left unhedged.', node.hedged ? 'good' : 'bad');
  return true;
}
