// The end of a scripted session (README.md, "Simulation"): a quick quiz about the customers, then the
// review — a percentage score and a summary per step: what was asked, the best decision, what the user did,
// missed opportunities and anything wrong.
//
// Scoring: every decision the engine recorded (APP.script.nodes) is worth one point: full marks for getting it
// right first time, half on the second go, nothing after that. A few decisions have more than one part (making
// the market, then hedging the fill; flattening a mistake, then saying what it cost).

// ---- the quiz -------------------------------------------------------------------------------
// The customers' trades (customers.js logs them), up to MAX_QUIZ of them in order. For each, the user says whether
// it was informed — on vol, on delta, on both, or not — and gives each a customer letter: the same letter for
// trades they think came from the same customer. Both are scored: the share of trades read right, and the share
// of pairs of trades put together (or apart) right.

const QUIZ_CHOICES = [
  { value: 'vol', label: 'Informed on vol' },
  { value: 'delta', label: 'Informed on delta' },
  { value: 'both', label: 'Informed on both' },
  { value: 'uninformed', label: 'Uninformed' },
];
const MAX_QUIZ = 10;
// The quiz's choices for this session: with a fixed underlying nobody is informed on delta, with a fixed vol nobody on
// vol (answers of 2026-12-02), so those (and "both") aren't offered.
function quizChoices() {
  const m = APP.config.certaintyMode;
  return QUIZ_CHOICES.filter(c => !(m === 'stock' && (c.value === 'delta' || c.value === 'both')) && !(m === 'vol' && (c.value === 'vol' || c.value === 'both')));
}

function quizActs() { return (APP.script.custActs || []).filter(a => a.quiz).slice(0, MAX_QUIZ); }

function showScriptedResults() {
  const el = document.getElementById('simFinalStats');
  document.getElementById('simReportBtn').classList.add('hidden'); // after the quiz (report.js)
  const acts = quizActs();
  if (!acts.length) { renderScriptedReview(null); return; }
  const letters = (APP.script.customers || []).map((_, i) => String.fromCharCode(65 + i));
  const opts = (list, blank) => (blank ? '<option value="">—</option>' : '') + list.map(o => `<option value="${o.value}">${o.label}</option>`).join('');
  el.innerHTML = `
    <div class="sr-quiz">
      <h3>Before the review: what were the customers doing?</h3>
      <p>There were ${letters.length} customers. For each of their trades below: was it informed, and how? Then group them — give trades you think came from the same customer the same letter.</p>
      <table class="sr-quiz-table">
        <tr><th>Step</th><th>A customer…</th><th>Informed?</th><th>Customer</th></tr>
        ${acts.map((a, i) => `<tr><td>${a.step}</td><td>${a.text}</td>
          <td><select data-act-type="${i}">${opts(quizChoices(), true)}</select></td>
          <td><select data-act-group="${i}">${opts(letters.map(l => ({ value: l, label: l })))}</select></td></tr>`).join('')}
      </table>
      <button id="srQuizDone" class="start-btn">See the review</button>
    </div>`;
  document.getElementById('srQuizDone').addEventListener('click', () => {
    const types = acts.map((_, i) => el.querySelector(`[data-act-type="${i}"]`).value);
    const groups = acts.map((_, i) => el.querySelector(`[data-act-group="${i}"]`).value);
    renderScriptedReview({ types, groups });
  });
}

// How the quiz went: {acts, types: [{given, actual, right}], typeScore, pairScore (null with one trade)}.
function scoreQuiz(quiz) {
  const acts = quizActs();
  const actualType = (a) => customerById(a.customer).type;
  const types = acts.map((a, i) => ({ given: quiz.types[i], actual: actualType(a), right: quiz.types[i] === actualType(a) }));
  let pairs = 0, pairsRight = 0;
  for (let i = 0; i < acts.length; i++) for (let j = i + 1; j < acts.length; j++) {
    pairs++;
    if ((acts[i].customer === acts[j].customer) === (quiz.groups[i] === quiz.groups[j])) pairsRight++;
  }
  return { acts, types, typeScore: types.filter(t => t.right).length / acts.length, pairScore: pairs ? pairsRight / pairs : null };
}

