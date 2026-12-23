# Lines: PhaseLines, AimLines, CelLines

Lines are drawn annotations stored as `{ "<id>": entry }` maps on the chart. They're computed or placed once, not stored per point. All three are **opt-in**: add one only when the user asks.

General rules for every entry:

- `id` is a unique integer (a millisecond timestamp works) and **must equal its key** in the map (`"1735689600000": {"id": 1735689600000, ...}`).
- Dates are `"YYYY-MM-DD"` strings. Lines made in the app may have a full ISO timestamp; leave those as they are.
- Y values are in real chart units (e.g. dollars), not log10.
- `siloId*` fields are always `0`.
- `shapeIndices` / `annotationIndex` are never read. Use `[]` and `null`.
- Y range is about `0.69 * 10 ** yDecades[0]` up to `10 ** yDecades[1]` (default 0.69 to 1,000,000 on non-minute charts). Place labels inside it.

Before deciding that a requested trend, band or target has to become extra series data, check whether it's one of the native capabilities below. A fitted trend with or without a band, including a **curved power-law fit**, is always a single `CelLines` entry. Only something that's a different real value at every date (e.g. "each month's high minus low") is a series, and when it is one series divided by, multiplied by, plus or minus another, it is a calculated row (`scc.py add-calculated`), never values typed into a series.

## PhaseLines: a condition change or event

Add with `scc.py add-phase "<chart>" --date YYYY-MM-DD --text "..."`. It applies the placement rules below automatically (largest free margin, its own height band). Pass `--y`/`--direction`/`--end` only to override; a minute chart needs `--y`. The JSON below is for reading existing entries.

```json
"1735689600000": {
  "id": 1735689600000,
  "direction": "top",
  "verticalLineDate": "2020-05-11",
  "verticalLineSiloId": 0,
  "verticalLineY": 30000,
  "horizontalEndDate": "2020-09-01",
  "horizontalEndSiloId": 0,
  "text": "Halving",
  "style": {"color": "black", "width": 1.5, "dash": "solid", "fontColor": "black", "fontSize": 12},
  "shapeIndices": [],
  "annotationIndex": null
}
```

- A vertical pole at `verticalLineDate`, then a short horizontal segment to `horizontalEndDate` at height `verticalLineY`, with `text` as the label.
- `direction: "top"`: the pole rises from the bottom of the chart to `verticalLineY`; use it with a label placed **high**. `"bottom"`: the pole hangs from the top down to `verticalLineY`; use it with a label placed **low**. A mismatched pair renders as a stub.
- Placement: don't put `verticalLineY` on the data value at that date, because the label collides with the data. Compare the log-space room above the series' max with the room below its min, and use the larger margin.
- The pole must cross the data at its date, so the reader sees where in the series the change happened. A stub that stops at the chart's edge before reaching the data is wrong; `add-phase` without `--y` gets this right.
- With several phase lines, give each its own height band. On screen, distant dates can end up close together.
- Keep `text` short and don't repeat the date; the pole already shows it. A line break in the text is one in the label; a shell passes it with `--text $'first line\nsecond line'`, not with `"...\n..."`.
- `horizontalEndDate` is typically a few columns after the pole (e.g. 2–4 months on a Monthly chart), enough to carry the label.

### A range of dates

For something that lasted (a holiday, an illness, a change brought in gradually), shade its dates: `scc.py add-phase "<chart>" --date <first> --until <last> --text "..."`. It is a `PhaseLines` entry with `"direction": "range"`: the app shades the full height of the chart from `verticalLineDate` to `horizontalEndDate` in `style.color`, at 25% opacity, with the label at the top. `verticalLineY` is not used; it holds the top of the Y range, where older versions of the app draw the label. `style.width` and `style.dash` have no effect.

## AimLines: a target

Add with `scc.py add-aim "<chart>" --start YYYY-MM-DD --end YYYY-MM-DD --y <value>` (flat) or `--y1 <now> --y2 <target>` (diagonal).

```json
"1735689600001": {
  "id": 1735689600001,
  "direction": "diagonal",
  "date1": "2020-01-01", "siloId1": 0, "y1": 1000,
  "date2": "2035-01-01", "siloId2": 0, "y2": 23000,
  "text": "2035 plan target",
  "style": {"color": "black", "width": 2, "dash": "solid", "fontColor": "black", "fontSize": 12},
  "shapeIndices": [],
  "annotationIndex": null
}
```

