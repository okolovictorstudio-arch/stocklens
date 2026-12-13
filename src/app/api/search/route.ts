import { NextRequest, NextResponse } from "next/server";
import { searchSymbols } from "@/lib/finnhub";
import { getNgxCompanies } from "@/lib/ngx";
import type { SearchResultItem } from "@/types/stock";

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const q = searchParams.get("q");

  if (!q || q.trim().length === 0) {
    return NextResponse.json({ results: [] });
  }

  try {
    const cleanQuery = q.trim();
    const upperQuery = cleanQuery.toUpperCase();

    // Load NGX list once and avoid calling US provider (Finnhub) for Nigerian tickers
    const ngxEnvelope = await getNgxCompanies().catch(() => null);
    const ngxCompanies = ngxEnvelope?.companies ?? [];
    const isNgx = ngxCompanies.some((c) => c.symbol.toUpperCase() === upperQuery);

    const ngxResults: SearchResultItem[] = ngxCompanies
      .filter(
        (c) =>
          c.symbol.toUpperCase().includes(upperQuery) ||
          c.name.toUpperCase().includes(upperQuery)
      )
      .slice(0, 8)
      .map((c) => ({
        symbol: c.symbol,
        displaySymbol: c.symbol,
        description: c.name,
        type: "NGX Common Stock",
        market: "NG",
      }));

    const usResults = isNgx
      ? ([] as SearchResultItem[])
      : await searchSymbols(cleanQuery).catch((err) => {
          console.warn("[API /api/search] Finnhub error:", err);
          return [] as SearchResultItem[];
        });

    // Ensure market tags are explicitly assigned
    const taggedUs: SearchResultItem[] = usResults.map((item) => ({
      ...item,
      market: "US",
    }));

    const merged: SearchResultItem[] = [...ngxResults, ...taggedUs];

    return NextResponse.json({ results: merged });
  } catch (err) {
    console.error("[API /api/search] Error:", err);
    return NextResponse.json(
      { results: [], error: "Failed to search symbols" },
      { status: 500 }
    );
  }
}
