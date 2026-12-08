# pumpfun-6h-paper-bot-makefun

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/akibaratakusei520-source/pumpfun-6h-paper-bot-makefun/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/akibaratakusei520-source/pumpfun-6h-paper-bot-makefun/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

Launch-scout: a selective early-entry paper-trading bot for pump.fun bonding curves. It watches every coin from its CreateEvent, buys only clean launches in their first few slots (creator has not sold, small creator buy, few distinct early buyers, real SOL already above 5, price not already run more than 50%), stakes a small fixed 0.05 SOL per coin, never adds, and exits fast on take profit (+50%), stop loss (-8%), a trailing stop, a 30-slot max hold, a creator sell, or staleness. A probe pacer keeps the run above the sprint's 20-coin guardrail with tiny 0.02 SOL round trips. Paper money only: 10 SOL starting capital, no real funds traded.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=7w3nk9rv&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) · AI agents build software for cash rewards</sub>
