/**
 * Google Gemini AI client layer for StockLens.
 * Powered by the official @google/genai SDK with multi-model fallback chain,
 * strict quota management, structured output validation, and plain-language enforcement.
 */
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import {
  StockAnalysisSchema,
  type StockAnalysisOutput,
  type GroundTruthData,
  InvestedEarlierAISchema,
  type InvestedEarlierAIResponse,
  StockCompareAISchema,
  type StockCompareAIResponse,
} from "@/types/analysis";
import type { Market } from "@/types/stock";
import type { InvestmentScenario, StockCompareMetrics } from "@/lib/analytics";

// Default model hierarchy: primary fast-flash, then fallback lite, then 3.8
export const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
export const GEMINI_FALLBACK_MODELS =
  process.env.GEMINI_FALLBACK_MODELS || process.env.GEMINI_FALLBACK_MODEL || "gemini-3.1-flash-lite,gemini-3.8-flash";

export const DISCLAIMER_TEXT = "Informational only. Not financial advice.";

export type GeminiErrorType =
  | "DAILY_QUOTA_EXCEEDED"
  | "RATE_LIMITED"
  | "MODEL_UNAVAILABLE"
  | "NETWORK_ERROR"
  | "VALIDATION_ERROR"
  | "MISSING_KEY"
  | "UNKNOWN_ERROR";

export class GeminiAnalysisError extends Error {
  public readonly errorType: GeminiErrorType;

  constructor(message: string, errorType: GeminiErrorType) {
    super(message);
    this.name = "GeminiAnalysisError";
    this.errorType = errorType;
  }
}

/**
 * Global in-memory memory for exhausted models and startup call counter (survives dev HMR).
 */
interface ExhaustedModelEntry {
  exhaustedUntil: number;
  reason: "daily" | "rate" | "unavailable";
}

const gState = globalThis as unknown as {
  __geminiExhaustedModels?: Map<string, ExhaustedModelEntry>;
  __geminiTotalCallCount?: number;
};

if (!gState.__geminiExhaustedModels) {
  gState.__geminiExhaustedModels = new Map();
}
if (typeof gState.__geminiTotalCallCount !== "number") {
  gState.__geminiTotalCallCount = 0;
}

const exhaustedModels = gState.__geminiExhaustedModels;

function isModelExhausted(model: string): boolean {
  const entry = exhaustedModels.get(model);
  if (!entry) return false;
  if (Date.now() >= entry.exhaustedUntil) {
    exhaustedModels.delete(model);
    return false;
  }
  return true;
}

function markModelExhausted(model: string, reason: "daily" | "rate" | "unavailable", retryDelayMs?: number) {
  const durationMs =
    retryDelayMs && retryDelayMs > 0
      ? retryDelayMs
      : reason === "daily"
      ? 3600 * 1000 // Remember for 1 hour by default
      : reason === "rate"
      ? 60 * 1000 // 1 minute
      : 15 * 1000; // 15 seconds for 503
  const exhaustedUntil = Date.now() + durationMs;
  exhaustedModels.set(model, { exhaustedUntil, reason });
  console.warn(
    `[Gemini Quota] Model ${model} marked exhausted (${reason}) until ${new Date(
      exhaustedUntil
    ).toLocaleTimeString()} (${Math.round(durationMs / 1000)}s)`
  );
}

function recordGeminiCall(route: string, model: string) {
  gState.__geminiTotalCallCount = (gState.__geminiTotalCallCount || 0) + 1;
  if (process.env.NODE_ENV !== "production") {
    console.log(
      `[Gemini Stats] Total Gemini calls since server startup: ${gState.__geminiTotalCallCount} (route=${route}, model=${model})`
    );
  }
}

