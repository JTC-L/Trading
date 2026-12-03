// Off-script trading (README.md, "Simulation").
//
//   Orders: the user may put orders in freely, and is never rewarded with a trade for it. But an order that's
//   mispriced against the screen — a bid above what the other books say it costs to buy, an offer below what
//   they'd pay — is picked off by a customer, who puts the same order straight back up. The user flattens with
//   the chart hidden and says what they lost, as in the mistake flow. Orders are checked when they go in between
//   steps, at the end of every step, and at the start of the next (when the story has moved the markets).
//
//   Takes: during a step, a take only goes through when the step is waiting for one (hedging, a second chance);
//   anything else waits until the step is done. Between steps, taking a price when you were flat is off script:
//   the market is refreshed, and you must flatten. A profitable flatten (you found an arbitrage) is rewarded; one
//   you can't flatten is wrong. (Carrying a position from an earlier step, a take is just you managing it.)
//   Taking a stale market (templates.js, staleTake) corrects it and every other stale market; it's scored on
//   taking the best opportunity showing, on the step it went stale.

// The user's best order on each side of every market, if it's the best price there and mispriced: the first one
// found, as {kind, idx, book, side ('bid' | 'ask'), px, qty}, or null.
function findPickoff() {
  for (const { kind, idx, cell, book } of allCells()) {
    for (const side of ['bid', 'ask']) {
      const lvl = (side === 'bid' ? cell.bids : cell.asks)[0];
      if (!lvl || lvl.user <= 0 || !replVector(kind, idx)) continue;
      const im = impliedMarket(kind, idx, book);
      if (side === 'bid' && im.ask != null && lvl.px > im.ask + 1e-9) return { kind, idx, book: !!book, side, px: lvl.px, qty: lvl.user, implied: im.ask };
      if (side === 'ask' && im.bid != null && lvl.px < im.bid - 1e-9) return { kind, idx, book: !!book, side, px: lvl.px, qty: lvl.user, implied: im.bid };
    }
  }
  return null;
}

async function pickOffOrder(o) {
  const desc = describeInstrument(o.kind, o.idx, o.book);
  const custSide = o.side === 'bid' ? 'sell' : 'buy';
  const rec = { side: custSide, who: 'A customer', px: o.px, qty: o.qty };
  const node = { step: APP.session.step, type: 'pickedOff', desc, side: o.side, px: o.px, implied: o.implied, qty: o.qty, mistakes: [rec], score: 0 };
  APP.script.nodes.push(node);
  rec.customer = pickOffCustomer();
  logCustomerAct(rec.customer, `picked off your ${o.side === 'bid' ? 'bid' : 'offer'} of ${fmt(o.px)} in ${desc}`, false);
  const before = positionVector(), ST = currentSpot(), pnlBefore = payoffAt(ST);
  rec.legsFrom = APP.position.legs.length; // (the trade's legs: the fill and everything done after it)
  const theoPO = isEdgeMode() ? theoFor(o.kind, o.idx, o.book) : null; // (edge mode: hedge, and the edge given up against theo)
  if (isEdgeMode()) customerTrade(o.kind, o.idx, o.book, getCell(o.kind, o.idx, o.book), custSide, o.qty);
  else pickOffLevel(o.kind, o.idx, o.book, custSide, o.qty);
  snapNode(node, `A customer ${custSide === 'buy' ? 'bought' : 'sold'} ${o.qty} at ${fmt(o.px)}: your ${o.side === 'bid' ? 'bid' : 'offer'} was picked off`, o); // explain.js
  await flattenAndGiveLoss(rec, before, pnlBefore, ST,
    `A customer ${custSide === 'buy' ? 'bought' : 'sold'} <b>${o.qty} ${desc}</b> ${custSide === 'buy' ? 'from' : 'to'} you at ${fmt(o.px)}: your ${o.side === 'bid' ? 'bid' : 'offer'} was ${o.side === 'bid' ? 'above' : 'below'} what the other markets say it's worth. Flatten your position (the payoff chart is hidden until you have).`, null, theoPO);
  node.score = rec.lossRight ? (rec.lossRight === 1 ? 1 : 0.5) : 0; // what's scored is getting the loss right
  return node;
}

