// Slice-and-ladder scalper for CBBTC/USDC, long only, deterministic.
//
// Idea: on 1-minute bars the price jerks in short bursts and then drifts.
// This bot trades the bursts, but builds and unwinds its position in
// slices, so that one burst produces many filled trades (the race needs
// at least 20) while the position still rides a drift:
//
//   - Signal, on a bar's close (filled at the next open): the 3-bar log
//     return fell at least DIP_BPS (buy the dip) or rose at least MOM_BPS
//     (chase the breakout). Either kind of burst is a burst; the exits
//     below decide whether it paid.
//   - Scale-in: a position is built in MAX_ADDS fixed slices of the
//     starting capital, one slice per signal bar, so repeated bursts
//     while holding add to the position instead of being ignored.
//   - Exit, a take-profit ladder in eighths of the position: each rung
//     sells one eighth of the original quantity when the close reaches
//     its level over the filled cost basis, so a runner that clears
//     every rung pays up to 3 buys + 8 sells. Eight rungs keep every
//     rung's sale well clear of the $100 minimum notional (about $125
//     on a full position, about $42 on a single slice, which empties
//     instead by the rule below) so no sale sits on the boundary.
//   - Risk exits, the whole remainder: the close at least STOP_BPS under
//     the cost basis, or TRAIL_BPS under the highest close since entry,
//     or MAX_HOLD_BARS bars held. One bar of cooldown follows a full exit.
//
// Fills: an order decided on a batch fills at the next bar's open, so every
// decision here uses only closes the harness has already sent (no lookahead,
// no hindsight). The bot never reads the clock, the environment or
// Math.random, so two runs of the same hello produce the same orders.
//
// The hello message carries the capital, caps and fees; the bars arrive in
// batches and each batch is answered with exactly one reply carrying the
// orders for that bar (zero orders when there is nothing to do).

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
/** Wide-open slippage: the modelled slippage plus impact on this pool is far below this. */
const MAX_SLIPPAGE_BPS = 10_000;

/** Signal lookback, in bars. */
const LOOKBACK_BARS = 3;
/** Signal: 3-bar log return below this (bps) counts as a dip. */
const DIP_BPS = 24;
/** Signal: 3-bar log return above this (bps) counts as a breakout. */
const MOM_BPS = 11;
/** Scale-in: the position is built in this many equal slices. */
const MAX_ADDS = 3;
/** Ladder: the position unwinds in this many equal slices. */
const RUNGS = 8;
/** Ladder: first rung's return over cost (bps), then one step per rung. */
const RUNG_FIRST_BPS = 8;
const RUNG_STEP_BPS = 7;
/** Risk exit: sell everything at this return (bps) under the cost basis. */
const STOP_BPS = 200;
/** Risk exit: sell everything when the close trails this far (bps) below the peak close since entry. */
const TRAIL_BPS = 120;
/** Risk exit: sell everything after this many bars held. */
const MAX_HOLD_BARS = 105;
/** Bars to wait after a full exit before the next entry. */
const COOLDOWN_BARS = 1;

/** Each bar's close in USDC per CBBTC, by batch seq (null before the first bar). */
const closes: (number | null)[] = [];
/** Batch seq at which the current position's first slice filled (-1 when flat). */
let entrySeq = -1;
/** Highest close seen since the current entry (USDC), for the trailing stop. */
let peakClose = 0;
/** Next ladder rung to sell. */
let rung = 0;
/** Scale-in slices bought for the current position. */
let adds = 0;
/** Do not enter again before this batch seq (cooldown after a full exit). */
let coolUntil = -1;

/** Log return of the close over `n` bars ending at batch `seq`, in bps; null without history. */
function logReturnBps(seq: number, n: number): number | null {
  const now = closes[seq];
  const then = closes[seq - n];
  if (now === null || now === undefined || then === null || then === undefined) return null;
  return Math.log(now / then) * 10_000;
}

