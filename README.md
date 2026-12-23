# Standard Change Chart

A web app for tracking anything over time on standard celeration charts. It runs in the browser, works offline and stores charts on the user's own device first. Sync and sharing are end-to-end encrypted: the server stores what it can't read. The exception is charts that a user publishes, in a public gallery or by a public link.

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

## Contributing

See `CONTRIBUTING.md`. Report security problems as described in `SECURITY.md`.

## Forks

You are welcome to fork this. Please give your version its own name, logo and look, so that people can tell the two apart.

## Licence

Copyright (C) 2026 Johan Viklund

GNU Affero General Public License, version 3 or later: see `LICENSE`. If you change the app and let others use it over a network, you have to offer them your source. Included work by others is listed in `THIRD_PARTY_NOTICES`.