// ---- scoring ------------------------------------------------------------------------------------

const triesScore = (n) => n === 1 ? 1 : n === 2 ? 0.5 : 0;

// The scored parts of one recorded decision ({label, score}), and anything else worth saying (notes).
function nodeParts(n) {
  const parts = [], notes = [];
  if (n.skipped) return { parts, notes };
  const lossPart = (m, label) => {
    if (m.flattened === false) { parts.push({ label: `${label}: flatten`, score: 0 }); return; }
    parts.push({ label: `${label}: what the whole trade made in total (${fmt4(m.made != null ? m.made : -m.loss)})`, score: triesScore(m.lossRight) });
  };
  if (n.type === 'request') {
    parts.push({ label: 'the market', score: n.score });
    if (n.traded) parts.push({ label: 'hedging the fill', score: n.edgeHedge ? n.edgeHedge.score : (n.hedged ? 1 : 0) });
    if (n.bigMistake) notes.push('A big mistake: you gave up edge where there was an arbitrage to be had.');
    if (n.passed) notes.push('You passed: there was a market to be made.');
    const d = n.tries[0] && n.tries[0].judged.deflect;
    if (d) {
      parts.push({ label: 'deflecting for your open position', score: d.ok ? 1 : (d.direction ? 0.5 : 0) });
      notes.push(`With your position open, this market's centre should have moved ${d.E > 0 ? 'up' : 'down'} about ${fmt4(Math.abs(d.E))} (20%–180% of that is fine); yours moved ${d.S >= 0 ? 'up' : 'down'} ${fmt4(Math.abs(d.S))}.`);
    }
    if (n.edgeHedge && n.edgeHedge.score < 1 && n.edgeHedge.arbAvailable && (n.edgeHedge.lowRisk || n.edgeHedge.deltaNeutral)) notes.push('The arbitrage was there at your price: completing it (flat, the profit locked in) was the hedge, not something low risk.');
    else if (n.edgeHedge && n.edgeHedge.score < 1) notes.push(n.edgeHedge.deltaNeutral ? 'You got delta neutral, but there was a low-risk hedge to be had (see the best market\'s hedge).' : 'You weren\'t delta neutral when you finished hedging.');
    n.mistakes.forEach((m, i) => lossPart(m, `mistake ${i + 1}`));
    const lastTry = n.tries[n.tries.length - 1];
    if (lastTry && (lastTry.sizes.bid === 'tooSmall' || lastTry.sizes.ask === 'tooSmall')) notes.push('You showed less size than the hedge could take: a missed opportunity.');
    if (lastTry && (lastTry.sizes.bid === 'tooBig' || lastTry.sizes.ask === 'tooBig')) notes.push('You showed more size than the hedge could take.');
    if (n.veryWide) notes.push('One of your markets was very wide (more than 5 ticks outside the best): nobody trades on that.');
    if (n.wideTraded) notes.push('This customer wasn\'t very price sensitive: they traded your market even though it was wider than it needed to be. Tighter was possible.');
    if (n.suddenMove) notes.push(`${n.suddenMove}: an informed customer's trade can move the markets before you react. Hedge quickly.`);
  } else if (n.type === 'improve') {
    parts.push({ label: 'legging against the customer\'s order', score: n.score });
    if (n.traded) parts.push({ label: 'completing the legs', score: n.edgeHedge ? n.edgeHedge.score : (n.hedged ? 1 : 0) });
  } else if (n.type === 'realPrice') {
    parts.push({ label: 'reading the customer\'s real price', score: n.score });
    if (n.traded) parts.push({ label: 'hedging into something low risk', score: n.edgeHedge ? n.edgeHedge.score : 0 });
  } else if (n.type === 'quietImprove') {
    parts.push({ label: 'improving the straddle without being asked', score: n.score });
  } else if (n.type === 'idb') {
    if (!n.mistakes.length) parts.push({ label: n.passed ? 'the broker\'s quote (you passed)' : 'the broker\'s quote', score: n.score });
    if (n.traded && !n.traded.mistake) parts.push({ label: 'hedging the fill', score: n.edgeHedge ? n.edgeHedge.score : (n.hedged ? 1 : 0) });
    n.mistakes.forEach(m => { parts.push({ label: 'the broker\'s quote', score: 0 }); lossPart(m, 'the broker\'s client traded it'); });
  } else if (n.type === 'missedStale') {
    notes.push('A missed opportunity: a stale market you didn\'t take.');
  } else if (n.type === 'missedBoardArb') {
    notes.push('A missed arbitrage: it was on the board and you didn\'t trade it.');
  } else if (n.type === 'openingArb') {
    parts.push({ label: 'trading the opening board\'s mispricing', score: n.score });
  } else if (n.type === 'flatten') {
    parts.push({ label: 'flattening after the customer took your other side', score: n.hedged ? 1 : 0 });
  } else if (n.type === 'pickedOff') {
    lossPart(n.mistakes[0], 'picked off');
  } else if (n.type === 'offScript') {
    // spotting an arbitrage is rewarded and failing to flatten is wrong; a take that just lost the spread is neither
    if (n.stale && n.hedged !== false) parts.push({ label: 'picking off a stale market (the best one, on the step it went stale)', score: n.score });
    else if (n.score === 1) parts.push({ label: 'an arbitrage spotted off script', score: 1 });
    else if (n.hedged === false) parts.push({ label: 'flattening an off-script trade', score: 0 });
  }
  return { parts, notes };
}

