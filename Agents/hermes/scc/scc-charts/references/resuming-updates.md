# Resume an interrupted update

1. Retrieve the prior session's final writes, verification output and unresolved source questions; a model failure does not mean earlier writes failed.
2. Run `summary "<name>" --from YYYY-MM-DD --to YYYY-MM-DD` and check each requested series separately: the chart's latest date can conceal lagging series.
3. Resume only the missing observations; preserve completed updates and existing presentation. For custom coverage checks, skip empty numeric series before calling `min` or `max`, since unused series can be present.
4. If handing data collection to the user or another AI, derive the missing interval from the lagging series and the agreed update cutoff. Exclude the source period still open (today's 1d candle, the current month): its close is not final. When asked for only the date range, return only that range.
5. "Check for updates" is not automatically a forward append: compare the chart against the source period by period (per year for a Yearly chart) before writing. A chart built from an actively curated public list understates history once the source adds entries retroactively, and a forward-only append would freeze that error. Confirm drift against the source repo's commit history, then ask the user whether to resync the whole history or append only. See `source-drift.md`.
