#!/usr/bin/env python3
"""Standard Change Chart (SCC) sync client for agents.

Every command acts as the one account (sub-identity) stored in the identity file; private keys are never printed.
sccsync.py talks to the server, sccgroups.py and sccpieces.py hold the protocol, sccmath.py fits and aggregates.

Usage: scc.py <command> --help
"""

import argparse
import calendar
import collections
import csv
import functools
import itertools
import json
import math
import os
import re
import shutil
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid as uuidlib

from scccrypto import (
    MISSING_PACKAGES, b64d, b64e, gcm_decrypt, hkdf, missing_packages_message, nostr_public_key, npub_of, public_key_of, serialization, sha256_hex, sign_p1363, sign_schnorr
)
from sccgroups import read_link_fragment, removal, sharing, team_name
from sccpieces import LINE_COLLECTIONS, MAX_COUNT_SERIES, TYPE_OF_FIELD, count_series_ids, fits_field, is_count_series_id
from sccprotocol7 import migration_message, own_keys
from sccsync import Account, SyncError
import sccmath

SCHEMA_VERSION = 34
TREND_LABEL_POSITIONS = ("start", "middle", "end")
TC2_VERSION = "8"
MAX_CREDIT_LENGTH = 160
SKIP = "__SKIP__"

EXIT_NO_IDENTITY = 3
EXIT_INVALID = 5

CHART_TYPES = {
    "Daily": {"capacity": 280, "snapTo": 14},
    "Weekly": {"capacity": 200, "snapTo": 10},
    "Monthly": {"capacity": 240, "snapTo": 12},
    "Yearly": {"capacity": 200, "snapTo": 10},
}

Y_DECADES_LIMITS = (-3, 6)
CELERATION_ZOOMS = (1, 2, 3, 6)

MISC_COLORS = ["#FFA500", "#FF0000", "#00AA00", "#0000FF", "#FF00FF",
               "#00CCCC", "#800080", "#008080", "#FFD700", "#8B4513"]
MISC_SYMBOLS = ["square", "triangle-up", "diamond", "star", "cross",
                "triangle-down", "pentagon", "hexagon", "octagon", "hexagon2"]
HIGHLIGHT_STYLES = {
    "corrects": {"color": "#22c55e", "shape": "circle", "sizeMultiplier": 1.0},
    "errors": {"color": "#ef4444", "shape": "circle", "sizeMultiplier": 1.0},
    "misc": {"color": "#f97316", "shape": "square", "sizeMultiplier": 1.3},
}
TREND_COLORS = {"corrects": "green", "errors": "red", "timing": "orange"}

REQUIRED_KEYS = [
    "id", "chartKey", "shared", "lastModified", "publicKey", "ownerName",
    "acceptingEdits", "_schemaVersion", "series", "chartType",
    "minuteChart", "chartName", "tags", "hasTimestamps", "siloMode",
    "siloWidthUnits", "Silos", "binDay", "chartCapacity", "chartWindow", "yDecades", "celerationZoom",
    "containerHeight", "legend", "LineCuts", "PhaseLines", "AimLines",
    "CelLines", "fitDefaults", "TextNotes", "lineVisibility",
    "seriesVisibility", "fanVisible", "fanOffset", "placeZerosBelowFloor",
    "lineStyles", "traceStyles", "credits", "creditColor", "chartUrl", "notes",
]

AGENT_MANAGED_KEYS = {"id", "chartKey", "lastModified", "publicKey", "ownerName", "memberNames", "teamNames", "collaborators",
                      "shared", "acceptingEdits", "_createdAt", "_pulled"}
MAX_LABEL_LENGTH = 50


QUIET = False
JSON_RESULT = None
HTTP_CODES = {401: "unauthorized", 413: "too_large", 426: "outdated_client", 429: "rate_limited"}


def start_json():
    global JSON_RESULT
    JSON_RESULT = {"messages": [], "warnings": []}


def print_json(ok, **fields):
    print(json.dumps({"ok": ok, **fields, **{k: v for k, v in JSON_RESULT.items() if v or k not in ("messages", "warnings")}}))


def die(msg, exit_code=1, code="failed", **details):
    """Stop with `msg`. With --json, `code` names the kind of failure; the codes are listed in SKILL.md."""
    if JSON_RESULT is None:
        print(f"error: {msg}", file=sys.stderr)
    else:
        print_json(False, error={"code": code, "message": str(msg), **details})
    sys.exit(exit_code)


def http_code(status):
    return HTTP_CODES.get(status) or ("server_error" if status >= 500 else "failed")


def info(msg):
    if JSON_RESULT is not None:
        JSON_RESULT["messages"].append(msg)
    elif not QUIET:
        print(msg)


def warn(msg):
    if JSON_RESULT is not None:
        JSON_RESULT["warnings"].append(msg)
    else:
        info(f"warning: {msg}")


def answer(text, **fields):
    """What a command has to tell: `text`, or with --json the `fields`, or the text as a message when there are none."""
    if JSON_RESULT is None:
        print(text)
    elif fields:
        JSON_RESULT.update(fields)
    else:
        JSON_RESULT["messages"].append(text)


def add_result(**fields):
    if JSON_RESULT is not None:
        JSON_RESULT.update(fields)


def account_warning(text):
    if JSON_RESULT is None:
        print(text, file=sys.stderr)
    else:
        JSON_RESULT["warnings"].append(text.removeprefix("warning: "))


def shown(text):
    """What someone else may have written, on one line and without anything a terminal acts on."""
    return " ".join("".join(c if c.isprintable() else " " for c in str(text or "")).split())


# --------------------------------------------------------------------------- identity

def hermes_home():
    return os.environ.get("HERMES_HOME") or os.path.join(os.path.expanduser("~"), ".hermes")


def identity_path():
    return os.environ.get("SCC_IDENTITY_FILE") or os.path.join(hermes_home(), "scc", "identity.json")


def cache_path():
    return os.path.join(os.path.dirname(identity_path()), "cache")


def public_b64_from_private(private_b64):
    private_key = serialization.load_der_private_key(b64d(private_b64), password=None)
    spki = private_key.public_key().public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
    return b64e(spki)


def user_id_for(public_key):
    return sha256_hex(public_key)


SECP256K1_ORDER = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
NOSTR_DERIVATION_INFO = b"scc-nostr-key-v1"


def derive_nostr_private_key(signing_private_b64):
    """The Nostr private key of an identity made before SCC used Nostr keys, from its P-256 signing key."""
    private_key = serialization.load_der_private_key(b64d(signing_private_b64), password=None)
    scalar = private_key.private_numbers().private_value.to_bytes(32, "big")
    attempt = 0
    while True:
        info = NOSTR_DERIVATION_INFO + (f":{attempt}".encode("ascii") if attempt else b"")
        key = hkdf(scalar, b"", info)
        if 0 < int.from_bytes(key, "big") < SECP256K1_ORDER:
            return key.hex()
        attempt += 1


def identity_keys(source):
    """Key fields from a payload or CSV that carries a Nostr key, or an older one with only P-256 keys."""
    nostr_private = source.get("nostrPrivateKey")
    legacy = source.get("legacyKeys") or {}
    if nostr_private:
        migrated = source.get("serverMigrated") in (True, "true") or not legacy.get("signingPrivateKey")
    elif source.get("signingPrivateKey"):
        nostr_private = derive_nostr_private_key(source["signingPrivateKey"])
        legacy = {"signingPrivateKey": source["signingPrivateKey"], "ecdhPrivateKey": source.get("ecdhPrivateKey")}
        migrated = False
    else:
        die("this identity carries no private key")
    keys = {"nostrPrivateKey": nostr_private, "nostrPublicKey": nostr_public_key(nostr_private),
            "legacyKeys": None, "serverMigrated": True}
    if legacy:
        signing_private, ecdh_private = legacy.get("signingPrivateKey"), legacy.get("ecdhPrivateKey")
        keys["legacyKeys"] = {
            "signingPublicKey": public_b64_from_private(signing_private) if signing_private else legacy.get("signingPublicKey"),
            "ecdhPrivateKey": ecdh_private,
            "ecdhPublicKey": public_b64_from_private(ecdh_private) if ecdh_private else None,
        }
        if signing_private and not migrated:
            keys["legacyKeys"]["signingPrivateKey"] = signing_private
        keys["serverMigrated"] = migrated
    return keys


def build_identity(server_url, display_name, source):
    keys = identity_keys(source)
    return {"serverUrl": server_url.rstrip("/"), "userId": user_id_for(keys["nostrPublicKey"]),
            "displayName": display_name or "Agent", **keys}


def csv_source(row):
    """The identity CSV from exportIdentityCSV(): the current columns, or the older P-256 ones."""
    if row.get("nostrPrivateKey"):
        legacy = {"signingPublicKey": row.get("legacySigningPublicKeyB64") or None,
                  "signingPrivateKey": row.get("legacySigningPrivateKeyB64") or None,
                  "ecdhPrivateKey": row.get("legacyEcdhPrivateKeyB64") or None}
        return {"nostrPrivateKey": row["nostrPrivateKey"], "serverMigrated": row.get("serverMigrated"),
                "legacyKeys": legacy if any(legacy.values()) else None}
    return {"signingPrivateKey": row.get("signingPrivateKeyB64"), "ecdhPrivateKey": row.get("ecdhPrivateKeyB64")}


def migrate_on_server(ident):
    """Have the server move the identity's old P-256 key to its Nostr key. Safe to repeat."""
    if ident["serverMigrated"]:
        return
    legacy = ident["legacyKeys"]
    message = migration_message(legacy["signingPublicKey"], ident["nostrPublicKey"])
    status, body = http(ident["serverUrl"], "POST", "/api/identity/migrate", {
        "old_key": legacy["signingPublicKey"],
        "nostr_key": ident["nostrPublicKey"],
        "old_sig": sign_p1363(message, legacy["signingPrivateKey"]),
        "nostr_sig": sign_schnorr(message, ident),
    })
    if status != 200 or (body or {}).get("migrated_to") != ident["nostrPublicKey"]:
        die(f"the server refused to migrate this identity to its Nostr key ({status}): {(body or {}).get('error', body)}")
    legacy.pop("signingPrivateKey", None)
    ident["serverMigrated"] = True


def load_identity():
    path = identity_path()
    if not os.path.exists(path):
        die(f"no SCC identity at {path}. Ask the user for a sub-identity "
            f"(see scc-charts references/setup-and-sharing.md).", EXIT_NO_IDENTITY, code="no_identity")
    with open(path) as f:
        stored = json.load(f)
    if "nostrPrivateKey" in stored and user_id_for(nostr_public_key(stored["nostrPrivateKey"])) != stored["userId"]:
        die(f"identity file {path} is inconsistent: userId does not match nostrPrivateKey")
    ident = build_identity(stored["serverUrl"], stored.get("displayName"), stored)
    migrate_on_server(ident)
    return ident


def saved_public_key():
    """Whose identity file is here, or None when there is none or it can't be read."""
    try:
        with open(identity_path()) as f:
            return identity_keys(json.load(f))["nostrPublicKey"]
    except (OSError, ValueError):
        return None


def save_identity(ident, force):
    path = identity_path()
    if os.path.exists(path) and not force:
        die(f"{path} already exists; pass --force to replace it (the old keys are lost unless backed up)")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(ident, f, indent=1)
    return path


# --------------------------------------------------------------------------- http

@functools.lru_cache(maxsize=None)
def api_server(server):
    """The address of the server's API, which its /api/agent-info names when it is another one."""
    try:
        with urllib.request.urlopen(f"{server}/api/agent-info", timeout=60) as resp:
            base = (json.loads(resp.read()).get("connection") or {}).get("baseUrl", "/")
    except (urllib.error.HTTPError, ValueError):
        return server
    except urllib.error.URLError as e:
        die(f"cannot reach {server}: {e.reason}", code="unreachable")
    return urllib.parse.urljoin(server, base).rstrip("/")


def http(ident_or_server, method, path, body=None):
    server = ident_or_server["serverUrl"] if isinstance(ident_or_server, dict) else ident_or_server
    server = api_server(server)
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(server + path, data=data, method=method)
    req.add_header("X-TC2-Version", TC2_VERSION)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    if isinstance(ident_or_server, dict):
        timestamp = str(int(time.time()))
        body_hash = sha256_hex(data or b"")
        message = f"{method}\n{path}\n{timestamp}\n{body_hash}".encode("utf-8")
        req.add_header("X-Timestamp", timestamp)
        req.add_header("X-Signature", sign_schnorr(message, ident_or_server))
        req.add_header("X-TC2-Sub-Key", "1")
        req.add_header("X-TC2-Key", ident_or_server["nostrPublicKey"])
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            raw = resp.read()
            return resp.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            payload = json.loads(raw)
        except ValueError:
            payload = {"error": raw.decode("utf-8", "replace")[:300]}
        return e.code, payload
    except urllib.error.URLError as e:
        die(f"cannot reach {server}: {e.reason}", code="unreachable")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def link_server(parsed):
    """The server a link belongs to: links on a link host redirect to it, without their #part."""
    origin = f"{parsed.scheme}://{parsed.netloc}"
    target = origin + parsed.path + (f"?{parsed.query}" if parsed.query else "")
    try:
        urllib.request.build_opener(_NoRedirect).open(urllib.request.Request(target, method="HEAD"), timeout=30).close()
    except urllib.error.HTTPError as e:
        location = e.headers.get("Location") if 300 <= e.code < 400 else None
        if location:
            moved = urllib.parse.urlparse(urllib.parse.urljoin(target, location))
            return f"{moved.scheme}://{moved.netloc}"
    except urllib.error.URLError as e:
        die(f"cannot reach {parsed.netloc}: {e.reason}", code="unreachable")
    return origin


