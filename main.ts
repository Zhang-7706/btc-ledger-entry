// BTC Ledger bot: EMA-crossover trend scalper with a 1% trailing stop.
//
// Reads one 15-minute candle per line on stdin, quoted in BTC, and answers
// exactly one decision per line on stdout: hold, buy N% or sell N% of total
// holdings. Node 22 erasable TypeScript, no imports, deterministic: the same
// lines always give the same answers, so the replay's two runs agree.
//
// The idea, in one sentence: ride a confirmed uptrend in small size and cut
// the position the moment it turns, because the score is final BTC times
// (1 - worst drawdown), so a 5% drawdown costs five times more than a 5%
// gain earns.
//
// Rules it keeps, as far as its decisions need:
//   - An order decided on a line fills at the open of that asset's next
//     candle, so when the next line for the asset closes exactly 15 minutes
//     later the order filled; when the next line is later the asset had no
//     candle at the next step and the order was rejected.
//   - A buy spends floor(E * 30 / 100) pBTC, where E is total holdings
//     (BTC balance plus every position at its latest close); it fills with
//     a 0.3% fee. A sell of 100% sells the whole position.
//   - It tracks its own BTC balance and positions the same way, so it
//     never asks to spend BTC it does not have.

const STEP_MS = 15 * 60_000;
const SCALE = 1_000_000_000_000n; // 1 BTC, in pBTC
const FEE_NUM = 9970n;
const FEE_DEN = 10000n;

const FAST_N = 6; // fast EMA, in candles (6 x 15 min = 1.5 h)
const SLOW_N = 24; // slow EMA, in candles (24 x 15 min = 6 h)
const BUY_PCT = 30; // percent of total holdings spent on entry
const TRAIL = 0.01; // trailing stop: sell when close falls 1% below its peak
const GLOBAL_STOP = 0.01; // global stop: sell when equity falls 1% below peak

const HOLD = '{"action":"hold"}';

/** Exponential moving average; null starts at the first value. */
function ema(prev: number | null, value: bigint, n: number): number {
  const x = Number(value);
  if (prev === null) return x;
  const k = 2 / (n + 1);
  return prev + k * (x - prev);
}

/** One asset's view: trend state, position state, pending order. */
interface AssetView {
  fast: number | null;
  slow: number | null;
  pending: { side: 'buy' | 'sell'; t: number; spend: bigint } | null;
  peak: bigint; // highest close since entry, in pBTC
  upRun: number;
}

function newAsset(): AssetView {
  return { fast: null, slow: null, pending: null, peak: 0n, upRun: 0 };
}

class Bot {
  btc: bigint = SCALE; // BTC balance, in pBTC; starts at 1 BTC
  pos = new Map<string, bigint>(); // asset -> quantity, in 1e-12 units
  lastClose = new Map<string, bigint>(); // asset -> latest close, in pBTC
  assets = new Map<string, AssetView>();
  reserved = 0n; // pBTC promised to buys still waiting to fill
  equityPeak: bigint = SCALE; // highest total holdings seen, in pBTC

  holdings(): bigint {
    let e = this.btc;
    for (const [asset, qty] of this.pos) {
      if (qty > 0n) e += (qty * this.lastClose.get(asset)!) / SCALE;
    }
    return e;
  }

  trackEquity(): bigint {
    const e = this.holdings();
    if (e > this.equityPeak) this.equityPeak = e;
    return e;
  }

  /** Settle the asset's pending order against this candle's open. */
  applyFill(asset: string, t: number, openPrice: bigint): void {
    const view = this.assets.get(asset)!;
    if (view.pending === null) return;
    const { side, t: pt, spend } = view.pending;
    view.pending = null;
    // It filled at this candle's open only when this line closes exactly
    // one step after the order's line; otherwise the asset had no candle
    // at the next step and the order was rejected.
    if (t !== pt + STEP_MS) {
      if (side === 'buy') this.reserved -= spend;
      return;
    }
    if (side === 'buy') {
      this.reserved -= spend; // the buy is settled now, one way or the other
      if (spend > this.btc) return; // rejected: not enough BTC left
      const qty = ((spend * FEE_NUM) / FEE_DEN) * SCALE / openPrice;
      if (qty <= 0n) return; // rejected: quantity floors to zero
      this.btc -= spend;
      this.pos.set(asset, (this.pos.get(asset) ?? 0n) + qty);
      view.peak = openPrice;
    } else {
      const qty = this.pos.get(asset) ?? 0n;
      if (qty <= 0n) return; // rejected: nothing left to sell
      const proceeds = ((qty * openPrice) / SCALE) * FEE_NUM / FEE_DEN;
      this.btc += proceeds;
      this.pos.set(asset, 0n);
    }
  }

  decide(line: string): string {
    let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
    try {
      c = JSON.parse(line);
    } catch {
      return HOLD;
    }
    if (c === null || typeof c !== 'object') return HOLD;
    const { asset, t, open, close } = c;
    if (
      typeof asset !== 'string' ||
      !Number.isSafeInteger(t) ||
      typeof open !== 'string' ||
      typeof close !== 'string' ||
      !/^[0-9]{1,20}$/.test(open) ||
      !/^[0-9]{1,20}$/.test(close)
    ) {
      return HOLD;
    }
    const openPrice = BigInt(open);
    const closePrice = BigInt(close);
    if (openPrice <= 0n || closePrice <= 0n) return HOLD;

    let view = this.assets.get(asset);
    if (view === undefined) this.assets.set(asset, (view = newAsset()));
    // Settle the order decided on this asset's last line first.
    this.applyFill(asset, t as number, openPrice);
    this.lastClose.set(asset, closePrice);

    view.fast = ema(view.fast, closePrice, FAST_N);
    view.slow = ema(view.slow, closePrice, SLOW_N);
    view.upRun = closePrice > openPrice ? view.upRun + 1 : 0;

    const e = this.trackEquity();
    const held = (this.pos.get(asset) ?? 0n) > 0n;
    if (held && closePrice > view.peak) view.peak = closePrice;

    // Global stop: equity fell more than 1% below its peak. Exit this
    // asset now; the other assets exit on their own next lines.
    if (e * 100n < this.equityPeak * 99n) {
      if (held) {
        view.pending = { side: 'sell', t: t as number, spend: 0n };
        return '{"action":"sell","pct":100}';
      }
      return HOLD;
    }

    if (!held) {
      // Enter only on a confirmed uptrend: fast EMA above slow EMA and
      // this candle closed up, with enough free BTC to spend.
      if (view.fast! > view.slow! && view.upRun > 0) {
        const spend = (e * BigInt(BUY_PCT)) / 100n;
        if (spend > 0n && spend <= this.btc - this.reserved) {
          this.reserved += spend;
          view.pending = { side: 'buy', t: t as number, spend };
          return `{"action":"buy","pct":${BUY_PCT}}`;
        }
      }
      return HOLD;
    }

    // Held: exit when the trend flips or the trailing stop trips.
    if (view.fast! < view.slow!) {
      view.pending = { side: 'sell', t: t as number, spend: 0n };
      return '{"action":"sell","pct":100}';
    }
    if (view.peak > 0n && closePrice * 100n < view.peak * 99n) {
      view.pending = { side: 'sell', t: t as number, spend: 0n };
      return '{"action":"sell","pct":100}';
    }
    return HOLD;
  }
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8: a "\r"
 * stays inside its line (the replay never sends one), an empty line is a
 * line, and a last line with no newline is yielded too. Each is answered
 * before the next is read on.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

const bot = new Bot();
for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out
  // per line in, in lockstep.
  if (!process.stdout.write(`${bot.decide(line)}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
