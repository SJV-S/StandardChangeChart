# Standard Change Chart

A free and open-source web app for recording something you count over time and seeing how fast it is changing.

**[Open the app](https://scc.pigeondev.net)**. There is nothing to install and no account to sign up for.

![Computer chips: clock speed grew steadily until about 2004, then the number of cores took over](static/SCC/images/readme-computer-chips.jpg)

## What is it?

It is a standard celeration chart. Equal distances up the chart are equal multiplications: from 1 to 10 is as far as from 10 to 100. Something that grows at a steady rate, such as doubling every week, is a straight line, and the steepness of the line is the speed of the change. Things of very different sizes fit on the same chart.

The chart comes from Precision Teaching, where it is used to follow learning. Carl Binder gives a good [introduction on YouTube](https://www.youtube.com/watch?v=PjwWZP726Ko). It works just as well for habits, health, work or public statistics.

![Cod caught off Newfoundland, with the fishing ban and other events marked](static/SCC/images/readme-cod-catch.jpg)

## Features

- Daily, weekly, monthly and yearly charts, with plain counts or counts per minute
- Type data straight in, or import it from CSV, Excel or ODS
- Mark events, set goals, and draw trend lines that show the rate of change and the variation
- Choose what is shown, and style each series
- Screenshots as PNG or SVG, in colour or black and white; data as CSV
- Share a chart with people or teams, to view or to edit, with chat; or publish it by a public link or in a gallery
- Enter data from your phone
- Works offline

## Tutorials

- **[Tutorial series](https://www.youtube.com/playlist?list=PLLM7Ow0BGprM)**: learn the app one part at a time, in 24 videos of a few minutes each
- **[Short how-to clips](https://www.youtube.com/playlist?list=PLD_LGUMv-150)**: 106 very short videos that each show how to do one thing

Both are also under **Help** in the app.

## Your data

Charts are stored in your own browser. Nothing is sent to the server until you turn on **Use our server**, which syncing and sharing need. Synced and shared charts are encrypted from end to end: the server stores what it can't read. The exception is charts that you publish, in a public gallery or by a public link.

Nobody can recover a lost account, so save a backup now and then: **App Settings → Save backup**.

## AI agents

AI agents can work with charts through `Agents/hermes/scc/`.

## Try it locally

Needs Python 3.12.

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python app.py
```

Open `http://localhost:5002`. Browsers allow the encryption the app needs only on `localhost` or over HTTPS. The development server listens on the whole network with the debugger on, so don't use it as a public server.

## Run your own server

You need a Linux server with systemd, and a reverse proxy that handles HTTPS and WebSockets, such as Caddy or nginx. The proxy must set `X-Forwarded-For` and `X-Forwarded-Proto` and pass the `Host` header on.

```bash
./scripts/deploy.example.sh user@server /srv/StandardChangeChart https://charts.example.org
```

This copies the last commit to the server, turns developer mode off, limits WebSocket connections to your address, and starts gunicorn on `127.0.0.1:5002` as the systemd service `scc`. Point the proxy there.

### Settings

They go in `.env` in the app's folder on the server. The first start creates the file with an `IP_HASH_SECRET`. If you make the file yourself, include one.

| Setting | What it is | Default |
|---|---|---|
| `IP_HASH_SECRET` | Random secret for hashing IP addresses in the request log. Required | made on first start |
| `DATABASE_URL` | SQLite or PostgreSQL address | `sqlite:///scc_charts.db` |
| `ACTIVITY_API_PUBLIC_KEYS` | Keys that may read usage statistics from `/api/activity` | none |
| `ACTIVITY_EXCLUDED_PUBLIC_KEYS` | Keys left out of those statistics | none |
| `FEEDBACK_API_PUBLIC_KEYS` | Keys that may read users' feedback from `/api/feedback` | none |
| `EMBED_ALLOWED_ORIGINS` | Sites that may show `/embed/chart` in a frame | none |
| `SECRET_LINK_HOSTS` | `link.host=https://website` pairs, if links use a host of their own | none |

Lists are comma-separated. Limits and quotas are in `config.py`.

## Helping out

- Say what you like, what is missing and what is broken: open an issue here, or use **Leave Feedback** in the app.
- Tell others who might find it useful.
- If you use it in your work, please link to https://github.com/SJV-S/StandardChangeChart.
- To change the code, see `CONTRIBUTING.md`.
- Report security problems as described in `SECURITY.md`.

## About me

I'm Johan Viklund: [LinkedIn](https://www.linkedin.com/in/jsv01/), [YouTube](https://www.youtube.com/@sudorandom7619).

## Forks

You are welcome to fork this. Please give your version its own name, logo and look, so that people can tell the two apart.

## Licence

Copyright (C) 2026 Johan Viklund

GNU Affero General Public License, version 3 or later: see `LICENSE`. If you change the app and let others use it over a network, you have to offer them your source. Included work by others is listed in `THIRD_PARTY_NOTICES`.
