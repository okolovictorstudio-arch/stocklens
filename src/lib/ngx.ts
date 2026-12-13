/**
 * Nigerian Exchange (NGX) provider powered by NGN Market free API.
 *
 * Rules:
 * - The entire market is ~151 companies. One call with limit=200&page=1 returns everything.
 * - Cached under key "ngx:companies" in api_cache for 10 minutes, with the last good copy
 *   retained under "ngx:companies:last_good" in api_cache for 7 days.
 * - Serves search, quotes, At-a-glance, dashboard, and home chips from this single cached list.
 * - Rate limiting: tracks meta.calls_used in rate_limits. If > 80% of 3,000 calls (2,400) used,
 *   pauses refresh and serves cached data with a plain-language note.
 * - Never calls API once per stock.
 * - Always falls back to the 7-day last good cached copy if a refresh fails, and never overwrites
 *   cached data with an empty or failed result.
 */

import { getSupabaseAdmin } from "@/lib/supabase";
import { getNgnMarketApiKey } from "@/lib/env";
import { fetchWithCircuitBreaker } from "@/lib/circuit-breaker";
import type {
  StockQuote,
  StockProfile,
  SearchResultItem,
  StockFundamentals,
  MarketStatus,
} from "@/types/stock";

/**
 * Converts a string to Sentence case (e.g. "INDUSTRIAL GOODS" -> "Industrial goods").
 */
export function toSentenceCase(str?: string | null): string {
  if (!str) return "";
  const trimmed = str.trim();
  if (!trimmed) return "";
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1).toLowerCase();
}

export interface NgnCompany {
  id: number;
  symbol: string;
  name: string;
  logo_url?: string;
  sector?: string;
  sub_sector?: string;
  market_classification?: string;
  shares_outstanding?: number;
  price: number;
  prev_close: number;
  day_high?: number | null;
  day_low?: number | null;
  volume?: number;
  market_cap?: number;
  price_change: number;
  price_change_percent: number;
  change_7d_percent?: number;
  change_52w_percent?: number;
  change_1m_percent?: number;
  change_ytd_percent?: number;
  high_52wk?: number | null;
  low_52wk?: number | null;
  last_updated?: string;
}

interface NgnMarketResponse {
  success: boolean;
  data: {
    data: NgnCompany[];
    pagination: {
      page: number;
      limit: number;
      total: number;
      pages: number;
      has_next: boolean;
      has_prev: boolean;
    };
  };
  meta: {
    plan: string;
    calls_used: number;
    calls_remaining: number;
    reset_at: string;
  };
}

export interface NgxCacheEnvelope {
  companies: NgnCompany[];
  cachedAt: number;
  callsUsed: number;
  callsRemaining: number;
  isPaused: boolean;
  pauseMessage?: string;
  lastErrorReason?: string;
}

const NGX_LIST_CACHE_KEY = "ngx:companies";
const NGX_LAST_GOOD_CACHE_KEY = "ngx:companies:last_good";
const NGX_CACHE_TTL_SECONDS = 10 * 60; // 10 minutes
const NGX_LAST_GOOD_TTL_SECONDS = 7 * 86_400; // 7 days
const NGX_TIMEOUT_MS = 10_000; // 10 seconds

interface CachedNgxEntry {
  envelope: NgxCacheEnvelope;
  expiresAt: number;
}

interface GlobalNgxState {
  freshCache: CachedNgxEntry | null;
  lastGoodCache: CachedNgxEntry | null;
  inFlightRefresh: Promise<NgxCacheEnvelope> | null;
}

const gNgx = globalThis as unknown as { __stocklensNgxState?: GlobalNgxState };
if (!gNgx.__stocklensNgxState) {
  gNgx.__stocklensNgxState = {
    freshCache: null,
    lastGoodCache: null,
    inFlightRefresh: null,
  };
}
const ngxState = gNgx.__stocklensNgxState;