def api(ident, method, path, body=None):
    status, payload = http(ident, method, path, body)
    if path == "/api/sync/verify-fail":
        return {}
    if status != 200:
        die(f"{method} {path} returned {status}: {(payload or {}).get('error', payload)}", code=http_code(status))
    return payload


# --------------------------------------------------------------------------- charts

def default_y_decades(minute):
    return list(sccmath.Y_DECADES_MINUTE if minute else sccmath.Y_DECADES_COUNT)


def expand_series(chart):
    """Port of compactJson.js expandChart(): the server stores constant arrays as one value."""
    series = chart.get("series")
    if not series:
        return
    n = len(series.get("xValues") or [])
    legacy = (chart.get("_schemaVersion") or 0) < 24
    keys = {"siloIds", "timing", *(k for k in series if is_count_series_id(k))}
    if legacy:
        keys |= {"corrects", "errors"}
    for key in keys:
        if key not in series:
            series[key] = [0 if key == "siloIds" else None] * n
        elif not isinstance(series[key], list):
            series[key] = [series[key]] * n
    if legacy:
        for key, values in (series.get("misc") or {}).items():
            if not isinstance(values, list):
                series["misc"][key] = [values] * n


def upgrade_chart(chart):
    """Use only the reviewed upstream JavaScript migration implementation."""
    from migration_runner import migrate
    migrate(chart)


def prepare_chart(chart):
    expand_series(chart)
    upgrade_chart(chart)


def upgrade_pieces(content):
    from migration_runner import migrate_pieces
    return migrate_pieces(content)


def is_owner(chart, ident):
    return not chart.get("publicKey") or chart["publicKey"] in own_keys(ident)


def role_of(chart, ident):
    if is_owner(chart, ident):
        return "owner"
    return "editor" if chart.get("acceptingEdits") else "view-only"


ACCOUNT = None


def open_account(ident):
    """The identity's charts, teams and invites as the server has them now."""
    global ACCOUNT
    ACCOUNT = Account(ident, cache_path(), SCHEMA_VERSION,
                      lambda method, path, body: api(ident, method, path, body), prepare_chart, upgrade_pieces,
                      account_warning)
    try:
        return ACCOUNT.refresh()
    except SyncError as e:
        die(str(e), code=e.code)


def fetch_all(ident):
    """Return [(uuid, chart, its group, last changed)] for every chart the identity can open.

    A chart without a group is still on the old protocol: it can be read, and ACCOUNT.waiting_for_owner says why it can't be changed."""
    account = open_account(ident)
    charts = []
    for chart_uuid, group in account.charts.items():
        chart = account.document(group)
        charts.append((chart_uuid, chart, group, chart["lastModified"]))
    for chart_uuid, (chart, _) in account.waiting_for_owner.items():
        chart["series"].pop("ids", None)
        chart["acceptingEdits"] = False
        charts.append((chart_uuid, chart, None, chart.get("lastModified") or 0))
    return charts


def fresh_download(ident, chart_uuid):
    """Download one chart again, whatever is in the cache. Returns (chart, its group)."""
    account = open_account(ident)
    group = account.charts.get(chart_uuid)
    group = group and account.read_again(group)
    if not group:
        die(f"chart {chart_uuid} is not on the server for this identity", code="chart_gone")
    return account.document(group), group


def name_of(chart):
    return str(chart.get("chartName") or "")


def resolve(charts, target):
    exact = [c for c in charts if c[0] == target]
    if exact:
        return exact[0]
    named = [c for c in charts if name_of(c[1]).strip().lower() == target.strip().lower()]
    if len(named) == 1:
        return named[0]
    if len(named) > 1:
        choices = "; ".join(f"{c[0]} = last modified {time.strftime('%Y-%m-%d %H:%M', time.gmtime(c[3]))}, "
                            f"{len(c[1]['series'].get('xValues') or [])} points" for c in named)
        die(f"{len(named)} charts are named {target!r}. Ask the user which one (describe them by date and "
            f"size, not id), then pass the id as the target: {choices}", code="ambiguous_chart")
    partial = [name_of(c[1]) for c in charts if target.lower() in name_of(c[1]).lower()]
    hint = f" Similar: {partial}" if partial else ""
    die(f"no chart named {target!r} is reachable by this identity.{hint}", code="chart_not_found")


def write_json(path, obj):
    with open(path, "w") as f:
        json.dump(obj, f, indent=1)


# --------------------------------------------------------------------------- validation

def series_targets(chart):
    series = chart.get("series", {})
    styles = chart.get("traceStyles", {})
    for key in [*count_series_ids(chart), "timing"]:
        yield key, series.get(key), (styles.get(key) or {})


def y_ceiling(chart):
    return 10 ** sccmath.y_decades(chart)[1]


def real_points(values):
    return [(i, v) for i, v in enumerate(values or []) if v is not None and v != SKIP]


def wrong_types(chart):
    """What is of a type that no client takes in, so that it would be left out without a word."""
    names = {str: "text", float: "a number", list: "a list", dict: "an object"}
    wrong = [f"{field} must be {names[kind]}" for field, kind in TYPE_OF_FIELD.items() if not fits_field(field, chart.get(field))]
    for field in ("series", "traceStyles", "lineStyles", *LINE_COLLECTIONS):
        if not isinstance(chart.get(field) or {}, dict):
            wrong.append(f"{field} must be an object")
        elif field in ("traceStyles", *LINE_COLLECTIONS):
            wrong += [f"{field}.{key} must be an object" for key, entry in (chart.get(field) or {}).items() if not isinstance(entry, dict)]
    return wrong


def validate(chart, native, baseline=None):
    """Return (errors, warnings). `baseline` is the current server copy when updating."""
    errors, warnings = wrong_types(chart), []
    if errors:
        return errors, warnings

    keyset = set(chart)
    if baseline is not None:
        dropped = sorted(set(baseline) - keyset - AGENT_MANAGED_KEYS)
        if dropped:
            errors.append(f"top-level keys present on the server copy were dropped: {dropped}")
    elif chart.get("_schemaVersion") == SCHEMA_VERSION:
        missing = [k for k in REQUIRED_KEYS if k not in keyset]
        if missing:
            errors.append(f"missing top-level keys for schema v{SCHEMA_VERSION}: {missing}")
    version = chart.get("_schemaVersion")
    if not isinstance(version, int) or version > SCHEMA_VERSION:
        errors.append(f"_schemaVersion must be an int <= {SCHEMA_VERSION}")
    elif version < SCHEMA_VERSION:
        errors.append(f"the file is at schema v{version}; pull the chart again and redo your change in the new file")

    if chart.get("chartType") not in CHART_TYPES:
        errors.append(f"chartType must be one of {sorted(CHART_TYPES)}")

    decades = chart.get("yDecades")
    lo, hi = Y_DECADES_LIMITS
    if not (isinstance(decades, list) and len(decades) == 2 and all(isinstance(d, int) for d in decades)
            and lo <= decades[0] < decades[1] <= hi):
        errors.append(f"yDecades must be [min, max] integer exponents with {lo} <= min < max <= {hi}")
    zoom = chart.get("celerationZoom", 1)
    if type(zoom) is not int or zoom not in CELERATION_ZOOMS:
        errors.append(f"celerationZoom must be one of {list(CELERATION_ZOOMS)}")

    series = chart.get("series") or {}
    x_values = series.get("xValues") or []
    n = len(x_values)
    for container in ("series", "traceStyles"):
        if "misc" in (chart.get(container) or {}):
            errors.append(f"{container}.misc is the pre-v24 layout; series are direct keys of {container}")
    if "misc" in ((chart.get("lineStyles") or {}).get("trend") or {}):
        errors.append("lineStyles.trend.misc is the pre-v24 layout; series are direct keys of lineStyles.trend")
    if "ids" in series:
        errors.append("series.ids is written by SCC itself; leave it out of the file")
    for key in ("siloIds", "timing"):
        arr = series.get(key)
        if isinstance(arr, list) and len(arr) != n:
            errors.append(f"series.{key} has {len(arr)} entries, xValues has {n}")
    ids = count_series_ids(chart)
    if len(ids) > MAX_COUNT_SERIES:
        errors.append(f"{len(ids)} series; the app supports at most {MAX_COUNT_SERIES}")
    for key in ids:
        if len(series[key]) != n:
            errors.append(f"series.{key} has {len(series[key])} entries, xValues has {n}")
        if not (chart.get("traceStyles") or {}).get(key):
            errors.append(f"series.{key} has no traceStyles.{key} entry, so it will not render")
    if not chart.get("hasTimestamps", True) and n and not (((baseline or {}).get("series") or {}).get("xValues")):
        errors.append("hasTimestamps must be true now that the chart has rows, or the app doesn't show them")
    if chart.get("hasTimestamps", True):
        bad = [x for x in x_values if not isinstance(x, (int, float)) or x > 4102444800]
        if bad:
            errors.append(f"xValues must be Unix seconds (not milliseconds); bad values e.g. {bad[:3]}")

    for key, values, styles in series_targets(chart):
        if not isinstance(values, list):
            continue
        points = real_points(values)
        nonnum = [v for _, v in points if not isinstance(v, (int, float)) or isinstance(v, bool)]
        if nonnum:
            errors.append(f"{key} has non-numeric values (use null or {SKIP!r} for gaps): {nonnum[:3]}")
            continue
        negatives = [v for _, v in points if v < 0]
        if negatives:
            errors.append(f"{key} has negative values {negatives[:3]}; the ratio axis cannot show them")
        if key != "timing" and points and not chart.get("minuteChart"):
            peak = max(v for _, v in points)
            positives = [v for _, v in points if v > 0]
            ceiling = y_ceiling(chart)
            if peak > ceiling:
                fix = "rescale the unit" if ceiling >= 10 ** Y_DECADES_LIMITS[1] else "raise yDecades or rescale the unit"
                errors.append(f"{key} peaks at {peak:g}, above the axis ceiling {ceiling:g}; {fix}")
            elif peak > ceiling / 3:
                warnings.append(f"{key} peaks at {peak:g}, close to the axis ceiling {ceiling:g}")
            floor = sccmath.visible_floor(chart)
            below = [v for v in positives if v < floor]
            if below:
                fix = "rescale the unit" if floor <= 10 ** Y_DECADES_LIMITS[0] else "lower yDecades or rescale the unit"
                warnings.append(f"{key} has {len(below)} value(s) below the axis floor {floor:g} (min {min(below):g}); "
                                f"they draw as below-floor markers, not at their value. If they matter, {fix}")

        style = styles.get("0") or {}
        if native is not None and style.get("onXAgg") == "raw" and points and chart.get("hasTimestamps", True):
            if key not in native:
                errors.append(f"{key} has onXAgg='raw' and {len(points)} points: pass --native {key}=<days> "
                              f"stating the source's real cadence")
            elif len(points) >= 3:
                dates = sorted(x_values[i] for i, _ in points)
                gaps = [b - a for a, b in zip(dates, dates[1:])]
                median_gap = statistics.median(gaps) / 86400
                if median_gap > native[key] * 2:
                    errors.append(f"{key}: median gap between points is {median_gap:.1f}d, more than 2x the "
                                  f"declared native cadence of {native[key]}d. Push the source's real "
                                  f"points and let onXAgg aggregate; don't pre-aggregate.")

    if chart.get("minuteChart"):
        base_series = (baseline or {}).get("series") or {}
        unchanged = set(zip(base_series.get("xValues") or [], base_series.get("timing") or []))
        untimed = [fmt_date(x) if isinstance(x, (int, float)) else repr(x) for x, t in zip(x_values, series.get("timing") or [None] * n)
                   if (x, t) not in unchanged
                   and not (isinstance(t, (int, float)) and not isinstance(t, bool) and t > 0)]
        if untimed:
            errors.append(f"{len(untimed)} row(s) have no timing above 0 ({', '.join(untimed[:5])}). On a minute "
                          f"chart every row's series.timing is its observation length in minutes, more than 0")

    credits = chart.get("credits") or {}
    for line in ("0", "1"):
        text = credits.get(line) or ""
        if len(text) > MAX_CREDIT_LENGTH:
            errors.append(f"credits[{line}] is {len(text)} chars; the hard cap is {MAX_CREDIT_LENGTH}")
        if "https://" in text or "http://" in text:
            warnings.append(f"credits[{line}] contains a URL scheme; drop 'https://' to save space")

    chart_type = chart.get("chartType")
    if chart_type in CHART_TYPES:
        cfg = CHART_TYPES[chart_type]
        if chart.get("chartWindow", 0) > chart.get("chartCapacity", 0):
            errors.append("chartWindow exceeds chartCapacity")
        if baseline is None:
            if chart.get("chartCapacity") != cfg["capacity"]:
                warnings.append(f"chartCapacity {chart.get('chartCapacity')} differs from the {chart_type} "
                                f"default {cfg['capacity']}")
            if chart.get("chartWindow") != cfg["capacity"] // 2:
                warnings.append(f"chartWindow should default to capacity/2 ({cfg['capacity'] // 2})")

    for collection, fields in (("PhaseLines", ("verticalLineDate", "horizontalEndDate")),
                               ("AimLines", ("date1", "date2")), ("CelLines", ("date1", "date2"))):
        # The app may date a line by a full timestamp; only lines this edit wrote are held to dates.
        untouched = (baseline or {}).get(collection) or {}
        lines = {line_id: entry for line_id, entry in (chart.get(collection) or {}).items() if untouched.get(line_id) != entry}
        for line_id, entry in lines.items():
            if str(entry.get("id")) != str(line_id):
                errors.append(f"{collection}[{line_id}].id must equal its key")
            for field in fields:
                value = entry.get(field)
                if not (isinstance(value, str) and len(value) == 10 and value[4] == "-" and value[7] == "-"):
                    errors.append(f"{collection}[{line_id}].{field} must be a 'YYYY-MM-DD' string")
        if collection == "CelLines":
            for line_id, entry in lines.items():
                position = (entry.get("style") or {}).get("labelPosition", "middle")
                if position not in TREND_LABEL_POSITIONS:
                    errors.append(f"CelLines[{line_id}].style.labelPosition must be one of {list(TREND_LABEL_POSITIONS)}")
                if entry.get("bounceEnvelope") == "None":
                    stray = [f for f in ("bounceUpperOffset", "bounceLowerOffset", "bounceUpperY1",
                                         "bounceUpperY2", "bounceLowerY1", "bounceLowerY2")
                             if entry.get(f) is not None]
                    if stray:
                        errors.append(f"CelLines[{line_id}] has bounceEnvelope 'None' but sets {stray}")

    return errors, warnings


