"""A chart as pieces, the units SCC sends and merges: a port of static/SCC/storage/pieces.js and series/rowIds.js.

Content is {"pieces": {key text: value}, "v": {key text: version}, "deleted": {key text: version}}."""

import copy
from decimal import Decimal
import json
import math
import re
import secrets

LINE_COLLECTIONS = ("PhaseLines", "AimLines", "CelLines", "LineCuts", "TextNotes")
FRAME_FIELDS = {
    "chart": ("chartType", "chartCapacity", "chartWindow"),
    "zoom": ("celerationZoom", "yDecades"),
    "silos": ("siloMode", "siloWidthUnits", "binDay", "Silos"),
}
NAME_FIELDS = {"member": "memberNames", "team": "teamNames"}
HEADER_FIELDS = ("chartKey", "publicKey", "shared", "acceptingEdits")
OF_OTHER_PIECES = {"series", "traceStyles", "lineStyles", "notes", *LINE_COLLECTIONS, *NAME_FIELDS.values(),
                   *(field for fields in FRAME_FIELDS.values() for field in fields)}
OUTSIDE_PIECES = {"id", "lastModified", "_schemaVersion", "_v", "_deleted", "_sections", "_protocol7", "collaborators", *HEADER_FIELDS}
# Only in the files this client writes.
PULLED = "_pulled"
UNSAFE_NAMES = {"constructor", "__defineGetter__", "__defineSetter__", "hasOwnProperty", "__lookupGetter__", "__lookupSetter__",
                "isPrototypeOf", "propertyIsEnumerable", "toString", "valueOf", "__proto__", "toLocaleString"}
RESERVED_SERIES_KEYS = {"xValues", "siloIds", "timing", "ids", "misc", *UNSAFE_NAMES}
NO_VERSION = [0, ""]
# A chart shows no more; the rest stays in its content, as in the app.
MAX_COUNT_SERIES = 50
DELETED = object()

# What a piece may hold is fixed, and the same in pieces.js: Docs/marmot-state-sync.md, Formats.
MAX_DEPTH = 32
MAX_KEY_LENGTH = 1024
MAX_VALUE_LENGTH = 256 * 1024
MAX_WHOLE = 2 ** 53 - 1
SKIP = "__SKIP__"
TYPE_OF_FIELD = {
    **dict.fromkeys(("chartName", "chartUrl", "creditColor", "ownerName", "chartType", "siloMode"), str),
    **dict.fromkeys(("containerHeight", "_createdAt", "chartCapacity", "chartWindow", "celerationZoom", "siloWidthUnits", "binDay"), float),
    **dict.fromkeys(("tags", "yDecades", "Silos"), list),
    **dict.fromkeys(("legend", "fitDefaults", "lineVisibility", "seriesVisibility", "fanOffset", "credits"), dict),
}

FLAGS = {"minuteChart", "hasTimestamps", "fanVisible", "placeZerosBelowFloor"}

ID_CHARACTERS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
ROW_ID_LENGTH = 5
ROW_ID_RANGE = len(ID_CHARACTERS) ** ROW_ID_LENGTH


def is_count_series_id(key):
    return isinstance(key, str) and key != "" and key not in RESERVED_SERIES_KEYS and not (key.isascii() and key.isdigit())


def count_series_ids(chart):
    series = chart.get("series") or {}
    return [k for k in series if is_count_series_id(k) and isinstance(series[k], list)]


# --------------------------------------------------------------------------- text as JavaScript writes it

def number_text(value):
    if isinstance(value, int) and abs(value) < 10 ** 21:
        return str(value)
    value = float(value)
    if math.isnan(value) or math.isinf(value):
        return "null"
    if value == 0:
        return "0"
    if 1e-6 <= abs(value) < 1e21:
        plain = format(Decimal(repr(value)), "f")
        return plain.rstrip("0").rstrip(".") if "." in plain else plain
    mantissa, _, exponent = repr(value).partition("e")
    return f"{mantissa}e{int(exponent):+d}"


def is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def canonical(value):
    """A value as JSON with sorted keys and only ASCII: the same text wherever it is made."""
    if isinstance(value, dict):
        # JavaScript sorts text by its UTF-16 units.
        keys = sorted(value, key=lambda key: key.encode("utf-16-be", "surrogatepass"))
        return "{" + ",".join(json.dumps(k) + ":" + canonical(value[k]) for k in keys) + "}"
    if isinstance(value, (list, tuple)):
        return "[" + ",".join(canonical(v) for v in value) + "]"
    return number_text(value) if is_number(value) else json.dumps(value)