function isValidGoodEnvelope(val: unknown): val is NgxCacheEnvelope {
  if (!val || typeof val !== "object") return false;
  const env = val as Partial<NgxCacheEnvelope>;
  return Array.isArray(env.companies) && env.companies.length > 0;
}

function formatNgxFailureReason(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "unknown_error");
  if (/^HTTP \d{3}$/.test(raw.trim())) {
    return raw.trim();
  }
  if (/circuit is currently open/i.test(raw)) {
    return "circuit_open";
  }
  if (
    (err instanceof Error && err.name === "AbortError") ||
    /timeout|timed out/i.test(raw)
  ) {
    const msMatch = raw.match(/(\d+)\s*ms/i);
    return msMatch ? `timeout (${msMatch[1]}ms)` : `timeout (${NGX_TIMEOUT_MS}ms)`;
  }
  if (raw === "invalid_response" || raw === "empty_list" || raw === "missing_api_key") {
    return raw;
  }

  const cause =
    err instanceof Error && "cause" in err && err.cause && typeof err.cause === "object"
      ? (err.cause as { code?: unknown })
      : null;
  if (cause && typeof cause.code === "string" && cause.code.trim()) {
    return `network_error (${cause.code.trim()})`;
  }

  return raw
    .replace(/\s+/g, " ")
    .replace(/\?[^\s"']+/g, "")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\b(token|apikey|api_key|key|authorization)\s*[:=]\s*\S+/gi, "$1=[redacted]")
    .trim()
    .slice(0, 120) || "unknown_error";
}

async function readNgxCacheRow(key: string): Promise<CachedNgxEntry | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return null;

  try {
    const nowIso = new Date().toISOString();
    const { data, error } = await supabase
      .from("api_cache")
      .select("value, expires_at")
      .eq("key", key)
      .gt("expires_at", nowIso)
      .maybeSingle();

    if (error || !data || !isValidGoodEnvelope(data.value)) {
      return null;
    }

    const expiresAt = new Date(data.expires_at).getTime();
    if (isNaN(expiresAt) || expiresAt <= Date.now()) {
      return null;
    }

    return {
      envelope: data.value,
      expiresAt,
    };
  } catch {
    return null;
  }
}

async function readLastGoodNgxCompanies(): Promise<NgxCacheEnvelope | null> {
  const now = Date.now();
  if (
    ngxState.lastGoodCache &&
    ngxState.lastGoodCache.expiresAt > now &&
    isValidGoodEnvelope(ngxState.lastGoodCache.envelope)
  ) {
    return ngxState.lastGoodCache.envelope;
  }

  const dbLastGood = await readNgxCacheRow(NGX_LAST_GOOD_CACHE_KEY);
  if (dbLastGood) {
    ngxState.lastGoodCache = dbLastGood;
    return dbLastGood.envelope;
  }

  return null;
}

async function writeNgxCache(envelope: NgxCacheEnvelope): Promise<void> {
  if (!isValidGoodEnvelope(envelope)) {
    return;
  }

  const now = Date.now();
  const freshExpiresAt = now + NGX_CACHE_TTL_SECONDS * 1000;
  const lastGoodExpiresAt = now + NGX_LAST_GOOD_TTL_SECONDS * 1000;

  ngxState.freshCache = { envelope, expiresAt: freshExpiresAt };
  ngxState.lastGoodCache = { envelope, expiresAt: lastGoodExpiresAt };

  const supabase = getSupabaseAdmin();
  if (!supabase) return;

  try {
    await supabase.from("api_cache").upsert([
      {
        key: NGX_LIST_CACHE_KEY,
        value: envelope,
        expires_at: new Date(freshExpiresAt).toISOString(),
      },
      {
        key: NGX_LAST_GOOD_CACHE_KEY,
        value: envelope,
        expires_at: new Date(lastGoodExpiresAt).toISOString(),
      },
    ]);
  } catch (err) {
    console.warn(`[NGN Market] Failed writing api_cache (${formatNgxFailureReason(err)}).`);
  }
}

