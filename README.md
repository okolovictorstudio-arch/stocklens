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
- **AI Stock Overviews & Quick Answers**:
  - Plain-language AI breakdowns powered by Google Gemini for both US and Nigerian stocks.
  - Nigerian overviews strictly grounded in verified facts from NGN Market and iTick: amounts in Naira (`₦`), zero outside company assumptions, explicit unavailable metrics list (P/E, EPS, dividends, ROE, beta, profit), no indicator names, and clear disclosure of price delay.
  - Code-computed Quick Summary fallback for both US and NG when Gemini is busy or daily limits are reached.
  - Transparent "Data used" verification drawer displaying exact numbers sent to the AI.
  - Code-computed quick questions with zero Gemini calls and no buy/sell verdicts.
- **Historical Investment Simulation ("What if I'd invested earlier?")**:
  - **US Stocks**: 1-year, 3-year, and 5-year historical simulations comparing lump sum upfront vs monthly dollar-cost averaging (DCA), maximum drawdown, and recovery timeline. Default $100 with quick picks ($50, $100, $500, $1,000).
  - **Nigerian Stocks (NGX)**: 1-year and 2-year periods using stored iTick closes under the strict step-series rule (last known close on or before each date, never the next bar). Default ₦100,000 with quick picks (₦50,000, ₦100,000, ₦500,000, ₦1,000,000). Numbers calculated purely in code and render immediately even if AI fails.
  - Transparent disclosures: "Based on share price only. Dividends are not included", "Monthly buying put in more money over time, so compare the percentages, not the amounts", and "Prices come from the free data plan. Days without a price change may be missing."
- **Side-by-Side Stock Comparison & Normalised Growth Charts**:
  - **NG with NG**: Compare Nigerian stocks over 1Y and 2Y with side-by-side metrics (price in ₦, 1-month, YTD, and 52-week changes, company size, sector, price position in year, ups and downs) and an overlaid normalized 100-baseline performance chart.
  - **US with US**: Compare US stocks across 1Y, 3Y, and 5Y with side-by-side metrics and normalized performance charts.
  - **Cross-Market (US vs NG)**: Overlaid normalized growth chart across overlapping timeframes with currency-specific nominal prices hidden and explicit disclosure: "Currencies differ and exchange-rate changes are not included."
  - **Quick Answers for Comparison**: Pure code-calculated answers with zero Gemini calls and no winner verdicts: "Which one pays more cash dividends?", "Which has grown more over the past year?", and "Which has bigger ups and downs?".
  - 24-hour persistent caching in `api_cache` for both investment simulations and comparison narratives.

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
