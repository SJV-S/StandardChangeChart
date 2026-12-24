"""SCC's protocol 8: every synced chart is a group with one stream of signed, sealed entries.

A port of static/Server/groupFormats.js, groupState.js, groupStream.js and groupWrite.js. The formats are fixed in
Docs/marmot-state-sync.md, and test_group_formats.py checks them against the browser's."""

import copy
import json
import re
import time

from scccrypto import (
    aes_key_unwrap, aes_key_wrap, b64d, b64e, decrypt_json, encrypt_json, gcm_decrypt, gcm_encrypt, hkdf, hmac_hex, read_json, secp256k1_shared_secret,
    sha256_hex, sign_schnorr, verify_signature
)
from sccpieces import DELETED, empty_content, full_state, is_chart_piece, is_known_piece, is_name_piece, is_number, is_plain, key_text, merge, whole

STATE, KEYS, SEALED = "scc-group-state", "scc-group-keys", "scc-group-sealed"
LEAVE, ACCEPT, JOIN = "scc-group-leave", "scc-group-accept", "scc-group-join"
CONTACT = "scc-contact-request"
DAY_MS = 24 * 60 * 60 * 1000
MAX_ENTRY_BYTES = 2 * 1024 * 1024
MAX_UNPACKED_BYTES = 32 * 1024 * 1024
MAX_PIECES_JSON = 1.5 * 1024 * 1024
ROLES = ("owner", "admin", "edit", "view", "member")
MAY_WRITE = ("owner", "admin", "edit", "member")


# --------------------------------------------------------------------------- signed texts, keys and names

def parse_object(text):
    try:
        value = read_json(text)
    except (TypeError, ValueError, RecursionError):
        return None
    return value if isinstance(value, dict) else None


def sign_value(context, value, ident):
    text = json.dumps(value, separators=(",", ":"), ensure_ascii=False)
    return {"text": text, "sig": sign_schnorr(f"{context}\n{text}".encode("utf-8"), ident)}


def read_signed(context, signed, public_key):
    """What was signed, or None when the signature or the text is bad."""
    text = (signed or {}).get("text")
    if not isinstance(text, str) or not verify_signature(public_key, signed.get("sig"), f"{context}\n{text}".encode("utf-8")):
        return None
    return parse_object(text)


def derive(secret, salt, info, length=32):
    return hkdf(secret, salt.encode("utf-8"), info.encode("utf-8"), length)


def group_id_of(*parts):
    """Anyone can tell from a group's ID whose it is."""
    return sha256_hex("\n".join(("scc-group-id", *parts)))[:32]


def chart_group_id(owner, chart_uuid):
    return group_id_of("chart", owner, chart_uuid)


def contacts_group_id(owner):
    return group_id_of("contacts", owner)


def team_group_id(creator, nonce):
    return group_id_of("team", creator, str(nonce))


def group_key_id(group, key_hex):
    return sha256_hex(f"scc-key-id\n{group}\n{key_hex}")[:32]


def shared_with(ident, public_key):
    return secp256k1_shared_secret(ident["nostrPrivateKey"], public_key)


def wrap(key_hex, secret, group, info):
    return b64e(aes_key_wrap(derive(secret, group, info), bytes.fromhex(key_hex)))


def unwrap(wrapped, secret, group, info):
    return aes_key_unwrap(derive(secret, group, info), b64d(wrapped)).hex()


def wrap_for_member(key_hex, ident, member, group):
    return wrap(key_hex, shared_with(ident, member), group, "scc-key-wrap")


def unwrap_from_signer(wrapped, ident, signer, group):
    return unwrap(wrapped, shared_with(ident, signer), group, "scc-key-wrap")


def wrap_for_team(key_hex, team_key, group):
    return wrap(key_hex, bytes.fromhex(team_key), group, "scc-team-wrap")


def unwrap_from_team(wrapped, team_key, group):
    return unwrap(wrapped, bytes.fromhex(team_key), group, "scc-team-wrap")


def unwrap_older_key(wrapped, team_key, team):
    return unwrap(wrapped, bytes.fromhex(team_key), team, "scc-older-key")


def encrypt_name_for(name, ident, reader, group):
    return gcm_encrypt(derive(shared_with(ident, reader), group, "scc-name"), name.encode("utf-8"))


def decrypt_name_from(encrypted, ident, writer, group):
    return gcm_decrypt(derive(shared_with(ident, writer), group, "scc-name"), encrypted).decode("utf-8")


def encrypt_name_for_team(name, link_secret, team):
    return gcm_encrypt(derive(bytes.fromhex(link_secret), team, "scc-name"), name.encode("utf-8"))


def clean_name(name):
    return " ".join(str(name or "").split())[:50]


def join_proof(link_secret, text):
    return hmac_hex(bytes.fromhex(link_secret), f"{JOIN}\n{text}")


