import { NextRequest, NextResponse } from "next/server";
import { getStockQuote, getStockProfile, getStockFundamentals } from "@/lib/finnhub";
import { getFiveYearDailyCandles } from "@/lib/twelvedata";
import { getNgxCompany, getNgxHistory, isNgxSymbol } from "@/lib/ngx";
import {
  computeAtAGlanceOverview,
  calculate1YearReturn,
  computeNormalizedComparison,
  buildQuickComparison,
  formatMarketCapWords,
  findLastCloseOnOrBefore,
  toSentenceCase,
  type StockCompareMetrics,
  type NormalizedComparisonResult,
} from "@/lib/analytics";
import { generateStockComparisonAI, GeminiAnalysisError } from "@/lib/gemini";
import { withCache, CACHE_TTL } from "@/lib/cache";
import { checkGeminiRateLimit } from "@/lib/rate-limit";
import { cleanCompanyName } from "@/lib/utils";
import type { CandleDataPoint, Market } from "@/types/stock";
import type { NgnCompany } from "@/lib/ngx";

export const maxDuration = 30;

function computeUsRecentChanges(candles: CandleDataPoint[], currentPrice: number) {
  if (!candles || candles.length === 0 || currentPrice <= 0) {
    return { change1m: null, changeYtd: null };
  }
  const now = new Date();
  const d1m = new Date(now);
  d1m.setMonth(d1m.getMonth() - 1);
  const sec1m = Math.floor(d1m.getTime() / 1000);
  const c1m = findLastCloseOnOrBefore(candles, sec1m);
  const change1m = c1m && c1m.close > 0 ? Math.round(((currentPrice - c1m.close) / c1m.close) * 1000) / 10 : null;

  const ytdDate = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
  const secYtd = Math.floor(ytdDate.getTime() / 1000);
  const cYtd = findLastCloseOnOrBefore(candles, secYtd);
  const changeYtd = cYtd && cYtd.close > 0 ? Math.round(((currentPrice - cYtd.close) / cYtd.close) * 1000) / 10 : null;

  return { change1m, changeYtd };
}

function buildUsStockMetrics(
  symbol: string,
  rawName: string,
  quote: Awaited<ReturnType<typeof getStockQuote>>,
  profile: Awaited<ReturnType<typeof getStockProfile>>,
  fundamentals: Awaited<ReturnType<typeof getStockFundamentals>>,
  candles: CandleDataPoint[]
): StockCompareMetrics {
  const currentPrice = quote?.currentPrice || (candles.length > 0 ? candles[candles.length - 1].close : 0);
  const change = quote?.change || 0;
  const percentChange = quote?.percentChange || 0;
  const marketStatus = quote?.marketStatus || "closed";
  const companyName = cleanCompanyName(profile?.name || rawName || symbol);

  const overview = computeAtAGlanceOverview({
    marketCapMillions: fundamentals?.marketCap ?? profile?.marketCapitalization ?? null,
    currentPrice,
    low52: fundamentals?.week52Low ?? null,
    high52: fundamentals?.week52High ?? null,
    candles,
    beta: fundamentals?.beta ?? null,
    dividendYield: fundamentals?.dividendYield ?? null,
    market: "US",
  });

  const return1Y = calculate1YearReturn(candles, currentPrice);
  const capWords = formatMarketCapWords(fundamentals?.marketCap ?? profile?.marketCapitalization ?? null, "US");
  const { change1m, changeYtd } = computeUsRecentChanges(candles, currentPrice);

  return {
    symbol,
    companyName,
    currentPrice,
    change,
    percentChange,
    marketStatus,
    return1Y,
    companySizeWords: `${overview.companySize.label} (${capWords})`,
    dividendLabel: overview.dividend.pays
      ? `${(overview.dividend.yieldPct || 0).toFixed(2)}% cash payout / yr`
      : "No cash dividend (reinvests)",
    dividendYield: overview.dividend.yieldPct,
    upsAndDownsLabel: overview.volatility.label,
    beta: fundamentals?.beta ?? null,
    maxDrawdownPct: overview.volatility.maxDrawdownPct,
    pricePositionLabel: overview.pricePosition.label,
    positionPct: overview.pricePosition.positionPct,
    week52Low: fundamentals?.week52Low ?? null,
    week52High: fundamentals?.week52High ?? null,
    market: "US",
    currency: "USD",
    sector: toSentenceCase(profile?.finnhubIndustry || "US Equities"),
    change1mPercent: change1m,
    changeYtdPercent: changeYtd,
    change52wPercent: return1Y,
  };
}

