/**
 * Pure, typed financial and stock analytics helpers.
 * Built for everyday investors and beginners with plain-language interpretations.
 */
import type { CandleDataPoint, Market } from "@/types/stock";
import type { StockAnalysisOutput, GroundTruthData } from "@/types/analysis";

/**
 * Converts a string to Sentence case (e.g. "INDUSTRIAL GOODS" -> "Industrial goods").
 */
export function toSentenceCase(str?: string | null): string {
  if (!str) return "";
  const trimmed = str.trim();
  if (!trimmed) return "";
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1).toLowerCase();
}

export interface CompanySizeInfo {
  label: "Giant" | "Large" | "Medium" | "Small";
  rawCapMillions: number | null;
  formattedCap: string;
  explanation: string;
}

export interface PricePositionInfo {
  label: "Near its yearly low" | "In the middle" | "Near its yearly high" | "Unavailable";
  positionPct: number | null; // 0 (at 52w low) to 100 (at 52w high)
  low52: number | null;
  high52: number | null;
  currentPrice: number;
  explanation: string;
}

export interface VolatilityInfo {
  label: "Calm" | "Moderate" | "Bumpy" | "Not enough history yet";
  maxDrawdownPct: number | null;
  beta: number | null;
  explanation: string;
}

export interface DividendInfo {
  pays: boolean;
  yieldPct: number | null;
  label: string;
  explanation: string;
}

export interface AtAGlanceOverview {
  companySize: CompanySizeInfo;
  pricePosition: PricePositionInfo;
  volatility: VolatilityInfo;
  dividend: DividendInfo;
}

/**
 * Calculates company size category and plain-language explanation based on Market Capitalization.
 * Supports both US Equities (in Millions USD) and Nigerian Equities (NGX in NGN).
 *
 * US Thresholds:
 * - < $2B: Small cap
 * - $2B to $10B: Medium cap
 * - $10B to $200B: Large cap
 * - > $200B: Giant cap (Mega cap)
 *
 * NGX Thresholds (in Nigerian Naira):
 * - Giant: above ₦5 trillion (> 5,000,000,000,000)
 * - Large: ₦1 trillion to ₦5 trillion (1,000,000,000,000 to 5,000,000,000,000)
 * - Medium: ₦100 billion to ₦1 trillion (100,000,000,000 to 1,000,000,000,000)
 * - Small: below ₦100 billion (< 100,000,000,000)
 */
export function getCompanySize(
  marketCap: number | null,
  market: Market = "US"
): CompanySizeInfo {
  if (marketCap === null || marketCap <= 0) {
    return {
      label: "Medium",
      rawCapMillions: null,
      formattedCap: "Unavailable",
      explanation: "Market valuation data is not currently reported.",
    };
  }

  if (market === "NG") {
    // NGX Market Cap Bands:
    // - Giant: above ₦5 trillion (> 5,000,000,000,000)
    // - Large: ₦1 trillion to ₦5 trillion (1,000,000,000,000 to 5,000,000,000,000)
    // - Medium: ₦100 billion to ₦1 trillion (100,000,000,000 to 1,000,000,000,000)
    // - Small: below ₦100 billion (< 100,000,000,000)
    let formatted = "";
    if (marketCap >= 1_000_000_000_000) {
      formatted = `₦${(marketCap / 1_000_000_000_000).toFixed(2)} trillion`;
    } else if (marketCap >= 1_000_000_000) {
      formatted = `₦${(marketCap / 1_000_000_000).toFixed(2)} billion`;
    } else {
      formatted = `₦${(marketCap / 1_000_000).toFixed(2)} million`;
    }

    if (marketCap >= 5_000_000_000_000) {
      return {
        label: "Giant",
        rawCapMillions: marketCap,
        formattedCap: formatted,
        explanation: `Valued at ${formatted}. One of the largest corporate giants on the Nigerian Exchange (NGX).`,
      };
    }
    if (marketCap >= 1_000_000_000_000) {
      return {
        label: "Large",
        rawCapMillions: marketCap,
        formattedCap: formatted,
        explanation: `Valued at ${formatted}. A major tier-one Nigerian corporation with significant market presence.`,
      };
    }
    if (marketCap >= 100_000_000_000) {
      return {
        label: "Medium",
        rawCapMillions: marketCap,
        formattedCap: formatted,
        explanation: `Valued at ${formatted}. An established mid-sized Nigerian enterprise.`,
      };
    }
    return {
      label: "Small",
      rawCapMillions: marketCap,
      formattedCap: formatted,
      explanation: `Valued at ${formatted}. A smaller company on the exchange.`,
    };
  }

  // US Equities (in Millions USD)
  let formatted = "";
  if (marketCap >= 1000000) {
    formatted = `$${(marketCap / 1000000).toFixed(2)} trillion`;
  } else if (marketCap >= 1000) {
    formatted = `$${(marketCap / 1000).toFixed(2)} billion`;
  } else {
    formatted = `$${marketCap.toFixed(2)} million`;
  }

  if (marketCap >= 200000) {
    return {
      label: "Giant",
      rawCapMillions: marketCap,
      formattedCap: formatted,
      explanation: `Valued at ${formatted}. One of the most massive, well-established corporations in the world.`,
    };
  }

  if (marketCap >= 10000) {
    return {
      label: "Large",
      rawCapMillions: marketCap,
      formattedCap: formatted,
      explanation: `Valued at ${formatted}. A major industry leader with significant scale and resources.`,
    };
  }

  if (marketCap >= 2000) {
    return {
      label: "Medium",
      rawCapMillions: marketCap,
      formattedCap: formatted,
      explanation: `Valued at ${formatted}. An established mid-sized business with potential for continued expansion.`,
    };
  }

  return {
    label: "Small",
    rawCapMillions: marketCap,
    formattedCap: formatted,
    explanation: `Valued at ${formatted}. A smaller company, which often means higher growth opportunities but larger price swings.`,
  };
}

/**
 * Determines where the current stock price sits relative to its 52-week trading corridor.
 */
export function getPricePosition(
  currentPrice: number,
  low52: number | null,
  high52: number | null,
  market: Market = "US"
): PricePositionInfo {
  const sym = market === "NG" ? "₦" : "$";
  const fmt = (n: number) =>
    `${sym}${n.toLocaleString(undefined, {
      minimumFractionDigits: market === "NG" ? 0 : 2,
      maximumFractionDigits: 2,
    })}`;

  if (
    low52 === null ||
    high52 === null ||
    high52 <= low52 ||
    currentPrice <= 0
  ) {
    return {
      label: "Unavailable",
      positionPct: null,
      low52,
      high52,
      currentPrice,
      explanation: "52-week price range is not currently available.",
    };
  }

  // Calculate percentage within the range (0% = at low, 100% = at high)
  const clampedPrice = Math.max(low52, Math.min(high52, currentPrice));
  const ratio = (clampedPrice - low52) / (high52 - low52);
  const positionPct = Math.round(ratio * 100);

  if (ratio <= 0.33) {
    return {
      label: "Near its yearly low",
      positionPct,
      low52,
      high52,
      currentPrice,
      explanation: `Trading at ${fmt(currentPrice)}, which is in the bottom third of its 52-week range (${fmt(low52)} - ${fmt(high52)}).`,
    };
  }

  if (ratio >= 0.67) {
    return {
      label: "Near its yearly high",
      positionPct,
      low52,
      high52,
      currentPrice,
      explanation: `Trading at ${fmt(currentPrice)}, which is in the top third of its 52-week range (${fmt(low52)} - ${fmt(high52)}).`,
    };
  }

  return {
    label: "In the middle",
    positionPct,
    low52,
    high52,
    currentPrice,
    explanation: `Trading at ${fmt(currentPrice)}, right around the midpoint of its 52-week range (${fmt(low52)} - ${fmt(high52)}).`,
  };
}

/**
 * Calculates price stability (Ups and downs) from historical candles or beta.
 * Calm: Max drop < 15% (or Beta < 0.85)
 * Moderate: Max drop 15% - 30% (or Beta 0.85 - 1.3)
 * Bumpy: Max drop > 30% (or Beta > 1.3)
 */
/**
 * Calculates price stability (Ups and downs) from historical candles.
 * Computes deepest peak-to-trough drop over the past 1 year for both US and NG.
 * Calm: Max drop < 15%
 * Moderate: Max drop 15% - 30%
 * Bumpy: Max drop > 30%
 * Never uses beta as the label.
 */
