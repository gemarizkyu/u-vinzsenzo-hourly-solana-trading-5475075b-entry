// Hourly Solana paper-trading bot for the make.fun bars-replay/v1 harness.
//
// Strategy, in one paragraph: rank the seven assets every hour by a
// volatility-adjusted blend of multi-horizon momentum and EMA trend, only
// hold assets whose absolute score clears a gate (cash is a position), size
// the survivors inversely to their hourly volatility under the 25% weight
// cap, scale total exposure by market breadth and the equal-weight index
// trend, and trade only when the target differs enough from the current
// book to be worth the 15 bps round-trip cost. Everything is deterministic:
// no clock, no randomness, no network, no model calls. Paper money only.
import { runBars, type BarsState, type Batch, type OrderInput } from "./vendor/makefun-bars.ts";

const MAX_SLIPPAGE_BPS = 150;
const WEIGHT_CAP = 0.24;
const TOP_K = 4;
const ENTER_SCORE = 0.55;
const INCUMBENT_BONUS = 0.45;
const MIN_TRADE_FRACTION = 0.006;
const HORIZONS: Array<[number, number]> = [
  [6, 1.0],
  [12, 1.4],
  [24, 1.8],
  [48, 1.2],
];

interface Series {
  closes: number[];
  highs: number[];
}

const history = new Map<string, Series>();
let ordersPlaced = 0;
let scoredBars = 0;

function seriesFor(symbol: string): Series {
  let s = history.get(symbol);
  if (!s) {
    s = { closes: [], highs: [] };
    history.set(symbol, s);
  }
  return s;
}

function ema(values: number[], span: number): number {
  const alpha = 2 / (span + 1);
  let acc = values[0];
  for (let i = 1; i < values.length; i++) acc = alpha * values[i] + (1 - alpha) * acc;
  return acc;
}

function hourlyVol(closes: number[]): number {
  const start = Math.max(1, closes.length - 24);
  const rets: number[] = [];
  for (let i = start; i < closes.length; i++) rets.push(Math.log(closes[i] / closes[i - 1]));
  if (rets.length < 3) return 0.01;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) * (b - mean), 0) / rets.length;
  return Math.max(Math.sqrt(variance), 0.002);
}

interface Scored {
  symbol: string;
  score: number;
  vol: number;
  trendUp: boolean;
}

function scoreSymbol(symbol: string, held: boolean): Scored | null {
  const s = seriesFor(symbol);
  const closes = s.closes;
  if (closes.length < 8) return null;
  const vol = hourlyVol(closes);
  let weighted = 0;
  let weightSum = 0;
  for (const [look, weight] of HORIZONS) {
    if (closes.length > look) {
      const drift = Math.log(closes[closes.length - 1] / closes[closes.length - 1 - look]);
      weighted += weight * (drift / (vol * Math.sqrt(look)));
      weightSum += weight;
    }
  }
  let score = weightSum > 0 ? weighted / weightSum : 0;
  const tail = closes.slice(-36);
  const fast = ema(tail, 12);
  const slow = ema(tail, 36);
  const trendUp = fast > slow;
  score += 1.0 * ((fast / slow - 1) / (vol * 6));
  // Breakout proximity: pressing against the trailing day high is strength.
  const dayHigh = Math.max(...s.highs.slice(-24));
  const last = closes[closes.length - 1];
  if (closes.length >= 24 && last > 0.995 * dayHigh) score += 0.35;
  // Dip inside an uptrend: a sharp 6h pullback while the day trend is up
  // has historically been a better entry than chasing the spike itself.
  if (closes.length > 24) {
    const dayDrift = Math.log(last / closes[closes.length - 25]);
    const pullback = Math.log(last / closes[closes.length - 7]);
    if (dayDrift > 0 && pullback < -1.5 * vol * Math.sqrt(6)) score += 0.4;
  }
  if (held) score += INCUMBENT_BONUS;
  return { symbol, score, vol, trendUp };
}

function marketGross(scored: Scored[]): number {
  if (scored.length === 0) return 0;
  const breadth = scored.filter((x) => x.trendUp).length / scored.length;
  // Equal-weight index drift over the last day, averaged in log space.
  let driftSum = 0;
  let driftCount = 0;
  for (const { symbol } of scored) {
    const closes = seriesFor(symbol).closes;
    if (closes.length > 24) {
      driftSum += Math.log(closes[closes.length - 1] / closes[closes.length - 25]);
      driftCount++;
    }
  }
  const dayDrift = driftCount > 0 ? driftSum / driftCount : 0;
  const regime = 1 / (1 + Math.exp(-dayDrift / 0.04));
  return Math.min(1, 0.2 + 0.55 * breadth + 0.45 * regime - 0.2);
}

