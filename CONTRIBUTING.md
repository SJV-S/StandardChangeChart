# Contributing

The stack is Flask, ES6 modules without a bundler, an SVG chart engine of our own (`static/SCC/engine/`) and Tailwind CSS.

## Rules

- **The server is the adversary.** It must not be able to read charts, forge changes or grant access. Keys never leave the browser unencrypted.
- **Offline first.** The chart list, new charts and chart pages must work without a connection. A new asset has to be in `PRECACHE_STATIC` in `service-worker.js`.
- **Modules only.** No inline scripts or `onclick`, and nothing on `window`. The Content Security Policy blocks inline scripts.
- **Escape what others wrote.** Text from a chart, name or link goes into HTML only through `escapeHtml()`.
- **Every write to `chartState` emits an event** that is in `EVENT_CATEGORY_MAP` (`static/SCC/eventBus.js`). Otherwise it isn't saved.
- **Never edit the chart's SVG.** Change `chartState`; the engine draws it.
- **Pass the identity in.** A function that depends on the active account takes it as a parameter.
- **Few comments,** one or two lines at most, for what the code can't say.
- **A change to the protocol or chart format** also updates `routes/agent_info.py` and `Agents/hermes/scc/`. A format change needs a piece migration in `static/SCC/import/jsonBackwardsCompatibility.js`.

## Styles

`static/SCC/css/tailwind.css` is generated. After using a new Tailwind class, put the [Tailwind CLI](https://github.com/tailwindlabs/tailwindcss/releases) 3.4.17 at `scripts/build/Tailwind/tailwindcss` and run `./scripts/build/Tailwind/build.sh`.

Files in `static/lib/` have an `integrity` hash in the templates. Update it when you replace one.

## Tests

Node 20 or later, and the Python environment from the README in `.venv`.

```bash
for t in agent_info cors feedback galleries groups identity_migration public_links; do .venv/bin/python scripts/test_$t.py; done
.venv/bin/python -m unittest discover -s Agents/hermes/scc/scc-charts/scripts -p 'test*.py'
node --experimental-vm-modules --test static/Server/*.test.mjs
python3 scripts/check_precache.py
python3 scripts/check_chart_state.py
```

By contributing you agree that your work is licensed under the AGPL, version 3 or later.