/** Whether this close is a burst signal (dip or breakout) at batch `seq`. */
function isBurst(seq: number): boolean {
  const r = logReturnBps(seq, LOOKBACK_BARS);
  return r !== null && (r <= -DIP_BPS || r >= MOM_BPS);
}

/**
 * One scale-in slice: a fixed share of the starting capital (never of the
 * cash on hand), capped by the cash actually held. Null when that is below
 * the minimum notional, so the bot sends nothing instead of a rejected order.
 */
function fixedSlice(state: BarsState): bigint | null {
  const base = BigInt(state.hello.capital.quote_units) / BigInt(MAX_ADDS);
  const slice = base < state.cash ? base : state.cash;
  return slice < BigInt(state.hello.fees.min_notional_quote_units) ? null : slice;
}

await runBars({
  onBatch(state: BarsState, batch) {
    // Record this batch's bar close before deciding anything.
    const closeRaw = state.close(SYMBOL);
    closes.push(closeRaw === null ? null : Number(closeRaw) / 1e5);

    // Warm-up batches cannot trade; the harness rejects those orders.
    if (state.warmingUp) return [];

    const pos = state.positions.get(SYMBOL);
    const orders: OrderInput[] = [];
    const close = closes[batch.seq];
    if (close === null || close === undefined) return [];

    if (pos !== undefined && pos.qty > 0n) {
      if (close > peakClose) peakClose = close;
      // Cost basis per unit in USDC: cost is quote units (1 USDC = 1e6) and
      // qty is qty-scale units (1 CBBTC = 1e8), so price = cost * 100 / qty.
      const costUsdc = (Number(pos.cost) * 100) / Number(pos.qty);
      const retBps = Math.log(close / costUsdc) * 10_000;
      const trailBps = Math.log(close / peakClose) * 10_000;
      const heldBars = batch.seq - entrySeq;

      if (rung < RUNGS && retBps >= RUNG_FIRST_BPS + rung * RUNG_STEP_BPS) {
        // Next ladder rung: sell one RUNGS-th of the original quantity,
        // i.e. 1 / (RUNGS - rung) of what is still held.
        let sellQty = pos.qty / BigInt(RUNGS - rung);
        let empties = sellQty >= pos.qty;
        if (!empties && state.value(SYMBOL, sellQty) < BigInt(state.hello.fees.min_notional_quote_units)) {
          // A rung worth less than the minimum notional would be rejected;
          // empty the position instead (emptying is exempt from the minimum).
          sellQty = pos.qty;
          empties = true;
        }
        if (sellQty > 0n) {
          orders.push({ side: 'sell', symbol: SYMBOL, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          rung += 1;
          if (empties) {
            coolUntil = batch.seq + COOLDOWN_BARS;
            adds = 0;
          }
        }
      } else if (retBps <= -STOP_BPS || trailBps <= -TRAIL_BPS || heldBars >= MAX_HOLD_BARS) {
        // Hard stop, trailing stop, or maximum hold: sell everything.
        orders.push({ side: 'sell', symbol: SYMBOL, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        coolUntil = batch.seq + COOLDOWN_BARS;
        adds = 0;
      } else if (adds < MAX_ADDS && isBurst(batch.seq)) {
        // Scale in: one fixed slice of the starting capital per signal
        // bar (a fixed slice, never a share of the cash on hand: sizing
        // from the cash on hand would re-deploy ladder proceeds into the
        // same position at worse prices and double the churn).
        const slice = fixedSlice(state);
        if (slice !== null) {
          orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS });
          adds += 1;
        }
      }
      return orders;
    }

    // Flat: look for an entry, respecting the cooldown after a full exit.
    if (batch.seq < coolUntil) return [];
    if (isBurst(batch.seq)) {
      const slice = fixedSlice(state);
      if (slice === null) return [];
      orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS });
      // The fill lands on the next batch; record the entry then via the
      // position the harness reports (entrySeq/peakClose reset below).
      entrySeq = batch.seq + 1;
      peakClose = 0;
      rung = 0;
      adds = 1;
    }
    return orders;
  },
});
