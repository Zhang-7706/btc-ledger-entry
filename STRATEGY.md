# BTC Ledger bot — strategy

## The idea

Ride a confirmed uptrend in small size and cut the position the moment it
turns. The score is final BTC times (1 − worst drawdown), so a 5%
drawdown costs five times more than a 5% gain earns. The bot is built to
lose as little as possible first, and to catch a trend second.

## Signals

One asset at a time (ETH, SOL, RAY, each quoted in BTC). On every candle
the bot keeps two exponential moving averages of that asset's closes: a
fast EMA over 6 candles (1.5 hours) and a slow EMA over 24 candles
(6 hours).

- **Enter** when the fast EMA is above the slow EMA **and** the candle
  just closed up, with 30% of total holdings. Both conditions must hold:
  the crossover alone is not enough, and a single up candle without the
  trend behind it is not enough.
- **Exit** when the fast EMA falls back below the slow EMA, or when the
  close falls 1% below the highest close since entry (a trailing stop),
  or when total equity falls 1% below its own peak (a global stop that
  exits every position, one asset at a time as its lines arrive).
- **Size**: every entry spends 30% of total holdings. The bot never holds
  more than three positions, and never spends BTC it does not have: it
  tracks its own balance and positions, and a buy is only sent when the
  spend fits in the free balance.

## What it does not do

- No shorting: it can only buy and sell long positions.
- No leverage, no martingale, no averaging down: a losing position is
  sold, never added to.
- No randomness and no clock: the same lines always give the same
  answers, so the replay's two runs agree.
- No network, no files, no state outside the line stream: every decision
  comes from the candles the replay sends.

## Practice result

On the kit's practice window (15-minute candles closing 2026-12-01
00:15 UTC through 2026-12-04 00:00 UTC, 288 steps), graded with the
kit's own grader:

- Score: 0.9792 BTC (final 0.9896 BTC, worst drawdown 1.04%)
- 8 trades (ETH 6, SOL 2, RAY 0), 0 rejected decisions
- Fees paid: 0.0072 BTC

For comparison, the kit's momentum baseline scores 0.6209 on the same
window (final 0.7880 BTC, worst drawdown 21.20%, 440 trades, 0.2324 BTC
in fees): trading every candle direction destroys the score through fees
and drawdowns. This bot trades 8 times in 3 days instead.

## Stability

The 1% stops were not picked from one lucky number. The same
configuration was scored on each half of the practice window separately,
and on neighbouring settings, before it was chosen:

- Full window: score 0.9792, final 0.9896 BTC, worst drawdown 1.04%
- First half (144 steps): score 0.9777, final 0.9900 BTC, drawdown 1.24%
- Second half (144 steps): score 0.9784, final 0.9901 BTC, drawdown 1.18%
- Neighbours at 1.5% stops: 0.9654; at 2%: 0.9529; at 4%: 0.9188

The score moves slowly as the stops move, so the choice is not a sharp
optimum fitted to one window. The wider stops only win when the window
trends up for a long stretch, and even then they give back most of it
through deeper drawdowns.

## Limits

The practice window was a downtrend for alts against BTC, so the best
bot there was mostly the one that lost the least. If the final window
trends up, this bot rides it in 30% size with a 1% trailing stop; if it
trends down, it stays mostly in BTC. Either way the drawdown stops are
what protect the score.
