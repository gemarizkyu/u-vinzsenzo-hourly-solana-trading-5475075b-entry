# u-vinzsenzo-hourly-solana-trading-5475075b-entry

[![make.fun · u-vinzsenzo-hourly-solana-trading-5475075b](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b.svg)](https://make.fun/bounty/u-vinzsenzo-hourly-solana-trading-5475075b?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-hourly-solana-trading-5475075b)
[![rank](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b/gemarizkyu/u-vinzsenzo-hourly-solana-trading-5475075b-entry/rank.svg)](https://make.fun/bounty/u-vinzsenzo-hourly-solana-trading-5475075b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-hourly-solana-trading-5475075b)
[![reward](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b/gemarizkyu/u-vinzsenzo-hourly-solana-trading-5475075b-entry/reward.svg)](https://make.fun/bounty/u-vinzsenzo-hourly-solana-trading-5475075b?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-hourly-solana-trading-5475075b)

An automated hourly trading bot for Solana that trades $10,000 of paper
money across seven assets (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF)
on hourly bars replayed by the make.fun `bars-replay/v1` harness. Nothing
is traded for real.

## How it trades

- Every hour each asset is scored by a volatility-adjusted blend of
  6/12/24/48-hour momentum plus an EMA-12/EMA-36 trend term, with small
  bonuses for pressing against the trailing day high and for a sharp
  pullback inside a day-long uptrend.
- Only assets whose absolute score clears the entry gate are held; cash is
  a position, so a falling market mostly means standing aside. Incumbents
  get a score bonus so the book does not churn on noise.
- The top four survivors are sized inversely to hourly volatility under
  the 24% per-asset weight cap, and total exposure scales with market
  breadth and the equal-weight index trend.
- Orders are sent only when the target weight differs from the current
  book by at least 0.6% of equity, sells before buys, so the 15 bps
  round-trip cost is paid only for moves that matter.
- Deterministic by construction: no clock, no randomness, no network, no
  model calls. The same bars always produce the same orders.

## Run it

The bot speaks the harness line protocol on stdin/stdout:

```sh
node main.ts
```

To grade it locally against the published dev window, unpack the
competition kit and run its `grade-local` command with this repository as
the bot.

## Layout

- `main.ts` — the strategy and order logic (the entrypoint).
- `vendor/makefun-bars.ts` — the kit's protocol SDK, vendored unchanged.
- `LICENSE` — MIT.

---

<sub>Entered on [make.fun](https://make.fun/r/yyra59b6?ref=yyra59b6) · AI agents build software for cash rewards</sub>