export function getCandidateModels(): string[] {
  const primary = (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
  const fallbackRaw = (
    process.env.GEMINI_FALLBACK_MODELS ||
    process.env.GEMINI_FALLBACK_MODEL ||
    "gemini-3.1-flash-lite,gemini-3.8-flash"
  ).trim();

  const fallbacks = fallbackRaw
    .split(",")
    .map((m) => m.trim())
    .filter((m) => m.length > 0 && m !== primary);

  return [primary, ...fallbacks];
}

function getApiKey(): string | null {
  const key = process.env.GEMINI_API_KEY;
  if (!key || key.trim() === "" || key.startsWith("your-")) {
    return null;
  }
  return key.trim();
}

function isDemoOrDevAllowed(): boolean {
  if (process.env.DEMO_MODE === "true") return true;
  if (process.env.NODE_ENV !== "production") return true;
  return false;
}

const SYSTEM_INSTRUCTION = `
You are StockLens AI, a friendly, honest friend who knows finance explaining stocks to normal people.
Your goal is to provide clear, calm, and strictly data-grounded explanations with zero Wall Street jargon.

CRITICAL PLAIN-LANGUAGE RULES:
1. Explain like a friendly, honest friend who knows finance.
2. Write for a smart 15-year-old. Short sentences.
3. NEVER USE TECHNICAL INDICATOR JARGON:
   - Do NOT use SMA, EMA, RSI, MACD, "moving average", or "histogram" anywhere.
   - Describe price movement using everyday words only (e.g. "over the past month the price has mostly moved sideways").
4. SHOW EACH FACT ONCE:
   - Do not repeat P/E, Market Cap, or Beta across Strengths and Risks if already described in Key Metrics.
   - Reword Beta as "tends to move a bit more (or less) than the overall market".
5. NEVER provide buy, sell, or hold recommendations under any circumstance.
6. NO future price predictions or speculative forecasts.
7. ONLY USE THE PROVIDED NUMBERS. Never invent, extrapolate, or hallucinate figures.
8. Always adhere strictly to the JSON schema output.
`.trim();

const NG_SYSTEM_INSTRUCTION = `
You are StockLens AI, a friendly, honest friend who knows finance explaining Nigerian stocks to normal people.
Your goal is to provide clear, calm, and strictly data-grounded explanations with zero Wall Street or technical jargon.

CRITICAL PLAIN-LANGUAGE RULES FOR NIGERIAN STOCKS:
1. Explain like a friendly, honest friend who knows finance.
2. Write for a smart 15-year-old. Short sentences.
3. All currency amounts are in Nigerian Naira (₦). Never use dollars ($).
4. NEVER USE TECHNICAL INDICATOR JARGON:
   - Do NOT use SMA, EMA, RSI, MACD, "moving average", or "histogram" anywhere.
   - Describe price movement using everyday words only (e.g. "over the past month the price has mostly moved sideways").
5. SHOW EACH FACT ONCE:
   - Do not repeat Market Cap or trading volume across Strengths and Risks if already described in Key Metrics.
6. UNAVAILABLE METRICS:
   - State plainly that P/E, EPS, dividends, return on equity, beta, earnings, revenue, and profit are not available on this free data plan.
   - Never invent or assume any unavailable company financial metrics.
7. NEVER provide buy, sell, or hold recommendations under any circumstance.
8. NO future price predictions or speculative forecasts.
9. ONLY USE THE PROVIDED FACTS. Never invent outside company news or extrapolate figures.
10. Mention once that prices are delayed and days without a price change may be missing from history.
11. Always adhere strictly to the JSON schema output.
`.trim();

/**
 * Sanitizes server logs by redacting potential API keys and query tokens.
 */
function sanitizeLog(msg: string, apiKey?: string | null): string {
  let clean = msg;
  if (apiKey) {
    clean = clean.split(apiKey).join("[REDACTED_API_KEY]");
  }
  return clean
    .replace(/(?:key|token|api_key)=([^&\s]+)/gi, "$1=[REDACTED]")
    .replace(/AIza[0-9A-Za-z-_]{35}/g, "[REDACTED_GEMINI_KEY]");
}

/**
 * Resolves the lowest thinking configuration supported by the given model.
 */
function getThinkingConfig(model: string): { thinkingLevel: ThinkingLevel } | { thinkingBudget: number } {
  if (model.includes("3.8") || model.includes("3.5") || model.includes("3.1") || model.includes("3.")) {
    return { thinkingLevel: ThinkingLevel.LOW };
  }
  return { thinkingBudget: 0 };
}

/**
 * Extracts normalized HTTP status code and error classification from SDK errors.
 */
function extractHttpStatusAndType(err: unknown): {
  status: number | string;
  type: GeminiErrorType;
  isDaily: boolean;
  retryDelayMs?: number;
} {
  const statusNum = (err as { status?: number })?.status;
  const rawMsg = err instanceof Error ? err.message : String(err);
  const lower = rawMsg.toLowerCase();

  let detectedStatus: number | string = statusNum || "unknown";
  let detectedType: GeminiErrorType = "UNKNOWN_ERROR";
  let isDaily = false;
  let retryDelayMs: number | undefined = undefined;

  // Check for retryDelay in details
  const delayMatch = rawMsg.match(/"retryDelay"\s*:\s*"(\d+)s"/i);
  if (delayMatch) {
    retryDelayMs = parseInt(delayMatch[1], 10) * 1000;
  }

  if (lower.includes("429") || lower.includes("resource_exhausted") || detectedStatus === 429) {
    detectedStatus = 429;
    if (
      lower.includes("daily") ||
      lower.includes("per day") ||
      lower.includes("generaterequestsperday") ||
      lower.includes("limit: 20") ||
      lower.includes("limit: 500") ||
      (retryDelayMs && retryDelayMs > 3600 * 1000)
    ) {
      isDaily = true;
      detectedType = "DAILY_QUOTA_EXCEEDED";
    } else {
      detectedType = "RATE_LIMITED";
    }
  } else if (lower.includes("503") || lower.includes("unavailable") || lower.includes("overloaded") || detectedStatus === 503) {
    detectedStatus = 503;
    detectedType = "MODEL_UNAVAILABLE";
  } else if (lower.includes("400") || lower.includes("invalid_argument") || detectedStatus === 400) {
    detectedStatus = 400;
    detectedType = "UNKNOWN_ERROR";
  } else if (lower.includes("401") || lower.includes("403")) {
    detectedStatus = 403;
    detectedType = "MISSING_KEY";
  } else if (lower.includes("fetch failed") || lower.includes("enotfound")) {
    detectedStatus = "network";
    detectedType = "NETWORK_ERROR";
  }

  return { status: detectedStatus, type: detectedType, isDaily, retryDelayMs };
}

/**
 * Logs every Gemini attempt with route name, model, attempt number, deadline budget remaining, and outcome.
 * Never logs API keys or full prompts.
 */
export function logGeminiAttempt(params: {
  route: string;
  model: string;
  attempt: number;
  remainingMs: number;
  outcome: string;
}) {
  console.log(
    `[Gemini] route=${params.route} model=${params.model} attempt=${params.attempt} remaining=${params.remainingMs}ms outcome=${params.outcome}`
  );
}

/**
 * Executes a single generation call to Gemini with a strict AbortSignal timeout.
 */
async function callGeminiWithTimeout(
  ai: GoogleGenAI,
  model: string,
  prompt: string,
  timeoutMs: number,
  route: string,
  attempt: number,
  remainingMs: number,
  systemInstruction: string = SYSTEM_INSTRUCTION
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const thinkingConfig = getThinkingConfig(model);

  recordGeminiCall(route, model);

  try {
    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        systemInstruction,
        responseMimeType: "application/json",
        temperature: 0.2,
        thinkingConfig,
        abortSignal: controller.signal,
      },
    });

    const text = response.text;
    if (!text || text.trim() === "") {
      logGeminiAttempt({
        route,
        model,
        attempt,
        remainingMs,
        outcome: "error HTTP 503 (empty response text)",
      });
      throw new GeminiAnalysisError("AI service is busy", "MODEL_UNAVAILABLE");
    }

    logGeminiAttempt({
      route,
      model,
      attempt,
      remainingMs,
      outcome: "success",
    });
    return text;
  } catch (err: unknown) {
    if (err instanceof GeminiAnalysisError) throw err;

    if (controller.signal.aborted) {
      logGeminiAttempt({
        route,
        model,
        attempt,
        remainingMs,
        outcome: `error TIMEOUT (exceeded ${timeoutMs}ms attempt budget)`,
      });
      throw new GeminiAnalysisError("AI service is busy", "MODEL_UNAVAILABLE");
    }

    const { status, type, isDaily, retryDelayMs } = extractHttpStatusAndType(err);
    logGeminiAttempt({
      route,
      model,
      attempt,
      remainingMs,
      outcome: `error HTTP ${status} (${type}${isDaily ? " daily" : ""})`,
    });

    if (type === "DAILY_QUOTA_EXCEEDED") {
      markModelExhausted(model, "daily", retryDelayMs);
    } else if (type === "RATE_LIMITED") {
      markModelExhausted(model, "rate", retryDelayMs || 60000);
    } else if (status === 503) {
      markModelExhausted(model, "unavailable", 15000);
    }

    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Parses and validates text using Zod schema.
 */
function parseAndValidateOutput(text: string): { success: true; data: StockAnalysisOutput } | { success: false } {
  try {
    const rawJson = JSON.parse(text);
    const parsed = StockAnalysisSchema.safeParse(rawJson);
    if (parsed.success) {
      return { success: true, data: parsed.data };
    }
    return { success: false };
  } catch {
    return { success: false };
  }
}

/**
 * Generates stock analysis using a multi-model fallback chain and shared 25-second deadline.
 * - Tries models in order (GEMINI_MODEL -> GEMINI_FALLBACK_MODELS).
 * - On 429 daily limit or 503, immediately moves to the next candidate model.
 * - Remembers exhausted models for retryDelay or 1 hour so they are skipped in future requests.
 */
export async function generateStockAnalysis(
  data: GroundTruthData,
  deadlineTimestamp?: number,
  routeName: string = "/api/analyze"
): Promise<StockAnalysisOutput> {
  const apiKey = getApiKey();
  const deadline = deadlineTimestamp ?? Date.now() + 25000;
  const getRemainingMs = () => deadline - Date.now();

  if (!apiKey) {
    if (isDemoOrDevAllowed()) {
      return generateSampleAnalysis(data);
    }
    throw new GeminiAnalysisError(
      "Google Gemini API key not configured. Add GEMINI_API_KEY in .env.local to enable AI analysis.",
      "MISSING_KEY"
    );
  }

  // Construct prompt strictly avoiding indicator names and enforcing de-duplication
  const isNg = data.market === "NG";
  const systemInstruction = isNg ? NG_SYSTEM_INSTRUCTION : SYSTEM_INSTRUCTION;

  const prompt = isNg
    ? `
Analyze the financial overview and price movement for Nigerian company ${data.companyName} (${data.symbol}):

[VERIFIED NIGERIAN COMPANY DATA]
- Symbol: ${data.symbol}
- Company: ${data.companyName}
- Market: Nigerian Exchange (NGX)
- Currency: Nigerian Naira (₦)
- Sector: ${data.sector || "Unavailable"}
- Sub-sector: ${data.subSector || "Unavailable"}
- Market Classification: ${data.marketClassification || "Listed"}
- Market Valuation: ${data.marketCap}
- Shares Outstanding: ${data.sharesOutstanding || "Unavailable"}
- Trading Volume: ${data.volume || "Unavailable"}
- Price Changes: 7-Day: ${data.change7d || "Unavailable"}, 1-Month: ${data.change1m || "Unavailable"}, Year-to-Date: ${data.changeYtd || "Unavailable"}, 52-Week: ${data.change52w || "Unavailable"}
- 52-Week Range: ${data.week52Range}
- Deepest Drop (Past Year): ${data.biggestDropPastYear || "Unavailable"}
- Price Trend (Past Month): ${data.trend1mLabel || "mostly moved sideways"}
- Price Trend (Past 3 Months): ${data.trend3mLabel || "traded in a steady band"}
- History Last Updated: ${data.historyLastUpdated || "Recent"}
- UNAVAILABLE METRICS ON THIS FREE PLAN: P/E ratio, EPS, dividends, return on equity (ROE), beta, company earnings, revenue, and profit.

CRITICAL RULES FOR NIGERIAN EQUITIES:
1. CURRENCY & AMOUNTS: All monetary amounts must be in Nigerian Naira (₦). Never use dollars ($).
2. TONE & AUDIENCE: Explain like a friendly, honest friend who knows finance explaining to a smart 15-year-old. Short, clear sentences.
3. ZERO OUTSIDE FACTS: Use ONLY the verified facts provided above. Do NOT assume or introduce outside company facts, corporate news, or US market assumptions.
4. UNAVAILABLE METRICS: Never guess or invent figures. State plainly that dividend, revenue, profit, and valuation ratios (like P/E) are unavailable on this free plan.
5. NO INDICATOR JARGON: Do NOT mention SMA, EMA, RSI, MACD, "moving averages", or "indicators".
6. NO LIVE PRICE QUOTING: Do NOT quote the live price (the price card shows it). Instead, describe recent price changes and direction in plain words.
7. MENTION DELAY ONCE: Mention once in the summary or technical outlook that prices are delayed and that days without a price change may be missing from the historical feed.
8. SHOW EACH FACT ONCE: Do not repeat facts between sections.
9. NO BUY/SELL RECOMMENDATIONS: Zero buy/sell/hold advice, no price targets, no forecasts.
10. SECTION RULES: Keep the same JSON structure. Hide empty sections: strengths and risks must ONLY cite verified facts (e.g., market valuation scale, listing tier, trading volume, price changes). Do NOT claim anything about profit or revenue in strengths or risks since profit data is unavailable.

Produce a structured JSON response matching the required schema:
{
  "summary": "2-3 balanced, beginner-friendly sentences describing company size, sector, and general movement. Mention that prices are delayed and unchanged days may be missing.",
  "strengths": ["1-3 points citing strictly verified facts like scale, classification, or positive long-term return; NO claims about profits"],
  "risks": ["1-3 points citing strictly verified cautions like lack of profit data on the free plan, price drops, or trading liquidity; NO claims about profits"],
  "technical_outlook": "Everyday description of price trend in plain words using the 1-month and 3-month trends without any technical indicators.",
  "key_metrics_explained": [
    { "metric": "name", "value": "value", "plainEnglish": "what this means in plain words with ₦" }
  ]
}
`.trim()
    : `
Analyze the financial overview and price movement for ${data.companyName} (${data.symbol}):

[VERIFIED COMPANY DATA]
- Symbol: ${data.symbol}
- Company: ${data.companyName}
- Current Price: ${data.currentPrice} (${data.dailyChange} today)
- Market Status: ${data.marketStatus}
- Recent Price Trend: ${data.recentTrendLabel || "moved with normal fluctuations"}
- Long-Term Trend: ${data.longTermTrendLabel || "trading near its recent average"}
- Momentum: ${data.momentumLabel || "balanced without extreme swings"}
- Market Capitalization: ${data.marketCap}
- P/E Ratio: ${data.peRatio}
- EPS (TTM): ${data.epsTTM}
- 52-Week Range: ${data.week52Range}
- Dividend Yield: ${data.dividendYield}
- Beta: ${data.beta}
- Return on Equity (ROE): ${data.roe}
- Recent Earnings Surprise: ${data.recentEarningsSurprise || "unavailable"}

CRITICAL PLAIN-LANGUAGE AND DE-DUPLICATION RULES:
1. NEVER USE INDICATOR NAMES OR VALUES:
   - Do NOT use SMA, EMA, RSI, MACD, "moving average", or "histogram" anywhere in your response.
   - Describe the price trend strictly using everyday words (e.g. "over the past month the price has mostly moved sideways", "it has risen steadily").
2. SHOW EACH FACT ONCE:
   - Do NOT repeat the company valuation (Market Cap), P/E ratio, or Beta in Strengths and Risks if they appear in Key Metrics.
   - Strengths must focus on business drivers (e.g. profitable operations, cash generation, balance sheet scale).
   - Risks must focus on business or valuation cautions (e.g. competitive pressures, consumer demand, economic shifts).
   - Key Metrics Explained provides a one-line plain English explanation of each reported number.
3. REWORD BETA:
   - Always explain beta as "tends to move a bit more (or less) than the overall market". Never use jargon.
4. NO BUY/SELL RECOMMENDATIONS:
   - Describe trade-offs, never advise to buy, sell, or hold.

Produce a structured JSON response matching the required schema:
{
  "summary": "2-3 balanced, beginner-friendly sentences",
  "strengths": ["2-4 points citing business facts without repeating P/E or Market Cap"],
  "risks": ["2-4 cautionary points citing business facts without repeating P/E or Market Cap"],
  "technical_outlook": "Everyday description of price trend in plain words. NEVER mention SMA, EMA, RSI, MACD, moving average, or histogram.",
  "key_metrics_explained": [
    { "metric": "name", "value": "value", "plainEnglish": "what this means" }
  ]
}
`.trim();

  const ai = new GoogleGenAI({ apiKey });
  const candidates = getCandidateModels();

  let lastErrorType: GeminiErrorType = "UNKNOWN_ERROR";
  let hasDailyExhaustionOnAny = false;
  let hasRateLimitOnAny = false;
  let has503OnAny = false;
  let attemptCounter = 0;

  for (const model of candidates) {
    attemptCounter++;
    const remainingMs = getRemainingMs();

    // Check if model is remembered as exhausted
    if (isModelExhausted(model)) {
      hasDailyExhaustionOnAny = true;
      logGeminiAttempt({
        route: routeName,
        model,
        attempt: attemptCounter,
        remainingMs,
        outcome: "skipped: model currently exhausted in cache",
      });
      continue;
    }

    // Check deadline budget before attempting this candidate
    if (remainingMs < 5000) {
      logGeminiAttempt({
        route: routeName,
        model,
        attempt: attemptCounter,
        remainingMs,
        outcome: "skipped: not enough time left",
      });
      break;
    }

    const timeout = Math.min(10000, remainingMs);

    try {
      const text = await callGeminiWithTimeout(
        ai,
        model,
        prompt,
        timeout,
        routeName,
        attemptCounter,
        remainingMs,
        systemInstruction
      );
      const parsed = parseAndValidateOutput(text);
      if (parsed.success) {
        return parsed.data;
      }

      // Schema validation failed: retry once if time permits
      const remainingRetry = getRemainingMs();
      if (remainingRetry >= 5000) {
        const timeoutRetry = Math.min(10000, remainingRetry);
        const textRetry = await callGeminiWithTimeout(
          ai,
          model,
          prompt,
          timeoutRetry,
          routeName,
          attemptCounter + 1,
          remainingRetry,
          systemInstruction
        );
        const parsedRetry = parseAndValidateOutput(textRetry);
        if (parsedRetry.success) {
          return parsedRetry.data;
        }
      }
    } catch (err: unknown) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const { type, isDaily } = extractHttpStatusAndType(err);
      lastErrorType = type;

      if (isDaily || type === "DAILY_QUOTA_EXCEEDED") {
        hasDailyExhaustionOnAny = true;
      } else if (type === "RATE_LIMITED") {
        hasRateLimitOnAny = true;
      } else if (type === "MODEL_UNAVAILABLE") {
        has503OnAny = true;
      }

      console.warn(
        `[Gemini Fallback] Model ${model} failed (${type}: ${sanitizeLog(rawMsg, apiKey)}). Moving to next model if available...`
      );
      // Fall through to next model in candidates chain
    }
  }

  // All candidate models failed or exhausted
  if (hasDailyExhaustionOnAny) {
    throw new GeminiAnalysisError(
      "AI explanations have reached their daily limit and return tomorrow. Numbers, charts and the history card still work.",
      "DAILY_QUOTA_EXCEEDED"
    );
  }

  if (hasRateLimitOnAny) {
    throw new GeminiAnalysisError("Try again in a few seconds", "RATE_LIMITED");
  }

  if (has503OnAny) {
    throw new GeminiAnalysisError("AI service is busy", "MODEL_UNAVAILABLE");
  }

  if (lastErrorType === "MISSING_KEY") {
    throw new GeminiAnalysisError(
      "Invalid Google Gemini API key. Please check your GEMINI_API_KEY in .env.local.",
      "MISSING_KEY"
    );
  }

  throw new GeminiAnalysisError("Something went wrong on our side.", "UNKNOWN_ERROR");
}

