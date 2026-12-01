# Simulation redesign: scripted, edge-driven sessions

Status: **built** — arbitrage and edge modes, with a future or a stock, several customers, seeded sessions (section 12, pieces 1–16). This replaces the current simulation (same interface: step-by-step and timed modes, the board, the position panel) with sessions that follow a story and a ladder of puzzles. The drills are unchanged.

Small changes already made and not part of the redesign: the order-book view is **off by default**, and **Pull** removes only the level you pull.

## 1. What makes a session interesting

Taken from two hand-written sessions: the scripted example in section 9 and a recap of a live mock (section 10).

1. **Every decision has a right answer, worked out from the screen.** The skill is finding the replicating package or the low-risk leg, not estimating vol.
2. **Relationships get harder each step:** a put from a call and the future (1:1), a put from a straddle and the future (2:1, so bigger size), a strangle priced through other legs, a butterfly.
3. **Customers create the chances and the user has to notice them:** a bid crossing fair, a lifted offer leaving a one-sided market, a bid creeping up so an arbitrage or a cheap leg appears. The user either asks "what can I improve now?" or it is a missed opportunity.
4. **The story decides which way customers trade.** If vol is going up, customers buy puts, bid straddles and lift offers. Prices drift with the story; they don't jump.
5. **Flow the user can read.** Sometimes one large customer trades across several instruments (sells the 50 calls, then the 48 calls, then the 46 calls, then bids puts and offers calls), and the user has to work out what they want. Flow does not have to be one-way, and there doesn't have to be one large customer.
6. **Deflect after a big trade.** Once you've been hit, your next markets in related instruments should move.
7. **Prices the customer would trade at but isn't showing.** A customer who just sold 900 at 1.82 and now offers 1.85 will really sell at 1.82.
8. **Leg into low-risk instruments** whenever there's good edge or an arbitrage.
9. **A mistake teaches rather than just costing points.** The user is picked off, must flatten, sees the loss, and gets another go.
10. **A missed opportunity gets a bigger hint if it comes round again,** and is marked down in the feedback.

### Who is in the market

- **The user is the only market maker.** No simulated rival market makers (not realistic, but hard to build; maybe later).
- **Customers:** the number per session is random. More customers make two-way flow more likely (never guaranteed). There must always be enough customers, or stale orders, for the user to hedge against. The user is **never told who a customer is**.
- **Why theos move (internal model, never shown or quizzed):** mostly flow in this market and in correlated markets, sometimes information. Each customer has an **impact** (how far their trading moves the theos; arguably the more important factor) and a level of how **informed** they are (section 6).

## 2. Two modes

Chosen for the whole session with a config toggle, **Arbitrage** by default. Arbitrage mode is built first. Scratch mode is dropped.

- **Arbitrage mode:** every fill must be hedgeable at a profit against what is showing. Riskless, integer lots, **flat** means no difference in payoff at expiry, and any strictly positive profit counts.
- **Edge mode:** every fill must carry enough edge for its risk (section 5). A hedge can be an arbitrage or a leg into a **low-risk instrument**. When there is nothing to hedge against, the user must charge more edge than usual.

## 3. Session setup

- **Story:** pick at most **two** of: the underlying moves, vol moves, skew changes. At most **one turning point** per session (e.g. futures up then flat, never up then down then up).
  - Vol up with no skew story: the whole surface rises.
  - A skew story: vol changes spread through the strikes to fit it. A skew-only story leaves at-the-money vol unchanged. When skew widens, puts rise more than calls; calls don't fall.
- **Opening board:** the future plus about four markets, possibly with an early mispricing the user should trade away; the markets retreat when they do.
- **Prices and tick:** prices are **not** scaled to the tick. Sometimes the tick is a barrier to trading, sometimes it hands you extra edge when you trade. With a bigger tick the prices should be higher, but not always much higher.
- **Multipliers:** options are 100, and so is a future (since 2026-12-01: the same as the options, so the Future box has no label; the prompt says so). A stock's multiplier is 1 (it trades in shares).
- **Future liquidity:** no fixed default. A fixed-future session leans to much bigger futures size. How far a trade moves the future depends on how liquid it is: with huge size it takes a very big trade to move it. A trade that takes the whole top level moves the future one tick its way if the customer was informed, and otherwise it refreshes. In a very shallow book it can move several ticks at a time, especially when the futures flow is informed and the underlying is moving a lot. (Recap: futures 49.99 / 50.01 only 100 up, the same as the options, so option trades hit the future hard.)
- **Instruments:** calls, puts, straddles, verticals, strangles, butterflies and **risk reversals**, marked **(C+)** for calls over and **(P+)** for puts over. Butterflies and strangles sit in the existing spread book. **A box is never quoted or asked for**, but trading one for a profit out of its legs is rewarded.
- **Max market width:** 0.3 at a 0.01 tick, scaling to **1.5 at 0.05** and **3 at 0.10**.
- **Sessions are generated**, not hand-written: step templates build their prices backwards from the intended answer so the perfect market comes out as clean numbers.
- **Example numbers (scripted example):** tick 0.01; future 96.99 / 97.01, 10,000 up, held constant; strikes 92, 94, 96, 98, 100; put skew; standard size 500 lots; opening markets e.g. 96 calls 5.87 / 5.93, 98 straddles 9.90 / 10.10 in 1,000, 92/94 call spread 1.54 / 1.56, 94 puts 4.36 / 4.40.
- **Example numbers (recap):** future 49.99 / 50.01, 100 up; strikes 46, 48, 50, 52; standard size 100; 50 straddles 3.68 / 3.80; 52 calls 1.00 / 1.06; 48/46 put spread 0.02 wide in 500.

## 4. Pace and difficulty

- **Step by step:** a 5-step session climbs the ladder at the example's pace. With 10 or fewer steps, the ladder is spread across all of them.
- **Longer sessions:** climb at half that pace up to step 10, then **reset** every 10 steps: a batch of new markets in some instruments is **added** to the board, the user picks off any trades, and the difficulty starts again from the beginning.
- **Timed:** measured in **steps per minute**, default 0.5 (a 10-minute session is 5 steps). The first step comes immediately; later steps about every 2 minutes ± 10 seconds. If the user is mid-prompt (flattening, a P&L question) when a step is due, **the step waits**; the clock keeps running.