export function getVolatility(
  candles: CandleDataPoint[],
  beta: number | null,
  market: Market = "US"
): VolatilityInfo {
  if (!candles || candles.length < 2) {
    return {
      label: "Not enough history yet",
      maxDrawdownPct: null,
      beta: null,
      explanation:
        market === "NG"
          ? "Historical price data is loading or not yet available for this stock."
          : "Historical price data is not yet available for this stock.",
    };
  }

  // Filter to the past 1 year of closes
  const latestBar = candles[candles.length - 1];
  const latestTimeSec =
    typeof latestBar.time === "number"
      ? latestBar.time
      : Math.floor(new Date(latestBar.time).getTime() / 1000);
  const oneYearAgoSec = latestTimeSec - 365 * 86_400;

  // Step-series rule: use last known close on or before oneYearAgoSec
  let priorBar: CandleDataPoint | null = null;
  const yearBars: CandleDataPoint[] = [];

  for (const c of candles) {
    const t = typeof c.time === "number" ? c.time : Math.floor(new Date(c.time).getTime() / 1000);
    if (t <= oneYearAgoSec) {
      priorBar = c;
    } else {
      yearBars.push(c);
    }
  }

  const calcBars = priorBar ? [priorBar, ...yearBars] : yearBars.length > 0 ? yearBars : candles;

  if (calcBars.length < 2) {
    return {
      label: "Not enough history yet",
      maxDrawdownPct: null,
      beta: null,
      explanation: "Not enough price history over the past year to measure price swings.",
    };
  }

  // Compute biggest peak-to-trough drop over the past year from the closes
  let peak = -Infinity;
  let maxDrawdown = 0;

  for (const c of calcBars) {
    if (c.close > peak) {
      peak = c.close;
    }
    if (peak > 0) {
      const drawdown = (peak - c.close) / peak;
      if (drawdown > maxDrawdown) {
        maxDrawdown = drawdown;
      }
    }
  }

  const maxDrawdownPct = Math.round(maxDrawdown * 1000) / 10;

  // Consistent bands across At-a-glance, Compare, AI comparison, and Quick Answers
  if (maxDrawdownPct < 15) {
    return {
      label: "Calm",
      maxDrawdownPct,
      beta: null,
      explanation: `Price swings have been relatively gentle over the past year, with the biggest drop around ${maxDrawdownPct.toFixed(1)}% from its peak.`,
    };
  }
  if (maxDrawdownPct <= 30) {
    return {
      label: "Moderate",
      maxDrawdownPct,
      beta: null,
      explanation: `Experienced regular ups and downs over the past year, with a peak-to-trough dip of ${maxDrawdownPct.toFixed(1)}%.`,
    };
  }
  return {
    label: "Bumpy",
    maxDrawdownPct,
    beta: null,
    explanation: `Noticed significant volatility over the past year, having experienced a sharp dip of ${maxDrawdownPct.toFixed(1)}% from its peak.`,
  };
}

/**
 * Determines whether the company pays cash dividends to shareholders.
 */
export function getDividendStatus(
  yieldPct: number | null,
  market: Market = "US"
): DividendInfo {
  if (market === "NG") {
    return {
      pays: false,
      yieldPct: null,
      label: "Not available",
      explanation: "Dividend data not available for Nigerian stocks on the free plan.",
    };
  }

  if (yieldPct !== null && yieldPct > 0.05) {
    return {
      pays: true,
      yieldPct,
      label: `Yes (${yieldPct.toFixed(2)}% / yr)`,
      explanation: `The company pays an estimated ${yieldPct.toFixed(2)}% of the share price back to investors as cash each year.`,
    };
  }

  return {
    pays: false,
    yieldPct: 0,
    label: "No",
    explanation: "The company reinvests all profits back into expanding the business rather than paying cash to shareholders.",
  };
}

/**
 * Generates the complete 4-metric At-a-glance overview.
 */
export function computeAtAGlanceOverview(params: {
  marketCapMillions: number | null;
  currentPrice: number;
  low52: number | null;
  high52: number | null;
  candles: CandleDataPoint[];
  beta: number | null;
  dividendYield: number | null;
  market?: Market;
}): AtAGlanceOverview {
  const m = params.market || "US";
  return {
    companySize: getCompanySize(params.marketCapMillions, m),
    pricePosition: getPricePosition(params.currentPrice, params.low52, params.high52, m),
    volatility: getVolatility(params.candles, params.beta, m),
    dividend: getDividendStatus(params.dividendYield, m),
  };
}

// ---------------------------------------------------------------------------
// "What if I'd invested earlier?" Analytics
// ---------------------------------------------------------------------------

export interface DrawdownRecoveryInfo {
  maxDropPct: number; // e.g. 24.5%
  peakPrice: number;
  peakDate: string;
  troughPrice: number;
  troughDate: string;
  isRecovered: boolean;
  recoveryDays: number | null;
  recoveryExplanation: string;
}

export interface InvestmentScenario {
  periodKey: "1Y" | "2Y" | "3Y" | "5Y";
  periodLabel: "1 year ago" | "2 years ago" | "3 years ago" | "5 years ago";
  years: number;
  isAvailable: boolean;
  unavailableReason?: string;
  startDate: string;
  startPrice: number;
  currentPrice: number;

  // Lump sum ($X or ₦X invested once on start date)
  lumpSum: {
    investedAmount: number;
    sharesBought: number;
    valueToday: number;
    totalProfit: number;
    returnPct: number;
  };

  // Fixed monthly investment ($X or ₦X deposited each month over the period)
  monthlyDca: {
    monthlyDeposit: number;
    totalMonths: number;
    totalInvested: number;
    sharesBought: number;
    valueToday: number;
    totalProfit: number;
    returnPct: number;
  };

  // Drawdown & recovery
  drawdown: DrawdownRecoveryInfo;
}

export interface InvestedEarlierAnalysis {
  symbol: string;
  amount: number;
  currentPrice: number;
  dataHistoryYears: number;
  hasFullFiveYears: boolean;
  historyNotice?: string;
  market?: Market;
  currency?: "USD" | "NGN";
  notes?: string[];
  scenarios: {
    "1Y": InvestmentScenario;
    "2Y"?: InvestmentScenario;
    "3Y": InvestmentScenario;
    "5Y": InvestmentScenario;
  };
}

/**
 * Normalizes candle time to Unix seconds regardless of whether it was stored as number or ISO string.
 */
export function toUnixSec(time: string | number): number {
  if (typeof time === "number") return time;
  const parsed = Math.floor(new Date(time).getTime() / 1000);
  return isNaN(parsed) ? 0 : parsed;
}

/**
 * Finds the first trading candle on or immediately after target timestamp.
 * Gracefully accounts for weekends, market holidays, and closures.
 */
export function findCandleOnOrAfter(
  candles: CandleDataPoint[],
  targetSec: number
): CandleDataPoint | null {
  if (!candles || candles.length === 0) return null;
  for (const c of candles) {
    if (toUnixSec(c.time) >= targetSec) {
      return c;
    }
  }
  return null;
}

/**
 * Calculates max peak-to-trough drop and recovery time for a slice of daily candles.
 */
export function calculateDrawdownAndRecovery(
  periodCandles: CandleDataPoint[],
  currentPrice: number
): DrawdownRecoveryInfo {
  if (!periodCandles || periodCandles.length < 2) {
    return {
      maxDropPct: 0,
      peakPrice: currentPrice,
      peakDate: "N/A",
      troughPrice: currentPrice,
      troughDate: "N/A",
      isRecovered: true,
      recoveryDays: 0,
      recoveryExplanation: "Price stayed stable over this timeframe.",
    };
  }

  let runningPeak = periodCandles[0].close;
  let runningPeakTime = toUnixSec(periodCandles[0].time);

  let maxDrop = 0;
  let worstPeak = runningPeak;
  let worstPeakTime = runningPeakTime;
  let worstTrough = runningPeak;
  let worstTroughTime = runningPeakTime;

  for (const c of periodCandles) {
    const cTime = toUnixSec(c.time);
    if (c.close > runningPeak) {
      runningPeak = c.close;
      runningPeakTime = cTime;
    } else if (runningPeak > 0) {
      const drop = (runningPeak - c.close) / runningPeak;
      if (drop > maxDrop) {
        maxDrop = drop;
        worstPeak = runningPeak;
        worstPeakTime = runningPeakTime;
        worstTrough = c.close;
        worstTroughTime = cTime;
      }
    }
  }

  const maxDropPct = Math.round(maxDrop * 1000) / 10;
  const peakDateStr = new Date(worstPeakTime * 1000).toISOString().split("T")[0];
  const troughDateStr = new Date(worstTroughTime * 1000).toISOString().split("T")[0];

  // Did the stock price recover back to worstPeak after worstTroughTime?
  const recoveryCandle = periodCandles.find(
    (c) => toUnixSec(c.time) > worstTroughTime && c.close >= worstPeak
  );

  if (recoveryCandle) {
    const recoveryDays = Math.round((toUnixSec(recoveryCandle.time) - worstTroughTime) / 86400);
    let recoveryExplanation = "";
    if (recoveryDays <= 30) {
      recoveryExplanation = `Quickly bounced back in about ${recoveryDays} days.`;
    } else if (recoveryDays <= 365) {
      const months = Math.max(1, Math.round(recoveryDays / 30.4));
      recoveryExplanation = `Took about ${months} month${months > 1 ? "s" : ""} to climb back to its previous high.`;
    } else {
      const years = (recoveryDays / 365).toFixed(1);
      recoveryExplanation = `Took about ${years} years to recover back to its peak.`;
    }

    return {
      maxDropPct,
      peakPrice: worstPeak,
      peakDate: peakDateStr,
      troughPrice: worstTrough,
      troughDate: troughDateStr,
      isRecovered: true,
      recoveryDays,
      recoveryExplanation,
    };
  }

  // Not yet recovered
  const currentDropPct = worstPeak > 0 ? Math.round(((worstPeak - currentPrice) / worstPeak) * 1000) / 10 : 0;
  return {
    maxDropPct,
    peakPrice: worstPeak,
    peakDate: peakDateStr,
    troughPrice: worstTrough,
    troughDate: troughDateStr,
    isRecovered: false,
    recoveryDays: null,
    recoveryExplanation: currentDropPct > 0
      ? `Has not yet climbed back to that peak (currently ${currentDropPct}% below it).`
      : "Currently re-testing its peak high.",
  };
}