// Verified real sample companies for offline / test safety without live API calls
const REAL_VERIFIED_SAMPLE: NgnCompany[] = [
  {
    id: 33,
    symbol: "DANGCEM",
    name: "DANGOTE CEMENT PLC",
    logo_url: "https://cdn.jsdelivr.net/gh/ngnmarket/ngx-logos/dist/png/DANGCEM.png",
    sector: "Industrial goods",
    sub_sector: "Building materials",
    market_classification: "Premium Board",
    shares_outstanding: 16873559251,
    price: 1323,
    prev_close: 1323,
    day_high: null,
    day_low: null,
    volume: 1234341,
    market_cap: 22323718889073,
    price_change: 0,
    price_change_percent: 0,
    change_7d_percent: -10.0,
    change_52w_percent: 147.5,
    change_1m_percent: 31.3,
    change_ytd_percent: 117.2,
    high_52wk: 1490,
    low_52wk: 588,
    last_updated: "2026-11-20T16:00:06.000Z",
  },
  {
    id: 92,
    symbol: "MTNN",
    name: "MTN NIGERIA COMMUNICATIONS PLC",
    logo_url: "https://cdn.jsdelivr.net/gh/ngnmarket/ngx-logos/dist/png/MTNN.png",
    sector: "ICT",
    sub_sector: "Telecommunications Services",
    market_classification: "Premium Board",
    shares_outstanding: 20743621430,
    price: 260,
    prev_close: 260,
    day_high: 265,
    day_low: 258,
    volume: 3820491,
    market_cap: 5393341571800,
    price_change: 0,
    price_change_percent: 0,
    change_7d_percent: 1.56,
    change_52w_percent: 12.4,
    change_1m_percent: -3.7,
    change_ytd_percent: 8.33,
    high_52wk: 310,
    low_52wk: 180,
    last_updated: "2026-11-20T16:00:06.000Z",
  },
  {
    id: 140,
    symbol: "ZENITHBANK",
    name: "ZENITH BANK PLC",
    logo_url: "https://cdn.jsdelivr.net/gh/ngnmarket/ngx-logos/dist/png/ZENITHBANK.png",
    sector: "FINANCIAL SERVICES",
    sub_sector: "Banking",
    market_classification: "Premium Board",
    shares_outstanding: 31396493786,
    price: 43.5,
    prev_close: 42.8,
    day_high: 44.0,
    day_low: 42.5,
    volume: 18402910,
    market_cap: 1365747479691,
    price_change: 0.7,
    price_change_percent: 1.64,
    change_7d_percent: 2.35,
    change_52w_percent: 32.5,
    change_1m_percent: 4.8,
    change_ytd_percent: 18.2,
    high_52wk: 48.0,
    low_52wk: 31.0,
    last_updated: "2026-11-20T16:00:06.000Z",
  },
  {
    id: 55,
    symbol: "GTCO",
    name: "GUARANTY TRUST HOLDING COMPANY PLC",
    logo_url: "https://cdn.jsdelivr.net/gh/ngnmarket/ngx-logos/dist/png/GTCO.png",
    sector: "FINANCIAL SERVICES",
    sub_sector: "Banking",
    market_classification: "Premium Board",
    shares_outstanding: 29431179224,
    price: 52.0,
    prev_close: 51.5,
    day_high: 52.5,
    day_low: 51.0,
    volume: 12401920,
    market_cap: 1530421319648,
    price_change: 0.5,
    price_change_percent: 0.97,
    change_7d_percent: 1.96,
    change_52w_percent: 41.3,
    change_1m_percent: 5.05,
    change_ytd_percent: 24.1,
    high_52wk: 55.5,
    low_52wk: 35.0,
    last_updated: "2026-11-20T16:00:06.000Z",
  },
  {
    id: 8,
    symbol: "AIRTELAFRI",
    name: "AIRTEL AFRICA PLC",
    logo_url: "https://cdn.jsdelivr.net/gh/ngnmarket/ngx-logos/dist/png/AIRTELAFRI.png",
    sector: "ICT",
    sub_sector: "Telecommunications Services",
    market_classification: "Premium Board",
    shares_outstanding: 3758151504,
    price: 2150,
    prev_close: 2150,
    day_high: null,
    day_low: null,
    volume: 482910,
    market_cap: 8080025733600,
    price_change: 0,
    price_change_percent: 0,
    change_7d_percent: 0,
    change_52w_percent: 18.1,
    change_1m_percent: 0,
    change_ytd_percent: 15.2,
    high_52wk: 2400,
    low_52wk: 1700,
    last_updated: "2026-11-20T16:00:06.000Z",
  },
  {
    id: 22,
    symbol: "BUACEMENT",
    name: "BUA CEMENT PLC",
    logo_url: "https://cdn.jsdelivr.net/gh/ngnmarket/ngx-logos/dist/png/BUACEMENT.png",
    sector: "INDUSTRIAL GOODS",
    sub_sector: "Building Materials",
    market_classification: "Main Board",
    shares_outstanding: 33864354060,
    price: 110,
    prev_close: 110,
    day_high: 112,
    day_low: 109,
    volume: 1520194,
    market_cap: 3725078946600,
    price_change: 0,
    price_change_percent: 0,
    change_7d_percent: -1.78,
    change_52w_percent: 22.2,
    change_1m_percent: 2.8,
    change_ytd_percent: 14.5,
    high_52wk: 145,
    low_52wk: 85,
    last_updated: "2026-11-20T16:00:06.000Z",
  },
  {
    id: 118,
    symbol: "SEPLAT",
    name: "SEPLAT ENERGY PLC",
    logo_url: "https://cdn.jsdelivr.net/gh/ngnmarket/ngx-logos/dist/png/SEPLAT.png",
    sector: "OIL AND GAS",
    sub_sector: "Exploration and Production",
    market_classification: "Premium Board",
    shares_outstanding: 588444561,
    price: 5700,
    prev_close: 5700,
    day_high: null,
    day_low: null,
    volume: 240182,
    market_cap: 3354133997700,
    price_change: 0,
    price_change_percent: 0,
    change_7d_percent: 3.64,
    change_52w_percent: 115.3,
    change_1m_percent: 12.1,
    change_ytd_percent: 98.4,
    high_52wk: 6100,
    low_52wk: 2300,
    last_updated: "2026-11-20T16:00:06.000Z",
  },
  {
    id: 3,
    symbol: "ACCESSCORP",
    name: "ACCESS HOLDINGS PLC",
    logo_url: "https://cdn.jsdelivr.net/gh/ngnmarket/ngx-logos/dist/png/ACCESSCORP.png",
    sector: "FINANCIAL SERVICES",
    sub_sector: "Banking",
    market_classification: "Premium Board",
    shares_outstanding: 35545225622,
    price: 24.5,
    prev_close: 24.1,
    day_high: 24.8,
    day_low: 24.0,
    volume: 24102940,
    market_cap: 870858027739,
    price_change: 0.4,
    price_change_percent: 1.66,
    change_7d_percent: 4.25,
    change_52w_percent: 38.4,
    change_1m_percent: 8.89,
    change_ytd_percent: 21.0,
    high_52wk: 30.5,
    low_52wk: 16.5,
    last_updated: "2026-11-20T16:00:06.000Z",
  },
];

