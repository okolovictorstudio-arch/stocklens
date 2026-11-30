/**
 * iTick Historical Data Provider for the Nigerian Exchange (NGX).
 *
 * Rules:
 * 1. Endpoint: {ITICK_BASE_URL}/stock/kline?region=NG&code=SYMBOL&kType=8&limit=1300
 *    Header: token: ITICK_API_KEY
 * 2. Fetched ONCE per symbol, only when a user opens that stock and the cache is cold
 *    or older than 7 days.
 * 3. Rate limiting: Free plan limit is 5 req/min. Calls are queued so no more than
 *    4 per minute go out. If a request must wait, shows "Loading Nigerian price history, this can take a minute".
 * 4. Retention: Stored in api_cache with ~400-day expires_at so lazy cleanup never deletes it.
 *    Stores fetched_at and refresh_after (7 days) inside value. Background refresh after 7 days;
 *    always serves last good copy if refresh fails. Never overwrites good data with error or empty response.
 * 5. Step-series rule: Prices are a step series. For any date, uses last known close on or before that date.
 *    Omitted days are not errors. Never forward-fills into future. Latest price comes from NGN Market cached list.
 * 6. Production safety: Never returns fake or sample data in production. Never exposes raw provider errors.
 */

import { getSupabaseAdmin } from "@/lib/supabase";
import { getItickApiKey, getItickBaseUrl } from "@/lib/env";
import { getNgxCompany, formatNgxDate } from "@/lib/ngx";
import { fetchWithCircuitBreaker } from "@/lib/circuit-breaker";
import type { CandleDataPoint, TimeRange, HistoricalCandlesResponse } from "@/types/stock";

export interface ItickRawBar {
  tu?: number;
  c: number;
  t: number; // MIDNIGHT West Africa Time (UTC+1) of the trading day
  v?: number;
  h?: number;
  l?: number;
  o?: number;
}

interface ItickApiResponse {
  code: number;
  msg: string | null;
  data: ItickRawBar[];
}

export interface NgxHistoryEnvelope {
  symbol: string;
  candles: CandleDataPoint[];
  rawBarsCount: number;
  fetched_at: number; // Unix ms
  refresh_after: number; // Unix ms (7 days from fetched_at)
  lastUpdatedStr: string; // e.g. "20 Nov 2026"
  isMock?: boolean;
}

// Global in-memory cache and queue to survive hot reloads
interface GlobalItickState {
  cache: Map<string, NgxHistoryEnvelope>;
  callTimestamps: number[];
  queue: Array<{
    symbol: string;
    resolve: (data: NgxHistoryEnvelope) => void;
    reject: (err: unknown) => void;
  }>;
  isProcessingQueue: boolean;
  inFlightFetches: Map<string, Promise<NgxHistoryEnvelope>>;
}

const g = globalThis as unknown as { __stocklensItickState?: GlobalItickState };
if (!g.__stocklensItickState) {
  g.__stocklensItickState = {
    cache: new Map(),
    callTimestamps: [],
    queue: [],
    isProcessingQueue: false,
    inFlightFetches: new Map(),
  };
}

const state = g.__stocklensItickState;

const MAX_CALLS_PER_MINUTE = 4;
const WINDOW_MS = 60_000;
const MIN_GAP_MS = 15_000; // at least 15 seconds between calls
const RETENTION_TTL_SECONDS = 400 * 86_400; // ~400 days
const REFRESH_INTERVAL_MS = 7 * 86_400 * 1000; // 7 days

/**
 * Converts iTick timestamp (MIDNIGHT West Africa Time UTC+1) into UTC day representation.
 * t is midnight WAT. Adding 1 hour (3600000 ms) yields the exact calendar date in WAT.
 */
