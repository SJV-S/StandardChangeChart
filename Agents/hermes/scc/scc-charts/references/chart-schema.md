# SCC chart JSON, schema v34

`scc.py pull`, `new` and `push` use decrypted chart JSON, always at v34 in a file this client wrote. Send a chart back with everything it came with: fields and nested objects not described here are the app's, and a file that lacks a top-level field is refused. `GET /api/agent-info` on the server links to the app's own definitions (`chartSchema.sourceDefinitions`).

## Top-level fields

| Field | Type | Who edits it |
|---|---|---|
| `id`, `chartKey`, `lastModified`, `publicKey`, `ownerName`, `memberNames`, `teamNames`, `_createdAt`, `_pulled` | managed | **`scc.py` and the app only.** `publicKey` is the owner's. `memberNames` and `teamNames` name who the chart is shared with, as the owner's client writes them. `_pulled` names the copy a file was made from, so that `push` sends only what changed since. |
| `shared`, `acceptingEdits` | bool | Never. They say whether others have the chart and whether this account may change it, from the chart's signed group state, and are not stored in the chart. |
| `_schemaVersion` | int | Never. |
| `chartName` | string | On creation, or when asked to rename. The user's only handle on the chart. |
| `tags` | string[] | The chart's labels in the owner's chart list, each working like a folder. At most 50 characters each, case kept, compared ignoring case. Change them with `scc.py label`, when asked. |
| `chartType` | `Daily` \| `Weekly` \| `Monthly` \| `Yearly` | On creation. Change only when asked. |
| `minuteChart` | bool | `true` only for timed correct/incorrect rate data (see Series). |
| `hasTimestamps` | bool | `true`: `xValues` are Unix seconds. Only an empty chart made in the app has `false`. `append` sets it with the first rows; when you add them to a file yourself, set it too, or `push` refuses the file. |
| `series` | object | Data. See below. |
| `traceStyles` | object | Per-series appearance and aggregation. See below. |
| `lineStyles` | object | Default colours for new lines; `trend.<seriesKey>` = `{color, width}` per series. |
| `PhaseLines`, `AimLines`, `CelLines` | `{id: entry}` | Drawn annotations. Opt-in only. Shapes are in `scc-chart-authoring/references/lines.md`. |
| `LineCuts`, `TextNotes` | `{}` | Leave alone. |
| `fitDefaults` | object | `{"Power law": {"origin": "YYYY-MM-DD"}}` when a power-law cel line exists. |
| `chartCapacity`, `chartWindow` | int | Total x-positions, and the default visible span. See the chart types table. |
| `yDecades` | `[min, max]` | Y-axis range as integer powers of ten, `-3 <= min < max <= 6`. Defaults: `[0, 6]` (1 to 1,000,000), minute charts `[-3, 3]`. See Plot range. |
| `celerationZoom` | int | `1`, `2`, `3` or `6`. At zoom *z* the 34° line means ×2 per *z* celeration periods, and each decade is *z* times as tall (so 6/*z* decades fill the standard height). `1` is the Standard Celeration Chart. Leave it unless the user asks; when changing it, also set `yDecades` to a range of 6/*z* decades. |
| `siloMode`, `siloWidthUnits`, `Silos`, `binDay` | | Column layout. Keep the skeleton values (`timeSlice`, `0`, a single silo, `1`). The only field you set is `Silos[0].startDate`. A chart the user has divided into silos, or shows as a data distribution (`distribution`), can't take new rows or lines from `scc.py`; it refuses and you tell the user. |
| `containerHeight` | number or null | Never touch. It's the user's on-screen size. |
| `legend`, `lineVisibility`, `seriesVisibility`, `fanVisible`, `fanOffset`, `placeZerosBelowFloor` | | The user's display preferences. Leave them as they are. |
| `lineVisibility.hiddenTrendlines`, `hiddenAimLines`, `hiddenPhaseLines` | object | Individually hidden `CelLines` / `AimLines` / `PhaseLines` IDs mapped to `true`. Change only when the user asks to hide or show a line; remove a line's entry when deleting that line. The global `change` / `aim` / `phase` switches and series visibility still apply. |
| `lineVisibility.trendLabels` | bool | The Trend rate labels switch: `false` hides the rate label written on every trend line (with a band, that label also carries the band's `▲×A / ▼÷B`). Change only when the user asks. |
| `credits` | `{"0": str, "1": str}` | Two single-line footer rows, **≤ 160 chars each**, `SOURCE:` and `UNIT:` included. Written once at creation. |
| `creditColor`, `chartUrl` | string | Leave the defaults. |
| `notes` | object[] | Messages between the people who can edit a shared chart, shown in its **Chat** tab: `{id, text, author, timestamp}`. `author` is the writer's public key (64 hex characters), `timestamp` is in Unix seconds, `id` is a number no other note has, and `edited` (Unix seconds) is there once the text was changed. At most 500 characters each and 100 per chart: whoever adds one over that removes the oldest. Change or remove only your own. Write one only when the user asks for it; `push` marks it urgent, so it shows up for the others at once. Notes with any other `author` aren't shown; leave them alone. |
| `notes` | `[{text, author, timestamp, id}]` | Chart-level log, append-only. `author` is e.g. `"agent:hermes"`, `timestamp` is Unix seconds. Leave `id` out of a new note; `push` adds it. The app doesn't show these notes yet. |

## Series

```json
"series": {
  "xValues": [1704110400, 1704196800],
  "siloIds": [0, 0],
  "timing":  [null, null],
  "misc1":   [42150.3, 42780.9],
  "misc2":   [2063.1, "__SKIP__"]
}
```

- Every array has exactly `len(xValues)` entries, index-aligned. One row = one observation date. `siloIds` is always `0`.
- `xValues`: Unix **seconds**, ascending. The app takes the viewer-local calendar date of each value, so in a file write a date as **12:00 UTC** of that day, never midnight (*Dates* in `SKILL.md`). Several rows may share a date; aggregations reduce observations per column.
- Every other key except `timing` is one series, at most 50 in all. `ids` is reserved for the app's row IDs. The key is an opaque id: `misc1`, `misc2`, … for series `scc.py` created, `series-<uuid>` for ones added in the app, `corrects` / `errors` for the Precision-Teaching pair. All are equal. Address them by key or legend name in a one-off command, but only by key in feeds, alert rules and saved scripts, since the user can rename a series in the app. Each one needs a `traceStyles.<key>["0"]` entry or it doesn't render.
- Gaps: `"__SKIP__"` leaves the row out of that series, so the line joins the points on either side. `null` is a missing reading: the line breaks there (not in `corrects` and `errors`, which have `connectGaps`). When series that share `xValues` have different cadences (e.g. daily price and quarterly dividend), use `"__SKIP__"` in the sparser one. A blank CSV cell becomes `"__SKIP__"`, or `null` in `corrects` and `errors`.
- `corrects` / `errors` / `timing`: Precision-Teaching counts. `corrects` and `errors` exist only when used (`create --minute`, or a CSV column of that name). On a `minuteChart: true` chart, `timing` is the observation length in **minutes**, more than 0 on every row (`create` and `append` refuse rows without one; `check` and `push` refuse a file with a new or changed row without one), and the plotted value is `count / timing` (a per-minute rate) with a record floor at `1/timing`. `corrects` (dots) and `errors` (x's) suit any pair of something wanted up and something wanted down, timed or not; `timing` and `minuteChart` only genuine timed counts.

## Plot range

- **The floor is `10 ** yDecades[0]`** (1 by default on non-minute charts; on minute charts the higher of that and `1/timing`). Values below it, including zeros, draw as "below floor" markers just under the floor, not at their real value; trend lines still fit them at their real value (zeros as "below the record floor", see `scc-chart-authoring/references/lines.md`). When meaningful values fall below it, lower `yDecades[0]` (down to -3, i.e. 0.001) or rescale the unit; ask before changing `yDecades`, since it changes the chart's height on screen. State any rescale in the `UNIT:` credit.
- **The ceiling is `10 ** yDecades[1]`**, at most 1,000,000. Above 1,000,000, rescale. The user may have cropped `yDecades` to fit their data; if new data exceeds a cropped ceiling, `scc.py` refuses. Ask before raising it (`set "<chart>" "yDecades=[0,6]"`), since it changes the chart's height on screen.
- Leave `yDecades` at its default on new charts unless the user asks for a cropped axis.

## traceStyles

`traceStyles.<seriesKey>` maps a counter id to one legend row. `"0"` is the primary row. The user may add more rows (`"1"`, `"2"`, …) with other aggregations; leave those alone.

```json
{
  "seriesName": "BTC/USD",
  "showLine": true, "lineDash": "solid", "lineWidth": 0.7, "lineColor": "black",
  "markerSize": 10, "markerSymbol": "square", "markerColor": "#FFA500", "markerEdgeColor": "none",
  "onXAgg": "last",
  "acrossXAgg": null,
  "errorBars": "none", "errorBarPercentiles": [25, 75], "errorBarCap": 6, "candleColors": "redGreen",
  "notes": "Daily close, Coinbase spot; splice with Bitstamp before 2015-01."
}
```

- `onXAgg`: how the rows that land in one chart column (a day on Daily, a week on Weekly, a month on Monthly, a year on Yearly) collapse into one plotted point. Values: `raw` (every row plotted as-is), `median`, `mean`, `min`, `max`, `first`, `last`, `sum`, `count`, `p5`, `p25`, `p75`, `p95`, `ohlc`.
- `ohlc` (Candlestick): each column is drawn as a candle. The wick runs from the lowest to the highest reading, the body from the first reading (open) to the last (close); the point and any line use the close. Readings are ordered by their timestamp (ties keep stored order), so a candle needs each reading's real timestamp in `xValues`: rows stamped with the same date-only time give an arbitrary open and close. Zeros and values below the floor are left out of the candle (they still draw as below-floor markers). `candleColors`: `redGreen` (the default: up green and hollow, down red and filled) or `mono` (the marker colour; up hollow, down filled). `markerSize` is the body width.
- `errorBars`: `none`, `range` (lowest to highest reading), `percentile` (`errorBarPercentiles` `[lower, upper]`, lower 0–49, upper 51–100) or `sd` (the point ± the sample SD, n − 1). Drawn only when `onXAgg` is `mean`, `median`, `min`, `max`, `first` or `last` and `acrossXAgg` is `null`; otherwise ignored. They describe every reading in the column on the plotted scale (count ÷ that reading's timing on minute charts), zeros and below-floor values included; columns with one reading get no bar. `errorBarCap` is the cap width in pixels. A range is not a confidence interval; don't call it one.
- `acrossXAgg`: optional rolling window over plotted points, `{"fn": "<agg name or 'percentile'>", "window": <points>, "p": <percentile, only for 'percentile'>}`, or `null`. `"fn": "sum"` is a running total, e.g. the last 12 months (not on minute charts). The window counts the last points that have a value, and a missing value or a zero inside it leaves that point out. A value below the bottom of the axis (`yDecades`) still counts in the window; only a result below it is not drawn.
- `combine` (since v34): `{"op": "divide" | "multiply" | "add" | "subtract", "series": "<key>", "agg": "<row>"}` makes the row a **calculated row**, e.g. price ÷ gold. Per column it takes its own series' value (its `onXAgg`; `raw` counts as median) and the other row's value as that row is drawn (its rolling included, and it may itself be calculated), combines them, then applies its own `acrossXAgg`. A column where either has no value, or the result is 0 or less, has no point. Its `seriesName` is its own and stays when the series is renamed; it has no error bars. Make one with `scc.py add-calculated`; never write calculated values into `series`. When the series or row it uses is deleted in the app, it becomes an ordinary series holding the values it showed.
- `notes`: free text, shown when the pointer is on the pen beside the legend entry (people who can only view the chart have no pen). Explain what the series is and any caveat (splice, rescale, gap). It's separate from `credits`.
- `connectGaps` (bool) and `highlightStyle` (`{color, shape, sizeMultiplier}`, the crosshair highlight) are set by `scc.py` to the app's defaults. Leave them.
- New series: `create`, `append --add-series` and `new --series` assign the app's next free palette colour and symbol. Keep those unless the user asks for different ones.
- Renaming a series = changing `seriesName` only, in every row of that series except calculated rows (`combine`). Keep names to 40 characters, the app's own limit.
- Hiding a legend row is a user preference (`seriesVisibility["<seriesKey>"]["<aggId>"] = false`; missing or `true` means shown). Don't set it unless asked.

## Chart types

| `chartType` | One column = | `chartCapacity` | `chartWindow` (= capacity/2) | Window snaps to | Celeration period |
|---|---|---|---|---|---|
| Daily | 1 day | 280 | 140 | 14 | per week |
| Weekly | 1 week | 200 | 100 | 10 | per month |
| Monthly | 1 month | 240 | 120 | 12 | per 6 months |
| Yearly | 1 year | 200 | 100 | 10 | per 5 years |

Keep capacity at the type default regardless of how much data you have. If the data spans more columns than the capacity, don't inflate capacity. Tell the user, and suggest a coarser chart type. Rows on or before the silo's start date's column, or after the last column, stay stored but aren't drawn, and no trend uses them.

## Silos[0].startDate

The date of the chart's first column, `"YYYY-MM-DD"` or `null`; the app writes it as a full ISO timestamp. With `null`, the app aligns it to the earliest data point on first open. Rows dated before it aren't on the chart: when you add older data to a chart that has a start date, tell the user, and move it with `set "<chart>" start=<date>` if they agree. `set "<chart>" chartType=<type>` puts `null` in every silo, except where the same command gives a start (`start=<date>`, or `Silos.<i>.startDate=<date>` for another silo). A date that isn't the first column of its period is read as the one at or before it (Daily: the Sunday, Monthly: 1 January, Yearly: 1 January of the decade). A point on the first column itself isn't drawn. For lead-in room, set it explicitly, aligned the way the app aligns:

- Daily: a Sunday before the first point (a week or more earlier gives lead-in room).
- Weekly: the Monday on or before the 1st of the month before the first point.
- Monthly: 1 January of the year before the first point.
- Yearly: 1 January of the first point's decade (e.g. data from 1987 → `1980-01-01`), or of the decade before when that year ends in 0 (1970 → `1960-01-01`).