def read_link_fragment(fragment):
    chart = re.fullmatch(r"c\.([0-9a-f]{64})\.([0-9a-f]{32})", fragment)
    if chart:
        return {"kind": "chart", "owner": chart[1], "secret": chart[2]}
    team = re.fullmatch(r"t\.([1-9]\d{0,8})\.([0-9a-f]{64})\.([0-9a-f]{32})", fragment)
    return {"kind": "team", "gv": int(team[1]), "hash": team[2], "secret": team[3]} if team else None


def sealed_message(text, data):
    return f"{SEALED}\n{text}\n{sha256_hex(b64d(data))}".encode("utf-8")


def seal(head, content, key_hex, ident):
    text = json.dumps(head, separators=(",", ":"), ensure_ascii=False)
    data = encrypt_json(bytes.fromhex(key_hex), content, f"{SEALED}\n{text}".encode("utf-8"))
    return {"text": text, "data": data, "sig": sign_schnorr(sealed_message(text, data), ident)}


def sealed_hash(sealed):
    """How a state names the full state that comes with it."""
    return sha256_hex(sealed_message(sealed["text"], sealed["data"]).decode("utf-8"))


def read_head(sealed, author):
    """The head of a sealed entry, or None when its signature is bad."""
    text, data = (sealed or {}).get("text"), (sealed or {}).get("data")
    if not isinstance(text, str) or not isinstance(data, str):
        return None
    return parse_object(text) if verify_signature(author, sealed.get("sig"), sealed_message(text, data)) else None


def open_sealed(sealed, key_hex):
    return decrypt_json(bytes.fromhex(key_hex), sealed["data"], f"{SEALED}\n{sealed['text']}".encode("utf-8"), MAX_UNPACKED_BYTES)


# --------------------------------------------------------------------------- group states

STATE_ROLES = {"chart": ("edit", "view"), "contacts": (), "team": ("admin", "member")}


def matches(value, pattern):
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


def is_id(value):
    return matches(value, "[0-9a-f]{32}")


def is_hash(value):
    """A hash, or someone's public key."""
    return matches(value, "[0-9a-f]{64}")


def is_link(value):
    return matches(value, "[0-9a-f]{16}")


