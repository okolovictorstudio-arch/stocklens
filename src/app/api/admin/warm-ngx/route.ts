import { NextRequest, NextResponse } from "next/server";
import { getNgxCompanies } from "@/lib/ngx";
import { getNgxHistory, getStoredNgxHistory } from "@/lib/itick";

export const maxDuration = 300;

export async function GET(request: NextRequest) {
  return handleWarmUp(request);
}

export async function POST(request: NextRequest) {
  return handleWarmUp(request);
}

async function handleWarmUp(request: NextRequest) {
  const serverToken = process.env.WARM_TOKEN?.trim();

  // Refuse to run if WARM_TOKEN is missing on server
  if (!serverToken) {
    return NextResponse.json(
      { error: "WARM_TOKEN is not configured on the server." },
      { status: 403 }
    );
  }

  const { searchParams } = new URL(request.url);
  const token = (searchParams.get("token") || searchParams.get("secret") || "").trim();

  // Validate secret passed as query parameter
  if (!token || token !== serverToken) {
    return NextResponse.json(
      { error: "Unauthorized: Invalid or missing token." },
      { status: 401 }
    );
  }

  const limitParam = parseInt(searchParams.get("limit") || "60", 10);
  const limit = isNaN(limitParam) || limitParam <= 0 ? 60 : limitParam;

  try {
    const { companies } = await getNgxCompanies();
    if (!companies || companies.length === 0) {
      return NextResponse.json({
        success: false,
        message: "No Nigerian companies found in cache.",
        done: [],
        skipped: [],
        failed: [],
      });
    }

    // Sort descending by market capitalization
    const sorted = [...companies].sort((a, b) => (b.market_cap || 0) - (a.market_cap || 0));
    const targetBatch = sorted.slice(0, limit);

    const done: string[] = [];
    const skipped: string[] = [];
    const failed: Array<{ symbol: string; error: string }> = [];
    let stoppedReason: string | undefined;

    const SEVEN_DAYS_MS = 7 * 86_400 * 1000;
    const now = Date.now();

    for (const company of targetBatch) {
      const sym = company.symbol.toUpperCase();

      try {
        // Skip symbols whose stored history is under 7 days old
        const existing = await getStoredNgxHistory(sym);
        if (existing && existing.candles && existing.candles.length > 0) {
          const age = now - (existing.fetched_at || 0);
          if (age < SEVEN_DAYS_MS) {
            skipped.push(sym);
            continue;
          }
        }

        // Fetch sequentially respecting the existing 4-per-minute queue
        const envelope = await getNgxHistory(sym);

        if (!envelope || !envelope.candles || envelope.candles.length === 0) {
          failed.push({ symbol: sym, error: "History data empty or not returned." });
        } else {
          done.push(sym);
        }
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err);
        failed.push({ symbol: sym, error: errMsg });

        const lower = errMsg.toLowerCase();
        const isAuthError =
          lower.includes("401") ||
          lower.includes("403") ||
          lower.includes("token") ||
          lower.includes("unauthorized") ||
          lower.includes("auth");

        const isQuotaError =
          lower.includes("429") ||
          lower.includes("quota") ||
          lower.includes("rate limit") ||
          lower.includes("limit reached") ||
          lower.includes("credits");

        // Stop on first auth or quota error
        if (isAuthError || isQuotaError) {
          stoppedReason = `Stopped sequential warm-up at ${sym} due to auth/quota error: ${errMsg}`;
          console.warn(`[/api/admin/warm-ngx] ${stoppedReason}`);
          break;
        }
      }
    }

    return NextResponse.json({
      success: true,
      processed: done.length + skipped.length + failed.length,
      done,
      skipped,
      failed,
      stoppedReason,
    });
  } catch (err: unknown) {
    console.error("[/api/admin/warm-ngx Error]:", err);
    return NextResponse.json(
      { error: "Warm-up process encountered an error." },
      { status: 500 }
    );
  }
}