// ---- describing a decision ----------------------------------------------------------------------

// What a trade made in total as words: "lost 9.50", or "made 3" (from the loss: minus what it made).
const lostOrMade = (loss) => loss > 0 ? `lost ${fmt4(loss)}` : `made ${fmt4(-loss)}`;
// The workings under a market (explain.js), shown smaller.
const calcLines = (n) => (n.calc || []).map(l => `<span class="sr-calc">${l}</span>`);

const VERDICT_TEXT = { perfect: 'the best market', wide: 'too wide', veryWide: 'very wide', wrong: 'one side couldn\'t be hedged at a profit' };

function describeNode(n) {
  const best = (b) => b ? `${fmt(b.bid)} / ${fmt(b.ask)}` : '—';
  if (n.type === 'request') {
    const lines = [n.best.theo != null ? edgeBestText(n) // edge mode
      : `You were asked for a market in <b>${n.size} ${n.desc}</b>. Best market: <b>${best(n.best)}</b> (one tick inside where the hedge stops paying: ${fmt4(n.best.impliedBid)} / ${fmt4(n.best.impliedAsk)}).`].concat(calcLines(n));
    n.tries.forEach((t, i) => lines.push(`Try ${i + 1}: ${fmt(t.bid)} / ${fmt(t.ask)} — ${VERDICT_TEXT[t.judged.verdict]}.`));
    if (n.traded) lines.push(`The customer ${n.traded.side === 'buy' ? 'bought' : 'sold'} ${n.traded.qty} at ${fmt(n.traded.px)}${n.hedged ? ', and you hedged it' : ', and you didn\'t hedge it'}.`);
    n.mistakes.forEach(m => lines.push(`${m.who} ${m.side === 'buy' ? 'bought' : 'sold'} ${m.qty} at ${fmt(m.px)}: you ${m.flattened === false ? 'didn\'t flatten' : `${lostOrMade(m.loss)} in total, and said ${(m.answers || []).map(a => fmt4(a)).join(', then ')}`}.`));
    return lines;
  }
  if (n.type === 'improve') {
    const b = n.intendedBand;
    const lines = [`A customer ${n.x.side === 'bid' ? 'bid' : 'offered'} <b>${fmt(n.x.px)}</b> in ${n.x.size} ${n.x.desc}${n.nudgedTo != null ? `, then ${fmt(n.nudgedTo)}` : ''}.`];
    if (b) lines.push(`Best decision: ${b.side === 'bid' ? 'bid' : 'offer'} the <b>${b.desc}</b> at ${fmt(b.qualify)}${b.qualify !== b.limit ? ` to ${fmt(b.limit)}` : ''} (from ${fmt(b.cur)}), then leg against the customer's order.`);
    const outcome = { first: 'You did, first time.', afterNudge: 'You did, after the customer pushed their price.', secondChance: 'You improved too little, then took the second chance.', miss: 'Missed.' }[n.outcome];
    lines.push(n.improvedIn ? `You ${n.improvedIn.side === 'bid' ? 'bid' : 'offered'} the ${n.improvedIn.desc} at ${fmt(n.improvedIn.px)}. ${outcome}` : outcome);
    const others = (n.rounds || []).reduce((a, r) => a.concat(r.others || []), []);
    if (others.length) lines.push(`Other orders you put in meanwhile (no use against this order): ${others.map(o => `${describeInstrument(o.ev.kind, o.ev.idx, o.ev.book)} ${o.ev.side} ${fmt(o.ev.px)}${o.verdict === 'through' ? ' (past the price that still makes money)' : ''}`).join('; ')}.`);
    return lines;
  }
  if (n.type === 'realPrice') {
    return [`A customer sold at <b>${fmt(n.X)}</b> elsewhere, then offered ${fmt(n.shown)}. Their real offer was ${fmt(n.X)}: a bid there (and selling the neighbouring option, for a vertical) was the trade.`,
      n.bidAt != null ? `You bid ${fmt(n.bidAt)}${n.outcome === 'traded' ? ' and bought' : n.outcome === 'secondChance' ? `; they offered ${fmt(n.secondChance)} and you took it` : n.secondChance != null ? `; they offered ${fmt(n.secondChance)} and you passed` : ''}.` : 'You didn\'t bid.'];
  }
  if (n.type === 'quietImprove') {
    return [`Nobody asked, but with the customer's ${n.x.side === 'bid' ? 'bid' : 'offer'} at ${fmt(n.x.px)} in ${n.xdesc} you could ${n.side === 'bid' ? 'bid' : 'offer'} the ${n.desc} at ${fmt(n.band.qualify)}${n.band.qualify !== n.band.limit ? ` to ${fmt(n.band.limit)}` : ''} (from ${fmt(n.band.cur)}) and still make money on the legs.`,
      n.score === 1 ? `You did: ${fmt(n.px)}.` : (n.px != null ? `You ${n.side === 'bid' ? 'bid' : 'offered'} ${fmt(n.px)}: not far enough.` : 'You didn\'t.')];
  }
  if (n.type === 'idb') {
    const lines = [n.best.theo != null ? edgeBestText(n).replace('You were asked for a market', 'A broker called for a market')
      : `A broker called for a market in <b>${n.size} ${n.desc}</b>. Best market: <b>${best(n.best)}</b> (one tick inside where the hedge stops paying: ${fmt4(n.best.impliedBid)} / ${fmt4(n.best.impliedAsk)}).`].concat(calcLines(n));
    n.tries.forEach(t => lines.push(`You quoted ${fmt(t.bid)} / ${fmt(t.ask)} — ${VERDICT_TEXT[t.judged.verdict]}.`));
    if (n.traded) lines.push(`The broker's client ${n.traded.side === 'buy' ? 'bought' : 'sold'} ${n.traded.qty} at ${fmt(n.traded.px)}${n.traded.mistake ? ' (your mistake)' : n.hedged ? ', and you hedged it' : ', and you didn\'t hedge it'}.`);
    else lines.push('Nothing done.');
    n.mistakes.forEach(m => lines.push(`You ${m.flattened === false ? 'didn\'t flatten' : `${lostOrMade(m.loss)} in total, and said ${(m.answers || []).map(a => fmt4(a)).join(', then ')}`}.`));
    return lines;
  }
  if (n.type === 'missedStale') {
    return [`The ${n.desc} was stale: ${n.side === 'sell' ? 'bid' : 'offered'} at ${fmt(n.px)}, ${fmt4(n.edge)} a lot through fair. You didn't take it before it moved back.`];
  }
  if (n.type === 'missedBoardArb') {
    return [`An arbitrage was left on the board: ${n.legs.map(l => `${l.side === 'buy' ? 'buy' : 'sell'} ${l.w !== 1 ? `${+l.w.toFixed(2)} ` : ''}${l.desc} at ${fmt(l.px)}`).join(', ')}, for ${fmt4(n.profit)}. You didn't trade it.`];
  }
  if (n.type === 'openingArb') {
    return [`On the opening board the ${n.desc} was ${n.side === 'ask' ? 'offered' : 'bid'} at ${fmt(n.px)}: through what the other markets said it was worth. ${n.score ? 'You traded it away before the first step.' : 'You didn\'t trade it before the first step.'}`];
  }
  if (n.type === 'flatten') return [`The customer took your ${fmt(n.px)} in ${n.desc}: ${n.hedged ? 'you flattened' : 'you didn\'t flatten'}.`];
  if (n.type === 'pickedOff') {
    const m = n.mistakes[0];
    return [`Your ${n.side === 'bid' ? 'bid' : 'offer'} of ${fmt(n.px)} in ${n.desc} was ${n.side === 'bid' ? 'above' : 'below'} what the other markets said it was worth (${fmt4(n.implied)}), and was picked off.`,
      m.flattened === false ? 'You didn\'t flatten.' : `You ${lostOrMade(m.loss)} in total, and said ${(m.answers || []).map(a => fmt4(a)).join(', then ')}.`];
  }
  if (n.type === 'offScript') {
    if (n.hedged === false) return [`You ${n.side === 'buy' ? 'bought' : 'sold'} ${n.qty} ${n.desc} at ${fmt(n.px)} off script and didn't flatten.`];
    const st = n.stale;
    if (st) return [`You ${n.side === 'buy' ? 'bought' : 'sold'} ${n.qty} ${n.desc} at ${fmt(n.px)}: a stale market, ${fmt4(st.edge)} a lot through fair. ${st.isBest ? 'The best opportunity showing' : `Not the best opportunity: one showed ${fmt4(st.best)} a lot`}; ${st.sameStep ? 'taken on the step it went stale' : 'it had been stale since an earlier step'}.`];
    return [`You ${n.side === 'buy' ? 'bought' : 'sold'} ${n.qty} ${n.desc} at ${fmt(n.px)} off script and flattened ${n.pnl > 1e-6 ? `up ${fmt(n.pnl)}: an arbitrage` : `${n.pnl < -1e-6 ? `down ${fmt(-n.pnl)}` : 'for nothing'}: there was no arbitrage`}.`];
  }
  return [];
}