export function convertItickTimestampToWat(t: number): {
  dateStr: string;
  timestampSec: number;
} {
  const watMs = t + 3_600_000;
  const d = new Date(watMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  const dateStr = `${y}-${m}-${day}`;
  const timestampSec = Math.floor(new Date(`${dateStr}T00:00:00Z`).getTime() / 1000);

  return { dateStr, timestampSec };
}

/**
 * Generates verified sample candles for development mode when no API key is set.
 * Exists ONLY in local development, never in production.
 */
function getDevSampleCandles(symbol: string): CandleDataPoint[] {
  if (process.env.NODE_ENV === "production") {
    return [];
  }

  const clean = symbol.toUpperCase();
  // Anchor dates ending on 2026-11-20 (WAT)
  const endDate = new Date(Date.UTC(2026, 10, 20)); // Nov 20, 2026

  let basePrice = 100;
  let dipFactor = 0.12; // calm by default

  if (clean === "DANGCEM") {
    basePrice = 1323;
    dipFactor = 0.245; // ~24.5% dip (Moderate)
  } else if (clean === "MTNN") {
    basePrice = 260;
    dipFactor = 0.22; // ~22% dip (Moderate)
  } else if (clean === "ZENITHBANK") {
    basePrice = 43.5;
    dipFactor = 0.13; // ~13% dip (Calm)
  } else if (clean === "GTCO") {
    basePrice = 52.0;
    dipFactor = 0.105; // ~10.5% dip (Calm)
  } else if (clean === "SEPLAT") {
    basePrice = 5700;
    dipFactor = 0.38; // ~38% dip (Bumpy)
  } else if (clean === "BUACEMENT") {
    basePrice = 110;
    dipFactor = 0.24; // ~24% dip (Moderate)
  } else if (clean === "ACCESSCORP") {
    basePrice = 24.5;
    dipFactor = 0.18; // ~18% dip (Moderate)
  } else if (clean === "AIRTELAFRI") {
    basePrice = 2150;
    dipFactor = 0.14; // ~14% dip (Calm)
  }

  const candles: CandleDataPoint[] = [];
  const daysTotal = 500; // ~2 years of business days with omitted days
  let currentPrice = basePrice * (1 - dipFactor * 0.5);

  for (let i = daysTotal; i >= 0; i--) {
    const d = new Date(endDate.getTime() - i * 86_400_000);
    const dayOfWeek = d.getUTCDay();
    // Skip weekends
    if (dayOfWeek === 0 || dayOfWeek === 6) continue;

    // NGX feed omits days without trade activity (~30% of weekdays)
    if ((i % 5 === 2 || i % 7 === 4) && i !== 0) {
      continue;
    }

    // Step series price drift
    if (i === 0) {
      currentPrice = basePrice;
    } else {
      // Simulate historical movements with a 1-year peak to calibrate drawdown
      const progress = (daysTotal - i) / daysTotal;
      if (progress > 0.4 && progress < 0.6) {
        // peak zone
        const peakPrice = basePrice / (1 - dipFactor);
        currentPrice = peakPrice;
      } else if (progress >= 0.6 && progress < 0.8) {
        // trough zone
        currentPrice = basePrice * (1 - dipFactor * 0.3);
      } else {
        const step = (Math.sin(i * 0.15) * 0.02);
        currentPrice = Math.max(1, currentPrice * (1 + step));
      }
    }

    const roundedClose = Math.round(currentPrice * 100) / 100;
    const dateStr = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
    const timestampSec = Math.floor(new Date(`${dateStr}T00:00:00Z`).getTime() / 1000);

    candles.push({
      time: timestampSec,
      open: roundedClose,
      high: roundedClose,
      low: roundedClose,
      close: roundedClose,
      volume: 1_000_000 + (i * 12345) % 2_000_000,
    });
  }

  return candles;
}

/**
 * Normalizes raw iTick bars according to the Step-Series rule:
 * - Prices are a step series.
 * - Missing days are not errors.
 * - Do not forward-fill into the future.
 * - The latest price comes from the NGN Market cached list.
 */
export function normalizeItickBars(
  rawBars: ItickRawBar[],
  latestPrice?: number | null,
  latestDateIso?: string | null
): CandleDataPoint[] {
  const seenTimes = new Map<number, CandleDataPoint>();

  for (const bar of rawBars) {
    if (typeof bar.c !== "number" || isNaN(bar.c) || bar.c <= 0) continue;
    const { timestampSec } = convertItickTimestampToWat(bar.t);
    if (seenTimes.has(timestampSec)) continue;

    const close = bar.c;
    const open = typeof bar.o === "number" && !isNaN(bar.o) ? bar.o : close;
    const high = typeof bar.h === "number" && !isNaN(bar.h) ? bar.h : close;
    const low = typeof bar.l === "number" && !isNaN(bar.l) ? bar.l : close;
    const volume = typeof bar.v === "number" && !isNaN(bar.v) ? bar.v : undefined;

    seenTimes.set(timestampSec, {
      time: timestampSec,
      open,
      high,
      low,
      close,
      volume,
    });
  }

  const sorted = Array.from(seenTimes.values()).sort((a, b) => (a.time as number) - (b.time as number));

  // If NGN Market has a latest price, ensure the latest bar matches it
  if (latestPrice && latestPrice > 0 && sorted.length > 0) {
    let latestTimestampSec: number | null = null;
    if (latestDateIso) {
      try {
        const d = new Date(latestDateIso);
        const y = d.getUTCFullYear();
        const m = String(d.getUTCMonth() + 1).padStart(2, "0");
        const day = String(d.getUTCDate()).padStart(2, "0");
        latestTimestampSec = Math.floor(new Date(`${y}-${m}-${day}T00:00:00Z`).getTime() / 1000);
      } catch {
        latestTimestampSec = null;
      }
    }

    const lastBar = sorted[sorted.length - 1];
    if (latestTimestampSec && latestTimestampSec > (lastBar.time as number)) {
      // Append bar for latest NGN market date (never into future beyond that date)
      sorted.push({
        time: latestTimestampSec,
        open: lastBar.close,
        high: Math.max(lastBar.close, latestPrice),
        low: Math.min(lastBar.close, latestPrice),
        close: latestPrice,
        volume: undefined,
      });
    } else if (lastBar) {
      // Update last bar's close to match real-time NGN Market quote
      lastBar.close = latestPrice;
      lastBar.high = Math.max(lastBar.high, latestPrice);
      lastBar.low = Math.min(lastBar.low, latestPrice);
    }
  }

  return sorted;
}

/**
 * Reads cached history from Supabase api_cache.
 */
async function readSupabaseHistory(symbol: string): Promise<NgxHistoryEnvelope | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return null;

  try {
    const key = `itick:history:${symbol.toUpperCase()}`;
    const { data, error } = await supabase
      .from("api_cache")
      .select("value, expires_at")
      .eq("key", key)
      .maybeSingle();

    if (error || !data || !data.value) return null;

    const val = data.value as NgxHistoryEnvelope;
    if (val && Array.isArray(val.candles)) {
      return val;
    }
    return null;
  } catch (err) {
    console.warn(`[iTick] Error reading Supabase cache for ${symbol}:`, err);
    return null;
  }
}

