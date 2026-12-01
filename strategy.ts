// Launch trader for the pump.fun bonding-curve replay.
//
// What the dev window taught us:
// - Nearly every coin fades; a handful run, and the runners give themselves
//   away early — real SOL already in the tens, a dozen-plus separate buyers,
//   price a few multiples above where the coin was created.
// - A runner usually ends in one slot of coordinated selling, dozens of
//   sells at once, price down four fifths. No price stop can catch that,
//   so the bot holds briefly, sizes small, and refuses coins whose supply
//   sits in too few wallets (top-3 share and the deployer's share are the
//   tells).
// - After a good entry the price tends to sit still for a few slots and
//   then sag, so gains have to be banked quickly; sitting on a winner
//   just hands the profit back.
//
// The trader therefore runs two bands off the same 10 SOL bankroll, never
// more than 2.5 SOL working at once:
//
//   Quick band (turnover): a forgiving filter. Small tickets (0.02 SOL),
//   fast profit (+15%) and loss (-8%) lines, short holds (150 slots). It
//   churns through many coins and keeps the bot above the 20-coin
//   guardrail, roughly breaking even on its own.
//
//   Runner band (profit): a strict filter (real SOL >= 30, >= 15 separate
//   buyers, price >= 2x its creation price, spread-out holders, deployer
//   holding little). Larger tickets (0.4 SOL), profit +30%, loss -15%,
//   holds up to 300 slots so a runner is cashed in before the dump window.
//
// What it never does: chase a dip, add to a loser, hope a loser recovers,
// use leverage or shorts, or look at the clock, the environment, or any
// random source. Every choice is a pure function of the batches the
// harness delivers, so a replay is bit-for-bit repeatable.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface TierConfig {
  /** Real SOL sitting in the curve at entry, minimum. */
  minReserveSol: number;
  /** Separate non-deployer buyers seen before entry, minimum. */
  minDistinctBuyers: number;
  /** Price over creation price: the entry window. */
  minGain: number;
  maxGain: number;
  /** Youngest / oldest age (slots since creation) for a first buy. */
  minAgeSlots: number;
  maxAgeSlots: number;
  /** Biggest single non-deployer buyer's share of all buy SOL, maximum. */
  maxSingleBuyerShare: number;
  /** Top 3 holders' share of net tokens bought, maximum. */
  maxTop3Held: number;
  /** Deployer's share of net tokens bought, maximum. */
  maxDeployerHeld: number;
  /** First (and only) buy size in SOL. */
  sizeSol: number;
  /** Profit target / loss limit on sell value versus cost. */
  profitTarget: number;
  lossLimit: number;
  /** Trailing stop: arms once value is up this much, exits on a drop of this much from the peak. */
  trailTrigger: number;
  trailGiveback: number;
  /** Give up after holding this many slots. */
  maxHold: number;
  /** Give up when no trade has touched the coin for this many slots. */
  idleLimit: number;
  /** Most open positions in this band at once. */
  maxConcurrent: number;
}

export interface BotConfig {
  scalp: TierConfig;
  moon: TierConfig;
  /** Most SOL the deployer may have bought in the creation slot. */
  maxDeployerBuySol: number;
  /** Skip a coin when the deployer has sold anything before entry. */
  skipDeployerSold: boolean;
  /** Trades seen before entry, minimum. */
  minTradesSeen: number;
  /** Total sells over total buys (SOL), maximum. */
  maxSellShare: number;
  /** Biggest single non-deployer sell (SOL) allowed before entry. */
  maxSingleSellSol: number;
  /** Sell when the deployer sells while we hold. */
  exitOnDeployerSell: boolean;
  /** Sell when one sell of at least this many SOL lands while we hold. */
  exitSingleSellSol: number;
  /** Sell when net SOL flow over the last N trades drops below minus this (0 = off). */
  flowExitSol: number;
  flowExitTrades: number;
  /** Slots to ignore a coin after an exit. */
  restSlots: number;
  /** Slippage tolerance on buys and sells (bps). */
  buySlippageBps: number;
  sellSlippageBps: number;
  /** Most SOL at cost across every position at once. */
  maxWorkingSol: number;
  /** Most new entries per reply. */
  maxBuysPerBatch: number;
}

