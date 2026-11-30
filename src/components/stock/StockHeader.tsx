"use client";

import * as React from "react";
import { TrendingUp, TrendingDown, Clock, Building2, Bookmark, Check } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { StockQuote, StockProfile, MarketStatus } from "@/types/stock";
import { formatNgxDate } from "@/lib/ngx";
import { getOrCreateDeviceId } from "@/lib/device-id";

interface StockHeaderProps {
  quote: StockQuote;
  profile: StockProfile | null;
}

function getMarketStatusBadge(status: MarketStatus, market: "US" | "NG", lastUpdated?: string) {
  if (status === "open") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
        <span className="size-1.5 rounded-full bg-emerald-500 animate-pulse" />
        Market Open
      </span>
    );
  }

  if (market === "NG") {
    const formattedDate = formatNgxDate(lastUpdated);
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/60 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
        <Clock className="size-3" />
        Last closing price{formattedDate ? ` (${formattedDate})` : ""}
      </span>
    );
  }

  switch (status) {
    case "pre-market":
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/20 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-400">
          <span className="size-1.5 rounded-full bg-amber-500" />
          Pre-Market
        </span>
      );
    case "after-hours":
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/20 bg-sky-500/10 px-2.5 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-400">
          <span className="size-1.5 rounded-full bg-sky-500" />
          After-Hours
        </span>
      );
    case "closed":
    default:
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/60 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
          <Clock className="size-3" />
          Market Closed
        </span>
      );
  }
}