/**
 * Returns current date/time info in West Africa Time (WAT, UTC+1).
 * WAT has no Daylight Saving Time, so it is strictly UTC+1 year-round.
 */
export function getWATDate(now = new Date()): {
  day: number; // 0 Sunday, 1 Monday, ..., 6 Saturday
  hours: number;
  minutes: number;
  timeInMinutes: number;
  dateStr: string;
  isTradingHours: boolean;
  marketStatus: MarketStatus;
} {
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
  const watMs = utcMs + 3600000; // +1 hour
  const watDate = new Date(watMs);

  const day = watDate.getUTCDay();
  const hours = watDate.getUTCHours();
  const minutes = watDate.getUTCMinutes();
  const timeInMinutes = hours * 60 + minutes;

  // NGX trading hours: Monday to Friday, 09:00 to 16:00 WAT (540 to 960 minutes)
  const isWeekday = day >= 1 && day <= 5;
  const isTradingHours = isWeekday && timeInMinutes >= 540 && timeInMinutes < 960;
  const marketStatus: MarketStatus = isTradingHours ? "open" : "closed";

  const y = watDate.getUTCFullYear();
  const m = String(watDate.getUTCMonth() + 1).padStart(2, "0");
  const d = String(watDate.getUTCDate()).padStart(2, "0");
  const dateStr = `${y}-${m}-${d}`;

  return {
    day,
    hours,
    minutes,
    timeInMinutes,
    dateStr,
    isTradingHours,
    marketStatus,
  };
}

