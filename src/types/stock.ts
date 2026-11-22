export type Market = "US" | "NG";

export type MarketStatus = "open" | "closed" | "pre-market" | "after-hours";

export interface StockQuote {
  symbol: string;
  market?: Market;
  currentPrice: number;
  change: number;
  percentChange: number;
  highPriceOfDay: number;
  lowPriceOfDay: number;
  openPriceOfDay: number;
  previousClosePrice: number;
  timestamp: number;
  marketStatus: MarketStatus;
  lastUpdated?: string;
  isMock?: boolean;
}

export interface StockProfile {
  symbol: string;
  name: string;
  country: string;
  currency: string;
  exchange: string;
  market?: Market;
  ipo?: string;
  marketCapitalization: number; // in Millions USD (US) or total NGN (NG)
  shareOutstanding?: number;
  logo?: string;
  phone?: string;
  weburl?: string;
  finnhubIndustry?: string;
  sector?: string;
  subSector?: string;
  marketClassification?: string;
  isMock?: boolean;
}

export interface SearchResultItem {
  description: string;
  displaySymbol: string;
  symbol: string;
  type: string;
  market?: Market;
}

export type TimeRange = "1D" | "1W" | "1M" | "6M" | "1Y" | "2Y" | "5Y";

export interface CandleDataPoint {
  time: string | number; // 'YYYY-MM-DD' or Unix timestamp in seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface HistoricalCandlesResponse {
  symbol: string;
  range: TimeRange;
  market?: Market;
  candles: CandleDataPoint[];
  isAvailable: boolean;
  isRateLimited?: boolean;
  errorMessage?: string;
  notes?: string;
  lastUpdated?: string;
  isMock?: boolean;
}

export interface EarningsQuarter {
  period: string; // e.g. "2024-Q3"
  actual: number | null;
  estimate: number | null;
  surprise?: number | null;
  surprisePercent?: number | null;
}

export interface StockFundamentals {
  symbol: string;
  market?: Market;
  marketCap: number | null; // In Millions USD (US) or total NGN (NG)
  peRatio: number | null;
  eps: number | null;
  week52High: number | null;
  week52Low: number | null;
  dividendYield: number | null;
  beta: number | null;
  roe: number | null;
  avgVolume10D?: number | null;
  earningsTrend?: EarningsQuarter[];
  change1mPercent?: number | null;
  changeYtdPercent?: number | null;
  change52wPercent?: number | null;
  notes?: string;
  isAvailable: boolean;
  isMock?: boolean;
}