/**
 * Computes a single scenario (1, 3, or 5 years) for lump sum vs fixed monthly DCA.
 */
export function computeScenario(
  candles: CandleDataPoint[],
  years: 1 | 3 | 5,
  amount: number,
  currentPrice: number,
  refDate: Date
): InvestmentScenario {
  const periodKey = `${years}Y` as const;
  const periodLabel: "1 year ago" | "3 years ago" | "5 years ago" =
    years === 1 ? "1 year ago" : years === 3 ? "3 years ago" : "5 years ago";

  const targetDate = new Date(refDate);
  targetDate.setFullYear(refDate.getFullYear() - years);
  const targetSec = Math.floor(targetDate.getTime() / 1000);

  const earliestCandle = candles[0];
  const earliestSec = earliestCandle ? toUnixSec(earliestCandle.time) : 0;

  // If earliest candle started after targetDate + 14 days, historical data doesn't span this far
  if (!earliestCandle || earliestSec > targetSec + 14 * 86400) {
    const earliestDateStr = earliestCandle
      ? new Date(earliestSec * 1000).toISOString().split("T")[0]
      : "unknown";
    return {
      periodKey,
      periodLabel,
      years,
      isAvailable: false,
      unavailableReason: `Only has trading history back to ${earliestDateStr}.`,
      startDate: targetDate.toISOString().split("T")[0],
      startPrice: currentPrice,
      currentPrice,
      lumpSum: { investedAmount: amount, sharesBought: 0, valueToday: amount, totalProfit: 0, returnPct: 0 },
      monthlyDca: { monthlyDeposit: amount, totalMonths: 0, totalInvested: 0, sharesBought: 0, valueToday: 0, totalProfit: 0, returnPct: 0 },
      drawdown: { maxDropPct: 0, peakPrice: currentPrice, peakDate: "N/A", troughPrice: currentPrice, troughDate: "N/A", isRecovered: true, recoveryDays: 0, recoveryExplanation: "Data not available." },
    };
  }

  // One shared start-date rule: start price = last known close on or before targetSec, label with targetDate
  const startCandle = findLastCloseOnOrBefore(candles, targetSec) || earliestCandle;
  const startPrice = startCandle.close;
  const startDateStr = targetDate.toISOString().split("T")[0];

  // 1. Lump Sum
  const lumpShares = startPrice > 0 ? amount / startPrice : 0;
  const lumpValueToday = Math.round(lumpShares * currentPrice * 100) / 100;
  const lumpProfit = Math.round((lumpValueToday - amount) * 100) / 100;
  const lumpReturnPct = amount > 0 ? Math.round(((lumpValueToday - amount) / amount) * 1000) / 10 : 0;

  // 2. Monthly Dollar-Cost Averaging (DCA)
  // Deposit $amount every month from targetDate to refDate
  const totalMonths = years * 12;
  let totalDcaShares = 0;
  let monthsContributed = 0;

  for (let m = 0; m < totalMonths; m++) {
    const mDate = new Date(targetDate);
    mDate.setMonth(targetDate.getMonth() + m);
    const mSec = Math.floor(mDate.getTime() / 1000);
    const candle = findCandleOnOrAfter(candles, mSec);
    if (candle && toUnixSec(candle.time) <= Math.floor(refDate.getTime() / 1000)) {
      if (candle.close > 0) {
        totalDcaShares += amount / candle.close;
        monthsContributed++;
      }
    }
  }

  const dcaInvested = amount * monthsContributed;
  const dcaValueToday = Math.round(totalDcaShares * currentPrice * 100) / 100;
  const dcaProfit = Math.round((dcaValueToday - dcaInvested) * 100) / 100;
  const dcaReturnPct = dcaInvested > 0 ? Math.round(((dcaValueToday - dcaInvested) / dcaInvested) * 1000) / 10 : 0;

  // 3. Drawdown in this period
  const periodCandles = candles.filter((c) => toUnixSec(c.time) >= toUnixSec(startCandle.time));
  const drawdown = calculateDrawdownAndRecovery(periodCandles, currentPrice);

  return {
    periodKey,
    periodLabel,
    years,
    isAvailable: true,
    startDate: startDateStr,
    startPrice,
    currentPrice,
    lumpSum: {
      investedAmount: amount,
      sharesBought: Math.round(lumpShares * 1000) / 1000,
      valueToday: lumpValueToday,
      totalProfit: lumpProfit,
      returnPct: lumpReturnPct,
    },
    monthlyDca: {
      monthlyDeposit: amount,
      totalMonths: monthsContributed,
      totalInvested: dcaInvested,
      sharesBought: Math.round(totalDcaShares * 1000) / 1000,
      valueToday: dcaValueToday,
      totalProfit: dcaProfit,
      returnPct: dcaReturnPct,
    },
    drawdown,
  };
}

/**
 * Finds the last known candle on or immediately before target timestamp.
 * Strictly adheres to the step-series rule: never returns the next bar.
 */
export function findLastCloseOnOrBefore(
  candles: CandleDataPoint[],
  targetSec: number
): CandleDataPoint | null {
  if (!candles || candles.length === 0) return null;
  let last: CandleDataPoint | null = null;
  for (const c of candles) {
    const sec = toUnixSec(c.time);
    if (sec <= targetSec) {
      last = c;
    } else {
      break;
    }
  }
  return last;
}

/**
 * Computes a Nigerian equity scenario (1 or 2 years) following strict step-series rules:
 * - Start price: last known close on or before target date, never next bar.
 * - Lump sum: amount / startPrice, valueToday = shares * currentPrice.
 * - Monthly DCA: same amount deposited on each monthly date, each using last known close on or before.
 * - Drawdown & recovery from the closes.
 */