/**
 * Returns the NGN Market list cache TTL in seconds (10 minutes).
 */
export function getNgxCacheTTLSeconds(): number {
  return NGX_CACHE_TTL_SECONDS;
}

/**
 * Checks monthly NGN Market quota in rate_limits.
 * Returns true if refresh is paused (> 80% of 3,000 used).
 */
async function checkNgnQuotaPaused(): Promise<{ isPaused: boolean; callsUsed: number }> {
  const supabase = getSupabaseAdmin();
  const now = new Date();
  const currentMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const rateLimitKey = `rl:ngnmarket:${currentMonth}`;

  if (!supabase) {
    return { isPaused: false, callsUsed: 0 };
  }

  try {
    const { data } = await supabase
      .from("rate_limits")
      .select("count")
      .eq("key", rateLimitKey)
      .maybeSingle();

    const used = data?.count ?? 0;
    // 80% of 3,000 is 2,400 calls
    return {
      isPaused: used >= 2400,
      callsUsed: used,
    };
  } catch {
    return { isPaused: false, callsUsed: 0 };
  }
}

/**
 * Updates monthly NGN Market calls_used counter in rate_limits.
 */
async function recordNgnCallsUsed(callsUsed: number): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase || callsUsed <= 0) return;

  const now = new Date();
  const currentMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const rateLimitKey = `rl:ngnmarket:${currentMonth}`;

  try {
    await supabase.from("rate_limits").upsert({
      key: rateLimitKey,
      count: callsUsed,
      window_start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString(),
    });
  } catch (err) {
    console.warn("[NGN Market] Error updating rate_limits counter:", err);
  }
}