function buildNgxStockMetrics(
  symbol: string,
  company: NgnCompany | null,
  candles: CandleDataPoint[]
): StockCompareMetrics {
  const currentPrice = company?.price || (candles.length > 0 ? candles[candles.length - 1].close : 0);
  const change = company?.price_change || 0;
  const percentChange = company?.price_change_percent || 0;
  const marketStatus = "closed";
  const companyName = cleanCompanyName(company?.name || symbol);

  const rawCap = company?.market_cap ?? null;
  const overview = computeAtAGlanceOverview({
    marketCapMillions: rawCap,
    currentPrice,
    low52: company?.low_52wk ?? null,
    high52: company?.high_52wk ?? null,
    candles,
    beta: null,
    dividendYield: null,
    market: "NG",
  });

  const return1Y = calculate1YearReturn(candles, currentPrice);
  const capWords = formatMarketCapWords(rawCap, "NG");

  return {
    symbol,
    companyName,
    currentPrice,
    change,
    percentChange,
    marketStatus,
    return1Y,
    companySizeWords: `${overview.companySize.label} (${capWords})`,
    dividendLabel: "Not available on free plan",
    dividendYield: null,
    upsAndDownsLabel: overview.volatility.label,
    beta: null,
    maxDrawdownPct: overview.volatility.maxDrawdownPct,
    pricePositionLabel: overview.pricePosition.label,
    positionPct: overview.pricePosition.positionPct,
    week52Low: company?.low_52wk ?? null,
    week52High: company?.high_52wk ?? null,
    market: "NG",
    currency: "NGN",
    sector: toSentenceCase(company?.sector || company?.sub_sector || "Nigerian Equities"),
    change1mPercent: company?.change_1m_percent ?? null,
    changeYtdPercent: company?.change_ytd_percent ?? null,
    change52wPercent: company?.change_52w_percent ?? return1Y,
  };
}