def is_within(value, most):
    """Whether a value's canonical JSON is at most that long."""
    # JavaScript writes 1e+20 with 21 digits, the most that canonical JSON can add.
    return len(json.dumps(value, separators=(",", ":"))) * 5 <= most or len(canonical(value)) <= most


def is_plain(value, levels=MAX_DEPTH):
    """Whether every client reads the same from a value: nothing nested too deep, no infinite number, no key that means something to JavaScript."""
    if isinstance(value, float):
        return math.isfinite(value)
    if isinstance(value, int):
        return abs(value) < 2 ** 1024
    if not isinstance(value, (dict, list)):
        return True
    parts = value.values() if isinstance(value, dict) else value
    return levels > 0 and "__proto__" not in (value if isinstance(value, dict) else ()) and all(is_plain(part, levels - 1) for part in parts)


def key_text(*key):
    return json.dumps(key, separators=(",", ":"), ensure_ascii=False)


def is_row(text):
    return text.startswith('["row",')


# --------------------------------------------------------------------------- row IDs

def random_text(length):
    return "".join(secrets.choice(ID_CHARACTERS) for _ in range(length))


def row_id_number(row_id):
    number = 0
    for character in row_id:
        number = number * len(ID_CHARACTERS) + ID_CHARACTERS.index(character)
    return number


def row_id_text(number):
    text = ""
    for _ in range(ROW_ID_LENGTH):
        number, rest = divmod(number, len(ID_CHARACTERS))
        text = ID_CHARACTERS[rest] + text
    return text


