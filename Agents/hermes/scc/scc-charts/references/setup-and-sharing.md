# Identity, updates, sharing and deletion

Load this when a command exits `3` (no identity stored) or says the skill is out of date, when the user shares a chart or sends a link, or when they ask to share, leave or delete one.

## Getting an identity (first use only)

The identity is saved once and reused in every later session. Ask only when a command exits `3`. Don't create keys yourself: an identity you invent is one the user can't see or manage in their app.

Send the user these steps:

> To give me access to your charts I need a dedicated sub-account (never your main account):
> 1. Open the chart list and click **App Settings**. Tick **Use our server** and click **Use it** (otherwise you won't see what I make) and **Advanced settings**.
> 2. Click **Manage accounts**, then **Add account**, name it something like "Hermes", and tick **Is this for an AI agent? → Yes**. (For an account you already have, hover over its row and click the **link icon**.)
> 3. Press **Copy instructions & link** (for an account you already have, copy the link) and paste it here. The link works **once** and expires in **15 minutes**.
>
> I'll only see charts in that account, plus any chart you share with me. To see what I create, switch to that account with the small arrow beside your username at the top of the chart list.

When the link arrives, run `python3 $SCC setup --invite '<link>'` straight away: `setup` uses the link up, and nothing else may open it. Links may start with a link host such as `link.example.org` instead of the server's own address; `setup` and `join` follow its redirect to the server. If it says the link "is expired or was already used", ask for a fresh one. A user with developer tooling may instead send a CSV from `exportIdentityCSV()`; use `setup --csv <file>`.

Then run `python3 $SCC list` once: saving credentials alone does not prove that the server answers. `no charts` means the account works and has no charts yet. Report the connection and the empty list briefly; do not create a test chart.

- **Where it is kept:** `$HERMES_HOME/scc/identity.json` (`~/.hermes/scc/identity.json` when `HERMES_HOME` is unset), or `$SCC_IDENTITY_FILE` if set, with mode 600. That file is your SCC identity from then on. Never delete it, and never ask for a new identity while it exists.
- **The folder must be writable for every command,** not only `setup`: the client keeps `cache/` beside the file, with decrypted charts and what it knows about who owns them. If Hermes runs commands in a Docker sandbox, where `~/.hermes` is read-only, set `SCC_IDENTITY_FILE` to a persistent writable path.
- **`--force`** replaces the saved identity, and clears `cache/` when the new one is another account. Use it only when the user wants you to switch.
- An identity file from before December 2026 may hold only the older kind of key. It still works, but every command then first has the server convert it, which the server does only 20 times a minute. If commands fail on that, ask the user for a fresh link to the same account and run `setup --force` with it.

## Updating this skill

When a command says `returned 426`, "a newer version of SCC than this client" or `(schema)`:

1. Download `<server>/api/agent-skill`, a zip, and compare its SHA-256 with `agentSkills.sha256` in `<server>/api/agent-info`. `<server>` is the app's address, the same as `scc.load_identity()["serverUrl"]`.
2. Replace the directories `scc-charts` and `scc-chart-authoring` completely, so that no old file stays behind. If your agent doesn't set `${HERMES_SKILL_DIR}`, put the path in its place again.
3. Keep the identity file and the `cache/` folder beside it.
4. Run `list` once by hand, before any scheduled feed runs. Feeds need no change if `scc.py` stays at its path.

## Charts in the user's other accounts

You can't see the user's main account. If they want you to work on an existing chart from it, offer these options:

- **Move it to your account:** in the chart list they select the chart, click **Move to account**, leave **Move** chosen and pick your sub-account. The chart then belongs to you outright, as a new chart with a new internal id. People it was shared with keep the copy they have, without updates.
- **Copy it to your account:** the same, with **Copy** chosen. Their chart stays as it is, and you get a separate chart with a new internal id. Your changes don't reach theirs.
- **Share it with you:** they open the chart, go to **Share Chart**, press **Share**, tick your account, choose **View-only** or **Edit-permission** and press **Share**. You can read a view-only chart but never change it. For your account to be listed there, they add it to their contacts once: run `python3 $SCC whoami` and give them the `accountCode` (it starts with `npub1` and is public), which they enter in the chart list under **Contacts** > **Add contact**.

## Invites

What others share with you waits as an invite, and `list` doesn't show it before you accept. `python3 $SCC invites` lists them. Anyone can invite anyone, under any name. A sender you know (a contact, or someone who owns a chart you already have) is shown by the name you know them by; anyone else as `'<what they call themselves>' (not a contact, npub1...)`. Check with the user before you accept one of those, or one you didn't expect, and tell them the account code: the name proves nothing.

Then `python3 $SCC accept "<name>"`, or `decline "<name>"`, with one of these:

- the name of the chart or team. When invites of several people fit it, nothing happens and you get their account codes: ask the user which one they mean.
- the name of a sender you know, or a sender's account code (`npub1...`). What a stranger calls themselves is not enough.
- nothing, to answer every invite, if one person sent them all.


- When someone adds this account as a contact, `invites` says `… added you as a contact`. `accept <account code>` puts them in this account's contacts, so that you can `share` with them by name; their charts still come as invites of their own. After `decline`, later contact requests from them don't arrive. Neither is told to them. The user who set this account up is usually the first: ask whether the account code is theirs.
- A team is accepted once. Every chart shared with it, now and later, then appears by itself.
- A chart you had before comes back without an invite when its owner shares it again.
- An invite that says you already have the chart from someone else can't be accepted: two accounts claim the same chart. Tell the user, and `decline` it when they say so.

## Links

Run `python3 $SCC join '<link>'` for a link to a chart or a team (`https://<server>/join/...#...`). It asks to be let in; the owner, or for a team an admin, approves the request in the app, and the chart is there at your next command. Nothing tells you when a request is refused: if the chart doesn't come, ask the user. Links last 14 days. A link that opens a chart directly (`/chart/<id>#...`) is from before December 2026 and no longer works; ask for a new one.

## Sharing a chart this account owns

Only when the user asks, and only with the people they name. `python3 $SCC share "<name>" --with <who> --role view` (or `edit`; without `--role` it is `view`).

- `<who>` is an account code (`npub1...`), a contact link, as a phone sends it (`https://<server>/#contact=npub1...&name=...`), or the name of a contact or of a team you are in; several may follow one `--with`. Your contacts are those you accepted (see Invites) or the user added in the app under your account. For anyone else ask for their account code, which they copy in the app: **Contacts** > **Copy my contact code**. That is also how the user gets your charts in their own account.
- People get an invite in their chart list and have the chart once they accept it. A team's members have it at once.
- `python3 $SCC people "<name>"` lists who has a chart and what they may do; `(invited)` means not accepted yet. `share` can raise someone from view to edit but not lower them; it says so when nothing changed.
- `python3 $SCC unshare "<name>" --from <who>` takes it away. Here `<who>` may also be a name that `people` shows. They keep the copy they have, without updates.
- The user does the rest in the app, under your account, in the chart's **Share Chart** tab: make links, approve people who asked to join, and turn an editor into a viewer.

## Public galleries

A gallery shows charts to **anyone** with its link, who can copy them into their own charts. The server keeps a readable copy of each, without notes or who it is shared with. Publish only when the user asks, only the charts they name, and only charts this account owns.

- `python3 $SCC publish "<name>" ["<name>" ...] --to "<gallery>"` makes the gallery, or adds the charts to the one of that name. It prints the link; the link of an existing gallery stays the same.
- `python3 $SCC galleries` lists this account's galleries with their links and charts.
- When you change a published chart, `push` and every command that pushes send the gallery its new copy by themselves. `python3 $SCC update-galleries` sends what changed in the app since.
- **Only charts published with `publish` on this machine are kept current**, whatever the server lists. For a chart published in the app, on another machine or before version 2.6.0 of this skill, `update-galleries` says that it wasn't sent. Ask the user, then `publish` it once more to the same gallery; the link stays the same.
- `python3 $SCC gallery-remove "<gallery>" "<name>"` takes a chart out. A gallery keeps at least one chart.
- `python3 $SCC unpublish "<gallery>" --confirm "<exact gallery name>"` ends it: the link stops working. Repeat the name to the user and get a yes first. Copies people already saved stay theirs.
- In the app the user publishes with **Share** > **Public** > **Publish to gallery**, on a chart's **Share Chart** tab or after ticking charts in the chart list, and manages galleries under **App Settings** > **Published galleries**.

### Public link to one chart

A public link shows **anyone** an image of one chart, at `<server>/p/<id>`. You can't make one, since the app draws the image. Point the user to **Share** > **Public** > **Create public link** on the chart's **Share Chart** tab. After you change such a chart, the image follows once the app is open on the device that made the link. Deleting the chart ends its link.

## Leaving and deleting

Only when the user explicitly asks for **that specific chart**. Neither is ever part of an update, a rename or a fix.

1. Repeat the exact chart name back to the user and get a yes.
2. Delete a chart this account owns, for everyone who has it: `python3 $SCC delete "<name>" --confirm "<exact name>"`. It also leaves the account's public galleries, and a gallery left without charts is unpublished. Give up one that someone else owns: `python3 $SCC leave "<name>" --confirm "<exact name>"`.

A chart that came through a team can't be left on its own: it goes when the account leaves the team, which the user does in the app under your account.

## How sync works

`scc.py` handles all of this (`sccsync.py`, `sccgroups.py`, `sccpieces.py`). It's listed here only to make failures make sense. `/api/agent-info/protocol` has the exact formats.

- **The app and its API can have different addresses.** `scc.py` reads the API's from `connection.baseUrl` in `<server>/api/agent-info`. Links, the identity file and the skill download keep the app's address.
- **Every synced chart is a group.** The server keeps one stream of entries per group and hands each member what it hasn't seen. It can't read or forge them.
- **The group state** says who the owner is, who the members are and what each may do, which teams the chart is shared with, and which key is in force. The owner signs it. A team's state is signed by one of its admins. The server enforces access by it, and so does every client.
- **Sealed entries** carry the chart: JSON, gzipped, AES-256-GCM under the group's key, signed by their author. A full state holds the whole chart; other entries hold only the pieces that changed.
- **Pieces** are the parts a chart is stored in: one row, one line, one series' style, one setting. Each has a version, and the newer version wins, so edits made at the same time merge on every device without anyone resolving a conflict.
- **States follow one another.** Each names the one before it, and the client keeps the newest it has seen. When the server's don't lead to that one, as after a restore from a backup, the client stops (`behind`) until the owner's app has brought the two together.
- **Keys** are random and change when someone is removed, leaves or may only view from then on. Each is wrapped to every member (secp256k1 ECDH, HKDF-SHA256, AES-KW) and to every team's own key. With a new key the owner sends the whole chart, and everyone goes on from that one, with their own unsent changes on top.
- **Your identity** is a Nostr key (secp256k1). Its public key is 64 lowercase hex characters to the server and an `npub1...` account code to people. Every request is signed with it, together with the time, which must be within 300 s of the server's.
- **What this client does as an owner,** on its own, at every command: it gives a chart a new key after someone left, writes members' names into it, posts a full state after 200 entries, and after a restore from a backup makes one list of people out of the server's and its own: whoever was taken off in either is off.
