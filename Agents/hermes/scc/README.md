# SCC charting skills (portable copy)

Two Agent Skills for working with a hosted Standard Celeration Chart / Standard Change Chart (SCC) server:

- `scc-charts/`: the client and operating rules. List, read, create, append, edit and share charts, accept charts others share, add phase/aim/celeration lines, run scheduled no-LLM feeds, check sources for drift.
- `scc-chart-authoring/`: judgment rules for turning data into a correct SCC. Dataset gate, chart type, units, series layout, credits, lines.

This package has no identity, keys, chart data or cache. The user gives you an account of your own (see below).

## Install

Copy both skill directories into your agent's skills directory, preserving the names:

```
<skills-dir>/scc-charts/
<skills-dir>/scc-chart-authoring/
```

For Hermes that is `~/.hermes/skills/scc/` (or `$HERMES_HOME/skills/scc/`), for Claude Code `~/.claude/skills/`. The `scc-charts` SKILL.md uses `${HERMES_SKILL_DIR}`, which Hermes sets to the skill's own directory. If your agent does not set it, replace it with the absolute path.

Requirements:

- Python 3.9+ with `cryptography` and `coincurve` (`pip install cryptography coincurve`)
- Node 20+ on the `PATH`. The client uses it to convert charts in an older format: once for charts from before the December 2026 update, and again whenever the chart format changes. Without it those charts can't be opened.

## Connect an account

The client stores one sub-identity at `$HERMES_HOME/scc/identity.json` (mode 600) or at `$SCC_IDENTITY_FILE`, and a `cache/` folder beside it. Never commit or share either, and keep the folder writable.

1. In the SCC web app, the user opens **App Settings**, ticks **Use our server** (and clicks **Use it**) and **Advanced settings**, then goes to **Manage accounts** → **Add account**, names it (e.g. "Hermes") and ticks **Is this for an AI agent? → Yes**.
2. They press **Copy instructions & link** in the next panel and paste it into the agent. For an account that exists already, they hover over its row and click the link icon.
3. The agent runs:

```
python3 scc-charts/scripts/scc.py setup --invite '<link>'
```

The link expires in 15 minutes and works once. Then run `python3 scc-charts/scripts/scc.py list` to confirm connectivity.

## When the user shares a chart with the agent

The agent sees only the charts of its own account, so `list` starts empty. To share one of theirs, the user needs the agent's account code once:

1. The agent runs `scc.py whoami` and gives the user the `accountCode` (`npub1…`, public). The user enters it in the app's chart list under **Contacts** → **Add contact**. The agent then sees in `scc.py invites` that the user added it, and `scc.py accept <account code>` adds the user to its own contacts.
2. The user opens the chart, **Share Chart** → **Share**, ticks the agent, chooses **Edit-permission** (or **View-only**) and presses **Share**.
3. The agent runs `scc.py invites`, then `scc.py accept "<chart name>"`.

A link works too: `scc.py join '<link>'` asks to be let in, and the user approves it in the app. Everything else about sharing is in `scc-charts/references/setup-and-sharing.md`.

## Update

When a command reports `returned 426` or "a newer version of SCC than this client", download the package again from `<server>/api/agent-skill` and replace both directories completely. Keep the identity file and its `cache/` folder. The steps are in `scc-charts/references/setup-and-sharing.md`; what to expect once after the December 2026 update is in `scc-charts/references/december-2026-update.md`.

## Sanity check

```
python3 -m unittest discover -s scc-charts/scripts -p 'test*.py' -v
```

## What is not in this package

- Identities, private keys and chart keys
- The local chart cache and chart data
- User-specific paths, timezones and names

`scripts/migration-runtime/` contains unmodified modules of the SCC app, pinned by their SHA-256 in `reviewed.json`; keep them byte-identical.