export function computeNgxScenario(
  candles: CandleDataPoint[],
  years: 1 | 2,
  amount: number,
  currentPrice: number,
  refDate: Date
): InvestmentScenario {
  const periodKey = `${years}Y` as const;
  const periodLabel = years === 1 ? ("1 year ago" as const) : ("2 years ago" as const);

  const targetDate = new Date(refDate);
  targetDate.setFullYear(refDate.getFullYear() - years);
  const targetSec = Math.floor(targetDate.getTime() / 1000);

  const earliestCandle = candles[0];
  const earliestSec = earliestCandle ? toUnixSec(earliestCandle.time) : 0;

  // Step-series rule: LAST KNOWN CLOSE ON OR BEFORE targetSec
  const startCandle = findLastCloseOnOrBefore(candles, targetSec);

  if (!startCandle) {
    const earliestDateStr = earliestCandle
      ? new Date(earliestSec * 1000).toISOString().split("T")[0]
      : "unknown";
    return {
      periodKey,
      periodLabel,
      years,
      isAvailable: false,
      unavailableReason: `Only has trading records back to ${earliestDateStr}.`,
      startDate: targetDate.toISOString().split("T")[0],
      startPrice: currentPrice,
      currentPrice,
      lumpSum: { investedAmount: amount, sharesBought: 0, valueToday: amount, totalProfit: 0, returnPct: 0 },
      monthlyDca: { monthlyDeposit: amount, totalMonths: 0, totalInvested: 0, sharesBought: 0, valueToday: 0, totalProfit: 0, returnPct: 0 },
      drawdown: { maxDropPct: 0, peakPrice: currentPrice, peakDate: "N/A", troughPrice: currentPrice, troughDate: "N/A", isRecovered: true, recoveryDays: 0, recoveryExplanation: "Data not available." },
    };
  }

  const startPrice = startCandle.close;
  const startDateStr = new Date(toUnixSec(startCandle.time) * 1000).toISOString().split("T")[0];

  // 1. Lump sum
  const lumpShares = startPrice > 0 ? amount / startPrice : 0;
  const lumpValueToday = Math.round(lumpShares * currentPrice * 100) / 100;
  const lumpProfit = Math.round((lumpValueToday - amount) * 100) / 100;
  const lumpReturnPct = amount > 0 ? Math.round(((lumpValueToday - amount) / amount) * 1000) / 10 : 0;

  // 2. Monthly DCA
  const totalMonths = years * 12;
  let totalDcaShares = 0;
  let monthsContributed = 0;

  for (let m = 0; m < totalMonths; m++) {
    const mDate = new Date(targetDate);
    mDate.setMonth(targetDate.getMonth() + m);
    const mSec = Math.floor(mDate.getTime() / 1000);
    const monthCandle = findLastCloseOnOrBefore(candles, mSec);
    if (monthCandle && monthCandle.close > 0 && toUnixSec(monthCandle.time) <= Math.floor(refDate.getTime() / 1000)) {
      totalDcaShares += amount / monthCandle.close;
      monthsContributed++;
    }
  }

  const dcaInvested = amount * monthsContributed;
  const dcaValueToday = Math.round(totalDcaShares * currentPrice * 100) / 100;
  const dcaProfit = Math.round((dcaValueToday - dcaInvested) * 100) / 100;
  const dcaReturnPct = dcaInvested > 0 ? Math.round(((dcaValueToday - dcaInvested) / dcaInvested) * 1000) / 10 : 0;

  // 3. Drawdown in this period
  const periodCandles = candles.filter((c) => toUnixSec(c.time) >= toUnixSec(startCandle.time));
  const drawdown = calculateDrawdownAndRecovery(periodCandles, currentPrice);

  return {
    periodKey,
    periodLabel,
    years,
    isAvailable: true,
    startDate: startDateStr,
    startPrice,
    currentPrice,
    lumpSum: {
      investedAmount: amount,
      sharesBought: Math.round(lumpShares * 1000) / 1000,
      valueToday: lumpValueToday,
      totalProfit: lumpProfit,
      returnPct: lumpReturnPct,
    },
    monthlyDca: {
      monthlyDeposit: amount,
      totalMonths: monthsContributed,
      totalInvested: dcaInvested,
      sharesBought: Math.round(totalDcaShares * 1000) / 1000,
      valueToday: dcaValueToday,
      totalProfit: dcaProfit,
      returnPct: dcaReturnPct,
    },
    drawdown,
  };
}

/**
 * Complete "What if I'd invested earlier?" calculation for 1, 3, and 5 years (US)
 * or 1 and 2 years (NG).
 */
export function calculateInvestedEarlier(
  candles: CandleDataPoint[],
  amount: number = 100,
  currentPrice: number,
  symbol: string = "",
  market: Market = "US"
): InvestedEarlierAnalysis {
  const isNg = market === "NG";
  const defaultAmount = isNg ? 100000 : 100;
  const safeAmount = Math.max(1, isNaN(amount) ? defaultAmount : amount);
  const safePrice =
    currentPrice > 0 ? currentPrice : candles.length > 0 ? candles[candles.length - 1].close : (isNg ? 1000 : 100);

  if (!candles || candles.length === 0) {
    return {
      symbol,
      amount: safeAmount,
      currentPrice: safePrice,
      dataHistoryYears: 0,
      hasFullFiveYears: false,
      market,
      currency: isNg ? "NGN" : "USD",
      historyNotice: isNg
        ? "Historical price data is loading or not yet available for this Nigerian stock."
        : "No historical candle data is currently available.",
      scenarios: {
        "1Y": isNg
          ? computeNgxScenario([], 1, safeAmount, safePrice, new Date())
          : computeScenario([], 1, safeAmount, safePrice, new Date()),
        "2Y": isNg ? computeNgxScenario([], 2, safeAmount, safePrice, new Date()) : undefined,
        "3Y": computeScenario([], 3, safeAmount, safePrice, new Date()),
        "5Y": computeScenario([], 5, safeAmount, safePrice, new Date()),
      },
    };
  }

  // Reference date is latest candle date (or today)
  const latestCandle = candles[candles.length - 1];
  const earliestCandle = candles[0];
  const latestSec = toUnixSec(latestCandle.time);
  const earliestSec = toUnixSec(earliestCandle.time);
  const refDate = new Date(latestSec * 1000);

  const spanDays = Math.round((latestSec - earliestSec) / 86400);
  const dataHistoryYears = Math.round((spanDays / 365.25) * 10) / 10;

  if (isNg) {
    const hasFullTwoYears = dataHistoryYears >= 1.8;
    const historyNotice = hasFullTwoYears
      ? undefined
      : `This stock has about ${dataHistoryYears} years of public market records in our database. Scenarios beyond its recorded history are marked unavailable.`;

    const notes = [
      "Based on share price only. Dividends are not included.",
      "Monthly buying put in more money over time, so compare the percentages, not the amounts.",
      "Past performance does not predict the future.",
      "Prices come from the free data plan. Days without a price change may be missing.",
    ];

    return {
      symbol,
      amount: safeAmount,
      currentPrice: safePrice,
      dataHistoryYears,
      hasFullFiveYears: false,
      market: "NG",
      currency: "NGN",
      historyNotice,
      notes,
      scenarios: {
        "1Y": computeNgxScenario(candles, 1, safeAmount, safePrice, refDate),
        "2Y": computeNgxScenario(candles, 2, safeAmount, safePrice, refDate),
        "3Y": {
          periodKey: "3Y",
          periodLabel: "3 years ago",
          years: 3,
          isAvailable: false,
          unavailableReason: "Price history for Nigerian stocks covers up to two years on the free plan.",
          startDate: "",
          startPrice: safePrice,
          currentPrice: safePrice,
          lumpSum: { investedAmount: safeAmount, sharesBought: 0, valueToday: safeAmount, totalProfit: 0, returnPct: 0 },
          monthlyDca: { monthlyDeposit: safeAmount, totalMonths: 0, totalInvested: 0, sharesBought: 0, valueToday: 0, totalProfit: 0, returnPct: 0 },
          drawdown: { maxDropPct: 0, peakPrice: safePrice, peakDate: "N/A", troughPrice: safePrice, troughDate: "N/A", isRecovered: true, recoveryDays: 0, recoveryExplanation: "Data not available." },
        },
        "5Y": {
          periodKey: "5Y",
          periodLabel: "5 years ago",
          years: 5,
          isAvailable: false,
          unavailableReason: "Price history for Nigerian stocks covers up to two years on the free plan.",
          startDate: "",
          startPrice: safePrice,
          currentPrice: safePrice,
          lumpSum: { investedAmount: safeAmount, sharesBought: 0, valueToday: safeAmount, totalProfit: 0, returnPct: 0 },
          monthlyDca: { monthlyDeposit: safeAmount, totalMonths: 0, totalInvested: 0, sharesBought: 0, valueToday: 0, totalProfit: 0, returnPct: 0 },
          drawdown: { maxDropPct: 0, peakPrice: safePrice, peakDate: "N/A", troughPrice: safePrice, troughDate: "N/A", isRecovered: true, recoveryDays: 0, recoveryExplanation: "Data not available." },
        },
      },
    };
  }

  const hasFullFiveYears = dataHistoryYears >= 4.8;
  let historyNotice: string | undefined = undefined;
  if (!hasFullFiveYears) {
    historyNotice = `This stock has about ${dataHistoryYears} years of public market records. Scenarios beyond its IPO date are marked unavailable.`;
  }

  return {
    symbol,
    amount: safeAmount,
    currentPrice: safePrice,
    dataHistoryYears,
    hasFullFiveYears,
    historyNotice,
    market: "US",
    currency: "USD",
    scenarios: {
      "1Y": computeScenario(candles, 1, safeAmount, safePrice, refDate),
      "3Y": computeScenario(candles, 3, safeAmount, safePrice, refDate),
      "5Y": computeScenario(candles, 5, safeAmount, safePrice, refDate),
    },
  };
}

/**
 * Formats market capitalization into plain English words (e.g. "$4.92 trillion" or "₦22.32 trillion").
 */
export function formatMarketCapWords(
  cap: number | null,
  market: Market = "US"
): string {
  if (cap === null || isNaN(cap) || cap <= 0) return "unavailable";

  if (market === "NG") {
    if (cap >= 1_000_000_000_000) {
      return `₦${(cap / 1_000_000_000_000).toFixed(2)} trillion`;
    }
    if (cap >= 1_000_000_000) {
      return `₦${(cap / 1_000_000_000).toFixed(2)} billion`;
    }
    if (cap >= 1_000_000) {
      return `₦${(cap / 1_000_000).toFixed(2)} million`;
    }
    return `₦${cap.toLocaleString()}`;
  }

  // US Equities (in Millions USD)
  if (cap >= 1000000) {
    return `$${(cap / 1000000).toFixed(2)} trillion`;
  }
  if (cap >= 1000) {
    return `$${(cap / 1000).toFixed(2)} billion`;
  }
  return `$${cap.toFixed(2)} million`;
}

