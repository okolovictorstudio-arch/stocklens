# StockLens

An intelligent, beginner-friendly stock research web application designed to help everyday investors make sense of equity markets with verified facts, plain-language metric breakdowns, and interactive charts.

StockLens supports both **US Equities** (NYSE, NASDAQ) and the **Nigerian Exchange (NGX)**.

---

## Key Features

- **Dual-Market Support**: Seamlessly toggle between US Equities and the Nigerian Exchange (NGX).
- **Interactive Price Charts**:
  - **US Stocks**: Candlestick and Line charts with timeframes (`1D`, `1W`, `1M`, `6M`, `1Y`, `5Y`), volume histogram, overlays (`SMA 20`, `SMA 50`, `SMA 200`, `EMA 20`), and oscillators (`RSI 14`, `MACD`).
  - **Nigerian Stocks (NGX)**: Clean Line (area) chart of closing prices with Nigerian Naira (`₦`) axes and labels, ranges (`1M`, `6M`, `1Y`, `2Y`), and overlays (`SMA 20`, `SMA 50`, `SMA 200`).
- **At-A-Glance Metric Summaries**:
  - Company Size categorization (Small, Medium, Large, Giant) calibrated for USD and NGN.
  - Yearly price corridors (Near low, In the middle, Near high).
  - Price stability / Ups & downs (`Calm`, `Moderate`, `Bumpy`) computed from real historical closing price drops over the past year.
  - Cash dividend indicators.
- **Strict Free-Tier Rate Limiting & Long-Term Retention**:
  - NGN Market single-call market-wide cache (`ngx:companies`) protecting the 3,000 monthly quota.
  - iTick 4-requests-per-minute queue ensuring free plan compliance (limit: 5 req/min).
  - 400-day cache retention in Supabase `api_cache` ensuring historical data survives beyond key expiration.
  - Background refresh after 7 days that always falls back to the last known good copy on failure.
- **AI Stock Overviews**:
  - Plain-language AI breakdowns powered by Google Gemini for US stocks.
  - Clear neutral status for Nigerian stocks while Step C is finalized.

---

## Environment Variables

Copy `.env.example` to `.env.local` and configure your API keys:

```bash
cp .env.example .env.local
```

| Variable | Provider | Purpose |
|---|---|---|
| `SUPABASE_URL` | Supabase | Database & persistent caching |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase | Server-side database access |
| `FINNHUB_API_KEY` | Finnhub | US quotes, profiles, and symbol search |
| `TWELVE_DATA_API_KEY` | Twelve Data | US historical candlestick bars |
| `GEMINI_API_KEY` | Google Gemini | AI stock explanations & insights |
| `NGN_MARKET_API_KEY` | NGN Market | Nigerian equities real-time quotes |
| `ITICK_API_KEY` | iTick | Nigerian historical daily price bars |
| `ITICK_BASE_URL` | iTick | API base URL (`https://api-free.itick.org`) |

---

## Development & Testing

Run lint and build checks:

```bash
npm run lint
npm run build
```
