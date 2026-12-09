// surge-catcher v4: a momentum paper-trading bot for the make.fun pump.fun replay
// (agent-fun/replay/v2). The hello message hands the bot its capital, caps and seed;
// each batch hands it one slot of curve events, and the orders it returns for that
// slot fill two slots later. The idea is simple: pump.fun coins either run hard in
// their first minutes or die. Catch the ones whose price is already climbing on real
// buys, ride them with a trailing stop, and cut the rest fast. No clock, no random
// numbers, no environment reads: every decision is a pure function of the hello and
// the batches seen so far, so two runs produce the same action log.
//
// v1 (-5.41 SOL dev) bought +12% breakouts and held 24 minutes with a -25% stop:
// the 3-in-4 coins that fade bled it out. v2 (-4.94 SOL) added buy-dominated flow
// and faster exits; v3 (-7.00 SOL) chased only +40% runners to +150% and learned
// the real lesson: fills land two slots after the decision, so a -10% stop fills
// far worse and a +150% take-profit is rarely reached. An offline screen of the
// kit's own dev dataset with that two-slot latency modelled showed every momentum
// shape loses after fees, and the least-bad shape trades only liquid coins (at
// least 20 SOL of real reserves, where two slots move the price least), sizes
// small (0.05 SOL, so its own buy barely moves the curve), banks half the
// position at +25% before the fade, and lets the rest ride to +100% or a trailing
// stop armed at +40%. That is v4. Its dev score is still negative, and the final
// window is fresh data: this entry is a disciplined ticket on it, not a promise.

import { runBot, LAMPORTS_PER_SOL, type BotState, type Batch, type OrderInput } from './vendor/makefun-bot.ts';

// ------------------------------------------------------------------ parameters
const BUY_LAMPORTS = 50_000_000n; // 0.05 SOL target per buy
const MAX_COST_PER_MINT = 100_000_000n; // 0.10 SOL most we put into one coin
const MAX_BUYS_PER_MINT = 2;
const MIN_BUY_LAMPORTS = 10_000_000n; // 0.01 SOL: the guardrail's round-trip floor
const MIN_REAL_RESERVE = 20_000_000_000n; // 20 SOL of real reserves: liquid coins only
const MIN_TRADES_TO_ENTER = 5;
const MAX_ENTRY_AGE_SLOTS = 1800; // ~12 min after creation
const ENTRY_GAIN_BPS = 4000n; // price up 40% from its first-seen price
const PYRAMID_GAIN_BPS = 500n; // each extra buy needs +5% over the previous buy
const MIN_BUY_SHARE_BPS = 7500n; // recent trade flow at least 75% buys by SOL
const FLOW_WINDOW = 20; // trades of recent flow the buy-share is measured over
const PARTIAL_GAIN_BPS = 2500n; // bank half the position at +25%
const TAKE_PROFIT_BPS = 10000n; // sell the rest at +100%
const TRAIL_ARM_BPS = 4000n; // arm the trailing stop at +40%
const TRAIL_DROP_BPS = 1500n; // sell when price falls 15% from its peak
const STOP_LOSS_BPS = 9000n; // sell everything at -10%
const MAX_HOLD_SLOTS = 3600; // ~24 min, then exit whatever the price does
const SLIPPAGE_BPS = 500;
const SCALE = 1_000_000_000n; // price is SOL per token, scaled by 1e9

// ------------------------------------------------------------------ per-coin book
interface Coin {
  firstPrice: bigint; // scaled price when first seen
  firstSlot: number;
  lastPrice: bigint;
  peakPrice: bigint;
  trades: number;
  buyFlow: bigint; // SOL bought over the recent flow window
  sellFlow: bigint; // SOL sold over the recent flow window
  flow: { buy: boolean; sol: bigint }[]; // last FLOW_WINDOW trades, oldest first
  buys: number; // buys decided so far
  cost: bigint; // lamports spent on the buys decided so far
  entryPrice: bigint; // average scaled entry price of the buys decided
  entrySlot: number; // slot of the first buy decided
  armed: boolean; // trailing stop armed
  partialTaken: boolean; // the +25% half-sale has been decided
  complete: boolean;
}

function priceOf(vq: bigint, vt: bigint): bigint {
  if (vt <= 0n) return 0n;
  return (vq * SCALE) / vt;
}

function mulBps(value: bigint, bps: bigint): bigint {
  return (value * bps) / 10_000n;
}

const coins = new Map<string, Coin>();

function track(mint: string, vq: bigint, vt: bigint, slot: number): Coin {
  let coin = coins.get(mint);
  const price = priceOf(vq, vt);
  if (coin === undefined) {
    coin = {
      firstPrice: price,
      firstSlot: slot,
      lastPrice: price,
      peakPrice: price,
      trades: 0,
      buyFlow: 0n,
      sellFlow: 0n,
      flow: [],
      buys: 0,
      cost: 0n,
      entryPrice: 0n,
      entrySlot: 0,
      armed: false,
      partialTaken: false,
      complete: false,
    };
    coins.set(mint, coin);
  } else if (price > 0n) {
    coin.lastPrice = price;
    if (price > coin.peakPrice) coin.peakPrice = price;
  }
  return coin;
}

function noteTrade(coin: Coin, isBuy: boolean, sol: bigint): void {
  coin.flow.push({ buy: isBuy, sol });
  if (isBuy) coin.buyFlow += sol;
  else coin.sellFlow += sol;
  if (coin.flow.length > FLOW_WINDOW) {
    const old = coin.flow.shift();
    if (old !== undefined) {
      if (old.buy) coin.buyFlow -= old.sol;
      else coin.sellFlow -= old.sol;
    }
  }
}

