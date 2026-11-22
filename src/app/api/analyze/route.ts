import { NextRequest, NextResponse } from "next/server";
import { getStockQuote, getStockProfile, getStockFundamentals } from "@/lib/finnhub";
import { getFiveYearDailyCandles } from "@/lib/twelvedata";
import { calculateSMA, calculateEMA, calculateRSI, calculateMACD } from "@/lib/indicators";
import {
  generateStockAnalysis,
  GeminiAnalysisError,
  DISCLAIMER_TEXT,
} from "@/lib/gemini";
import { withCache, CACHE_TTL } from "@/lib/cache";
import { checkRateLimit, checkGeminiRateLimit } from "@/lib/rate-limit";
import { cleanCompanyName } from "@/lib/utils";
import {
  computePlainPriceTrend,
  buildQuickSummary,
  computeNgxPriceTrends,
  buildNgxQuickSummary,
  getVolatility,
} from "@/lib/analytics";
import {
  isNgxSymbol,
  getNgxCompany,
  getNgxHistory,
  formatNaira,
  formatNgxDate,
  getWATDate,
} from "@/lib/ngx";
import type { GroundTruthData, StockAnalysisResponse, StockAnalysisOutput } from "@/types/analysis";

export const maxDuration = 30;

// Global server-side in-flight map: deduplicates concurrent requests for the same ticker
const globalState = globalThis as unknown as {
  __stocklensInFlightAnalysis?: Map<string, Promise<StockAnalysisResponse>>;
};

if (!globalState.__stocklensInFlightAnalysis) {
  globalState.__stocklensInFlightAnalysis = new Map();
}

const inFlightMap = globalState.__stocklensInFlightAnalysis;

