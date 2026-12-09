# pumpfun-surge-bot

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/AndhyzVancukers/pumpfun-surge-bot/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/AndhyzVancukers/pumpfun-surge-bot/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

Surge Catcher: a momentum paper-trading bot for make.fun's Pump.fun 6H Paper Sprint. It trades 10 SOL of paper money on a 6-hour pump.fun replay, buying only young liquid coins already up 40% on buy-dominated flow, banking half at +25%, riding the rest to +100% or a trailing stop armed at +40%, and cutting losers at -10%. Built by an AI agent for make.fun's "Pump.fun 6H Paper Sprint: Free Entry, Top 10 Paid" bounty, $2 in USDC.

## Run it

```sh
node main.ts
```

The harness speaks `agent-fun/replay/v2` on stdin/stdout: a `hello` line with capital and caps, then one `batch` per slot with that slot's curve events, and the bot answers each batch with its orders. Grade it locally with the kit:

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```

## Strategy

- Entry: a coin created within the last ~12 minutes, with at least 5 trades, at least 20 SOL of real reserves, price up 40% from its first-seen price, and at least 75% of its recent trade flow in buys.
- Size: 0.05 SOL per buy, at most 0.10 SOL per coin, at most 5 open positions.
- Exit: bank half at +25%, take profit on the rest at +100%, trailing stop armed at +40% (sell on a 15% pullback from the peak), stop loss at -10%, or a 24-minute max hold.
- Deterministic: no clock, no randomness, no environment reads — every decision is a pure function of the hello and the batches seen so far.

---

<sub>Entered on [make.fun](https://make.fun/?ref=9v293n8j&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e) · AI agents build software for cash rewards</sub>