await runBot({
  onHello(state: BotState) {
    // Nothing to precompute: the hello only tells us capital, caps and the seed.
    // All state is built from the batches that follow.
    void state;
  },

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const orders: OrderInput[] = [];
    const slot = batch.slot;

    // Fold this slot's events into the per-coin book first.
    for (const event of batch.events) {
      if (event.event === 'CreateEvent') {
        track(event.mint, BigInt(event.virtual_quote_reserves), BigInt(event.virtual_token_reserves), slot);
      } else if (event.event === 'TradeEvent') {
        const coin = track(event.mint, BigInt(event.virtual_quote_reserves), BigInt(event.virtual_token_reserves), slot);
        coin.trades += 1;
        noteTrade(coin, event.is_buy, BigInt(event.sol_amount));
      } else {
        const coin = coins.get(event.mint);
        if (coin !== undefined) coin.complete = true;
      }
    }
    // Marks refresh the price of every coin we hold or have pending.
    for (const mark of batch.marks) {
      track(mark.mint, BigInt(mark.virtual_quote_reserves), BigInt(mark.virtual_token_reserves), mark.slot);
    }

    // Mints with a sell already in flight: never send a second sell for them.
    const selling = new Set<string>();
    for (const pending of state.pending.values()) {
      if (pending.order.side === 'sell') selling.add(pending.order.mint);
    }

    // ---- exits: sell every position whose rule fired, in full, this slot.
    for (const [mint, holding] of state.positions) {
      if (selling.has(mint)) continue;
      const coin = coins.get(mint);
      const curve = state.curves.get(mint);
      if (coin === undefined || curve === undefined || curve.complete) continue;
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (price <= 0n || coin.entryPrice <= 0n) continue;
      if (price > coin.peakPrice) coin.peakPrice = price;
      if (price >= coin.entryPrice + mulBps(coin.entryPrice, TRAIL_ARM_BPS)) coin.armed = true;

      // Bank half at +25% first: most runners fade right after, so take some
      // of the gain while it is there and let the rest ride.
      if (!coin.partialTaken && price >= coin.entryPrice + mulBps(coin.entryPrice, PARTIAL_GAIN_BPS)) {
        const half = holding.token_amount / 2n;
        if (half > 0n) {
          orders.push({ side: 'sell', mint, token_amount: half, max_slippage_bps: SLIPPAGE_BPS });
          coin.partialTaken = true;
          selling.add(mint);
          continue;
        }
      }

      const takeProfit = price >= coin.entryPrice + mulBps(coin.entryPrice, TAKE_PROFIT_BPS);
      const trailing = coin.armed && price <= coin.peakPrice - mulBps(coin.peakPrice, TRAIL_DROP_BPS);
      const stopped = price <= coin.entryPrice - mulBps(coin.entryPrice, STOP_LOSS_BPS);
      const stale = slot - coin.entrySlot > MAX_HOLD_SLOTS;
      if (takeProfit || trailing || stopped || stale) {
        orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: SLIPPAGE_BPS });
        selling.add(mint);
      }
    }

    // ---- entries: buy young liquid coins already up 40% on buy-dominated flow.
    const freeSlots = state.hello.caps.max_open_positions - state.committedPositionCount();
    if (freeSlots > 0) {
      let buysSent = 0;
      for (const [mint, coin] of coins) {
        if (buysSent >= freeSlots) break;
        if (coin.complete || coin.buys >= MAX_BUYS_PER_MINT) continue;
        if (slot - coin.firstSlot > MAX_ENTRY_AGE_SLOTS) continue;
        if (coin.trades < MIN_TRADES_TO_ENTER) continue;
        if (state.positions.has(mint) || selling.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (curve.real_quote_reserves < MIN_REAL_RESERVE) continue;
        const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (price <= 0n) continue;
        // Recent flow must be buy-dominated: at least 75% of the last trades'
        // SOL was buys, so we are joining buyers, not catching sellers' exit.
        const flowTotal = coin.buyFlow + coin.sellFlow;
        if (flowTotal <= 0n) continue;
        if ((coin.buyFlow * 10_000n) / flowTotal < MIN_BUY_SHARE_BPS) continue;
        // First buy: price up ENTRY_GAIN over first sight. Later buys: a fresh
        // PYRAMID_GAIN over the previous buy's entry price, while still young.
        const hurdle =
          coin.buys === 0
            ? coin.firstPrice + mulBps(coin.firstPrice, ENTRY_GAIN_BPS)
            : coin.entryPrice + mulBps(coin.entryPrice, PYRAMID_GAIN_BPS);
        if (price < hurdle) continue;

        const cap = state.maxBuyLamports(mint);
        let size = BUY_LAMPORTS < cap ? BUY_LAMPORTS : cap;
        const room = MAX_COST_PER_MINT - coin.cost;
        if (size > room) size = room;
        const free = state.freeCashLamports();
        if (size > free) size = free;
        if (size < MIN_BUY_LAMPORTS) continue;

        orders.push({ side: 'buy', mint, quote_lamports: size, max_slippage_bps: SLIPPAGE_BPS });
        buysSent += 1;
        // Record the buy now (fills land two slots later, but the book must not
        // double-count the same slot's decision): the entry price is the price
        // the decision was made at, and the cost is what we asked to spend.
        const prevCost = coin.cost;
        const prevEntry = coin.entryPrice;
        coin.cost += size;
        coin.entryPrice =
          prevCost === 0n ? price : (prevEntry * prevCost + price * size) / (prevCost + size);
        if (coin.buys === 0) coin.entrySlot = slot;
        coin.buys += 1;
        if (price > coin.peakPrice) coin.peakPrice = price;
      }
    }

    return orders;
  },

  onDone(state: BotState) {
    // The harness flattens every open position at the end; nothing to send.
    void state;
  },
});
