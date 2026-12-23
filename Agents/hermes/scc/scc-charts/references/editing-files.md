# Editing a chart as a file

For edits the commands don't cover: `pull "<name>" --out work/x.json` → a script changes only the needed fields → `push work/x.json --dry-run` → `push work/x.json`. Field reference: `chart-schema.md`.

- When adding rows by hand, extend every list in `series`, `corrects` and `errors` included: one of another length is refused.
- Don't edit `id`, `_pulled`, `lastModified`, `publicKey`, `ownerName`, `memberNames`, `teamNames`, `shared` or `acceptingEdits`.
- `_pulled` names the copy the file was made from. `push` compares the two and sends only what differs, so an edit the user made since your pull is kept, unless it is to the very thing you changed. The client keeps the last 10 such copies of a chart; a file older than that is refused.
- After a push the file holds the chart as it is on the server, so you can go on from it.
- Rows have no IDs in the file; `push` matches them to the stored ones by their time and values.
- `check <file>` is for a chart made with `new`. It doesn't know what a pulled chart looked like before and reports faults that aren't yours; use `push --dry-run` there.

## Moving points from midnight to noon UTC

Older charts have points at midnight UTC (`t % 86400 == 0`), which is the day before everywhere in the Americas. Move them once, together with your next edit: `pull` → add 43200 to exactly those → `push` → *Check a write* in `SKILL.md`. Don't push only for this, and leave every other time, the silo start dates and the line dates alone. Feeds that write `YYYY-MM-DD` follow by themselves; one that writes Unix seconds has to write noon from then on, so change it in the same step.

## Adding a series to an existing chart

`append --add-series "<legend name>"` only writes the rows it adds, so every earlier date stays blank for the new series and the chart shows a stub. Build it from a pulled file instead:

```python
key = scc.add_named_series(chart, "<legend name>")  # a miscN the chart never had, with its colour, symbol and trend-line style
chart["series"][key] = [...]  # one value per entry of xValues, from the same source as the other series; None only where it has none
chart["traceStyles"][key]["0"].update(onXAgg="last", notes="...")  # every series has notes
```

Always take the key from `add_named_series`: rows can still hold values of a deleted series, which a series with its key would show.

Then `push work/x.json`, with `--native <key>=<days>` if the new series is `raw`. Expect only rows, series and series styles in the changes it prints; anything else means you touched more than the new series. Check the stored chart: the new key has a value or a genuine `None` at every date, and a cross-series invariant holds (e.g. the summed per-period series equals the final cumulative value).