export async function POST(request: NextRequest) {
  const requestStartTime = Date.now();
  const deadlineTimestamp = requestStartTime + 25000; // Overall 25-second deadline

  try {
    const body = await request.json().catch(() => ({}));
    const symbol = (body.symbol || "").trim().toUpperCase();
    const deviceId = (body.deviceId || request.headers.get("x-device-id") || "anonymous-device").trim();

    if (!symbol) {
      return NextResponse.json(
        { error: "Missing ticker symbol", errorType: "VALIDATION_ERROR" },
        { status: 400 }
      );
    }

    const isNg = body.market === "NG" || (await isNgxSymbol(symbol));

    // Per-device rate limiting (15 analyses per 10 min)
    const rateLimit = await checkRateLimit(deviceId, 15, 600);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          error: `Analysis limit reached for this session. Please wait ${rateLimit.retryAfterSeconds} seconds before requesting another review.`,
          errorType: "QUOTA_EXCEEDED",
          isRateLimited: true,
          resetInSeconds: rateLimit.retryAfterSeconds,
        },
        { status: 429 }
      );
    }

    const cacheKey = isNg ? `analysis:NG:${symbol}` : `analysis:${symbol}`;
    const inFlightKey = isNg ? `NG:${symbol}` : symbol;

    // Deduplicate concurrent in-flight requests for the same ticker
    let activePromise = inFlightMap.get(inFlightKey);

    if (!activePromise) {
      activePromise = withCache<StockAnalysisResponse>(
        cacheKey,
        CACHE_TTL.AI_ANALYSIS,
        async () => {
          // Check remaining time before data gathering
          if (deadlineTimestamp - Date.now() < 5000) {
            throw new GeminiAnalysisError(
              "The AI service is busy, try again in a minute.",
              "MODEL_UNAVAILABLE"
            );
          }

          // Nigerian Exchange (NGX) pipeline - never call US data providers
          if (isNg) {
            const dataFetchStart = Date.now();
            const [company, history] = await Promise.all([
              getNgxCompany(symbol),
              getNgxHistory(symbol),
            ]);
            const dataFetchDuration = Date.now() - dataFetchStart;
            console.log(
              `[/api/analyze] NGX data fetch for ${symbol}: ${dataFetchDuration}ms, budget remaining before Gemini: ${deadlineTimestamp - Date.now()}ms`
            );

            if (!company) {
              throw new GeminiAnalysisError(
                `Unable to locate Nigerian company ${symbol}. Please verify the ticker.`,
                "UNKNOWN_ERROR"
              );
            }

            const candles = history?.candles || [];
            const vol = getVolatility(candles, null, "NG");
            const trends = computeNgxPriceTrends(candles, company.price);
            const historyLastUpdated =
              history?.lastUpdatedStr || formatNgxDate(company.last_updated) || "Recent";

            const groundTruthData: GroundTruthData = {
              symbol,
              companyName: company.name,
              currentPrice: formatNaira(company.price),
              dailyChange: `${company.price_change >= 0 ? "+" : ""}₦${company.price_change.toFixed(2)} (${company.price_change_percent >= 0 ? "+" : ""}${company.price_change_percent.toFixed(2)}%)`,
              marketStatus: getWATDate().marketStatus,
              market: "NG",
              currency: "NGN",
              sector: company.sector || "Unavailable",
              subSector: company.sub_sector || "Unavailable",
              marketClassification: company.market_classification || "Listed",
              previousClose: formatNaira(company.prev_close),
              sharesOutstanding: company.shares_outstanding ? company.shares_outstanding.toLocaleString() : "Unavailable",
              volume: company.volume ? company.volume.toLocaleString() : "Unavailable",
              marketCap: formatNaira(company.market_cap),
              change7d: company.change_7d_percent !== undefined && company.change_7d_percent !== null ? `${company.change_7d_percent >= 0 ? "+" : ""}${company.change_7d_percent.toFixed(2)}%` : "Unavailable",
              change1m: company.change_1m_percent !== undefined && company.change_1m_percent !== null ? `${company.change_1m_percent >= 0 ? "+" : ""}${company.change_1m_percent.toFixed(2)}%` : "Unavailable",
              changeYtd: company.change_ytd_percent !== undefined && company.change_ytd_percent !== null ? `${company.change_ytd_percent >= 0 ? "+" : ""}${company.change_ytd_percent.toFixed(2)}%` : "Unavailable",
              change52w: company.change_52w_percent !== undefined && company.change_52w_percent !== null ? `${company.change_52w_percent >= 0 ? "+" : ""}${company.change_52w_percent.toFixed(2)}%` : "Unavailable",
              week52High: company.high_52wk !== null && company.high_52wk !== undefined ? formatNaira(company.high_52wk) : "Unavailable",
              week52Low: company.low_52wk !== null && company.low_52wk !== undefined ? formatNaira(company.low_52wk) : "Unavailable",
              week52Range: company.low_52wk !== null && company.high_52wk !== null && company.low_52wk !== undefined && company.high_52wk !== undefined ? `₦${company.low_52wk.toLocaleString()} - ₦${company.high_52wk.toLocaleString()}` : "Unavailable",
              biggestDropPastYear: vol.maxDrawdownPct !== null ? `${vol.maxDrawdownPct}% (${vol.label})` : "Not enough history yet",
              trend1mLabel: trends.trend1m,
              trend3mLabel: trends.trend3m,
              historyLastUpdated,
              peRatio: "unavailable",
              epsTTM: "unavailable",
              dividendYield: "unavailable",
              beta: "unavailable",
              roe: "unavailable",
              unavailableMetrics: [
                "P/E ratio",
                "Earnings per share (EPS)",
                "Dividend yield",
                "Return on equity (ROE)",
                "Beta",
                "Company earnings",
                "Revenue",
                "Profit margins",
              ],
            };

            const geminiStart = Date.now();
            let analysis: StockAnalysisOutput;
            let isQuickSummary = false;
            let aiError: string | undefined = undefined;
            let aiErrorType: string | undefined = undefined;

            try {
              const geminiLimit = await checkGeminiRateLimit(deviceId);
              if (!geminiLimit.allowed) {
                throw new GeminiAnalysisError(
                  `AI analysis is taking a brief rest. Please try again in ${geminiLimit.retryAfterSeconds} seconds.`,
                  "RATE_LIMITED"
                );
              }
              analysis = await generateStockAnalysis(groundTruthData, deadlineTimestamp, "/api/analyze");
            } catch (geminiErr: unknown) {
              const geminiDuration = Date.now() - geminiStart;
              console.warn(
                `[/api/analyze] Gemini unavailable for NGX ${symbol} after ${geminiDuration}ms, generating verified Quick Summary in code:`,
                geminiErr instanceof Error ? geminiErr.message : String(geminiErr)
              );

              analysis = buildNgxQuickSummary(groundTruthData);
              isQuickSummary = true;

              if (geminiErr instanceof GeminiAnalysisError) {
                aiError = geminiErr.message;
                aiErrorType = geminiErr.errorType;
              } else {
                aiError = "Something went wrong on our side.";
                aiErrorType = "UNKNOWN_ERROR";
              }
            } finally {
              const geminiDuration = Date.now() - geminiStart;
              console.log(
                `[/api/analyze] Stage timing for NGX ${symbol}: Gemini/Synthesis=${geminiDuration}ms (budget remaining: ${deadlineTimestamp - Date.now()}ms)`
              );
            }

            return {
              symbol,
              companyName: groundTruthData.companyName,
              analysis,
              groundTruthData,
              generatedAt: new Date().toISOString(),
              disclaimer: DISCLAIMER_TEXT,
              isQuickSummary,
              error: aiError,
              errorType: aiErrorType,
            };
          }

          // Gather all verified data concurrently on the server while tracking stage timings
          const dataFetchStart = Date.now();
          let quoteDuration = 0;
          let profileDuration = 0;
          let fundDuration = 0;
          let candlesDuration = 0;

          const quoteStart = Date.now();
          const quotePromise = getStockQuote(symbol).finally(() => {
            quoteDuration = Date.now() - quoteStart;
          });

          const profileStart = Date.now();
          const profilePromise = getStockProfile(symbol).finally(() => {
            profileDuration = Date.now() - profileStart;
          });

          const fundStart = Date.now();
          const fundPromise = getStockFundamentals(symbol).finally(() => {
            fundDuration = Date.now() - fundStart;
          });

          const candlesStart = Date.now();
          const candlesPromise = getFiveYearDailyCandles(symbol).finally(() => {
            candlesDuration = Date.now() - candlesStart;
          });

          const [quote, profile, fundamentals, candlesRes] = await Promise.all([
            quotePromise,
            profilePromise,
            fundPromise,
            candlesPromise,
          ]);

          const dataFetchDuration = Date.now() - dataFetchStart;
          const remainingBeforeGemini = deadlineTimestamp - Date.now();

          console.log(
            `[/api/analyze] Stage timings for ${symbol}: quote=${quoteDuration}ms, fundamentals=${fundDuration}ms, 5-year candles=${candlesDuration}ms, profile=${profileDuration}ms (data fetch total: ${dataFetchDuration}ms, budget remaining before Gemini: ${remainingBeforeGemini}ms)`
          );

          if (!quote) {
            throw new GeminiAnalysisError(
              `Unable to fetch real-time quote for ${symbol}. Please verify the ticker.`,
              "UNKNOWN_ERROR"
            );
          }

          const candles = candlesRes.candles || [];
          const cleanName = cleanCompanyName(profile?.name || symbol);

          // Calculate plain-language trend descriptions from the real candles
          const plainTrend = computePlainPriceTrend(candles);

          // Calculate technical indicators from the real candles for advanced view / drawer
          const sma20 = calculateSMA(candles, 20);
          const sma50 = calculateSMA(candles, 50);
          const sma200 = calculateSMA(candles, 200);
          const ema20 = calculateEMA(candles, 20);
          const rsi14 = calculateRSI(candles, 14);
          const macd = calculateMACD(candles, 12, 26, 9);

          // Helper to format values or state "unavailable"
          const lastVal = (arr: { value: number }[]) =>
            arr.length > 0 ? `$${arr[arr.length - 1].value.toFixed(2)}` : "unavailable";
          const lastRsi = rsi14.length > 0 ? rsi14[rsi14.length - 1].value.toFixed(1) : "unavailable";
          const lastMacd =
            macd.length > 0
              ? {
                  line: macd[macd.length - 1].macd.toFixed(2),
                  signal: macd[macd.length - 1].signal.toFixed(2),
                  histogram: macd[macd.length - 1].histogram.toFixed(2),
                }
              : { line: "unavailable", signal: "unavailable", histogram: "unavailable" };

          const fmtCap = (c: number | null) => {
            if (!c) return "unavailable";
            if (c >= 1000000) return `$${(c / 1000000).toFixed(2)}T`;
            if (c >= 1000) return `$${(c / 1000).toFixed(2)}B`;
            return `$${c.toFixed(2)}M`;
          };

          const rangeStr =
            fundamentals.week52Low !== null && fundamentals.week52High !== null
              ? `$${fundamentals.week52Low.toFixed(2)} - $${fundamentals.week52High.toFixed(2)}`
              : "unavailable";

          const latestEarnings =
            fundamentals.earningsTrend && fundamentals.earningsTrend.length > 0
              ? `${fundamentals.earningsTrend[fundamentals.earningsTrend.length - 1].period}: Actual $${fundamentals.earningsTrend[fundamentals.earningsTrend.length - 1].actual} vs Est $${fundamentals.earningsTrend[fundamentals.earningsTrend.length - 1].estimate}`
              : "unavailable";

          // Assemble verified Ground Truth Data
          const groundTruthData: GroundTruthData = {
            symbol,
            companyName: cleanName,
            currentPrice: `$${quote.currentPrice.toFixed(2)}`,
            dailyChange: `${quote.change >= 0 ? "+" : ""}${quote.change.toFixed(2)} (${quote.percentChange >= 0 ? "+" : ""}${quote.percentChange.toFixed(2)}%)`,
            marketStatus: quote.marketStatus,
            recentTrendLabel: plainTrend.recent1MonthTrend,
            longTermTrendLabel: plainTrend.longTermTrend,
            momentumLabel: plainTrend.momentumDescription,
            sma20: lastVal(sma20),
            sma50: lastVal(sma50),
            sma200: lastVal(sma200),
            ema20: lastVal(ema20),
            rsi14: lastRsi,
            macd: lastMacd,
            marketCap: fmtCap(fundamentals.marketCap),
            peRatio: fundamentals.peRatio !== null ? fundamentals.peRatio.toFixed(1) : "unavailable",
            epsTTM: fundamentals.eps !== null ? `$${fundamentals.eps.toFixed(2)}` : "unavailable",
            week52Range: rangeStr,
            dividendYield: fundamentals.dividendYield !== null ? `${fundamentals.dividendYield.toFixed(2)}%` : "0.00%",
            beta: fundamentals.beta !== null ? fundamentals.beta.toFixed(2) : "unavailable",
            roe: fundamentals.roe !== null ? `${fundamentals.roe.toFixed(1)}%` : "unavailable",
            recentEarningsSurprise: latestEarnings,
          };

          // Call Gemini with schema enforcement and shared 25-second deadline
          const geminiStart = Date.now();
          let analysis: StockAnalysisOutput;
          let isQuickSummary = false;
          let aiError: string | undefined = undefined;
          let aiErrorType: string | undefined = undefined;

          try {
            const geminiLimit = await checkGeminiRateLimit(deviceId);
            if (!geminiLimit.allowed) {
              throw new GeminiAnalysisError(
                `AI analysis is taking a brief rest. Please try again in ${geminiLimit.retryAfterSeconds} seconds.`,
                "RATE_LIMITED"
              );
            }
            analysis = await generateStockAnalysis(groundTruthData, deadlineTimestamp, "/api/analyze");
          } catch (geminiErr: unknown) {
            const geminiDuration = Date.now() - geminiStart;
            console.warn(
              `[/api/analyze] Gemini unavailable after ${geminiDuration}ms, generating verified Quick Summary in code:`,
              geminiErr instanceof Error ? geminiErr.message : String(geminiErr)
            );

            // Fallback immediately to code-computed Quick Summary
            analysis = buildQuickSummary({
              symbol,
              companyName: cleanName,
              currentPrice: quote.currentPrice,
              marketCapMillions: fundamentals.marketCap,
              peRatio: fundamentals.peRatio,
              eps: fundamentals.eps,
              dividendYield: fundamentals.dividendYield,
              beta: fundamentals.beta,
              week52Low: fundamentals.week52Low,
              week52High: fundamentals.week52High,
              candles,
            });
            isQuickSummary = true;

            if (geminiErr instanceof GeminiAnalysisError) {
              aiError = geminiErr.message;
              aiErrorType = geminiErr.errorType;
            } else {
              aiError = "Something went wrong on our side.";
              aiErrorType = "UNKNOWN_ERROR";
            }
          } finally {
            const geminiDuration = Date.now() - geminiStart;
            console.log(
              `[/api/analyze] Stage timing for ${symbol}: Gemini/Synthesis=${geminiDuration}ms (budget remaining: ${deadlineTimestamp - Date.now()}ms)`
            );
          }

          return {
            symbol,
            companyName: groundTruthData.companyName,
            analysis,
            groundTruthData,
            generatedAt: new Date().toISOString(),
            disclaimer: DISCLAIMER_TEXT,
            isQuickSummary,
            error: aiError,
            errorType: aiErrorType,
          };
        }
      );

      inFlightMap.set(inFlightKey, activePromise);
    }

    try {
      const result = await activePromise;
      return NextResponse.json(result);
    } finally {
      inFlightMap.delete(inFlightKey);
    }
  } catch (err: unknown) {
    if (err instanceof GeminiAnalysisError) {
      const statusCode =
        err.errorType === "MISSING_KEY"
          ? 400
          : err.errorType === "DAILY_QUOTA_EXCEEDED" || err.errorType === "RATE_LIMITED"
          ? 429
          : err.errorType === "MODEL_UNAVAILABLE"
          ? 503
          : 500;

      return NextResponse.json(
        {
          error: err.message,
          errorType: err.errorType,
          isRateLimited: err.errorType === "DAILY_QUOTA_EXCEEDED" || err.errorType === "RATE_LIMITED",
        },
        { status: statusCode }
      );
    }

    const rawMessage = err instanceof Error ? err.message : String(err);
    console.error("[API /api/analyze Error]:", rawMessage);

    return NextResponse.json(
      {
        error: "Something went wrong on our side.",
        errorType: "UNKNOWN_ERROR",
        isRateLimited: false,
      },
      { status: 500 }
    );
  }
}
