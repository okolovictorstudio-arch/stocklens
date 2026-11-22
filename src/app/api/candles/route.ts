import { NextRequest, NextResponse } from "next/server";
import { getHistoricalCandles } from "@/lib/twelvedata";
import { getNgxCandlesForRange, isNgxSymbol } from "@/lib/ngx";
import type { TimeRange, Market } from "@/types/stock";

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const symbol = searchParams.get("symbol");
  const rawMarket = searchParams.get("market")?.toUpperCase() as Market | undefined;
  const range = (searchParams.get("range") || "1M") as TimeRange;
  const basePriceStr = searchParams.get("basePrice");
  const basePrice = basePriceStr ? parseFloat(basePriceStr) : undefined;

  if (!symbol || symbol.trim().length === 0) {
    return NextResponse.json({ error: "Missing symbol" }, { status: 400 });
  }

  const cleanSymbol = symbol.trim().toUpperCase();

  try {
    // 1. NGX Stock: Fetch from iTick provider, NEVER call Twelve Data
    const isNgx = rawMarket === "NG" || (rawMarket !== "US" && (await isNgxSymbol(cleanSymbol)));

    if (isNgx) {
      // Clamp NGX range to allowed options: 1M, 6M, 1Y, 2Y (default to 1M if 1D, 1W, 5Y passed)
      const ngxRange: TimeRange =
        range === "6M" || range === "1Y" || range === "2Y" ? range : "1M";

      const data = await getNgxCandlesForRange(cleanSymbol, ngxRange);
      return NextResponse.json(data);
    }

    // 2. US Stock: Fetch from Twelve Data
    const data = await getHistoricalCandles(cleanSymbol, range, basePrice);
    return NextResponse.json(data);
  } catch (err) {
    console.error("[API /api/candles] Error:", err);
    return NextResponse.json(
      {
        symbol: cleanSymbol,
        range,
        candles: [],
        isAvailable: false,
        errorMessage: "Unable to load candles at this time.",
      },
      { status: 200 } // return 200 with error flag so client handles it gracefully
    );
  }
}