async function refreshNgxCompanies(): Promise<NgxCacheEnvelope> {
  // 1. Check if quota refresh is paused (> 80% used)
  const { isPaused } = await checkNgnQuotaPaused();
  if (isPaused) {
    const lastGood = await readLastGoodNgxCompanies();
    if (lastGood) {
      return {
        ...lastGood,
        isPaused: true,
        pauseMessage: "Data refresh is paused to protect free limits",
      };
    }
  }

  const apiKey = getNgnMarketApiKey();
  if (!apiKey) {
    if (process.env.NODE_ENV === "production") {
      const reason = "missing_api_key";
      const lastGood = await readLastGoodNgxCompanies();
      if (lastGood) {
        console.warn(`[NGN Market] List refresh failed (${reason}); serving last good copy.`);
        return lastGood;
      }
      console.warn(`[NGN Market] List fetch failed (${reason}); no cached copy available.`);
      return {
        companies: [],
        cachedAt: Date.now(),
        callsUsed: 0,
        callsRemaining: 0,
        isPaused: false,
        pauseMessage: "Nigerian market service is currently unavailable.",
        lastErrorReason: reason,
      };
    }
    // In dev or tests without a key, serve verified sample data (in-memory only)
    const sampleEnvelope: NgxCacheEnvelope = {
      companies: REAL_VERIFIED_SAMPLE,
      cachedAt: Date.now(),
      callsUsed: 1,
      callsRemaining: 2999,
      isPaused: false,
    };
    ngxState.freshCache = {
      envelope: sampleEnvelope,
      expiresAt: Date.now() + NGX_CACHE_TTL_SECONDS * 1000,
    };
    return sampleEnvelope;
  }

  try {
    const allCompanies: NgnCompany[] = [];
    let page = 1;
    let hasNext = true;
    let metaInfo = { calls_used: 1, calls_remaining: 2999 };

    // Fetch pages (normally just 1 page since limit=200 covers all 151 companies)
    while (hasNext && page <= 5) {
      const url = `https://api.ngnmarket.com/v1/companies?limit=200&page=${page}`;
      const res = await fetchWithCircuitBreaker(url, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
        },
        timeoutMs: NGX_TIMEOUT_MS,
      });

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const json = (await res.json()) as NgnMarketResponse;
      if (!json.success || !Array.isArray(json.data?.data)) {
        throw new Error("invalid_response");
      }

      allCompanies.push(...json.data.data);
      if (json.meta) {
        metaInfo = json.meta;
      }

      hasNext = Boolean(json.data.pagination?.has_next);
      page += 1;
    }

    if (allCompanies.length === 0) {
      throw new Error("empty_list");
    }

    // Record monthly calls in rate_limits
    await recordNgnCallsUsed(metaInfo.calls_used);

    const isQuotaPaused = metaInfo.calls_used >= 2400;
    const envelope: NgxCacheEnvelope = {
      companies: allCompanies,
      cachedAt: Date.now(),
      callsUsed: metaInfo.calls_used,
      callsRemaining: metaInfo.calls_remaining,
      isPaused: isQuotaPaused,
      pauseMessage: isQuotaPaused ? "Data refresh is paused to protect free limits" : undefined,
    };

    await writeNgxCache(envelope);
    return envelope;
  } catch (err) {
    const reason = formatNgxFailureReason(err);
    const lastGood = await readLastGoodNgxCompanies();

    if (lastGood) {
      console.warn(`[NGN Market] List refresh failed (${reason}); serving last good copy.`);
      return lastGood;
    }

    console.warn(`[NGN Market] List fetch failed (${reason}); no cached copy available.`);

    if (process.env.NODE_ENV === "production") {
      return {
        companies: [],
        cachedAt: Date.now(),
        callsUsed: 0,
        callsRemaining: 0,
        isPaused: false,
        pauseMessage: "Nigerian market data is currently unavailable. Please try again shortly.",
        lastErrorReason: reason,
      };
    }

    return {
      companies: REAL_VERIFIED_SAMPLE,
      cachedAt: Date.now(),
      callsUsed: 1,
      callsRemaining: 2999,
      isPaused: false,
      lastErrorReason: reason,
    };
  }
}

/**
 * Fetches the entire Nigerian market (all ~151 companies) via a single API call.
 *
 * Caching rules:
 * - Fresh list cached in memory and Supabase api_cache ("ngx:companies") for 10 minutes.
 * - Last good copy retained in memory and Supabase api_cache ("ngx:companies:last_good") for 7 days.
 * - If a refresh fails or returns empty, serves the 7-day last good copy and NEVER overwrites
 *   cached data with an empty or failed result.
 */
export async function getNgxCompanies(): Promise<NgxCacheEnvelope> {
  const now = Date.now();

  // 1. Check in-memory 10-minute fresh cache
  if (
    ngxState.freshCache &&
    ngxState.freshCache.expiresAt > now &&
    isValidGoodEnvelope(ngxState.freshCache.envelope)
  ) {
    return ngxState.freshCache.envelope;
  }

  // 2. Check Supabase api_cache 10-minute fresh cache
  const dbFresh = await readNgxCacheRow(NGX_LIST_CACHE_KEY);
  if (dbFresh) {
    ngxState.freshCache = dbFresh;
    const lastGoodExpiry = Math.max(
      dbFresh.expiresAt,
      (dbFresh.envelope.cachedAt || now) + NGX_LAST_GOOD_TTL_SECONDS * 1000
    );
    ngxState.lastGoodCache = {
      envelope: dbFresh.envelope,
      expiresAt: lastGoodExpiry,
    };
    return dbFresh.envelope;
  }

  // 3. Coalesce concurrent refreshes so parallel callers share one network request
  if (ngxState.inFlightRefresh) {
    return ngxState.inFlightRefresh;
  }

  const refreshPromise = refreshNgxCompanies().finally(() => {
    ngxState.inFlightRefresh = null;
  });
  ngxState.inFlightRefresh = refreshPromise;
  return refreshPromise;
}