def new_row_id(highest, taken):
    """An ID for a row added after every row at its time, the highest of which has the ID `highest`."""
    if highest is None:
        return row_id_text(secrets.randbelow(ROW_ID_RANGE // 2))
    room = ROW_ID_RANGE - 1 - row_id_number(highest)
    if room > 0:
        return row_id_text(row_id_number(highest) + 1 + secrets.randbelow(math.ceil(room / 1000)))
    while True:
        row_id = random_text(ROW_ID_LENGTH)
        if row_id not in taken:
            return row_id


def split_row_ids(ids):
    return [ids[i:i + ROW_ID_LENGTH] for i in range(0, len(ids or ""), ROW_ID_LENGTH)]


def give_row_ids(chart, base=None):
    """Set series.ids. A row keeps the ID it has in `base`: found by its time, and by its values where several rows share that."""
    series = chart["series"]
    known = {}
    for text, value in (pieces_of(base) if base else {}).items():
        if is_row(text):
            known.setdefault(value[0], []).append((json.loads(text)[1].rpartition(":")[2], canonical(value)))
    taken = {x: {row_id for row_id, _ in rows} for x, rows in known.items()}
    ids = []
    waiting = []
    rows = rows_of(chart)
    for i, row in enumerate(rows):
        same = next((r for r in known.get(row[0], []) if r[1] == canonical(row)), None)
        ids.append(same[0] if same else None)
        if same:
            known[row[0]].remove(same)
        else:
            waiting.append(i)
    for i in waiting:
        x = rows[i][0]
        if known.get(x):
            ids[i] = known[x].pop(0)[0]
            continue
        ids[i] = new_row_id(max(taken.get(x, ()), default=None), taken.get(x, ()))
        taken.setdefault(x, set()).add(ids[i])
    series["ids"] = "".join(ids)


# --------------------------------------------------------------------------- chart to pieces and back

def rows_of(chart):
    """Every row as [x, siloId, timing, {series: value}]."""
    series = chart.get("series") or {}
    names = count_series_ids(chart)

    def at(values, i):
        return values[i] if isinstance(values, list) and i < len(values) else None

    rows = []
    for i, x in enumerate(series.get("xValues") or []):
        silo = at(series.get("siloIds"), i)
        counts = {name: observed(at(series[name], i)) for name in names}
        rows.append([x, silo if is_silo(silo) else 0, observed(at(series.get("timing"), i)), {name: count for name, count in counts.items() if count is not None}])
    return rows


def whole(value):
    """The integer a JSON number is to JavaScript, or None: 1e3 is one too."""
    if not is_number(value) or not abs(value) <= MAX_WHOLE or value != int(value):
        return None
    return int(value)


def is_silo(value):
    return whole(value) is not None and value >= 0


def is_observed(value):
    """Whether a row may have it as a count or time."""
    return value is None or value == SKIP or is_number(value)


def observed(value):
    if isinstance(value, str) and value != SKIP:
        try:
            number = float(value)
        except ValueError:
            return None
        return number if math.isfinite(number) else None
    return value if is_observed(value) and value == value else None


def pieces_of(chart):
    """Every piece of an expanded chart whose rows have IDs."""
    pieces = {}
    for name in count_series_ids(chart):
        pieces[key_text("series", name)] = True
    for row, row_id in zip(rows_of(chart), split_row_ids((chart.get("series") or {}).get("ids"))):
        pieces[key_text("row", f"{number_text(row[0])}:{row_id}")] = row
    line_styles = chart.get("lineStyles")
    trend = (line_styles or {}).get("trend") or {}
    styles = chart.get("traceStyles") or {}
    for name in dict.fromkeys([*styles, *trend]):
        parts = {part: kept[name] for part, kept in (("styles", styles), ("trend", trend)) if isinstance(kept.get(name), dict)}
        if parts:
            pieces[key_text("style", name)] = parts
    if line_styles is not None:
        pieces[key_text("lineStyles")] = {k: v for k, v in line_styles.items() if k != "trend"}
    for collection in LINE_COLLECTIONS:
        for line_id, line in (chart.get(collection) or {}).items():
            pieces[key_text("line", collection, line_id)] = line
    for note in chart.get("notes") or []:
        pieces[key_text("note", note_id_text(note))] = note
    for part, fields in FRAME_FIELDS.items():
        present = {field: fitted(field, chart[field]) for field in fields if field in chart and fitted(field, chart[field]) is not DELETED}
        if present:
            pieces[key_text("frame", part)] = present
    for kind, field in NAME_FIELDS.items():
        for name_id, name in (chart.get(field) or {}).items():
            pieces[key_text(kind, name_id)] = name
    for field, value in chart.items():
        if field != PULLED and field not in OF_OTHER_PIECES and field not in OUTSIDE_PIECES and fitted(field, value) is not DELETED:
            pieces[key_text(field)] = fitted(field, value)
    return pieces


def note_id_text(note):
    note_id = note.get("id")
    return note_id if isinstance(note_id, str) else number_text(note_id)


def fill_note_ids(chart):
    for i, note in enumerate(chart.get("notes") or []):
        if note.get("id") is None:
            note["id"] = (note.get("timestamp") or 0) * 1000 + i


def chart_from(content):
    """The chart a content's pieces make up."""
    chart = {"series": {"xValues": [], "siloIds": [], "timing": []}}
    names, rows, notes = [], [], []
    pieces = copy.deepcopy(content["pieces"])
    for text, value in pieces.items():
        key = json.loads(text)
        kind = key[0]
        if len(key) == 3:
            chart.setdefault(key[1], {})[key[2]] = value
        elif len(key) == 1 and kind == "lineStyles":
            chart["lineStyles"] = {**value, **{k: v for k, v in chart.get("lineStyles", {}).items() if k == "trend"}}
        elif len(key) == 1:
            chart[kind] = value
        elif kind == "series":
            names.append(key[1])
        elif kind == "row":
            rows.append((value[0], key[1].rpartition(":")[2], value))
        elif kind == "style":
            if "styles" in value:
                chart.setdefault("traceStyles", {})[key[1]] = value["styles"]
            if "trend" in value:
                chart.setdefault("lineStyles", {}).setdefault("trend", {})[key[1]] = value["trend"]
        elif kind == "note":
            notes.append(value)
        elif kind == "frame":
            chart.update({field: value[field] for field in FRAME_FIELDS[key[1]] if field in value})
        else:
            chart.setdefault(NAME_FIELDS[kind], {})[key[1]] = value
    chart.setdefault("traceStyles", {})
    chart.setdefault("lineStyles", {}).setdefault("trend", {})
    chart["notes"] = sorted(notes, key=lambda n: (n.get("timestamp") or 0, n["id"] if isinstance(n.get("id"), (int, float)) else 0))
    for collection in LINE_COLLECTIONS:
        chart.setdefault(collection, {})
    names.sort(key=lambda name: (*content["v"].get(key_text("series", name), NO_VERSION), name))
    del names[MAX_COUNT_SERIES:]
    rows.sort(key=lambda row: row[:2])
    series = chart["series"]
    series["xValues"] = [x for x, _, _ in rows]
    series["siloIds"] = [value[1] for _, _, value in rows]
    series["timing"] = [value[2] for _, _, value in rows]
    series["ids"] = "".join(row_id for _, row_id, _ in rows)
    for name in names:
        series[name] = [value[3].get(name) for _, _, value in rows]
    return chart


def fits_field(field, value):
    """Whether a chart can have it there; a field this version doesn't know holds anything."""
    kind = TYPE_OF_FIELD.get(field)
    return kind is None or value is None or value is DELETED or (is_number(value) if kind is float else isinstance(value, kind))


def is_made_of(value, fields, test):
    """Whether it is an object with some of these fields and no others."""
    return isinstance(value, dict) and value != {} and all(field in fields and test(field, part) for field, part in value.items())


def fitted(field, value):
    """The value in the type the field has, or DELETED: old charts hold a few in another one."""
    if fits_field(field, value):
        return value
    kind = TYPE_OF_FIELD[field]
    if kind is str and is_number(value):
        return number_text(value)
    if kind is float and isinstance(value, str) and is_number(observed(value)):
        return observed(value)
    return {str(i): part for i, part in enumerate(value)} if kind is dict and isinstance(value, list) else DELETED


def is_known_piece(key):
    """Whether this version of the app has a use for a chart's field."""
    return len(key) > 1 or key[0] == "lineStyles" or key[0] in TYPE_OF_FIELD or key[0] in FLAGS


def is_name_piece(key):
    """Whether it names someone, which only a chart's owner does."""
    return key == ["ownerName"] or (len(key) == 2 and key[0] in NAME_FIELDS)


def is_chart_piece(key, value):
    """Whether a piece from elsewhere may be written into a chart."""
    if any(part in UNSAFE_NAMES for part in key):
        return False
    deletion = value is DELETED
    record = isinstance(value, dict)
    kind = key[0]
    if len(key) == 1:
        if kind == "lineStyles":
            return deletion or (record and "trend" not in value)
        return kind != "" and kind not in OF_OTHER_PIECES and kind not in OUTSIDE_PIECES and fits_field(kind, value)
    if len(key) == 3:
        return kind == "line" and key[1] in LINE_COLLECTIONS and key[2] != "" and (deletion or record)
    if len(key) != 2 or key[1] == "":
        return False
    name = key[1]
    if kind == "series":
        return is_count_series_id(name) and (deletion or value is True)
    if kind == "style":
        return (name == "timing" or is_count_series_id(name)) and (deletion or is_made_of(value, ("styles", "trend"), lambda _, part: isinstance(part, dict)))
    if kind == "note":
        return deletion or (record and (isinstance(value.get("id"), str) or is_number(value.get("id"))) and note_id_text(value) == name)
    if kind == "frame":
        return name in FRAME_FIELDS and is_made_of(value, FRAME_FIELDS[name], fits_field)
    if kind in NAME_FIELDS:
        return deletion or isinstance(value, str)
    if kind == "row":
        x_text, _, row_id = name.rpartition(":")
        try:
            x = float(x_text)
        except ValueError:
            return False
        if not re.fullmatch(r"[0-9A-Za-z]{5}", row_id) or math.isinf(x) or math.isnan(x) or number_text(x) != x_text:
            return False
        return deletion or (isinstance(value, list) and len(value) == 4 and is_number(value[0]) and value[0] == x and is_silo(value[1]) and is_observed(value[2])
                            and isinstance(value[3], dict) and all(is_count_series_id(series) and is_observed(count) for series, count in value[3].items()))
    return False


# --------------------------------------------------------------------------- versions and merging

def empty_content():
    return {"pieces": {}, "v": {}, "deleted": {}}


def version_in(content, text):
    return content["deleted"].get(text) or content["v"].get(text) or (NO_VERSION if text in content["pieces"] else None)


def read_version(version):
    if is_number(version) and version == 0:
        return NO_VERSION
    valid = (isinstance(version, list) and len(version) == 2 and (whole(version[0]) or 0) > 0
             and isinstance(version[1], str) and re.fullmatch(r"(?:[0-9A-Za-z]{8})?", version[1]) is not None)
    return [whole(version[0]), version[1]] if valid else None


def replaces(version, value, held_version, held_value):
    """Whether one write of a piece replaces another. At the same version the greater value decides, on every device."""
    if version != held_version:
        return version > held_version
    if value is DELETED:
        return False
    return held_value is DELETED or canonical(value) > canonical(held_value)


def set_piece(content, text, version, value):
    content["v"].pop(text, None)
    content["deleted"].pop(text, None)
    if value is DELETED:
        content["deleted"][text] = version
        content["pieces"].pop(text, None)
        return
    if version[0]:
        content["v"][text] = version
    content["pieces"][text] = value


def is_acceptable(key, value, accepts=is_chart_piece):
    """Whether a group can hold a piece: its kind of group knows it, and it isn't too large."""
    return (isinstance(key, list) and key != [] and all(isinstance(part, str) for part in key) and accepts(key, value)
            and is_within(key, MAX_KEY_LENGTH) and (value is DELETED or is_within(value, MAX_VALUE_LENGTH)))


def merge(content, pieces, deleted, accepts=is_chart_piece):
    """Keep the newer of each piece and marker, in any order of merging."""
    for key, version, value in [*pieces, *([key, version, DELETED] for key, version in deleted)]:
        version = read_version(version)
        if version is None or not is_acceptable(key, value, accepts):
            continue
        text = key_text(*key)
        held = version_in(content, text)
        if held is None or replaces(version, value, held, content["pieces"].get(text, DELETED)):
            set_piece(content, text, version, value)


def deleted_series(content):
    return {json.loads(text)[1] for text in content["deleted"] if text.startswith('["series",')}


def without_counts(row, names):
    return [*row[:3], {name: count for name, count in row[3].items() if name not in names}]


def full_state(content):
    """Every piece and marker, without the counts of deleted series: people who join later shouldn't see them."""
    gone = deleted_series(content)
    return {"pieces": [[json.loads(text), content["v"].get(text, 0), without_counts(value, gone) if gone and is_row(text) else value] for text, value in content["pieces"].items()],
            "deleted": [[json.loads(text), version] for text, version in content["deleted"].items()]}


def newer_than(content, other):
    """{key text: (version, value)} of what `content` has and `other` lacks or has at a lower version."""
    newer = {}
    for text, value in content["pieces"].items():
        version, held = version_in(content, text), version_in(other, text)
        if held is None or replaces(version, value, held, other["pieces"].get(text, DELETED)):
            newer[text] = (version, value)
    for text, version in content["deleted"].items():
        held = version_in(other, text)
        if held is None or version > held:
            newer[text] = (version, DELETED)
    return newer


def changes_between(before, after):
    """{key text: value or DELETED} of what differs between two sets of pieces."""
    changes = {}
    for text, value in after.items():
        if text in before:
            old = before[text]
            if canonical(old) == canonical(value):
                continue
            if is_row(text):
                kept = {name: v for name, v in old[3].items() if key_text("series", name) in after}
                # A row that only lost the values of a removed series isn't an edit of the row.
                if canonical([*old[:3], kept]) == canonical(value):
                    continue
        changes[text] = value
    changes.update({text: DELETED for text in before if text not in after})
    return changes


def write_own(content, changes, now_ms):
    """Write this client's changes with versions of their own. Returns {key text: (version, value)} to send."""
    gone = deleted_series(content)
    if gone:
        returned = {name for name in gone if changes.get(key_text("series", name), DELETED) is not DELETED}
        # A series that comes back has only the counts that come with it.
        old = {text: value for text, value in content["pieces"].items() if is_row(text) and text not in changes and not returned.isdisjoint(value[3])}
        changes = {**changes, **{text: without_counts(value, gone) for text, value in old.items()}}
        changes = {text: without_counts(value, gone - returned) if is_row(text) and value is not DELETED else value for text, value in changes.items()}
    highest = max((version_in(content, text)[0] for text in changes if version_in(content, text)), default=0)
    ms = max(int(now_ms), highest + 1)
    stamp = random_text(8)
    written = {}
    for text, value in changes.items():
        held = version_in(content, text)
        if value is DELETED and text not in content["pieces"]:
            continue
        if value is not DELETED and held is None and is_row(text):
            version = NO_VERSION
        else:
            version = [ms, stamp]
            # Series are shown in the order of their versions.
            ms += text.startswith('["series",')
        set_piece(content, text, version, value)
        written[text] = (version, value)
    return written


def content_of(chart):
    """The content of a chart without history: only its series have versions, which keep their order."""
    content = empty_content()
    content["pieces"] = pieces_of(chart)
    for i, name in enumerate(count_series_ids(chart)):
        content["v"][key_text("series", name)] = [i + 1, ""]
    return content
