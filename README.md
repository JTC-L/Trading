# Mock Options Trading Games

Options market-making practice: a live **Simulation** and a put-call-parity **Drill**. No backend, no build step — plain HTML/CSS/JS.

## Running it

Easiest: double-click `index.html` to open it in your browser.

If your browser blocks local scripts from loading (some do), serve the folder instead:

```bash
python -m http.server 8000
```

then open `http://localhost:8000`.

## Delta-1 instrument

Both modes let you choose the **Future** (default) or the **Stock** as the delta-1 instrument. P+S and B/W need an r/c, so they only exist with the stock (the config box is greyed out with a future).

The simulation's defaults: Future, 5 strikes, 0.01 tick, Edge, step by step, fixed future, 10 steps, every instrument on (spreads, spread book, P+S and B/W, IDB), no starting position.

- **Future:** no r/c, no buy-writes, no puts+stock, no combos. Options are priced undiscounted, so `C − P = F − K` exactly. The board is *Future* on top, then **Calls | Strikes | Puts | Straddles**.
- **Contract size:** a **future** is traded in contracts with the same **100 multiplier as the options** (10 futures = 1,000 delta and $1,000 a point, sizes like "x100" contracts); a **stock** has no multiplier and is traded in shares.
- **Stock:** an r/c, **P+S | Calls | Strikes | Puts | B/W** (in simulations P+S and B/W can be switched off), straddles and combos in the spread book. In a simulation the options are priced off the stock's forward (stock + r/c), so C − P = S − K + r/c exactly, and holding stock to expiry costs the carry. P+S is quoted as the call less r/c and B/W as the put plus r/c; buying either at its offer is the position that gains as that price rises.

## Simulation

Scripted sessions: a ladder of puzzles that follows a story, played step by step or against the clock. (The old random-flow engine is still in `js/simulation.js`, marked deprecated; its order-book helpers are shared.) The defaults are listed above; every setting is on the config screen.

### Two modes

- **Arbitrage mode:** every fill must be hedgeable at a profit against what's showing. The right market is the tightest one where that's true: one tick inside where the hedge stops paying, worked out across strikes from whatever is on the screen (`js/solver.js`).
- **Edge mode** (`js/edge.js`, `js/edgeladder.js`): every fill needs enough edge for its risk (below).

### Edge mode: what a market needs

- **Theo** is the middle of what the screen implies (the tightest synthetic market, leg by leg). With a position open, your markets should **deflect** the protective way (more at nearby strikes); the deflection is scored, and checked for consistency across the session.
- **Its own edge** comes from the screen: what the most comparable market showing charges (the other option at the strike first, then the nearest strikes, then the straddle), scaled by the edge model for delta, vega and size (√size above the standard size). The ATM calls need about what the ATM puts do, a little more for their delta.
- **A low-risk hedge** (trading another market against yours to leave a vertical, say) can make a tighter price, but only when:
  - a low-risk market shows in at least **5× your size**, so a structure's edge is known; and
  - the structure left has a **known value**: the theo comes from markets that are narrow or in 5× your size, or that vertical is showing or showed at the start (start-of-day mids are fair for verticals).

  A structure made by trading an outright option needs **double** the benchmark vertical's edge to be just right (the option leg is less certain); its own, undoubled edge is the least that's still right.
