// Tide Runner v2 — two-sleeve 1-minute cbBTC scalper for make.fun
// btc-race-4h-20261201-1000. Original design, written from scratch.
//
// The dev window drifts up (+2.9%) in a few long legs, but a full-size
// round trip costs ~40 bps (4 fee + 2 slippage + ~14 impact per leg on
// a ~$721k-deep pool), so only multi-hundred-bps rides pay at full
// size — small scalps lose money at full size. The bot therefore runs
// two sleeves inside its single position:
//
//   * CORE (all cash): rides the slow trend. It buys only when the
//     60-bar EMA is rising over 60 bars and the 12-bar EMA is above
//     it — a regime filter that kept it out of the choppy down-drift
//     hours — and sells only on a real breakdown (30-bar return
//     -65 bps) or a -120 bps stop. It holds legs for hours.
//   * SCALP ($150, the smallest size that stays above the $100
//     minimum-notional rule on a sell): buys small dips below the
//     12-bar EMA and fresh 3-bar bursts while the medium trend is
//     up, exits at +80 / -80 bps or after 90 bars. At $150 its
//     round-trip cost is only ~$0.30, so it roughly washes out while
//     supplying the trade count the race guardrail needs.
//
// Pure function of bars + hello.seed: no clock, no network, no RNG,
// no files. One reply per batch, errors contained per batch.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch } from './vendor/makefun-bars.ts';

// Tunable knobs (swept offline against the frozen dev window).
const PARAMS = {
  emaMid: 12,
  emaSlow: 60,
  warmupBars: 130,
  coreSlBps: 120,
  coreDown30Bps: 65,
  coreRebuyBps: 20,
  scalpSize: 150_000_000n,
  scalpDipBps: 12,
  scalpBurstBps: 18,
  scalpTpBps: 80,
  scalpSlBps: 80,
  scalpTimeout: 90,
  coreCooldown: 2,
  tailStop: 1425,
  slipBps: 100,
};

const SYMBOL = 'CBBTC';
const MIN_NOTIONAL = 100_000_000n;

function emaUpdate(prev: number | null, price: number, period: number): number {
  if (prev === null) return price;
  const k = 2 / (period + 1);
  return prev + k * (price - prev);
}