/**
 * Computes plain-language price trend descriptions from candle history.
 * Strictly avoids any technical indicator names (no SMA, EMA, RSI, MACD, "moving average", "histogram").
 */
export function computePlainPriceTrend(candles: CandleDataPoint[]): {
  recent1MonthTrend: string;
  longTermTrend: string;
  momentumDescription: string;
  plainSummary: string;
} {
  if (!candles || candles.length < 5) {
    return {
      recent1MonthTrend: "recent price movement is steady",
      longTermTrend: "trading within its normal range",
      momentumDescription: "momentum is balanced",
      plainSummary: "Over recent weeks the price has moved with normal market fluctuations.",
    };
  }

  const latest = candles[candles.length - 1].close;

  // 1-month trend (approx 20 trading days)
  const lookback20Index = Math.max(0, candles.length - 21);
  const price20DaysAgo = candles[lookback20Index].close;
  const monthChangePct = price20DaysAgo > 0 ? ((latest - price20DaysAgo) / price20DaysAgo) * 100 : 0;

  let recent1MonthTrend = "over the past month the price has mostly moved sideways";
  if (monthChangePct > 10) {
    recent1MonthTrend = "over the past month the price has surged strongly";
  } else if (monthChangePct > 3) {
    recent1MonthTrend = "over the past month the price has risen steadily";
  } else if (monthChangePct < -10) {
    recent1MonthTrend = "over the past month the price has fallen sharply";
  } else if (monthChangePct < -3) {
    recent1MonthTrend = "over the past month the price has drifted down somewhat";
  }

  // Long-term baseline (approx 100 to 200 trading days)
  const longCount = Math.min(candles.length, 150);
  const slice = candles.slice(candles.length - longCount);
  const avg = slice.reduce((acc, c) => acc + c.close, 0) / slice.length;
  const diffFromAvgPct = avg > 0 ? ((latest - avg) / avg) * 100 : 0;

  let longTermTrend = "trading right around its average over recent months";
  if (diffFromAvgPct > 5) {
    longTermTrend = "trading higher than its average over recent months";
  } else if (diffFromAvgPct < -5) {
    longTermTrend = "trading lower than its average over recent months";
  }

  // Short-term momentum: look at the last 5 days
  const lookback5Index = Math.max(0, candles.length - 6);
  const price5DaysAgo = candles[lookback5Index].close;
  const weekChangePct = price5DaysAgo > 0 ? ((latest - price5DaysAgo) / price5DaysAgo) * 100 : 0;

  let momentumDescription = "balanced without extreme swings";
  if (weekChangePct > 6) {
    momentumDescription = "showing strong buying interest recently";
  } else if (weekChangePct < -6) {
    momentumDescription = "experiencing short-term selling pressure";
  }

  const plainSummary = `${recent1MonthTrend.charAt(0).toUpperCase() + recent1MonthTrend.slice(1)}, and is currently ${longTermTrend}. Price action has been ${momentumDescription}.`;

  return {
    recent1MonthTrend,
    longTermTrend,
    momentumDescription,
    plainSummary,
  };
}

/**
 * Builds a 100% code-computed plain-language summary when AI is at daily quota or unavailable.
 * Completely free of Wall Street jargon, strictly grounded in verified numbers.
 */
export function buildQuickSummary(params: {
  symbol: string;
  companyName: string;
  currentPrice: number;
  marketCapMillions: number | null;
  peRatio: number | null;
  eps: number | null;
  dividendYield: number | null;
  beta: number | null;
  week52Low: number | null;
  week52High: number | null;
  candles: CandleDataPoint[];
}) {
  const {
    symbol,
    companyName,
    currentPrice,
    marketCapMillions,
    peRatio,
    eps,
    dividendYield,
    beta,
    week52Low,
    week52High,
    candles,
  } = params;

  const formattedCap = formatMarketCapWords(marketCapMillions);
  const peStr = peRatio !== null && peRatio > 0 ? peRatio.toFixed(1) : null;
  const trend = computePlainPriceTrend(candles);

  const summary = `${companyName} (${symbol}) is currently priced at $${currentPrice.toFixed(2)}. The whole company is valued at about ${formattedCap}${
    peStr ? ` and trades at about $${peStr} for every $1 the company earns in a year` : ""
  }. ${trend.plainSummary}`;

  const strengths: string[] = [];
  if (marketCapMillions && marketCapMillions >= 10000) {
    strengths.push(
      `The whole company is valued at about ${formattedCap}, providing strong financial stability and scale.`
    );
  }
  if (eps !== null && eps > 0) {
    strengths.push(
      `Consistently profitable, producing about $${eps.toFixed(2)} in profit per share over the last 12 months.`
    );
  }
  if (dividendYield !== null && dividendYield > 0) {
    strengths.push(
      `Pays an annual cash dividend yield of about ${dividendYield.toFixed(2)}%, returning regular cash to shareholders.`
    );
  } else {
    strengths.push(
      `Reinvests all profits back into research, hiring, and business expansion rather than paying cash out.`
    );
  }

  const risks: string[] = [];
  if (beta !== null) {
    const betaDesc =
      beta > 1.2
        ? "tends to move a bit more than the overall market during market swings"
        : beta < 0.85
        ? "tends to move a bit less than the overall market during market swings"
        : "tends to move closely alongside the overall market";
    risks.push(`With a Beta of ${beta.toFixed(2)}, the stock ${betaDesc}.`);
  }
  if (week52Low !== null && week52High !== null) {
    risks.push(
      `Has traded between $${week52Low.toFixed(2)} and $${week52High.toFixed(2)} over the past year, reflecting market price swings.`
    );
  }
  risks.push(
    `Changes in consumer demand, competition, or economic shifts can impact future revenue and profit margins.`
  );

  const key_metrics_explained = [];
  if (peStr) {
    key_metrics_explained.push({
      metric: "P/E Ratio",
      value: peStr,
      plainEnglish: `You pay about $${peStr} for every $1 the company earns in a year.`,
    });
  }
  key_metrics_explained.push({
    metric: "Market Valuation",
    value: formattedCap,
    plainEnglish: `The whole company is valued at about ${formattedCap}.`,
  });
  if (week52Low !== null && week52High !== null) {
    key_metrics_explained.push({
      metric: "52-Week Range",
      value: `$${week52Low.toFixed(2)} - $${week52High.toFixed(2)}`,
      plainEnglish: `The lowest and highest prices the stock traded at over the past 12 months.`,
    });
  }

  return {
    summary,
    strengths,
    risks,
    technical_outlook: trend.plainSummary,
    key_metrics_explained,
  };
}

/**
 * Computes plain trend labels for NGX stocks over 1 month and 3 months
 * strictly adhering to the step-series rule (using last known close on or before each date).
 */
export function computeNgxPriceTrends(
  candles: CandleDataPoint[],
  latestPrice: number
): {
  trend1m: string;
  trend3m: string;
} {
  if (!candles || candles.length === 0 || !latestPrice || latestPrice <= 0) {
    return {
      trend1m: "held steady with limited trade frequency",
      trend3m: "traded within a steady band",
    };
  }

  const lastBar = candles[candles.length - 1];
  const lastTime = typeof lastBar.time === "number"
    ? lastBar.time
    : Math.floor(new Date(lastBar.time).getTime() / 1000);

  const t1m = lastTime - 30 * 86_400;
  const t3m = lastTime - 90 * 86_400;

  let bar1m: CandleDataPoint | null = null;
  let bar3m: CandleDataPoint | null = null;

  for (const c of candles) {
    const t = typeof c.time === "number" ? c.time : Math.floor(new Date(c.time).getTime() / 1000);
    if (t <= t1m) {
      bar1m = c;
    }
    if (t <= t3m) {
      bar3m = c;
    }
  }

  let trend1m = "mostly moved sideways over the past month";
  if (bar1m && bar1m.close > 0) {
    const diffPct = ((latestPrice - bar1m.close) / bar1m.close) * 100;
    if (diffPct > 10) trend1m = "risen significantly over the past month";
    else if (diffPct > 2) trend1m = "risen moderately over the past month";
    else if (diffPct < -10) trend1m = "fallen sharply over the past month";
    else if (diffPct < -2) trend1m = "drifted lower over the past month";
  }

  let trend3m = "traded in a steady band over the past three months";
  if (bar3m && bar3m.close > 0) {
    const diffPct = ((latestPrice - bar3m.close) / bar3m.close) * 100;
    if (diffPct > 15) trend3m = "trended strongly higher over the past three months";
    else if (diffPct > 3) trend3m = "trended moderately higher over the past three months";
    else if (diffPct < -15) trend3m = "trended noticeably lower over the past three months";
    else if (diffPct < -3) trend3m = "trended slightly lower over the past three months";
  }

  return { trend1m, trend3m };
}