- **Crossing theo on purpose:** if a market showing is through its own theo (a customer's cheap offer), trading it against yours can leave something low risk for good edge, so your side may go through your own theo. Not a mistake, as long as you then leg into the structure.
- **Arbitrage or edge:** the best price on each side is the most aggressive one you can hedge, by an arbitrage, a low-risk hedge or crossing theo. Where the arbitrage is tighter you must match it; otherwise arbitrage against low risk decides how you hedge, not where you price.
- **How tight:**
  - priced into a vertical (legging into one, or quoting one): from the least edge needed to 2 ticks more (legging through an option: the least is the crossing cost plus the vertical's own edge, just right is double that, 2 ticks more is the widest);
  - into a butterfly: the least edge to a tick more;
  - an outright with no hedge: 50%–150% of the edge needed;
  - with strikes far apart: 50%–150% for everything.

  Wider and you're asked to tighten (and nobody trades it); less is a mistake.
- **After a fill:** hedge until delta neutral or in something low risk, then press **Done hedging**. Filled at a price that still captures an arbitrage, complete the arbitrage (flat is full marks; low risk or delta neutral half).
- **Missed arbitrage:** an arbitrage left on the board after a step that you don't trade is pointed out in the review.

### The board

- **Strikes** can be any nice spacing (0.5, 1, 2, 2.5 apart...), the future anywhere on the tick. In a fifth of sessions they're far apart (deltas from under 10 to over 90), so verticals carry real risk: a structure's vega at risk counts each strike's vega, offsetting only as much as the strikes' vols move together.
- **Verticals hold their value** when strikes are close: they're valued on the vol curve as it was at the start of the session, so the story's vol and skew changes leave them where they were (only the future moves them), and the options are built on them from the at-the-money call, so options and verticals never disagree. With strikes far apart, verticals follow the model like everything else.
- **What's showing:** at most 2 verticals, 2 straddles and 1 other spread-book structure at once (customer orders count), so not everything can be priced off them. Opening verticals show in 5× standard size, quoted tight. Nobody quotes something worth less than two ticks over its intrinsic value. A vertical you trade comes back at the same price, or at most a tick wider.
- **Stale markets:** when the story moves a market away from fair, about half the time it's left stale (for up to 3 steps) for you to pick off; the future always keeps up. Take one and it and every other stale market correct straight away. A real chance is one showing between steps (when you can trade) that you could take and flatten at a profit against the rest of the screen; one you don't take is mentioned in the review (not scored) when it moves back. Fair values never change because of this: stale markets only change what's showing. Asked for a market that's stale itself, you're told it was stale and it's pulled first; stale markets in its best hedge either side move back, so it can always be priced off current markets (stale markets elsewhere stay); and in arbitrage mode a customer's one-off order that would make it impossible to price correctly is pulled. If the screen then allows nothing tighter than the usual width limit, the limit stretches to fit the best market; and a market that can no longer be priced at all isn't asked for.
- **Opening board:** in some sessions one market is out of line with the rest (an option, a straddle or a spread-book structure priced only against the outright options; never a vertical). Trade it away before the first step; once traded, or when step 1 starts, it comes in to the right price.
- **Multipliers:** options and the future are both ×100.
- **Risk reversals** keep the direction they open with, **(C+)** or **(P+)**, so their price can go negative. Anything with a short leg can be quoted below zero.
- **The screen:** the prompt bar says what's being asked. In the single-price view only the best price shows, but the size behind it is still there. **Yours** / **Mine** open a size ticket (5, 10, 25, 50, 100 or Max, or type a size). **Pull** removes your orders; when your quote is behind a better price it reads **Pull markets (bid - offer)**. The **Position** panel shows P&L at expiry and today, and the greeks; the **Trading History** logs every step and everything you do.

### Steps

- **The story:** up to two of the future, vol and skew move over the session, with at most one turning point (a part moves, then holds). A fixed future means a story about vol and skew; a fixed vol, one about the future. Informed customers trade the way the story takes each instrument, and prices drift a notch a step.
- **The arbitrage ladder** (`js/templates.js`): a put or call from the other option and the future (1:1) → from the straddle and the future (2:1, then a customer order through fair to leg against, then the customer takes your other side) → a box → a strangle, risk reversal or wider vertical priced through other legs → a butterfly. Up to 10 steps the ladder is spread over the whole session; longer sessions start again every 10 steps with new markets. A rung the board can't support falls back to an easier one.
- **The edge ladder:** an ATM option; the same in size; a spread-book structure; the same customer again (deflection); the customer's real price (they sold at X elsewhere and now offer higher: bid X; a bid up to about 60% of the option's edge below X brings their offer down to just above it); a crossing order legged into a vertical; a market with nothing to hedge against; and a spread-book structure again. Spread-book structures are an even mix: wider verticals (never there at the start), strangles, risk reversals and butterflies.
- **Variety:** never the same market three steps running (twice is fine).
- **Being asked for a market:** "Make me a market in …" and a red box with a bid, an offer and a size per side. At most 0.3 wide at a 0.01 tick (1.5 at 0.05, 3 at 0.10). Right on the first try is traded (full marks), on the second too (half); after a third miss it stops. Too wide: "can you tighten?". Very wide (more than 5 ticks outside): nobody trades.
- **You can always say no:** **No market** / **No — move on** (and the broker's **No price**). It's marked wrong.
- **Customer orders through fair:** "any markets you'd improve?" Improving a market whose hedge uses that order, giving up at least half the edge on offer, is traded with; you then complete the legs. Too little: a customer shows the other side at the qualifying price (a second chance). Nothing (**No further improvements**): the customer pushes their price and asks once more. Once one side of a market has been rewarded, improving its other side gets nothing.
- **Mistakes:** a side that gives away too much is traded once (retries after a mistake aren't). In arbitrage mode the customer puts the same order back up (trade it again and it comes back five times the size); you flatten with the payoff chart hidden, and the markets are put back. In edge mode you hedge it as any fill (delta neutral, or leg into something low risk). Either way you then say how much you made on the whole trade, in total: every leg (the fill and all your hedges), points times lots with no multiplier, negative if you lost. In edge mode what you're left with is valued as one package at its theo, the middle of what the screen implies for it (so a vertical you legged into is valued as the vertical); flat, it's just the trade's P&L. Neither tells you the fair: working it out is the question.
- **Off script:** orders are never rewarded with a trade, but a mispriced one is picked off (handled as a mistake). During a step you can only take prices when the step is waiting for you to (hedging, a second chance). Between steps, taking a price from flat means you must flatten: a profit is an arbitrage spotted. Taking a stale market is scored on two things, half each: it was the best opportunity showing (the most edge a lot against fair, of the stale markets you could take at a profit), and you took it at the first chance (the step it went stale, or the first step it could be taken at a profit).
- **Hedging:** whole lots only. Sizes are always ones the hedge can do exactly (a 2:1 hedge needs an even number of options).
- **The IDB:** once a session, twice with 8 steps or more (with the IDB switched on), a broker asks for a market: an even mix of outrights, straddles, verticals and spread-book structures. The board is frozen until you quote in the IDB panel. It's judged like any request, in one shot: right is traded (then hedge it), giving edge away is traded the wrong way (a mistake), too wide is nothing done.
- **Trading mode:** **Step by step** (5–100 steps; **Next step** or space) or **Timed** (the *step pace* slider is steps a minute — 0.5 by default, so a 10-minute session is 5 steps; the first comes straight away and the rest about every 2 minutes; a step that comes due while you're busy waits; the session ends when the clock runs out).

### Customers and sessions

- **Customers** (`js/customers.js`): 2–5 a session, each informed on vol, on delta, on both, or uninformed (only ever on parts of the story that move), and price sensitive or not. Informed customers trade their part of the story; after you hedge their flow the markets you used come back worse, and now and then a market moves before you can react.
- **Session names and codes:** every session has one (on the prompt bar, in the review and in the PDF). **Restart** / **Replay this session** play it again — the same actions give the same results. On the config screen, type any name ("Tuesday PCP mock #2") or a code you were given: the same name with the same settings is the same game, so friends can play the one session. Case and outer spaces don't count; a name longer than 30 characters is folded onto 30 (the 31st added to the 1st, and so on).

## Drill

- **Order book view** (default) — a banner (score, timer), the question type centred beneath it, then a bold header per instrument ("95 Call") over a 3-level order book: offers stacked on the right of a thick centre divider (worst on top), bids on the left (best on top). Every level shows its size, e.g. `(x50)`, and a bar growing out from the divider in proportion to it (full at double the typical size: 200 for options and the underlying, 100 for straddles). **Yours** (sell the bid) and **Mine** (buy the offer) sit next to the divider on every level. Three types, in random order (on the drill config screen, *Arbitrage* and *Improve a market* can each be switched off; *Make a market* is always on — in the single-price view there are no books to trade against, so the only question is working out a price):
  - **Every market shown has bid < ask** (and each deeper level is worse), and **nothing is ever bid for less than its intrinsic value** (or for nothing): call ≥ call − put, put ≥ put − call, straddle ≥ |call − put|.
  - *Make a Market*: only two other instruments' books are shown — enough to work the answer out — and the third is blank. Enter a two-way market: 1 point if the midpoint of the best market the shown books allow is inside yours (at most 1.00 wide), 2 if you have exactly the right bid and offer (an option's best bid is never below its intrinsic value, since you'd always pay that).
  - *Arbitrage Opportunity*: tick the best prices that make an arbitrage and press **Make Trades**, or press **No Arbitrage**. 1 point for any arbitrage, 2 for the best one (or for correctly spotting there is none).
  - *Improve a Market*: there's no arbitrage on the screen, but one market is wider than the other books imply, so it can be tightened — on the bid or the offer — to create one. One order is **far larger than anything else on the screen** — a huge size at the top of one side of one book, with everything else (including the rest of that book) ordinary — and the other prices are anchored on it, because you can always trade against it to hedge: the delta-1 for someone who wants direction (so a deep in-the-money option gives the same exposure), an at-the-money option or straddle for someone who wants volatility (so you improve another ATM option market). The customer doesn't have to be informed. Put in your improved bid or offer — instrument, price and size in lots — and **you're given the trade**, however you did; then tick the other legs that complete the arbitrage and press **Make Trades**. You're never corrected: you can **change your market** any time before you finish (or skip). Up to **4 points**: 1 for improving a correct market, 1 for a price inside the arb-able band (on the first try), 1 for the most competitive price in the right size while still leaving the arbitrage (your final market — the size is whatever the thinnest leg of the hedge can absorb, e.g. 2,000 calls against 1,000 straddles), and 1 for completing the other legs on the first try.
  - You always take a price's entire size, and each price is independent. Only best prices count toward an arbitrage or a right leg; deeper levels are depth, and ticking one is wrong. Wrong answers clear your picks and keep the question.
- **Explain Last Answer:** from the second question on, a button on the right edge pauses the timer and re-draws the last question with the best trade highlighted on the books, plus an explanation of why it was the best — the replication behind a market, the arbitrage and why it's riskless, or, for Improve a Market, the LARGE order that anchors things, the implied market, the arb-able band, the size and the legs. Close it to restart the timer.
- **Single price view:** one price is missing — work it out and type it.

The drills' tick size is a setting too (0.01, 0.05 or 0.10; default 0.05): every price, width and answer follows it.

## End-of-session review

First a quiz: for each of the customers' trades, was it informed (on vol, delta, both) or not — and which trades came from the same customer? (With a fixed underlying, delta and both aren't offered; with fixed vol, vol and both aren't.) Then a **percentage score** over every decision (full marks first try, half second, nothing after; the quiz counts too), the story, the customers (what each was, what they did, how you read each trade), deflection consistency in edge mode, and a summary per step: what was asked, the best decision (the best market and why; the market to improve and the band), every try and how it was judged, missed opportunities, and mistakes with the loss and the answers you gave.

After the review, **Download feedback (PDF)** saves it all as a report titled "yyyy/mm/dd hh:mm Mock Feedback Report" (the file is named yyyy-mm-dd hh-mm Mock Feedback Report.pdf, since a file name can't hold / or :). It shows the board at each sub-step of every step, and for every market you were asked for, the workings: what the screen implies, leg by leg; theo; the edge it needs and where that comes from; any low-risk hedge or arbitrage; and the range that's right. The workings show in the review too.
