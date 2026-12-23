# Converting charts in an older format

`scc.py` does this itself, with the app's own code under Node 20+. You only need this file when it fails, or to check that code.

`scripts/migration_runner.py` runs the modules in `scripts/migration-runtime/`, unmodified, after comparing each with its SHA-256 in `reviewed.json`. The chart goes in and out through pipes: nothing decrypted is written to disk, and no key is passed. It is used:

- once for each chart from before the December 2026 update, when the client moves this account's own charts over and reads those of others that still wait for their owner (`migrate(chart)`, schema 32 and older). The client first checks the owner's and the author's signatures against the owner it knew.
- whenever something on the server was written at an older schema than this client's (`migrate_pieces(content)`, one sealed entry at a time).

Every field no migration names stays exactly as it was. Never alter `_schemaVersion` by hand, port a migration to Python, or rebuild styles or lines to get around one.

## When it fails

| Message | What to do |
|---|---|
| `Node 20+ required` | Install Node 20 or newer, on the `PATH` of whatever runs the command. Until then only the charts that need it are skipped. |
| `Migration module differs from reviewed hash` | A file in `migration-runtime/` is not the one that was packaged. Install the skill again; never edit the hash to fit. |
| `NewerSchemaError` | The chart was written by a newer version of the app. Update the skill (*Updating this skill* in `setup-and-sharing.md`). |

## Checking the code

The package holds the modules its server used when you downloaded it. To compare them with the live ones, read `chartSchema.currentVersion` and `chartSchema.migrationRunner` (`entry` and `modules` with paths and hashes) in `<server>/api/agent-info/chart-schema`:

- **A higher `currentVersion` than in `reviewed.json`:** update the skill.
- **The same version but another hash:** the app changed since; `config.js` does with every release. Nothing needs doing.

When you read the modules, or the difference to a version you have read: they should only turn a chart into a chart. They must not use the network, files, `eval`, dynamic imports or keys; `reviewed.json` says what to expect. Code you haven't read isn't safe because an endpoint lists its hash.

To call it yourself: `migrate(chart)` changes the chart in place. The app's `migrateChart` returns only whether anything changed, so use its argument, not its result.

Self-test: `python3 -m unittest discover -s "${HERMES_SKILL_DIR}/scripts" -p 'test*.py' -v`.