## 5. Edge, risk and deflection

- **Risk of a structure** is its delta and its vega. The **edge charged** and the **amount to deflect** are both functions of these.
- **Edge per lot** = a × |delta| × (underlying ÷ reference price) + b × vega, × √(size ÷ standard size) above standard size (so 9× the size needs 3× the edge).
  - Anchors (recap, future 50): the future (100 delta) 1c; the ATM call (50 delta, 8.9 vega) 5c; the 48/46 put spread (12 delta, 1.6 vega) about 1c. Those give roughly a = 0.0001 per delta and b = 0.005 per vega.
  - **a and b are picked per session** (around the anchors) and are implied by the opening markets. The user isn't expected to calculate edge in real time, only to be roughly aware of it.
  - The delta term scales with the underlying, but the underlying won't move enough in a session for this to matter much.
- **Widths stay roughly constant** at standard size. Very large size is the exception (the 900 calls in the recap).
- **Low-risk instruments** (verticals and anything else with a small delta and vega) count as hedges in edge mode. The edge needed to leg into one is a function of its risk.
- **Fair for verticals:** the start-of-day mid, provided the strikes are close; a vertical is unlikely to move much in a session.
- **Deflection:** consistency matters more than size. As a general rule, after a standard-size trade the user deflects by **more than 20% and less than 180%** of the edge charged.
- **Recap benchmark:** the 50/52 call spread (15 delta, 0.6 vega) bought 0.07 under its 0.84 opening mid was a great trade, because the 48/46 put spread (12 delta, 1.6 vega, a similar profile) traded 0.02 wide in 500 lots: 1c of edge in five times the size.

### Edge mode: the rules (answers of 2026-11-19)

