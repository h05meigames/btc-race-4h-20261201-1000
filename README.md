# btc-race-4h-20261201-1000

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/h05meigames/btc-race-4h-20261201-1000/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/h05meigames/btc-race-4h-20261201-1000/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

Slice-and-ladder scalper for the [BTC scalp race on 1-minute bars](https://make.fun/bounty/btc-race-4h-20261201-1000) ($100 pot, 50 paid places, $20 for 1st). The bot trades Coinbase Wrapped BTC (cbBTC) against USDC, minute by minute, starting from $1,000 of paper money.

## Strategy

On 1-minute bars the price mostly drifts sideways in flat stretches and then moves in short bursts. This bot only trades the bursts, and banks them in slices so that one good move produces several filled trades (the race needs at least 20):

- **Entry** — the 3-bar log return fell at least 24 bps (a sharp dip to buy) or rose at least 11 bps (a breakout to chase). The position is built in 3 fixed slices of the starting capital (one per signal bar), so repeated bursts while holding add to the position instead of being ignored.
- **Exit, take-profit ladder** — the position is sold in eighths: one eighth at +8 bps over the filled cost basis, then at +15, +22, +29, +36, +43, +50, and the rest at +57. A runner that clears every rung pays up to 3 buys + 8 sells. Eight rungs keep every rung's sale well clear of the $100 minimum notional, so no sale sits on the boundary.
- **Risk exits** — the whole remainder is sold at −200 bps under cost, or −120 bps under the highest close since entry (trailing stop), or after 105 bars held. One bar of cooldown follows a full exit.

Every decision uses only closes the harness has already sent; the bot is fully deterministic (no clock, no environment, no randomness). Sizing uses fixed slices of the starting capital, never a share of the cash on hand, so ladder proceeds are never re-deployed into the same position at worse prices.

## Local dev grade

```
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```

Dev window (1,440 bars, 24 h): **net PnL +12.96 USDC, 147 trades, win rate 0.67, max drawdown 1.82%** — dev gate passed (PnL > 0) and guardrails met (≥ 20 trades, drawdown ≤ 25%). Two executions reproduced byte for byte. On rolling 240-bar windows of the dev data the bot makes 20–29 trades, so it is built to clear the race window's 20-trade bar as well.

## Referral

- Bounty: https://make.fun/bounty/btc-race-4h-20261201-1000
- Referral: https://make.fun/r/0ene8b3q