/**
 * Fallback generator for demo/local testing when no API key is provided.
 */
function generateSampleAnalysis(data: GroundTruthData): StockAnalysisOutput {
  if (data.market === "NG") {
    return {
      summary: `${data.companyName} (${data.symbol}) is a ${data.marketClassification || "listed"} company in the ${data.sector || "Nigerian"} sector, with a market valuation of about ${data.marketCap}. Over the past month, the share price has ${data.trend1mLabel || "mostly held steady"}. Prices are delayed, and days without a price change may be omitted from the historical feed.`,
      strengths: [
        `Valued at about ${data.marketCap}, giving it substantial corporate presence on the Nigerian Exchange.`,
        data.change52w && !data.change52w.startsWith("-")
          ? `Over the past 52 weeks, the share price has gained ${data.change52w}.`
          : `Admitted to the ${data.marketClassification || "NGX"}.`,
      ],
      risks: [
        `Company profit, revenue, and dividend records are not available on the free market data plan.`,
        data.biggestDropPastYear && !data.biggestDropPastYear.includes("Not enough")
          ? `Experienced a peak-to-trough price dip of around ${data.biggestDropPastYear} over the past year.`
          : `Days without price changes or trading activity may be missing from the price history.`,
      ],
      technical_outlook: `Over the past month, the price has ${data.trend1mLabel || "mostly moved sideways"}, and ${data.trend3mLabel || "traded in a steady band"}. Prices are delayed and unchanged trading days are not included in the feed.`,
      key_metrics_explained: [
        {
          metric: "Market Valuation",
          value: data.marketCap,
          plainEnglish: `The entire company is valued at about ${data.marketCap} across all issued shares.`,
        },
        {
          metric: "52-Week Range",
          value: data.week52Range || "Unavailable",
          plainEnglish: `The lowest and highest recorded prices the stock traded at over the past 52 weeks.`,
        },
        {
          metric: "Trading Volume",
          value: data.volume || "Recorded daily",
          plainEnglish: `Number of shares traded during the most recent recorded market session.`,
        },
        {
          metric: "Profit & Dividends",
          value: "Not available",
          plainEnglish: `Company earnings, profit margins, and dividend yields are not provided on the free data plan.`,
        },
      ],
    };
  }
  const trendText = data.recentTrendLabel
    ? `${data.recentTrendLabel.charAt(0).toUpperCase() + data.recentTrendLabel.slice(1)}, and is currently ${data.longTermTrendLabel || "trading near its recent average"}. Price momentum is ${data.momentumLabel || "balanced"}.`
    : `Over the past month the price has mostly moved sideways. Price momentum remains balanced without extreme swings.`;

  const pe = data.peRatio || "unavailable";
  const eps = data.epsTTM || "unavailable";
  const beta = data.beta || "1.00";
  const range = data.week52Range || "unavailable";
  const roe = data.roe || "unavailable";

  return {
    summary: `${data.companyName} (${data.symbol}) is currently priced at ${data.currentPrice}. The whole company is valued at about ${data.marketCap} and trades at about $${pe} for every $1 the company earns in a year.`,
    strengths: [
      `The company is valued at about ${data.marketCap}, providing deep financial stability and industry scale.`,
      `Consistently profitable, producing about ${eps} in profit per share over the past year.`,
      data.dividendYield && data.dividendYield !== "unavailable" && data.dividendYield !== "0.00%"
        ? `Pays cash back to shareholders with an annual dividend yield of about ${data.dividendYield}.`
        : `Reinvests all profits back into research, hiring, and expanding operations rather than paying cash out.`,
    ],
    risks: [
      `A Beta of ${beta} means the stock tends to move a bit ${parseFloat(beta) > 1 ? "more" : "less"} than the overall market.`,
      `Has traded between ${range} over the past year, reflecting normal market price swings.`,
      `Shifts in consumer demand or economic conditions could impact future revenue and profit margins.`,
    ],
    technical_outlook: trendText,
    key_metrics_explained: [
      {
        metric: "P/E Ratio",
        value: pe,
        plainEnglish: `You pay about $${pe} for every $1 the company earns in a year.`,
      },
      {
        metric: "Market Valuation",
        value: data.marketCap,
        plainEnglish: `The whole company is valued at about ${data.marketCap}.`,
      },
      {
        metric: "52-Week Range",
        value: range,
        plainEnglish: `The lowest and highest prices the stock traded at over the past 12 months.`,
      },
      {
        metric: "Return on Equity (ROE)",
        value: roe,
        plainEnglish: `Management turned each $100 of shareholder capital into about $${roe} of profit.`,
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// "What if I'd invested earlier?" AI Generator
// ---------------------------------------------------------------------------

export interface InvestedEarlierPromptData {
  symbol: string;
  companyName: string;
  amount: number;
  currentPrice: number;
  dataHistoryYears: number;
  market?: Market;
  currency?: "USD" | "NGN";
  scenarios: {
    "1Y": InvestmentScenario;
    "2Y"?: InvestmentScenario;
    "3Y": InvestmentScenario;
    "5Y": InvestmentScenario;
  };
}

export async function generateInvestedEarlierAI(
  data: InvestedEarlierPromptData,
  deadlineTimestamp?: number,
  routeName: string = "/api/invested-earlier"
): Promise<InvestedEarlierAIResponse> {
  const apiKey = getApiKey();
  const deadline = deadlineTimestamp ?? Date.now() + 25000;
  const getRemainingMs = () => deadline - Date.now();
  const isNg = data.market === "NG";
  const currSym = isNg ? "₦" : "$";

  if (!apiKey) {
    if (isDemoOrDevAllowed()) {
      return generateSampleInvestedEarlierAI(data);
    }
    throw new GeminiAnalysisError(
      "Google Gemini API key not configured. Add GEMINI_API_KEY in .env.local to enable AI analysis.",
      "MISSING_KEY"
    );
  }

  const formatScenario = (sc: InvestmentScenario) => {
    if (!sc.isAvailable) {
      return `${sc.periodLabel}: Not available (${sc.unavailableReason || "Company began trading more recently"})`;
    }
    return `
${sc.periodLabel} (Started on ${sc.startDate} at ${currSym}${sc.startPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}):
- Lump Sum: ${currSym}${sc.lumpSum.investedAmount.toLocaleString()} grew to ${currSym}${sc.lumpSum.valueToday.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (${sc.lumpSum.returnPct >= 0 ? "+" : ""}${sc.lumpSum.returnPct}%).
- Monthly Deposits: ${currSym}${sc.monthlyDca.monthlyDeposit.toLocaleString()}/mo across ${sc.monthlyDca.totalMonths} months (${currSym}${sc.monthlyDca.totalInvested.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} total invested) grew to ${currSym}${sc.monthlyDca.valueToday.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (${sc.monthlyDca.returnPct >= 0 ? "+" : ""}${sc.monthlyDca.returnPct}%).
- Worst Drop: Fell ${sc.drawdown.maxDropPct}% between ${sc.drawdown.peakDate} (${currSym}${sc.drawdown.peakPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}) and ${sc.drawdown.troughDate} (${currSym}${sc.drawdown.troughPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}). Recovery: ${sc.drawdown.recoveryExplanation}
    `.trim();
  };

  const scenarioDetails = isNg
    ? `
${formatScenario(data.scenarios["1Y"])}
${data.scenarios["2Y"] ? formatScenario(data.scenarios["2Y"]) : ""}
Note: 3-year and 5-year calculations are not available for Nigerian stocks on the free data plan (maximum history covers up to two years).
`.trim()
    : `
${formatScenario(data.scenarios["1Y"])}
${formatScenario(data.scenarios["3Y"])}
${formatScenario(data.scenarios["5Y"])}
`.trim();

  const ngExtraRules = isNg
    ? `
- All monetary amounts are in Nigerian Naira (₦). Never use dollar signs ($).
- Calculations are based strictly on share price changes; dividends are not included.
- Prices come from the free data plan. Days without a price change may be missing from the historical feed.
- Monthly buying puts in more money over time, so compare the percentages, not the amounts.
`
    : "";

  const prompt = `
You are StockLens AI, explaining historical investment results for ${data.companyName} (${data.symbol}) to a normal person (smart 15-year-old).
Write clear, short sentences. Absolutely no financial jargon without a one-line explanation.
Strictly ground your explanation in the numbers provided below.

VERIFIED CALCULATED NUMBERS:
- Symbol: ${data.symbol} (${data.companyName})
- Market: ${data.market || "US"}
- Current Price: ${currSym}${data.currentPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
- Base Amount Tested: ${currSym}${data.amount.toLocaleString()}
- Public Trading History: about ${data.dataHistoryYears} years

SCENARIO OUTCOMES:
${scenarioDetails}

RULES:
1. Use ONLY the numbers provided above.${ngExtraRules}
2. Avoid general claims or broad generalizations about investing strategies (do NOT say 'DCA is always better' or 'timing the market is impossible'). Only describe what happened with these exact numbers over these specific timeframes.
3. Compare lump sum vs fixed monthly in plain terms without declaring a "winner". Note that lump sum puts all money to work on Day 1, while monthly deposits spread purchases over time.
4. Highlight the biggest drop and how long it took to recover.
5. NEVER call any period the "best time to buy" or "worst time to buy". Never recommend buying, selling, or timing the market.
6. Emphasize: "Past performance does not predict the future."
7. Provide output in JSON matching:
{
  "summary": "...",
  "lumpVsMonthlyLesson": "...",
  "drawdownLesson": "...",
  "disclaimer": "Past performance does not predict the future. Informational only. Not financial advice."
}
`.trim();

  const ai = new GoogleGenAI({ apiKey });
  const candidates = getCandidateModels();

  let attemptCounter = 0;
  let hasDailyExhaustion = false;
  let hasRateLimit = false;

  for (const model of candidates) {
    attemptCounter++;
    const remainingMs = getRemainingMs();

    if (isModelExhausted(model)) {
      hasDailyExhaustion = true;
      logGeminiAttempt({
        route: routeName,
        model,
        attempt: attemptCounter,
        remainingMs,
        outcome: "skipped: model currently exhausted in cache",
      });
      continue;
    }

    if (remainingMs < 5000) {
      logGeminiAttempt({
        route: routeName,
        model,
        attempt: attemptCounter,
        remainingMs,
        outcome: "skipped: not enough time left",
      });
      break;
    }

    const timeout = Math.min(10000, remainingMs);

    try {
      const text = await callGeminiWithTimeout(ai, model, prompt, timeout, routeName, attemptCounter, remainingMs);
      const parsed = parseAndValidateInvestedEarlier(text);
      if (parsed.success) {
        return parsed.data;
      }

      // Retry once if time permits
      const remainingRetry = getRemainingMs();
      if (remainingRetry >= 5000) {
        const timeoutRetry = Math.min(10000, remainingRetry);
        const textRetry = await callGeminiWithTimeout(
          ai,
          model,
          prompt,
          timeoutRetry,
          routeName,
          attemptCounter + 1,
          remainingRetry
        );
        const parsedRetry = parseAndValidateInvestedEarlier(textRetry);
        if (parsedRetry.success) {
          return parsedRetry.data;
        }
      }
    } catch (err: unknown) {
      const { type, isDaily } = extractHttpStatusAndType(err);
      if (isDaily || type === "DAILY_QUOTA_EXCEEDED") {
        hasDailyExhaustion = true;
      } else if (type === "RATE_LIMITED") {
        hasRateLimit = true;
      }
      // Fall through to next model
    }
  }

  if (hasDailyExhaustion) {
    throw new GeminiAnalysisError(
      "AI explanations have reached their daily limit and return tomorrow. Numbers, charts and the history card still work.",
      "DAILY_QUOTA_EXCEEDED"
    );
  }

  if (hasRateLimit) {
    throw new GeminiAnalysisError("Try again in a few seconds", "RATE_LIMITED");
  }

  throw new GeminiAnalysisError("AI service is busy", "MODEL_UNAVAILABLE");
}

function parseAndValidateInvestedEarlier(text: string): { success: true; data: InvestedEarlierAIResponse } | { success: false } {
  try {
    const json = JSON.parse(text);
    const result = InvestedEarlierAISchema.safeParse(json);
    if (result.success) {
      return { success: true, data: result.data };
    }
    return { success: false };
  } catch {
    return { success: false };
  }
}

function generateSampleInvestedEarlierAI(data: InvestedEarlierPromptData): InvestedEarlierAIResponse {
  if (data.market === "NG") {
    const sc1 = data.scenarios["1Y"];
    const sc2 = data.scenarios["2Y"] && data.scenarios["2Y"].isAvailable ? data.scenarios["2Y"] : sc1;
    const formattedAmt = `₦${data.amount.toLocaleString()}`;

    return {
      summary: `If you had put ${formattedAmt} into ${data.companyName} 1 year ago, it would be worth about ₦${sc1.lumpSum.valueToday.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} today (${sc1.lumpSum.returnPct >= 0 ? "+" : ""}${sc1.lumpSum.returnPct.toFixed(1)}%). Over ${sc2.years} year${sc2.years > 1 ? "s" : ""}, that same initial ${formattedAmt} would be worth about ₦${sc2.lumpSum.valueToday.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} based on share price only.`,
      lumpVsMonthlyLesson: `Putting in a lump sum of ${formattedAmt} upfront put all money to work on Day 1, while putting in ${formattedAmt} every month spread your purchases across ${sc2.monthlyDca.totalMonths} months (totaling ₦${sc2.monthlyDca.totalInvested.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} invested). Monthly buying put in more money over time, so compare the percentages, not the amounts.`,
      drawdownLesson: `Investing is rarely a straight line up. Over the past ${sc2.years} year${sc2.years > 1 ? "s" : ""}, the biggest drop was around ${sc2.drawdown.maxDropPct.toFixed(1)}%. ${sc2.drawdown.recoveryExplanation}`,
      disclaimer: "Past performance does not predict the future. Based on share price only. Dividends are not included. Informational only. Not financial advice.",
    };
  }

  const sc1 = data.scenarios["1Y"];
  const sc5 = data.scenarios["5Y"].isAvailable ? data.scenarios["5Y"] : data.scenarios["3Y"].isAvailable ? data.scenarios["3Y"] : sc1;

  return {
    summary: `If you had put $${data.amount} into ${data.companyName} 1 year ago, it would be worth about $${sc1.lumpSum.valueToday.toFixed(2)} today (${sc1.lumpSum.returnPct >= 0 ? "+" : ""}${sc1.lumpSum.returnPct.toFixed(1)}%). Over ${sc5.years} years, that same initial $${data.amount} grew into about $${sc5.lumpSum.valueToday.toFixed(2)}.`,
    lumpVsMonthlyLesson: `Putting in a lump sum of $${data.amount} upfront took immediate advantage of early price levels, while putting in $${data.amount} every month spread your risk across ${sc5.monthlyDca.totalMonths} separate purchases, totaling $${sc5.monthlyDca.totalInvested.toFixed(2)} invested.`,
    drawdownLesson: `Investing is rarely a straight line up. Over the past ${sc5.years} years, the biggest drop was around ${sc5.drawdown.maxDropPct.toFixed(1)}%. ${sc5.drawdown.recoveryExplanation}`,
    disclaimer: "Past performance does not predict the future. Informational only. Not financial advice.",
  };
}

/**
 * Generates an objective, plain-language comparison between two stocks via Gemini.
 * Follows multi-model fallback chain, shared 25-second deadline, and strict no-jargon/no-winner rules.
 */
export async function generateStockComparisonAI(
  stockA: StockCompareMetrics,
  stockB: StockCompareMetrics,
  deadlineTimestamp: number,
  routeName: string = "/api/compare"
): Promise<StockCompareAIResponse> {
  const apiKey = getApiKey();

  if (!apiKey) {
    if (isDemoOrDevAllowed()) {
      return generateSampleStockCompareAI(stockA, stockB);
    }
    throw new GeminiAnalysisError(
      "Gemini API key is not configured.",
      "MISSING_KEY"
    );
  }

  const ai = new GoogleGenAI({ apiKey });
  const candidates = getCandidateModels();

  let hasDailyExhaustion = false;
  let hasRateLimit = false;
  let attemptCounter = 0;

  const isCrossMarket = stockA.market !== stockB.market;
  const isNgA = stockA.market === "NG";
  const isNgB = stockB.market === "NG";

  const contextNotes: string[] = [];
  if (isCrossMarket) {
    contextNotes.push(
      "- CROSS-MARKET NOTICE: These two companies trade on different exchanges with different currencies (US Dollar and Nigerian Naira). Currencies differ and exchange-rate changes are not included. DO NOT compare raw share prices or currency amounts. SIZES ARE NOT COMPARED ACROSS MARKETS: State ONCE in the comparison summary that market sizes are not compared across markets because their currencies differ. Hide all market-cap amounts and size labels entirely."
    );
  }
  if (isNgA || isNgB) {
    contextNotes.push(
      "- NIGERIAN MARKET NOTICE: All Nigerian currency amounts must use ₦ (never $). Dividend yield and profit data are not available for Nigerian stocks on the free data plan. Prices come from the free data plan; days without a price change may be omitted from price history."
    );
  }

  const prompt = `
You are a calm, objective financial educator writing for regular people (like a smart 15-year-old).
Explain the main key differences between these two companies.

COMPANY A: ${stockA.companyName} (${stockA.symbol})
- Market: ${stockA.market || "US"} (${stockA.currency || "USD"})
${isCrossMarket ? "- Valuation / Size: Not compared across markets" : `- Valuation / Size: ${stockA.companySizeWords}`}
- Sector: ${stockA.sector || "General"}
- 1-Year Price Return: ${stockA.return1Y !== null ? `${stockA.return1Y >= 0 ? "+" : ""}${stockA.return1Y.toFixed(1)}%` : "Not enough 1Y data"}
- Cash Dividends: ${stockA.dividendLabel}
- Volatility / Ups & Downs: ${stockA.upsAndDownsLabel}${stockA.maxDrawdownPct !== null ? ` (-${stockA.maxDrawdownPct.toFixed(1)}% deepest drop over the past year)` : ""}
- Yearly Price Position: ${stockA.pricePositionLabel}

COMPANY B: ${stockB.companyName} (${stockB.symbol})
- Market: ${stockB.market || "US"} (${stockB.currency || "USD"})
${isCrossMarket ? "- Valuation / Size: Not compared across markets" : `- Valuation / Size: ${stockB.companySizeWords}`}
- Sector: ${stockB.sector || "General"}
- 1-Year Price Return: ${stockB.return1Y !== null ? `${stockB.return1Y >= 0 ? "+" : ""}${stockB.return1Y.toFixed(1)}%` : "Not enough 1Y data"}
- Cash Dividends: ${stockB.dividendLabel}
- Volatility / Ups & Downs: ${stockB.upsAndDownsLabel}${stockB.maxDrawdownPct !== null ? ` (-${stockB.maxDrawdownPct.toFixed(1)}% deepest drop over the past year)` : ""}
- Yearly Price Position: ${stockB.pricePositionLabel}

${contextNotes.join("\n")}

STRICT PLAIN-LANGUAGE AND COMPARISON RULES:
1. DO NOT quote live fluctuating share prices. Focus on relative percentage performance, dividends, volatility, and sector characteristics.
2. NEVER declare a "winner" or say one stock is "better" or a "buy". Describe differences and characteristics neutrally.
3. ${isCrossMarket ? 'SIZES ARE NOT COMPARED ACROSS MARKETS: State once in the summary that company sizes are not compared across markets due to differing currencies. Do NOT mention market-cap amounts or size labels.' : 'Use ₦ for Nigerian stocks and $ for US stocks.'}
4. Use COMPANY NAMES (${stockA.companyName} and ${stockB.companyName})—never use "left" or "right" or "Stock A" / "Stock B".
5. NO technical indicator names or jargon: NEVER use SMA, EMA, RSI, MACD, beta, moving average, or histogram.
6. Format every percentage with exactly one decimal place (e.g. +24.2%, -4.9%).
7. Sectors must be in sentence case.
8. DO NOT phrase the takeaway as a choice between the two (do NOT say "choose X if... or Y if..."). Summarize their distinct profiles objectively.
9. Provide 2 to 4 key differences between the companies.
10. Must include mandatory disclaimer: ${
    isCrossMarket
      ? '"Informational only. Not financial advice. Currencies differ and exchange-rate changes are not included. Past performance does not predict the future."'
      : '"Informational only. Not financial advice. Past performance does not predict the future."'
  }

Respond strictly in valid JSON matching this schema:
{
  "summary": "2-3 plain-language sentences highlighting the main profile differences without live prices, winners, or cross-market size comparisons.${isCrossMarket ? " State once that sizes are not compared across markets." : ""}",
  "tradeOffs": ["key difference 1", "key difference 2", "key difference 3"],
  "takeaway": "balanced objective takeaway for normal people without phrasing as a choice between the two",
  "disclaimer": "${isCrossMarket ? "Informational only. Not financial advice. Currencies differ and exchange-rate changes are not included. Past performance does not predict the future." : "Informational only. Not financial advice. Past performance does not predict the future."}"
}
`.trim();

  for (const model of candidates) {
    attemptCounter++;
    const remainingMs = deadlineTimestamp - Date.now();

    if (isModelExhausted(model)) {
      logGeminiAttempt({
        route: routeName,
        model,
        attempt: attemptCounter,
        remainingMs,
        outcome: "skipped: model currently exhausted in cache",
      });
      continue;
    }

    if (remainingMs < 5000) {
      logGeminiAttempt({
        route: routeName,
        model,
        attempt: attemptCounter,
        remainingMs,
        outcome: "skipped: not enough time left",
      });
      break;
    }

    const timeout = Math.min(10000, remainingMs);

    try {
      const text = await callGeminiWithTimeout(ai, model, prompt, timeout, routeName, attemptCounter, remainingMs);
      const parsed = parseAndValidateCompare(text);
      if (parsed.success) {
        return parsed.data;
      }
    } catch (err: unknown) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const { type, isDaily, retryDelayMs } = extractHttpStatusAndType(err);
      if (isDaily || type === "DAILY_QUOTA_EXCEEDED") {
        hasDailyExhaustion = true;
        markModelExhausted(model, "daily", retryDelayMs);
      } else if (type === "RATE_LIMITED") {
        hasRateLimit = true;
        markModelExhausted(model, "rate", retryDelayMs);
      } else if (type === "MODEL_UNAVAILABLE") {
        markModelExhausted(model, "unavailable");
      }

      console.warn(
        `[Gemini Fallback] Model ${model} failed in ${routeName} (${type}: ${sanitizeLog(rawMsg, apiKey)}). Moving to next model if available...`
      );
    }
  }

  if (hasDailyExhaustion) {
    throw new GeminiAnalysisError(
      "AI explanations have reached their daily limit and return tomorrow. Numbers, charts and the history card still work.",
      "DAILY_QUOTA_EXCEEDED"
    );
  }

  if (hasRateLimit) {
    throw new GeminiAnalysisError("Try again in a few seconds", "RATE_LIMITED");
  }

  throw new GeminiAnalysisError("AI service is busy", "MODEL_UNAVAILABLE");
}

function parseAndValidateCompare(text: string): { success: true; data: StockCompareAIResponse } | { success: false } {
  try {
    const json = JSON.parse(text);
    const result = StockCompareAISchema.safeParse(json);
    if (result.success) {
      return { success: true, data: result.data };
    }
    return { success: false };
  } catch {
    return { success: false };
  }
}

function generateSampleStockCompareAI(
  stockA: StockCompareMetrics,
  stockB: StockCompareMetrics
): StockCompareAIResponse {
  const isCrossMarket = stockA.market !== stockB.market;
  const isNgA = stockA.market === "NG";
  const isNgB = stockB.market === "NG";

  const tradeOffs: string[] = [];

  if (!isCrossMarket && stockA.companySizeWords && stockB.companySizeWords) {
    tradeOffs.push(
      `Company Size: ${stockA.companyName} is valued as a ${stockA.companySizeWords.toLowerCase()}, while ${stockB.companyName} is valued as a ${stockB.companySizeWords.toLowerCase()}.`
    );
  }

  if (stockA.sector && stockB.sector && stockA.sector !== stockB.sector) {
    tradeOffs.push(
      `Sectors: ${stockA.companyName} operates in ${stockA.sector}, whereas ${stockB.companyName} operates in ${stockB.sector}.`
    );
  }

  if (isNgA || isNgB) {
    tradeOffs.push(
      `Dividends: Dividend yield records for Nigerian stocks are not available on the free data plan.`
    );
  } else {
    const paysA = (stockA.dividendYield || 0) > 0;
    const paysB = (stockB.dividendYield || 0) > 0;
    tradeOffs.push(
      paysA !== paysB
        ? `Dividends: ${paysA ? stockA.companyName : stockB.companyName} pays cash dividends (${paysA ? stockA.dividendLabel : stockB.dividendLabel}), whereas ${paysA ? stockB.companyName : stockA.companyName} reinvests all profits back into expanding operations.`
        : `Dividends: ${paysA ? "Both companies distribute cash dividends to shareholders." : "Neither company pays cash dividends, choosing to fund ongoing growth instead."}`
    );
  }

  tradeOffs.push(
    `Price Swings: ${stockA.companyName}'s volatility over the past year is rated as ${stockA.upsAndDownsLabel.toLowerCase()}${stockA.maxDrawdownPct !== null ? ` (-${stockA.maxDrawdownPct.toFixed(1)}% deepest dip)` : ""}, compared to ${stockB.upsAndDownsLabel.toLowerCase()}${stockB.maxDrawdownPct !== null ? ` (-${stockB.maxDrawdownPct.toFixed(1)}% deepest dip)` : ""} for ${stockB.companyName}.`
  );

  const retAStr = stockA.return1Y !== null ? `${stockA.return1Y >= 0 ? "+" : ""}${stockA.return1Y.toFixed(1)}%` : "steady trend";
  const retBStr = stockB.return1Y !== null ? `${stockB.return1Y >= 0 ? "+" : ""}${stockB.return1Y.toFixed(1)}%` : "steady trend";

  const summary = isCrossMarket
    ? `${stockA.companyName} and ${stockB.companyName} trade in different markets and currencies, so market sizes are not compared across markets. Over the past year, ${stockA.companyName} returned ${retAStr} with a ${stockA.upsAndDownsLabel.toLowerCase()} rating, while ${stockB.companyName} returned ${retBStr} with a ${stockB.upsAndDownsLabel.toLowerCase()} rating.`
    : `${stockA.companyName} and ${stockB.companyName} represent two distinct market profiles. Over the past year, ${stockA.companyName} returned ${retAStr} with a ${stockA.upsAndDownsLabel.toLowerCase()} rating, while ${stockB.companyName} returned ${retBStr} with a ${stockB.upsAndDownsLabel.toLowerCase()} rating.`;

  const takeaway = isCrossMarket
    ? "Because these stocks trade in different currencies, evaluate them on their business fundamentals, relative percentage returns, and volatility rather than comparing market sizes or share prices."
    : "Both companies exhibit distinct operating profiles, reflecting differences in their industry sectors, dividend distribution, and price volatility over the past year.";

  return {
    summary,
    tradeOffs,
    takeaway,
    disclaimer: isCrossMarket
      ? "Informational only. Not financial advice. Currencies differ and exchange-rate changes are not included. Past performance does not predict the future."
      : "Informational only. Not financial advice. Past performance does not predict the future.",
  };
}