export function StockHeader({ quote, profile }: StockHeaderProps) {
  const market = quote.market || profile?.market || "US";
  const isNG = market === "NG";
  const currencySymbol = isNG ? "₦" : "$";
  const isPositive = quote.change >= 0;
  const companyName = profile?.name || quote.symbol;
  const exchange = isNG ? "NGX" : (profile?.exchange || "US Equities");
  const currency = isNG ? "NGN" : (profile?.currency || "USD");

  const [isWatchlisted, setIsWatchlisted] = React.useState(false);

  // Sync Watchlist State
  React.useEffect(() => {
    let isCancelled = false;
    async function checkWatchlist() {
      try {
        const deviceId = getOrCreateDeviceId();
        const res = await fetch("/api/watchlist", {
          headers: { "x-device-id": deviceId },
        });
        if (res.ok) {
          const json = await res.json();
          if (!isCancelled && Array.isArray(json.items)) {
            setIsWatchlisted(
              json.items.some(
                (i: { ticker: string; market?: string }) =>
                  i.ticker === quote.symbol && (!i.market || i.market === market)
              )
            );
          }
        }
      } catch {}
    }
    checkWatchlist();

    const handleUpdate = () => checkWatchlist();
    window.addEventListener("stocklens_watchlist_updated", handleUpdate);
    return () => {
      isCancelled = true;
      window.removeEventListener("stocklens_watchlist_updated", handleUpdate);
    };
  }, [quote.symbol, market]);

  const handleToggleWatchlist = async () => {
    const nextState = !isWatchlisted;
    setIsWatchlisted(nextState);
    const deviceId = getOrCreateDeviceId();

    try {
      if (nextState) {
        await fetch("/api/watchlist", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-device-id": deviceId,
          },
          body: JSON.stringify({
            ticker: quote.symbol,
            companyName,
            market,
          }),
        });
      } else {
        await fetch(
          `/api/watchlist?ticker=${encodeURIComponent(quote.symbol)}&market=${encodeURIComponent(market)}`,
          {
            method: "DELETE",
            headers: { "x-device-id": deviceId },
          }
        );
      }
      window.dispatchEvent(new Event("stocklens_watchlist_updated"));
    } catch {
      setIsWatchlisted(!nextState);
    }
  };

  const formatPrice = (val: number) => {
    return `${currencySymbol}${val.toLocaleString(undefined, {
      minimumFractionDigits: isNG ? 0 : 2,
      maximumFractionDigits: 2,
    })}`;
  };

  return (
    <div className="rounded-2xl border border-border bg-card p-6 shadow-2xs space-y-5">
      {/* Top row: Symbol, Name, Badges, Watchlist button */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground font-mono">
              {quote.symbol}
            </h1>
            <Badge variant="outline" className="text-xs font-mono">
              {exchange}
            </Badge>
            <Badge variant="secondary" className="text-xs font-mono">
              {currency}
            </Badge>
            {isNG && (
              <Badge variant="secondary" className="text-xs bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20">
                Delayed
              </Badge>
            )}
            {getMarketStatusBadge(quote.marketStatus, market, quote.lastUpdated)}
          </div>
          <div className="text-sm sm:text-base text-muted-foreground flex flex-wrap items-center gap-1.5">
            <Building2 className="size-3.5 shrink-0" />
            <span>{companyName}</span>
            {isNG ? (
              <>
                {profile?.sector && (
                  <>
                    <span className="text-border">•</span>
                    <span className="text-xs font-medium">{profile.sector}</span>
                  </>
                )}
                {profile?.subSector && (
                  <>
                    <span className="text-border">•</span>
                    <span className="text-xs">{profile.subSector}</span>
                  </>
                )}
                {profile?.marketClassification && (
                  <>
                    <span className="text-border">•</span>
                    <span className="text-xs text-primary">{profile.marketClassification}</span>
                  </>
                )}
              </>
            ) : (
              profile?.finnhubIndustry && (
                <>
                  <span className="text-border">•</span>
                  <span className="text-xs">{profile.finnhubIndustry}</span>
                </>
              )
            )}
          </div>
        </div>

        {/* Watchlist toggle button */}
        <Button
          variant="outline"
          size="sm"
          onClick={handleToggleWatchlist}
          className={`self-start sm:self-auto gap-1.5 text-xs rounded-lg cursor-pointer ${
            isWatchlisted ? "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400" : ""
          }`}
          title={isWatchlisted ? "Remove from Watchlist" : "Add to Watchlist"}
        >
          {isWatchlisted ? (
            <>
              <Check className="size-3.5" />
              <span>Watchlisted</span>
            </>
          ) : (
            <>
              <Bookmark className="size-3.5 text-muted-foreground" />
              <span>Watchlist</span>
            </>
          )}
        </Button>
      </div>

      {/* Bottom row: Big Price, Change %, Key Day Levels */}
      <div className="flex flex-wrap items-baseline justify-between gap-4 pt-2 border-t border-border/50">
        <div className="flex items-baseline gap-3">
          <div className="text-3xl sm:text-4xl font-bold tracking-tight text-foreground font-mono tabular-nums">
            {formatPrice(quote.currentPrice)}
          </div>
          <div
            className={`flex items-center gap-1 text-sm sm:text-base font-semibold font-mono tabular-nums ${
              isPositive ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
            }`}
          >
            {isPositive ? <TrendingUp className="size-4.5" /> : <TrendingDown className="size-4.5" />}
            <span>
              {isPositive ? "+" : ""}
              {formatPrice(quote.change)} ({isPositive ? "+" : ""}
              {quote.percentChange.toFixed(2)}%)
            </span>
            <span className="text-xs font-normal text-muted-foreground font-sans ml-1">Today</span>
          </div>
        </div>

        {/* Day stat chips */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono text-muted-foreground">
          <div>
            <span className="text-muted-foreground/70">Prev Close: </span>
            <span className="font-semibold text-foreground tabular-nums">
              {formatPrice(quote.previousClosePrice)}
            </span>
          </div>
          <div>
            <span className="text-muted-foreground/70">Day Open: </span>
            <span className="font-semibold text-foreground tabular-nums">
              {formatPrice(quote.openPriceOfDay)}
            </span>
          </div>
          {quote.lowPriceOfDay !== null && quote.highPriceOfDay !== null && (
            <div>
              <span className="text-muted-foreground/70">Day Range: </span>
              <span className="font-semibold text-foreground tabular-nums">
                {formatPrice(quote.lowPriceOfDay)} - {formatPrice(quote.highPriceOfDay)}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Delayed source line for NGX */}
      {isNG && (
        <div className="text-[12px] text-muted-foreground/80 pt-1 border-t border-border/30">
          Nigerian data: NGN Market and iTick. Delayed.
        </div>
      )}
    </div>
  );
}