/**
 * Builds a code-computed Quick Summary for Nigerian stocks when Gemini is unavailable.
 * Size, price position in the year, ups and downs, recent changes, and explicit note
 * that dividend and profit data are not available on the free plan.
 */
export function buildNgxQuickSummary(data: GroundTruthData): StockAnalysisOutput {
  const summary = `${data.companyName} (${data.symbol}) is a ${data.marketClassification || "listed"} company in the ${data.sector || "Nigerian"} sector${data.subSector ? ` (${data.subSector})` : ""}, valued at about ${data.marketCap}. Over the past month, the price has ${data.trend1mLabel || "mostly moved sideways"}. Dividend and profit data are not available on the free plan.`;

  const strengths: string[] = [
    `Valued at about ${data.marketCap}, providing significant corporate scale on the Nigerian Exchange.`,
  ];
  if (data.change52w && !data.change52w.startsWith("-")) {
    strengths.push(`Over the past 52 weeks, the share price has gained ${data.change52w}.`);
  } else if (data.marketClassification) {
    strengths.push(`Admitted to the ${data.marketClassification} on the NGX.`);
  }

  const risks: string[] = [
    `Company profit, revenue, and dividend records are not available on the free market data plan.`,
  ];
  if (data.change1m && data.change1m.startsWith("-")) {
    risks.push(`Over the past month, the share price has experienced a pullback of ${data.change1m}.`);
  } else {
    risks.push(`Days without price changes or trading activity may be missing from the price history.`);
  }

  const technical_outlook = `Over the past month, the price has ${data.trend1mLabel || "mostly held steady"}, and ${data.trend3mLabel || "traded in a steady band"}. Prices are delayed, and days without a price change may be omitted from the historical feed.`;

  const key_metrics_explained = [
    {
      metric: "Market Valuation",
      value: data.marketCap,
      plainEnglish: "The estimated total worth of all the company's shares on the Nigerian Exchange.",
    },
    {
      metric: "52-Week Range",
      value: data.week52Range || "Unavailable",
      plainEnglish: "The lowest and highest recorded prices over the past year.",
    },
    {
      metric: "Deepest Dip (1Y)",
      value: data.biggestDropPastYear || "Unavailable",
      plainEnglish: "The largest price drop from a peak over the past year.",
    },
    {
      metric: "Unavailable Metrics",
      value: "P/E, Dividends, Profit",
      plainEnglish: "Dividend, profit, and earnings records are not available for Nigerian stocks on the free plan.",
    },
  ];

  return {
    summary,
    strengths,
    risks,
    technical_outlook,
    key_metrics_explained,
  };
}

/**
 * Direct code-computed answer for "Is the price high or low right now?" (0 Gemini calls).
 */
export function answerPriceHighOrLow(params: {
  companyName: string;
  symbol: string;
  currentPrice: number;
  low52: number | null;
  high52: number | null;
  peRatio?: number | null;
  market?: Market;
}): string {
  const { companyName, symbol, currentPrice, low52, high52, peRatio, market = "US" } = params;

  if (market === "NG") {
    if (!low52 || !high52 || high52 <= low52) {
      return `For ${companyName} (${symbol}), the current price is ₦${currentPrice.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}. Without a verified 52-week trading range reported, we look at recent daily closes to observe its price corridor. Informational only. Not financial advice.`;
    }

    const rangeSpan = high52 - low52;
    const ratio = (currentPrice - low52) / rangeSpan;
    const posPct = Math.round(ratio * 100);

    let positionText = "";
    if (ratio <= 0.33) {
      positionText = `currently trading near its yearly low (about ${posPct}% up from the bottom of its 52-week range). Buyers are paying less per share than they did for most of the past year.`;
    } else if (ratio >= 0.67) {
      positionText = `currently trading near its yearly high (about ${posPct}% toward the top of its 52-week range). The stock has seen strong momentum, meaning current buyers are paying toward the higher end of its 12-month corridor.`;
    } else {
      positionText = `trading in the middle of its yearly corridor (about ${posPct}% of the way between its low and high). Price levels are balanced compared to the past 12 months.`;
    }

    return `${companyName} (${symbol}) is ${positionText} Over the past year, it has traded between ₦${low52.toLocaleString()} and ₦${high52.toLocaleString()}. Informational only. Not financial advice.`;
  }

  if (!low52 || !high52 || high52 <= low52) {
    return `For ${companyName} (${symbol}), the current price is $${currentPrice.toFixed(2)}. Without full 52-week trading bounds reported, we look at recent daily closes to monitor its ongoing price corridor.`;
  }

  const rangeSpan = high52 - low52;
  const ratio = (currentPrice - low52) / rangeSpan;
  const posPct = Math.round(ratio * 100);

  let positionText = "";
  if (ratio <= 0.33) {
    positionText = `currently trading near its yearly low (about ${posPct}% up from the bottom of its 52-week range). Buyers are paying less per share than they did for most of the past year.`;
  } else if (ratio >= 0.67) {
    positionText = `currently trading near its yearly high (about ${posPct}% toward the top of its 52-week range). The stock has had strong momentum, meaning current buyers are paying toward the higher end of its 12-month corridor.`;
  } else {
    positionText = `trading right in the middle of its yearly corridor (about ${posPct}% of the way between its low and high). Price levels are balanced compared to the past 12 months.`;
  }

  const peText =
    peRatio && peRatio > 0
      ? ` In terms of earnings, investors pay about $${peRatio.toFixed(1)} for each $1 the company earns in a year.`
      : "";

  return `${companyName} (${symbol}) is ${positionText} Over the past year, it has traded between $${low52.toFixed(2)} and $${high52.toFixed(2)}.${peText} Informational only. Not financial advice.`;
}

/**
 * Direct code-computed answer for "How risky is it?" (0 Gemini calls).
 */
export function answerHowRisky(params: {
  companyName: string;
  symbol: string;
  beta: number | null;
  candles: CandleDataPoint[];
  market?: Market;
  change1mPercent?: number | null;
  changeYtdPercent?: number | null;
}): string {
  const {
    companyName,
    symbol,
    beta,
    candles,
    market = "US",
    change1mPercent,
    changeYtdPercent,
  } = params;

  const vol = getVolatility(candles, beta, market);

  const dropText =
    vol.maxDrawdownPct !== null
      ? `its deepest peak-to-trough drop over the past year was around ${vol.maxDrawdownPct.toFixed(1)}%.`
      : "price history over the past year is compiling.";

  const mText =
    change1mPercent !== null && change1mPercent !== undefined
      ? ` Over the past month, the share price has moved ${change1mPercent >= 0 ? "up" : "down"} ${Math.abs(change1mPercent).toFixed(1)}%.`
      : "";

  const ytdText =
    changeYtdPercent !== null && changeYtdPercent !== undefined
      ? ` Year-to-date, it has moved ${changeYtdPercent >= 0 ? "up" : "down"} ${Math.abs(changeYtdPercent).toFixed(1)}%.`
      : "";

  if (market === "NG") {
    return `Price stability for ${companyName} (${symbol}) is rated as ${vol.label.toLowerCase()}. From the available closes, ${dropText}${mText}${ytdText} Days without a price change may be omitted from the feed. Past performance does not predict the future. Informational only. Not financial advice.`;
  }

  return `Price stability for ${companyName} (${symbol}) is rated as ${vol.label.toLowerCase()}. Over the past year, ${dropText}${mText}${ytdText} Stock prices fluctuate with economic news and company performance. Past performance does not predict the future. Informational only. Not financial advice.`;
}

/**
 * Direct code-computed answer for "Does it pay dividends?" (0 Gemini calls).
 */
export function answerDoesItPayDividends(params: {
  companyName: string;
  symbol: string;
  dividendYield: number | null;
  market?: Market;
}): string {
  const { companyName, symbol, dividendYield, market = "US" } = params;

  if (market === "NG") {
    return "We don't have dividend data for Nigerian stocks on the free plan.";
  }

  if (dividendYield && dividendYield > 0) {
    const annualPer100 = dividendYield.toFixed(2);
    return `Yes, ${companyName} (${symbol}) pays an annual dividend yield of about ${dividendYield.toFixed(2)}%. That means for every $100 worth of shares you hold, the company pays about $${annualPer100} back to you in cash each year, usually divided into four quarterly payments. Informational only. Not financial advice.`;
  }

  return `No, ${companyName} (${symbol}) does not currently pay a cash dividend. Instead, the company reinvests 100% of its profits back into research, hiring, expanding operations, and growing the business. Shareholders look for value through company growth rather than cash payouts. Informational only. Not financial advice.`;
}

/**
 * Direct answer for "Is this company doing well?" using existing data (0 Gemini calls).
 */