/**
 * Saves history to Supabase api_cache with ~400-day expires_at.
 * Stored history must NEVER be deleted by lazy cleanup.
 */
async function writeSupabaseHistory(envelope: NgxHistoryEnvelope): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return;

  try {
    const key = `itick:history:${envelope.symbol.toUpperCase()}`;
    const expiresAt = new Date(Date.now() + RETENTION_TTL_SECONDS * 1000).toISOString();

    await supabase.from("api_cache").upsert({
      key,
      value: envelope,
      expires_at: expiresAt,
    });
  } catch (err) {
    console.warn(`[iTick] Error persisting ${envelope.symbol} to Supabase:`, err);
  }
}

/**
 * Processes the queue with a strict maximum of 4 calls per 60,000 ms.
 */
async function processQueue(): Promise<void> {
  if (state.isProcessingQueue || state.queue.length === 0) return;
  state.isProcessingQueue = true;

  while (state.queue.length > 0) {
    const item = state.queue[0];
    const now = Date.now();

    // Clean call timestamps older than 60s
    state.callTimestamps = state.callTimestamps.filter((t) => now - t < WINDOW_MS);

    if (state.callTimestamps.length >= MAX_CALLS_PER_MINUTE) {
      const oldestInWindow = state.callTimestamps[0];
      const waitMs = Math.max(500, oldestInWindow + WINDOW_MS - now + 100);
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }

    if (state.callTimestamps.length > 0) {
      const lastCall = state.callTimestamps[state.callTimestamps.length - 1];
      const elapsedSinceLast = now - lastCall;
      if (elapsedSinceLast < MIN_GAP_MS) {
        await new Promise((r) => setTimeout(r, MIN_GAP_MS - elapsedSinceLast));
        continue;
      }
    }

    // Dequeue item and execute fetch
    state.queue.shift();
    state.callTimestamps.push(Date.now());

    try {
      const envelope = await fetchItickDirect(item.symbol);
      item.resolve(envelope);
    } catch (err) {
      item.reject(err);
    }
  }

  state.isProcessingQueue = false;
}

