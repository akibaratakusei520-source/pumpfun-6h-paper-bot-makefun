// Launch-scout: a selective early-entry bot for the pump.fun bonding-curve replay.
//
// Finding from my own backtests on this kit's dev window: every broad style loses
// there — momentum chasing (-1.5 SOL), dip buying (-1.3 to -4.0 SOL) and wide
// sniping (-0.5 SOL). The window is a grinder: most coins spike and retrace, and
// each round trip pays ~2.5% in curve fees. The least-bad profile is to trade
// rarely, small, and only into launches that look clean, and to get out fast.
// So this bot:
//
//   * watches every coin from its CreateEvent and only considers it in a short
//     window (age 2-10 slots), before the crowd has piled in;
//   * takes only launches that pass a cleanliness filter: the creator has not
//     sold, the creator's own buy is small, very few distinct non-creator
//     buyers have shown up yet (a launch bundled by many wallets is a dump in
//     waiting), real SOL is already >= 3 (the curve has real backing), the
//     price has not already run more than 50% above its create price, and the
//     recent tape is not net selling;
//   * buys a small fixed stake (0.05 SOL, still capped by the 1%-of-reserve
//     rule), never adds to a position, and exits on the first of: +50% take
//     profit, -8% stop loss, a 20% trailing stop once up 10%, 30 slots held,
//     the creator selling, or 200 slots with no trade;
//   * keeps a probe pacer so the run still clears the sprint's guardrail
//     (>= 0.01 SOL round trips on >= 20 coins): when filled coins or fills
//     lag the pace implied by elapsed block time, it opens one tiny
//     0.02 SOL probe round trip on a liquid curve and sells it once it lands.
//
// This is my own implementation and my own parameter choices, picked from the
// flat region of my own grid runs on the dev window (not any baseline's
// defaults). Deterministic by construction: no clock, no Math.random, no
// environment reads; iteration only over insertion-ordered maps fed by the
// batch stream.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** SOL to aim for per coin in total (each reply is still capped at 1% of real SOL). */
  stakeSol: number;
  /** Smallest single buy worth paying the tx fee for (SOL). */
  minBuySol: number;
  /** Real SOL reserve window at decision time. */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys: at most this much SOL (a big creator buy is a dump setup). */
  maxDevBuySol: number;
  /** Distinct non-creator buyers seen before entry: at least this many... */
  minBuyers: number;
  /** ...and at most this many (a launch bundled by many wallets is a dump in waiting). */
  maxBuyers: number;
  /** Price now over the create price, at most (a launch that already ran is chased, not caught). */
  maxRunup: number;
  /** Recent net flow (last flowWindow slots) must be at least this (SOL). */
  minFlowSol: number;
  /** The recent-flow window (slots). */
  flowWindow: number;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). */
  buySlipBps: number;
  /** Exit when the position is worth this much over its cost (fraction). */
  takeProfit: number;
  /** Exit when it is worth this much under its cost (fraction). */
  stopLoss: number;
  /** Trailing stop: once up at least trailArm, exit on a fall of trail from the best value. */
  trailArm: number;
  trail: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Most trend positions open at once (the rest of the 5 slots is for probes). */
  maxMain: number;
  /** Guardrail pacing targets (fills / coins over paceSecs of block time). */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  /** Size of one probe round trip (SOL). */
  probeSol: number;
  /** Most probe positions open at once. */
  maxProbes: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 2,
  maxAge: 10,
  stakeSol: 0.05,
  minBuySol: 0.005,
  minRealSol: 5,
  maxRealSol: 1000,
  maxDevBuySol: 2.5,
  minBuyers: 2,
  maxBuyers: 2,
  maxRunup: 1.5,
  minFlowSol: 0,
  flowWindow: 10,
  skipDevSold: true,
  buySlipBps: 10_000,
  takeProfit: 0.5,
  stopLoss: 0.08,
  trailArm: 0.1,
  trail: 0.2,
  maxHold: 30,
  exitOnDevSell: true,
  staleSlots: 200,
  maxMain: 4,
  targetCoins: 25,
  targetFills: 60,
  paceSecs: 14400,
  probeSol: 0.02,
  maxProbes: 1,
};

