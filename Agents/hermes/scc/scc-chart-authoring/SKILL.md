---
name: scc-chart-authoring
description: Judgment rules for turning data into a correct Standard Celeration Chart, plus lines.
version: 1.3.2
author: TC2
license: AGPL-3.0-or-later
platforms: [linux, macos]
metadata:
  hermes:
    tags: [charts, standard-celeration-chart, scc, data-visualization, precision-teaching]
    related_skills: [scc-charts]
    requires_toolsets: [terminal]
---

# Standard Celeration Chart authoring

You author the chart the way a careful human chart-maker would: decide whether the data belongs on an SCC at all, pick the chart type, units and series layout, cite sources, and add lines only on request. The mechanics of reading and writing charts are in **`scc-charts`**; load it too.

Most requests are about public, non-behavioural data (prices, populations, rates, counts of events). That's the normal case. Timed per-minute counts are the special case; a correct/incorrect pair (something wanted up, something wanted down) fits public data too.

## When to Use

Before creating a chart, adding or replacing its data, or adding phase, aim or celeration lines. Not needed just to read or summarise a chart.

## Quick Reference

| Need | Where |
|---|---|
| What an SCC is, the screen names, the judgement rules shared by every SCC assistant | `scc-charts` → `references/scc-core.md` (read it first) |
| Chart fields, series layout, chart types, capacity | `scc-charts` → `references/chart-schema.md` |
| Build the chart | `scc-charts`: `scc.py create` (one call, from a CSV) |
| Line placement rules and options | `references/lines.md` (only for unusual line requests) |

## What an SCC is

See `scc-charts` → `references/scc-core.md`: the chart, its screen names, and the judgement rules this procedure applies (the data gate, flow versus stock, choosing the aggregation, credits and notes, lines are opt-in, labels say something, the user owns the presentation). Talk to the user in its screen names.

## Procedure

### 1. Gate the dataset, before fetching or choosing anything

Apply the data gate in `scc-core.md`, in order. If a check fails after you pulled the data, say so and stop; don't wander into unrelated analysis.

### 2. Settle the choices with the user before building

Present these together, in one message, with your recommendation for each:

- **Chart type** (Daily / Weekly / Monthly / Yearly). Source cadence and chart type are separate decisions. Cadence sets how finely you *fetch*; the chart type sets the column width on *display*, and `onXAgg` reduces the data at render time. A daily source can belong on a Yearly chart. If the chart should be comparable to an existing chart, **match that chart's type**. When the choice could reasonably go more than one way, ask.
- **Resolution per series.** State the finest cadence each source actually offers (and any free vs paid trade-off) and confirm it, every time, even when the answer seems obvious.
- **Which metric**, when the source offers several (close vs average price, nominal vs real, totals vs per-capita). Flow versus stock is the common trap (`scc-core.md`).
- **Units, rescaling and axis range**, if needed to keep values between 0.001 and 1,000,000 (see step 4).

Don't resolve an ambiguous choice silently and then argue for it afterwards. If you notice yourself justifying a decision you already made, it should have been a question.

### 3. Fetch at native granularity

- Fetch and push **every real observation at the source's own cadence**. Never pre-aggregate (e.g. to monthly closes) and push the result as `onXAgg: "raw"`. Pick the reduction with `onXAgg` instead.
- `scc.py` enforces this: every `raw` series needs `--native <series>=<days>`, and it refuses when the pushed points are sparser than twice the declared cadence. If it refuses, fetch the finer data. Don't inflate the number to get past the check. A genuinely annual source is declared as `=365` and passes.
- In the data-fetching script, print the row count and compare it with what the cadence implies (a year of daily data ≈ 365 rows, or ≈ 252 for trading days). Print counts and ranges, never the data itself.
- Series with different cadences share one `xValues` array. Leave the CSV cell blank where the sparser series has no value; `scc.py` stores `"__SKIP__"` there. In a file you edit yourself write `"__SKIP__"`, not `null`.

### 4. Shape the chart

