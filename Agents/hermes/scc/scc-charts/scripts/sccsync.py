"""An agent's account on an SCC server: reads its charts, sends changes and does the owner's routine work.

Everything is read from the start of a chart's stream whenever the server has something new on it; the result is kept in
`cache/` beside the identity file."""

import copy
import json
import os
import secrets
import time

import sccgroups as groups
import sccpieces as pieces
import sccprotocol7 as protocol7
from sccgroups import Group

ENTRIES_PER_FULL_STATE = 200
MAX_PER_REQUEST = 100
MAX_PUSH_BYTES = 10 * 1024 * 1024
ROUNDS = 4
# A chart that people are writing to moves on between reading it and posting a full state that has to cover everything.
CHANGE_ROUNDS = 8
# The server cuts an answer at 8 MB; no chart comes near this many.
MAX_PARTS = 8
# Why reading a group stopped, when it can go on later.
PASSING = ("schema", "key", "team", "behind", "forked")
OVERTAKEN = ("stale", "team", "team_key", "forbidden")
# `stale`: another of the account's devices made the group first.
MADE = ("ok", "stale")
# Written by the app itself, never from an edited file.
APP_PIECES = ('["member",', '["team",', '["ownerName"]')

REFUSED = {
    "schema": "the server has a newer version of SCC than this client: re-download the skill from /api/agent-skill",
    "quota": "this account's space on the server is full",
    "too_large": "the chart exceeds the server's 2 MB limit",
    "too_many": "a chart can't have that many people or teams",
    "too_often": "who has this was changed too many times today; try again tomorrow",
    "deleted": "the chart was deleted",
}


REFUSED_CODES = {"schema": "outdated_client", "deleted": "chart_gone"}


class SyncError(Exception):
    """Something the agent or the user has to know about, in words, with a fixed code for programs."""

    def __init__(self, message, code="failed"):
        super().__init__(message)
        self.code = code


def refusal(result, otherwise="the server refused it"):
    status = result["status"]
    if status in REFUSED:
        return SyncError(REFUSED[status], REFUSED_CODES.get(status, status))
    return SyncError(f"{otherwise}: {status} {result.get('error') or ''}".strip())


def reason_of(error):
    return str(error) or type(error).__name__