export function answerIsCompanyDoingWell(params: {
  companyName: string;
  symbol: string;
  marketCapMillions: number | null;
  eps: number | null;
  roe: number | null;
  existingSummary?: string;
  market?: Market;
  change1mPercent?: number | null;
  changeYtdPercent?: number | null;
  change52wPercent?: number | null;
}): string {
  const {
    companyName,
    symbol,
    marketCapMillions,
    eps,
    roe,
    existingSummary,
    market = "US",
    change1mPercent,
    changeYtdPercent,
    change52wPercent,
  } = params;

  if (market === "NG") {
    const m1Text =
      change1mPercent !== null && change1mPercent !== undefined
        ? `1 month: ${change1mPercent >= 0 ? "+" : ""}${change1mPercent.toFixed(1)}%`
        : null;
    const ytdText =
      changeYtdPercent !== null && changeYtdPercent !== undefined
        ? `year to date: ${changeYtdPercent >= 0 ? "+" : ""}${changeYtdPercent.toFixed(1)}%`
        : null;
    const w52Text =
      change52wPercent !== null && change52wPercent !== undefined
        ? `52 weeks: ${change52wPercent >= 0 ? "+" : ""}${change52wPercent.toFixed(1)}%`
        : null;

    const changes = [m1Text, ytdText, w52Text].filter(Boolean).join(", ");
    const perfDesc = changes
      ? `Looking at share-price performance: ${changes}.`
      : "Looking at share-price performance, trade activity follows reported market quotes.";

    return `For ${companyName} (${symbol}), company profit and revenue data are not available on this free plan. ${perfDesc} Past performance does not predict the future. Informational only. Not financial advice.`;
  }

  if (existingSummary && existingSummary.trim().length > 20) {
    return `${existingSummary} Management generated $${eps !== null ? eps.toFixed(2) : "--"} in profit per share over the past year. Informational only. Not financial advice.`;
  }

  const formattedCap = formatMarketCapWords(marketCapMillions);
  const profitText =
    eps !== null && eps > 0
      ? `The company is profitable, generating about $${eps.toFixed(2)} in profit per share over the last 12 months.`
      : "The company focuses heavily on growth and market share.";
  const roeText =
    roe !== null
      ? ` Management generated about $${roe.toFixed(1)} of profit for every $100 of shareholder capital.`
      : "";

  return `${companyName} (${symbol}) is valued at about ${formattedCap}. ${profitText}${roeText} Review the fundamental cards above for verified financial metrics. Informational only. Not financial advice.`;
}

// ---------------------------------------------------------------------------
// Step 4: Comparison Analytics (Pure code computation)
// ---------------------------------------------------------------------------

export interface StockCompareMetrics {
  symbol: string;
  companyName: string;
  currentPrice: number;
  change: number;
  percentChange: number;
  marketStatus: "open" | "closed" | "pre-market" | "after-hours";
  return1Y: number | null; // e.g. +14.2%
  companySizeWords: string; // e.g. "Megacap / $3.20 trillion"
  dividendLabel: string; // e.g. "0.52% cash payout / yr" or "No cash dividend (reinvests)"
  dividendYield: number | null;
  upsAndDownsLabel: string; // e.g. "Calmer than average", "Moderate swings", "Bigger swings"
  beta: number | null;
  maxDrawdownPct: number | null;
  pricePositionLabel: string; // e.g. "Near yearly high (84%)"
  positionPct: number | null;
  week52Low: number | null;
  week52High: number | null;
  // Step D additions
  market?: Market;
  currency?: "USD" | "NGN";
  sector?: string;
  change1mPercent?: number | null;
  changeYtdPercent?: number | null;
  change52wPercent?: number | null;
}

export interface NormalizedDataPoint {
  time: string | number; // ISO string 'YYYY-MM-DD' or timestamp
  valueA: number; // Normalized to 100 on start date
  valueB: number; // Normalized to 100 on start date
  priceA?: number;
  priceB?: number;
}

export interface NormalizedComparisonResult {
  range: "1Y" | "2Y" | "3Y" | "5Y";
  data: NormalizedDataPoint[];
  startPriceA: number;
  startPriceB: number;
  currentReturnA: number;
  currentReturnB: number;
  startDate: string;
  endDate: string;
  overlappingYears: number;
  isTruncated: boolean;
  truncationNotice?: string;
  isCrossMarket?: boolean;
}

export interface CompareSummaryOutput {
  summary: string;
  tradeOffs: string[];
  takeaway: string;
  disclaimer: string;
}

/**
 * Calculates 1-year percentage return from cached daily candles.
 * Shared rule: start date = latest date minus 1 year; start price = last known close on or before that date.
 */