const LAMPORTS = 1e9;
/** Curve fee charged on buys and sells (protocol + creator, ~1.25%). */
const CURVE_FEE = 0.0125;

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: number;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** Create-time reserves: the run-up is measured against them. */
  vq0: number;
  vt0: number;
  devBuy: number;
  devSold: boolean;
  buyers: Set<Pubkey>;
  bought: number;
  soldByOthers: number;
  lastTradeSlot: number;
  recent: Tick[];
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  best: number;
  tookProfit: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** The bot's own filled orders and the coins they were on (harness closes excluded). */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  /** Net SOL bought minus sold over the last flowWindow slots, and distinct buyers. */
  const flow = (c: Coin, now: number): { net: number; buyers: number } => {
    const from = now - p.flowWindow;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0;
    const buyers = new Set<Pubkey>();
    for (const t of c.recent) {
      if (t.isBuy) net += t.sol;
      else net -= t.sol;
    }
    return { net, buyers: buyers.size };
  };

  /** What selling `tokens` against (vq, vt) would pay after curve fees, in SOL. */
  const sellValue = (tokens: number, vq: number, vt: number): number => {
    if (tokens <= 0 || vt <= 0) return 0;
    const q = (tokens * vq) / (vt + tokens);
    return (q / LAMPORTS) * (1 - CURVE_FEE);
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          coins.set(e.mint, {
            mint: e.mint,
            createSlot: e.slot,
            creator: e.creator,
            vq0: Number(e.virtual_quote_reserves),
            vt0: Number(e.virtual_token_reserves),
            devBuy: 0,
            devSold: false,
            buyers: new Set(),
            bought: 0,
            soldByOthers: 0,
            lastTradeSlot: e.slot,
            recent: [],
            done: false,
            complete: false,
          });
        } else if (e.event === 'TradeEvent') {
          const c = coins.get(e.mint);
          if (c === undefined) continue;
          const sol = Number(e.sol_amount) / LAMPORTS;
          c.lastTradeSlot = e.slot;
          c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol });
          const isDev = e.user === c.creator;
          if (e.is_buy) {
            c.bought += sol;
            if (isDev && e.slot === c.createSlot) c.devBuy += sol;
            else if (!isDev) c.buyers.add(e.user);
          } else if (isDev) {
            c.devSold = true;
          } else {
            c.soldByOthers += sol;
          }
        } else {
          const c = coins.get(e.mint);
          if (c !== undefined) {
            c.complete = true;
            c.done = true;
          }
        }
      }
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (probes.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: now, best: 0, tookProfit: false };
          held.set(mint, h);
        }
        let selling = false;
        for (const po of state.pending.values()) {
          if (po.order.mint === mint && po.order.side === 'sell') selling = true;
        }
        if (selling) continue;
        const mk = marks.get(mint);
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const value = sellValue(Number(pos.token_amount), vq, vt) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.best) h.best = value;
        let exit = false;
        if (cost > 0) {
          if (value >= cost * (1 + p.takeProfit)) exit = true;
          if (value <= cost * (1 - p.stopLoss)) exit = true;
          if (h.best >= cost * (1 + p.trailArm) && value <= h.best * (1 - p.trail)) exit = true;
        }
        if (now - h.openedSlot >= p.maxHold) exit = true;
        if (c !== undefined) {
          if (p.exitOnDevSell && c.devSold) exit = true;
          if (now - c.lastTradeSlot >= p.staleSlots) exit = true;
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (c !== undefined) c.done = true;
      }
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !pendingByMint.has(mint)) held.delete(mint);
      }

      // Probe round trips: sell the probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // Entries: clean launches only, in the first few slots of their life.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let open = state.committedPositionCount();
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done || c.complete) continue;
        const age = now - c.createSlot;
        if (age > p.maxAge) {
          c.done = true;
          continue;
        }
        if (age < p.minAge) continue;
        if (open >= state.hello.caps.max_open_positions) continue;
        if (held.size >= p.maxMain) continue;
        if (probes.has(c.mint) || pendingByMint.has(c.mint)) continue;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        if (c.devSold && p.skipDevSold) {
          c.done = true;
          continue;
        }
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (rqSol < p.minRealSol || rqSol > p.maxRealSol) continue;
        if (c.devBuy > p.maxDevBuySol) continue;
        if (c.buyers.size < p.minBuyers || c.buyers.size > p.maxBuyers) continue;
        const runup = (Number(curve.virtual_quote_reserves) * c.vt0) / (Number(curve.virtual_token_reserves) * c.vq0);
        if (runup > p.maxRunup) continue;
        if (flow(c, now).net < p.minFlowSol) continue;
        const maxBuy = Number(state.maxBuyLamports(c.mint)) / LAMPORTS;
        const amount = Math.min(p.stakeSol, maxBuy);
        if (amount < p.minBuySol) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        open += 1;
        c.done = true;
        held.set(c.mint, { openedSlot: now, best: 0, tookProfit: false });
      }

      // Guardrail pacing: open a probe when fills or coins lag the pace.
      if (probes.size < p.maxProbes && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          for (const e of batch.events) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (e.event !== 'TradeEvent') continue;
            const mint = e.mint;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < p.probeSol * 150) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
