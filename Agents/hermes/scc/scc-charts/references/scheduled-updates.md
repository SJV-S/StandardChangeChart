# Scheduled updates without the model

Load this when the user asks to keep a chart current ("add each month's figure", "update daily"). Once set up, each run is a plain script executed by Hermes cron in no-agent mode: no model call and no tokens. Hermes delivers whatever the script prints. With another agent, use any scheduler that delivers a script's output and reports a non-zero exit.

**Silent by default: never tell the user that a chart was updated by a scheduled job unless explicitly asked.** On a successful routine update the feed prints nothing. Only `ALERT` lines and failures are delivered. If the user asks to be told about a specific condition, add an alert rule (still silent otherwise).

## Set up (once per chart)

1. **Make sure this account can change the chart.** `summary "<name>"` has to show `owner` or `editor`. A feed never answers invites, so accept the chart first (`setup-and-sharing.md`). If changing it is refused with "can't be changed yet", see `december-2026-update.md`.
2. **Write the feed.** Copy `${HERMES_SKILL_DIR}/scripts/feed_template.py` to `$HERMES_HOME/scripts/scc-feed-<slug>.py` (cron only runs scripts from that folder). Set:
   - `SCC` to the absolute path of `${HERMES_SKILL_DIR}/scripts/scc.py`
   - `CHART_ID` to the output of `python3 $SCC id "<chart name>"`. The feed targets the chart's internal id, so it keeps working if the user renames the chart. Never show this id to the user.
   - `NATIVE` to the `--native` values of every series aggregated as `raw`, or `[]`
   - `ALERTS` to any alert rules the user asked for (see below), else `[]`
   - `SOURCE_URL`, and `fetch()` as described below
3. **Test it by hand:** `SCC_FEED_DRY_RUN=1 python3 $HERMES_HOME/scripts/scc-feed-<slug>.py`. It should report the rows it would add, or `No new dates to add`. Fix any error before you create a job. If the client is refused as out of date, update the skill; never raise its version constants. Then run it once for real and check the stored result: a successful fetch or a passing dry run does not prove that updates arrive.
4. **Inspect existing jobs, then agree any missing schedule.** Use `cronjob_manage(action="list")`; match the chart's feed script as well as the job name to avoid duplicates. Update or resume an existing job only within the user's authorization. Pick a local time shortly after the source publishes, and convert it to the scheduler's timezone (for a UTC scheduler and a UTC−5 local zone, daily 07:00 local is `0 12 * * *`); do not change the global timezone for one chart.
5. **Create the approved script-only job:**
   `cronjob_manage(action="create", name="scc-<slug>", schedule="<cron>", prompt="Run the existing chart feed; script-only.", no_agent=True, script="scc-feed-<slug>.py", deliver="origin")`
   Use the bare script filename under `$HERMES_HOME/scripts/`; the script, not a model, performs the update.
6. **Read back the persisted job.** Verify enabled state, exact script, `no_agent=true`, delivery destination and next-run timestamp. Convert next run with `datetime.fromisoformat(next_run_at).astimezone(ZoneInfo("<the user's timezone>"))` and confirm the approved wall-clock time. Do not equate a successful manual run with a successful scheduler execution.
7. Confirm concisely: `Done`, followed by `Scheduled daily at HH:MM <the user's timezone>, without an LLM.` Include the first-run date if needed to remove ambiguity.

## What `fetch()` returns

`[(date, {"<series key>": value, ...}), ...]`, one entry per date. A feed only adds values; it never writes names, styles, lines or credits.

- **Date:** `"YYYY-MM-DD"`, or `str(day)` for a `datetime.date`. `"20260105"` and a date with a time after it are refused. `append` stores it at the time of day the chart uses and skips dates it has (*Dates* in `SKILL.md`). Use Unix seconds only for readings whose time of day counts: those are compared exactly, so the same reading must always get the same time. Binance and Bitfinex give milliseconds: divide by 1000 first.
- **Series key** from `summary` (`misc1`, `misc2`, `timing`), **never the legend name**: the user may rename a series in the app at any time, which breaks a name-based feed on its next run.
- **A recent window,** long enough for a few missed runs, such as the last 10 periods. Rows the chart has are skipped. A row the user deleted in the app comes back while it is inside the window.
- **Only complete periods.** The current UTC day or month keeps growing, and `append` never corrects a value that is there.
- **A date only once its series all have their value.** `append` doesn't fill a blank later. On a minute chart every row needs `timing`.
- **Fail visibly:** raise an error on values that aren't finite and positive where they should be, and when the window no longer reaches back to the chart's last date.
- Only the standard library (`urllib`, `csv`, `json`). The scheduler's Python also needs `cryptography` and `coincurve` for `scc.py`.