export function calculate1YearReturn(
  candles: CandleDataPoint[],
  currentPrice?: number
): number | null {
  if (!candles || candles.length < 2) return null;

  const latestCandle = candles[candles.length - 1];
  const latestSec = toUnixSec(latestCandle.time);
  const latestDateStr = toDateKey(latestSec);
  const [y, m, d] = latestDateStr.split("-").map(Number);

  const targetStartDateStr = `${y - 1}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const targetStartSec = Math.floor(new Date(`${targetStartDateStr}T23:59:59Z`).getTime() / 1000);

  const startCandle = findLastCloseOnOrBefore(candles, targetStartSec);
  if (!startCandle || startCandle.close <= 0) return null;

  const endPrice = currentPrice && currentPrice > 0 ? currentPrice : latestCandle.close;
  const returnPct = ((endPrice - startCandle.close) / startCandle.close) * 100;
  return +returnPct.toFixed(1);
}

/**
 * Formats a candle date into standard YYYY-MM-DD for date-based alignment.
 */
function toDateKey(time: string | number): string {
  if (typeof time === "string" && time.length >= 10 && time.includes("-")) {
    return time.slice(0, 10);
  }
  const dateObj = new Date(toUnixSec(time) * 1000);
  return dateObj.toISOString().slice(0, 10);
}

/**
 * Computes normalized 100-base comparison of two stock candle series over 1Y, 2Y, 3Y, or 5Y.
 * Uses ONE shared start-date rule:
 * - Start date = latest common date minus the period.
 * - Each stock's start price = its last known close on or before that date.
 * - Label the timeline with that date.
 */
export function computeNormalizedComparison(
  candlesA: CandleDataPoint[],
  candlesB: CandleDataPoint[],
  range: "1Y" | "2Y" | "3Y" | "5Y",
  nameA: string,
  nameB: string,
  isCrossMarket: boolean = false
): NormalizedComparisonResult {
  const targetYears = range === "1Y" ? 1 : range === "2Y" ? 2 : range === "3Y" ? 3 : 5;

  if (!candlesA.length || !candlesB.length) {
    const today = new Date().toISOString().slice(0, 10);
    return {
      range,
      data: [],
      startPriceA: 0,
      startPriceB: 0,
      currentReturnA: 0,
      currentReturnB: 0,
      startDate: today,
      endDate: today,
      overlappingYears: 0,
      isTruncated: false,
      isCrossMarket,
    };
  }

  // 1. Latest common date across both series
  const latestCandleA = candlesA[candlesA.length - 1];
  const latestCandleB = candlesB[candlesB.length - 1];
  const latestDateStrA = toDateKey(latestCandleA.time);
  const latestDateStrB = toDateKey(latestCandleB.time);
  const latestCommonDateStr = latestDateStrA < latestDateStrB ? latestDateStrA : latestDateStrB;
  const latestCommonSec = Math.floor(new Date(`${latestCommonDateStr}T23:59:59Z`).getTime() / 1000);

  // 2. Target start date = latest common date minus period
  const [ey, em, ed] = latestCommonDateStr.split("-").map(Number);
  const targetStartDateStr = `${ey - targetYears}-${String(em).padStart(2, "0")}-${String(ed).padStart(2, "0")}`;
  const targetStartSec = Math.floor(new Date(`${targetStartDateStr}T23:59:59Z`).getTime() / 1000);

  // Earliest available mutual date
  const earliestSecA = toUnixSec(candlesA[0].time);
  const earliestSecB = toUnixSec(candlesB[0].time);
  const earliestMutualSec = Math.max(earliestSecA, earliestSecB);
  const earliestMutualDateStr = toDateKey(earliestMutualSec);

  const isTruncated = earliestMutualDateStr > targetStartDateStr;
  const effectiveStartDateStr = isTruncated ? earliestMutualDateStr : targetStartDateStr;
  const effectiveStartSec = isTruncated ? earliestMutualSec : targetStartSec;

  // 3. Each stock's start price = its last known close on or before that date
  const startCandleA = findLastCloseOnOrBefore(candlesA, effectiveStartSec) || candlesA[0];
  const startCandleB = findLastCloseOnOrBefore(candlesB, effectiveStartSec) || candlesB[0];

  const startPriceA = startCandleA.close;
  const startPriceB = startCandleB.close;

  if (startPriceA <= 0 || startPriceB <= 0) {
    return {
      range,
      data: [],
      startPriceA: 0,
      startPriceB: 0,
      currentReturnA: 0,
      currentReturnB: 0,
      startDate: effectiveStartDateStr,
      endDate: latestCommonDateStr,
      overlappingYears: 0,
      isTruncated,
      isCrossMarket,
    };
  }

  // 4. Gather dates: include effectiveStartDateStr, plus all unique trading dates up to latestCommonDateStr
  const dateSet = new Set<string>();
  dateSet.add(effectiveStartDateStr);
  for (const c of candlesA) {
    const k = toDateKey(c.time);
    if (k >= effectiveStartDateStr && k <= latestCommonDateStr) {
      dateSet.add(k);
    }
  }
  for (const c of candlesB) {
    const k = toDateKey(c.time);
    if (k >= effectiveStartDateStr && k <= latestCommonDateStr) {
      dateSet.add(k);
    }
  }

  const sortedDates = Array.from(dateSet).sort();

  const aligned: Array<{
    time: string;
    closeA: number;
    closeB: number;
  }> = [];

  for (const d of sortedDates) {
    if (d === effectiveStartDateStr) {
      aligned.push({
        time: d,
        closeA: startPriceA,
        closeB: startPriceB,
      });
      continue;
    }
    const dSec = Math.floor(new Date(`${d}T23:59:59Z`).getTime() / 1000);
    const cA = findLastCloseOnOrBefore(candlesA, dSec);
    const cB = findLastCloseOnOrBefore(candlesB, dSec);
    const closeA = cA ? cA.close : startPriceA;
    const closeB = cB ? cB.close : startPriceB;

    aligned.push({
      time: d,
      closeA,
      closeB,
    });
  }

  // End price is last close on or before latestCommonDateStr
  const endCandleA = findLastCloseOnOrBefore(candlesA, latestCommonSec) || latestCandleA;
  const endCandleB = findLastCloseOnOrBefore(candlesB, latestCommonSec) || latestCandleB;

  const currentReturnA = +(((endCandleA.close - startPriceA) / startPriceA) * 100).toFixed(1);
  const currentReturnB = +(((endCandleB.close - startPriceB) / startPriceB) * 100).toFixed(1);

  // Normalize all points to 100 base
  const data: NormalizedDataPoint[] = aligned.map((pt) => ({
    time: pt.time,
    valueA: +( (pt.closeA / startPriceA) * 100 ).toFixed(2),
    valueB: +( (pt.closeB / startPriceB) * 100 ).toFixed(2),
    priceA: +pt.closeA.toFixed(2),
    priceB: +pt.closeB.toFixed(2),
  }));

  const daysDiff = (new Date(latestCommonDateStr).getTime() - new Date(effectiveStartDateStr).getTime()) / (86400 * 1000);
  const overlappingYears = +(daysDiff / 365.25).toFixed(1);

  let truncationNotice: string | undefined;
  if (isTruncated) {
    const shorterStockName = earliestSecA > earliestSecB ? nameA : nameB;
    truncationNotice = `Compared over the past ${overlappingYears} years (earliest overlapping data since ${shorterStockName} began trading).`;
  }

  return {
    range,
    data,
    startPriceA,
    startPriceB,
    currentReturnA,
    currentReturnB,
    startDate: effectiveStartDateStr,
    endDate: latestCommonDateStr,
    overlappingYears,
    isTruncated,
    truncationNotice,
    isCrossMarket,
  };
}

/**
 * Builds a code-computed plain-language "Quick comparison" without any Gemini calls.
 * Focuses on key differences and profile characteristics. Never declares a winner.
 * Accommodates US, NG, and cross-market comparisons.
 */
export function buildQuickComparison(
  stockA: StockCompareMetrics,
  stockB: StockCompareMetrics
): CompareSummaryOutput {
  const { companyName: nameA, symbol: symA } = stockA;
  const { companyName: nameB, symbol: symB } = stockB;
  const isCrossMarket = stockA.market !== stockB.market;

  // 1. Summary sentences
  const sizeDiff = isCrossMarket
    ? "Because these companies trade on different exchanges with distinct currencies, company sizes and market values are not compared across markets."
    : stockA.companySizeWords && stockB.companySizeWords && stockA.companySizeWords !== stockB.companySizeWords
      ? `${nameA} (${symA}) is valued as a ${stockA.companySizeWords.toLowerCase()}, while ${nameB} (${symB}) is a ${stockB.companySizeWords.toLowerCase()}.`
      : `Both ${nameA} and ${nameB} operate as established public companies.`;

  const returnDiff =
    stockA.return1Y !== null && stockB.return1Y !== null
      ? ` Over the past year, ${nameA} returned ${stockA.return1Y >= 0 ? "+" : ""}${stockA.return1Y.toFixed(1)}%, while ${nameB} returned ${stockB.return1Y >= 0 ? "+" : ""}${stockB.return1Y.toFixed(1)}%.`
      : "";

  const crossNotice = isCrossMarket
    ? " Currencies differ and exchange-rate changes are not included."
    : "";

  const summary = `${sizeDiff}${returnDiff}${crossNotice} Each company presents distinct financial characteristics in cash payouts, price volatility, and operating focus.`;

  // 2. Specific key differences
  const tradeOffs: string[] = [];

  // Company size (only if same market)
  if (!isCrossMarket && stockA.companySizeWords && stockB.companySizeWords && stockA.companySizeWords !== stockB.companySizeWords) {
    tradeOffs.push(
      `Company Size: ${nameA} is valued as a ${stockA.companySizeWords.toLowerCase()}, while ${nameB} is valued as a ${stockB.companySizeWords.toLowerCase()}.`
    );
  }

  // Sector difference in sentence case
  const sectorA = toSentenceCase(stockA.sector);
  const sectorB = toSentenceCase(stockB.sector);
  if (sectorA && sectorB && sectorA !== sectorB) {
    tradeOffs.push(
      `Sector: ${nameA} operates in ${sectorA}, whereas ${nameB} operates in ${sectorB}.`
    );
  }

  // Dividend difference
  const paysA = (stockA.dividendYield || 0) > 0;
  const paysB = (stockB.dividendYield || 0) > 0;
  const hasDivInfoA = stockA.market !== "NG";
  const hasDivInfoB = stockB.market !== "NG";

  if (!hasDivInfoA || !hasDivInfoB) {
    tradeOffs.push(
      `Cash Dividends: Dividend yield records for Nigerian stocks are not available on the free data plan.`
    );
  } else if (paysA && !paysB) {
    tradeOffs.push(
      `Cash Dividends: ${nameA} pays a cash dividend (${stockA.dividendLabel}), while ${nameB} reinvests 100% of earnings back into expanding its operations.`
    );
  } else if (!paysA && paysB) {
    tradeOffs.push(
      `Cash Dividends: ${nameB} provides regular dividend cash flow (${stockB.dividendLabel}), whereas ${nameA} focuses fully on reinvestment rather than shareholder payouts.`
    );
  } else if (paysA && paysB) {
    tradeOffs.push(
      `Dividends: Both pay cash dividends—${nameA} yields about ${(stockA.dividendYield || 0).toFixed(1)}% compared to ${(stockB.dividendYield || 0).toFixed(1)}% for ${nameB}.`
    );
  } else {
    tradeOffs.push(
      `Dividends: Neither company pays a cash dividend; both choose to retain and reinvest profits to fund growth.`
    );
  }

  // Volatility difference
  const dropTextA = typeof stockA.maxDrawdownPct === "number" ? ` (-${stockA.maxDrawdownPct.toFixed(1)}% dip over past year)` : "";
  const dropTextB = typeof stockB.maxDrawdownPct === "number" ? ` (-${stockB.maxDrawdownPct.toFixed(1)}% dip over past year)` : "";
  tradeOffs.push(
    `Ups & Downs: ${nameA}'s price movement is rated as ${stockA.upsAndDownsLabel.toLowerCase()}${dropTextA}, while ${nameB} is rated as ${stockB.upsAndDownsLabel.toLowerCase()}${dropTextB}.`
  );

  // Price position
  tradeOffs.push(
    `Yearly Corridor: ${nameA} is ${stockA.pricePositionLabel.toLowerCase()}, while ${nameB} is ${stockB.pricePositionLabel.toLowerCase()}.`
  );

  // 3. Balanced Takeaway - do not phrase as a choice between the two
  const takeaway = isCrossMarket
    ? "Because these companies trade on different exchanges with distinct currencies, compare their relative percentage growth and volatility rather than nominal share prices."
    : "Both stocks reflect different business models and risk profiles, with distinct approaches to reinvesting earnings versus paying regular cash dividends.";

  const disclaimer = isCrossMarket
    ? "Informational only. Not financial advice. Currencies differ and exchange-rate changes are not included. Past performance does not predict the future."
    : "Informational only. Not financial advice. Past performance does not predict the future.";

  return {
    summary,
    tradeOffs,
    takeaway,
    disclaimer,
  };
}