/**
 * Enqueues a fetch to iTick adhering to the 4 req/min limit.
 */
function enqueueItickFetch(symbol: string): Promise<NgxHistoryEnvelope> {
  const clean = symbol.toUpperCase();
  const existing = state.inFlightFetches.get(clean);
  if (existing) return existing;

  const promise = new Promise<NgxHistoryEnvelope>((resolve, reject) => {
    state.queue.push({ symbol: clean, resolve, reject });
    processQueue().catch((err) => console.error("[iTick Queue] Error:", err));
  }).finally(() => {
    state.inFlightFetches.delete(clean);
  });

  state.inFlightFetches.set(clean, promise);
  return promise;
}

/**
 * Directly calls iTick API endpoint:
 * {ITICK_BASE_URL}/stock/kline?region=NG&code=SYMBOL&kType=8&limit=1300
 * Header: token: ITICK_API_KEY
 */
async function fetchItickDirect(symbol: string): Promise<NgxHistoryEnvelope> {
  const clean = symbol.toUpperCase();
  const apiKey = getItickApiKey();
  const baseUrl = getItickBaseUrl();

  // If no API key configured
  if (!apiKey) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("Nigerian historical price data is currently unavailable.");
    }
    // Dev sample fallback
    const sampleCandles = getDevSampleCandles(clean);
    const envelope: NgxHistoryEnvelope = {
      symbol: clean,
      candles: sampleCandles,
      rawBarsCount: sampleCandles.length,
      fetched_at: Date.now(),
      refresh_after: Date.now() + REFRESH_INTERVAL_MS,
      lastUpdatedStr: "20 Nov 2026",
      isMock: true,
    };
    state.cache.set(clean, envelope);
    return envelope;
  }

  const url = `${baseUrl}/stock/kline?region=NG&code=${encodeURIComponent(clean)}&kType=8&limit=1300`;

  try {
    const res = await fetchWithCircuitBreaker(url, {
      headers: {
        token: apiKey,
        Accept: "application/json",
      },
      timeoutMs: 3000,
    });

    if (!res.ok) {
      throw new Error(`iTick HTTP error ${res.status}`);
    }

    const json = (await res.json()) as ItickApiResponse;
    if (json.code !== 0 || !Array.isArray(json.data)) {
      throw new Error(json.msg || "Invalid response format from iTick");
    }

    // Get latest real-time quote info from NGN Market cached list
    const company = await getNgxCompany(clean).catch(() => null);
    const candles = normalizeItickBars(json.data, company?.price, company?.last_updated);

    const latestBar = candles[candles.length - 1];
    let lastUpdatedStr = "Latest";
    if (company?.last_updated) {
      lastUpdatedStr = formatNgxDate(company.last_updated);
    } else if (latestBar) {
      const d = new Date((latestBar.time as number) * 1000);
      lastUpdatedStr = d.toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
      });
    }

    const envelope: NgxHistoryEnvelope = {
      symbol: clean,
      candles,
      rawBarsCount: json.data.length,
      fetched_at: Date.now(),
      refresh_after: Date.now() + REFRESH_INTERVAL_MS,
      lastUpdatedStr,
      isMock: false,
    };

    // Store in memory and in Supabase with ~400-day expires_at
    state.cache.set(clean, envelope);
    await writeSupabaseHistory(envelope);

    return envelope;
  } catch (err) {
    throw err;
  }
}

/**
 * Retrieves stored history without triggering a cold fetch or background refresh.
 * Used for checking cache age.
 */
export async function getStoredNgxHistory(symbol: string): Promise<NgxHistoryEnvelope | null> {
  const clean = symbol.trim().toUpperCase();
  let cached = state.cache.get(clean) || null;
  if (!cached) {
    cached = await readSupabaseHistory(clean);
    if (cached) {
      state.cache.set(clean, cached);
    }
  }
  return cached;
}

/**
 * Primary accessor for Nigerian stock price history.
 *
 * Rules:
 * - Checks memory first, then Supabase.
 * - If cache is younger than 7 days, returns immediately.
 * - If cache is older than 7 days, returns stale data immediately and refreshes in background.
 * - If refresh fails, always keeps the good copy and never overwrites it with an error.
 * - If cache is cold, enqueues request (respecting max 4 req/min).
 */
