# Stock Analyzer: cheap or over-hyped?

Pick a stock from the **top 100 NASDAQ and top 500 NYSE** by market cap, the **quantum computing** and **gold miners** themes, or pinned **US, OTC, Tokyo (TSE), and Korea (KRX)** stocks to compare its share price with its profits.

**The rule:** take the last 10 fiscal years. Average the yearly stock gain, average the yearly profit growth.
Stock average **below** profit average = **cheap**. **Above** = **over-hyped**.

Everything is fetched live and kept in memory only. There is no database and no API key. From startup, the server reloads the stock list every 3 hours and recomputes the screener's fiscal-year growth in the background, so visitors don't wait on a cold fetch. A single stock's page is fetched when someone first opens it and cached for 6 hours.

## Run it

```
npm start          # then open http://localhost:3000 (also starts cloudflared quick tunnel if installed)
npm run start:local # run without Cloudflare tunnel (recommended on a VPS; respects PORT=3000)
npm test           # unit tests for the maths
```

Needs Node 20+ and an internet connection. No `npm install` (zero dependencies; Chart.js is vendored).
Deep links work: `http://localhost:3000/#NYSE:BRK.B`.

## Data sources (both free, no login)

| Data | Source |
|---|---|
| NASDAQ, NYSE, AMEX, OTC, TSE, and KRX listings, market cap, since-listing price gain | TradingView public screener (`scanner.tradingview.com`) |
| 20 years annual + 8 years quarterly net income, EPS, revenue, free cash flow, P/E | same |
| Monthly price history (split-adjusted and dividend-adjusted), cash dividend history | Yahoo Finance chart endpoint |

No TradingView account, cookie or session is used or needed. **Never paste cookies or tokens into this project.**

## Market screener

- The theme filters include common shares and ADRs on NASDAQ, NYSE, and NYSE American regardless of market cap. Quantum computing covers direct businesses and selected platform and hardware providers. Gold miners covers producers, explorers, and developers with significant gold operations or projects. Theme membership combines live TradingView name and industry matches with a maintained ticker list in `lib/tradingview.js`.
- **All-time stock gain** is price change and **net income growth** is the percentage change in annual net income over the same available fiscal years, beginning with the earliest comparable year with positive net income. Pairs need price and net income at both ends. The grid shows the date span and keeps missing values last in either sort direction.
- **(Net income growth + dividends) ÷ stock gain** adds the cash dividend return over that same span to net income growth, then divides by the price gain. The dividend return is summed split-adjusted cash dividends per share divided by the starting share price, before taxes and without reinvestment.
- **EPS growth + dividend yield − price growth** sits next to that ratio for comparison. It is a percentage-point score over the last 10 fiscal years, so a nearly flat share price cannot blow it up. EPS growth annualizes the change between two three-year averages of diluted EPS that end 10 years apart (13 fiscal years of EPS needed). Dividend yield is the average of 10 yearly yields, each year's cash dividends divided by the share price at the start of that year. Price growth is price-only, so dividends count once. A stock with negative EPS in its latest fiscal year is flagged **Loss-making**. It is not ranked and sorts last, like stocks with a zero or negative EPS average at either end or too little history.
- **Since-listing gain** ranks the TradingView price return independently of financial history. The server computes the fiscal-year columns at startup and after each stock-list refresh, and keeps the previous values visible while a refresh runs. CSV export follows the current filters and sort and includes the fiscal years, available gains, and the score's three parts.

## How the numbers are built

- **Yearly stock gain** = price at this fiscal year-end / price at the previous fiscal year-end - 1 (fiscal
  year-ends come from TradingView, so Apple's September and NVIDIA's January are handled correctly).
- **Yearly profit growth** = this year's profit / last year's - 1. Skipped when last year's profit was 0 or
  negative (a % change from a loss means nothing).
- Averages use only years where **both** numbers exist. Verdict needs at least 3 such years.
- **Default profit measure is diluted EPS**, not net income: a share price is per share, and net income
  ignores buybacks (which would bias buyback-heavy companies toward "over-hyped"). Net income is one click away.
- **Default stock gain is price only.** "Incl. dividends" switches to total return.
- **Cross-checks.** A plain average can be dominated by one freak year (e.g. profit going from $1 to $20).
  So the same test is also run on the **median** and on the **10-year CAGR**. The headline is **Inconclusive**
  (instead of a confident wrong answer) when the cross-checks contradict the average and either one year dominates it
  or neither check agrees. If all three agree the verdict stands, with a caution chip if one year was large.
- Yahoo gotcha, handled in `lib/yahoo.js`: `range=max` silently returns 3-month bars for long histories, which
  misaligns every fiscal-year-end price. The code asks for an explicit 23-year period and refuses non-monthly data.
- The verdict window ends at the **last fiscal year-end**, which can be up to ~14 months old. The page shows that
  date and how far the price has moved since.

## Limits, honestly

- TradingView's screener and Yahoo's chart endpoint are **unofficial**. They can change, rate-limit or disappear
  without notice, and TradingView's terms restrict automated extraction. Fine for a personal/internal prototype;
  for anything commercial, swap in a licensed feed (the fetchers are isolated in `lib/tradingview.js` and `lib/yahoo.js`).
- Companies with under ~3 years of history get "Not enough history".
- ADRs report in another currency in some cases; a warning chip is shown when price and report currency differ.
- TradingView's EPS history for a few ADRs switches share basis partway (IBN, SMFG, CIB and VIV as of December 2026),
  which can move their EPS growth + dividend yield − price growth score by a few points.
- Free-tier data can be wrong or delayed. This is a screening aid, not investment advice.

## Layout

```
server.js            HTTP server + /api/universe + /api/stock + /api/screener-history
lib/tradingview.js   universe + fundamentals (screener)
lib/yahoo.js         monthly prices
lib/metrics.js       the cheap/over-hyped maths (pure, unit-tested)
lib/service.js       joins the sources, caches in memory
public/              dashboard (HTML/CSS/JS modules, vendored Chart.js)
test/metrics.test.js
```
