// The IDB (answers of 2026-12-01): a broker calls asking for a quote. While the call is open the user can't trade
// anything on the board; they give a price in the IDB panel. It's judged like any market they make (arbitrage mode:
// hedgeable at a profit; edge mode: the edge rules, an arbitrage the standard, crossing theo on purpose allowed):
//   right            -> the broker's client trades it (a reward): hedge as after any fill;
//   gives away edge  -> the broker's client trades the side that's wrong (a punishment): flatten, give the loss;
//   too wide         -> nothing done.
// One call a session (with the IDB switched on, and four steps or more), two with eight steps or more, at steps fixed
// by the session's seed (or the next one with something to ask about).

// The steps the broker calls at: one from step 3 on; with 8 steps or more, two (one in each half). [] if none.
function idbStepsFor(seed, total) {
  if (!APP.config.idbOn || total < 4) return [];
  if (total < 8) return [3 + (seed >>> 0) % (total - 2)];
  const mid = Math.floor(total / 2), u = seed >>> 0;
  return [3 + u % (mid - 2), mid + 1 + Math.floor(u / 97) % (total - mid)];
}
function idbStepFor(seed, total) { const s = idbStepsFor(seed, total); return s.length ? s[0] : null; } // (the first)

// An option the board can price (with a bid of at least a tick), that nobody (the user included) is quoting and nobody
// is asking for.
function pickIdbInstrument(size) {
  const cands = [];
  APP.market.strikes.forEach((_, i) => ['call', 'put'].forEach(kind => {
    const c = getCell(kind, i, false);
    if (!c || c.rfqSide || c.bids.length || c.asks.length || recentlyAsked(kind, i, false)) return;
    const B = idbBest(kind, i, size);
    if (B.bid == null || B.ask == null || B.ask - B.bid > scriptedMaxWidth() + 1e-9) return;
    if (B.bid < tickSize() - 1e-9) return; // nearly worthless (strikes far apart): nobody asks for a market you can't bid
    cands.push({ kind, idx: i });
  }));
  return cands.length ? APP.util.choice(cands) : null;
}

function idbBest(kind, idx, size) {
  return isEdgeMode() ? edgeBestFor(kind, idx, false, size) : bestFor(kind, idx, false);
}

const isIdbOpen = () => !!(APP.idb.active && APP.idb.active.scripted && APP.idb.active.status === 'awaiting_market');