def parse_pairs(pairs, option):
    result = {}
    for pair in pairs or []:
        key, sep, value = pair.partition("=")
        if not sep:
            die(f"{option} expects SERIES=VALUE, got {pair!r}")
        result[key.strip()] = value.strip()
    return result


def parse_native(pairs, chart=None):
    native = {}
    for key, days in parse_pairs(pairs, "--native").items():
        try:
            native[series_key(chart, key) if chart else key] = float(days)
        except ValueError:
            die(f"--native expects SERIES=days, got {key}={days}")
    return native


def series_key(chart, name):
    """Map a series key (misc1) or legend name to its key; die if it matches nothing."""
    lookup = {}
    for key in [*count_series_ids(chart), "timing"]:
        lookup[key.lower()] = key
        lookup[series_label(chart, key).lower()] = key
    key = lookup.get(name.strip().lower())
    if not key:
        die(f"{name!r} matches no series on {chart.get('chartName')!r}; use its key (from summary) or legend name", code="series_not_found")
    return key


def report(errors, warnings):
    for w in warnings:
        warn(w)
    if JSON_RESULT is None:
        for e in errors:
            print(f"ERROR: {e}", file=sys.stderr)
    return not errors


def require_valid(errors, warnings):
    if report(errors, warnings):
        return
    if JSON_RESULT is not None:
        die("the chart isn't valid; nothing was sent", EXIT_INVALID, code="invalid_chart", errors=errors)
    sys.exit(EXIT_INVALID)


# --------------------------------------------------------------------------- commands

def cmd_setup(args):
    if os.path.exists(identity_path()) and not args.force:
        die(f"{identity_path()} already exists; pass --force to replace it (the old keys are lost unless backed up)")
    before = saved_public_key()
    if args.invite:
        parsed = urllib.parse.urlparse(args.invite)
        link_id = urllib.parse.parse_qs(parsed.query).get("share_invite", [None])[0]
        secret = parsed.fragment
        if not link_id or not secret:
            die("that does not look like an account invite link (expected ...?share_invite=<id>#<secret>)")
        server = link_server(parsed)
        status, body = http(server, "GET", f"/api/secret-link/{urllib.parse.quote(link_id)}")
        if status == 404:
            die("the invite link is expired or was already used; ask the user for a fresh one "
                "(links last 15 minutes and work once)", code="link_expired")
        if status != 200:
            die(f"redeeming the invite failed ({status}): {body}")
        if not body.get("filled"):
            die("the invite link has no account in it yet; ask the user to generate it again")
        key = hkdf(bytes.fromhex(secret), link_id.encode("utf-8"), b"tc2-secret-link:shared-identity")
        payload = json.loads(gcm_decrypt(key, body["encrypted_blob"]))
        ident = build_identity(server, args.name or payload.get("displayName"), payload)
        shared_by = payload.get("sharedByDisplayName")
    elif args.csv:
        with open(args.csv, newline="") as f:
            row = next(csv.DictReader(f))
        ident = build_identity(row["serverUrl"], args.name or row.get("displayName"), csv_source(row))
        legacy_user_id = user_id_for(ident["legacyKeys"]["signingPublicKey"]) if ident["legacyKeys"] else None
        if row.get("userId") and row["userId"] not in (ident["userId"], legacy_user_id):
            die("the CSV's userId does not match its private key")
        shared_by = None
    else:
        die("pass --invite <link> or --csv <file>")

    migrate_on_server(ident)
    path = save_identity(ident, args.force)
    if before != ident["nostrPublicKey"]:
        shutil.rmtree(cache_path(), ignore_errors=True)
    answer(f"Saved identity {ident['displayName']!r} for {ident['serverUrl']} to {path}"
           + (f" (shared by {shared_by})" if shared_by else ""), displayName=ident["displayName"], server=ident["serverUrl"], identityFile=path)


def cmd_whoami(args):
    ident = load_identity()
    charts = fetch_all(ident)
    account = {
        "displayName": ident["displayName"],
        "accountCode": npub_of(ident["nostrPublicKey"]),
        "server": ident["serverUrl"],
        "identityFile": identity_path(),
        "charts": len(charts),
        "invites": len(ACCOUNT.invites),
        "contactRequests": len(ACCOUNT.contact_requests),
    }
    answer(json.dumps(account, indent=1), **account)


def cmd_id(args):
    chart_uuid, chart, _, _ = resolve(fetch_all(load_identity()), args.target)
    answer(chart_uuid, id=chart_uuid, name=name_of(chart))


def clean_labels(labels):
    """Trimmed, at most MAX_LABEL_LENGTH characters, one spelling per label ignoring case."""
    by_key = {}
    for label in labels if isinstance(labels, list) else []:
        text = " ".join(label.split())[:MAX_LABEL_LENGTH].strip() if isinstance(label, str) else ""
        if text:
            by_key.setdefault(text.lower(), text)
    return list(by_key.values())


def known_spelling(labels, charts):
    """Reuse the spelling a label already has on another chart."""
    known = {label.lower(): label for c in charts for label in reversed(clean_labels(c.get("tags")))}
    return [known.get(label.lower(), label) for label in clean_labels(labels)]


def cmd_list(args):
    ident = load_identity()
    charts = sorted(fetch_all(ident), key=lambda c: c[3], reverse=True)
    if args.label:
        charts = [c for c in charts if args.label.strip().lower() in [t.lower() for t in clean_labels(c[1].get("tags"))]]
    if args.name:
        charts = [c for c in charts if args.name.lower() in name_of(c[1]).lower()]
    lines, found = [], []
    for chart_uuid, chart, _, updated in charts:
        role, points = role_of(chart, ident), len(chart["series"].get("xValues") or [])
        owner = "" if role == "owner" else f", {role} from {shown(chart.get('ownerName'))}"
        labels = clean_labels(chart.get("tags"))
        lines.append(f"{shown(chart.get('chartName'))} | {shown(chart.get('chartType'))} | {points} pts | {fmt_date(updated)}{owner}"
                     + (f" | labels: {', '.join(shown(label) for label in labels)}" if labels else ""))
        found.append({"id": chart_uuid, "name": name_of(chart), "type": chart.get("chartType"), "points": points, "updated": fmt_date(updated),
                      "role": role, "ownerName": chart.get("ownerName"), "labels": labels})
    answer("\n".join(lines) or "no charts", charts=found)


def series_label(chart, key):
    configs = (chart.get("traceStyles") or {}).get(key) or {}
    named = next((str(c["seriesName"]) for c in configs.values() if isinstance(c, dict) and c.get("seriesName") and not c.get("combine")), None)
    return named or {"corrects": "correct", "errors": "incorrect"}.get(key, key)


def fmt_date(ts):
    return time.strftime("%Y-%m-%d", time.gmtime(ts))


def cmd_summary(args):
    ident = load_identity()
    charts = fetch_all(ident)
    overviews = []
    for target in args.targets:
        chart_uuid, chart, _, updated = resolve(charts, target)
        try:
            axis = sccmath.axis_for(chart)
        except sccmath.FitError:
            axis = None
        overview = {"id": chart_uuid, **chart_overview(chart, updated, ident, axis)}
        table = plotted_table(chart, axis, args) if (args.date_from or args.date_to) and axis else None
        if JSON_RESULT is None:
            print_overview(chart, overview)
            if table:
                print_table(chart, table, args)
        elif table:
            overview["columns"] = len(table["rows"])
            if len(table["rows"]) <= args.max_rows:
                overview["values"] = [{"date": day, "series": values} for day, values in table["rows"]]
            else:
                warn(f"{len(table['rows'])} chart columns in range; narrow --from/--to or raise --max-rows")
        overviews.append(overview)
    add_result(charts=overviews)


def chart_overview(chart, updated, ident, axis):
    x_values = chart["series"].get("xValues") or []
    silo = next(iter(chart.get("Silos") or []), None)
    decades = chart.get("yDecades")
    has_range = isinstance(decades, list) and len(decades) == 2 and all(isinstance(d, (int, float)) and abs(d) < 300 for d in decades)
    credits = chart.get("credits") or {}
    return {
        "name": name_of(chart), "type": chart.get("chartType"), "minute": bool(chart.get("minuteChart")), "role": role_of(chart, ident),
        "updated": fmt_date(updated), "start": silo.get("startDate") if isinstance(silo, dict) else None,
        "yRange": [10.0 ** d for d in decades] if has_range else None, "rows": len(x_values),
        "firstDate": fmt_date(min(x_values)) if x_values else None, "lastDate": fmt_date(max(x_values)) if x_values else None,
        "series": [series_overview(chart, key, values, styles, axis) for key, values, styles in series_targets(chart)
                   if any(isinstance(v, (int, float)) for _, v in real_points(values))],
        "lines": {collection: [line_overview(collection, line_id, e) for line_id, e in chart[collection].items()]
                  for collection in LINE_FIELDS if chart.get(collection)},
        "credits": [credits.get("0", ""), credits.get("1", "")], "labels": clean_labels(chart.get("tags")),
    }


def series_overview(chart, key, values, styles, axis):
    points = [(chart["series"]["xValues"][i], v) for i, v in real_points(values) if isinstance(v, (int, float))]
    nums = [v for _, v in points]
    style = styles["0"] if isinstance(styles.get("0"), dict) else {}
    cel = sccmath.recent_celeration(chart, key, axis) if axis else None
    return {"key": key, "name": series_label(chart, key), "agg": style.get("onXAgg"), "points": len(points),
            "firstDate": fmt_date(min(points)[0]), "lastDate": fmt_date(max(points)[0]), "min": min(nums), "max": max(nums), "last": max(points)[1],
            "recentCeleration": cel[0] if cel else None, "recentCelerationPoints": cel[1] if cel else None,
            "legendRows": len(styles), "hasNotes": bool(style.get("notes"))}


LINE_FIELDS = {
    "PhaseLines": ("text", "direction", "verticalLineDate", "horizontalEndDate"),
    "AimLines": ("text", "direction", "date1", "date2", "y1", "y2"),
    "CelLines": ("text", "seriesKey", "date1", "date2", "fitMethod", "bounceEnvelope", "forecast"),
}


def line_overview(collection, line_id, e):
    return {"id": line_id, **{field: e[field] for field in LINE_FIELDS[collection] if field in e}, "description": line_summary(collection, line_id, e)}


def print_overview(chart, o):
    y_range = f"y {o['yRange'][0]:g}..{o['yRange'][1]:g} | " if o["yRange"] else ""
    print(f"{shown(o['name'])} | {shown(o['type'])}{' minute' if o['minute'] else ''} | {o['role']} | updated {o['updated']} | "
          f"start {shown(o['start']) or 'auto'} | {y_range}{o['rows']} rows" + (f" {o['firstDate']}..{o['lastDate']}" if o["rows"] else ""))
    for s in o["series"]:
        print(f"  {s['key']} {s['name']!r} agg={s['agg']} n={s['points']} {s['firstDate']}..{s['lastDate']} min={s['min']:g} max={s['max']:g} "
              f"last={s['last']:g}" + (f" recent_cel={s['recentCeleration']} ({s['recentCelerationPoints']} pts)" if s["recentCeleration"] else "")
              + (f" legend_rows={s['legendRows']}" if s["legendRows"] > 1 else "") + (" notes=yes" if s["hasNotes"] else ""))
    for collection, lines in o["lines"].items():
        print(f"  {collection}: " + "; ".join(line["description"] for line in lines))
    print(f"  credits: {o['credits'][0]!r} / {o['credits'][1]!r}")
    if o["labels"]:
        print(f"  labels: {', '.join(shown(label) for label in o['labels'])}")


def line_summary(collection, line_id, e):
    text = f"[{shown(line_id)}] {e.get('text', '')!r}" + (f" on {shown(e['seriesKey'])}" if e.get("seriesKey") else "")
    if collection != "CelLines":
        if e.get("direction") != "range":
            return text
        if collection == "PhaseLines":
            return f"{text} {shown(e.get('verticalLineDate'))}..{shown(e.get('horizontalEndDate'))} (date range)"
        return f"{text} {shown(e.get('date1'))}..{shown(e.get('date2'))} range {shown(e.get('y1'))}..{shown(e.get('y2'))}"
    try:
        band = sccmath.bounce_label(e)
        return (f"{text} {shown(e['date1'])}..{shown(e['date2'])}" + (" (forecast)" if (e.get("forecast") or 0) > 0 else "") + (f" band {band}" if band else "")
                + (f" {e['zerosLeftOut']} zeros left out" if e.get("zerosLeftOut") else ""))
    except (KeyError, TypeError, ValueError):
        return f"{text} (not a line the app can draw)"


def plotted_table(chart, axis, args):
    lo = axis.x_of(sccmath.parse_date(args.date_from)) if args.date_from else -10**9
    hi = axis.x_of(sccmath.parse_date(args.date_to)) if args.date_to else 10**9
    columns, keys = {}, []
    for key, values, styles in series_targets(chart):
        if not real_points(values) or "0" not in styles:
            continue
        keys.append(key)
        for x, v in sccmath.plotted_points(chart, key, "0", axis):
            if lo <= x <= hi:
                columns.setdefault(x, {}).setdefault(key, []).append(v)
    return {"keys": keys, "rows": [(str(axis.date_of(x)), columns[x]) for x in sorted(columns)]}