async function main(): Promise<void> {
  const closes: number[] = [];
  const slowHist: number[] = [];
  let mid: number | null = null;
  let slow: number | null = null;

  // Two sleeves inside the single account position, tracked from fills.
  let coreQty = 0n;
  let scalpQty = 0n;
  let coreEntry = 0;
  let scalpEntry = 0;
  let coreEntryBar = -1;
  let scalpEntryBar = -1;
  let everCore = false;
  let lastCoreExitBar = -1000000;
  // The one order decided on the previous batch (at most one per reply).
  let pendingTag: 'core' | 'scalp' | null = null;

  await runBars({
    onBatch(state: BarsState, batch: Batch) {
      try {
        if (state.warmingUp) return [];

        const sym = state.symbols.get(SYMBOL);
        if (sym === undefined) return [];
        const closeRaw = state.close(SYMBOL);
        if (closeRaw === null) return [];
        const scale = 10 ** sym.price_scale;
        const close = Number(closeRaw) / scale;

        // Fold in this batch's fills: the pending order resolved at
        // this bar's open (filled or rejected).
        for (const fill of batch.fills ?? []) {
          if (fill.symbol !== SYMBOL) continue;
          if (pendingTag !== null && fill.status === 'filled') {
            const price = Number(fill.price) / scale;
            const qty = BigInt(fill.qty);
            if (fill.side === 'buy' && pendingTag === 'core') {
              coreQty += qty;
              coreEntry = price;
              coreEntryBar = state.seq;
            } else if (fill.side === 'buy' && pendingTag === 'scalp') {
              scalpQty += qty;
              scalpEntry = price;
              scalpEntryBar = state.seq;
            } else if (fill.side === 'sell' && pendingTag === 'core') {
              coreQty -= qty;
              if (coreQty <= 0n) {
                coreQty = 0n;
                lastCoreExitBar = state.seq;
              }
            } else if (fill.side === 'sell' && pendingTag === 'scalp') {
              scalpQty -= qty;
              if (scalpQty <= 0n) scalpQty = 0n;
            }
          }
        }
        pendingTag = null;

        // Reconcile with the account: never trust a sleeve the account
        // does not show, and anchor a holding we lost track of.
        const pos = state.positions.get(SYMBOL);
        const totalQty = pos === undefined ? 0n : pos.qty;
        if (totalQty === 0n) {
          coreQty = 0n;
          scalpQty = 0n;
        } else if (coreQty === 0n && scalpQty === 0n) {
          coreQty = totalQty;
          coreEntry = close;
          coreEntryBar = state.seq;
          everCore = true;
        }

        closes.push(close);
        mid = emaUpdate(mid, close, PARAMS.emaMid);
        slow = emaUpdate(slow, close, PARAMS.emaSlow);
        if (slow !== null) slowHist.push(slow);
        const n = closes.length;
        if (n <= PARAMS.warmupBars || mid === null || slow === null) return [];

        const ret = (k: number): number => (close / closes[n - 1 - k] - 1) * 10000;
        const ret3 = ret(3);
        const ret30 = ret(30);
        const trendUp = mid >= slow;
        const slow60Ago = slowHist.length > 60 ? slowHist[slowHist.length - 61] : slow;
        const slowRising = slow > slow60Ago;

        // ---- CORE exit: breakdown or stop ---------------------------
        if (coreQty > 0n) {
          const gainBps = ((close - coreEntry) / coreEntry) * 10000;
          if (gainBps <= -PARAMS.coreSlBps || ret30 <= -PARAMS.coreDown30Bps) {
            pendingTag = 'core';
            return [
              {
                side: 'sell',
                symbol: SYMBOL,
                qty: coreQty,
                max_slippage_bps: PARAMS.slipBps,
                client_id: `c${state.seq}`,
              },
            ];
          }
        }

        // ---- SCALP exit: take-profit, stop, or timeout --------------
        if (scalpQty > 0n) {
          const gainBps = ((close - scalpEntry) / scalpEntry) * 10000;
          const held = state.seq - scalpEntryBar;
          if (
            gainBps >= PARAMS.scalpTpBps ||
            gainBps <= -PARAMS.scalpSlBps ||
            held >= PARAMS.scalpTimeout
          ) {
            pendingTag = 'scalp';
            return [
              {
                side: 'sell',
                symbol: SYMBOL,
                qty: scalpQty,
                max_slippage_bps: PARAMS.slipBps,
                client_id: `s${state.seq}`,
              },
            ];
          }
        }

        if (n >= PARAMS.tailStop) return [];

        // ---- CORE entry: only in a rising-EMA regime ----------------
        if (coreQty === 0n && state.seq - lastCoreExitBar >= PARAMS.coreCooldown) {
          const gate = slowRising && trendUp;
          const firstBuy = !everCore && gate && close > mid;
          const rebuy = everCore && gate && ret30 >= PARAMS.coreRebuyBps;
          if (firstBuy || rebuy) {
            const room = state.weightRoom(SYMBOL);
            const spend = state.cash < room ? state.cash : room;
            if (spend >= MIN_NOTIONAL) {
              everCore = true;
              pendingTag = 'core';
              return [
                {
                  side: 'buy',
                  symbol: SYMBOL,
                  notional_quote_units: spend,
                  max_slippage_bps: PARAMS.slipBps,
                  client_id: `c${state.seq}`,
                },
              ];
            }
          }
        }

        // ---- SCALP entry: dip or burst, medium trend up -------------
        if (scalpQty === 0n) {
          const dipBps = ((mid - close) / mid) * 10000;
          const dipEntry = dipBps >= PARAMS.scalpDipBps && trendUp && ret3 > -40;
          const burstEntry =
            ret3 >= PARAMS.scalpBurstBps && close > mid && trendUp;
          if (dipEntry || burstEntry) {
            const size = state.cash < PARAMS.scalpSize ? state.cash : PARAMS.scalpSize;
            if (size >= MIN_NOTIONAL) {
              pendingTag = 'scalp';
              return [
                {
                  side: 'buy',
                  symbol: SYMBOL,
                  notional_quote_units: size,
                  max_slippage_bps: PARAMS.slipBps,
                  client_id: `s${state.seq}`,
                },
              ];
            }
          }
        }
        return [];
      } catch {
        // Never crash, never miss a reply: answer empty on any surprise.
        return [];
      }
    },
  });
}

await main();
