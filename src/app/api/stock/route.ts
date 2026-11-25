import { NextRequest, NextResponse } from "next/server";
import { getStockQuote, getStockProfile, getStockFundamentals } from "@/lib/finnhub";
import { getHistoricalCandles, getFiveYearDailyCandles } from "@/lib/twelvedata";
import {
  getNgxQuote,
  getNgxProfile,
  getNgxFundamentals,
  isNgxSymbol,
  getNgxCandlesForRange,
  getNgxHistory,
} from "@/lib/ngx";
import type {
  StockQuote,
  StockProfile,
  StockFundamentals,
  CandleDataPoint,
  Market,
} from "@/types/stock";

export interface StockDetailsResponse {
  symbol: string;
  market: Market;
  quote: StockQuote | null;
  profile: StockProfile | null;
  fundamentals: StockFundamentals;
  candles: CandleDataPoint[];
  allCandles?: CandleDataPoint[];
  isCandlesAvailable: boolean;
  candlesErrorMessage?: string;
  candlesLastUpdated?: string;
  notes?: string;
}

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const rawSymbol = searchParams.get("symbol");
  const rawMarket = searchParams.get("market")?.toUpperCase() as Market | undefined;

  if (!rawSymbol || rawSymbol.trim().length === 0) {
    return NextResponse.json(
      { error: "Missing ticker symbol" },
      { status: 400 }
    );
  }

  const symbol = rawSymbol.trim().toUpperCase();

  try {
    // 1. Determine market: if explicitly 'NG', or if not specified and exists in NGX list
    const isNgx = rawMarket === "NG" || (rawMarket !== "US" && (await isNgxSymbol(symbol)));

    if (isNgx) {
      const [quote, profile, fundamentals, candlesRes, historyEnvelope] = await Promise.all([
        getNgxQuote(symbol),
        getNgxProfile(symbol),
        getNgxFundamentals(symbol),
        getNgxCandlesForRange(symbol, "1M"),
        getNgxHistory(symbol),
      ]);

      if (!quote) {
        return NextResponse.json(
          { error: `Unable to find quote for Nigerian stock ${symbol}.` },
          { status: 404 }
        );
      }

      const responseData: StockDetailsResponse = {
        symbol,
        market: "NG",
        quote,
        profile,
        fundamentals,
        candles: candlesRes.candles || [],
        allCandles: historyEnvelope?.candles || candlesRes.candles || [],
        isCandlesAvailable: candlesRes.isAvailable,
        candlesErrorMessage: candlesRes.errorMessage,
        candlesLastUpdated: candlesRes.lastUpdated,
        notes: "Nigerian data: NGN Market and iTick. Delayed.",
      };

      return NextResponse.json(responseData);
    }

    // 2. Otherwise handle as US stock (never call Twelve Data or Finnhub for NGX)
    const [quote, profile, fundamentals] = await Promise.all([
      getStockQuote(symbol),
      getStockProfile(symbol),
      getStockFundamentals(symbol),
    ]);

    if (!quote) {
      return NextResponse.json(
        { error: `Unable to find quote for symbol ${symbol}. Free tier supports major US equities.` },
        { status: 404 }
      );
    }

    // Fetch initial 1M candles and 5Y master dataset (cached)
    const [candlesRes, master5Y] = await Promise.all([
      getHistoricalCandles(symbol, "1M", quote.currentPrice),
      getFiveYearDailyCandles(symbol, quote.currentPrice),
    ]);

    const responseData: StockDetailsResponse = {
      symbol,
      market: "US",
      quote,
      profile,
      fundamentals,
      candles: candlesRes.candles || [],
      allCandles: master5Y.candles || candlesRes.candles || [],
      isCandlesAvailable: candlesRes.isAvailable,
      candlesErrorMessage: candlesRes.errorMessage,
      notes: candlesRes.notes,
    };

    return NextResponse.json(responseData);
  } catch (err) {
    console.error(`[API /api/stock] Unexpected error for ${symbol}:`, err);
    return NextResponse.json(
      { error: "An unexpected error occurred while fetching stock details." },
      { status: 500 }
    );
  }
}