export const DEFAULT_CONFIG: BotConfig = {
  scalp: {
    minReserveSol: 3, minDistinctBuyers: 4, minGain: 0.3, maxGain: 4.0,
    minAgeSlots: 2, maxAgeSlots: 900,
    maxSingleBuyerShare: 0.5, maxTop3Held: 0.7, maxDeployerHeld: 0.2,
    sizeSol: 0.02,
    profitTarget: 0.15, lossLimit: 0.08, trailTrigger: 0.15, trailGiveback: 0.1,
    maxHold: 150, idleLimit: 600, maxConcurrent: 3,
  },
  moon: {
    minReserveSol: 30, minDistinctBuyers: 15, minGain: 2.0, maxGain: 100,
    minAgeSlots: 2, maxAgeSlots: 600,
    maxSingleBuyerShare: 0.35, maxTop3Held: 0.6, maxDeployerHeld: 0.15,
    sizeSol: 0.4,
    profitTarget: 0.3, lossLimit: 0.15, trailTrigger: 0.5, trailGiveback: 0.25,
    maxHold: 300, idleLimit: 3000, maxConcurrent: 2,
  },
  maxDeployerBuySol: 2.5,
  skipDeployerSold: true,
  minTradesSeen: 3,
  maxSellShare: 0.3,
  maxSingleSellSol: 1,
  exitOnDeployerSell: true,
  exitSingleSellSol: 5,
  flowExitSol: 1.8,
  flowExitTrades: 10,
  restSlots: 150,
  buySlippageBps: 10_000,
  sellSlippageBps: 10_000,
  maxWorkingSol: 2.5,
  maxBuysPerBatch: 2,
};

const SOL_LAMPORTS = 1e9;
/** Curve fee (protocol + deployer fallback): 95 + 30 bps. */
const CURVE_FEE_BPS = 125;
const BPS_DENOM = 10_000;

interface TapeTrade {
  slot: number;
  isBuy: boolean;
  sol: number;
  wallet: string;
  price: number;
}

type TierId = 'scalp' | 'moon';

interface MintBook {
  mint: Pubkey;
  bornSlot: number | null;
  deployer: string;
  openPrice: number;
  tape: TapeTrade[];
  /** Net tokens held per wallet (cumulative, never trimmed). */
  balances: Map<string, bigint>;
  finished: boolean;
  /** Slot until which the coin is ignored after an exit. */
  ignoreUntil: number;
  /** A sell is in flight: do not send another one. */
  selling: boolean;
  /** Position bookkeeping, cleared when the position fully closes. */
  openedAt: number;
  band: TierId | null;
  bestGain: number;
  trailLive: boolean;
  lastSeenSlot: number;
  deployerSold: boolean;
}

/** Price implied by the curve's virtual reserves. */
function quotePrice(vq: bigint, vt: bigint): number {
  if (vt === 0n) return 0;
  return Number(vq) / Number(vt);
}

/**
 * What selling `tokens` would pay, curve fees taken off, against the
 * reserves the SDK reports for the mint. Mirrors the replay's
 * constant-product quote.
 */
function sellValue(state: BotState, mint: Pubkey, tokens: bigint): number {
  const curve = state.curves.get(mint);
  if (curve === undefined || tokens === 0n) return 0;
  const vq = Number(curve.virtual_quote_reserves);
  const vt = Number(curve.virtual_token_reserves);
  const rq = Number(curve.real_quote_reserves);
  if (vt + Number(tokens) === 0) return 0;
  let q = (Number(tokens) * vq) / (vt + Number(tokens));
  if (q > rq) q = rq;
  q -= (q * CURVE_FEE_BPS) / BPS_DENOM;
  return q / SOL_LAMPORTS;
}

