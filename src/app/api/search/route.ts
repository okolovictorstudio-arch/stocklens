import { NextRequest, NextResponse } from "next/server";
import { searchSymbols } from "@/lib/finnhub";
import { searchNgxCompanies, isNgxSymbol } from "@/lib/ngx";
import type { SearchResultItem } from "@/types/stock";

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const q = searchParams.get("q");

  if (!q || q.trim().length === 0) {
    return NextResponse.json({ results: [] });
  }

  try {
    const cleanQuery = q.trim();

    // Make sure no US data provider (Finnhub) is called with a Nigerian ticker
    const isNgx = await isNgxSymbol(cleanQuery);

    const [usResults, ngxResults] = await Promise.all([
      isNgx
        ? Promise.resolve([] as SearchResultItem[])
        : searchSymbols(cleanQuery).catch((err) => {
            console.warn("[API /api/search] Finnhub error:", err);
            return [] as SearchResultItem[];
          }),
      searchNgxCompanies(cleanQuery).catch((err) => {
        console.warn("[API /api/search] NGX search error:", err);
        return [] as SearchResultItem[];
      }),
    ]);

    // Ensure market tags are explicitly assigned
    const taggedUs: SearchResultItem[] = usResults.map((item) => ({
      ...item,
      market: "US",
    }));

    const taggedNgx: SearchResultItem[] = ngxResults.map((item) => ({
      ...item,
      market: "NG",
    }));

    // If query matches NGX ticker or company exactly or closely, show NGX alongside US
    const merged: SearchResultItem[] = [...taggedNgx, ...taggedUs];

    return NextResponse.json({ results: merged });
  } catch (err) {
    console.error("[API /api/search] Error:", err);
    return NextResponse.json(
      { results: [], error: "Failed to search symbols" },
      { status: 500 }
    );
  }
}