def is_uuid(value):
    return matches(value, "(?i)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


def is_count(value):
    return (whole(value) or 0) > 0


def is_map(value, test):
    return isinstance(value, dict) and all(test(key, entry) for key, entry in value.items())


def is_group_state(state):
    """Whether a signed text has the shape of a group state, so that using it can't fail later."""
    kind = state.get("kind") if isinstance(state, dict) else None
    if not isinstance(kind, str) or kind not in STATE_ROLES or not is_count(state.get("gv")):
        return False
    roles, key = STATE_ROLES[kind], state.get("key")

    def listed(entry):
        return isinstance(entry, dict) and entry.get("role") in roles and is_count(entry.get("since")) and entry["since"] <= state["gv"]
    return (is_id(state.get("group")) and isinstance(state.get("deleted"), bool)
            and isinstance(key, dict) and is_count(key.get("n")) and is_id(key.get("id"))
            and is_map(state.get("members"), lambda npub, m: is_hash(npub) and listed(m) and ("via" not in m or is_link(m["via"])))
            and is_map(state.get("teams"), lambda team, t: is_id(team) and listed(t) and is_count(t.get("gv")) and is_hash(t.get("hash")))
            and isinstance(state.get("gone"), list) and all(is_id(who) or is_hash(who) for who in state["gone"])
            and is_map(state.get("links"), lambda link, t: is_link(link) and isinstance(t, dict) and t.get("role") in roles and whole(t.get("expires")) is not None)
            and "owner" in state and (state["owner"] is None if kind == "team" else is_hash(state["owner"]) and state["owner"] not in state["members"])
            and (is_uuid(state.get("chart")) if kind == "chart" else state.get("chart") == "")
            and "prev" in state and (state["prev"] is None or is_hash(state["prev"]))
            and ("full" not in state or (kind == "chart" and is_hash(state["full"])))
            and ("also" not in state or (kind != "team" and isinstance(state["also"], list) and all(is_hash(h) for h in state["also"]))))


def is_later(text, schema):
    """Whether a state was made by a later version of the app, so that nothing in it but who signed it can be judged."""
    needed = whole(text.get("schema")) if isinstance(text, dict) else None
    return needed is not None and needed > schema


def is_key_message(message):
    return (isinstance(message, dict) and is_id(message.get("group")) and is_count(message.get("gv")) and is_count(message.get("n")) and is_id(message.get("id"))
            and is_map(message.get("wrapped"), lambda npub, wrapped: is_hash(npub) and isinstance(wrapped, str))
            and is_map(message.get("teams"), lambda team, w: is_id(team) and isinstance(w, dict) and is_id(w.get("key")) and isinstance(w.get("wrapped"), str))
            and ("older" not in message or (isinstance(message["older"], list) and all(
                isinstance(o, dict) and is_count(o.get("n")) and is_id(o.get("id")) and isinstance(o.get("wrapped"), str) for o in message["older"]))))


def has_left(state, npub, left):
    member = state["members"].get(npub)
    return member is not None and left.get(npub, -1) >= member["since"]


def direct_role(state, npub, left=None):
    if state["owner"] == npub:
        return "owner"
    member = state["members"].get(npub)
    return member["role"] if member and not has_left(state, npub, left or {}) else None


def teams_giving_access(state, npub, teams):
    """The accepted teams through which someone has a chart: both they and its owner have to be in one."""
    return [team_id for team_id in state["teams"] if team_id in teams and not teams[team_id].state["deleted"]
            and direct_role(teams[team_id].state, npub, teams[team_id].left) and direct_role(teams[team_id].state, state["owner"], teams[team_id].left)]


def role_in(state, npub, left, teams):
    """The highest role someone has: their own, or a team's. None when they have none."""
    roles = [direct_role(state, npub, left), *(state["teams"][t]["role"] for t in teams_giving_access(state, npub, teams))]
    return next((role for role in ROLES if role in roles), None)


def read_team_chain(entries, team):
    """A team's states from its first, each following the one before it and signed by one of its admins, or None."""
    states, before = [], None
    for i, entry in enumerate(entries):
        signed, signer = entry.get("state") or {}, entry.get("by")
        state = parse_object(signed.get("text"))
        # Whoever signed the next state vouches for this one, which it names.
        vouched = i + 1 < len(entries) and entries[i + 1].get("by") == signer
        if not (is_group_state(state) and state["group"] == team and state["kind"] == "team"
                and state["prev"] == (states[-1]["hash"] if states else None) and state["gv"] == (before["gv"] if before else 0) + 1
                and direct_role(before or state, signer) == "admin"
                and (before or team_group_id(signer, state.get("nonce")) == team)
                and (vouched or read_signed(STATE, signed, signer))):
            return None
        states.append({**signed, "by": signer, "gv": state["gv"], "hash": sha256_hex(signed["text"])})
        before = state
    return states


def keeps_writers(before, now):
    """Whether everyone who could write under one state still can under another."""
    return all(now[listing].get(who, {}).get("role") == "edit" and now[listing][who].get("hash") == terms.get("hash")
               for listing in ("members", "teams") for who, terms in before[listing].items() if terms["role"] == "edit")


# --------------------------------------------------------------------------- reading a stream

def is_contact_piece(key, value):
    return (isinstance(key, list) and len(key) == 2 and key[0] == "contact" and re.fullmatch(r"[0-9a-f]{64}", str(key[1])) is not None
            and (value is DELETED or (isinstance(value, dict) and isinstance(value.get("name"), str) and isinstance(value.get("label", ""), str))))


def is_team_piece(key, value):
    if key == ["team"]:
        return isinstance(value, dict) and isinstance(value.get("name"), str)
    text = value is DELETED or isinstance(value, str)
    return isinstance(key, list) and len(key) == 2 and text and (
        (key[0] == "member" and re.fullmatch(r"[0-9a-f]{64}", str(key[1])) is not None)
        or (key[0] == "link" and re.fullmatch(r"[0-9a-f]{16}", str(key[1])) is not None))


ACCEPTS = {"chart": is_chart_piece, "contacts": is_contact_piece, "team": is_team_piece}


class Stopped(Exception):
    """Reading can't go past an entry."""


class Dropped(Exception):
    """One entry doesn't count; the rest go on."""


def check(condition, reason):
    if not condition:
        raise Dropped(reason)


def check_or_stop(condition, reason):
    if not condition:
        raise Stopped(reason)


class Group:
    """One group as its stream leaves it, read from the start by `read`."""

    STORED = ("group", "kind", "chart", "owner", "start_at", "signed", "chain", "states", "keys", "left", "teams_seen", "full", "wrapped_for",
              "position", "content", "stopped", "ended", "changed_at", "accepts", "requests", "epoch", "answers", "accept")

    def __init__(self, group, kind, chart="", owner=None, start_at=None):
        self.group, self.kind, self.chart, self.owner, self.start_at = group, kind, chart, owner, start_at
        self.signed, self.chain, self.states = None, [], []
        self.keys, self.left, self.teams_seen = {}, {}, {}
        self.full, self.wrapped_for = {"key": None, "covers": 0}, {"key": None, "teams": {}}
        self.position, self.content, self.changed_at = 0, empty_content(), 0
        self.stopped, self.ended, self.dropped = None, None, []
        self.diverged, self.server_states = False, []
        self.accepts, self.requests = {}, 0
        self.epoch, self.answers, self.accept = None, None, None

    @property
    def state(self):
        return parse_object(self.signed["text"]) if self.signed else None

    def stored(self):
        return {name: getattr(self, name) for name in self.STORED}

    @classmethod
    def from_stored(cls, fields):
        group = cls(fields["group"], fields["kind"])
        for name in cls.STORED:
            setattr(group, name, fields[name])
        return group

    def read(self, entries, ident, schema, teams, team_state, migrate, before=None):
        """Apply a group's entries, as the server sends them to a client that starts over.

        `teams` are the accepted ones by ID; `team_state(team, named, listed)` finds the state an entry names, of a team as the chart's
        state lists it. `before` is the group as this client had it: `diverged` says whether the server's states went another way."""
        self.ident, self.schema, self.teams, self.team_state, self.migrate = ident, schema, teams, team_state, migrate
        self.hash, self.was_in = None, False
        try:
            began_with = self.begin(entries, before)
            for entry in entries:
                if entry["id"] <= self.position:
                    continue
                check_or_stop(entry["id"] == self.position + 1, "gap")
                self.tolerate(self.step, entry, began_with)
                self.position = entry["id"]
                if entry["kind"] != "pieces":
                    # Someone who was out in between and is in again reads all of it.
                    self.ended = self.how_ended()
                    self.was_in = self.was_in or self.is_in()
        except (Stopped, Dropped) as stopped:
            self.stopped = str(stopped)
        return self

    def tolerate(self, apply, *args):
        """Go on when something is wrong with one entry only."""
        try:
            apply(*args)
        except Dropped as dropped:
            self.dropped.append(str(dropped))
        except (TypeError, ValueError, KeyError, AttributeError, IndexError, RecursionError):
            self.dropped.append("an entry can't be read")

    def begin(self, entries, before):
        owner_entries = [e for e in entries if e["kind"] == "owner"]
        states = self.read_team_states(owner_entries) if self.kind == "team" else self.read_owners_states(owner_entries)
        self.server_states = states
        newest = before.chain[-1] if before and before.chain else None
        self.diverged = newest is not None and not any(newest in (h, *state.get("also", ())) for _, state, h in states)
        check_or_stop(not self.diverged or self.kind == "team" or self.owner == self.ident["nostrPublicKey"], "behind")
        for entry, state, _ in states:
            if entry.get("keys"):
                self.take_keys(entry, state)
        at = next((i for i in reversed(range(len(states))) if states[i][0].get("full")), None)
        if at is None:
            return None
        entry, state, _ = states[at]
        in_force = states[at - 1] if at else None
        self.chain = [h for _, earlier, own in states[:at] for h in (*earlier.get("also", ()), own)]
        head, content = self.open_full(entry, state, starts_afresh(state, in_force[1] if in_force else None))
        check_or_stop(all(earlier["id"] <= head["covers"] for earlier, _, _ in states[:at]), "gap")
        self.take_content(content, entry, "admin")
        if in_force:
            self.force(*in_force)
        self.teams_seen.update(head.get("teams") or {})
        for leave in entries:
            if leave["id"] <= head["covers"] and leave["kind"] == "leave":
                self.tolerate(self.step_leave, leave)
        self.was_in = self.is_in()
        self.position = head["covers"]
        return entry["id"], content

    def read_owners_states(self, entries):
        """[(entry, state, hash)] of a chart or contact list: each is named by the one after it, so the owner's signature on the last covers all."""
        own_id = chart_group_id(self.owner, self.chart) if self.kind == "chart" else contacts_group_id(self.owner)
        check_or_stop(own_id == self.group, "the group belongs to someone else")
        states = []
        for entry in entries:
            state = parse_object((entry.get("state") or {}).get("text"))
            before = states[-1] if states else None
            self.stop_at_later(entry, state, entry["by"] == self.owner)
            check_or_stop(is_group_state(state) and entry["by"] == self.owner
                          and (state["group"], state["kind"], state["chart"], state["owner"]) == (self.group, self.kind, self.chart, self.owner)
                          and state["prev"] == (before[2] if before else None) and state["gv"] > (before[1]["gv"] if before else 0),
                          "the states of the group do not follow one another")
            states.append((entry, state, sha256_hex(entry["state"]["text"])))
        check_or_stop(states and read_signed(STATE, entries[-1]["state"], self.owner), "a group state is not signed by the owner")
        return states

    def stop_at_later(self, entry, state, may_sign):
        if is_later(state, self.schema):
            check_or_stop(may_sign and read_signed(STATE, entry["state"], entry["by"]), "a group state is badly signed")
            raise Stopped("schema")

    def read_team_states(self, entries):
        later = next((i for i, e in enumerate(entries) if is_later(parse_object((e.get("state") or {}).get("text")), self.schema)), None)
        states = read_team_chain(entries[:later], self.group)
        if later is not None and states is not None:
            before = parse_object(states[-1]["text"]) if states else None
            self.stop_at_later(entries[later], parse_object(entries[later]["state"]["text"]), not before or direct_role(before, entries[later]["by"]) == "admin")
        check_or_stop(states, "a team state does not follow the one before it")
        check_or_stop(any(s["gv"] == self.start_at["gv"] and s["hash"] == self.start_at["hash"] for s in states),
                      "the team state this account started from is missing")
        self.states = states
        return [(entry, parse_object(entry["state"]["text"]), s["hash"]) for entry, s in zip(entries, states)]

    def force(self, entry, state, state_hash):
        self.signed, self.hash = {"text": entry["state"]["text"], "sig": entry["state"]["sig"], "by": entry["by"]}, state_hash
        self.chain += [h for h in (*state.get("also", ()), state_hash) if h not in self.chain]
        for team, listed in state["teams"].items():
            self.teams_seen[team] = max(self.teams_seen.get(team, 0), listed["gv"])

    def take_keys(self, entry, state):
        signer = entry["by"] if self.kind == "team" else self.owner
        message = read_signed(KEYS, entry["keys"], signer)
        if not is_key_message(message) or (message["group"], message["gv"], message["id"], message["n"]) != (
                self.group, state["gv"], state["key"]["id"], state["key"]["n"]):
            self.dropped.append("a key message does not match its state")
            return
        if self.wrapped_for["key"] != message["id"]:
            self.wrapped_for = {"key": message["id"], "teams": {}}
        for team, wrapped in message["teams"].items():
            self.wrapped_for["teams"][team] = wrapped["key"]
        if message["id"] in self.keys:
            return
        key = self.open_wrap(message, signer)
        if not key:
            return
        if group_key_id(self.group, key) != message["id"]:
            self.dropped.append("a key does not match its ID")
            return
        self.keys[message["id"]] = key
        for older in message.get("older", ()):
            try:
                older_key = unwrap_older_key(older["wrapped"], key, self.group)
            except Exception:
                continue
            if group_key_id(self.group, older_key) == older["id"]:
                self.keys.setdefault(older["id"], older_key)

    def open_wrap(self, message, signer):
        me = self.ident["nostrPublicKey"]
        try:
            if me in message["wrapped"]:
                return unwrap_from_signer(message["wrapped"][me], self.ident, signer, self.group)
            for team, wrapped in message["teams"].items():
                key = self.teams[team].keys.get(wrapped["key"]) if team in self.teams else None
                if key:
                    return unwrap_from_team(wrapped["wrapped"], key, self.group)
        except Exception:
            return None
        return None

    def open_entry(self, sealed, entry, state, kind):
        head = read_head(sealed, entry["by"])
        check(head and head.get("group") == self.group and head.get("chart") == self.chart, "an entry is badly signed or belongs elsewhere")
        schema = whole(head.get("schema"))
        check(schema is not None, "an entry has a bad head")
        check_or_stop(schema <= self.schema, "schema")
        check(head.get("type") == kind, "an entry is badly signed or belongs elsewhere")
        check(head.get("key") == state["key"]["id"], "an entry is under an old key")
        if kind == "pieces":
            self.check_writer(entry["by"], head.get("via"), state)
        key = self.keys.get(head["key"])
        check_or_stop(key, "key")
        try:
            content = open_sealed(sealed, key)
        except Exception:
            raise Dropped("an entry does not open")
        check(isinstance(content, dict) and content.get("chart") == self.chart and content.get("schema") == schema
              and all(isinstance(content.get(part), list) and all(isinstance(piece, list) for piece in content[part]) for part in ("pieces", "deleted"))
              and all(is_plain(piece[2]) for piece in content["pieces"] if len(piece) > 2), "an entry has bad content")

        latest = min(entry["at"], time.time() * 1000 + DAY_MS) + DAY_MS

        def is_ahead(piece):
            return len(piece) > 1 and isinstance(piece[1], list) and piece[1] != [] and is_number(piece[1][0]) and piece[1][0] > latest
        check(kind == "full" or not any(is_ahead(p) for p in [*content["pieces"], *content["deleted"]]), "an entry is ahead of its time")
        content = {**content, "pieces": [piece[:3] for piece in content["pieces"] if len(piece) > 2], "deleted": [piece[:2] for piece in content["deleted"] if len(piece) > 1]}
        if self.kind == "team":
            # Any admin of a team can post its full state, with which a name from the future could never be changed again.
            content = {**content, **{part: [p for p in content[part] if not is_ahead(p)] for part in ("pieces", "deleted")}}
        return head, self.migrate(content) if schema < self.schema else content

    def open_full(self, entry, state, afresh):
        """The full state of an owner entry. Nothing goes on without one that everyone starts afresh from."""
        sealed = entry.get("full")
        try:
            check_or_stop(not afresh or (sealed and sealed_hash(sealed) == state["full"]), "a full state is missing")
            head, content = self.open_entry(sealed, entry, state, "full")
        except (TypeError, ValueError, KeyError, AttributeError, Dropped) as problem:
            raise (Stopped if afresh else Dropped)(str(problem))
        covers = whole(head.get("covers"))
        check(covers is not None and 0 <= covers < entry["id"] and is_map(head.get("teams") or {}, lambda _, gv: whole(gv) is not None), "a full state has a bad head")
        self.full = {"key": head["key"], "covers": covers}
        return head, content

    def check_writer(self, author, via, state):
        role = direct_role(state, author, self.left)
        if role if self.kind == "team" else role in ("owner", "edit"):
            return
        team_id = via.get("team") if isinstance(via, dict) else None
        listed = state["teams"].get(team_id) if isinstance(team_id, str) else None
        check(listed and listed["role"] == "edit", "an entry is by someone who may not write")
        check(is_count(via.get("gv")) and via["gv"] >= self.teams_seen.get(team_id, 0), "an entry names an old team state")
        team = self.team_state(team_id, via, listed)
        check_or_stop(team, "team")
        check(not team["deleted"] and direct_role(team, author) and direct_role(team, state["owner"]), "an entry is by someone outside the team")
        self.teams_seen[team_id] = via["gv"]

    def take_content(self, content, entry, role=None):
        pieces, deleted = content["pieces"], content["deleted"]
        if (role or direct_role(self.state, entry["by"])) not in ("owner", "admin"):
            if self.kind == "team":
                # A member who isn't an admin may write only their own name.
                pieces, deleted = [p for p in pieces if p[0] == ["member", entry["by"]]], []
            else:
                pieces, deleted = ([p for p in part if not (isinstance(p[0], list) and is_name_piece(p[0]))] for part in (pieces, deleted))
        merge(self.content, pieces, deleted, ACCEPTS[self.kind])
        self.changed_at = max(self.changed_at, entry["at"])

    def step(self, entry, began_with):
        if entry["kind"] == "owner":
            self.step_owner(entry, began_with)
        elif entry["kind"] == "leave":
            self.step_leave(entry)
        else:
            check_or_stop(self.signed, "an entry comes before any state")
            _, content = self.open_entry(entry["entry"], entry, self.state, "pieces")
            self.take_content(content, entry)

    def step_owner(self, entry, began_with):
        state, state_hash = next(((s, h) for e, s, h in self.server_states if e is entry), (None, None))
        check_or_stop(state and state["prev"] == self.hash, "gap")
        afresh = starts_afresh(state, self.state)
        self.force(entry, state, state_hash)
        if began_with and began_with[0] == entry["id"]:
            content = began_with[1]
        elif afresh or entry.get("full"):
            _, content = self.open_full(entry, state, afresh)
        else:
            return
        if afresh:
            self.content = empty_content()
        self.take_content(content, entry, "admin")

    def step_leave(self, entry):
        leave = read_signed(LEAVE, entry["leave"], entry["by"])
        check(leave and leave.get("group") == self.group and leave.get("npub") == entry["by"] and whole(leave.get("gv")) is not None, "a leave is badly signed")
        self.left[entry["by"]] = max(self.left.get(entry["by"], 0), leave["gv"])

    def is_in(self):
        return bool(self.signed) and role_in(self.state, self.ident["nostrPublicKey"], self.left, self.teams) is not None

    def how_ended(self):
        """How this account lost the group, at the entry just applied, or None."""
        if self.is_in():
            return "deleted" if self.state["deleted"] else None
        if not self.was_in:
            return None
        return "left" if self.ident["nostrPublicKey"] in self.state["members"] else "removed"

    def role(self, npub, teams):
        state = self.state
        return role_in(state, npub, self.left, teams) if state and not state["deleted"] else None


def starts_afresh(state, before):
    """Whether everyone takes the chart anew from the full state that comes with a state."""
    return "full" in state and state["full"] != (before or {}).get("full")


# --------------------------------------------------------------------------- writing

class TeamProblem(Exception):
    """A listed team the owner can't work with has to come off the chart first, which is the app's job."""


class TooLarge(Exception):
    pass


class Change:
    """A change to a group state: `apply(state)` changes a copy in place and says whether anything had to change.

    `removes`: someone loses the right to read or write, so everyone starts afresh under a new key. `restarts`: it is only there for that."""

    def __init__(self, apply, adds=False, removes=False, restarts=False):
        self.apply, self.adds, self.removes, self.restarts = apply, adds, removes, restarts


def forget(state, who):
    state["members"].pop(who, None)
    state["teams"].pop(who, None)
    if who not in state["gone"]:
        state["gone"].append(who)


def sharing(people, teams, role):
    """List people and teams. Someone already listed keeps their role, or gets the higher one."""
    def apply(state):
        changed = False
        for who, listing, terms in [*((p, state["members"], {}) for p in people if p != state["owner"]),
                                    *((t, state["teams"], {"gv": 0, "hash": ""}) for t in teams)]:
            if who not in listing:
                listing[who] = {"role": role, "since": state["gv"], **terms}
                state["gone"] = [g for g in state["gone"] if g != who]
                changed = True
            elif listing[who]["role"] == "view" and role == "edit":
                listing[who]["role"] = role
                changed = True
        return changed
    return Change(apply, adds=True)


def removal(ids):
    def apply(state):
        present = [who for who in ids if who in state["members"] or who in state["teams"]]
        for who in present:
            forget(state, who)
        return bool(present)
    return Change(apply, removes=True)


def deletion():
    def apply(state):
        state["links"] = {}
        state["deleted"] = True
        return True
    return Change(apply)


def renewal(restarts=False):
    return Change(lambda state: True, restarts=restarts)


LISTS = ("members", "teams", "gone", "links", "deleted")


def taking(lists, removes):
    """A change to the lists `merge_states` gave."""
    def apply(state):
        state.update(copy.deepcopy({name: lists[name] for name in LISTS}))
        return True
    return Change(apply, removes=removes)


def merge_states(base, mine, theirs):
    """One state out of two that the owner's clients made without knowing of each other: whoever is out in either stays out.

    `base` is the last state both had, or None."""
    merged = {}
    for listing in ("members", "teams", "links"):
        kept = merged[listing] = {}
        for who in {**mine[listing], **theirs[listing]}:
            was, a, b = (base or {}).get(listing, {}).get(who), mine[listing].get(who), theirs[listing].get(who)
            if not a or not b:
                if not was:
                    kept[who] = a or b
                continue
            # With two roles, one state changed it: what it was decides whether that raised or lowered it.
            role = a["role"] if a["role"] == b["role"] else "edit" if was and was["role"] == "view" else "view"
            kept[who] = {**(a if a.get("since", 0) > b.get("since", 0) else b), "role": role}
    for who in (*mine["gone"], *theirs["gone"]):
        if who not in (base or {}).get("gone", ()):
            merged["members"].pop(who, None)
            merged["teams"].pop(who, None)
    everyone = dict.fromkeys(who for state in (mine, theirs) for who in (*state["gone"], *state["members"], *state["teams"]))
    merged["gone"] = [who for who in everyone if who not in merged["members"] and who not in merged["teams"]]
    merged["deleted"] = mine["deleted"] or theirs["deleted"]
    return merged


def without_leavers(state, left):
    state = copy.deepcopy(state)
    for who in [who for who in state["members"] if has_left(state, who, left)]:
        forget(state, who)
    return state


def first_state(group, kind, chart, owner, key_id):
    return {"group": group, "kind": kind, "chart": chart, "owner": owner, "members": {}, "teams": {}, "gone": [], "links": {},
            "key": {"n": 1, "id": key_id}, "gv": 1, "deleted": False, "prev": None}


def team_key_changed(group, teams):
    """Whether a listed team has a newer key than the one the chart's key is wrapped under."""
    state = group.state
    return any(group.wrapped_for["key"] != state["key"]["id"] or group.wrapped_for["teams"].get(t) != teams[t].state["key"]["id"]
               for t in state["teams"] if t in teams)


def owner_item(group, change, ident, teams, schema, new_key, *, with_full=False, partial=False, first=None, above=0, also=()):
    """The owner's change as one item to push, with the keys and the full state it needs, or None when it is already in place.

    `partial` says that nobody can start afresh from what is here. `first` is the state of a group that doesn't exist yet, whose key is
    `new_key`. `above` is a `gv` the new state has to exceed, and `also` the states it takes in that aren't in the server's stream."""
    before = None if first else group.state
    state = copy.deepcopy(first or before)
    if not first:
        state.update(gv=max(before["gv"], above) + 1, prev=group.chain[-1])
        state.pop("also", None)
    if not change.apply(state):
        return None, None
    if also:
        state["also"] = list(also)
    item = {"type": "owner"}
    keys = {}
    if not state["deleted"]:
        for team in state["teams"]:
            known = teams.get(team)
            if (not known or known.stopped or known.state["deleted"] or not direct_role(known.state, state["owner"], known.left)
                    or known.state["key"]["id"] not in known.keys):
                raise TeamProblem(team)
            state["teams"][team].update(gv=known.states[-1]["gv"], hash=known.states[-1]["hash"])
        stayed = [t for t in (before or {}).get("teams", {}) if t in state["teams"]]
        outdated = any(group.wrapped_for["key"] != before["key"]["id"] or group.wrapped_for["teams"].get(t) != teams[t].state["key"]["id"] for t in stayed)
        key = None if first else group.keys.get(before["key"]["id"])
        fresh = bool(first) or change.removes or outdated or not key
        if fresh:
            key = new_key
            if not first:
                state["key"] = {"n": before["key"]["n"] + 1, "id": group_key_id(group.group, key)}
        keys[state["key"]["id"]] = key

        def is_new(who, listed):
            known = before and (before["members"].get(who) or before["teams"].get(who))
            return fresh or not known or known["since"] != listed["since"]
        message = {"group": group.group, "gv": state["gv"], "n": state["key"]["n"], "id": state["key"]["id"], "wrapped": {}, "teams": {}}
        for who in [*(m for m, listed in state["members"].items() if is_new(m, listed)), *([state["owner"]] if fresh else [])]:
            message["wrapped"][who] = wrap_for_member(key, ident, who, group.group)
        for team, listed in state["teams"].items():
            if is_new(team, listed):
                team_key = teams[team].state["key"]["id"]
                message["teams"][team] = {"key": team_key, "wrapped": wrap_for_team(key, teams[team].keys[team_key], group.group)}
        if message["wrapped"] or message["teams"]:
            item["keys"] = sign_value(KEYS, message, ident)
        # Under a new key everyone starts afresh from one full state, which the state names.
        if fresh:
            state.pop("full", None)
        afresh = group.kind == "chart" and "full" not in state and not partial
        needed = first or with_full or (change.adds and group.full["key"] != state["key"]["id"])
        if needed or afresh:
            head = {"type": "full", "group": group.group, "chart": group.chart, "key": state["key"]["id"], "schema": schema,
                    "covers": group.position, "teams": group.teams_seen}
            content = {"chart": group.chart, "schema": schema, **full_state(group.content)}
            # Fields this version doesn't know make way when the chart is too large with them.
            sealed = (seal_full(head, content, key, ident)
                      or seal_full(head, {**content, "pieces": [piece for piece in content["pieces"] if is_known_piece(piece[0])]}, key, ident))
            if sealed:
                item["full"] = sealed
            elif needed:
                raise TooLarge()
            if sealed and afresh:
                state["full"] = sealed_hash(sealed)
        if change.restarts and "full" not in item:
            return None, None
    item["state"] = sign_value(STATE, state, ident)
    return item, keys


def seal_full(head, content, key_hex, ident):
    """None when it is too large to send, or for others to open."""
    text = json.dumps(content, separators=(",", ":"), allow_nan=False)
    if len(text) > MAX_UNPACKED_BYTES:
        return None
    sealed = seal(head, text, key_hex, ident)
    return sealed if len(sealed["data"]) * 3 // 4 <= MAX_ENTRY_BYTES else None


def is_message(piece):
    note = piece[2]
    return piece[0][0] == "note" and isinstance(note, dict) and re.fullmatch("[0-9a-f]{64}", str(note.get("author"))) is not None


def pieces_items(group, written, ident, teams, schema):
    """What was written, as {key text: (version, value)}, sealed into as many entries as it needs."""
    state, me = group.state, ident["nostrPublicKey"]
    head = {"type": "pieces", "group": group.group, "chart": group.chart, "key": state["key"]["id"], "schema": schema}
    if group.kind == "chart" and direct_role(state, me, group.left) not in ("owner", "edit"):
        team = next(t for t in teams_giving_access(state, me, teams) if state["teams"][t]["role"] == "edit")
        head["via"] = {"team": team, "gv": teams[team].states[-1]["gv"], "hash": teams[team].states[-1]["hash"]}
    items, size = [], float("inf")
    # A row's values are dropped where their series doesn't exist yet, so series go first.
    for text, (version, value) in sorted(written.items(), key=lambda w: not w[0].startswith('["series",')):
        if size > MAX_PIECES_JSON:
            items.append({"pieces": [], "deleted": []})
            size = 0
        if value is DELETED:
            items[-1]["deleted"].append([json.loads(text), version])
        else:
            items[-1]["pieces"].append([json.loads(text), version if version[0] else 0, value])
        size += len(text) + len(json.dumps(value)) + 40 if value is not DELETED else len(text) + 40
    key = group.keys[state["key"]["id"]]
    return [{"type": "pieces", "entry": seal(head, {"chart": group.chart, "schema": schema, **content}, key, ident),
             **({"urgent": True} if any(map(is_message, content["pieces"])) else {})} for content in items]


def accepted_at(text):
    """When an accept was signed, 0 for none: of two, the later one counts."""
    return whole((parse_object(text) or {}).get("at")) or 0


def accept_item(group, ident):
    me = ident["nostrPublicKey"]
    since = group.state["members"][me]["since"]
    at = max(int(time.time() * 1000), accepted_at(group.accept) + 1)
    about = ({"since": since, "gv": group.start_at["gv"], "hash": group.start_at["hash"]} if group.kind == "team" else
             {"chart": group.chart, "owner": group.owner, "since": since,
              "name": encrypt_name_for(clean_name(ident["displayName"]), ident, group.owner, group.group)})
    return {"type": "accept", "accept": sign_value(ACCEPT, {"group": group.group, "npub": me, **about, "at": at}, ident)}


def leave_item(group, ident, gv):
    return {"type": "leave", "leave": sign_value(LEAVE, {"group": group, "npub": ident["nostrPublicKey"], "gv": gv}, ident)}


def join_request(group, link, target, ident):
    """The body of a request to be let in through a link."""
    name = clean_name(ident["displayName"])
    sealed = (encrypt_name_for(name, ident, target["owner"], group) if target["kind"] == "chart" else encrypt_name_for_team(name, target["secret"], group))
    request = sign_value(JOIN, {"group": group, "link": link, "npub": ident["nostrPublicKey"], "name": sealed}, ident)
    return {"request": request, "proof": join_proof(target["secret"], request["text"])}


def read_contact_request(listed, ident):
    """{by, byName, at} of someone who added this account as a contact, or None when they didn't sign it for this account."""
    me, by = ident["nostrPublicKey"], listed.get("npub")
    if not matches(by, r"[0-9a-f]{64}") or by == me:
        return None
    request = read_signed(CONTACT, listed, by) or {}
    if (request.get("npub"), request.get("to")) != (by, me) or not whole(request.get("at")):
        return None
    try:
        name = decrypt_name_from(request["name"], ident, by, contacts_group_id(me))
    except Exception:
        name = ""
    return {"by": by, "byName": clean_name(name), "at": request["at"]}


def team_name(group):
    return (group.content["pieces"].get(key_text("team")) or {}).get("name") or "a team"
