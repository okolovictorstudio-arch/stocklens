"use client";

import * as React from "react";
import {
  Building2,
  TrendingUp,
  TrendingDown,
  Scale,
  Activity,
  Coins,
  Compass,
  HelpCircle,
  Star,
  Info,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { StockQuote, StockProfile, StockFundamentals, CandleDataPoint } from "@/types/stock";
import { computeAtAGlanceOverview } from "@/lib/analytics";
import { cleanCompanyName } from "@/lib/utils";
import { getOrCreateDeviceId } from "@/lib/device-id";
import { formatNgxDate } from "@/lib/ngx";

interface AtAGlanceCardProps {
  quote: StockQuote;
  profile: StockProfile | null;
  fundamentals: StockFundamentals;
  candles: CandleDataPoint[];
}

function formatPlainWordChange(pct: number | null | undefined, periodName: string): string {
  if (pct === null || pct === undefined || isNaN(pct)) {
    return `${periodName}: Data not available`;
  }
  const formatted = Math.abs(pct).toFixed(1);
  if (pct > 0.05) return `${periodName}: Up ${formatted}%`;
  if (pct < -0.05) return `${periodName}: Down ${formatted}%`;
  return `${periodName}: Flat (0.0%)`;
}

export function AtAGlanceCard({
  quote,
  profile,
  fundamentals,
  candles,
}: AtAGlanceCardProps) {
  const market = quote.market || profile?.market || "US";
  const isNG = market === "NG";
  const currencySymbol = isNG ? "₦" : "$";
  const isPositive = quote.change >= 0;
  const companyName = cleanCompanyName(profile?.name || quote.symbol);
  const [isWatchlisted, setIsWatchlisted] = React.useState(false);

  // Sync watchlist status
  React.useEffect(() => {
    let isCancelled = false;

    async function checkStatus() {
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
      } catch {
        // Fallback gracefully
      }
    }

    checkStatus();

    const handleUpdate = () => checkStatus();
    window.addEventListener("stocklens_watchlist_updated", handleUpdate);
    return () => {
      isCancelled = true;
      window.removeEventListener("stocklens_watchlist_updated", handleUpdate);
    };
  }, [quote.symbol, market]);

  const handleToggleStar = async () => {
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

  const overview = React.useMemo(() => {
    return computeAtAGlanceOverview({
      marketCapMillions: fundamentals.marketCap,
      currentPrice: quote.currentPrice,
      low52: fundamentals.week52Low,
      high52: fundamentals.week52High,
      candles,
      beta: fundamentals.beta,
      dividendYield: fundamentals.dividendYield,
      market,
    });
  }, [
    fundamentals.marketCap,
    quote.currentPrice,
    fundamentals.week52Low,
    fundamentals.week52High,
    candles,
    fundamentals.beta,
    fundamentals.dividendYield,
    market,
  ]);

  const formatPrice = (val: number) => {
    return `${currencySymbol}${val.toLocaleString(undefined, {
      minimumFractionDigits: isNG ? 0 : 2,
      maximumFractionDigits: 2,
    })}`;
  };

  const closingDateText = isNG && quote.marketStatus === "closed"
    ? formatNgxDate(quote.lastUpdated)
    : "";

  return (
    <div className="rounded-2xl border border-border bg-card p-5 sm:p-6 shadow-2xs space-y-5">
      {/* Top row: Company name first, ticker second, market classification */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-foreground">
              {companyName}
            </h2>
            <span className="font-mono text-sm font-semibold text-muted-foreground bg-muted px-2 py-0.5 rounded-md">
              {quote.symbol}
            </span>
            <Badge
              variant="outline"
              className={`text-xs font-semibold ${
                isNG
                  ? "border-emerald-600/30 text-emerald-700 dark:text-emerald-400 bg-emerald-500/10"
                  : "border-sky-600/30 text-sky-700 dark:text-sky-400 bg-sky-500/10"
              }`}
            >
              {isNG ? "NGX" : "US"}
            </Badge>
            {isNG && (
              <Badge variant="secondary" className="text-xs bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20">
                Delayed
              </Badge>
            )}
            <button
              type="button"
              onClick={handleToggleStar}
              aria-label={isWatchlisted ? "Remove from watchlist" : "Add to watchlist"}
              className={`flex size-11 min-h-[44px] min-w-[44px] items-center justify-center rounded-xl transition-colors cursor-pointer ${
                isWatchlisted
                  ? "text-amber-500 hover:bg-amber-500/10"
                  : "text-muted-foreground/60 hover:text-foreground hover:bg-muted"
              }`}
              title={isWatchlisted ? "Remove from watchlist" : "Add to watchlist"}
            >
              <Star className={`size-5 ${isWatchlisted ? "fill-amber-500" : ""}`} />
            </button>
          </div>

          <div className="mt-1 text-sm text-muted-foreground flex flex-wrap items-center gap-2">
            <Building2 className="size-4 shrink-0 text-muted-foreground/70" />
            {isNG ? (
              <>
                <span>{profile?.sector || "Nigerian Equities"}</span>
                {profile?.subSector && (
                  <>
                    <span className="text-muted-foreground/40">•</span>
                    <span>{profile.subSector}</span>
                  </>
                )}
                {profile?.marketClassification && (
                  <>
                    <span className="text-muted-foreground/40">•</span>
                    <span className="font-medium text-foreground">{profile.marketClassification}</span>
                  </>
                )}
              </>
            ) : (
              <>
                <span>{profile?.finnhubIndustry || "US Equities"}</span>
                {profile?.exchange && (
                  <>
                    <span className="text-muted-foreground/40">•</span>
                    <span>{profile.exchange}</span>
                  </>
                )}
              </>
            )}
          </div>
        </div>

        {/* Current price and daily change */}
        <div className="flex flex-col sm:items-end">
          <div className="flex items-baseline gap-2.5 sm:text-right">
            <div className="text-2xl sm:text-3xl font-bold text-foreground font-sans tabular-nums">
              {formatPrice(quote.currentPrice)}
            </div>
            <div
              className={`flex items-center gap-1 text-sm sm:text-base font-semibold font-sans tabular-nums ${
                isPositive
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-rose-600 dark:text-rose-400"
              }`}
            >
              {isPositive ? (
                <TrendingUp className="size-4 shrink-0" />
              ) : (
                <TrendingDown className="size-4 shrink-0" />
              )}
              <span>
                {isPositive ? "+" : ""}
                {formatPrice(quote.change)} ({isPositive ? "+" : ""}
                {quote.percentChange.toFixed(2)}%)
              </span>
            </div>
          </div>
          <div className="text-xs text-muted-foreground mt-0.5 font-medium">
            {quote.marketStatus === "open"
              ? "Market open"
              : `Last closing price${closingDateText ? ` (${closingDateText})` : ""}`}
          </div>
        </div>
      </div>

      {/* 4 Plain-Language At-A-Glance Metric Chips */}
      <div>
        <div className="text-sm font-semibold uppercase tracking-wider text-muted-foreground mb-3 flex items-center gap-2">
          <span>At a glance</span>
          <span className="text-sm font-normal lowercase tracking-normal text-muted-foreground/70">
            (essential facts in plain language)
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* 1. Company Size */}
          <div className="rounded-xl border border-border/80 bg-muted/30 p-4 space-y-2 hover:border-foreground/20 transition-colors">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-muted-foreground flex items-center gap-1.5">
                <Scale className="size-4 text-muted-foreground/70" />
                <span>Company size</span>
              </span>
              <Tooltip>
                <TooltipTrigger
                  aria-label="Explain company size"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center p-2 text-muted-foreground/60 hover:text-foreground cursor-pointer rounded-lg -mr-2 -mt-2"
                >
                  <HelpCircle className="size-4" />
                </TooltipTrigger>
                <TooltipContent className="max-w-xs text-sm">
                  <p className="font-semibold text-foreground">Market Size</p>
                  <p className="mt-1 text-muted-foreground leading-relaxed">
                    {overview.companySize.explanation}
                  </p>
                </TooltipContent>
              </Tooltip>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <div className="text-base sm:text-lg font-bold text-foreground">
                {overview.companySize.label}
              </div>
              <span className="text-sm font-sans font-medium text-muted-foreground tabular-nums truncate max-w-[140px]">
                {overview.companySize.formattedCap}
              </span>
            </div>
          </div>

          {/* 2. Current Price Position */}
          <div className="rounded-xl border border-border/80 bg-muted/30 p-4 space-y-2 hover:border-foreground/20 transition-colors">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-muted-foreground flex items-center gap-1.5">
                <Compass className="size-4 text-muted-foreground/70" />
                <span>Yearly price range</span>
              </span>
              <Tooltip>
                <TooltipTrigger
                  aria-label="Explain yearly price range"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center p-2 text-muted-foreground/60 hover:text-foreground cursor-pointer rounded-lg -mr-2 -mt-2"
                >
                  <HelpCircle className="size-4" />
                </TooltipTrigger>
                <TooltipContent className="max-w-xs text-sm">
                  <p className="font-semibold text-foreground">52-Week Position</p>
                  <p className="mt-1 text-muted-foreground leading-relaxed">
                    {overview.pricePosition.explanation}
                  </p>
                </TooltipContent>
              </Tooltip>
            </div>
            <div className="space-y-1.5">
              <div className="text-base sm:text-lg font-bold text-foreground">
                {overview.pricePosition.label}
              </div>
              {overview.pricePosition.positionPct !== null && (
                <div className="w-full bg-border/60 rounded-full h-2 overflow-hidden">
                  <div
                    className="bg-primary h-full rounded-full transition-all duration-300"
                    style={{ width: `${Math.min(100, Math.max(5, overview.pricePosition.positionPct))}%` }}
                  />
                </div>
              )}
            </div>
          </div>

          {/* 3. Ups and Downs (Volatility) */}
          <div className="rounded-xl border border-border/80 bg-muted/30 p-4 space-y-2 hover:border-foreground/20 transition-colors">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-muted-foreground flex items-center gap-1.5">
                <Activity className="size-4 text-muted-foreground/70" />
                <span>Ups & downs</span>
              </span>
              <Tooltip>
                <TooltipTrigger
                  aria-label="Explain price volatility"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center p-2 text-muted-foreground/60 hover:text-foreground cursor-pointer rounded-lg -mr-2 -mt-2"
                >
                  <HelpCircle className="size-4" />
                </TooltipTrigger>
                <TooltipContent className="max-w-xs text-sm">
                  <p className="font-semibold text-foreground">Price Stability</p>
                  <p className="mt-1 text-muted-foreground leading-relaxed">
                    {overview.volatility.explanation}
                  </p>
                </TooltipContent>
              </Tooltip>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <div className="text-base sm:text-lg font-bold text-foreground">
                {overview.volatility.label}
              </div>
              {overview.volatility.maxDrawdownPct !== null ? (
                <span className="text-sm font-sans font-medium text-muted-foreground tabular-nums">
                  -{overview.volatility.maxDrawdownPct.toFixed(1)}% dip
                </span>
              ) : overview.volatility.beta !== null ? (
                <span className="text-sm font-sans font-medium text-muted-foreground tabular-nums">
                  β {overview.volatility.beta.toFixed(2)}
                </span>
              ) : null}
            </div>
          </div>

          {/* 4. Pays Dividends */}
          <div className="rounded-xl border border-border/80 bg-muted/30 p-4 space-y-2 hover:border-foreground/20 transition-colors">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-muted-foreground flex items-center gap-1.5">
                <Coins className="size-4 text-muted-foreground/70" />
                <span>Pays dividends?</span>
              </span>
              <Tooltip>
                <TooltipTrigger
                  aria-label="Explain dividend payouts"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center p-2 text-muted-foreground/60 hover:text-foreground cursor-pointer rounded-lg -mr-2 -mt-2"
                >
                  <HelpCircle className="size-4" />
                </TooltipTrigger>
                <TooltipContent className="max-w-xs text-sm">
                  <p className="font-semibold text-foreground">Dividend Cash Payout</p>
                  <p className="mt-1 text-muted-foreground leading-relaxed">
                    {overview.dividend.explanation}
                  </p>
                </TooltipContent>
              </Tooltip>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <div className="text-base sm:text-lg font-bold text-foreground">
                {overview.dividend.label}
              </div>
              <Badge
                variant={overview.dividend.pays ? "default" : "secondary"}
                className="text-xs font-medium"
              >
                {isNG
                  ? "Not available"
                  : overview.dividend.pays
                  ? "Cash income"
                  : "Growth focus"}
              </Badge>
            </div>
          </div>
        </div>
      </div>

      {/* For NGX Stocks: Plain Words Performance & Verified Exchange Facts */}
      {isNG && (
        <div className="rounded-xl border border-border/80 bg-muted/20 p-4 space-y-3">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            <Info className="size-3.5 text-primary" />
            <span>Recent Share Price Changes (Plain Words)</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-sm">
            <div className="rounded-lg bg-background/80 p-2.5 border border-border/60">
              <span className="font-medium text-foreground">
                {formatPlainWordChange(fundamentals.change1mPercent, "Past Month")}
              </span>
            </div>
            <div className="rounded-lg bg-background/80 p-2.5 border border-border/60">
              <span className="font-medium text-foreground">
                {formatPlainWordChange(fundamentals.changeYtdPercent, "Year to Date")}
              </span>
            </div>
            <div className="rounded-lg bg-background/80 p-2.5 border border-border/60">
              <span className="font-medium text-foreground">
                {formatPlainWordChange(fundamentals.change52wPercent, "Past 52 Weeks")}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground pt-1 border-t border-border/40">
            <span>
              Classification: <strong className="text-foreground">{profile?.marketClassification || "Standard"}</strong>
              {profile?.subSector && ` • Sub-sector: ${profile.subSector}`}
            </span>
            <span className="italic">
              Nigerian data: NGN Market and iTick. Delayed.
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
