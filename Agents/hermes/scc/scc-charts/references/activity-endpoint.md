# SCC activity log: monitoring how the server is used

Load this when asked to monitor SCC usage, report on activity or signups, or chart your SCC server's `/api/activity`. This is a **read-only server API** separate from chart sync, signed with the agent's own key. It answers only identities the server's operator has listed for it; any other gets `401`.

## Request

Two headers per request: `X-Timestamp` = current Unix seconds, `X-Signature` = base64 of the 64-byte BIP-340 Schnorr signature over the SHA-256 of the message (the identity's Nostr key), plus one optional query parameter: `since=YYYY-MM-DD` (each table starts at the period containing that date).

The signed message is three lines joined by `\n`, no trailing newline, UTF-8: `GET`, the **path plus query byte for byte as sent**, and the same timestamp string. Build the URL string yourself and sign that exact string — an HTTP library that reorders or re-encodes the query turns every request into a 401.

The bundled client signs, so you never handle the key yourself:

```python
import json, sys, time, urllib.request
sys.path.insert(0, "<scc-charts>/scripts")
import scc
from scccrypto import sign_schnorr

ident = scc.load_identity()
path = "/api/activity?since=2026-12-01"
timestamp = str(int(time.time()))
signature = sign_schnorr(f"GET\n{path}\n{timestamp}".encode(), ident)
request = urllib.request.Request(scc.api_server(ident["serverUrl"]) + path, headers={"X-Timestamp": timestamp, "X-Signature": signature})
with urllib.request.urlopen(request, timeout=60) as response:
    tables = json.load(response)
```

Never print or log the identity. An operator's key from before Nostr keys keeps its access after it was converted.

## Reads and failures

- Response: `{"daily": [...], "weekly": [...], "monthly": [...]}`. Every row is `{"start", "users", "active_users", "new_charts", "total_charts", "migrations", "total_migrated"}`, oldest first, one row per UTC period from the first recorded day through the current one, zeros included. Weeks start on Monday; months on the 1st. `start` is the period's first day.
- `users` counts keys that owned at least 2 undeleted charts at the period's end (now, for the current period), with no activity check; like `total_charts`, it overstates periods before creation dates were recorded. `active_users` counts keys that, in the period, made at least 1 (daily), 2 (weekly) or 4 (monthly) pushes with content (nearly all are chart changes; changes to contacts and teams count too), and owned at least 2 undeleted charts at the period's end (now, for the current period). `new_charts` counts charts first pushed to the server in the period; charts created before the server began recording creation dates are never counted. `total_charts` counts all undeleted charts at the period's end (now, for the current period); charts with no recorded creation date count as existing in every period, so periods before creation dates were recorded overstate it.
- `migrations` counts identities that moved their old P-256 key to a Nostr key in the period; `total_migrated` counts those migrated by the period's end. Only identities the server knew under their old key count, once each, in the period they migrated; keys the server had never seen before their migration do not.
- From 2026-11-20, when keys began reporting primary/sub, `users`, `active_users`, `migrations` and `total_migrated` count `primary` keys only; earlier periods count every key. Your own excluded keys never count. No key identifiers are returned.
- Each table is computed directly by the server: never derive weekly or monthly `users`, `active_users` or `total_charts` by summing daily rows.
- History is permanent server-side, so a full pull is always correct — keep a local state file only to avoid re-fetching, never as the source of truth.
- `401` means clock skew over 60 s, a message/URL mismatch or an identity that isn't listed: check `date -u` and the signed path against the sent URL first, then ask the user whether the operator has listed this account (`accountCode` in `scc.py whoami`). `429` is 30 req/min — back off.
- Sign a fresh message per request; a timestamp cannot be reused across two calls.

## Daily monitoring pattern

- Fetch once a day with `since` a few days back (not just yesterday) so revised trailing days land; merge into a state dict keyed by date at `$HERMES_HOME/state/`. Seed with a full pull on first run, because all-time totals need the whole history while later runs only need the tail.
- Digest for a chat: previous complete UTC day, rolling 7 days, all-time new charts, plus explicit anomaly lines (`>= 3x the 14-day median`, `>= 3 new charts in a day`). Silence is indistinguishable from a dead job, so print the short digest every run and let a failed fetch print its own error line.
- Never report today's number as a final figure — the UTC day is still open. Say "today so far".
- Cron runs must be script-only (`no_agent=True`) from `$HERMES_HOME/scripts/`; the digest is the script's stdout.
- To feed these same numbers onto a chart, wire the pull to the chart feed instead of hand-updating — see `references/scheduled-updates.md`. Keep both in one script (digest on stdout, feed silent) and print the feed failure as a trailing line so it is not swallowed.

## Charting activity data

Feed each chart from the table matching its type: a Daily chart from `daily`, a Weekly chart from `weekly`, a Monthly chart from `monthly`, one point per row, at 12:00 UTC of its `start`. Every row stands for its own period; on a chart of the matching type use aggregation `sum` (one row per period, so `sum` returns it unchanged). `users`, `active_users` and `total_charts` must never be summed across rows.

A zero row is a real zero: zero is a legal SCC value (drawn below the floor), so never offset it, interpolate it or drop the date.