export interface NgxCompanyLookupResult {
  company: NgnCompany | null;
  totalCompanies: number;
  failureReason?: string;
}

/**
 * Looks up a single NGX company along with list status and any failure reason
 * in one cached list read (avoids redundant refreshes).
 */
export async function lookupNgxCompany(symbol: string): Promise<NgxCompanyLookupResult> {
  const clean = symbol.trim().toUpperCase();
  const envelope = await getNgxCompanies();
  const company = envelope.companies.find((c) => c.symbol.toUpperCase() === clean) || null;
  return {
    company,
    totalCompanies: envelope.companies.length,
    failureReason: envelope.lastErrorReason,
  };
}

/**
 * Retrieves a single NGX company from the cached list.
 */
export async function getNgxCompany(symbol: string): Promise<NgnCompany | null> {
  const { company } = await lookupNgxCompany(symbol);
  return company;
}

/**
 * Checks if a ticker symbol belongs to the Nigerian Exchange (NGX).
 */
export async function isNgxSymbol(symbol: string): Promise<boolean> {
  const { company } = await lookupNgxCompany(symbol);
  return company !== null;
}

/**
 * Searches Nigerian companies locally from the single cached list.
 * Merged into search results with `market: "NG"`.
 */
export async function searchNgxCompanies(query: string): Promise<SearchResultItem[]> {
  const cleanQuery = query.trim().toUpperCase();
  if (!cleanQuery) return [];

  const { companies } = await getNgxCompanies();
  const matches = companies.filter(
    (c) =>
      c.symbol.toUpperCase().includes(cleanQuery) ||
      c.name.toUpperCase().includes(cleanQuery)
  );

  return matches.slice(0, 8).map((c) => ({
    symbol: c.symbol,
    displaySymbol: c.symbol,
    description: c.name,
    type: "NGX Common Stock",
    market: "NG",
  }));
}

/**
 * Builds a StockQuote from an NgnCompany entry.
 */
export function buildNgxQuote(c: NgnCompany): StockQuote {
  const wat = getWATDate();

  return {
    symbol: c.symbol,
    market: "NG",
    currentPrice: c.price,
    change: c.price_change,
    percentChange: c.price_change_percent,
    highPriceOfDay: c.day_high ?? c.price,
    lowPriceOfDay: c.day_low ?? c.price,
    openPriceOfDay: c.prev_close ?? c.price,
    previousClosePrice: c.prev_close,
    timestamp: c.last_updated ? Math.floor(new Date(c.last_updated).getTime() / 1000) : Math.floor(Date.now() / 1000),
    marketStatus: wat.marketStatus,
    lastUpdated: c.last_updated,
    isMock: false,
  };
}

/**
 * Transforms an NGN Market company into the standard StockQuote.
 */
export async function getNgxQuote(symbol: string): Promise<StockQuote | null> {
  const clean = symbol.trim().toUpperCase();
  const { company, totalCompanies, failureReason } = await lookupNgxCompany(clean);
  if (!company) {
    const reason = failureReason || (totalCompanies === 0 ? "empty_list" : "symbol_not_found");
    console.warn(`[NGN Market] Quote failed for ${clean}: ${reason}`);
    return null;
  }

  return buildNgxQuote(company);
}

/**
 * Builds a StockProfile from an NgnCompany entry.
 */