// The broker's call, start to finish. Returns the review node (or null if nothing could be asked).
async function idbCall() {
  const size = stdLots() * APP.util.choice([1, 2, 3]);
  const pick = pickIdbInstrument(size);
  if (!pick) return null;
  const { kind, idx } = pick;
  const desc = describeInstrument(kind, idx, false);
  const best = idbBest(kind, idx, size);
  const node = { step: APP.session.step, type: 'idb', kind, idx, book: false, desc, size, best, tries: [], mistakes: [], score: 0, traded: null };
  APP.script.nodes.push(node);
  const custSide = Math.random() < 0.5 ? 'buy' : 'sell'; // what the broker's client wants, if the price is right
  // the call: the board is frozen until the user quotes
  APP.idb.active = { scripted: true, kind, idx, status: 'awaiting_market', rfqSide: 'both', rfqVolume: size };
  APP.session.boardFrozen = true;
  APP.session.rfqActive = { type: 'idb' };
  logFlow(`IDB: a broker asks where you are in ${size} ${desc}`, 'gray');
  const passed = ask({ text: `<b>The broker's on the line:</b> "Where are you in the <b>${desc}</b>, ${size} up?" Quote in the IDB panel — you can't trade on the board until you have.`,
    buttons: [{ label: 'No price', value: 'pass' }] }).then(() => 'pass'); // the user can always say no (scored as wrong)
  renderAll();
  const m = await Promise.race([waitForUser(ev => ev.type === 'idbMarket'), passed]);
  APP.idb.active = null;
  APP.session.boardFrozen = false;
  APP.session.rfqActive = null;
  if (m === 'pass') {
    node.passed = true;
    renderAll();
    say('The broker: "No worries."', 'info');
    return node;
  }
  const j = isEdgeMode() ? judgeEdgeMarket(m, best) : judgeMarket(m, best);
  node.tries.push({ bid: m.bid, ask: m.ask, bidSize: size, askSize: size, judged: j, sizes: {} });
  APP.idb.log.unshift({ ts: APP.session.elapsedSec || 0, text: `${desc}: you quoted ${fmt(m.bid)} / ${fmt(m.ask)} in ${size}` });
  renderAll();

  if (j.verdict === 'wrong') { // punished: the side that gives the edge away is traded
    const side = j.ask === 'wrong' ? 'buy' : 'sell';
    const px = side === 'buy' ? m.ask : m.bid;
    const rec = { side, who: 'The broker\'s client', px, qty: size };
    node.mistakes.push(rec);
    const before = positionVector(), ST = currentSpot(), pnlBefore = payoffAt(ST);
    addTrade(kind, idx, side === 'buy' ? 'sell' : 'buy', size, px, 'idb');
    logFlow(`IDB: the broker's client ${side === 'buy' ? 'bought' : 'sold'} ${size} ${desc} at ${fmt(px)} from you`, 'red', true);
    node.traded = { side, qty: size, px, mistake: true };
    await flattenAndGiveLoss(rec, before, pnlBefore, ST,
      `The broker's client ${side === 'buy' ? 'bought' : 'sold'} <b>${size} ${desc}</b> from you at ${fmt(px)} — that ${side === 'buy' ? 'offer' : 'bid'} ${isEdgeMode() && best.how[side === 'buy' ? 'ask' : 'bid'] !== 'arb' ? `gave up too much edge (theo ${fmt4(best.theo)})` : 'couldn\'t be hedged at a profit'}. Flatten your position (the payoff chart is hidden until you have).`);
    return node;
  }
  if (j.verdict !== 'perfect') { // too wide: nothing done
    node.score = j.verdict === 'wide' ? 0.5 : 0;
    await ask({ text: `The broker: "Thanks — nothing done." ${j.verdict === 'wide' ? 'Your market was wider than it needed to be.' : 'Your market was very wide.'}`, tone: 'warn', buttons: [{ label: 'Continue', value: 'ok', primary: true }] });
    return node;
  }
  // rewarded: the client trades the side they want
  node.score = 1;
  const userSide = custSide === 'buy' ? 'ask' : 'bid', px = custSide === 'buy' ? m.ask : m.bid;
  const before = positionVector();
  addTrade(kind, idx, custSide === 'buy' ? 'sell' : 'buy', size, px, 'idb');
  node.traded = { side: custSide, qty: size, px };
  const verb = custSide === 'buy' ? 'bought' : 'sold';
  logFlow(`IDB: the broker's client ${verb} ${size} ${desc} at ${fmt(px)} from you`, 'red', true);
  const text = `The broker: "Done — my client ${verb} <b>${size} ${desc}</b> at ${fmt(px)}."`;
  if (isEdgeMode()) {
    const how = edgeFillHow(best, userSide, px);
    node.edgeHedge = await hedgeEdge(before, size, `${text} Hedge it: get delta neutral, or into something low risk — then press Done.`, how !== 'none', how === 'arb');
    node.hedged = node.edgeHedge.score > 0;
    noteOpenPosition(node, userSide, size); // kept the vol? the next markets should deflect (edge.js)
  } else node.hedged = await hedgeUntilFlat(before, `${text} Hedge it: complete the other legs until you're flat.`);
  return node;
}

// The IDB panel's Confirm, in a scripted session. A market that isn't valid is sent back (not a try).
function scriptedSubmitIdb(bid, ask) {
  if (!isIdbOpen()) return { error: 'Nobody is asking.' };
  if (isNaN(bid) || isNaN(ask)) return { error: 'Enter both a bid and an offer.' };
  const t = tickSize();
  if ([bid, ask].some(p => Math.abs(p / t - Math.round(p / t)) > 1e-6)) return { error: `Prices go in ticks of ${fmt(t)}.` };
  bid = APP.util.rt(bid); ask = APP.util.rt(ask);
  const { kind } = APP.idb.active;
  if (bid < 0 && !canBeNegative(kind)) return { error: 'The bid can\'t be negative.' };
  if (ask <= bid) return { error: 'The offer must be above the bid.' };
  const maxW = scriptedMaxWidth();
  if (Math.round((ask - bid) * 100) / 100 > maxW + 1e-9) return { error: `Too wide: at most ${fmt(maxW)} wide.` };
  emitUser({ type: 'idbMarket', bid, ask });
  return { ok: true };
}
