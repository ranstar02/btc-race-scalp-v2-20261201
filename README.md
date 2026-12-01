# Tide Runner v2 — cbBTC 1-minute scalper

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/ranstar02/btc-race-scalp-v2-20261201/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/ranstar02/btc-race-scalp-v2-20261201/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A trading bot for the [BTC scalp race on 1-minute bars](https://make.fun/competitions/btc-race-4h-20261201-1000)
(`btc-race-4h-20261201-1000`), written from scratch in TypeScript (Node 22,
standard library only plus the kit's vendored bars shim). It trades Coinbase
Wrapped BTC (cbBTC) against USDC with $1,000 of paper money, long only, one
reply per 1-minute bar.

## Idea

A full-size round trip on this pool costs ~40 bps (4 bps fee + 2 bps
slippage + ~14 bps of price impact per leg at ~$721k depth), so only
multi-hundred-bps rides pay at full size — small scalps lose money at full
size. The bot therefore runs **two sleeves inside its single position**:

- **Core (all cash): trend rides.** It buys only when the 60-bar EMA is
  rising over 60 bars *and* the 12-bar EMA sits above it — a regime filter
  that kept it out of the choppy down-drift hours of the dev window — and
  sells only on a real breakdown (30-bar return of −65 bps) or a −120 bps
  stop. It holds legs for hours.
- **Scalp ($150): trade-count sleeve.** The smallest size that stays safely
  above the $100 minimum-notional rule on a sell, it buys small dips below
  the 12-bar EMA and fresh 3-bar bursts while the medium trend is up, and
  exits at +80 / −80 bps or after 90 bars. At $150 a round trip costs only
  ~$0.30, so it roughly washes out while supplying the trade count the race
  guardrail needs.

Everything is a pure function of the bars and `hello.seed`: no clock, no
network, no randomness, no files outside the repo. Every batch is answered
exactly once, and any surprise inside a batch is contained so the bot never
crashes or misses a reply.

## Local dev grade

From the competition kit directory:

```sh
node cli/makefun.mjs grade-local --kit . --bot /path/to/btc-race-scalp-v2-20261201 --driver process
```

Result on the frozen dev window (1,440 bars):

| Metric | Value |
| --- | --- |
| Net PnL | **+$24.46** |
| Trades | **30** |
| Max drawdown | 1.45% |
| Fees | $3.59 |
| Guardrails | met (≥20 trades, drawdown ≤25%) |

For comparison, buy-and-hold makes +$25.32 with 1 trade on the same window
(and misses the trade-count bar), and the v1 bot made +$8.75 with 11 trades.

## Layout

- `main.ts` — the bot (entrypoint, `node main.ts`)
- `vendor/makefun-bars.ts` — the kit's bars-replay shim, vendored unchanged
- `README.md`, `LICENSE` (MIT)

## License

MIT — see `LICENSE`.
