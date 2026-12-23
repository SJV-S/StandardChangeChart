# Upstream drift: charts built from a curated public list

Load this for "check for updates" (or any refresh request) on a chart whose numbers come from a public list, repo or dataset, not from a price feed. The list can be edited **retroactively**: contributors add attacks, incidents or cases to past years, so the chart silently understates history while its latest point looks healthy.

## 1. Compare before you append

Aggregate both sides to the chart's own column width and compare, never just the latest timestamp:

- Chart: `summary "<name>" --from …` or the per-period sums from a pulled file (print counts only).
- Source: fetch the whole dataset, group by period, print the per-period totals.

A source total far above the chart's in **past** periods means retroactive edits, not missing recent data. Say which periods differ and by how much; that comparison is what the user is deciding on.

## 2. Confirm it from the source's own history

Don't guess when the chart was built — ask the repo:

```
curl -s "https://api.github.com/repos/<owner>/<repo>/commits?until=YYYY-MM-DDT00:00:00Z&per_page=1"   # sha at that date
curl -sL "https://raw.githubusercontent.com/<owner>/<repo>/<sha>/<datafile>"
```

Then rebuild counts from that snapshot and compare with the chart. Two things to expect:

- A structured data file may not exist at old commits (404 body, not JSON) — fall back to whatever the repo used then, usually the README table.
- The snapshot that reproduces the chart's stored values is the baseline; anything after it is the change the user is being asked about.

## 3. Recover the chart's date convention by scoring, not guessing

List-derived charts encode vague dates somehow (day known / month only / year only). Do **not** pick 1st, 15th or mid-year by feel. Build candidate encodings, count entries per date, and score how many stored points they reproduce exactly:

- day present → that date, always;
- month only → candidate day 1, 15, 28;
- year only → 1 July (mid-year) is the usual placeholder.

Accept the convention that reproduces the snapshot's per-period sums **exactly** and most stored dates; one that is close but shifts a period is the wrong convention. Parsers must tolerate `February, 2015`, `Multiple 2022` and `Early/Late January 2023`: strip commas, take the 4-digit year, treat a missing month as year-only and a missing day as month-only, and assert zero unparsed rows before building.

## 4. Ask: resync or append

Present one question with real numbers — per-period deltas, dates added, values changed, dates the source no longer contains — and recommend the full resync when the drift is systemic. Append-only is only right when the source is append-only. Record the answer; it decides the payload shape.

## 5. Build the resync payload

- Rebuild the whole daily grid from the first data date through today, noon UTC (`t % 86400 == 43200` everywhere), zero-filled on days without an observation.
- Keep `siloIds` all zeros for one silo and `timing` all `None`; every per-point array must match `len(xValues)`.
- Touch `series` and, only if the note's facts changed, that series' `notes`. Credits, `chartType`, `onXAgg`, `yDecades`, capacity, colours and lines stay exactly as the app has them.
- **Start the grid at or before the earliest dated entry.** Month-only placeholders move an early entry earlier than the old first row, and a grid starting later silently drops it — assert the grid's total equals the source entry count, not just the recent rows.
- Year-only placeholders pile onto 1 July and show as genuine-looking spikes. Keep them (they are where the source put the data) and state the live count in the series note rather than in credits.

## 6. Verify

Download the chart again with `scc.fresh_download` (*Check a write* in `SKILL.md`), then assert: array lengths equal, sum equals source entries, per-period sums equal the source's, every offset 43200, and credits/style/notes/lines identical to the baseline.

## 7. Keep it current

For this kind of source an append-only feed goes stale by design. Use a **full-resync feed** (*Feeds that change existing rows* in `references/scheduled-updates.md`) that rebuilds the grid, compares, and pushes only on a real difference.
