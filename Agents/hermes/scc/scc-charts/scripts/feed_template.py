#!/usr/bin/env python3
"""SCC feed: keeps one chart current. Copy to $HERMES_HOME/scripts/scc-feed-<slug>.py and fill in the
constants and fetch(). Hermes cron runs it with no agent: it prints only alerts, which are delivered to
the user, and a non-zero exit is reported as a failure.

Test by hand first with SCC_FEED_DRY_RUN=1, which validates without pushing."""

import csv
import os
import subprocess
import sys
import tempfile
import urllib.request

SCC = "/absolute/path/to/scc-charts/scripts/scc.py"
CHART_ID = "output of: scc.py id '<chart name>'"
NATIVE = ["misc1=1"]
ALERTS = []
SOURCE_URL = "https://example.org/data.csv"


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "scc-feed/1.0"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return resp.read().decode("utf-8")


def fetch():
    """Return [(date, {series key such as misc1: number})] covering at least the last few periods.
    Never key on legend names: the user may rename a series in the app.

    The date is "YYYY-MM-DD"; append skips those the chart has. Use Unix seconds only when the time of day counts."""
    raise NotImplementedError


def main():
    rows = fetch()
    if not rows:
        return
    columns = sorted({name for _, values in rows for name in values})
    with tempfile.NamedTemporaryFile("w", suffix=".csv", delete=False, newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["date", *columns])
        for day, values in sorted(rows, key=lambda row: row[0]):
            writer.writerow([day, *(values.get(c, "") for c in columns)])
        path = f.name
    command = [sys.executable, SCC, "append", CHART_ID, "--csv", path, "--quiet", "--native", *NATIVE]
    if ALERTS:
        command += ["--alert", *ALERTS]
    dry_run = os.environ.get("SCC_FEED_DRY_RUN")
    if dry_run:
        command[command.index("--quiet")] = "--dry-run"
    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=300)
    finally:
        os.unlink(path)
    sys.stdout.writelines(line for line in result.stdout.splitlines(True) if dry_run or line.startswith("ALERT "))
    sys.stderr.write(result.stderr)
    sys.exit(result.returncode)


if __name__ == "__main__":
    main()