// Edge mode: the theo, the edge each side needed and why (a low-risk hedge, or none), and where there's an
// arbitrage, its market: the standard, though the edge rule's market scores too.
function edgeBestText(n) {
  const B = n.best;
  const how = B.edgeHow || B.how;
  const legText = (l) => `${l.side === 'buy' ? 'buying' : 'selling'} the ${describeInstrument(l.kind, l.idx, l.book)} at ${fmt(l.px)}`;
  const crossText = (side, r) => `${legText(r.legs[0])} (through its theo)${r.legs[1] ? ` and ${legText(r.legs[1]).replace(/ at .*/, '')}` : ''} leaves something low risk: worth going through your own theo for`;
  const why = (side) => how[side] === 'cross' ? crossText(side, B.crossRoute[side])
    : how[side] === 'lowRisk' ? `${B.hedges[side][0].side === 'buy' ? 'buying' : 'selling'} the ${describeInstrument(B.hedges[side][0].kind, B.hedges[side][0].idx, B.hedges[side][0].book)} leaves something low risk`
    : 'no low-risk hedge: its own edge';
  const arbSides = ['bid', 'ask'].filter(s => B.how[s] === 'arb');
  const rule = B.edgeRule || B;
  return `You were asked for a market in <b>${n.size} ${n.desc}</b>. Theo ${fmt4(B.theo)}. Best market: <b>${fmt(B.bid)} / ${fmt(B.ask)}</b>`
    + (arbSides.length ? ` (${arbSides.map(s => s === 'bid' ? 'the bid' : 'the offer').join(' and ')} an arbitrage). By the edge rule alone: ${fmt(rule.bid)} / ${fmt(rule.ask)}` : '')
    + ['bid', 'ask'].filter(s => how[s] !== 'cross' && B.cross && B.cross[s] && B.cross[s].length).map(s => {
      const r = B.cross[s][0];
      return `. Crossing theo on purpose also scores: ${crossText(s, r)}, ${s === 'bid' ? 'bidding' : 'offering'} up to ${fmt(crossRoutePrice(s, B.theo, r))}`;
    }).join('')
    + `. Edge rule: bid ${fmt4(B.req.bid)} under (${why('bid')}), offer ${fmt4(B.req.ask)} over (${why('ask')}); right if each side gives half to one and a half times that.`;
}