/**
 * GET /api/compare?base=AAPL&target=MSFT&marketA=US&marketB=US
 * Fetches quotes, profiles, and cached candles for both stocks (US or NG).
 * Computes side-by-side metrics and normalized 100-baseline series in pure code.
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const baseSym = (searchParams.get("base") || "").trim().toUpperCase();
    const targetSym = (searchParams.get("target") || "").trim().toUpperCase();
    const rawMarketA = (searchParams.get("marketA") || "").trim().toUpperCase();
    const rawMarketB = (searchParams.get("marketB") || "").trim().toUpperCase();

    if (!baseSym || !targetSym) {
      return NextResponse.json(
        { error: "Please provide both base and target stock symbols." },
        { status: 400 }
      );
    }

    // Resolve markets
    const isNgA = rawMarketA === "NG" || (rawMarketA !== "US" && (await isNgxSymbol(baseSym)));
    const isNgB = rawMarketB === "NG" || (rawMarketB !== "US" && (await isNgxSymbol(targetSym)));
    const marketA: Market = isNgA ? "NG" : "US";
    const marketB: Market = isNgB ? "NG" : "US";

    if (baseSym === targetSym && marketA === marketB) {
      return NextResponse.json(
        { error: `Please choose a different stock to compare with ${baseSym}.` },
        { status: 400 }
      );
    }

    // Concurrently fetch stock A and stock B data from their respective providers
    const [fetchA, fetchB] = await Promise.all([
      marketA === "NG"
        ? Promise.all([getNgxCompany(baseSym), getNgxHistory(baseSym)])
        : Promise.all([
            getStockQuote(baseSym),
            getStockProfile(baseSym),
            getStockFundamentals(baseSym),
            getFiveYearDailyCandles(baseSym),
          ]),
      marketB === "NG"
        ? Promise.all([getNgxCompany(targetSym), getNgxHistory(targetSym)])
        : Promise.all([
            getStockQuote(targetSym),
            getStockProfile(targetSym),
            getStockFundamentals(targetSym),
            getFiveYearDailyCandles(targetSym),
          ]),
    ]);

    let stockA: StockCompareMetrics;
    let candlesA: CandleDataPoint[];

    if (marketA === "NG") {
      const [companyA, historyResA] = fetchA as [NgnCompany | null, { candles: CandleDataPoint[] } | null];
      candlesA = historyResA?.candles || [];
      if (!candlesA.length) {
        return NextResponse.json(
          {
            error: "Price history for this stock is not available yet. Try again in a few minutes.",
            errorType: "NGX_HISTORY_PENDING",
          },
          { status: 404 }
        );
      }
      stockA = buildNgxStockMetrics(baseSym, companyA, candlesA);
    } else {
      const [quoteA, profileA, fundA, candlesResA] = fetchA as [
        Awaited<ReturnType<typeof getStockQuote>>,
        Awaited<ReturnType<typeof getStockProfile>>,
        Awaited<ReturnType<typeof getStockFundamentals>>,
        Awaited<ReturnType<typeof getFiveYearDailyCandles>>,
      ];
      candlesA = candlesResA?.candles || [];
      if (!candlesA.length) {
        return NextResponse.json(
          { error: `Historical price data is not available for ${baseSym}.` },
          { status: 404 }
        );
      }
      stockA = buildUsStockMetrics(baseSym, profileA?.name || baseSym, quoteA, profileA, fundA, candlesA);
    }

    let stockB: StockCompareMetrics;
    let candlesB: CandleDataPoint[];

    if (marketB === "NG") {
      const [companyB, historyResB] = fetchB as [NgnCompany | null, { candles: CandleDataPoint[] } | null];
      candlesB = historyResB?.candles || [];
      if (!candlesB.length) {
        return NextResponse.json(
          {
            error: "Price history for this stock is not available yet. Try again in a few minutes.",
            errorType: "NGX_HISTORY_PENDING",
          },
          { status: 404 }
        );
      }
      stockB = buildNgxStockMetrics(targetSym, companyB, candlesB);
    } else {
      const [quoteB, profileB, fundB, candlesResB] = fetchB as [
        Awaited<ReturnType<typeof getStockQuote>>,
        Awaited<ReturnType<typeof getStockProfile>>,
        Awaited<ReturnType<typeof getStockFundamentals>>,
        Awaited<ReturnType<typeof getFiveYearDailyCandles>>,
      ];
      candlesB = candlesResB?.candles || [];
      if (!candlesB.length) {
        return NextResponse.json(
          { error: `Historical price data is not available for ${targetSym}.` },
          { status: 404 }
        );
      }
      stockB = buildUsStockMetrics(targetSym, profileB?.name || targetSym, quoteB, profileB, fundB, candlesB);
    }

    const isCrossMarket = marketA !== marketB;

    // For US against NG, hide market-cap amounts and size labels entirely
    if (isCrossMarket) {
      stockA.companySizeWords = "";
      stockB.companySizeWords = "";
    }

    // Determine normalized series
    // If either stock is NG, history covers up to ~2 years -> ranges "1Y" and "2Y"
    // If both are US, ranges "1Y", "3Y", "5Y"
    const normalized: Record<string, NormalizedComparisonResult> = {};

    if (marketA === "NG" || marketB === "NG") {
      normalized["1Y"] = computeNormalizedComparison(
        candlesA,
        candlesB,
        "1Y",
        stockA.companyName,
        stockB.companyName,
        isCrossMarket
      );
      normalized["2Y"] = computeNormalizedComparison(
        candlesA,
        candlesB,
        "2Y",
        stockA.companyName,
        stockB.companyName,
        isCrossMarket
      );
    } else {
      normalized["1Y"] = computeNormalizedComparison(
        candlesA,
        candlesB,
        "1Y",
        stockA.companyName,
        stockB.companyName,
        false
      );
      normalized["3Y"] = computeNormalizedComparison(
        candlesA,
        candlesB,
        "3Y",
        stockA.companyName,
        stockB.companyName,
        false
      );
      normalized["5Y"] = computeNormalizedComparison(
        candlesA,
        candlesB,
        "5Y",
        stockA.companyName,
        stockB.companyName,
        false
      );
    }

    // Ensure 1-year figures strictly match the 1Y normalized series across cards
    if (normalized["1Y"]) {
      stockA.return1Y = normalized["1Y"].currentReturnA;
      stockB.return1Y = normalized["1Y"].currentReturnB;
      stockA.change52wPercent = stockA.return1Y;
      stockB.change52wPercent = stockB.return1Y;
    }

    return NextResponse.json({
      stockA,
      stockB,
      normalized,
      isCrossMarket,
    });
  } catch (err: unknown) {
    console.error("[GET /api/compare Error]:", err);
    return NextResponse.json(
      {
        error: "Price history for this stock is not available yet. Try again in a few minutes.",
        errorType: "NGX_HISTORY_PENDING",
      },
      { status: 404 }
    );
  }
}

/**
 * POST /api/compare
 * Generates an objective, plain-language comparison narrative via Gemini.
 * At most 1 call per comparison, cached 24h by sorted ticker pair (including markets).
 * Falls back to code-built quick comparison if AI is busy or quota is exhausted.
 */