// Picks off every mispriced order of the user's, one after another.
async function processPickoffs() {
  for (let guard = 0; guard < 6; guard++) {
    const o = findPickoff();
    if (!o) return;
    await pickOffOrder(o);
  }
}

// Something off script between steps: hold Next until it's dealt with.
async function betweenSteps(fn) {
  const token = APP.script.token;
  APP.script.busy = true;
  renderAll();
  try { await fn(); } finally {
    if (token === APP.script.token) {
      APP.script.busy = false;
      say(idlePrompt());
      renderAll();
    }
  }
}

// After an order goes in between steps: pick it off if it's mispriced.
function checkOrderBetweenSteps() {
  if (APP.script.busy || !running() || !findPickoff()) return;
  betweenSteps(processPickoffs);
}

// Whether a take can go through right now ({error} if not), and whether it's off script.
function takeAllowed() {
  if (APP.session.boardFrozen) return { error: "You're on the phone to the broker: give them your price in the IDB panel first." }; // idb.js
  if (APP.script.expectTakes) return { offScript: false };
  if (APP.script.busy) return { error: 'You can take prices when you\'re hedging, or between steps — finish what this step is asking first.' };
  return { offScript: vecEqual(positionVector(), APP.script.baseVec) }; // carrying a position: you're managing it
}

// An off-script take between steps: the market is refreshed (the level comes back, same price and size), and
// the user flattens. A profit means they found an arbitrage.
function offScriptTake(ev, before, pnlBefore, lvl) {
  const cell = getCell(ev.kind, ev.idx, ev.book);
  if (lvl && lvl.retreat) { // the opening board's mispricing: once traded, it comes in to the right price (scenario.js)
    correctMispricing(ev.kind, ev.idx, ev.book);
  } else if (lvl && !lvl.refresh && lvl.size <= 0) { // a one-off order: it comes back for the flatten
    const arr = ev.side === 'buy' ? cell.asks : cell.bids;
    if (!arr.some(l => Math.abs(l.px - ev.px) < 1e-9 && l.size > 0)) {
      insertLevel(cell, ev.side === 'buy' ? 'ask' : 'bid', ev.px, ev.qty, 'cust', storeCap(ev.kind, ev.book));
      syncCell(cell);
    }
  }
  const desc = describeInstrument(ev.kind, ev.idx, ev.book);
  const node = { step: APP.session.step, type: 'offScript', desc, side: ev.side, px: ev.px, qty: ev.qty, score: 0, stale: ev.stale || null };
  APP.script.nodes.push(node);
  betweenSteps(async () => {
    node.hedged = await hedgeUntilFlat(before,
      `You ${ev.side === 'buy' ? 'bought' : 'sold'} ${ev.qty} ${desc} at ${fmt(ev.px)} off script. The market's been refreshed: flatten your position.`);
    if (!node.hedged) { say('Left unhedged — that one counts as wrong.', 'bad'); return; }
    node.pnl = payoffAt(currentSpot()) - pnlBefore;
    node.score = node.pnl > 1e-6 ? 1 : 0;
    const st = node.stale;
    if (st) { // a stale market picked off: the best one showing, on the step it went stale
      node.score = (st.isBest ? 0.5 : 0) + (st.sameStep ? 0.5 : 0);
      await ask({
        text: `Flat${node.pnl > 1e-6 ? `, up ${fmt(node.pnl)}` : ''}. That market was stale, ${fmt4(st.edge)} a lot through fair${st.isBest ? ': the best opportunity showing' : ` (the best showing was ${fmt4(st.best)} a lot)`}${st.sameStep ? ', taken on the step it went stale' : ', but it had been stale since an earlier step'}. The other stale markets have now corrected.`,
        tone: node.score === 1 ? 'good' : 'warn', buttons: [{ label: 'Continue', value: 'ok', primary: true }],
      });
      return;
    }
    await ask({
      text: node.pnl > 1e-6 ? `Flat, and up ${fmt(node.pnl)}: that was an arbitrage. Nicely spotted.`
        : `Flat, ${node.pnl < -1e-6 ? `down ${fmt(-node.pnl)}` : 'for nothing'}: there was no arbitrage there.`,
      tone: node.pnl > 1e-6 ? 'good' : 'warn', buttons: [{ label: 'Continue', value: 'ok', primary: true }],
    });
  });
}