const TEMPLATE_NAMES = {
  edgeAtm: 'An at-the-money option', edgeLarge: 'The same, in size', edgeRepeat: 'The same customer again (deflection)',
  edgeRealPrice: 'The customer\'s real price', edgeCrossing: 'Legging into a vertical', edgeNoHedge: 'Nothing to hedge with', edgeWideVertical: 'A spread-book structure',
  parity1: 'Parity, 1:1', parity2: 'Parity through the straddle, 2:1', box: 'A box', multiLeg: 'A structure through other legs',
  fly: 'A butterfly', request: 'A request',
};

// ---- the review -------------------------------------------------------------------------------

function buildScriptedReview(quiz) {
  const items = [];
  const steps = {};
  APP.script.nodes.forEach(n => {
    const { parts, notes } = nodeParts(n);
    parts.forEach(p => items.push(p));
    (steps[n.step] = steps[n.step] || []).push({ n, parts, notes });
  });
  // deflection consistency: the user's deflection against what was expected, market by market
  const defl = APP.script.nodes.filter(n => n.type === 'request' && n.tries[0] && n.tries[0].judged.deflect).map(n => ({ n, ratio: n.tries[0].judged.deflect.ratio }));
  let consistency = null;
  if (defl.length >= 2) {
    const lo = defl.reduce((a, b) => b.ratio < a.ratio ? b : a), hi = defl.reduce((a, b) => b.ratio > a.ratio ? b : a);
    const spread = hi.ratio - lo.ratio;
    consistency = { lo, hi, spread, score: spread <= 0.5 ? 1 : spread <= 1 ? 0.5 : 0 };
    items.push({ label: 'consistent deflection', score: consistency.score });
  }
  const Q = quiz ? scoreQuiz(quiz) : null;
  if (Q) {
    items.push({ label: 'reading the trades (informed or not)', score: Q.typeScore });
    if (Q.pairScore != null) items.push({ label: 'grouping the trades by customer', score: Q.pairScore });
  }
  const total = items.length ? items.reduce((s, p) => s + p.score, 0) / items.length : null;
  return { items, steps, total, Q, consistency };
}

