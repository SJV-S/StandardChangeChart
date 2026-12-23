# Data sources for price charts

Endpoints that have worked for market-data charts. They give raw prices, and a chart may hold a scaled or transformed one: before appending, reproduce its last few stored points from the source (*Rules* in `SKILL.md`). Candle times are in milliseconds, chart times in seconds; store each day at 12:00 UTC (*Dates* in `SKILL.md`).

## Binance spot (BTC-quoted alt pairs)

    https://api.binance.com/api/v3/klines?symbol=ETHBTC&interval=1d&startTime=<ms>&limit=N

- Row: `[openTime, open, high, low, close, volume, closeTime, ...]` — close is index 4.
- `interval=1d` candles are UTC-day based (openTime at 00:00 UTC); the in-progress day's candle is partial — exclude it for daily-close feeds.
- BTC-quoted pairs are used as-is: ETHBTC, BNBBTC, XRPBTC, SOLBTC, TRXBTC, DOGEBTC, ADABTC.
- XMR is not listed on Binance spot (delisted) — use Bitfinex.

## Bitfinex (XMR/BTC)

- Public v2 endpoints live on **api-pub.bitfinex.com**. `api.bitfinex.com/v2` candles/ticker return 404/500; on that host only v1 still answers (e.g. `/v1/symbols` for symbol lookup).
- Daily candles:

      https://api-pub.bitfinex.com/v2/candles/trade:1D:tXMRBTC/hist?limit=N

  Candle spec is `trade:TIMEFRAME:SYMBOL`; the symbol is `t` + the UPPERCASE pair (`tXMRBTC`).
- Row: `[mts, open, close, high, low, volume]` — close is index 2 (OCHL order, unlike Binance's OHLC).

## CoinGecko (BTC/USD, daily)

    https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=usd&days=14&interval=daily

- Returns daily observations plus a live intraday point at the end. Leave that one out, or an append-only feed keeps a partial observation for good.

## Finding the source of an existing chart

- Before declaring a source link missing, inspect a fresh download's complete credits, chart notes, TextNotes, series notes and embedded links, not only the summary. Follow the credited website and its relevant data/product links even when the credit contains only a domain: a shorthand credit is a research starting point, not grounds to ask the user to supply the source again. Distinguish an access block from missing product provenance; report exactly which remains unresolved. Never infer a SKU from price similarity or substitute another product.