def print_table(chart, table, args):
    keys, rows = table["keys"], table["rows"]
    if len(rows) > args.max_rows:
        print(f"  {len(rows)} chart columns in range; narrow --from/--to or raise --max-rows")
        return
    print("  date | " + " | ".join(shown(series_label(chart, k)) for k in keys))
    for day, values in rows:
        cells = ["/".join(f"{v:.4g}" for v in values.get(k, [])) or "-" for k in keys]
        print(f"  {day} | " + " | ".join(cells))


def cmd_pull(args):
    ident = load_identity()
    _, chart, group, _ = resolve(fetch_all(ident), args.target)
    chart.pop("chartKey", None)
    if group:
        chart["_pulled"] = ACCOUNT.keep_as_pulled(group)
    write_json(args.out, chart)
    points = len(chart["series"].get("xValues", []))
    answer(f"Wrote {chart.get('chartName')!r} ({role_of(chart, ident)}, {points} points) to {args.out}",
           name=name_of(chart), role=role_of(chart, ident), points=points, file=args.out)


def new_chart(ident, chart_type, name, minute, start_date):
    chart = chart_skeleton(ident, chart_type, name, minute, start_date)
    if minute:
        add_count_series(chart, "corrects")
        add_count_series(chart, "errors")
    return chart


def chart_skeleton(ident, chart_type, name, minute, start_date):
    cfg = CHART_TYPES[chart_type]
    return {
        "id": str(uuidlib.uuid4()),
        "chartKey": None,
        "shared": False,
        "lastModified": None,
        "publicKey": ident["nostrPublicKey"],
        "ownerName": ident["displayName"],
        "acceptingEdits": False,
        "_schemaVersion": SCHEMA_VERSION,
        "series": {"xValues": [], "siloIds": [], "timing": []},
        "chartType": chart_type,
        "minuteChart": minute,
        "chartName": name,
        "tags": [],
        "hasTimestamps": True,
        "siloMode": "timeSlice",
        "siloWidthUnits": 0,
        "Silos": [{
            "id": 0, "label": None, "startDate": start_date,
            "labelOrientation": "vertical", "labelPosition": "bottom-left",
            "labelCustomPosition": None, "labelFontSize": 13, "labelColor": "#05c3de",
        }],
        "binDay": 1,
        "chartCapacity": cfg["capacity"],
        "chartWindow": cfg["capacity"] // 2,
        "yDecades": default_y_decades(minute),
        "celerationZoom": 1,
        "containerHeight": None,
        "legend": {
            "show": True, "position": "top-right", "customPosition": None, "width": None,
            "config": {
                "x": 1, "y": 1, "xanchor": "right", "yanchor": "top",
                "bgcolor": "rgba(255, 255, 255, 0.8)", "bordercolor": "black", "borderwidth": 1,
                "font": {"size": 12, "family": "Arial", "color": "black"},
            },
        },
        "LineCuts": {}, "PhaseLines": {}, "AimLines": {}, "CelLines": {}, "fitDefaults": {}, "TextNotes": {},
        "lineVisibility": {"phase": True, "aim": True, "change": True, "trendLabels": True, "hiddenTrendlines": {}, "hiddenAimLines": {}, "hiddenPhaseLines": {},
                           "grid": {"dateLines": False, "countLines": False, "minorGrid": False}},
        "seriesVisibility": {},
        "fanVisible": True,
        "fanOffset": {"x": 0, "y": 0},
        "placeZerosBelowFloor": True,
        "lineStyles": {
            "phase": {"color": "black", "width": 1.5},
            "aim": {"color": "black", "width": 2},
            "trend": {"timing": {"color": TREND_COLORS["timing"], "width": 2}},
        },
        "traceStyles": {
            "timing": {"0": dict(trace_style("Timing", 12, "line-ew", "black", "black"), showLine=False)},
        },
        "credits": {"0": "", "1": ""},
        "creditColor": "#05c3de",
        "chartUrl": "measurementcounts.com",
        "notes": [],
    }


def trace_style(name, size, symbol, color, edge):
    return {
        "seriesName": name, "showLine": True, "lineDash": "solid", "lineWidth": 0.7,
        "lineColor": "black", "markerSize": size, "markerSymbol": symbol,
        "markerColor": color, "markerEdgeColor": edge, "onXAgg": "raw", "acrossXAgg": None,
        "errorBars": "none", "errorBarPercentiles": [25, 75], "errorBarCap": 6, "candleColors": "redGreen", "notes": "",
    }


def palette_index(chart):
    """Port of countSeries.js nextPaletteIndex(): the first palette colour no series uses yet."""
    ids = count_series_ids(chart)
    used = {(c or {}).get("markerColor") for k in ids for c in (chart["traceStyles"].get(k) or {}).values()}
    return next((i for i, color in enumerate(MISC_COLORS) if color not in used), len(ids))