const markScore = (s) => s === 1 ? '<span class="sr-ok">✓</span>' : s === 0.5 ? '<span class="sr-half">½</span>'
  : s === 0 ? '<span class="sr-bad">✗</span>' : `<span class="sr-half">${Math.round(s * 100)}%</span>`;

// Who the customers were, what each did, and (if the quiz was taken) how each of their trades was read.
function customersHtml(Q) {
  const typeLabel = (t) => (QUIZ_CHOICES.find(q => q.value === t) || { label: '—' }).label;
  const read = {};
  if (Q) Q.acts.forEach((a, i) => { read[APP.script.custActs.indexOf(a)] = Q.types[i]; });
  let html = '<div class="sr-step"><h4>The customers</h4>';
  (APP.script.customers || []).forEach(c => {
    const acts = APP.script.custActs.map((a, i) => Object.assign({ i }, a)).filter(a => a.customer === c.id);
    html += `<div class="sr-node"><b>Customer ${c.name}</b>: ${CUSTOMER_TYPES[c.type].label}, ${c.priceSensitive ? 'price sensitive' : 'not very price sensitive'}${acts.length ? '' : ' — didn\'t trade with you'}.`;
    acts.forEach(a => {
      const r = read[a.i];
      html += `<div>Step ${a.step}: ${a.text}${r ? ` — you said <i>${typeLabel(r.given)}</i> ${r.right ? '<span class="sr-ok">✓</span>' : '<span class="sr-bad">✗</span>'}` : ''}</div>`;
    });
    html += '</div>';
  });
  if (Q && Q.pairScore != null) html += `<div class="sr-node">Grouping: ${Math.round(Q.pairScore * 100)}% of the pairs of trades put together (or apart) right.</div>`;
  return html + '</div>';
}