- **Theo:** the mid of the tightest market the screen implies; for close-strike verticals, the start-of-day mid. Something the screen can't price: the opening mids adjusted for the flow since, or the new fair value if the markets have been updated. The user should never need a complex mental model, so the session **rarely asks about something the screen can't price** (once per session at most). When it does, a trade there is a chance to update their fairs on everything else, and there must be good ways to reduce the exposure.
- **The best market:** theo ± the required edge for that instrument and size (rounded outward to the tick). Right if each side gives **50%–150%** of the required edge.
- **With an arbitrage hedge:** arbitrage against a low-risk instrument decides how to **hedge**, not where to **price** (answers of 2026-12-01). The best price on each side is the most aggressive one that can be hedged, by an arbitrage, a low-risk hedge or crossing theo on purpose (the arbitrage where they're level); anything less aggressive is wide. After a fill, if the price still captures an arbitrage, completing it is the hedge (flat 1; low risk or delta neutral ½). Quoting too wide for an arbitrage isn't a missed arbitrage; an arbitrage left on the board that the user didn't trade is.
- **With a low-risk hedge:** a hedge that leaves a low-risk structure lets you quote tighter than with no hedge, but not as tight as an arbitrage. Example: having sold the 50 calls, buy the 52 calls, leaving a short 50/52 call spread (not "hedge with the call spread", which leaves bare 52 calls with a risk profile like the 50 calls'). The edge needed is that of the leftover structure, plus what's paid crossing the hedge.
- **No suitable hedge:** get delta neutral and accept the vol edge you were paid. The edge required comes from what the other markets show for comparable risk: you should do the ATM calls for the same edge, in the same size, as the ATM puts (or a little more).
- **Low risk:** a required edge per lot at most **a third** of an ATM option's.
- **What edge is worth comes from the screen (2026-12-01, "like the recap"):** the model only says how edge goes with delta, vega and size. An option needs what the most comparable market showing charges: the other option at the strike first (the calls a little more than the puts, for their delta), then the nearest strikes, the straddle. A low-risk structure's edge is only known if a low-risk market shows in **at least 5× the size** (the recap's 48/46 put spread, 2c wide in 500 against a 100-lot request); without one, low-risk hedges and theo-crossing can't make a price, and with nothing but the delta to hedge with, the arbitrage is the best hedge. The edge ladder's at-the-money rungs put such a market up half the time (always for the real-price and legging rungs).
- **Mistakes:** a side giving less than **half** the required edge is a mistake and can be traded against. Attempting an arbitrage and getting negative edge is a **big** mistake. But crossing your own theo on purpose, to get into a low-risk structure for good edge through another market, is **not** a mistake. After a mistake the user still flattens, and says what the trade lost.
- **Several hedges:** any is right, unless one is clearly better (lower risk for the same edge, or more edge for the same risk); the review shows the best.
- **Deflection:** after a fill, every instrument with the same sign of exposure moves the protective way, by 20%–180% of the edge charged, scaled by how much of the delta and vega it carries — and more at nearby strikes: an ATM fill affects every option, upside fills affect the upside more, downside the downside. Only while the position is open: once it's hedged into something low risk, markets go back to theo. **Consistency is scored**: if two markets' deflections disagree a lot, the review points out the two least aligned.

### Edge mode: the ladder

1. A request in an at-the-money option, standard size.
2. The same in large size (√ size).
3. A repeat customer: a second request in a related option after a fill (deflection).
4. The customer's real price: after their aggressive sale, they show a worse offer.
5. A crossing order without quite enough edge, legged into a low-risk structure.
6. A request with nothing to hedge against.

## 6. Customers

- **Requests show a size** ("98 puts, 2,000"). The session may ask for markets in different sizes. The user may show different sizes on the bid and offer (unusual), and each side is judged separately.
- **Prices the customer would trade at but isn't showing:** after a customer sells at 1.82 and then offers higher (1.85), a user bid of **1.82 or more trades instantly**. A bid up to **3c below** 1.82 makes the customer **offer 1c above the user's bid**. (Mirror image for buyers.)
  - The 3c and 1c came from a 5c edge at a 0.01 tick, so in general they are **60% and 20% of the edge charged** on the instrument, scaled by **√(tick ÷ 0.01)**, rounded to the tick, and at least one tick.
- **Markets after a hedge:** deterministic, from the internal model (section 1). If the user hedges straight after informed, high-impact flow, the hedge market comes back worse (e.g. the straddle bid lower, or not at all), given the size that just traded. It may still refresh if whoever was on the other side of the customer judged them uninformed. In the recap the straddle markets kept refreshing because nobody hedged.
  - **Uninformed:** after you hedge, markets refresh (same price, same size).
  - **Informed:** the hedge market comes back worse by one deflection amount, or not at all.
  - **Very informed:** the theos themselves move afterwards, following the story.
- **Customers can cancel** their own orders and re-insert at different levels. In top-of-book view the user sees only the top and must remember the size behind.
- **Legging opportunities are set up by the session.** When one exists, suggest it **once** and mark it a miss if the user doesn't take it. When an order crosses the theos without quite enough edge to trade outright, reward the user for improving another market that lets them leg against it.

### Several customers (answers of 2026-11-19)

- **2 to 5 customers** a session, each one of: informed on vol, informed on delta, informed on both, or uninformed. Some trade only when there's a good opportunity; others are less price sensitive.
- **Deterministic:** the same session played the same way gives the same outcome (customers always trade the same way). So a session is generated from a seed, and can be replayed.
- **Theos move** through a bit of both: hedging has an impact (the hedge markets react), and now and then (rarely) the underlying markets move before the user has a chance to react.
- **The quiz:** trades can't always be matched to a customer, so for each trade the user says whether it was informed (and how), and then tries to group the trades by customer.

## 7. The standard pattern

For a requested market (the first step, and any later one with a counterparty who wants to trade it):

1. Ask for a market in the instrument.
2. If the bid is at or below the best bid, or the offer at or above the best offer (tighter is possible), ask once more for a tighter one.
3. If they reach the best market on the **first try, trade with them** ("standard pattern with instant reward"): a customer trades in the story's direction and the user completes the other legs.
4. **Second try:** ask again; trade only if they reach the best market on the first or second try. After a **third** miss, stop asking.
5. If the market is valid but wrong, a customer trades the mistake, the order is refreshed in the same size, and if the user trades it again it comes back at **5×** the size. Then the user must flatten, with the payoff chart **hidden**, and then says how much they lost (points per lot of the instrument quoted, the exact amount). The chart is shown afterwards. The original markets are then refreshed (same price, same size) and the user gets another chance to make the market, without being traded with.
6. If the customer can't trade against the user's wrong side (it's the wrong way for the story), another customer trades it, and the user flattens and gives the loss.
7. A **very wide** market (more than 5 ticks per lot per arbitrage): don't trade with them, even if we would have, and say so in the feedback.

Rules that apply everywhere:

- Hedges must be **integer lots**: a reversal from calls, straddles and futures is buy 2 calls, sell 1 straddle, sell 1 future.
- **Reward for an improvement:** any real improvement that gives up **at least half** of the edge the user could give up: a bid ≥ current bid + ½ × (highest profitable bid − current bid), rounded up to the tick (mirror image for offers). In the scripted example that is 9.97–10.04 for the step 2 straddle bid and 4.38–4.39 for the step 3 94-put bid. A real improvement that isn't enough: the customer trades nothing but rests an order at that level, giving the user a second chance; marked a miss if they don't take it.
- **Arbitrages:** any arbitrage is good; the more aggressive, the better.
- Trading is done by clicking **Mine / Yours** on the board with the size dropdown.
- A client request for a size larger than the user's usual is encouraged, and quoting the standard size is a missed opportunity.
- **The size a user may show scales with the square of the width**: half the width, a quarter of the size.
- **Showing more than you can hedge** and being filled is a mistake: the user flattens what they can and holds the rest. In edge mode a low-risk instrument counts as a hedge; with nothing to hedge against, the user must charge more edge.
- **Off-script trades:** the user may insert orders freely and they are never rewarded with a trade. If something is mispriced a customer picks it off and re-inserts at the level they traded, same size. If the user takes a market off script, it is refreshed and the user must flatten; a profitable flatten is rewarded, and one they can't flatten is wrong.
- **"Refresh"** with nothing else said means same price, same size.
- **Pushing:** only push the user on the first market, or where a counterparty wants to trade that instrument.

## 8. Scoring

- **Scored only at the end.** During the session the user sees they are losing money, or is prompted to improve.
- The end-of-session review has a **summary per node**: the best decision, whether they made it, missed opportunities, anything wrong.
- The score is a percentage: **full marks** for something done perfectly on the first try, **half** on the second, **zero** after that. Everything is scored, including "no trade was right".
- **End-of-session quiz:** for each customer, described by their first trade ("the customer who sold 900 50 calls at 1.82"), a quick multiple choice: were they more likely betting on **vol, delta, both, or impossible to tell**? How informed they were, and their impact, are never quizzed.
- The existing 0–10 review is replaced.

## 9. Worked example: arbitrage mode (five steps)

Vol goes up; futures flat. Customers buy puts.

1. **96 puts, arbitrage required.** Best market 4.85 / 4.95. The user buys a call and sells a future to flatten against the call market. The customer buys puts from the user.
2. **98 puts, standard pattern.** Customer wants 2,000 (1,000 straddles + 1,000 futures flatten it). The best market is 5.44 / 5.56. Instead of being traded with, the customer bids 5.53, crossing the user's fair. Then ask for any markets to improve: the user should bid the straddle up to 10.04 and gets the trade, then flattens. Any other improvement is a missed opportunity. The customer then lifts the 5.56s and rests a 5.56 bid for 2,000, so there is no offer. The user flattens, the straddle offer comes back at **10.2** in 1,000, and the user may try to improve the straddle bid (to 10.10 at most) without being given the trade.
3. **92 puts.** Customer makes 3.90 / 4.04 in 500; the user can't trade without giving up edge. The customer bids 3.96; the user should bid the 94 puts up to 4.39, then buy the 94 put, sell the 92 put and buy the 92/94 call spread for a riskless profit. If they don't, bid 3.98 and ask again; no response is a miss. The call spread offer refreshes (same price, same size). Then the standard pattern for the 92/94 put spread: the best market is 0.43 / 0.47.
4. **98/100 call spread 1.19 / 1.23; 96 calls refreshed to 5.92 / 5.98.** Ask for a market in the 96/100 strangle. Fair 4.58 for the 98 call (from a 5.56 put bid and 10.2 straddle offer), 100 calls 3.37, 96 puts 4.95, strangle 8.32. Best market **8.24 / 8.40**. The hardest step. The customer buys it. No hints.
5. **96/98/100 call butterfly,** fair 0.16. The customer *offers* the fly at a price where tightening another market (the 98 puts or the 96 calls) gives the user an arbitrage against it. The best market, if only profitable flattening counts: 0.08 / 0.25.

Beyond step 5 (not part of the first version): massive orders in the inter-dealer broker (IDB), more spreads, updated call and put markets, and new markets in new instruments.

## 10. Worked example: edge mode (the live mock recap)

Future 49.99 / 50.01, 100 up; standard size 100. One large seller, never identified.

1. **50 calls, 100 lots.** From the 50 straddles (3.68 / 3.80) and the future the calls are 1.835 / 1.905; 1.82 / 1.92 has 1.5c of edge. The 52 calls trade 1.00 / 1.06, so the 50/52 call spread (15 delta, 0.6 vega, opening mid 0.84) is a low-risk out. **The customer sells 900.** The right response is to hedge at once (straddles, future, or leg into the call spread). Then the customer offers 1.85 in 100: read it as an offer at 1.82 or lower.
2. **48 calls.** Working from the future, the 46 puts and the 48/46 put spread gives 3.15 / 3.25, but after selling 900 calls the user should deflect: **3.09 / 3.20**. Either sell the 48/50 call spread for 1.38 (0.05 expected edge) or get more edge to get longer delta and vega. The customer sells again and offers 3.18.
3. **Someone hedges** with the future (twice), straddles, 46 puts and 48/46 put spreads. Everything refreshes except the future the second time, which ticks to 49.98 / 50.00.
4. **46 calls:** the same mistake again; the customer sells and offers 4.68.
5. **The customer bids 1.85 in the 50 puts and offers 1.83 in the 50 calls** — leaning short delta. With the implicit 1.82 offer in the calls, that's like the customer selling at least 100 futures at 49.97 while the user can sell at 49.98. A trade if the user treats the flow as informed; not if they're avoiding positions.
6. **52 puts:** offered 3.08, should have been much more aggressive. Selling the 52 puts at 3.07 and the future at 49.97 is a synthetic short 52 call at 1.04; then bidding the 50 calls and lifting the customer's 1.81 offer buys the 50/52 call spread for **0.77**, 0.07 under the 0.84 opening mid. A great trade.

Takeaways: leg into low-risk instruments for good edge or arbitrages whenever you can; consider prices the customer would trade at but isn't showing; deflect prices after big trades.

## 11. Clarifications already given

| Topic | Answer |
|---|---|
| The recap | Further examples of an interesting session, relevant to both modes. Interesting flow is not only one-way flow. |
| Rival market makers | None for now; the user is alone. Maybe later. |
| Customer identity | Never told. There isn't always one large customer. |
| Deflection and edge | Both a function of the structure's delta and vega. Widths mostly constant, except in very large size. Deflect between 20% and 180% of the edge charged; be consistent. |
| Low-risk legs | Count in edge mode; the edge needed is a function of their risk. Start-of-day mids are fair for close-strike verticals. |
| Customer's real price | Bid at or through their last aggressive price: instant trade. Up to 3c below: they offer 1c above your bid. |
| Probing for size | Not simulated (no rival market makers). |
| Reading the customer | End-of-session quiz: vol, delta, both, or impossible to tell. |
| Hedge markets after a trade | Deterministic, by how informed the customer is. Hedging straight after informed flow finds a worse market. |
| Future liquidity | No default. Fixed future leans to much bigger size; liquidity governs how far trades move it. Multipliers shown, sometimes varied. |
| Legging setups | Built by the session; suggested once, a miss if not taken. Reward improving a market that lets the user leg against an order that crosses theo without enough edge. |
| Reward band | Any real improvement giving up at least half the edge available. Not enough: the customer rests at that level for a second chance. |
| Arbitrage aggressiveness | Any arbitrage is good; reward the most aggressive. |
| Request size | Shown. |
| Size per side | Can differ (unusual); judged per side. |
| Showing too much | A mistake. Low-risk instruments count as hedges in edge mode; with nothing to hedge against, charge more edge. |
| Scratch mode | Dropped. Two modes only: arbitrage and edge. |
| Ramp | Across all steps when 10 or fewer; reset every 10 after. |
| Reset | New markets added. Customers may cancel and re-insert; top-of-book view hides size behind. |
| Timed mode mid-prompt | The step waits. |
| Tick size | Prices not scaled; the tick can be a barrier or a source of edge. Bigger tick: higher prices, not always much higher. |
| Instruments | Risk reversals yes, marked (C+) / (P+). No boxes. Flies and strangles in the spread book. |
| Skew widening | Puts rise more than calls; calls don't fall. |
| Edge function | Anchors confirmed; a and b picked per session; delta term scales with the underlying; √ size scaling. |
| Why theos move | Mostly flow (here and in correlated markets), sometimes information. Impact matters more than informedness. Internal model only. |
| Reward band rule | Confirmed: half of the edge available, from the current best price. |
| Loss question | The exact amount. |
| Customer's real price at other ticks | 60% / 20% of the edge, scaled by √(tick ÷ 0.01). |
| Boxes | Never quoted; trading one for profit is rewarded. |
| Mode toggle | Arbitrage / Edge; Arbitrage was built first. Edge is the default since 2026-12-01 (see "Default settings"). |
| Number of customers | Random; enough customers or stale orders to hedge against. |
| Multipliers | Options 100; the future 100 too (always, since 2026-12-01: no label on the Future box); stock 1. |
| Moving the future | One tick on an informed trade that takes the top level; several in a very shallow book. |
| Config | Every existing setting stays. Fixed future / fixed vol choose a different story. Strikes, trade pace and starting position are generator inputs. Spread features stay; the generator still decides which instruments appear. Add the Arbitrage / Edge toggle. |
| Delta-1 | Futures first. When stock is added, P+S and B/W can be switched off (on by default). With a future there's no r/c, so P+S and B/W aren't tradeable: never on the board, and the config box is greyed out (2026-12-01). |
| Session names (2026-12-01) | Any name works as a session, up to 30 characters in full; longer ones tick over (folded onto 30: the 31st added to the 1st...). Different names may share a game: names to games needn't be one-to-one. Built: `parseSessionCode` (seed.js) keeps the app's base-36 codes, and hashes anything else (case and outer spaces ignored) into the seed; the name is shown on the prompt bar, the review and the PDF. |
| Board make-up (2026-12-01, session "Nas Is Like") | Strikes and the future needn't line up as in the mock: strikes 0.5, 1, 2, 2.5... apart (any nice spacing from about 0.8% to 4% of the price), the future anywhere on the tick. At most **2 verticals**, **2 straddles** (at the money too) and **1 other structure** in the spread book showing at once (customer orders count), or everything else is too easy to price. A traded vertical comes back at the same price, or at most a tick wider. Only verticals must be right at the start: an opening mispricing can be an option, a straddle or a spread-book structure (the last two only against the outright options showing), and once it's traded, or the first step starts, it comes in to the right price. |
| A new market each time (2026-12-01) | Don't ask for the same market step after step (the edge ladder asked for the at-the-money option nearest the money over and over), unless it's the same line of questioning (within a step: tighten, the same customer's next question). Revised: twice in a row is fine, three times isn't; ask for a variety, including the spread book and the IDB. Built: a market asked for in each of the last two steps isn't asked for again (`recentlyAsked`, templates.js), and one asked for last step goes to the back of the queue (`askedLastStep`); the edge ladder asks for a wider vertical in the spread book in the middle of a session as well as at the end; the broker calls twice in sessions of 8 steps or more (one in each half). Requests on the board say "Make me a market in …" ("a customer" is the broker's line). |
| Passing, legged verticals (2026-12-01, session "Broken") | The user can always say no and move on: every request prompt (the first ask, "can you tighten?", "very wide") has Pass / No — move on, and the broker call No price; scored as wrong, and the review says so. A 55 call market of 3.12 / 3.22 through the 54.5 calls (3.43 / 3.47) is good: 3 ticks of edge on the call spread where the put spreads show 1.5. Rule: a low-risk structure made by trading an outright option needs double the edge the benchmark vertical suggests (the option leg is less certain). Built: `LEGGED_STRUCTURE_FACTOR` (edge.js); and where there's an arbitrage, the low-risk hedge (not keeping the vol) is what competes with it on price, so 3.13 / 3.21 beats the arbitrage's 3.09 / 3.25. Also: customers don't quote options worth less than two ticks (strikes far apart), and the broker doesn't ask about one you can't bid. |
| Trusting a mid, strikes far apart (2026-12-01) | A third way to trust a theo: the outright market it comes from is narrow (no wider either side than 1.5x the model's edge for the target, and a tick); then either the arbitrage or the vertical method is fine. Rungs that teach a low-risk hedge now either size the theo market or make it narrow. A fifth of sessions (2026-12-01) have strikes far apart (0.7 to 1 standard deviation: deltas from under 10 to over 90), which makes verticals less reliable, so everything needs more edge. Built: a structure's vega at risk counts each strike's vega, offsetting only as much as the strikes' vols move together (`vegaRiskOf`: correlation exp(-sd apart / 20)); a single option or a straddle is unchanged, the recap's 50/52 call spread stays low risk (22% of an ATM option's edge, the recap's "about 1c against 5c"), close verticals 10%-20%, far-apart verticals mostly 35%-58% (not low risk; deep in-the-money pairs, with little vega, can still be). |
| Known values (2026-12-01, session "MF DOOM") | A market in 500 97 puts with the 97 calls 5.35 / 5.52 in only 500: 4.93 / 5.12 isn't too wide. Using the calls' mid for the puts' fair needs much more size there; otherwise vertical pricing (the 96/97 put spread) shouldn't be used for the first market. Built: a low-risk hedge, a theo-crossing route or a legging band only counts if the structure it leaves has a known value: the target's theo comes from markets showing at least 5× the size, or the vertical left is showing, or showed at the start of the session. Rungs that teach a low-risk hedge put that size in the theo market. Also: the single-price view's Yours / Mine open the size ticket (5, 10, 25, 50, 100, Max). |
| Wider verticals (2026-12-01) | Customers can ask for wider verticals in the spread book (two or more strikes apart), never there at the start of a session. Built: `wideVerticalRequest` (templates.js); the arbitrage ladder's structure rung asks for one 40% of the time, and it's the edge ladder's 7th rung (`edgeWideVertical`). Each end is priced by an option at the strike (an ordinary market goes up there if nothing shows). With 2 verticals already showing, the low-risk benchmark comes from customers showing size in one of those rather than a third vertical. |
| Edge benchmarks (2026-12-01) | From the "Freddie Gibbs" session: a market in 100 84 calls with the 84 puts 3.60 / 3.72 and the 86/88 put spread 1.01 / 1.04 in only 100. The user can't go tighter than 4.60 / 4.72 and would make 4.58 / 4.74 (the arbitrage), since the call spread's edge isn't known (it would be with the put spread in 500), and the calls need a little more edge than the puts. Built: edge benchmarked on the screen (section 5). |
| Default settings (2026-12-01) | Future, 5 strikes, 0.01 tick, no order book view; Edge, step by step, fixed future; vertical spreads, spread book, P+S and B/W, IDB all on; no starting position, position shown; 40 steps. |
| Old engine | Kept in the code, deprecated, with comments; the new engine is what runs. |
| First milestone | The five-step scripted example from generated templates, step by step, with the new review. |
| Edge mode | See section 5, "Edge mode: the rules" and "the ladder" (answers of 2026-11-19). |
| Several customers | See section 6, "Several customers". |
| Stock | Fixed r/c, P+S and B/W strike-relative (the user can switch them off), straddles in the spread book; combos may come up but needn't every session. |
| Straddle offer in step 2 | **10.2** (10.28 was a mistake). |
| Last straddle-bid improvement in step 2 | Scored, but not pushed. |
| Stock pricing (2026-11-30) | Confirmed: options priced off the forward (stock + r/c), so C − P = S − K + r/c exactly at every strike. |
| B/W (2026-11-30) | Quoted without the stock: just the put + r/c. Buying it at the offer is long that price (as built). |
| Arbitrage against the edge rule (2026-11-30, clarified 2026-12-01) | It's about hedging, not pricing. If you can't get an arbitrage, still do the low-risk trades. If you can hedge both ways, do the arbitrage. If a low-edge instrument lets you make a better price, make it and hedge that way. So the best price is the most aggressive hedgeable one. |
| Missed arbitrages in edge mode (2026-12-01) | Only an arbitrage on the board that the user didn't trade counts as missed, not a price too wide to do one. |
| Next pieces (2026-12-01) | In order: (A) crossing your own theo on purpose into a low-risk structure; (B) a PDF report of the user's performance, named "yy/mm/dd hh:mm Mock Feedback"; (C) the IDB. |
| The IDB (2026-12-01) | A broker calls asking for a quote. While it's open the user can't trade anything on the board; they give a price. If it's reasonable (by the rules above) they're rewarded with a trade; if it gives away too much edge they're punished with one. |
| Opening-board mispricing rate (2026-11-30) | About a third to a half of sessions is fine. |

## 12. Build plan (arbitrage mode, futures first)

Each piece is finished and checked before the next.

1. **Replication solver** (`js/solver.js`) — **done.** Implied and perfect markets for any instrument across strikes, hedge capacity, flatness, arbitrages on the screen. Checked against section 9: 96 puts 4.85 / 4.95, 98 puts 5.44 / 5.56, straddle bid 10.04, 94 put bid 4.39, 92/94 put spread 0.43 / 0.47, strangle 8.24 / 8.40, fly 0.08 / 0.25.
2. **Engine switch and skeleton** — **done.** `js/scripted.js` (lifecycle, step runner, prompt bar, the user's trades) and `js/scenario.js` (future, strikes about 2% apart, vol and put skew, the multipliers, the edge model, an arb-free opening board). The old engine stays in `js/simulation.js`, marked deprecated. Stock, timed and edge sessions fall back to futures / step by step / arbitrage for now, and say so.
3. **Standard pattern** — **done.** `js/patterns.js`. The request box (with a size per side), judged against the solver's best market: perfect, too wide (asked to tighten), very wide (more than 5 ticks outside: called out, no trade) or unhedgeable. Perfect on the first try scores 1 and the second 0.5, and both trade; after a third miss it stops. The customer takes up to the size asked for, then the user hedges until the position is back where it was (or says they can't). Size per side is recorded as right / too small / too big. Until piece 4, an unhedgeable market is sent back with a warning rather than traded. Until piece 6, every step asks for something the screen can price.
4. **Mistake flow** — **done.** A side that can't be hedged at a profit is traded (by the step's customer if it's their side, another customer if not), who puts the same order straight back up; trading it out again brings it back at 5× the size. The user flattens with the payoff chart and greeks hidden, then gives the exact loss per lot of the original trade (two goes; the right answer is shown after). Everyone else's markets are put back as they were, and the user makes the market again without being traded with (so the best they can score is half).
   - Bug fixes alongside: structures with a short leg (verticals, risk reversals, flies, condors) can be quoted negative; a scripted session's risk reversals keep the direction they open with, marked (C+) / (P+), so their price can go negative. Improvement rewards go through a guard: once one side of an instrument has been rewarded, improving the other side gets no trade (the old engine filled both sides of a straddle bid and offered inside the market, over and over; the new one never rewards an improvement outside a step's script).
5. **Crossing order and improvement** — **done.** A customer order in X through fair, not an arbitrage on its own; the user is asked "any markets you'd improve?". An improvement in any market whose hedge uses X's order, giving up at least half the edge (from the best price showing, or from fair if nobody shows one), is traded with through the guard, and the user legs it. A real improvement that's short: a customer shows the other side at the qualifying price ("that level" read as the qualifying price), taking it is the second chance. "Nothing to improve": the customer pushes X two ticks (never into an outright arbitrage) and asks once more. Scores 1 / 0.5 / 0. Unrelated or through-the-limit improvements are recorded, not rewarded. Until piece 6, every even step is a crossing order found on the random board (most of the time there is one; otherwise it's a request).
   - Also: a scripted session's books keep the size behind the top. The single-price view still shows only the best price, but improving and then pulling no longer wipes out the customer's price underneath.
6. **Generator templates** — **done.** `js/templates.js`, with the story in `js/scenario.js`.
   - **Story:** up to two of future / vol / skew, at most one turning point (a part moves, then holds). Fixed future: vol and skew only; fixed vol: the future only. Informed customers trade the way the story takes each instrument (a coin toss if it barely moves).
   - **Between steps:** last step's one-off customer orders go, and any market that no longer brackets fair is moved back around it (prices drift, they don't jump). The screen never starts a step with an arbitrage on it.
   - **The ladder:** parity1 (1:1) → parity2 (2:1, then a crossing order in it, improve the straddle, then the customer takes the user's other side, the user flattens and the straddle comes back 2–4 ticks worse) → box (a customer's wide market, then their order through fair; improve the neighbouring option and leg through the other type's vertical; then a market in the vertical) → multiLeg (a strangle or risk reversal through other legs; without the spread book, an option from the next strike's option and the vertical) → fly (then a customer order through fair in it). Up to 10 steps the ladder is spread over all of them; longer sessions start again every 10 steps — the customers pull their old option markets near the money and new markets go up. A rung the board can't support falls back to an easier one, then to a plain request.
   - **Whole lots:** every size is one the hedge can do in whole lots of each leg (a 2:1 hedge needs an even number; a future of 1,000 needs futures in tens), and a customer only takes a hedgeable quantity.
   - The opening board stays out of the ladder's way (verticals, straddles, options away from the money). A request can land where only an old quote of the user's sits (it replaces it); a spread-book slot holding only an old quote of the user's can be reused (they're told).
   - Not yet: the worked example's last straddle-bid improvement in step 2 ("scored, not pushed"), and an early mispricing on the opening board.
   - Checked by whole sessions played through the engine by a perfect player: every decision scores 1, every session ends flat and in profit, all five rungs come up, and on 1–5 strikes, every tick, with and without spreads and the spread book, and 10–25 steps.
7. **Off-script rules** — **done.** `js/offscript.js`.
   - **Orders:** never rewarded with a trade. One that's mispriced against the screen (a bid above what the other books say it costs to buy, an offer below what they'd pay) is picked off by a customer, who puts the same order back up (5× if traded out again); the user flattens with the chart hidden and gives the loss, which is what's scored. Checked when an order goes in between steps, at the end of each step, and at the start of the next (after the story's drift).
   - **Takes:** during a step, only when the step is waiting for one (hedging, a second chance); otherwise refused with a message. Between steps, from flat, a take is off script: the market is refreshed (a one-off order comes back too) and the user must flatten (Next waits). A profitable flatten is an arbitrage spotted (scored 1); breaking even or losing scores 0, as does not flattening. Carrying a position from earlier, a take is just managing it.