def count_series_style(preset, index, name=None):
    if preset == "corrects":
        style = trace_style(name or "correct", 8, "circle", "black", "none")
    elif preset == "errors":
        style = trace_style(name or "incorrect", 9, "x-thin", "black", "black")
    else:
        style = trace_style(name or f"Misc {index + 1}", 8, MISC_SYMBOLS[(index + index // len(MISC_COLORS)) % len(MISC_SYMBOLS)],
                            MISC_COLORS[index % len(MISC_COLORS)], "none")
    style["connectGaps"] = preset in ("corrects", "errors")
    style["highlightStyle"] = dict(HIGHLIGHT_STYLES.get(preset, HIGHLIGHT_STYLES["misc"]))
    return style


def add_count_series(chart, key, name=None):
    """Port of countSeries.js createCountSeries(); `key` corrects/errors uses that preset."""
    if not is_count_series_id(key) or key in chart["series"]:
        die(f"series {key!r} already exists or is not a valid series key")
    if len(count_series_ids(chart)) >= MAX_COUNT_SERIES:
        die(f"the chart already has {MAX_COUNT_SERIES} series")
    preset = key if key in ("corrects", "errors") else None
    style = count_series_style(preset, palette_index(chart), name)
    chart["series"][key] = [None if preset else SKIP] * len(chart["series"]["xValues"])
    chart["traceStyles"][key] = {"0": style}
    chart["lineStyles"]["trend"][key] = {"color": TREND_COLORS.get(key, style["markerColor"]), "width": 2}
    return key


def cmd_new(args):
    ident = load_identity()
    chart = new_chart(ident, args.type, args.name, args.minute, args.start)
    for label in args.series or []:
        add_named_series(chart, label)
    write_json(args.out, chart)
    answer(f"Wrote new {args.type} chart skeleton {args.name!r} to {args.out}. Fill series.xValues "
          f"(Unix seconds), series.siloIds (all 0), and each series array to the same length, set "
          f"credits, then push.")


def cmd_check(args):
    with open(args.file) as f:
        chart = json.load(f)
    errors, warnings = validate(chart, parse_native(args.native), {} if chart.get("_pulled") else None)
    if errors and JSON_RESULT is None:
        print("Fix the errors before pushing.")
    require_valid(errors, warnings)
    answer("OK")


def cmd_push(args):
    ident = load_identity()
    with open(args.file) as f:
        chart = json.load(f)
    chart_uuid = chart.get("id")
    try:
        uuidlib.UUID(str(chart_uuid))
    except ValueError:
        die("chart 'id' must be the chart's UUID (use `new` or `pull` to get a valid file)")
    if push_chart(ident, chart, parse_native(args.native, chart), {c[0]: c for c in fetch_all(ident)}, args.dry_run) and ACCOUNT:
        group = ACCOUNT.charts[chart_uuid]
        write_json(args.file, {**ACCOUNT.document(group), "_pulled": ACCOUNT.keep_as_pulled(group)})
        answer("The file now holds the chart as it is on the server.")


def hidden_rows(chart):
    if not chart or not chart["series"].get("xValues") or chart.get("siloMode", "timeSlice") != "timeSlice":
        return 0
    try:
        return sccmath.entry_columns(chart, sccmath.axis_for(chart)).count(None)
    except sccmath.FitError:
        return 0


def warn_of_hidden_rows(before, chart):
    more = hidden_rows(chart) - hidden_rows(before)
    if more > 0:
        warn(f"{more} more row(s) are outside the chart now: stored, but not drawn. Tell the user. An earlier `start` shows rows "
             f"on or before the first column; a coarser chart type fits more after the last one.")


def push_chart(ident, chart, native, current, dry_run=False):
    """Validate `chart` and send what changed in it. Returns True if anything was stored.

    Everything else on the chart stays as it is on the server, so what others changed meanwhile is kept."""
    chart_uuid, name = chart["id"], chart.get("chartName")
    add_result(id=chart_uuid, name=name, pushed=False, dryRun=bool(dry_run))
    baseline = before = group = None
    if chart_uuid in current:
        _, baseline, group, _ = current[chart_uuid]
        if group is None:
            die(f"{name!r} can't be changed yet: {ACCOUNT.waiting_for_owner[chart_uuid][1]}. Tell the user.", code="waiting_for_owner")
        if role_of(baseline, ident) == "view-only":
            die(f"{baseline.get('chartName')!r} was shared view-only; this account cannot change it. "
                f"Ask the user to give it edit permission instead.", code="view_only")
        before = ACCOUNT.as_pulled(chart["_pulled"]) if chart.get("_pulled") else group.content
        if before is None:
            die("this file was pulled too long ago to tell what you changed in it. Pull again and re-apply your change to the fresh copy.", code="pulled_too_long_ago")
    elif chart.get("_pulled") or chart.get("lastModified") is not None:
        die("this file was pulled, but its chart is not on the server for this account; it was deleted, or access was "
            "taken away. Ask the user before re-creating it.", code="chart_gone")

    if baseline is not None and chart.get("series") == baseline.get("series"):
        native = None
    errors, warnings = validate(chart, native, baseline)
    require_valid(errors, warnings)
    warn_of_hidden_rows(baseline, chart)

    changes = None
    if baseline is not None:
        changes = ACCOUNT.edits(before, chart)
        info(f"Changes: {describe_changes(changes) or 'none'}")
        add_result(changes=changed_parts(changes))
        if not changes:
            info("Nothing to push.")
            return False
    if dry_run:
        info("Dry run: validation passed, nothing sent.")
        return False
    try:
        ACCOUNT.place(ACCOUNT.write(group, changes) if group else ACCOUNT.create(chart))
    except SyncError as e:
        die(f"{name!r} was not saved: {e}", code=e.code)
    info(f"Pushed {name!r}.")
    add_result(pushed=True)
    if chart_uuid in published_here():
        send_gallery_copies(ident, [chart_uuid])
    return True


# --------------------------------------------------------------------------- galleries

PRIVATE_COPY_FIELDS = ("chartKey", "publicKey", "shared", "acceptingEdits", "ownerName", "memberNames", "teamNames", "collaborators",
                       "notes", "lastModified", "_v", "_deleted", "_sections", "_protocol7")


def public_copy(chart):
    """What a gallery shows of a chart: as galleries.js publicCopy(), without notes or who it is shared with."""
    copy = json.loads(json.dumps(chart))
    for field in PRIVATE_COPY_FIELDS:
        copy.pop(field, None)
    for rows in (copy.get("traceStyles") or {}).values():
        for style in (rows or {}).values():
            if isinstance(style, dict):
                style.pop("notes", None)
    return copy


def galleries_file():
    return os.path.join(cache_path(), "galleries.json")


def published_here():
    """{chart uuid: [gallery id]} of what `publish` put in a gallery on this machine. Only these charts are ever sent unencrypted,
    whatever the server says is published."""
    try:
        with open(galleries_file(), encoding="utf-8") as f:
            return json.load(f)["published"]
    except (OSError, ValueError, KeyError):
        return {}


def keep_published(published):
    published = {chart_uuid: galleries for chart_uuid, galleries in published.items() if galleries}
    if published == published_here():
        return
    os.makedirs(cache_path(), mode=0o700, exist_ok=True)
    unfinished = f"{galleries_file()}.{os.getpid()}"
    with open(unfinished, "w", encoding="utf-8") as f:
        json.dump({"published": published}, f)
    os.replace(unfinished, galleries_file())


def note_published(gallery_id, chart_uuids):
    published = published_here()
    for chart_uuid in chart_uuids:
        published[chart_uuid] = sorted({*published.get(chart_uuid, []), gallery_id})
    keep_published(published)


def note_unpublished(gallery_id, chart_uuids=None):
    """Forget that these charts, or all, are in a gallery."""
    keep_published({chart_uuid: [g for g in galleries if g != gallery_id or (chart_uuids is not None and chart_uuid not in chart_uuids)]
                    for chart_uuid, galleries in published_here().items()})


def remember_galleries(listing):
    """Forget what the server no longer lists, such as a gallery the user ended in the app."""
    listed = {g["id"]: g["charts"] for g in listing["galleries"]}
    keep_published({chart_uuid: [g for g in galleries if chart_uuid in listed.get(g, [])] for chart_uuid, galleries in published_here().items()})
    return listing


def gallery_link(ident, gallery_id):
    return f"{ident['serverUrl']}/g/{gallery_id}"


def own_published_charts(ident, targets):
    charts = fetch_all(ident)
    found = []
    for chart_uuid, chart, group, _ in {c[0]: c for c in (resolve(charts, target) for target in targets)}.values():
        if role_of(chart, ident) != "owner":
            die(f"{name_of(chart)!r} belongs to {chart.get('ownerName')!r}; only charts this account owns can be published", code="not_owner")
        if group is None:
            die(f"{name_of(chart)!r} can't be published yet: {ACCOUNT.waiting_for_owner[chart_uuid][1]}", code="waiting_for_owner")
        found.append((chart_uuid, chart, group))
    return found


def copy_item(chart_uuid, chart, group):
    return {"chart": chart_uuid, "changed": int(group.changed_at), "content": public_copy({**chart, "id": chart_uuid})}


def gallery_named(listing, name):
    named = [g for g in listing["galleries"] if g["name"].strip().lower() == name.strip().lower()]
    if len(named) > 1:
        die(f"{len(named)} galleries are named {name!r}; the user tells them apart in the app, under Published galleries")
    return named[0] if named else None


def send_gallery_copies(ident, chart_uuids=None):
    """Send a new copy of each chart published here that changed since the server's copy."""
    listing = remember_galleries(api(ident, "GET", "/api/galleries"))
    wanted = set(published_here()) & set(listing["copies"])
    if chart_uuids is not None:
        wanted &= set(chart_uuids)
    changed = [(uuid_, ACCOUNT.document(ACCOUNT.charts[uuid_]), ACCOUNT.charts[uuid_]) for uuid_ in sorted(wanted)
               if uuid_ in ACCOUNT.charts and int(ACCOUNT.charts[uuid_].changed_at) > listing["copies"][uuid_]]
    if changed:
        remember_galleries(api(ident, "POST", "/api/galleries/copies", {"copies": [copy_item(*c) for c in changed]}))
        info(f"Galleries updated: {', '.join(name_of(chart) for _, chart, _ in changed)}")
    return len(changed), listing


def drop_from_galleries(ident, chart_uuid):
    """Take a deleted chart out of every gallery; a gallery left empty is unpublished."""
    for gallery in remember_galleries(api(ident, "GET", "/api/galleries"))["galleries"]:
        kept = [c for c in gallery["charts"] if c != chart_uuid]
        if len(kept) == len(gallery["charts"]):
            continue
        path = f"/api/galleries/{gallery['id']}"
        remember_galleries(api(ident, "POST", path, {"charts": kept}) if kept else http_ok(ident, "DELETE", path))


def cmd_galleries(args):
    ident = load_identity()
    published = remember_galleries(api(ident, "GET", "/api/galleries"))["galleries"]
    names = {c[0]: name_of(c[1]) for c in fetch_all(ident)} if published else {}
    galleries = [{"name": g["name"], "link": gallery_link(ident, g["id"]), "charts": [names.get(c) for c in g["charts"]]} for g in published]
    lines = [line for g in galleries for line in (f"{g['name']}: {g['link']}", *(f"  {name or 'a chart this account no longer has'}" for name in g["charts"]))]
    answer("\n".join(lines) or "Nothing is published.", galleries=galleries)


def cmd_publish(args):
    ident = load_identity()
    found = own_published_charts(ident, args.targets)
    existing = gallery_named(remember_galleries(api(ident, "GET", "/api/galleries")), args.to)
    copies = [copy_item(*c) for c in found]
    if existing:
        charts = list(dict.fromkeys(existing["charts"] + [c[0] for c in found]))
        remember_galleries(api(ident, "POST", f"/api/galleries/{existing['id']}", {"charts": charts, "copies": copies}))
        gallery_id = existing["id"]
    else:
        gallery_id = remember_galleries(api(ident, "POST", "/api/galleries", {"name": args.to, "charts": [c[0] for c in found], "copies": copies}))["id"]
    note_published(gallery_id, [c[0] for c in found])
    add_result(link=gallery_link(ident, gallery_id))
    answer(f"Published {', '.join(repr(name_of(c[1])) for c in found)} in {args.to!r}. Anyone with the link can see them: {gallery_link(ident, gallery_id)}")


def cmd_gallery_remove(args):
    ident = load_identity()
    gallery = gallery_named(remember_galleries(api(ident, "GET", "/api/galleries")), args.gallery)
    if not gallery:
        die(f"no gallery is named {args.gallery!r}; `galleries` lists them", code="gallery_not_found")
    gone = {c[0] for c in [resolve(fetch_all(ident), target) for target in args.targets]}
    kept = [c for c in gallery["charts"] if c not in gone]
    if not kept:
        die(f"that would leave {args.gallery!r} empty; `unpublish` ends a gallery")
    note_unpublished(gallery["id"], gone)
    remember_galleries(api(ident, "POST", f"/api/galleries/{gallery['id']}", {"charts": kept}))
    answer(f"{args.gallery!r} now has {len(kept)} chart{'s' if len(kept) != 1 else ''}. The link stays the same.")


def cmd_unpublish(args):
    ident = load_identity()
    gallery = gallery_named(remember_galleries(api(ident, "GET", "/api/galleries")), args.gallery)
    if not gallery:
        die(f"no gallery is named {args.gallery!r}; `galleries` lists them", code="gallery_not_found")
    if args.confirm != gallery["name"]:
        die(f"--confirm must repeat the gallery's exact name ({gallery['name']!r}) after the user approved unpublishing it", code="confirm")
    note_unpublished(gallery["id"])
    remember_galleries(http_ok(ident, "DELETE", f"/api/galleries/{gallery['id']}"))
    answer(f"Unpublished {gallery['name']!r}. Its link no longer works; copies people saved stay theirs.")


def http_ok(ident, method, path):
    status, payload = http(ident, method, path)
    if status != 200:
        die(f"{method} {path} returned {status}: {(payload or {}).get('error', payload)}", code=http_code(status))
    return payload


def cmd_update_galleries(args):
    ident = load_identity()
    fetch_all(ident)
    sent, listing = send_gallery_copies(ident)
    elsewhere = [name_of(ACCOUNT.document(ACCOUNT.charts[c])) for c in sorted(set(listing["copies"]) - set(published_here())) if c in ACCOUNT.charts]
    if elsewhere:
        warn(f"not sent, since they were not published with this client: {', '.join(elsewhere)}. "
             f"Ask the user whether to publish them once more to the same gallery; from then on they are kept current.")
        add_result(notSent=elsewhere)
    if not sent:
        answer(f"Every {'other ' if elsewhere else ''}published chart is up to date.")


def changed_parts(changes):
    """How many of what were changed, in the words of the chart file."""
    parts = {}
    for text in changes:
        key = json.loads(text)
        kind = key[1] if key[0] == "line" else {"row": "rows", "style": "series styles", "note": "notes", "frame": "layout"}.get(key[0], key[0])
        parts[kind] = parts.get(kind, 0) + 1
    return parts


def describe_changes(changes):
    return ", ".join(f"{count} {kind}" if count > 1 or kind == "rows" else kind for kind, count in sorted(changed_parts(changes).items()))


DAY = 86400
NOON = DAY // 2


class DayTimes:
    """The time a plain date gets: that of the chart's own daily points, so that a date it has is recognised, and noon UTC on a new chart."""

    def __init__(self, stored=()):
        self.stored = set(stored)
        times = collections.Counter(t % DAY for t in stored)
        self.usual = 0 if times[0] > times[NOON] else NOON

    def __call__(self, midnight):
        candidates = (self.usual, NOON, 0)
        return next((midnight + t for t in candidates if midnight + t in self.stored), midnight + self.usual)


PLAIN_DATE = re.compile(r"(\d{4}-\d{1,2}-\d{1,2})(?:[T ]00:00(?::00(?:\.0+)?)?(?:Z|\+00:?00)?)?")


def parse_csv_date(text, day_times):
    text = text.strip()
    if text.isdigit() and len(text) == 8:
        die(f"date {text!r} could be a day or Unix seconds; write a day as YYYY-MM-DD", code="bad_csv")
    if text.isdigit():
        return int(text)
    plain = PLAIN_DATE.fullmatch(text)
    try:
        day = time.strptime(plain[1] if plain else "", "%Y-%m-%d")
    except ValueError:
        die(f"date {text!r} must be YYYY-MM-DD, or Unix seconds when the time of day counts", code="bad_csv")
    return day_times(calendar.timegm(day))


def read_rows(path, stored=()):
    """Return (column names after the date, [(unix_seconds, {column: number})]). `stored` holds the times the chart has points at."""
    day_times = DayTimes(stored)
    with open(path, newline="") as f:
        reader = csv.DictReader(f)
        date_col, *value_cols = reader.fieldnames or [None]
        if not value_cols:
            die("CSV needs a date column followed by one column per series", code="bad_csv")
        rows = []
        for row in reader:
            values = {}
            for col in value_cols:
                cell = (row.get(col) or "").strip()
                if not cell:
                    continue
                try:
                    values[col] = int(cell) if cell.lstrip("-").isdigit() else float(cell)
                except ValueError:
                    die(f"non-numeric value {cell!r} in column {col!r}", code="bad_csv")
            if values:
                rows.append((parse_csv_date(row[date_col], day_times), values))
    return value_cols, rows


def warn_of_second_points(stored, fresh):
    days = {t // DAY for t in stored}
    twice = sorted({fmt_date(x) for x, _ in fresh if x // DAY in days})
    if twice:
        warn(f"{len(twice)} date(s) already have a point at another time of day ({', '.join(twice[:5])}) and get one more. "
             f"If these are the same readings, leave them out of the CSV.")


def past_series_ids(content):
    """Series the stored chart once had: those with a deletion marker, and those that rows still hold values of."""
    keys = [json.loads(text) for text in content["deleted"]]
    rows = [value for text, value in content["pieces"].items() if json.loads(text)[0] == "row"]
    return {key[1] for key in keys if key[0] in ("series", "style") and len(key) == 2} | {series for row in rows for series in row[3]}


def add_named_series(chart, label, content=None):
    """Add a series under a key the chart never had. `content` is the stored chart's; a pulled file names its own."""
    if content is None and chart.get("_pulled"):
        content = pulled_content(chart["_pulled"])
    used = {*chart["series"], *(past_series_ids(content) if content else ())}
    index = next(i for i in itertools.count(1) if f"misc{i}" not in used)
    return add_count_series(chart, f"misc{index}", label)


def pulled_content(name):
    try:
        with open(os.path.join(cache_path(), "pulled", f"{os.path.basename(str(name))}.json"), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def merge_rows(chart, rows):
    """Insert rows whose date isn't on the chart yet, keeping every row of a date; keep series aligned and sorted. Returns (added, skipped)."""
    series = chart["series"]
    ids = count_series_ids(chart)
    existing = set(series["xValues"])
    fresh = [(x, values) for x, values in rows if x not in existing]
    if not existing:
        chart["hasTimestamps"] = True
    if chart.get("minuteChart"):
        untimed = [fmt_date(x) for x, values in fresh if not (values.get("timing") or 0) > 0]
        if untimed:
            die(f"{len(untimed)} row(s) have no timing ({', '.join(untimed[:5])}). On a minute chart every row needs "
                f"a timing column: the observation length in minutes, more than 0. Nothing was added.", code="bad_csv")
    for x, values in fresh:
        series["xValues"].append(x)
        series["siloIds"].append(0)
        series["timing"].append(values.get("timing"))
        for key in ids:
            series[key].append(values.get(key, None if key in ("corrects", "errors") else SKIP))
    order = sorted(range(len(series["xValues"])), key=lambda i: series["xValues"][i])
    for key in ("xValues", "siloIds", "timing", *ids):
        series[key] = [series[key][i] for i in order]
    return fresh, len(rows) - len(fresh)


def latest_line(chart, fresh):
    last_x = max(x for x, _ in fresh)
    values = next(v for x, v in fresh if x == last_x)
    shown = ", ".join(f"{series_label(chart, k)} {v:g}" for k, v in values.items())
    return f"{chart.get('chartName')}: added {len(fresh)} row(s), latest {fmt_date(last_x)} {shown}"


ALERT_LEVEL = re.compile(r"\s*(.+?)\s+(above|below)\s+(-?[\d.]+)\s*$", re.I)
ALERT_CHANGE = re.compile(r"\s*(.+?)\s+change\s+(\d+)d\s*(>=|<=)\s*(-?[\d.]+)\s*%\s*$", re.I)


def parse_alerts(rules, chart):
    parsed = []
    for rule in rules or []:
        level, change = ALERT_LEVEL.match(rule), ALERT_CHANGE.match(rule)
        if level:
            parsed.append((rule, series_key(chart, level[1]), level[2].lower(), float(level[3]), None, None))
        elif change:
            parsed.append((rule, series_key(chart, change[1]), "change", float(change[4]), int(change[2]),
                           change[3]))
        else:
            die(f"can't parse alert {rule!r}; use 'SERIES above N', 'SERIES below N' "
                f"or 'SERIES change 7d <= -5%'")
    return parsed


def alert_state(history, i, kind, threshold, days, op):
    """Return (condition holds at point i, detail text)."""
    x, v = history[i]
    if kind in ("above", "below"):
        return (v > threshold if kind == "above" else v < threshold), f"{v:g} on {fmt_date(x)}"
    earlier = [p for p in history[:i] if p[0] <= x - days * 86400]
    if not earlier or not earlier[-1][1]:
        return False, ""
    x0, v0 = earlier[-1]
    pct = (v / v0 - 1) * 100
    holds = pct >= threshold if op == ">=" else pct <= threshold
    return holds, f"{pct:+.1f}%: {v0:g} on {fmt_date(x0)} to {v:g} on {fmt_date(x)}"


def triggered_alerts(chart, alerts, fresh):
    """Alerts whose condition became true at one of the newly added rows."""
    new_dates = {x for x, _ in fresh}
    messages = []
    for rule, key, kind, threshold, days, op in alerts:
        values = series_values(chart, key)
        history = sorted((chart["series"]["xValues"][i], v) for i, v in real_points(values)
                         if isinstance(v, (int, float)))
        for i, (x, _) in enumerate(history):
            if x not in new_dates:
                continue
            holds, detail = alert_state(history, i, kind, threshold, days, op)
            was = alert_state(history, i - 1, kind, threshold, days, op)[0] if i else False
            if holds and not was:
                messages.append(f"ALERT {chart.get('chartName')}: {rule} ({detail})")
                break
    return messages


def series_values(chart, key):
    return chart["series"][key]


def cmd_append(args):
    global QUIET
    QUIET = args.quiet
    ident = load_identity()
    current = {c[0]: c for c in fetch_all(ident)}
    chart_uuid, server_chart, group, _ = resolve(list(current.values()), args.target)
    require_undivided(server_chart)
    chart = json.loads(json.dumps(server_chart))
    chart["id"] = chart_uuid
    for label in args.add_series or []:
        add_named_series(chart, label, group and group.content)
    alerts = parse_alerts(args.alert, chart)

    stored = list(chart["series"]["xValues"])
    columns, rows = read_rows(args.csv, stored)
    keys = {col: series_key(chart, col) for col in columns}
    rows = [(x, {keys[c]: v for c, v in values.items()}) for x, values in rows]
    fresh, skipped = merge_rows(chart, rows)
    add_result(id=chart_uuid, name=name_of(chart), pushed=False, added=len(fresh), skipped=skipped, alerts=[])
    if not fresh:
        info(f"No new dates to add ({skipped} already on the chart).")
        return
    warn_of_second_points(stored, fresh)
    info(f"Adding {len(fresh)} row(s) {fmt_date(min(x for x, _ in fresh))}..{fmt_date(max(x for x, _ in fresh))}"
         + (f", skipped {skipped} already-present date(s)" if skipped else ""))
    pushed = push_chart(ident, chart, parse_native(args.native, chart), current, args.dry_run)
    if pushed and QUIET:
        answer(latest_line(chart, fresh))
    if pushed or args.dry_run:
        messages = triggered_alerts(chart, alerts, fresh)
        add_result(alerts=messages)
        if JSON_RESULT is None:
            for message in messages:
                print(message + (" [dry run]" if args.dry_run else ""))


def credit_line(prefix, text):
    text = (text or "").strip()
    return text if not text or text.upper().startswith(prefix) else f"{prefix} {text}"


def cmd_create(args):
    ident = load_identity()
    current = {c[0]: c for c in fetch_all(ident)}
    if not args.allow_duplicate_name and any(
            name_of(c[1]).strip().lower() == args.name.strip().lower() for c in current.values()):
        die(f"a chart named {args.name!r} already exists. If this is a retry, the earlier create worked; "
            f"use `append` or `set` on it. Pass --allow-duplicate-name only if the user wants a second one.", code="chart_exists")
    chart = new_chart(ident, args.type, args.name, args.minute, args.start)
    columns, rows = read_rows(args.csv)
    keys = {}
    for col in columns:
        if col.lower() == "timing":
            keys[col] = "timing"
        elif col.lower() in ("corrects", "errors"):
            keys[col] = col.lower() if col.lower() in chart["series"] else add_count_series(chart, col.lower())
        else:
            keys[col] = add_named_series(chart, col)
    rows = [(x, {keys[c]: v for c, v in values.items()}) for x, values in rows]
    merge_rows(chart, rows)

    for name, agg in parse_pairs(args.agg, "--agg").items():
        if agg not in ("raw", *sccmath.AGG):
            die(f"unknown aggregation {agg!r}; use raw or one of {sorted(sccmath.AGG)}")
        style = series_styles(chart, series_key(chart, name))["0"]
        style["onXAgg"] = agg
        if agg == "ohlc":
            style["showLine"] = False
    for name, text in parse_pairs(args.note, "--note").items():
        series_styles(chart, series_key(chart, name))["0"]["notes"] = text
    chart["credits"] = {"0": credit_line("SOURCE:", args.source), "1": credit_line("UNIT:", args.unit)}
    chart["tags"] = known_spelling(args.labels, [c[1] for c in current.values()])

    info(f"Built {args.type} chart {args.name!r}: {len(chart['series']['xValues'])} rows, series "
         + ", ".join(f"{k}={series_label(chart, k)}" for k in count_series_ids(chart)))
    if push_chart(ident, chart, parse_native(args.native, chart), current, args.dry_run):
        info(f"Created {args.name!r}.")


def series_styles(chart, key):
    return chart["traceStyles"][key]


def require_undivided(chart):
    if chart.get("siloMode", "timeSlice") != "timeSlice" or chart.get("siloWidthUnits") or len(chart.get("Silos") or []) > 1:
        die(f"{chart.get('chartName')!r} is divided into silos or shown as a data distribution in the app; "
            f"scc.py can only add rows and lines to a chart that is neither. Tell the user.", code="divided_chart")


def edit_chart(args, mutate, undivided=False):
    """Fetch the named chart, apply `mutate(chart)`, and push it in the same call."""
    ident = load_identity()
    current = {c[0]: c for c in fetch_all(ident)}
    chart_uuid, server_chart, _, _ = resolve(list(current.values()), args.target)
    if undivided:
        require_undivided(server_chart)
    chart = json.loads(json.dumps(server_chart))
    chart["id"] = chart_uuid
    mutate(chart)
    push_chart(ident, chart, parse_native(getattr(args, "native", None), chart), current, args.dry_run)


def set_path(chart, path, text, remove=False):
    parts = path.split(".")
    head = parts[0]
    if head == "timing" or head in count_series_ids(chart):
        rest, row = parts[1:], "0"
        if len(rest) > 1 and rest[0].isdigit():
            row, rest = rest[0], rest[1:]
        parts = ["traceStyles", head, row] + rest
    elif head == "start":
        parts = ["Silos", "0", "startDate"]
    elif head in AGENT_MANAGED_KEYS or head == "series" or head == "_schemaVersion":
        die(f"{head} can't be changed with set (data changes go through append)")
    elif head not in chart and head not in REQUIRED_KEYS:
        die(f"{head!r} is not a chart field")

    node = chart
    for part in parts[:-1]:
        node = node[int(part)] if isinstance(node, list) else node.get(part)
        if node is None:
            die(f"{path!r} does not exist on this chart")
    last = parts[-1]
    if remove:
        if isinstance(node, list) or last not in node:
            die(f"{path!r} does not exist on this chart")
        del node[last]
        return
    last = int(last) if isinstance(node, list) else last
    value = parse_value(text)
    # A name or a note may look like a number.
    keeps_text = isinstance(value, (int, float)) and isinstance(node[last] if isinstance(node, list) else node.get(last), str)
    node[last] = text if keeps_text else value


def date_option(text):
    try:
        return sccmath.parse_date(text).isoformat()
    except ValueError:
        raise argparse.ArgumentTypeError(f"{text!r} is not a date (YYYY-MM-DD)")


def parse_value(text):
    try:
        return json.loads(text)
    except ValueError:
        return text


def cmd_set(args):
    def mutate(chart):
        old_type = chart.get("chartType")
        assignments = parse_pairs(args.assignments, "set")
        for path, raw in assignments.items():
            set_path(chart, path, raw)
        for path in args.remove or []:
            set_path(chart, path, None, remove=True)
        new_type = chart.get("chartType")
        if new_type != old_type:
            if new_type not in CHART_TYPES:
                die(f"chartType must be one of {sorted(CHART_TYPES)}")
            if "chartCapacity" not in assignments:
                chart["chartCapacity"] = CHART_TYPES[new_type]["capacity"]
            if "chartWindow" not in assignments:
                chart["chartWindow"] = chart["chartCapacity"] // 2
            own_start = {int(path.split(".")[1]) for path in assignments if re.fullmatch(r"Silos\.\d+\.startDate", path)}
            if "start" in assignments:
                own_start.add(0)
            for i, silo in enumerate(chart["Silos"]):
                if i not in own_start:
                    silo["startDate"] = None
    edit_chart(args, mutate)


def cmd_label(args):
    if not args.add and not args.remove:
        die("give --add and/or --remove")
    ident = load_identity()
    current = {c[0]: c for c in fetch_all(ident)}
    chart_uuid, server_chart, _, _ = resolve(list(current.values()), args.target)
    chart = json.loads(json.dumps(server_chart))
    chart["id"] = chart_uuid
    removed = {label.lower() for label in clean_labels(args.remove)}
    kept = [label for label in clean_labels(chart.get("tags")) if label.lower() not in removed]
    chart["tags"] = clean_labels(kept + known_spelling(args.add, [c[1] for c in current.values()]))
    push_chart(ident, chart, None, current, args.dry_run)
    info(f"Labels: {', '.join(chart['tags']) or 'none'}")
    add_result(labels=chart["tags"])


def line_id(chart):
    taken = {str(k) for c in ("PhaseLines", "AimLines", "CelLines") for k in (chart.get(c) or {})}
    candidate = int(time.time() * 1000)
    while str(candidate) in taken:
        candidate += 1
    add_result(lineId=str(candidate))
    return candidate


def default_end(chart, day):
    chart_type = chart["chartType"]
    if chart_type in ("Daily", "Weekly"):
        return day + sccmath.dt.timedelta(days=14 if chart_type == "Daily" else 28)
    return sccmath.add_months(day.replace(day=1), 36 if chart_type == "Yearly" else 3)


def phase_height(chart):
    if chart.get("minuteChart"):
        die("pass --y on minute charts; automatic placement only works on count charts")
    floor = sccmath.visible_floor(chart)
    values = [v for _, vals, _ in series_targets(chart) for _, v in real_points(vals)
              if isinstance(v, (int, float)) and v >= floor]
    if not values:
        die("no plotted data to place the label against; pass --y")
    low, high = math.log10(min(values)), math.log10(max(values))
    above, below = math.log10(y_ceiling(chart)) - high, low - math.log10(floor)
    if max(above, below) < 0.4:
        die("the data fills the axis; pass --y and --direction explicitly")
    direction = "top" if above >= below else "bottom"
    same_side = sum(1 for e in (chart.get("PhaseLines") or {}).values() if e.get("direction") == direction)
    fraction = [0.5, 0.75, 0.25, 0.85, 0.15, 0.65, 0.35][same_side % 7]
    log_y = high + above * fraction if direction == "top" else math.log10(floor) + below * (1 - fraction)
    return direction, round(10 ** log_y, 4)


RANGE_COLOR = "#f59e0b"


def cmd_add_phase(args):
    if args.until and (args.y is not None or args.end or args.direction):
        die("--until shades the dates, with the label at the top; leave out --y, --end and --direction")
    if args.until and args.until <= args.date:
        die("--until must be after --date")

    def mutate(chart):
        day = sccmath.parse_date(args.date)
        if args.until:
            direction, y = "range", y_ceiling(chart)
        elif args.y is not None:
            values = [v for _, vals, _ in series_targets(chart) for _, v in real_points(vals)
                      if isinstance(v, (int, float)) and v > 0]
            mid = statistics.median(values) if values else 1
            direction, y = args.direction or ("top" if args.y >= mid else "bottom"), args.y
        else:
            direction, y = phase_height(chart)
        style = chart.get("lineStyles", {}).get("phase", {})
        new_id = line_id(chart)
        chart.setdefault("PhaseLines", {})[str(new_id)] = {
            "id": new_id, "direction": direction,
            "verticalLineDate": day.isoformat(), "verticalLineSiloId": 0, "verticalLineY": y,
            "horizontalEndDate": (sccmath.parse_date(args.until or args.end) if args.until or args.end else default_end(chart, day)).isoformat(),
            "horizontalEndSiloId": 0, "text": args.text,
            "style": {"color": RANGE_COLOR if args.until else style.get("color", "black"), "width": style.get("width", 1.5), "dash": "solid",
                      "fontColor": "black", "fontSize": 12},
            "shapeIndices": [], "annotationIndex": None,
        }
        info(f"Date range {args.text!r} from {day} to {args.until}" if args.until else f"Phase line {args.text!r} at {day} ({direction}, y={y:g})")
    edit_chart(args, mutate, undivided=True)


def cmd_add_aim(args):
    as_range = args.low is not None or args.high is not None
    if as_range and (args.low is None or args.high is None or any(v is not None for v in (args.y, args.y1, args.y2))):
        die("pass --low and --high together, without --y, --y1 or --y2")
    if as_range and args.low >= args.high:
        die("--low must be below --high")

    def mutate(chart):
        if as_range:
            y1, y2 = args.low, args.high
        else:
            y1 = args.y1 if args.y1 is not None else args.y
            y2 = args.y2 if args.y2 is not None else args.y
        if y1 is None or y2 is None:
            die("pass --y for a flat aim, --y1 and --y2 for a diagonal one, or --low and --high for a range")
        if min(y1, y2) <= 0:
            die("an aim line's values must be above 0")
        if args.start >= args.end:
            die("an aim line must end after it starts")
        style = chart.get("lineStyles", {}).get("aim", {})
        new_id = line_id(chart)
        chart.setdefault("AimLines", {})[str(new_id)] = {
            "id": new_id, "direction": "range" if as_range else "horizontal" if y1 == y2 else "diagonal",
            "date1": sccmath.parse_date(args.start).isoformat(), "siloId1": 0, "y1": y1,
            "date2": sccmath.parse_date(args.end).isoformat(), "siloId2": 0, "y2": y2,
            "text": args.text,
            "style": {"color": RANGE_COLOR if as_range else style.get("color", "black"), "width": style.get("width", 2), "dash": "solid",
                      "fontColor": "black", "fontSize": 12},
            "shapeIndices": [], "annotationIndex": None,
        }
    edit_chart(args, mutate, undivided=True)


def cmd_add_cel(args):
    def mutate(chart):
        key = series_key(chart, args.series)
        if (args.bands or args.band_shape == "fitted" or args.shading == "shaded") and args.bounce != "Percentile":
            die("--bands, --band-shape fitted and --shading shaded need --bounce Percentile")
        try:
            entry, origin, count = sccmath.build_cel_entry(
                chart, key, args.agg, args.method, args.bounce, args.lower, args.upper,
                args.date_from, args.date_to, args.forecast, args.origin, line_id(chart),
                extra_bands=args.bands or (), band_shape=args.band_shape, band_shading=args.shading, power_fit=args.power_fit)
        except sccmath.FitError as e:
            die(str(e))
        cut = entry.pop("_forecastCut", None)
        if cut:
            info(f"The forecast ends {cut}, where two fitted band edges cross.")
        chart.setdefault("CelLines", {})[str(entry["id"])] = entry
        if origin:
            chart.setdefault("fitDefaults", {})["Power law"] = {"origin": origin}
        band = sccmath.bounce_label(entry)
        left_out = entry.get("zerosLeftOut")
        off_chart = sccmath.count_off_chart(chart, key, args.date_from, args.date_to)
        if off_chart:
            add_result(leftOffChart=off_chart)
        info(f"Cel line {entry['text']!r} on {series_label(chart, key)} "
             f"({count} entries, {entry['date1']} to {entry['date2']}" + (" (forecast)" if args.forecast else "")
             + ")" + (f", band {band}" if band else "") + (f", {left_out} zeros left out" if left_out else "")
             + (f", {off_chart} entries outside the chart left out" if off_chart else ""))
    edit_chart(args, mutate, undivided=True)


def band_list(text):
    pairs = []
    for part in text.split(","):
        match = re.fullmatch(r"\s*(\d+)\s*-\s*(\d+)\s*", part)
        if not match or not int(match[1]) < int(match[2]) <= 100:
            raise argparse.ArgumentTypeError(f"{part!r} is not a band like 25-75")
        pairs.append([int(match[1]), int(match[2])])
    if len(pairs) > sccmath.MAX_BANDS - 1:
        raise argparse.ArgumentTypeError(f"at most {sccmath.MAX_BANDS - 1} more bands")
    return pairs


def cmd_add_calculated(args):
    def mutate(chart):
        first, second = series_key(chart, args.first), series_key(chart, args.second)
        styles = series_styles(chart, first)
        left = styles.get(args.first_row)
        if left is None or series_styles(chart, second).get(args.second_row) is None:
            die("no such legend row")
        if sccmath.combine_of(left):
            die("the first row is itself calculated; give a row of entered data")
        if args.rolling and args.window < 2:
            die("--window is 2 or more")
        if args.rolling == "sum" and chart.get("minuteChart"):
            die("a rolling sum is not offered on a chart with counting time")
        right_style = series_styles(chart, second)[args.second_row]
        right_name = right_style["seriesName"] if sccmath.combine_of(right_style) else series_label(chart, second)
        name = (args.name or f"{series_label(chart, first)} {sccmath.COMBINE_OPS[args.op]} {right_name}")[:40]
        row = str(max((int(k) for k in styles if k.isdigit()), default=-1) + 1)
        colours = count_series_style(None, palette_index(chart))
        styles[row] = {
            **{k: v for k, v in left.items() if k not in ("combine", "notes")},
            "seriesName": name, "lineColor": colours["lineColor"], "markerColor": colours["markerColor"],
            "markerEdgeColor": colours["markerEdgeColor"],
            "onXAgg": "median" if left.get("onXAgg") in (None, "raw", "ohlc") else left["onXAgg"],
            "acrossXAgg": {"fn": args.rolling, "window": args.window} if args.rolling else None,
            "errorBars": "none",
            "combine": {"op": args.op, "series": second, "agg": args.second_row},
        }
        values = sccmath.row_values(chart, first, row) or {}
        info(f"Calculated row {name!r} added as row {row} of {series_label(chart, first)}: {len(values)} points")
    edit_chart(args, mutate, undivided=True)


def cmd_join(args):
    ident = load_identity()
    parsed = urllib.parse.urlparse(args.link)
    path = re.fullmatch(r"/join/([0-9a-f]{32})/([0-9a-f]{16})", parsed.path)
    target = read_link_fragment(parsed.fragment)
    if parsed.path.startswith("/chart/") and parsed.fragment:
        die("that link is from an older version of the app; ask the user for a new one")
    if not path or not target:
        die("expected a whole link to a chart or team, like https://<server>/join/<id>/<id>#...")
    server = link_server(parsed)
    if server != ident["serverUrl"]:
        die(f"that link is for {server}, but this identity lives on {ident['serverUrl']}", code="other_server")
    status = open_account(ident).ask_to_join(path[1], path[2], target)
    if status == "member":
        answer("This account already has it; run `list`.")
    elif status == "ok":
        answer(f"Asked to join as {ident['displayName']!r}. Its {'owner' if target['kind'] == 'chart' else 'admins'} must approve the request in the app; "
               f"then the next command brings the chart. Tell the user.")
    elif status == "link":
        die("the link has expired or was deleted; ask the user for a new one", code="link_expired")
    else:
        die(f"the server refused the request: {status}")


def described(invite):
    by = shown(known_people().get(invite["by"])) or f"{shown(invite['byName'])!r} (not a contact, {npub_of(invite['by'])})"
    if invite["kind"] == "contact":
        return f"{by} added you as a contact"
    what = f"team {shown(invite['name'])!r}" if invite["kind"] == "team" else f"chart {shown(invite['name'])!r} ({invite['role']})"
    return f"{by} invites you to the {what}" + (", but you already have this chart from someone else, so it can't be accepted" if invite["conflict"] else "")


def waiting_invites():
    """Every invite, and whoever added this account as a contact."""
    return [*ACCOUNT.invites.values(), *({**request, "kind": "contact", "name": "", "conflict": False} for request in ACCOUNT.contact_requests.values())]


def invites_named(names, conflicts=False):
    """The invites whose chart or team is named, or whose sender is, by the name of someone known or an account code; every one when nothing is.

    What a stranger calls themselves doesn't count, and invites of several people are never taken for one another."""
    invites = [i for i in waiting_invites() if conflicts or not i["conflict"]]
    wanted = {n.strip().lower() for n in names or []}
    known = known_people()
    senders = {public_key_of(n) for n in names or []} - {None} | {key for key, name in known.items() if name.lower() in wanted}
    found = [i for i in invites if not names or i["by"] in senders or i["name"].lower() in wanted]
    if not found:
        die(f"no invite matches {names}" if names else "there are no invites", code="no_invites")
    by = {i["by"] for i in found}
    if len(by - senders) > 1 or (by & senders and by - senders):
        die("these are from different people. Ask the user which of them it is, then name that one's account code:\n" + "\n".join(f"  {described(i)}" for i in found), code="several_senders")
    return found


def cmd_invites(args):
    open_account(load_identity())
    waiting, known = waiting_invites(), known_people()
    answer("\n".join(described(i) for i in waiting) or "no invites", invites=[
        {"kind": i["kind"], "name": i["name"], "role": i.get("role"), "from": known.get(i["by"]) or i["byName"], "accountCode": npub_of(i["by"]),
         "known": i["by"] in known, "acceptable": not i["conflict"], "description": described(i)} for i in waiting])


def answer_contact(request, send):
    try:
        send(request)
    except SyncError as e:
        die(f"{shown(request['byName']) or npub_of(request['by'])!r}: {e}", code=e.code)


def cmd_accept(args):
    ident = load_identity()
    open_account(ident)
    refused = []
    for invite in invites_named(args.names):
        if invite["kind"] == "contact":
            answer_contact(invite, ACCOUNT.accept_contact)
            answer(f"{shown(invite['byName']) or npub_of(invite['by'])!r} is in your contacts.")
        elif ACCOUNT.accept(invite):
            answer(f"Accepted the {invite['kind']} {shown(invite['name'])!r}.")
        else:
            refused.append(ACCOUNT.invites.get(invite["group"], {**invite, "conflict": False}))
    if refused:
        die("not accepted: " + "; ".join(described(i) for i in refused))


def cmd_decline(args):
    open_account(load_identity())
    for invite in invites_named(args.names, conflicts=True):
        if invite["kind"] == "contact":
            answer_contact(invite, lambda request: ACCOUNT.answer_contact_requests([request["by"]], declined=True))
            answer(f"Declined {shown(invite['byName']) or npub_of(invite['by'])!r} as a contact.")
            continue
        ACCOUNT.decline(invite)
        answer(f"Declined the {invite['kind']} {shown(invite['name'])!r}.")


def short_key(public_key):
    return f"{public_key[:6]}…{public_key[-4:]}"


def known_people():
    """{public key: name} of the contacts, and of whoever owns a chart this account has taken."""
    owners = {group.owner: group.content["pieces"].get('["ownerName"]') for group in ACCOUNT.charts.values()}
    contacts = {key: contact.get("label") or contact.get("name") for key, contact in ACCOUNT.contacts.items()}
    return {key: name for key, name in {**owners, **contacts}.items() if name}


def person_name(public_key, chart=None):
    contact = ACCOUNT.contacts.get(public_key) or {}
    return contact.get("label") or ((chart or {}).get("memberNames") or {}).get(public_key) or contact.get("name") or short_key(public_key)


def cmd_people(args):
    ident = load_identity()
    _, chart, group, _ = resolve(fetch_all(ident), args.target)
    if not group:
        die(f"{chart.get('chartName')!r}: {ACCOUNT.waiting_for_owner[chart['id']][1]}", code="waiting_for_owner")
    state, me = group.state, ident["nostrPublicKey"]
    owner = "you" if group.owner == me else shown(chart.get("ownerName")) or person_name(group.owner)
    teams = [{"name": (chart.get("teamNames") or {}).get(team) or (team_name(ACCOUNT.teams[team]) if team in ACCOUNT.teams else team), "role": listed["role"]}
             for team, listed in state["teams"].items()]
    members = [{"name": person_name(who, chart), "accountCode": npub_of(who), "you": who == me, "role": member["role"],
                "invited": group.owner == me and who not in group.accepts} for who, member in state["members"].items()]
    lines = [f"{shown(chart.get('chartName'))} | owner: {owner}", *(f"  team {shown(t['name'])}: {t['role']}" for t in teams),
             *(f"  {'you' if m['you'] else shown(m['name'])}: {m['role']}" + (" (invited)" if m["invited"] else "") for m in members)]
    if not teams and not members:
        lines.append("  nobody else has it")
    if group.requests:
        lines.append(f"  {group.requests} waiting to be let in; the user approves them in the app, under this account")
    answer("\n".join(lines), name=name_of(chart), owner=owner, teams=teams, members=members, joinRequests=group.requests or 0)


def owned_chart(ident, target):
    _, chart, group, _ = resolve(fetch_all(ident), target)
    if not group:
        die(f"{chart.get('chartName')!r}: {ACCOUNT.waiting_for_owner[chart['id']][1]}", code="waiting_for_owner")
    if group.owner != ident["nostrPublicKey"]:
        die(f"{chart.get('chartName')!r} belongs to {chart.get('ownerName')!r}; only its owner decides who has it", code="not_owner")
    return chart, group


def people_and_teams(names, chart=None):
    """Public keys and team IDs of account codes (npub1...), contacts and teams. With `chart` also of the people on it, by the names they
    gave themselves: enough to take someone off, never to let someone in."""
    people, teams = [], []
    for name in names:
        key, wanted = public_key_of(name), name.strip().lower()
        by_name = [k for k in {**ACCOUNT.contacts, **((chart or {}).get("memberNames") or {})} if person_name(k, chart).lower() == wanted]
        team = [t for t, group in ACCOUNT.teams.items() if team_name(group).lower() == wanted]
        if key:
            people.append(key)
        elif len(by_name) + len(team) == 1:
            (people if by_name else teams).append((by_name or team)[0])
        else:
            die(f"{name!r} is {'more than one person or team' if by_name or team else 'not an account code, a contact or a team'} of this account. "
                f"The user finds their account code in the app: Contacts, Copy my contact code.", code="unknown_person")
    return people, teams


def change_people(ident, args, change, done, unchanged, by_names_on_chart=False):
    chart, group = owned_chart(ident, args.target)
    people, teams = people_and_teams(args.who, chart if by_names_on_chart else None)
    before = group.state["gv"]
    try:
        after = ACCOUNT.change(group, change(people, teams))
    except SyncError as e:
        die(f"nothing was changed: {e}", code=e.code)
    changed = after.state["gv"] != before
    add_result(changed=changed)
    answer(done(chart["chartName"]) if changed else unchanged)


def cmd_share(args):
    change_people(load_identity(), args, lambda people, teams: sharing(people, teams, args.role),
                  lambda name: f"Shared {name!r} ({args.role}). People get it once they accept the invite in the app's chart list.",
                  "Nothing changed: they are on the chart already. The user turns an editor into a viewer in the app, under this account.")


def cmd_unshare(args):
    change_people(load_identity(), args, lambda people, teams: removal([*people, *teams]),
                  lambda name: f"Took {name!r} away from them. They keep the copy they have, without updates.",
                  "Nothing changed: they are not on this chart.", by_names_on_chart=True)


def confirmed(args, chart, action):
    name = name_of(chart)
    if args.confirm != name:
        die(f"--confirm must repeat the chart's exact name ({name!r}) after the user approved {action} it", code="confirm")
    return name


def cmd_leave(args):
    ident = load_identity()
    _, chart, group, _ = resolve(fetch_all(ident), args.target)
    name = confirmed(args, chart, "leaving")
    if not group or group.owner == ident["nostrPublicKey"]:
        die(f"{name!r} can't be left: " + (ACCOUNT.waiting_for_owner[chart["id"]][1] if not group else "this account owns it; use delete"))
    try:
        ACCOUNT.leave(group)
    except SyncError as e:
        die(f"{name!r}: {e}", code=e.code)
    answer(f"Left {name!r}.")


def cmd_delete(args):
    ident = load_identity()
    chart_uuid, chart, group, _ = resolve(fetch_all(ident), args.target)
    name = confirmed(args, chart, "deleting")
    if role_of(chart, ident) != "owner":
        die(f"{name!r} belongs to {chart.get('ownerName')!r}; only its owner can delete it. `leave` removes it from this account.", code="not_owner")
    if not group:
        die(f"{name!r} can't be deleted yet: {ACCOUNT.waiting_for_owner[chart['id']][1]}", code="waiting_for_owner")
    drop_from_galleries(ident, chart_uuid)
    try:
        ACCOUNT.delete(group)
    except SyncError as e:
        die(f"{name!r}: {e}", code=e.code)
    answer(f"Deleted {name!r}" + (" for everyone it was shared with." if chart.get("shared") else "."))


class Parser(argparse.ArgumentParser):
    def error(self, message):
        if "--json" in sys.argv:
            start_json()
            die(message, 2, code="usage")
        super().error(message)


def main():
    parser = Parser(description="Standard Change Chart client for agents")
    json_help = "print one JSON object: ok, then the result, or error with a fixed code"
    parser.add_argument("--json", action="store_true", help=json_help)
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("setup", help="store the sub-identity the user gave you")
    p.add_argument("--invite", help="account invite link from Manage Accounts (one-time, 15 min)")
    p.add_argument("--csv", help="identity CSV exported with exportIdentityCSV()")
    p.add_argument("--name", help="override the display name")
    p.add_argument("--force", action="store_true", help="replace an existing identity file")
    p.set_defaults(func=cmd_setup)

    p = sub.add_parser("whoami", help="show this account: its name, account code (npub), server, charts and waiting invites")
    p.set_defaults(func=cmd_whoami)

    p = sub.add_parser("id", help="print a chart's internal id (for feed scripts; never show it to the user)")
    p.add_argument("target")
    p.set_defaults(func=cmd_id)

    p = sub.add_parser("list", help="one line per chart this identity can read")
    p.add_argument("--name", help="only charts whose name contains this text")
    p.add_argument("--label", help="only charts with this label")
    p.set_defaults(func=cmd_list)

    native_help = "SERIES=days native cadence for every onXAgg='raw' series whose data changes"

    p = sub.add_parser("summary", help="compact overview of one or more charts; use instead of reading files")
    p.add_argument("targets", nargs="+")
    p.add_argument("--from", dest="date_from", type=date_option, help="also print plotted values per chart column from this date")
    p.add_argument("--to", dest="date_to", type=date_option)
    p.add_argument("--max-rows", type=int, default=40)
    p.set_defaults(func=cmd_summary)

    p = sub.add_parser("append", help="add new dated rows from a CSV and push, in one step")
    p.add_argument("target")
    p.add_argument("--csv", required=True, help="first column date (YYYY-MM-DD, or Unix seconds, kept exactly), "
                                                "then one column per series, headed by its key (misc1)")
    p.add_argument("--add-series", nargs="*", help="legend names of new series the CSV introduces")
    p.add_argument("--native", nargs="*", help=native_help)
    p.add_argument("--quiet", action="store_true", help="print one line only when rows were added (for cron)")
    p.add_argument("--alert", nargs="*", help="rules checked on new rows, series by key: 'misc1 above 3000', "
                                              "'misc1 below 2000', 'misc1 change 7d <= -5%%'; printed when one becomes true")
    p.add_argument("--dry-run", action="store_true")
    p.set_defaults(func=cmd_append)

    p = sub.add_parser("create", help="build a new chart from a CSV and push it, in one step")
    p.add_argument("--name", required=True)
    p.add_argument("--type", required=True, choices=sorted(CHART_TYPES))
    p.add_argument("--csv", required=True, help="date column (YYYY-MM-DD, or Unix seconds, kept exactly), "
                                                "then one column per series named by its legend name")
    p.add_argument("--source", required=True, help="credits line 1, in plain words, e.g. 'US Federal Reserve, M2 money stock'")
    p.add_argument("--unit", required=True, help="credits line 2, e.g. 'USD billions'")
    p.add_argument("--agg", nargs="*", help="SERIES=aggregation per series (raw, last, median, sum, ...)")
    p.add_argument("--note", nargs="*", help="SERIES=text per-series legend note")
    p.add_argument("--labels", "--tags", nargs="*", help="labels in the user's chart list, where each works like a folder")
    p.add_argument("--start", type=date_option, help="first column date YYYY-MM-DD (omit to let the app align it)")
    p.add_argument("--minute", action="store_true", help="timed per-minute correct/incorrect chart")
    p.add_argument("--native", nargs="*", help=native_help)
    p.add_argument("--allow-duplicate-name", action="store_true")
    p.add_argument("--dry-run", action="store_true")
    p.set_defaults(func=cmd_create)

    p = sub.add_parser("set", help="change fields and push, in one step")
    p.add_argument("target")
    p.add_argument("assignments", nargs="*", help="PATH=VALUE, e.g. chartName='New' misc1.onXAgg=last "
                                                   "misc1.notes='...' start=2010-01-01 (JSON values allowed)")
    p.add_argument("--remove", nargs="*", help="paths to delete, e.g. PhaseLines.<id>")
    p.add_argument("--dry-run", action="store_true")
    p.set_defaults(func=cmd_set)

    p = sub.add_parser("label", help="add or remove a chart's labels (its folders in the chart list) and push")
    p.add_argument("target")
    p.add_argument("--add", nargs="+", default=[], metavar="LABEL")
    p.add_argument("--remove", nargs="+", default=[], metavar="LABEL")
    p.add_argument("--dry-run", action="store_true")
    p.set_defaults(func=cmd_label)

    p = sub.add_parser("add-phase", help="add a phase line (label height chosen automatically) and push")
    p.add_argument("target")
    p.add_argument("--date", type=date_option, required=True)
    p.add_argument("--text", required=True)
    p.add_argument("--end", type=date_option, help="end of the label segment (default: a few columns later)")
    p.add_argument("--y", type=float, help="label height in chart units (default: automatic)")
    p.add_argument("--direction", choices=["top", "bottom"])
    p.add_argument("--until", type=date_option, help="shade from --date to this date, for something that lasted")
    p.add_argument("--dry-run", action="store_true")
    p.set_defaults(func=cmd_add_phase)

    p = sub.add_parser("add-aim", help="add an aim line and push")
    p.add_argument("target")
    p.add_argument("--start", type=date_option, required=True, help="YYYY-MM-DD")
    p.add_argument("--end", type=date_option, required=True, help="YYYY-MM-DD")
    p.add_argument("--y", type=float, help="flat target")
    p.add_argument("--y1", type=float)
    p.add_argument("--y2", type=float)
    p.add_argument("--low", type=float, help="with --high: shade this range of values instead of drawing a line")
    p.add_argument("--high", type=float)
    p.add_argument("--text", default="")
    p.add_argument("--dry-run", action="store_true")
    p.set_defaults(func=cmd_add_aim)

    p = sub.add_parser("add-cel", help="fit a celeration line the way the app does and push")
    p.add_argument("target")
    p.add_argument("--series", required=True, help="series key or legend name")
    p.add_argument("--agg", default="0", help="legend row id, default 0")
    p.add_argument("--method", default="Theil-Sen", choices=sccmath.METHODS)
    p.add_argument("--bounce", default="None", choices=sccmath.BOUNCES)
    p.add_argument("--lower", type=float, default=5)
    p.add_argument("--upper", type=float, default=95)
    p.add_argument("--from", dest="date_from", type=date_option)
    p.add_argument("--to", dest="date_to", type=date_option)
    p.add_argument("--forecast", type=int, default=0, help="extend this many chart columns past the data")
    p.add_argument("--origin", type=date_option, help="power-law origin date")
    p.add_argument("--power-fit", default="Theil-Sen", choices=sccmath.POWER_LAW_FITS, help="Power law only: how it is fitted")
    p.add_argument("--bands", type=band_list, help="more percentile bands beside --lower/--upper, e.g. 25-75,5-95 (--bounce Percentile)")
    p.add_argument("--band-shape", default="fixed", choices=sccmath.BAND_SHAPES,
                   help="fixed: every band at one distance from the line; fitted: each edge its own quantile fit, so bands narrow or widen")
    p.add_argument("--shading", default="lines", choices=("lines", "shaded"), help="draw the bands as lines or shaded")
    p.add_argument("--dry-run", action="store_true")
    p.set_defaults(func=cmd_add_cel)

    p = sub.add_parser("add-calculated", help="add a series calculated from two legend rows (price / gold) and push")
    p.add_argument("target")
    p.add_argument("--first", required=True, help="series key or legend name; its row of entered data")
    p.add_argument("--first-row", default="0")
    p.add_argument("--op", required=True, choices=sorted(sccmath.COMBINE_OPS))
    p.add_argument("--second", required=True, help="series key or legend name")
    p.add_argument("--second-row", default="0", help="any row, a calculated one too")
    p.add_argument("--name", help='legend name; "First ÷ Second" by default')
    p.add_argument("--rolling", choices=("sum", "mean", "median"), help="across columns after the calculation")
    p.add_argument("--window", type=int, default=12, help="columns for --rolling, 2 or more")
    p.add_argument("--dry-run", action="store_true")
    p.set_defaults(func=cmd_add_calculated)

    p = sub.add_parser("pull", help="download one chart (by name or uuid) to a JSON file")
    p.add_argument("target")
    p.add_argument("--out", required=True)
    p.set_defaults(func=cmd_pull)

    p = sub.add_parser("new", help="write a blank chart skeleton at the current schema")
    p.add_argument("--type", required=True, choices=sorted(CHART_TYPES))
    p.add_argument("--name", required=True)
    p.add_argument("--minute", action="store_true", help="timed per-minute rate chart (correct/incorrect data)")
    p.add_argument("--start", type=date_option, help="silo 0 start date YYYY-MM-DD (omit to let the app align it to the data)")
    p.add_argument("--series", nargs="*", help="legend names of series to pre-create (keys misc1, misc2, ...)")
    p.add_argument("--out", required=True)
    p.set_defaults(func=cmd_new)

    p = sub.add_parser("check", help="validate a file made with `new`, offline (for a pulled one: push --dry-run)")
    p.add_argument("file")
    p.add_argument("--native", nargs="*", help=native_help)
    p.set_defaults(func=cmd_check)

    p = sub.add_parser("push", help="validate a chart file and send what changed in it")
    p.add_argument("file")
    p.add_argument("--native", nargs="*", help=native_help)
    p.add_argument("--dry-run", action="store_true")
    p.set_defaults(func=cmd_push)

    p = sub.add_parser("join", help="ask to join through a link to a chart or team; its owner approves in the app")
    p.add_argument("link")
    p.set_defaults(func=cmd_join)

    p = sub.add_parser("invites", help="charts and teams others share with this account, and people who added it as a contact, waiting for an answer")
    p.set_defaults(func=cmd_invites)

    for name, func, text in (("accept", cmd_accept, "take in charts and teams shared with this account, and people who added it as a contact"),
                             ("decline", cmd_decline, "turn invites down")):
        p = sub.add_parser(name, help=text)
        p.add_argument("names", nargs="*", help="the chart, the team, or who sent it: a contact or an account code (default: every invite, when one person sent them)")
        p.set_defaults(func=func)

    p = sub.add_parser("people", help="who has a chart, and what they may do")
    p.add_argument("target")
    p.set_defaults(func=cmd_people)

    p = sub.add_parser("share", help="share a chart this account owns, only when the user asked")
    p.add_argument("target")
    p.add_argument("--with", dest="who", nargs="+", required=True, metavar="WHO", help="account codes (npub1... or a contact link), contacts or teams")
    p.add_argument("--role", choices=["view", "edit"], default="view")
    p.set_defaults(func=cmd_share)

    p = sub.add_parser("unshare", help="take a chart away from people or teams, only when the user asked")
    p.add_argument("target")
    p.add_argument("--from", dest="who", nargs="+", required=True, metavar="WHO")
    p.set_defaults(func=cmd_unshare)

    p = sub.add_parser("leave", help="give up a chart someone else owns")
    p.add_argument("target")
    p.add_argument("--confirm", required=True, help="the chart's exact name")
    p.set_defaults(func=cmd_leave)

    p = sub.add_parser("galleries", help="this account's public galleries: their links and charts")
    p.set_defaults(func=cmd_galleries)

    p = sub.add_parser("publish", help="publish charts this account owns in a public gallery, only when the user asked")
    p.add_argument("targets", nargs="+", help="charts, by name or uuid")
    p.add_argument("--to", required=True, help="the gallery's name: an existing one gets the charts added, under the same link")
    p.set_defaults(func=cmd_publish)

    p = sub.add_parser("gallery-remove", help="take charts out of a gallery; its link stays")
    p.add_argument("gallery")
    p.add_argument("targets", nargs="+")
    p.set_defaults(func=cmd_gallery_remove)

    p = sub.add_parser("unpublish", help="end a gallery: its link stops working, only when the user asked")
    p.add_argument("gallery")
    p.add_argument("--confirm", required=True, help="the gallery's exact name")
    p.set_defaults(func=cmd_unpublish)

    p = sub.add_parser("update-galleries", help="send published charts that changed elsewhere to their galleries")
    p.set_defaults(func=cmd_update_galleries)

    p = sub.add_parser("delete", help="permanently delete a chart this identity owns, for everyone")
    p.add_argument("target")
    p.add_argument("--confirm", required=True, help="the chart's exact name")
    p.set_defaults(func=cmd_delete)

    for command in sub.choices.values():
        command.add_argument("--json", action="store_true", default=argparse.SUPPRESS, help=json_help)
    run(parser.parse_args())


def run(args):
    if args.json:
        start_json()
    if MISSING_PACKAGES:
        die(missing_packages_message(), code="missing_packages")
    try:
        args.func(args)
    except OSError as e:
        die(f"{e.filename}: {e.strerror}" if e.filename else str(e), code="file" if e.filename else "unreachable")
    except Exception as e:
        if JSON_RESULT is None:
            raise
        die(f"{type(e).__name__}: {e}", code="unexpected")
    if JSON_RESULT is not None:
        print_json(True)


if __name__ == "__main__":
    main()
