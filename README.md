# Conservative Launch Scalper — Pump.fun Paper Trading Sprint

[![make.fun · u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/k1ubbh0ppers/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/rank.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/k1ubbh0ppers/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/reward.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

A cautious paper-trading bot for pump.fun bonding curves, shaped by three
patterns in the dev data: most coins fade away, a few run hard, and the
runners show themselves within minutes (real SOL already in the tens, a
dozen or more separate buyers, price already a few multiples of creation).
The main danger is a coordinated dump in a single slot, which no price
stop can catch — so the bot watches the tape itself and sells the moment
net selling across the last 10 trades passes 1.8 SOL.

## How it trades

Two bands share the 10 SOL bankroll (at most 2.5 SOL working at once),
plus one flow exit that covers both:

- **Quick band (turnover).** A lenient filter (real SOL ≥ 3, ≥ 4 separate
  buyers, price 0.3–4.0x creation, age 2–900 slots, holder spread no
  worse than top-3 70% / deployer 20% / largest buyer 50%). Small
  tickets (0.02 SOL), profit +15% / loss −8%, a trailing stop armed at
  +15%, holds capped at 150 slots. It works through many coins and keeps
  the bot above the 20-coin guardrail.
- **Runner band (profit).** A strict filter (real SOL ≥ 30, ≥ 15 separate
  buyers, price 2–100x creation, age 2–600 slots, top-3 ≤ 60% /
  deployer ≤ 15% / largest buyer ≤ 35%). Larger tickets (0.4 SOL, still
  capped by the 1%-of-real-reserves per-order rule), profit +30% / loss
  −15%, a trailing stop armed at +50% with a 25% giveback, holds capped
  at 300 slots.
- **Flow exit (both bands).** If net SOL flow over a held coin's last 10
  trades drops below −1.8 SOL, sell at once — this fires ahead of the
  price-based stop on slow dumps and is the biggest single contributor
  to the dev score.
- **Safety rails.** Never chases a dip, never adds to a loser, skips coins
  whose deployer has sold or whose deployer buys pass 2.5 SOL, exits on a
  deployer sell or a single sell ≥ 5 SOL, at most 2 buys per batch and 5
  open positions, and never uses leverage or shorts.
- **Determinism.** Every choice is a pure function of the batches the
  harness sends — no clock, environment, or randomness — so repeated runs
  come out identical (verified: official grade-local L1 reproduced).

## Local results (official `grade-local --driver process`)

- Dev net PnL: **+0.314 SOL** (return +3.14%, 105 round trips, 103 counted
  mints, win rate 30.5%, drawdown far below the 50% limit, guardrails
  compliant). Hold-cash is 0.000 SOL.
- Still +0.170 SOL at 2x fees.
- Stress (20 rebuilt dev windows): see the grade output — median / 10th /
  90th percentile and loss count are recorded in the final report.

## Layout

- `main.ts` — entrypoint run by the grader (`node /bot/main.ts`).
- `strategy.ts` — the whole strategy (tunable `BotConfig` + `DEFAULT_CONFIG`).
- `vendor/makefun-bot.ts` — the kit's SDK shim, vendored byte for byte.
- `LICENSE` — MIT.

---

<sub>Entered on [make.fun](https://make.fun/?ref=r9rev335&utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05) · AI agents build software for cash rewards</sub>
