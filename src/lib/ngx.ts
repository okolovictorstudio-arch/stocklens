/**
 * Nigerian Exchange (NGX) provider powered by NGN Market free API.
 *
 * Rules:
 * - The entire market is ~151 companies. One call with limit=200&page=1 returns everything.
 * - Cached under key "ngx:companies" in api_cache for ~20 minutes during trading hours
 *   (Mon-Fri 09:00-16:00 WAT) and until the next market open outside them.
 * - Serves search, quotes, At-a-glance, dashboard, and home chips from this single cached list.
 * - Rate limiting: tracks meta.calls_used in rate_limits. If > 80% of 3,000 calls (2,400) used,
 *   pauses refresh and serves cached data with a plain-language note.
 * - Never calls API once per stock.
 * - Always falls back to stale cached data if provider fails.
 */

import { withCache } from "@/lib/cache";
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
}

// In-memory stale fallback if Supabase is unavailable
let lastKnownGoodCompanies: NgxCacheEnvelope | null = null;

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
 * Calculates cache TTL in seconds for NGN Market list:
 * - ~20 minutes (1200s) during Nigerian trading hours (Mon-Fri 09:00-16:00 WAT).
 * - Until next market open (09:00 WAT) when the market is closed.
 */
export function getNgxCacheTTLSeconds(): number {
  const wat = getWATDate();
  if (wat.isTradingHours) {
    return 1200; // 20 minutes
  }

  // Calculate seconds until next 09:00 WAT
  const now = new Date();
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
  const watMs = utcMs + 3600000;
  const watDate = new Date(watMs);

  const targetDate = new Date(watDate);
  targetDate.setUTCHours(9, 0, 0, 0);

  if (wat.day === 0) {
    // Sunday: next open is Monday (+1 day)
    targetDate.setUTCDate(targetDate.getUTCDate() + 1);
  } else if (wat.day === 6) {
    // Saturday: next open is Monday (+2 days)
    targetDate.setUTCDate(targetDate.getUTCDate() + 2);
  } else if (wat.day === 5 && wat.timeInMinutes >= 960) {
    // Friday after 16:00: next open is Monday (+3 days)
    targetDate.setUTCDate(targetDate.getUTCDate() + 3);
  } else if (wat.timeInMinutes >= 960) {
    // Mon-Thu after 16:00: next open is tomorrow (+1 day)
    targetDate.setUTCDate(targetDate.getUTCDate() + 1);
  }
  // Otherwise it's Mon-Fri before 09:00, targetDate is today at 09:00

  const diffMs = targetDate.getTime() - watDate.getTime();
  const diffSec = Math.floor(diffMs / 1000);
  // Ensure minimum 20 minutes, maximum 72 hours
  return Math.max(1200, Math.min(259200, diffSec));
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

/**
 * Fetches the entire Nigerian market (all 151 companies) via a single API call
 * and caches it as `ngx:companies`.
 *
 * Implements:
 * - Single call with limit=200&page=1
 * - Follows pagination if has_next is true
 * - Rate limit protection: pauses refresh if >80% quota used
 * - Stale data fallback on provider failure
 */
export async function getNgxCompanies(): Promise<NgxCacheEnvelope> {
  const cacheKey = "ngx:companies";
  const ttl = getNgxCacheTTLSeconds();

  return withCache(cacheKey, ttl, async () => {
    // 1. Check if quota refresh is paused (> 80% used)
    const { isPaused } = await checkNgnQuotaPaused();
    if (isPaused && lastKnownGoodCompanies) {
      return {
        ...lastKnownGoodCompanies,
        isPaused: true,
        pauseMessage: "Data refresh is paused to protect free limits",
      };
    }

    const apiKey = getNgnMarketApiKey();
    if (!apiKey) {
      if (process.env.NODE_ENV === "production") {
        return {
          companies: [],
          cachedAt: Date.now(),
          callsUsed: 0,
          callsRemaining: 0,
          isPaused: false,
          pauseMessage: "Nigerian market service is currently unavailable.",
        };
      }
      // In dev or tests without a key, serve verified sample data
      const sampleEnvelope: NgxCacheEnvelope = {
        companies: REAL_VERIFIED_SAMPLE,
        cachedAt: Date.now(),
        callsUsed: 1,
        callsRemaining: 2999,
        isPaused: false,
      };
      lastKnownGoodCompanies = sampleEnvelope;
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
          timeoutMs: 3000,
        });

        if (!res.ok) {
          throw new Error(`NGN Market HTTP ${res.status}: ${res.statusText}`);
        }

        const json = (await res.json()) as NgnMarketResponse;
        if (!json.success || !json.data?.data) {
          throw new Error("Invalid NGN Market response structure");
        }

        allCompanies.push(...json.data.data);
        if (json.meta) {
          metaInfo = json.meta;
        }

        hasNext = Boolean(json.data.pagination?.has_next);
        page += 1;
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

      lastKnownGoodCompanies = envelope;
      return envelope;
    } catch (err) {
      console.warn("[NGN Market] Fetch failed, serving stale cache or sample:", err);
      if (lastKnownGoodCompanies) {
        return lastKnownGoodCompanies;
      }
      if (process.env.NODE_ENV === "production") {
        return {
          companies: [],
          cachedAt: Date.now(),
          callsUsed: 0,
          callsRemaining: 0,
          isPaused: false,
          pauseMessage: "Nigerian market data is currently unavailable. Please try again shortly.",
        };
      }
      return {
        companies: REAL_VERIFIED_SAMPLE,
        cachedAt: Date.now(),
        callsUsed: 1,
        callsRemaining: 2999,
        isPaused: false,
      };
    }
  });
}

/**
 * Retrieves a single NGX company from the cached list.
 */
export async function getNgxCompany(symbol: string): Promise<NgnCompany | null> {
  const clean = symbol.trim().toUpperCase();
  const { companies } = await getNgxCompanies();
  return companies.find((c) => c.symbol.toUpperCase() === clean) || null;
}

/**
 * Checks if a ticker symbol belongs to the Nigerian Exchange (NGX).
 */
export async function isNgxSymbol(symbol: string): Promise<boolean> {
  const clean = symbol.trim().toUpperCase();
  const { companies } = await getNgxCompanies();
  return companies.some((c) => c.symbol.toUpperCase() === clean);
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
 * Transforms an NGN Market company into the standard StockQuote.
 */
export async function getNgxQuote(symbol: string): Promise<StockQuote | null> {
  const c = await getNgxCompany(symbol);
  if (!c) return null;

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
 * Transforms an NGN Market company into the standard StockProfile.
 */
export async function getNgxProfile(symbol: string): Promise<StockProfile | null> {
  const c = await getNgxCompany(symbol);
  if (!c) return null;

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
 * Extracts available metrics for an NGX company.
 * Note: P/E, EPS, dividend yield, beta, ROE are NOT available on the free plan and are null.
 */
export async function getNgxFundamentals(symbol: string): Promise<StockFundamentals> {
  const c = await getNgxCompany(symbol);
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