class Account:
    """`call(method, path, body)` sends a signed request and returns the answer; `upgrade(chart)` brings an old chart to `schema`."""

    def __init__(self, ident, directory, schema, call, upgrade, upgrade_pieces, say):
        self.ident, self.directory, self.schema, self.call, self.say = ident, directory, schema, call, say
        self.upgrade, self.upgrade_pieces = upgrade, upgrade_pieces
        self.me = ident["nostrPublicKey"]
        self.charts, self.teams, self.contacts, self.invites, self.waiting_for_owner = {}, {}, {}, {}, {}
        self.contact_list, self.contact_requests = None, {}
        self.epoch, self.clock_offset = None, 0
        self.outside_teams, self.outside_chains = {}, {}
        self.reported = set()

    # ----------------------------------------------------------------------- cache

    def path(self, name):
        return os.path.join(self.directory, name)

    def load_json(self, name, otherwise):
        try:
            with open(self.path(name), encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return otherwise

    def store_json(self, name, value):
        path = self.path(name)
        os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
        # Two runs at once, such as two feeds, must not leave half a file.
        unfinished = f"{path}.{os.getpid()}"
        with os.fdopen(os.open(unfinished, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as f:
            # Escaped, since a name someone else wrote can hold half a character, which UTF-8 can't.
            json.dump(value, f)
        os.replace(unfinished, path)

    def group_file(self, group_id):
        if not groups.is_id(group_id):
            raise SyncError("the server named a group by something that isn't an ID")
        return f"groups/{group_id}.json"

    def remember(self, group, entry=None):
        """Keep what was read; `entry` is the server's summary it is current for."""
        if entry:
            group.epoch, group.answers = self.epoch, entry["answers"]
        self.store_json(self.group_file(group.group), {"schema": self.schema, **group.stored()})

    def recall(self, group_id):
        fields = self.load_json(self.group_file(group_id), None)
        known = isinstance(fields, dict) and fields.get("schema") == self.schema and all(name in fields for name in Group.STORED)
        return Group.from_stored(fields) if known else None

    def remember_end(self, group, how):
        """Keep only the newest state of a group this account no longer has, so that an older one is never believed."""
        ended = Group(group.group, group.kind, group.chart, group.owner, group.start_at)
        ended.signed, ended.chain, ended.states, ended.left, ended.ended = group.signed, group.chain, group.states, group.left, how
        self.remember(ended)

    def remembered(self):
        directory = self.path("groups")
        names = os.listdir(directory) if os.path.isdir(directory) else []
        return {name[:-5] for name in names if name.endswith(".json") and groups.is_id(name[:-5])}

    def change_notes(self, change):
        notes = self.load_json("notes.json", {})
        for name in ("waiting", "pins", "invites", "passed", "outside"):
            notes.setdefault(name, {})
        change(notes)
        self.store_json("notes.json", notes)
        return notes

    def old_pins(self):
        """Who owns each chart this account had under protocol 7: from the cache files older versions of this client kept, and
        from the charts still waiting for their owner, whose keys only this account could have wrapped for itself."""
        pins = {}
        for directory in ("", "protocol7"):
            names = os.listdir(self.path(directory)) if os.path.isdir(self.path(directory)) else []
            for name in (n for n in names if n.endswith(".json")):
                old = self.load_json(os.path.join(directory, name), {})
                owner = old.get("owner") or (old.get("state") or {}).get("owner")
                if owner and (old.get("uuid") or directory):
                    pins[old.get("uuid") or name[:-5]] = owner
        return pins

    # ----------------------------------------------------------------------- requests

    def now_ms(self):
        return time.time() * 1000 + self.clock_offset

    def ask(self, method, path, body=None):
        answer = self.call(method, path, body)
        if isinstance(answer.get("now"), (int, float)):
            offset = answer["now"] - time.time() * 1000
            if abs(offset) > groups.DAY_MS:
                raise SyncError("this computer's clock and the server's are more than a day apart; nothing was synced. Check the date here", code="clock")
            self.clock_offset = offset
        return answer

    def fetch(self, wanted):
        """{group: answer} with everything the server has on each group in `wanted`, its entries from the start."""
        answers, parts, queue = {}, {}, {group_id: dict(known) for group_id, known in wanted.items()}
        while queue:
            asked = dict(list(queue.items())[:MAX_PER_REQUEST])
            for group_id in asked:
                del queue[group_id]
            answer = self.ask("POST", "/api/groups/fetch", {"groups": asked})
            for group_id in answer.get("postponed") or []:
                if group_id in asked:
                    queue[group_id] = asked[group_id]
            for part in answer["groups"]:
                group_id = part["group"]
                if group_id not in asked:
                    continue
                first = answers.get(group_id)
                answers[group_id] = part if not first else {**part, **{name: first[name] + part[name] for name in ("entries", "states") if name in part and name in first}}
                parts[group_id] = parts.get(group_id, 0) + 1
                if not part.get("more"):
                    continue
                if parts[group_id] == MAX_PARTS:
                    self.say(f"warning: {group_id} is too large to read")
                    del answers[group_id]
                elif part.get("entries"):
                    queue[group_id] = {"last": part["entries"][-1]["id"], "starting": True}
                elif part.get("states"):
                    queue[group_id] = {**asked[group_id], "gv": groups.parse_object(part["states"][-1]["state"]["text"])["gv"]}
        return answers

    def push(self, items):
        results, batch, size = [], [], 0
        for item in [*items, None]:
            weight = len(json.dumps(item)) if item else 0
            if batch and (item is None or len(batch) == MAX_PER_REQUEST or size + weight > MAX_PUSH_BYTES):
                results += self.ask("POST", "/api/groups/push", {"items": batch})["results"]
                batch, size = [], 0
            if item:
                batch.append(item)
                size += weight
        return results

    # ----------------------------------------------------------------------- reading

    def refresh(self):
        """Bring every chart up to date, and do what waits for this account as an owner."""
        index = self.ask("GET", "/api/groups")
        self.epoch = index["epoch"]
        listed = {entry["group"]: entry for entry in index["groups"]}
        notes = self.change_notes(lambda notes: None)
        known, fresh, passed = {}, [], {}
        for group_id, entry in listed.items():
            if not groups.is_id(group_id):
                continue
            group = self.recall(group_id)
            if group and (group.ended or not group.signed):
                group = None
            if group and (group.epoch, group.position, group.state["gv"], group.answers) == (self.epoch, entry["last"], entry["gv"], entry["answers"]) and not group.stopped:
                known[group_id] = group
            elif not group and notes["invites"].get(group_id, {}).get("seen") == self.seen(entry):
                self.invites[group_id] = notes["invites"][group_id]
            elif not group and notes["passed"].get(group_id, {}).get("seen") == self.seen(entry):
                passed[group_id] = notes["passed"][group_id]
            else:
                fresh.append(group_id)

        def kind_of(answer):
            newest = next((e for e in reversed(answer.get("entries") or []) if e["kind"] == "owner"), None)
            return (groups.parse_object(newest["state"]["text"]) or {}).get("kind") if newest else None

        for group in known.values():
            self.place(group)

        unread = set()

        def meet_all(group_ids):
            for start in range(0, len(group_ids), MAX_PER_REQUEST):
                # Teams first: charts are judged by them.
                some = self.fetch({group_id: {} for group_id in group_ids[start:start + MAX_PER_REQUEST]})
                for answer in sorted(some.values(), key=lambda answer: kind_of(answer) != "team"):
                    try:
                        self.meet(answer, notes)
                    except Exception as e:
                        unread.add(answer["group"])
                        self.say(f"warning: a chart or team couldn't be read: {reason_of(e)}")
        # What this account already has comes before what strangers may have sent.
        meet_all(sorted(fresh, key=lambda group_id: bool(listed[group_id].get("invite"))))
        # A team accepted since can bring charts that were nothing to this account before.
        meet_all([group_id for group_id, note in passed.items() if note["teams"] != sorted(self.teams)])
        held = {*self.teams, *(g.group for g in self.charts.values())}
        self.note_conflicts()

        def settle(now):
            now["invites"] = self.invites
            now["pins"].update({g.chart: g.owner for g in self.charts.values()})
            now["waiting"] = {group_id: terms for group_id, terms in now["waiting"].items() if group_id not in held}
            now["outside"].update(self.outside_chains)
            # Such as a chart of a team this account hasn't accepted: not fetched again until something about it changes.
            now["passed"] = {group_id: {"seen": self.seen(listed[group_id]), "teams": sorted(self.teams)}
                             for group_id in [*fresh, *passed] if group_id not in held and group_id not in self.invites and group_id not in unread}
        self.change_notes(settle)
        for group_id in self.remembered() - set(listed):
            try:
                self.give_back(group_id)
            except Exception as e:
                self.say(f"warning: {group_id} couldn't be given back to the server: {reason_of(e)}")
        self.take_contact_requests(index.get("contact_requests") or [])
        self.leave_protocol7()
        for group in list(self.charts.values()):
            if group.owner == self.me and not group.stopped:
                self.tend(group)
        return self

    def take_contact_requests(self, listed):
        """Note who added this account as a contact. Whoever is in its contacts already gets their answer."""
        requests = [request for request in (groups.read_contact_request(ask, self.ident) for ask in listed) if request]
        self.contact_requests = {request["by"]: request for request in requests if request["by"] not in self.contacts}
        known = [request["by"] for request in requests if request["by"] in self.contacts]
        if known:
            self.answer_contact_requests(known)

    def answer_contact_requests(self, senders, declined=False):
        for result in self.push([{"type": "contact_answer", "npub": sender, **({"declined": True} if declined else {})} for sender in senders]):
            if result["status"] != "ok":
                raise refusal(result, "the server refused the answer")
        for sender in senders:
            self.contact_requests.pop(sender, None)

    def accept_contact(self, request):
        """Put someone who added this account into its contacts."""
        if self.contact_list is None:
            group = Group(groups.contacts_group_id(self.me), "contacts", owner=self.me)
            key = secrets.token_hex(32)
            first = groups.first_state(group.group, "contacts", "", self.me, groups.group_key_id(group.group, key))
            item, _ = groups.owner_item(group, groups.renewal(), self.ident, {}, self.schema, key, first=first)
            self.check_made(self.push([item])[0])
            if not self.read_again(group):
                raise SyncError("the account's contacts can't be read now; try again later", code="busy")
        self.place(self.write(self.contact_list, {pieces.key_text("contact", request["by"]): {"name": request["byName"]}}))
        self.answer_contact_requests([request["by"]])

    def note_conflicts(self):
        """An invite to a chart this account meanwhile has from someone else can't be accepted."""
        for invite in self.invites.values():
            held = self.charts.get(invite.get("chart"))
            invite["conflict"] = invite["conflict"] or (held is not None and held.owner != invite["by"])

    def seen(self, entry):
        """What a group looked like, for noticing that it changed."""
        return [self.epoch, entry["gv"], entry["answers"]]

    def place(self, group):
        if group.kind == "team":
            self.teams[group.group] = group
        elif group.kind == "chart":
            self.charts[group.chart] = group
        else:
            self.contact_list = group
            contacts = {json.loads(text)[1]: value for text, value in group.content["pieces"].items()}
            # The account's own entry is its name, for its other devices.
            self.contacts = {key: value for key, value in contacts.items() if key != self.me}

    def read(self, group, answer, before=None):
        group.read(answer["entries"], self.ident, self.schema, self.teams, lambda *named: self.named_team_state(group, *named), self.upgrade_pieces, before)
        if group.stopped and group.stopped not in PASSING:
            self.report(group.group, group.stopped)
        for reason in group.dropped:
            self.report(group.group, reason)
        if group.signed and "accepts" in answer:
            self.read_answers(group, answer)
        return group

    def report(self, group_id, reason):
        if (group_id, reason) in self.reported:
            return
        self.reported.add((group_id, reason))
        self.say(f"warning: {group_id}: {reason}")
        self.call("POST", "/api/sync/verify-fail", {"group": group_id, "reason": reason})

    def read_answers(self, group, answer):
        """Who accepted, by the name they gave, and how many ask to be let in."""
        for row in answer["accepts"]:
            accept = groups.read_signed(groups.ACCEPT, row, row["npub"]) or {}
            member = group.state["members"].get(row["npub"])
            if member and (accept.get("group"), accept.get("since")) == (group.group, member["since"]):
                try:
                    name = groups.decrypt_name_from(accept["name"], self.ident, row["npub"], group.group) if accept.get("name") else ""
                except Exception:
                    name = ""
                group.accepts[row["npub"]] = groups.clean_name(name)
        group.requests = len(answer["requests"])

    def named_team_state(self, chart, team, named, listed):
        own = self.teams.get(team)
        states = own.states if own else self.outside_team_states(chart, team, listed)
        return next((groups.parse_object(s["text"]) for s in states if s["gv"] == named["gv"] and s["hash"] == named.get("hash")), None)

    def outside_team_states(self, chart, team, listed):
        """The states of a team this account isn't in, which have to hold the one the chart's owner named, and those seen before."""
        name = f"{chart.owner}:{team}"
        states = self.outside_teams.get(name, [])
        if not any(s["hash"] == listed["hash"] for s in states):
            answer = self.fetch({team: {"gv": 0, "through": chart.group}}).get(team) or {}
            states = groups.read_team_chain(answer.get("states") or [], team) or []
            chain = [s["hash"] for s in states]
            kept = self.outside_chains.get(name) or self.load_json("notes.json", {}).get("outside", {}).get(name) or []
            if listed["hash"] not in chain or (listed["hash"] in kept and kept[-1] not in chain):
                return []
            self.outside_teams[name], self.outside_chains[name] = states, chain
        return states

    def meet(self, answer, notes):
        """Take in a group the server lists, or note it as an invite."""
        group_id = answer["group"]
        owner_entries = [e for e in answer.get("entries") or [] if e["kind"] == "owner"]
        state = groups.parse_object(owner_entries[-1]["state"]["text"]) if owner_entries else None
        if groups.is_later(state, self.schema):
            raise refusal({"status": "schema"})
        if not groups.is_group_state(state) or state["group"] != group_id or state["deleted"]:
            return
        mine = state["members"].get(self.me)
        accept = groups.read_signed(groups.ACCEPT, answer.get("accept"), self.me) or {}
        accepted = bool(mine) and (accept.get("group"), accept.get("since")) == (group_id, mine["since"])
        asked = notes["waiting"].get(group_id)

        if state["kind"] == "contacts":
            if state["owner"] == self.me:
                self.take(Group(group_id, "contacts", owner=self.me), answer)
            return
        if state["kind"] == "team":
            if not mine:
                return
            invited_in = next((e for e in owner_entries if (((groups.parse_object(e["state"]["text"]) or {}).get("members") or {}).get(self.me) or {}).get("since") == mine["since"]), None)
            start_at = {"gv": accept.get("gv"), "hash": accept.get("hash")} if accepted else (asked or {}).get("startAt")
            if start_at:
                team = Group(group_id, "team", start_at=start_at)
                team.accept = answer["accept"]["text"] if accepted else None
                self.take(team, answer, answer_invite=not accepted)
            elif invited_in:
                start_at = {"gv": groups.parse_object(invited_in["state"]["text"])["gv"], "hash": groups.sha256_hex(invited_in["state"]["text"])}
                self.note_invite(Group(group_id, "team", start_at=start_at), answer, by=invited_in["by"])
            return

        chart_uuid, owner = state["chart"], state["owner"]
        held = self.charts.get(chart_uuid)
        pinned = held.owner if held else notes["pins"].get(chart_uuid) or self.old_pins().get(chart_uuid)
        if pinned and pinned != owner:
            # This account may know the owner only by the key from before Nostr.
            pinned = protocol7.migration_links(answer).get(pinned, pinned)
        through_team = not mine and groups.role_in(state, self.me, {}, self.teams) is not None
        group = Group(group_id, "chart", chart_uuid, owner)
        if owner == self.me:
            self.take(group, answer)
        elif not mine and not through_team:
            return
        elif pinned and pinned != owner:
            self.note_invite(group, answer, by=owner, conflict=True)
        elif (accepted and (accept.get("chart"), accept.get("owner")) == (chart_uuid, owner)) or through_team or pinned or (asked or {}).get("owner") == owner:
            self.take(group, answer, answer_invite=bool(mine) and not accepted)
        else:
            self.note_invite(group, answer, by=owner)

    def take(self, group, answer, answer_invite=False):
        before = self.recall(group.group)
        self.read(group, answer, before)
        if before and before.signed and (group.diverged or not group.signed or before.chain[-1] not in group.chain):
            # An accept of a state this client had says nothing about the other way.
            is_new = (groups.parse_object(group.accept or "") or {}).get("hash") not in before.chain
            return self.keep_what_is_known(before, group, accepted_again=is_new and groups.accepted_at(group.accept) > groups.accepted_at(before.accept))
        if group.ended or not group.signed:
            return None
        if before and before.signed and not before.ended and before.epoch != self.epoch and group.role(self.me, self.teams) in groups.MAY_WRITE and not group.stopped:
            self.send_what_was_lost(before, group)
        self.place(group)
        self.remember(group, answer)
        if answer_invite:
            item = groups.accept_item(group, self.ident)
            self.push([item])
            group.accept = item["accept"]["text"]
            self.remember(group, answer)
            if group.kind == "team":
                self.write(group, {pieces.key_text("member", self.me): groups.clean_name(self.ident["displayName"])})
        return group

    def note_invite(self, group, answer, by, conflict=False):
        self.read(group, answer)
        if not group.signed or group.stopped:
            return
        held = group.content["pieces"]
        is_team = group.kind == "team"
        self.invites[group.group] = {
            "group": group.group, "kind": group.kind, "by": by, "role": (group.state["members"].get(self.me) or {}).get("role"), "conflict": conflict,
            "name": groups.clean_name(groups.team_name(group) if is_team else held.get('["chartName"]')) or "Unnamed",
            "byName": groups.clean_name(held.get(pieces.key_text("member", by) if is_team else '["ownerName"]')),
            "startAt": group.start_at, "gv": group.state["gv"], "seen": self.seen(answer), "chart": group.chart,
        }

    # ----------------------------------------------------------------------- when the server's states went another way

    def keep_what_is_known(self, before, group, accepted_again):
        """The server's states don't reach what this client has seen, as after a restore. The owner's client posts one state made of both."""
        if not group.diverged or not group.signed:
            before.stopped = group.stopped or "behind"
        elif before.kind == "team":
            # The user, on any of the account's devices, decides whether the new way counts.
            if accepted_again:
                self.place(group)
                self.remember(group)
                return group
            before.stopped = "forked"
        elif before.owner == self.me and before.kind == "chart":
            return self.bring_together(before, group)
        else:
            before.stopped = "behind"
        if before.ended:
            return None
        self.place(before)
        return before

    def lost_teams(self, state):
        """Teams that are over, or that the chart's owner is no longer in."""
        return [t for t in state["teams"] if t in self.teams and not self.teams[t].stopped
                and (self.teams[t].state["deleted"] or not groups.direct_role(self.teams[t].state, self.me, self.teams[t].left))]

    def bring_together(self, before, theirs):
        """Post a state made of this client's and the server's, None when the server has none, with a full state of both charts."""
        mine = groups.without_leavers(before.state, before.left)
        protocol7_rev = None
        for _ in range(ROUNDS):
            if theirs and theirs.stopped:
                break
            if theirs:
                base = next((state for _, state, h in reversed(theirs.server_states) if h in before.chain), None)
                lists = groups.merge_states(base, mine, groups.without_leavers(theirs.state, theirs.left))
            else:
                lists = copy.deepcopy(mine)
            for team in self.lost_teams(lists):
                groups.forget(lists, team)
            if theirs:
                group = self.both(before, theirs)
            else:
                group = copy.deepcopy(before)
                group.position, group.teams_seen = 0, {}
            key = secrets.token_hex(32)
            first = None if theirs else {**mine, "gv": mine["gv"] + 1, "prev": None, "key": {"n": mine["key"]["n"] + 1, "id": groups.group_key_id(before.group, key)}}
            also = [h for h in before.chain if not theirs or h not in theirs.chain]
            try:
                item, _ = groups.owner_item(group, groups.taking(lists, removes=True), self.ident, self.teams, self.schema, key,
                                            with_full=True, first=first, above=mine["gv"], also=also)
            except (groups.TeamProblem, groups.TooLarge):
                break
            result = self.push([{**item, **({} if protocol7_rev is None else {"protocol7_rev": protocol7_rev})}])[0]
            if result["status"] == "ok":
                if not lists["deleted"]:
                    return self.read_again(group)
                group.signed, group.chain = {**item["state"], "by": self.me}, [*group.chain, *also, groups.sha256_hex(item["state"]["text"])]
                self.remember_end(group, "deleted")
                return None
            if result["status"] == "protocol7":
                protocol7_rev = result["rev"]
            elif result["status"] in OVERTAKEN:
                theirs = self.as_served(before)
                if theirs and theirs.signed and not theirs.diverged:
                    return self.read_again(before)
            else:
                self.report(before.group, f"bringing it together was refused: {result['status']}")
                break
        if before.ended:
            return None
        before.stopped = "behind"
        self.place(before)
        return before

    @staticmethod
    def both(before, theirs):
        """The server's group with what this client has of the chart merged in."""
        group = copy.deepcopy(theirs)
        group.keys = {**before.keys, **theirs.keys}
        own = pieces.full_state(before.content)
        pieces.merge(group.content, own["pieces"], own["deleted"])
        return group

    def as_served(self, group):
        """What the server has of a group, read from the start but not kept."""
        answer = self.fetch({group.group: {}}).get(group.group) or {}
        if not answer.get("entries"):
            return None
        return self.read(Group(group.group, group.kind, group.chart, group.owner, group.start_at), answer, group)

    def send_what_was_lost(self, before, group):
        missing = pieces.newer_than(before.content, group.content)
        # Someone who could write then and no longer may could have written any of it.
        if group.kind != "chart" or not missing or not groups.keeps_writers(before.state, group.state):
            return
        if group.owner != self.me:
            missing = {text: written for text, written in missing.items() if not pieces.is_name_piece(json.loads(text))}
        for text, (version, value) in missing.items():
            pieces.set_piece(group.content, text, version, value)
        self.push(groups.pieces_items(group, missing, self.ident, self.teams, self.schema))

    def give_back(self, group_id):
        """A group this client had that the server no longer lists: gone for this account, or lost in a restore, when its owner posts it again."""
        group = self.recall(group_id)
        if not group or not group.signed or group.ended:
            return
        if group.kind == "chart" and group.owner == self.me and group.epoch != self.epoch:
            self.bring_together(group, None)
        else:
            self.remember_end(group, "unlisted")

    # ----------------------------------------------------------------------- protocol 7

    def leave_protocol7(self):
        """Make groups of this account's own protocol-7 charts, and read the others until their owners do."""
        if self.load_json("notes.json", {}).get("protocol7_done") == self.epoch:
            return
        index = [e for e in self.call("GET", "/api/charts", None)["charts"] if "left_at" not in e and e.get("mode") != "deleted"]
        if not index:
            pins = self.old_pins()
            self.change_notes(lambda notes: notes.update(protocol7_done=self.epoch, pins={**pins, **notes["pins"]}))
            for directory in (self.directory, self.path("protocol7")):
                for name in os.listdir(directory) if os.path.isdir(directory) else []:
                    if name.endswith(".json") and name != "notes.json":
                        os.remove(os.path.join(directory, name))
            return
        pins, wanted = self.old_pins(), {}
        for entry in index:
            kept = self.load_json(f"protocol7/{entry['uuid']}.json", {})
            if (kept.get("rev"), kept.get("hv")) == (entry["rev"], entry["hv"]):
                self.waiting_for_owner[entry["uuid"]] = (kept["chart"], kept["why"])
            else:
                wanted[entry["uuid"]] = {"rev": 0, "hv": 0}
        ids, made = list(wanted), []
        for start in range(0, len(ids), MAX_PER_REQUEST):
            for item in self.call("POST", "/api/charts/fetch", {"charts": {i: wanted[i] for i in ids[start:start + MAX_PER_REQUEST]}})["charts"]:
                try:
                    chart, owner, _ = protocol7.read_item(item, self.ident, pins.get(item["uuid"]))
                    if chart is not None:
                        self.upgrade(chart)
                        made += self.take_protocol7(item, chart, owner)
                except Exception as e:
                    self.say(f"warning: skipped chart {item['uuid']}: {reason_of(e)}")
        # Together in a few requests, since the server counts an account's requests per minute.
        results = self.push([item for _, item in made])
        answers = self.fetch({group.group: {} for (group, _), result in zip(made, results) if result["status"] in MADE})
        for (group, _), result in zip(made, results):
            try:
                self.check_made(result)
                self.take_again(group, answers.get(group.group) or {})
            except Exception as e:
                self.say(f"warning: skipped chart {group.chart}: {reason_of(e)}")

    def take_protocol7(self, item, chart, owner):
        """[(its group, the item that makes it)] for a chart that can move now, else []."""
        chart.update(id=item["uuid"], publicKey=owner)
        if owner == self.me and not protocol7.other_people(chart, item, self.ident):
            chart.pop("collaborators", None)
            group, first = self.first_item(chart)
            return [(group, {**first, "protocol7_rev": item["rev"]})]
        why = ("its owner has not opened the updated app yet, so until then it can only be read" if owner != self.me else
               "other people are on it, so the user has to open the updated app once under this account, which moves it over and keeps their access")
        self.waiting_for_owner[item["uuid"]] = (chart, why)
        self.store_json(f"protocol7/{item['uuid']}.json", {"rev": item["rev"], "hv": item["hv"], "owner": owner, "chart": chart, "why": why})
        return []

    # ----------------------------------------------------------------------- writing

    def read_again(self, group):
        """The group as the server has it now, or None when this account lost it, or the server has gone back behind what was known."""
        return self.take_again(group, self.fetch({group.group: {}}).get(group.group) or {})

    def take_again(self, group, answer):
        if not answer.get("entries"):
            return None
        fresh = self.read(Group(group.group, group.kind, group.chart, group.owner, group.start_at), answer, group)
        if fresh.ended or not fresh.signed or fresh.diverged:
            return None
        fresh.accept = group.accept
        self.place(fresh)
        self.remember(fresh, answer)
        return fresh

    def write(self, group, changes):
        """Send changes, {key text: value or DELETED}. Pieces others changed meanwhile stay; returns the group with both."""
        for _ in range(ROUNDS):
            if group is None or group.role(self.me, self.teams) not in groups.MAY_WRITE:
                raise SyncError("this account may no longer change it", code="view_only")
            if group.stopped:
                raise SyncError(f"it can't be synced now ({group.stopped})", code="not_synced")
            if group.kind == "chart" and group.owner == self.me:
                changes = {**changes, **self.own_name(group)}
            for text, value in changes.items():
                if not pieces.is_acceptable(json.loads(text), value, groups.ACCEPTS[group.kind]) or (value is not pieces.DELETED and not pieces.is_plain(value)):
                    raise SyncError(f"a chart can't hold this: {text[:80]}", code="invalid_chart")
            written = pieces.write_own(group.content, changes, self.now_ms())
            if not written:
                return group
            results = self.push(groups.pieces_items(group, written, self.ident, self.teams, self.schema))
            refused = next((r for r in results if r["status"] != "ok"), None)
            if not refused:
                self.sent(group, results)
                return group
            if refused["status"] in REFUSED:
                raise refusal(refused)
            for team in group.state["teams"]:
                if team in self.teams:
                    self.read_again(self.teams[team])
            group = self.read_again(group)
        raise SyncError("it keeps changing on the server; try again", code="busy")

    def sent(self, group, results):
        follows = [r["id"] for r in results] == list(range(group.position + 1, group.position + 1 + len(results)))
        group.position = results[-1]["id"] if follows else 0
        group.changed_at = self.now_ms()
        self.remember(group)

    def own_name(self, group):
        name = groups.clean_name(self.ident["displayName"])
        return {'["ownerName"]': name} if name and group.content["pieces"].get('["ownerName"]') != name else {}

    def create(self, chart):
        """Make the group of a new chart of this account."""
        group, item = self.first_item(chart)
        self.check_made(self.push([item])[0])
        return self.read_again(group)

    @staticmethod
    def check_made(result):
        if result["status"] not in MADE:
            raise refusal(result)

    def first_item(self, chart):
        """(the group of a chart that has none yet, the item that makes it)."""
        chart = copy.deepcopy(chart)
        chart["ownerName"] = groups.clean_name(self.ident["displayName"])
        pieces.fill_note_ids(chart)
        if not chart["series"].get("ids"):
            pieces.give_row_ids(chart)
        group = Group(groups.chart_group_id(self.me, chart["id"]), "chart", chart["id"], self.me)
        group.content = pieces.content_of(chart)
        key = secrets.token_hex(32)
        first = groups.first_state(group.group, "chart", chart["id"], self.me, groups.group_key_id(group.group, key))
        try:
            item, _ = groups.owner_item(group, groups.renewal(), self.ident, {}, self.schema, key, first=first)
        except groups.TooLarge:
            raise refusal({"status": "too_large"})
        return group, item

    def change(self, group, change, with_full=False):
        """Post a change by the owner, built again when the group changed meanwhile."""
        for round_number in range(CHANGE_ROUNDS):
            if round_number > 1:
                time.sleep(secrets.randbelow(400) / 1000)
            if group.stopped in ("behind", "forked"):
                break
            try:
                # However busy others keep the chart, someone can be taken off; what everyone starts afresh from follows later.
                partial = group.stopped == "schema" or (change.removes and round_number >= CHANGE_ROUNDS - 2)
                item, _ = groups.owner_item(group, change, self.ident, self.teams, self.schema, secrets.token_hex(32), with_full=with_full, partial=partial)
            except groups.TeamProblem:
                raise SyncError("a team on this chart can't be checked by this account; the user takes it off the chart in the app")
            except groups.TooLarge:
                raise refusal({"status": "too_large"})
            if not item:
                return group
            # What a full state covers is of no more use to anyone.
            compaction = [{"type": "compact", "group": group.group, "covers": group.position}] if "full" in item else []
            result = self.push([item, *compaction])[0]
            if result["status"] == "ok":
                return self.read_again(group)
            if result["status"] not in OVERTAKEN:
                raise refusal(result)
            if result.get("team") in self.teams:
                self.read_again(self.teams[result["team"]])
            group = self.read_again(group)
            if group is None:
                break
        raise SyncError("it keeps changing on the server; try again", code="busy")

    def tend(self, group):
        """What an owner's browser does by itself: new keys after someone left, names, and full states."""
        state = group.state
        try:
            leavers = [who for who in state["members"] if groups.has_left(state, who, group.left)]
            if leavers:
                group = self.change(group, groups.removal(leavers))
            elif groups.team_key_changed(group, self.teams):
                group = self.change(group, groups.renewal())
            elif "full" not in state:
                group = self.change(group, groups.renewal(restarts=True))
            names = {pieces.key_text("member", who): name for who, name in group.accepts.items() if name and who in group.state["members"]}
            names.update({pieces.key_text("team", team): groups.team_name(self.teams[team]) for team in group.state["teams"] if team in self.teams})
            names = {text: name for text, name in names.items() if group.content["pieces"].get(text) != name}
            if names:
                group = self.write(group, names)
            if group.position - group.full["covers"] > ENTRIES_PER_FULL_STATE:
                self.change(group, groups.renewal(), with_full=True)
        except SyncError as e:
            self.say(f"warning: {self.name_of(group)}: {e}")

    # ----------------------------------------------------------------------- what people do

    @staticmethod
    def name_of(group):
        return group.content["pieces"].get('["chartName"]') or "Unnamed"

    def accept(self, invite):
        """Returns whether the chart or team was taken in."""
        target = {"startAt": invite["startAt"]} if invite["kind"] == "team" else {"owner": invite["by"]}
        notes = self.change_notes(lambda notes: notes["waiting"].update({invite["group"]: target}))
        self.invites.pop(invite["group"], None)
        answer = self.fetch({invite["group"]: {}}).get(invite["group"])
        if answer:
            self.meet(answer, notes)
        self.change_notes(lambda notes: notes.update(invites=self.invites))
        return invite["group"] in {*self.teams, *(g.group for g in self.charts.values())}

    def decline(self, invite):
        self.push([groups.leave_item(invite["group"], self.ident, invite["gv"])])
        self.invites.pop(invite["group"], None)
        self.change_notes(lambda notes: notes["invites"].pop(invite["group"], None))

    def leave(self, group):
        if self.me not in group.state["members"]:
            raise SyncError("this account has it through a team; it goes when the account leaves the team, which the user does in the app")
        result = self.push([groups.leave_item(group.group, self.ident, group.state["gv"])])[0]
        if result["status"] != "ok":
            raise refusal(result)
        self.remember_end(group, "left")
        del self.charts[group.chart]

    def delete(self, group):
        item, _ = groups.owner_item(group, groups.deletion(), self.ident, {}, self.schema, None)
        result = self.push([item])[0]
        if result["status"] == "stale":
            return self.delete(self.read_again(group))
        if result["status"] != "ok":
            raise refusal(result)
        group.signed, group.chain = {**item["state"], "by": self.me}, [*group.chain, groups.sha256_hex(item["state"]["text"])]
        self.remember_end(group, "deleted")
        del self.charts[group.chart]
        return None

    def ask_to_join(self, group_id, link, target):
        status = self.ask("POST", f"/api/groups/{group_id}/join", groups.join_request(group_id, link, target, self.ident))["status"]
        if status == "ok":
            terms = {"owner": target["owner"]} if target["kind"] == "chart" else {"startAt": {"gv": target["gv"], "hash": target["hash"]}}
            self.change_notes(lambda notes: notes["waiting"].update({group_id: terms}))
        return status

    # ----------------------------------------------------------------------- charts as documents

    def document(self, group):
        """A group's chart as the app has it, without row IDs."""
        chart = pieces.chart_from(group.content)
        chart["series"].pop("ids")
        role = group.role(self.me, self.teams)
        chart.update(id=group.chart, _schemaVersion=self.schema, publicKey=group.owner, shared=role != "owner" or bool(group.state["members"] or group.state["teams"]),
                     acceptingEdits=role in groups.MAY_WRITE, lastModified=int(group.changed_at / 1000))
        return chart

    @staticmethod
    def edits(before, after):
        """What turns one set of a chart's pieces into an edited document, apart from what only the app writes."""
        original, edited = pieces.chart_from(before), copy.deepcopy(after)
        pieces.fill_note_ids(edited)
        pieces.give_row_ids(edited, original)
        changes = pieces.changes_between(pieces.pieces_of(original), pieces.pieces_of(edited))
        shown = pieces.count_series_ids(original)
        for text, value in changes.items():
            if pieces.is_row(text) and value is not pieces.DELETED and text in before["pieces"]:
                # The file doesn't have every count the chart holds.
                changes[text] = [*value[:3], {**pieces.without_counts(before["pieces"][text], shown)[3], **value[3]}]
        return {text: value for text, value in changes.items() if not text.startswith(APP_PIECES)}

    def keep_as_pulled(self, group):
        """Keep what a file is written from, so that pushing it sends only what changed in it. Returns the name to put in the file."""
        name = f"{group.chart}-{group.position}-{secrets.token_hex(2)}"
        self.store_json(f"pulled/{name}.json", group.content)
        kept = sorted((n for n in os.listdir(self.path("pulled")) if n.startswith(group.chart)), key=lambda n: os.path.getmtime(self.path(f"pulled/{n}")))
        for old in kept[:-10]:
            os.remove(self.path(f"pulled/{old}"))
        return name

    def as_pulled(self, name):
        return self.load_json(f"pulled/{os.path.basename(str(name))}.json", None)