- `"horizontal"` = a fixed level (`y1 == y2`). `"diagonal"` = reach `y2` by `date2`, starting from `y1` at `date1`.
- Match the shape to what the user said. "Stay above 50" is horizontal; "reach 50 by June" is diagonal; "stay between 30 and 50" is a range.
- `"range"` = a shaded band from `y1` (lowest) to `y2` (highest), between `date1` and `date2`. Add it with `--low 30 --high 50` in place of `--y`. `style.color` is the shading, drawn at 25% opacity (the app's default is `#f59e0b`); `style.width` and `style.dash` have no effect.

## CelLines: a fitted trend, optionally with a band

**Use `scc.py add-cel`; don't compute these by hand.** It reproduces the app's own fit: the entries of one legend row (series + aggregation row), in chart x-units, every value at its real value whatever `yDecades` shows, with the app's label text.

```bash
python3 $SCC add-cel "<chart>" --series "BTC/USD"                       # Theil-Sen over all data
python3 $SCC add-cel "<chart>" --series misc1 --from 2020-01-01 --to 2023-12-31
python3 $SCC add-cel "<chart>" --series misc1 --bounce Percentile --lower 10 --upper 90
python3 $SCC add-cel "<chart>" --series misc1 --method "Power law" --origin 2009-01-03 --bounce Percentile
python3 $SCC add-cel "<chart>" --series misc1 --forecast 12           # extend 12 columns past the data
python3 $SCC add-cel "<chart>" --series misc1 --method "Power law" --power-fit Least-squares --origin 2009-01-03
python3 $SCC add-cel "<chart>" --series misc1 --bounce Percentile --lower 10 --upper 90 --bands 25-75,1-99 --shading shaded
python3 $SCC add-cel "<chart>" --series misc1 --method "Power law" --bounce Percentile --lower 10 --upper 90 --band-shape fitted --forecast 24
python3 $SCC add-cel "<chart>" --series misc1 --dry-run               # see the label without saving
```

It adds the entry (and `fitDefaults["Power law"]` for power-law fits) and pushes, in one call. It needs at least 5 entries in the range, 2 of them above zero. Entries the app doesn't draw because they lie outside the chart (up to its first column, or past its last) are left out, and `add-cel` says how many.

Zeros: Theil-Sen, Quarter-intersect, Split-middle-line and Median count each zero as "somewhere below the floor" (1/timing on minute charts, else 1; an aggregated zero has the floor of the reading it came from for min, max, first and last, and 1 over the minutes aggregated alike for mean and median) and substitute no number; a zero then counts toward the 5, and the line is pulled down only where it would pass above the floor on a zero day. Median, Quarter-intersect and Split-middle-line refuse when a median they use lands on a zero (for Median: half or more of the entries are zero): `add-cel` stops with "a level can't be placed: too many zeros" or "a trend line can't be placed: too many zeros"; Theil-Sen still fits. Least-squares, Mean and Power law leave zeros out; the entry then has `zerosLeftOut` (shown on the app's hover, and printed by `add-cel`). Prefer Theil-Sen for counts that reach zero.

Choosing options:

| Option | Values | Default and guidance |
|---|---|---|
| `--method` | `Theil-Sen`, `Least-squares`, `Quarter-intersect`, `Split-middle-line`, `Mean`, `Median`, `Power law` | **Theil-Sen**, the app default; it's robust to outliers. Quarter-intersect and split-middle are the classic hand methods. Mean and Median are level lines (no slope). Power law fits `log y` against `log(days since origin)` and draws a curve. |
| `--bounce` | `None`, `Percentile`, `Interquartile range`, `Standard deviation`, `90% confidence interval` | **None** unless the user asks for a band or a "bounce"/variability envelope. Percentile bounds are configurable (`--lower/--upper`, default 5/95). |
| `--from/--to` | dates | One cel line per phase is typical: fit each condition separately rather than across a phase line. |
| `--power-fit` | `Theil-Sen`, `Least-squares` | Power law only. **Theil-Sen** unless the user asks for least squares or wants the numbers of a source that uses it (porkopolis.io does). |
| `--bands` | e.g. `25-75,5-95` | More bands beside `--lower/--upper`, at most 4 in all, one line with all of them. Needs `--bounce Percentile`. |
| `--band-shape` | `fixed`, `fitted` | **fixed**: every band at one distance from the line, as the app always did. **fitted**: each edge is its own quantile fit (1–99%), so bands narrow or widen with the data; the forecast stops where two edges cross (`add-cel` says so). Trends only. |
| `--shading` | `lines`, `shaded` | **lines** unless the user asks for shaded bands. |
| `--origin` | date | Power law only. Use a meaningful zero date for the process (e.g. Bitcoin's genesis block, 2009-01-03). Ask if none is obvious. Entries on or before it are left out. |

The label reads like `Theil-Sen: ×1.25`, without the period, which depends on the chart type: Daily per week, Weekly per month, Monthly per 6 months, Yearly per 5 years. `×` means growth, `÷` means decay; `×1.00` is no change. Quote the number with its period to the user when you add a line ("×1.25 per week").

A line with several, fitted or shaded bands also carries `bands` (`[{lower, upper, lowerFit, upperFit}]`, each fit a `{slope, intercept}` in the same space as `fitParams`), `bandShape` and `bandShading`; the app draws those instead of the `bounce*` fields, which keep the first band at a fixed distance. A least-squares power law carries `powerLawFit: "Least-squares"`.

Shape of an entry, for reading existing ones:

```json
{
  "id": 1735689600002, "seriesKey": "misc1", "aggId": "0",
  "date1": "2010-08-18", "siloId1": 0, "y1": 0.21,
  "date2": "2026-07-12", "siloId2": 0, "y2": 132543.49,
  "fitParams": {"slope": 5.62, "intercept": -16.27, "origin": "2009-01-03"},
  "fitMethod": "Power law",
  "bounceEnvelope": "Percentile", "bouncePercentileLower": 10, "bouncePercentileUpper": 90,
  "forecast": 0,
  "bounceUpperY1": null, "bounceUpperY2": null, "bounceLowerY1": null, "bounceLowerY2": null,
  "bounceUpperOffset": 0.4348, "bounceLowerOffset": -0.3305,
  "text": "Power law: b=5.62",
  "style": {"color": "black", "width": 2, "dash": "solid", "bounceColor": "black", "bounceWidth": 1, "bounceDash": "dot", "labelPosition": "middle"},
  "shapeIndices": [], "annotationIndex": null
}
```

- Straight fits render from `date1/y1` → `date2/y2`, and their band from `bounce{Upper,Lower}Y{1,2}`. Power-law fits render a curve from `fitParams` and the band from `bounce{Upper,Lower}Offset` (log10 offsets), with the four `bounce*Y*` fields left `null`.
- With `bounceEnvelope: "None"`, both offsets and all four `bounce*Y*` fields must be `null`, otherwise the hover tooltip shows a bogus band line. `push` enforces this.
- The app writes the line's rate on the chart (the part of the label after the method, e.g. `×1.25`; the value for Mean/Median, `b=…` for a power law), one doubling above the line. `style.labelPosition` places it: `start` (at `date1`), `middle` (the middle of the fitted part, before any forecast; the default) or `end` (at `date2`). With a band, a second line under the rate gives its reach as `▲×A / ▼÷B` (the hover text spells them `up ×A / down ÷B`) (`A = 10^bounceUpperOffset`, `B = 10^-bounceLowerOffset`; the sign flips when an edge is on the other side of the line). The two usually differ, so quote both. `add-cel` and `summary` print it. Hovering a line in the app adds the dates it covers; with `forecast` > 0 the end date (`date2`) is a projection and is marked `(forecast)`, as `add-cel` and `summary` also print it. `lineVisibility.trendLabels: false` hides every rate label.
- `zerosLeftOut` (optional): set only on Least-squares, Mean and Power law lines that dropped zeros; the hover shows "3 zeros left out". `add-cel` sets it; leave it as fitted.
- To change an existing cel line (e.g. extend it after new data arrives), fit a new one over the intended range with `add-cel`, then delete the old entry: `set "<chart>" --remove CelLines.<id>`.