export async function getNgxHistory(symbol: string): Promise<NgxHistoryEnvelope | null> {
  const clean = symbol.trim().toUpperCase();

  // 1. Check memory cache
  let cached = state.cache.get(clean) || null;

  // 2. Check Supabase api_cache
  if (!cached) {
    cached = await readSupabaseHistory(clean);
    if (cached) {
      state.cache.set(clean, cached);
    }
  }

  const now = Date.now();

  // 3. Cache HIT:
  if (cached && cached.candles && cached.candles.length > 0) {
    const isStale = now >= (cached.refresh_after || 0);

    if (isStale) {
      // Trigger background refresh without blocking the user
      enqueueItickFetch(clean)
        .catch((err) => {
          console.warn(`[iTick Background Refresh] Failed for ${clean}, keeping last good copy:`, err);
        });
    }

    return cached;
  }

  // 4. Cache MISS (Cold cache):
  try {
    return await enqueueItickFetch(clean);
  } catch (err) {
    console.warn(`[iTick] Cold fetch failed for ${clean}:`, err);

    // If in dev and no key, serve verified sample
    if (process.env.NODE_ENV !== "production") {
      const sampleCandles = getDevSampleCandles(clean);
      const sampleEnvelope: NgxHistoryEnvelope = {
        symbol: clean,
        candles: sampleCandles,
        rawBarsCount: sampleCandles.length,
        fetched_at: Date.now(),
        refresh_after: Date.now() + REFRESH_INTERVAL_MS,
        lastUpdatedStr: "20 Nov 2026",
        isMock: true,
      };
      state.cache.set(clean, sampleEnvelope);
      return sampleEnvelope;
    }

    // In production, never return fake data or leak raw provider errors
    return null;
  }
}

/**
 * Slices candles for a given range according to the Step-Series rule:
 * - For any date, use the LAST KNOWN CLOSE ON OR BEFORE that date, never the next bar.
 * - 1M: 30 days
 * - 6M: 180 days
 * - 1Y: 365 days
 * - 2Y: all available history (~730 days)
 */
export function sliceNgxCandles(
  candles: CandleDataPoint[],
  range: TimeRange
): CandleDataPoint[] {
  if (!candles || candles.length === 0) return [];
  if (range === "2Y") return candles;

  const latestBar = candles[candles.length - 1];
  const latestTimeSec = typeof latestBar.time === "number"
    ? latestBar.time
    : Math.floor(new Date(latestBar.time).getTime() / 1000);

  let days = 30;
  if (range === "6M") days = 180;
  else if (range === "1Y") days = 365;
  else if (range === "1M") days = 30;

  const targetStartSec = latestTimeSec - days * 86_400;

  // Step-series rule: find last known close ON OR BEFORE targetStartSec
  let priorBar: CandleDataPoint | null = null;
  const subsequentBars: CandleDataPoint[] = [];

  for (const c of candles) {
    const t = typeof c.time === "number" ? c.time : Math.floor(new Date(c.time).getTime() / 1000);
    if (t <= targetStartSec) {
      priorBar = c;
    } else {
      subsequentBars.push(c);
    }
  }

  if (priorBar) {
    // Include the prior bar so the range starts accurately from the last known close
    return [priorBar, ...subsequentBars];
  }

  return subsequentBars.length > 0 ? subsequentBars : candles;
}

/**
 * Returns candle data for a Nigerian stock formatted as HistoricalCandlesResponse.
 * Used by /api/candles and page.tsx for NGX stocks.
 * NEVER calls Twelve Data.
 */
export async function getNgxCandlesForRange(
  symbol: string,
  range: TimeRange = "1M"
): Promise<HistoricalCandlesResponse> {
  const envelope = await getNgxHistory(symbol);

  if (!envelope || envelope.candles.length === 0) {
    return {
      symbol: symbol.toUpperCase(),
      range,
      market: "NG",
      candles: [],
      isAvailable: false,
      notes: "Prices come from the free data plan. Days without a price change may be missing.",
      lastUpdated: undefined,
      errorMessage: "Loading Nigerian price history, this can take a minute",
    };
  }

  const sliced = sliceNgxCandles(envelope.candles, range);

  return {
    symbol: symbol.toUpperCase(),
    range,
    market: "NG",
    candles: sliced,
    isAvailable: true,
    lastUpdated: envelope.lastUpdatedStr,
    notes: "Prices come from the free data plan. Days without a price change may be missing.",
    isMock: envelope.isMock,
  };
}