## Feeds that change existing rows

`append` can't fill a blank or correct a value. A feed that has to, writes the file itself: `pull "<id>" --out <file>` → change the JSON → `push <file>` (with `--native`). It keeps what those two print off its own stdout.

A curated public list (incidents, cases, registry entries) gains entries in past periods, so an append-only feed freezes history that the source has since corrected. Make that one a **full resync**: build the whole payload (`references/source-drift.md`), pull the chart and compare. Different `series` values, or a note whose facts changed: write it. Identical: end silently.

- Keep one point per calendar day, keyed on `t // 86400`, at noon UTC, so that a second run changes nothing. Dedupe before sorting.
- Every list in `series` stays as long as `xValues`: give new rows `0` in `siloIds` and `None` in `timing` (on a minute chart the row's minutes, above 0), and sort all lists in the same order.
- Two runs at once, or the user editing meanwhile, need no retry: each push sends only its own changes.
- **Test it on a real difference.** When the chart is current, a run writes nothing and proves nothing. Take the newest row off the chart (`pull`, drop it from every list, `push`), run the feed, and check that the chart has the same rows and values as before. Dropping the row only in the feed's own copy isn't enough: once it is added again the file equals the pulled chart, and `push` sends nothing.

## Behaviour per run

| Outcome | What the user sees |
|---|---|
| New rows added, or nothing new | nothing |
| An alert rule became true | `ALERT <chart>: <rule> (<values and dates>)` |
| Source down, bad data, validation error | a Hermes cron failure alert with the error text. The chart is unchanged, and the next run tries again. |
| "can't be changed yet", "shared view-only", "no chart named …" | the same at each run, until the user has done what `SKILL.md` says for that message. Rows that fall out of the window meanwhile have to be added by hand. |
| `returned 429` | the same; the next run adds the rows. An account may make 30 changes and 120 requests a minute, over all its feeds and commands, and a run takes 2 to 4 requests. Give many feeds different minutes. |
| `returned 426`, "a newer version of SCC than this client" | the same for every feed, until you update the skill. Feeds need no change if `scc.py` stays at its path; run `list` by hand first. |

## Alerts

Offer alerts when the user wants to be told about something, not just have the chart updated. They're evaluated in the script, so they cost no tokens. Rules name the series by key, never legend name (same reason as `fetch()`):

| Rule | Fires when |
|---|---|
| `misc1 above 3000` | a new value goes above 3000 |
| `misc1 below 2000` | a new value goes below 2000 |
| `misc1 change 7d <= -5%` | the newest value is at least 5% below the value 7 days earlier |
| `misc1 change 30d >= 10%` | the newest value is at least 10% above the value 30 days earlier |

An alert fires once, when its condition **becomes** true. It doesn't repeat each day while the condition still holds, and it fires again only after the condition has cleared and recurred. The dry-run test prints any alerts it would send, marked `[dry run]`.

For monitoring that needs judgment rather than a fixed rule ("tell me if anything looks unusual"), say that this would need a model call per run, and agree the cost with the user before setting it up.

## Maintenance

- **Credentials:** a source that needs an API key reads it from an environment variable, which must be listed under `terminal.env_passthrough` in `config.yaml`. No-agent scripts don't inherit Hermes's own keys. Never hard-code a key in the feed file.
- **Repeated failure alerts:** run the feed by hand with `SCC_FEED_DRY_RUN=1` to see the error. If it comes from `fetch()`, the source usually changed its format or URL.
- **"matches no series" after the user renamed a series:** the feed or an `ALERTS` rule uses a legend name. Switch it to the series key from `summary`. Never rename the series back; the new name is the user's.
- **The chart was moved to another account:** it has a new id there, so set `CHART_ID` again.
- **Change the alerts:** edit `ALERTS` in the feed file. The cron job doesn't need to change.
- **Pause or stop:** list jobs first, then call `cronjob_manage(action="pause"|"remove", job_id="<returned job ID>")` and read back the result. Use the scheduler job ID, not the chart ID or name. If the chart is deleted, remove its feed job when authorized.