export function buildTrader(cfg: BotConfig = DEFAULT_CONFIG) {
  const books = new Map<Pubkey, MintBook>();
  const bookFor = (mint: Pubkey): MintBook => {
    let b = books.get(mint);
    if (b === undefined) {
      b = {
        mint, bornSlot: null, deployer: '', openPrice: 0, tape: [], balances: new Map(), finished: false,
        ignoreUntil: -1, selling: false, openedAt: -1, band: null,
        bestGain: 0, trailLive: false, lastSeenSlot: -1, deployerSold: false,
      };
      books.set(mint, b);
    }
    return b;
  };

  return function handleBatch(state: BotState, batch: Batch): OrderInput[] {
    const slot = batch.slot;
    const touched: Pubkey[] = [];

    for (const ev of batch.events) {
      if (ev.event === 'CreateEvent') {
        const b = bookFor(ev.mint);
        b.bornSlot = ev.slot;
        b.deployer = ev.creator;
        b.openPrice = quotePrice(BigInt(ev.virtual_quote_reserves), BigInt(ev.virtual_token_reserves));
        continue;
      }
      if (ev.event === 'CompleteEvent') {
        bookFor(ev.mint).finished = true;
        continue;
      }
      if (ev.event !== 'TradeEvent') continue;
      const b = bookFor(ev.mint);
      const price = quotePrice(BigInt(ev.virtual_quote_reserves), BigInt(ev.virtual_token_reserves));
      b.tape.push({
        slot: ev.slot,
        isBuy: ev.is_buy,
        sol: Number(BigInt(ev.sol_amount)) / SOL_LAMPORTS,
        wallet: ev.user,
        price,
      });
      if (b.tape.length > 240) b.tape.splice(0, b.tape.length - 240);
      const tok = BigInt(ev.token_amount);
      b.balances.set(ev.user, (b.balances.get(ev.user) ?? 0n) + (ev.is_buy ? tok : -tok));
      b.lastSeenSlot = ev.slot;
      if (b.deployer !== '' && ev.user === b.deployer && !ev.is_buy) b.deployerSold = true;
      if (touched[touched.length - 1] !== ev.mint && !touched.includes(ev.mint)) touched.push(ev.mint);
    }

    // A position whose sell landed (or failed) may need another exit try;
    // a failed opening buy forgets the entry.
    for (const fill of batch.fills) {
      const b = books.get(fill.mint);
      if (b === undefined) continue;
      if (fill.side === 'sell') {
        b.selling = false;
        if (!state.positions.has(fill.mint)) {
          b.openedAt = -1;
          b.band = null;
          b.bestGain = 0;
          b.trailLive = false;
          b.ignoreUntil = slot + cfg.restSlots;
        }
      } else if (fill.status !== 'filled' && !state.positions.has(fill.mint)) {
        let stillWaiting = false;
        for (const o of state.pending.values()) if (o.order.mint === fill.mint) stillWaiting = true;
        if (!stillWaiting) {
          b.openedAt = -1;
          b.band = null;
        }
      }
    }

    const orders: OrderInput[] = [];
    const txSol = Number(state.txFeeLamports()) / SOL_LAMPORTS;
    const cap = state.hello.caps.max_open_positions;
    let working = 0;
    for (const pos of state.positions.values()) working += Number(pos.cost_lamports) / SOL_LAMPORTS;

    const buyCeiling = (mint: Pubkey): number => Number(state.maxBuyLamports(mint)) / SOL_LAMPORTS;
    const queuedBuySol = (mint: Pubkey): number => {
      let s = 0;
      for (const o of state.pending.values()) {
        if (o.order.mint === mint && o.order.side === 'buy') s += Number(BigInt(o.order.quote_lamports)) / SOL_LAMPORTS;
      }
      return s;
    };
    const queuedSell = (mint: Pubkey): boolean => {
      for (const o of state.pending.values()) if (o.order.mint === mint && o.order.side === 'sell') return true;
      return false;
    };
    const openInBand = (band: TierId): number => {
      let n = 0;
      for (const [mint] of state.positions) {
        const b = books.get(mint);
        if (b !== undefined && b.band === band) n++;
      }
      return n;
    };

    const sellEverything = (mint: Pubkey, tokens: bigint): void => {
      if (tokens <= 0n || orders.length >= state.hello.caps.max_orders_per_batch) return;
      orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: cfg.sellSlippageBps });
      const b = books.get(mint);
      if (b !== undefined) b.selling = true;
    };

    // ---- Exits go first: free up slots and cut losers before buying anything new.
    for (const [mint, pos] of state.positions) {
      const b = books.get(mint);
      if (b === undefined || b.band === null || b.selling || queuedSell(mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const tier = cfg[b.band];
      const value = sellValue(state, mint, pos.token_amount);
      const cost = Number(pos.cost_lamports) / SOL_LAMPORTS;
      if (cost <= 0) continue;
      const gain = value / cost - 1;
      if (gain > b.bestGain) b.bestGain = gain;
      if (gain >= tier.trailTrigger) b.trailLive = true;
      const held = b.openedAt >= 0 ? slot - b.openedAt : 0;
      const idle = b.lastSeenSlot >= 0 && slot - b.lastSeenSlot > tier.idleLimit;
      let reason = '';
      if (gain >= tier.profitTarget) reason = 'take-profit';
      else if (gain <= -tier.lossLimit) reason = 'stop-loss';
      else if (b.trailLive && gain <= b.bestGain - tier.trailGiveback) reason = 'trailing-stop';
      else if (held > tier.maxHold) reason = 'max-hold';
      else if (idle) reason = 'stale';
      else if (cfg.exitOnDeployerSell && b.deployerSold) reason = 'deployer-sold';
      if (reason === '' && cfg.flowExitSol > 0) {
        let flow = 0;
        const recent = b.tape.slice(-cfg.flowExitTrades);
        for (const tr of recent) flow += tr.isBuy ? tr.sol : -tr.sol;
        if (flow < -cfg.flowExitSol) reason = 'flow-exit';
      }
      if (reason === '') {
        for (let i = b.tape.length - 1; i >= 0; i--) {
          if (b.tape[i].slot < slot - 30) break;
          if (!b.tape[i].isBuy && b.tape[i].sol >= cfg.exitSingleSellSol) { reason = 'big-sell'; break; }
        }
      }
      if (reason !== '') sellEverything(mint, pos.token_amount);
    }

    // ---- Entries: runner band first, then the quick band.
    let bought = 0;
    for (const mint of touched) {
      if (orders.length >= state.hello.caps.max_orders_per_batch) break;
      if (bought >= cfg.maxBuysPerBatch) break;
      const b = books.get(mint);
      if (b === undefined || b.finished || slot < b.ignoreUntil) continue;
      if (state.positions.has(mint) || queuedBuySol(mint) > 0 || b.openedAt >= 0) continue;
      if (state.committedPositionCount() >= cap) break;
      const curve = state.curves.get(mint);
      if (curve === undefined) continue;
      const age = b.bornSlot === null ? -1 : slot - b.bornSlot;
      const reserve = Number(curve.real_quote_reserves) / SOL_LAMPORTS;
      const price = quotePrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (price <= 0 || b.tape.length < cfg.minTradesSeen) continue;

      const buyers = new Set<string>();
      const buyPerWallet = new Map<string, number>();
      let buySol = 0;
      let sellSol = 0;
      let deployerBuy = 0;
      let biggestSell = 0;
      for (const t of b.tape) {
        if (t.isBuy) {
          buySol += t.sol;
          if (t.wallet !== b.deployer) {
            buyers.add(t.wallet);
            buyPerWallet.set(t.wallet, (buyPerWallet.get(t.wallet) ?? 0) + t.sol);
          } else if (t.slot === b.bornSlot) deployerBuy += t.sol;
        } else {
          sellSol += t.sol;
          if (t.wallet !== b.deployer && t.sol > biggestSell) biggestSell = t.sol;
        }
      }
      if (cfg.skipDeployerSold && b.deployerSold) continue;
      if (deployerBuy > cfg.maxDeployerBuySol) continue;
      if (buySol <= 0 || sellSol / buySol > cfg.maxSellShare) continue;
      if (biggestSell > cfg.maxSingleSellSol) continue;
      if (b.openPrice <= 0) continue;
      // Holder concentration: a coin owned by few wallets can be dumped in one slot.
      let biggestShare = 0;
      for (const v of buyPerWallet.values()) biggestShare = Math.max(biggestShare, v / buySol);
      let heldTotal = 0n;
      const holders: Array<[string, bigint]> = [];
      for (const [u, v] of b.balances) if (v > 0n) { holders.push([u, v]); heldTotal += v; }
      if (heldTotal === 0n) continue;
      holders.sort((a, b) => (b[1] > a[1] ? 1 : -1));
      const top3Share = Number((holders.slice(0, 3).reduce((a, [, v]) => a + v, 0n) * 10000n) / heldTotal) / 10000;
      const deployerHeld = b.balances.get(b.deployer) ?? 0n;
      const deployerShare = deployerHeld > 0n ? Number((deployerHeld * 10000n) / heldTotal) / 10000 : 0;
      const gain = price / b.openPrice - 1;

      const fits = (t: TierConfig): boolean =>
        age >= t.minAgeSlots && age <= t.maxAgeSlots &&
        reserve >= t.minReserveSol && buyers.size >= t.minDistinctBuyers &&
        gain >= t.minGain && gain <= t.maxGain &&
        biggestShare <= t.maxSingleBuyerShare && top3Share <= t.maxTop3Held && deployerShare <= t.maxDeployerHeld;

      let band: TierId | null = null;
      if (fits(cfg.moon) && openInBand('moon') < cfg.moon.maxConcurrent && working + cfg.moon.sizeSol <= cfg.maxWorkingSol) band = 'moon';
      else if (fits(cfg.scalp) && openInBand('scalp') < cfg.scalp.maxConcurrent && working + cfg.scalp.sizeSol <= cfg.maxWorkingSol) band = 'scalp';
      if (band === null) continue;

      const t = cfg[band];
      const ceiling = buyCeiling(mint) * 0.97;
      const size = Math.min(t.sizeSol, ceiling);
      if (size < 0.01) continue;
      if (state.freeCashLamports() < BigInt(Math.round((size + txSol) * SOL_LAMPORTS))) continue;
      orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.round(size * SOL_LAMPORTS)), max_slippage_bps: cfg.buySlippageBps });
      b.openedAt = slot;
      b.band = band;
      b.bestGain = 0;
      b.trailLive = false;
      working += size;
      bought += 1;
    }

    return orders;
  };
}