export function buildNgxProfile(c: NgnCompany): StockProfile {
  return {
    symbol: c.symbol,
    name: c.name,
    country: "NG",
    currency: "NGN",
    exchange: "NGX",
    market: "NG",
    marketCapitalization: c.market_cap ?? 0,
    shareOutstanding: c.shares_outstanding,
    logo: c.logo_url,
    sector: toSentenceCase(c.sector),
    subSector: toSentenceCase(c.sub_sector),
    marketClassification: c.market_classification,
    finnhubIndustry: toSentenceCase(c.sector) || "Nigerian Equities",
    isMock: false,
  };
}

/**
 * Transforms an NGN Market company into the standard StockProfile.
 */
export async function getNgxProfile(symbol: string): Promise<StockProfile | null> {
  const c = await getNgxCompany(symbol);
  if (!c) return null;

  return buildNgxProfile(c);
}

/**
 * Builds StockFundamentals from an NgnCompany entry (or unavailable placeholder).
 */
export function buildNgxFundamentals(symbol: string, c: NgnCompany | null): StockFundamentals {
  if (!c) {
    return {
      symbol: symbol.toUpperCase(),
      market: "NG",
      marketCap: null,
      peRatio: null,
      eps: null,
      week52High: null,
      week52Low: null,
      dividendYield: null,
      beta: null,
      roe: null,
      change1mPercent: null,
      changeYtdPercent: null,
      change52wPercent: null,
      isAvailable: false,
    };
  }

  return {
    symbol: c.symbol,
    market: "NG",
    marketCap: c.market_cap ?? null,
    peRatio: null, // Not available on free tier
    eps: null, // Not available on free tier
    week52High: c.high_52wk ?? null,
    week52Low: c.low_52wk ?? null,
    dividendYield: null, // Not available on free tier
    beta: null, // Not available on free tier
    roe: null, // Not available on free tier
    avgVolume10D: c.volume ?? null,
    earningsTrend: undefined,
    change1mPercent: c.change_1m_percent ?? null,
    changeYtdPercent: c.change_ytd_percent ?? null,
    change52wPercent: c.change_52w_percent ?? null,
    notes: "P/E, EPS, dividend, beta and ROE data are not available for Nigerian stocks on the free plan.",
    isAvailable: true,
    isMock: false,
  };
}

/**
 * Extracts available metrics for an NGX company.
 * Note: P/E, EPS, dividend yield, beta, ROE are NOT available on the free plan and are null.
 */
export async function getNgxFundamentals(symbol: string): Promise<StockFundamentals> {
  const c = await getNgxCompany(symbol);
  return buildNgxFundamentals(symbol, c);
}

/**
 * Formats a number into Nigerian Naira (₦).
 */
export function formatNaira(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || isNaN(amount)) {
    return "Unavailable";
  }

  // NGX Market Cap Bands:
  // - Giant: above ₦5 trillion (> 5,000,000,000,000)
  // - Large: ₦1 trillion to ₦5 trillion (1,000,000,000,000 to 5,000,000,000,000)
  // - Medium: ₦100 billion to ₦1 trillion (100,000,000,000 to 1,000,000,000,000)
  // - Small: below ₦100 billion (< 100,000,000,000)
  if (amount >= 1_000_000_000_000) {
    return `₦${(amount / 1_000_000_000_000).toFixed(2)} trillion`;
  }
  if (amount >= 1_000_000_000) {
    return `₦${(amount / 1_000_000_000).toFixed(2)} billion`;
  }
  if (amount >= 1_000_000) {
    return `₦${(amount / 1_000_000).toFixed(2)} million`;
  }
  return `₦${amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Formats a date from last_updated ISO string into human-readable WAT format.
 * Example: "2026-11-20T16:00:06.000Z" -> "20 Nov 2026"
 */
export function formatNgxDate(isoStr?: string): string {
  if (!isoStr) return "";
  try {
    const d = new Date(isoStr);
    return d.toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "Africa/Lagos",
    });
  } catch {
    return "";
  }
}

// Re-export iTick historical data provider for NGX
export { getNgxHistory, getNgxCandlesForRange } from "@/lib/itick";