function targetWeights(state: BarsState): Map<string, number> {
  const scored: Scored[] = [];
  for (const symbol of state.symbols.keys()) {
    const held = (state.positions.get(symbol)?.qty ?? 0n) > 0n;
    const entry = scoreSymbol(symbol, held);
    if (entry) scored.push(entry);
  }
  const targets = new Map<string, number>();
  if (scored.length === 0) return targets;
  scored.sort((a, b) => b.score - a.score);
  let chosen = scored.slice(0, TOP_K).filter((x) => x.score > ENTER_SCORE);
  // Guardrail insurance: the window needs at least eight trades. If the
  // gate has kept us in cash deep into the window, take the two strongest
  // names small rather than finish unranked.
  if (chosen.length === 0 && scoredBars >= 44 && ordersPlaced < 8) {
    chosen = scored.slice(0, 2);
    for (const x of chosen) targets.set(x.symbol, 0.08);
    return targets;
  }
  if (chosen.length === 0) return targets;
  const gross = marketGross(scored);
  const raw = new Map<string, number>();
  let rawTotal = 0;
  for (const x of chosen) {
    const value = Math.max(x.score, 0.1) / x.vol;
    raw.set(x.symbol, value);
    rawTotal += value;
  }
  for (const x of chosen) {
    targets.set(x.symbol, Math.min(WEIGHT_CAP, (gross * (raw.get(x.symbol) ?? 0)) / rawTotal));
  }
  // Hand the capped excess to whoever still has room, strongest first.
  let excess = gross - [...targets.values()].reduce((a, b) => a + b, 0);
  for (const x of chosen) {
    if (excess <= 0) break;
    const room = WEIGHT_CAP - (targets.get(x.symbol) ?? 0);
    const add = Math.min(room, excess);
    targets.set(x.symbol, (targets.get(x.symbol) ?? 0) + add);
    excess -= add;
  }
  return targets;
}

function currentWeights(state: BarsState): Map<string, number> {
  const weights = new Map<string, number>();
  const equity = Number(state.equity);
  if (equity <= 0) return weights;
  for (const [symbol, position] of state.positions) {
    if (position.qty <= 0n) continue;
    const value = Number(state.value(symbol, position.qty));
    weights.set(symbol, value / equity);
  }
  return weights;
}

function ordersFor(state: BarsState): OrderInput[] {
  const equity = Number(state.equity);
  if (equity <= 0) return [];
  const targets = targetWeights(state);
  const current = currentWeights(state);
  const orders: OrderInput[] = [];
  const symbols = new Set<string>([...targets.keys(), ...current.keys()]);
  // Sells first so freed cash can fund the buys in the same batch.
  for (const symbol of symbols) {
    const held = current.get(symbol) ?? 0;
    const want = targets.get(symbol) ?? 0;
    if (held - want < MIN_TRADE_FRACTION) continue;
    const position = state.positions.get(symbol);
    if (!position || position.qty <= 0n) continue;
    const fraction = Math.min(1, (held - want) / held);
    const qty = (position.qty * BigInt(Math.round(fraction * 1_000_000))) / 1_000_000n;
    if (qty <= 0n) continue;
    orders.push({ side: "sell", symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
  }
  // No fresh entries in the last two scored bars of a three-day window:
  // latency plus the round-trip fee would eat whatever they could make.
  const lateWindow = scoredBars >= 70;
  let cashLeft = Number(state.cash);
  for (const symbol of symbols) {
    const held = current.get(symbol) ?? 0;
    const want = targets.get(symbol) ?? 0;
    if (want - held < MIN_TRADE_FRACTION) continue;
    if (lateWindow && held === 0) continue;
    const room = Number(state.weightRoom(symbol));
    const notional = Math.min((want - held) * equity, room, cashLeft);
    if (notional < 35_000_000) continue; // $35 floor, well above the $1 minimum
    cashLeft -= notional;
    orders.push({
      side: "buy",
      symbol,
      notional_quote_units: BigInt(Math.floor(notional)),
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    });
  }
  const capped = orders.slice(0, state.hello.caps.max_orders_per_bar);
  ordersPlaced += capped.length;
  return capped;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    for (const bar of batch.bars) {
      const s = seriesFor(bar.symbol);
      s.closes.push(Number(bar.c));
      s.highs.push(Number(bar.h));
      if (s.closes.length > 240) {
        s.closes.splice(0, s.closes.length - 240);
        s.highs.splice(0, s.highs.length - 240);
      }
    }
    if (state.warmingUp) return [];
    scoredBars++;
    return ordersFor(state);
  },
});