function renderScriptedReview(quiz) {
  const R = buildScriptedReview(quiz);
  const el = document.getElementById('simFinalStats');
  const pct = R.total == null ? '—' : `${Math.round(R.total * 100)}%`;
  const flat = vecEqual(positionVector(), APP.script.baseVec || positionVector());
  const pnl = payoffAt(currentSpot());
  const story = storyLabel(APP.market.story) || 'nothing much moved';
  let html = `<div class="sr-score">${pct}</div>
    <p class="sr-sub">Session <b>${escapeHtml(sessionLabel())}</b> · ${R.items.length} decision${R.items.length === 1 ? '' : 's'} scored · P&amp;L ${fmtSigned(pnl)}${flat ? ' (flat: locked in)' : ' (not flat)'}</p>
    <p><b>The story:</b> ${capFirst(story)}.</p>`;
  if (R.Q) html += `<p><b>The quiz:</b> ${Math.round(R.Q.typeScore * 100)}% of the trades read right${R.Q.pairScore != null ? `, ${Math.round(R.Q.pairScore * 100)}% of the pairs grouped right` : ''}.</p>`;
  if (R.consistency) {
    const c = R.consistency, pct = (x) => `${Math.round(x * 100)}%`;
    html += `<p><b>Deflection:</b> ${c.spread <= 0.5 ? 'consistent' : 'inconsistent'} across your markets with a position open.`
      + (c.spread > 0.5 ? ` Least aligned: the ${c.lo.n.desc} at step ${c.lo.n.step} (${pct(c.lo.ratio)} of what was expected) and the ${c.hi.n.desc} at step ${c.hi.n.step} (${pct(c.hi.ratio)}).` : '') + '</p>';
  }
  html += customersHtml(R.Q);
  if (APP.script.openSnap) html += '<div class="sr-snap" data-open="1"></div>';
  const stepNums = Object.keys(R.steps).map(Number).sort((a, b) => a - b);
  if (!stepNums.length) html += '<p>No decisions came up.</p>';
  stepNums.forEach(sn => {
    const tpl = APP.script.stepTemplates[sn];
    html += `<div class="sr-step"><h4>${sn > 0 ? `Step ${sn}` : 'Before the first step'}${tpl ? ` — ${TEMPLATE_NAMES[tpl] || tpl}` : ''}</h4>`;
    R.steps[sn].forEach(({ n, parts, notes }) => {
      html += `<div class="sr-node">${describeNode(n).map(l => `<div>${l}</div>`).join('')}`;
      if (parts.length) html += `<div class="sr-parts">${parts.map(p => `${markScore(p.score)} ${p.label}`).join(' &nbsp; ')}</div>`;
      notes.forEach(t => { html += `<div class="sr-note">${t}</div>`; });
      (n.snaps || []).forEach((_, j) => { html += `<div class="sr-snap" data-n="${APP.script.nodes.indexOf(n)}" data-s="${j}"></div>`; }); // (the PDF draws these)
      html += '</div>';
    });
    html += '</div>';
  });
  el.innerHTML = html;
  document.getElementById('simReportBtn').classList.remove('hidden');
}