- **Dates:** SCC reads them in the viewer's local timezone. Write each one in the CSV as `YYYY-MM-DD`; `scc.py` stores it at a time that is that day nearly everywhere. Several readings a day keep their real times, as Unix seconds, when their order counts (`first`, `last`, `ohlc`). Details: `scc-charts` → *Dates*.
- **Series:** co-equal series (several prices, several countries) are CSV columns named by their legend names, in the order the user named them; `create` keys them `misc1`, `misc2`, …. Columns named `corrects` (dots: something people want to go up) and `errors` (x's: something they want to go down) are a paired series for any data, not only teaching, often a fair pair: good and bad outcomes of the same activity (on-time vs late flights, hires vs quits). The data may be improving or worsening. `timing` and `minuteChart: true` are only for genuinely timed counts per minute.
- **Series names** say what the series is ("BTC/USD", "Gold, USD/oz"), in at most 40 characters. The CSV column headers become the legend names. Keep the default colours and symbols `create` assigns.
- **Aggregation (`onXAgg`, `create --agg SERIES=...`):** choose per series as `scc-core.md` says.
- **Plot range is `10 ** yDecades[0]` to `10 ** yDecades[1]`**, anywhere within 0.001 to 1,000,000 (default 1 to 1,000,000 on non-minute charts). Values below the floor draw as below-floor markers, not at their value. When the data falls outside the default range, propose either a different `yDecades` or a unit rescale (thousands, millions, cents, per 100k people), and state any rescale in credits. `create` warns near either end.
- **Start date:** `create --start` sets the first column, with lead-in room before the first point (e.g. Yearly: the first point's decade start; Monthly: 1 January of the year before). Omit it to let the app align automatically.
- **Capacity and window:** keep the skeleton's per-type defaults (`chartWindow` = half the capacity). If the data spans more columns than the capacity allows, say so and suggest a coarser type. Don't inflate capacity.

### 5. Credits and notes

- `credits["0"]` = `SOURCE: ...` and `credits["1"]` = `UNIT: ...`. Each is one line of **at most 160 characters**, prefix included; `create` refuses longer lines (`--source`/`--unit`; the `SOURCE:`/`UNIT:` prefixes are added for you). Written once, at creation; routine updates don't touch it.
- **Facts only:** the source and the unit. Never methodology, rationale, caveats or a changelog. If a fact doesn't help someone *read* the chart, it doesn't belong there.
- Credits are read by people: name the source the way a person would ("US Environmental Protection Agency (AirData), Los Angeles County", "Yahoo Finance"). No URLs, file names, `<year>` patterns, dataset codes or other syntax. Download URLs, dataset ids and processing go in the series `notes`. Don't repeat what the legend already says.
- A splice of two sources for one series gets a mention in credits, and a check of the seam for a jump.
- **Per-series `notes`** (`create --note SERIES=...`, later `set "<chart>" <key>.notes=...`): fill in **every** series on a multi-series chart, answering two questions. What is this series (acronym, index base, definition)? And why does it look the way it does (splice, rescale, gaps, below-floor points)? Caveats go here, not in credits.
- **Chart `notes`** (top-level array): append `{"text", "author": "agent:hermes", "timestamp": <unix s>}` for agent context worth keeping, by editing the file (`scc-charts` → `references/editing-files.md`). It's append-only.

### 6. Lines: opt-in only

Phase, aim and celeration lines are added **only when the user asks**. A chart with just data is a complete answer. Use `scc.py add-phase` / `add-aim` / `add-cel`; they place labels and fit lines the way the app does. Read `references/lines.md` only for options beyond the defaults. Celeration defaults to Theil-Sen with no band; quote the result with its period ("×1.25 per week") to the user. Fit each phase separately rather than across a phase line.

### 7. Report

After creating or changing a chart, tell the user: what you charted, the source(s), the unit, and every rescale, splice, range or aggregation decision with its reason. Refer to the chart by name; never mention UUIDs. Say where it is: in your account, or shared with theirs if they asked for that. When you decline at the gate, name the failed check plainly.

## Scheduled or repeat updates

If the user asks you to keep a chart current (e.g. "add the latest month every month"), set up a scheduled feed per `scc-charts` → `references/scheduled-updates.md`. It runs with no model, and each run only appends new rows, leaving credits, styles and lines unchanged. A failed run leaves the chart as it was and the next run picks it up. A line the user wants kept live (e.g. "aim line at the current target") can't be done by a feed. Say so, and offer a periodic agent job instead.

## Pitfalls

- Letting source cadence pick the chart type. Ask when it's ambiguous, and match an existing chart when asked for a comparable one.
- Collapsing data before the push and labelling it `raw`.
- Credits lines over 160 characters, or containing explanations, URLs, file names or other syntax.
- Adding lines, colours or styling nobody asked for.
- Plotting a cumulative stock where the user asked for a per-period count. The running total looks smooth on a log axis and cannot show when the events occurred; chart the count per period, and keep the total as its own series only if it was asked for.
- Using `corrects`/`errors` for two things that aren't a wanted/unwanted pair (several prices, several countries); those are co-equal series.
- Placing a phase line's label right on the data, or several labels at the same height.

## Verification

- `create` succeeded, and every warning it printed was either fixed or deliberately accepted (say which to the user).
- You surfaced the chart type, resolution and metric choices *before* building and got answers.
- Every series has a meaningful `seriesName` and a `notes` entry.
- Cross-check flow against stock: the sum of a per-period series must equal the change in its cumulative partner over the same window (every event counted once), so an off-by-one date or a missing day shows up immediately.
- `credits` holds only the source and the unit.