8. **End review and quiz** — **done.** `js/scriptreview.js` (the old 0–10 review in `js/review.js` is kept, deprecated).
   - **Quiz first:** the customer is described by their trades ("bought 500 96 Put at 4.95, and then ..."): vol, delta, both, or impossible to tell? It counts as a decision.
   - **Score:** a percentage over every decision recorded — the market (1 / ½ / 0 by try), hedging a fill, legging against a crossing order (1 / ½ / 0), each loss answer (1 / ½ / 0), flattening when the customer takes your other side, an off-script arbitrage spotted (an off-script take that just lost the spread is neither rewarded nor marked wrong; not flattening it is wrong).
   - **Per step:** what the step was, what was asked, the best decision (the best market and where the hedge stops paying; the market to improve and the band), every try and how it was judged, missed opportunities, other orders that were no use, size notes, mistakes with the loss and the answers given, and the story behind it all.
   - **Limitation:** one informed customer per session, whose bet follows the story (future → delta; vol or skew → vol; both → both; hardly trading → impossible to tell). Several customers, each with their own impact and information (section 6's internal model), are still to come.
9. **Timed mode** — **done.** The pace slider is now "Step pace": steps a minute, half its old number (the default 1.0 is the doc's 0.5). Steps = length × pace (10 minutes → 5). The first step comes straight away, the rest about every 60 / pace seconds (± 10 s, less at faster paces). A step that comes due while the user is busy waits; the clock doesn't. The session ends when the clock runs out, once any step in progress is done. Between steps the prompt bar counts down to the next one and the user can trade; the clock shows time left and the step. The story still moves one notch a step.

**Next pieces:**

10. **Seeded sessions** — **done.** `js/seed.js`. Every random choice comes from a generator seeded by the session's code, reseeded at the start of every step (so a step goes the same way whatever happened between steps). The code is shown on the prompt bar and in the review; typing it on the config screen replays the session (or plays a friend's, with the same settings). Restart and "Replay this session" replay it; "New session" starts a new one.
11. **Several customers** — **done.** `js/customers.js`. 2–5 customers, informed only on parts of the story that move (at least one informed), each price sensitive or not, each with an impact. Every customer action is made by one of them: instruments suit their type (vol customers trade vega, delta customers delta), informed ones trade their own part of the story, and a trade that's already decided (someone hitting your improvement) is given to a customer who'd believably make it. A less price-sensitive customer trades a market that's a little wide on the first try (half marks: tighter was possible). After the user hedges an informed customer's fill, the markets hedged through come back worse; rarely, an informed fill moves a hedge market before the user can react (both only ever widen a market, so neither can make an arbitrage). The quiz lists the customers' trades (up to 10; not pick-offs or mistakes, which say nothing about a view): for each, informed on vol / delta / both / uninformed, and a customer letter to group them; scored on the trades read right and the pairs grouped right. The review reveals each customer, what they did and how each trade was read.
12. **Edge mode, the rules** — **done.** `js/edge.js`; the Edge option on the config screen is live.
    - **Theo:** what the screen implies first; a close-strike vertical it can't price, its start-of-day mid; then the instrument's own mid; then the model. (Implied comes before the start-of-day mid: the story can move a vertical enough that the old mid gives an inverted market.)
    - **Required edge, per side:** the least of the instrument's own edge and, for each market showing, the edge of the structure left after trading a lot of it against yours (if that's low risk: at most a third of an ATM option's edge) plus the cost of crossing that market. Best market: theo ∓ that, rounded outward. An arbitrage's market is the standard where there is one (judged strictly), unless the edge rule is tighter by more than a tick.
    - **Judging:** each side right if it gives 50%–150% of the required edge; less is a mistake (a big one where there was an arbitrage) and is traded; more is too wide. Checked on the recap: with the straddles, 1.83 / 1.91 (the recap's 1.82 / 1.92 is asked to tighten); without, 1.84 / 1.92 through the 52 calls.
    - **Arbitrage against the edge rule (2026-11-30, clarified 2026-12-01):** the best price on each side is the more aggressive of the arbitrage's and the edge rule's (the arbitrage where level; the old "tighter by more than a tick" allowance is gone). Less aggressive is wide; through both is a mistake (big where there was an arbitrage). After a fill at a price that still captures an arbitrage, completing it is the hedge: flat 1, low risk or delta neutral ½, and the review says so. A missed arbitrage (2026-12-01) is only one left on the board: when a step's work is done, any arbitrage among the other participants' prices is noted (`noteBoardArb`), and if none of its legs is traded before the next step or the end, the review says "A missed arbitrage" with its legs and profit (`missedBoardArb`, a note, not scored). The opening board's mispricing keeps its own scoring. The recap's 1.82 / 1.92 with the straddles is asked to tighten (the arbitrage gives 1.83 / 1.91). A fill is hedged through the arbitrage if the price traded still captures it, else by the edge rule's hedge (`edgeFillHow`). A market that's an arbitrage both sides isn't scored on deflection. The ladder's rungs pick their setups by the edge rule's classification (`edgeHow`), and the real-price rung's X is the edge rule's bid.
    - **After a fill:** hedge until delta neutral or in something low risk, then "Done hedging": low risk (or flat) 1; delta neutral 1 if no low-risk hedge was there, ½ if one was; else 0. Mistakes: flatten exactly and give the loss.
    - **Crossing theo on purpose** is piece 17; crossing-order windows use the edge ladder's rules (piece 14).
13. **Edge mode, deflection** — **done.** After a fill the user only delta hedges, the position stays open (until it's flat or low risk again). Each instrument's expected deflection: the edge charged on the fill (more for size) times how much of the open risk it shares, measured on delta and on vega spread over nearby strikes (so ATM positions move every option, neighbours most). The best market moves with it; the user's mid must move 20%–180% of it the right way (½ for the right way but too little or too much). Across the session, deflections are compared to each other: consistent scores 1, and the review names the two least aligned markets. Checked on the recap: short the 50 calls, delta hedged, the 48 calls deflect up about 3.6c.
14. **Edge mode, the ladder** — **done.** `js/edgeladder.js`: the six rungs above, at half pace over 12 steps (then a reset). ATM request (theo through a wide market in the other option, a neighbouring option as a low-risk hedge); the same in 4–9× size; a fill with no low-risk hedge then the same customer in the neighbouring option (deflection); the customer's real price (sold at X elsewhere, offers X + 3 ticks; a bid at X or better trades at once, exactly X scores 1; a bid up to 60% of the edge below X brings their offer to the bid + 20% of the edge, scaled by √tick — a second chance; X is where buying is a good trade with a low-risk hedge); a crossing order through theo by less than half its edge, legged into a vertical (the band from the vertical's edge requirement); and a market with nothing to hedge against (customers pull the neighbouring markets). Checked with whole sessions by a perfect player: every market right first time, the real price read, the vertical legged.
15. **Stock as the delta-1** — **done.** A scripted stock session prices its options off the stock's forward (stock + r/c) with no discounting, so C − P = S − K + r/c holds exactly at every strike, and holding stock to expiry costs the carry (a conversion at fair locks in exactly nothing). The r/c is fixed for the session and shown; the stock trades in shares. P+S (the call less r/c) and B/W (the put plus r/c) are on the board and can be switched off on the config screen (on by default); the 1:1 rung asks about them too. Straddles and combos live in the spread book; combos (like risk reversals) keep the direction they open with and can go negative.
    - **B/W convention:** the scripted engine books a B/W the way it's quoted and priced: buying it at the offer is the position that gains as that price rises (short the stock, long the call = long the put plus r/c). The deprecated engine booked "buy B/W" as long stock, short call, which contradicted its own price.
    - Also fixed on the way: a request that can't get a spread-book slot is skipped cleanly (not left waiting with no box); in stock mode the multi-leg and fly rungs don't use straddles as routes (they'd take the book's two slots); crossing setups avoid a side where the user already has an order.
16. **Loose ends** — **done.** After the 2:1 rung's customer takes the user's other side, improving the straddle into the band against the customer's resting order before the next step is scored, with no prompt and no trade (the worked example's band comes out 10.00–10.10 from 9.90). An early mispricing on the opening board in about a third to a half of sessions (tried in 70%; it needs a market the rest of the board can price): one market through what the others say it's worth; trading it away before the first step (take it, then flatten) is scored, and missing it is a miss. Once traded, or when the first step starts, it comes in to the right price (never a vertical; a straddle or spread-book structure only against the outright options, 2026-12-01); a timed session gives 20 seconds before the first step when there is one.

17. **Crossing your own theo on purpose (A)** — **done** (2026-12-01). `theoCrossRoutes` in `js/edge.js`: for each market showing through its own theo on the side the user would hedge with (with the size; through the model's fair value too, since a customer's order through theo drags the screen's theo of whatever it prices), the structure left after trading it against the target, delta hedged with the delta-1 if that's what makes it low risk. If it's low risk, the side may go through the user's own theo: the package (the side, the hedge's edge net of crossing the delta-1) must give 50%–150% of the structure's edge. Where that's more aggressive than the other hedges it's the edge rule's best price (`how` 'cross'); otherwise a side that would be a mistake but is right through a route scores (`crossRescue`). It competes with an arbitrage on price like any hedge: the more aggressive wins. After the fill, the route's legs are the hedge: legging into the low-risk structure scores 1, delta neutral ½. The review gives the route ("buying the 50 Call at 1.81 (through its theo) leaves something low risk"). Checked on the recap's step 6: with the customer offering the 50 calls at 1.81, the best 52 puts offer is 3.00, through their 3.03 theo and better than parity's 3.08 arbitrage; the same offer without that order is a mistake.
18. **The feedback report (B)** — **done** (2026-12-01). `js/report.js`: after the quiz, the review screen has **Download feedback (PDF)**. The PDF is titled "yy/mm/dd hh:mm Mock Feedback" (when the session ended), with the session code, mode, delta-1 and steps under it, then the review exactly as shown (score, story, quiz, customers, every step with its marks and notes), on A4 pages. A file name can't hold "/" or ":" on Windows, so the file is "yy-mm-dd hh-mm Mock Feedback.pdf". The PDF is written by the app itself (Helvetica, no library), so it works offline from the file.
19. **The IDB (C)** — **done** (2026-12-01). `js/idb.js`, in the IDB panel the deprecated engine had (the config screen's **IDB** switch, on by default). Once a session (four steps or more), at a step from 3 on fixed by the seed (or the next step, if there's nothing to ask about), a broker asks for a market in an option nobody is quoting that the board can price, in 1–3× the standard size. The board is frozen (no takes, no orders, no request boxes) until the user quotes in the panel; an invalid quote is sent back and isn't a try. The quote is judged like any market: arbitrage mode by the hedge; edge mode by today's rules (an arbitrage the standard, the edge rule scoring too, crossing theo on purpose allowed). Right: the broker's client trades the side they want (1), and the user hedges as after any fill. Gives away edge: the client trades the side that's wrong (0), and the user flattens and gives the loss. Too wide: nothing done (½, or 0 if very wide). The review shows the call, the best market, the quote and what happened.

## 13. Open questions

See the conversation of 2026-11-18; answers go in section 11 as they come in.