export async function POST(request: NextRequest) {
  const requestStartTime = Date.now();
  const deadlineTimestamp = requestStartTime + 25000;

  try {
    const body = await request.json().catch(() => ({}));
    const stockA = body.stockA as StockCompareMetrics;
    const stockB = body.stockB as StockCompareMetrics;
    const deviceId = (body.deviceId || request.headers.get("x-device-id") || "").trim();

    if (!stockA?.symbol || !stockB?.symbol) {
      return NextResponse.json(
        { error: "Missing stock comparison metrics." },
        { status: 400 }
      );
    }

    const keyA = `${stockA.market || "US"}:${stockA.symbol.toUpperCase()}`;
    const keyB = `${stockB.market || "US"}:${stockB.symbol.toUpperCase()}`;
    const sortedPair = [keyA, keyB].sort().join(":");
    const cacheKey = `compare:${sortedPair}`;

    const result = await withCache(
      cacheKey,
      CACHE_TTL.COMPARE,
      async () => {
        let aiComparison = null;
        let isQuickComparison = false;
        let errorType: string | undefined;

        try {
          const geminiLimit = await checkGeminiRateLimit(deviceId);
          if (!geminiLimit.allowed) {
            throw new GeminiAnalysisError(
              `AI comparison is taking a brief rest. Please try again in ${geminiLimit.retryAfterSeconds} seconds.`,
              "RATE_LIMITED"
            );
          }
          aiComparison = await generateStockComparisonAI(
            stockA,
            stockB,
            deadlineTimestamp,
            "/api/compare"
          );
        } catch (aiErr) {
          console.warn("[POST /api/compare] Gemini unavailable, returning code-built quick comparison:", aiErr);
          isQuickComparison = true;
          if (aiErr instanceof GeminiAnalysisError) {
            errorType = aiErr.errorType;
          } else {
            errorType = "UNKNOWN_ERROR";
          }
          aiComparison = buildQuickComparison(stockA, stockB);
        }

        return {
          symbolA: stockA.symbol,
          symbolB: stockB.symbol,
          marketA: stockA.market || "US",
          marketB: stockB.market || "US",
          aiComparison,
          isQuickComparison,
          errorType,
          generatedAt: new Date().toISOString(),
        };
      }
    );

    return NextResponse.json(result);
  } catch (err: unknown) {
    console.error("[POST /api/compare Error]:", err);
    return NextResponse.json(
      { error: "Something went wrong generating the comparison." },
      { status: 500 }
    );
  }
}
