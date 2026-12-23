"""Chart-axis and line-fitting math, mirroring the SCC app.

Ports of the x-position mapping in static/SCC/util/dates.js, the per-column
aggregation in static/SCC/series/tracePipeline.js + util/agg.js, and the fits
and bounce envelopes in static/SCC/util/fit_lines.js / lines/celLine.js.
"""

import bisect
import datetime as dt
import math
import statistics

SKIP = "__SKIP__"
Y_DECADES_MINUTE = (-3, 3)
Y_DECADES_COUNT = (0, 6)
MIN_POINTS = 5
MIN_NONZERO_POINTS = 2

METHODS = ["Theil-Sen", "Least-squares", "Quarter-intersect", "Split-middle-line", "Mean", "Median", "Power law"]
ZERO_AWARE_METHODS = ("Theil-Sen", "Quarter-intersect", "Split-middle-line", "Median")
BOUNCES = ["None", "Percentile", "Interquartile range", "Standard deviation", "90% confidence interval"]
CEL_UNIT = {"Daily": 7, "Weekly": 5, "Monthly": 6, "Yearly": 5}
COLUMNS = {"Daily": 280, "Weekly": 200, "Monthly": 240, "Yearly": 200}
CEL_PERIOD = {"Daily": "per week", "Weekly": "per month", "Monthly": "per 6 months", "Yearly": "per 5 years"}
CEL_COLORS = {"corrects": "green", "errors": "red", "timing": "orange"}


class FitError(ValueError):
    pass


class TooManyZeros(FitError):
    def __init__(self, method):
        super().__init__(f"a {'level' if method in ('Mean', 'Median') else 'trend line'} can't be placed: too many zeros"
                         " (a median it needs lands on a zero; pick dates with fewer zeros, or use Theil-Sen)")


def percentile(values, p):
    s = sorted(values)
    if not s:
        return math.nan
    idx = (p / 100) * (len(s) - 1)
    lo, hi = math.floor(idx), math.ceil(idx)
    return s[lo] if lo == hi else s[lo] + (idx - lo) * (s[hi] - s[lo])


def _first_last(pick):
    return lambda v: math.nan if len(v) <= 1 else pick(v)


AGG = {
    "median": statistics.median, "mean": statistics.fmean, "min": min, "max": max,
    "first": _first_last(lambda v: v[0]), "last": _first_last(lambda v: v[-1]),
    "sum": sum, "count": len,
    "p5": lambda v: percentile(v, 5), "p25": lambda v: percentile(v, 25),
    "p75": lambda v: percentile(v, 75), "p95": lambda v: percentile(v, 95),
    "ohlc": lambda v: v[-1],
}


def parse_date(text):
    return dt.date.fromisoformat(str(text)[:10])


def utc_day(ts):
    return dt.datetime.fromtimestamp(ts, dt.timezone.utc).date()


def js_weekday(d):
    return (d.weekday() + 1) % 7


def nearest_bin_day(d, bin_day):
    return d - dt.timedelta(days=(js_weekday(d) - bin_day + 7) % 7)


def months_between(a, b):
    return (b.year - a.year) * 12 + (b.month - a.month)


def add_months(d, n):
    m = d.month - 1 + n
    return dt.date(d.year + m // 12, m % 12 + 1, 1)


def align_start(earliest, chart_type, bin_day):
    if chart_type == "Daily":
        return earliest - dt.timedelta(days=js_weekday(earliest) or 7)
    if chart_type == "Weekly":
        return nearest_bin_day(add_months(earliest.replace(day=1), -1), bin_day)
    if chart_type == "Monthly":
        return dt.date(earliest.year - 1, 1, 1)
    return dt.date(earliest.year - (earliest.year % 10 or 10), 1, 1)


def canonical_start(stored, chart_type, bin_day):
    """The first column of a chart with a stored start date, as the app's canonicalSiloOrigin reads it."""
    text = str(stored)
    day = parse_date(text)
    if "T" in text:
        # The app stores its own local midnight, which can fall on the day before in UTC.
        day = (dt.datetime.fromisoformat(text.replace("Z", "+00:00")) + dt.timedelta(hours=12)).date()
    if chart_type == "Daily":
        return day - dt.timedelta(days=js_weekday(day))
    if chart_type == "Weekly":
        return nearest_bin_day((day + dt.timedelta(days=6)).replace(day=1), bin_day)
    if chart_type == "Monthly":
        return dt.date(day.year, 1, 1)
    return dt.date(day.year - day.year % 10, 1, 1)


class Axis:
    def __init__(self, chart_type, start, bin_day):
        self.type, self.start, self.bin_day = chart_type, start, bin_day
        self.weekly_base = (start + dt.timedelta(days=6)).replace(day=1)

    def _first_bin_of_month(self, year, month):
        return nearest_bin_day(dt.date(year, month, 7), self.bin_day)

    def x_of(self, d):
        if self.type == "Daily":
            return (d - self.start).days
        if self.type == "Monthly":
            return months_between(self.start, d)
        if self.type == "Yearly":
            return d.year - self.start.year
        b = nearest_bin_day(d, self.bin_day)
        first = self._first_bin_of_month(b.year, b.month)
        return months_between(self.weekly_base, b) * 5 + round((b - first).days / 7)

    def date_of(self, x):
        if self.type == "Daily":
            return self.start + dt.timedelta(days=x)
        if self.type == "Monthly":
            return add_months(self.start.replace(day=1), x)
        if self.type == "Yearly":
            return dt.date(self.start.year + x, 1, 1)
        month = add_months(self.weekly_base, x // 5)
        d = self._first_bin_of_month(month.year, month.month) + dt.timedelta(days=7 * (x % 5))
        return d if d.month == month.month else None


def axis_for(chart):
    chart_type = chart.get("chartType")
    if chart_type not in CEL_UNIT:
        raise FitError(f"{chart_type} charts aren't supported for line math")
    bin_day = chart.get("binDay", 1) if chart_type == "Weekly" else 1
    silo_start = ((chart.get("Silos") or [{}])[0] or {}).get("startDate")
    if silo_start:
        return Axis(chart_type, canonical_start(silo_start, chart_type, bin_day), bin_day)
    xs = chart["series"].get("xValues") or []
    if not xs:
        raise FitError("chart has no data")
    return Axis(chart_type, align_start(utc_day(min(xs)), chart_type, bin_day), bin_day)


def _whole(value):
    return int(value) if _is_number(value) and value == int(value) else None


def silo_columns(chart, silo_id):
    """How many columns a silo has, or None when the chart has no such silo."""
    unit = CEL_UNIT[chart["chartType"]]
    total = COLUMNS[chart["chartType"]] // unit
    stored = _whole(chart.get("siloWidthUnits"))
    width = total if stored is None or stored < 2 else min(total, stored) // 2 * 2
    start = silo_id * width
    return min(width, total - start) * unit if 0 <= start < total else None


def entry_columns(chart, axis):
    """The column on `axis` of each entry, None for one the app leaves off the chart: outside its own silo or on its first column."""
    chart_type, series = chart["chartType"], chart["series"]
    days = [utc_day(x) for x in series["xValues"]]
    stored = series.get("siloIds")
    stored = stored if isinstance(stored, list) else [stored] * len(days)
    silo_of = [_whole(stored[i]) or 0 if i < len(stored) else 0 for i in range(len(days))]
    starts = {s.get("id", i): s.get("startDate") for i, s in enumerate(chart.get("Silos") or []) if isinstance(s, dict)}
    silos = {}
    for silo_id in set(silo_of):
        start = starts.get(silo_id)
        first = canonical_start(start, chart_type, axis.bin_day) if start \
            else align_start(min(d for d, s in zip(days, silo_of) if s == silo_id), chart_type, axis.bin_day)
        silos[silo_id] = Axis(chart_type, first, axis.bin_day), silo_columns(chart, silo_id) or 0

    def is_drawn(day, silo_id):
        own_axis, columns = silos[silo_id]
        return 0 < own_axis.x_of(day) < columns
    return [axis.x_of(day) if is_drawn(day, silo_id) else None for day, silo_id in zip(days, silo_of)]


def count_off_chart(chart, key, date_from=None, date_to=None):
    """How many values of a series, between two dates, are entries the app leaves off the chart."""
    axis = axis_for(chart)
    lo = axis.x_of(parse_date(date_from)) if date_from else -math.inf
    hi = axis.x_of(parse_date(date_to)) if date_to else math.inf
    return sum(1 for x, column, v in zip(chart["series"]["xValues"], entry_columns(chart, axis), chart["series"][key])
               if column is None and _is_number(v) and lo <= axis.x_of(utc_day(x)) <= hi)


def series_values(chart, key):
    return chart["series"].get(key)


def series_styles(chart, key):
    return chart["traceStyles"].get(key) or {}


def y_decades(chart):
    decades = chart.get("yDecades")
    if isinstance(decades, list) and len(decades) == 2:
        return decades
    return list(Y_DECADES_MINUTE if chart.get("minuteChart") else Y_DECADES_COUNT)


def visible_floor(chart):
    return 10 ** y_decades(chart)[0]


def _aggregate(on_x, group):
    v = AGG[on_x](group)
    if len(group) == 1 and (v is None or (isinstance(v, float) and math.isnan(v))):
        v = group[0]
    return v


def _is_number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


COMBINE_OPS = {"divide": "÷", "multiply": "×", "add": "+", "subtract": "−"}


def combine_of(style):
    """The row's calculation {op, series, agg}, or None for a row of entered data."""
    c = (style or {}).get("combine")
    if isinstance(c, dict) and c.get("op") in COMBINE_OPS and isinstance(c.get("series"), str) and isinstance(c.get("agg"), str):
        return c
    return None


def combine_values(op, a, b):
    if not (_is_number(a) and _is_number(b)):
        return None
    if op == "divide":
        if b == 0:
            return None
        result = a / b
    elif op == "multiply":
        result = a * b
    elif op == "add":
        result = a + b
    else:
        result = a - b
    return result if math.isfinite(result) and result > 0 else None


def _rolling_fn(chart, across):
    if not isinstance(across, dict) or not across.get("fn"):
        return None
    fn = across["fn"]
    if fn == "sum" and chart.get("minuteChart"):
        return None
    if fn == "percentile":
        return lambda v: percentile(v, across.get("p", 50))
    return AGG.get(fn)


def rolling(xs, ys, fn, window):
    """The app's rollingWindow: the last `window` values, none where one of them is missing."""
    out = []
    for i in range(len(xs)):
        part = ys[max(0, i - window + 1):i + 1]
        if i < window - 1 or any(v is None for v in part):
            continue
        v = fn(part)
        if _is_number(v):
            out.append((xs[i], v))
    return out


def _frequencies(chart, key):
    """{x: [readings]} of a count series, by column, as the app divides counts by timing."""
    series = chart["series"]
    values, x_values, timing = series.get(key), series["xValues"], series.get("timing") or []
    minute = bool(chart.get("minuteChart"))
    columns = {}
    drawn_at = entry_columns(chart, axis_for(chart))
    for i in sorted(range(len(values)), key=lambda i: x_values[i]):
        raw = values[i]
        if raw == SKIP or drawn_at[i] is None:
            continue
        if minute:
            minutes = timing[i] if i < len(timing) else None
            freq = raw / minutes if _is_number(raw) and _is_number(minutes) and minutes else None
        else:
            freq = raw if _is_number(raw) else None
        columns.setdefault(drawn_at[i], []).append(freq)
    return columns


def _per_column(chart, key, on_x):
    """[(x, value or None)], one value per column, as a calculated row reads a row (raw as median, ohlc as close)."""
    out = []
    for x, readings in sorted(_frequencies(chart, key).items()):
        found = [f for f in readings if _is_number(f)]
        if on_x == "ohlc":
            positives = [f for f in found if f > 0]
            out.append((x, positives[-1] if positives else None))
            continue
        if on_x == "raw" or on_x not in AGG or (on_x == "sum" and chart.get("minuteChart")):
            on_x = "median"
        v = _aggregate(on_x, found) if found else None
        out.append((x, v if _is_number(v) else None))
    return out


def row_values(chart, key, agg_id, seen=None):
    """{x: value} of legend row `agg_id` of `key` as a calculated row uses it: one value per column, after its rolling.
    A calculated row in a loop, or one whose rows are gone, has none."""
    seen = set() if seen is None else seen
    if (key, agg_id) in seen:
        return None
    style = series_styles(chart, key).get(agg_id)
    if style is None or series_values(chart, key) is None or key == "timing":
        return None
    seen = seen | {(key, agg_id)}
    on_x = style.get("onXAgg") or "raw"
    own = _per_column(chart, key, on_x)
    combine = combine_of(style)
    fn = _rolling_fn(chart, style.get("acrossXAgg"))
    if not combine:
        if on_x == "ohlc" or not fn:
            return {x: v for x, v in own}
        return dict(rolling([x for x, _ in own], [v for _, v in own], fn, style["acrossXAgg"].get("window", 2)))
    other = row_values(chart, combine["series"], combine["agg"], seen)
    if other is None:
        return None
    ys = [combine_values(combine["op"], v, other[x]) if x in other else None for x, v in own]
    xs = [x for x, _ in own]
    pairs = rolling(xs, ys, fn, style["acrossXAgg"].get("window", 2)) if fn else [(x, v) for x, v in zip(xs, ys) if v is not None]
    return {x: v for x, v in pairs if _is_number(v) and v > 0}


def _record_floor(on_x, value, valued):
    """The record floor of an aggregated value of a minute chart: that of the reading it is, else 1 over the minutes aggregated alike.
    `valued` holds the column's (reading, minutes)."""
    if on_x in ("min", "max"):
        return 1 / max(t for f, t in valued if f == value)
    if on_x in ("first", "last"):
        return 1 / valued[0 if on_x == "first" else -1][1]
    return 1 / _aggregate(on_x, [t for _, t in valued])


def column_points(chart, key, agg_id, axis):
    """[(x, value, floor)] as the app fits legend row `agg_id` of `key`: every value at its real value,
    whatever the visible floor, and each zero with its record floor (1/timing on minute charts, else 1).
    Entries the app leaves off the chart are left out.
    A rolling row gives its rolled values above zero; a calculated row its calculated values."""
    values = series_values(chart, key)
    style = series_styles(chart, key).get(agg_id)
    if values is None or not style:
        raise FitError(f"no legend row {agg_id!r} for series {key!r}")
    if combine_of(style):
        calculated = row_values(chart, key, agg_id)
        if calculated is None:
            raise FitError(f"legend row {agg_id!r} of {key!r} is calculated from a row that is gone, or from itself")
        return [(x, v, None) for x, v in sorted(calculated.items())]
    series = chart["series"]
    x_values = series["xValues"]
    timing = series.get("timing") or []
    minute = bool(chart.get("minuteChart")) and key != "timing"
    on_x = style.get("onXAgg") or "raw"
    if on_x == "sum" and chart.get("minuteChart"):
        on_x = "raw"

    columns = {}
    drawn_at = entry_columns(chart, axis)
    for i in sorted(range(len(values)), key=lambda i: x_values[i]):
        raw = values[i]
        if raw == SKIP or isinstance(raw, (str, bool)) or drawn_at[i] is None:
            continue
        minutes = 1
        if key == "timing":
            freq = 1 / raw if _is_number(raw) and raw else None
        elif minute:
            minutes = timing[i] if i < len(timing) else None
            freq = raw / minutes if _is_number(raw) and _is_number(minutes) and minutes else None
        else:
            freq = raw if _is_number(raw) else None
        columns.setdefault(drawn_at[i], []).append((freq, minutes))

    points = []
    for x in sorted(columns):
        rows = columns[x]
        readings = [f for f, _ in rows if f is not None and math.isfinite(f)]
        if on_x == "ohlc":
            positives = [f for f in readings if f > 0]
            if positives:
                points.append((x, positives[-1], None))
            continue
        if on_x == "raw" or on_x not in AGG:
            candidates = [(f, 1 / t if minute and _is_number(t) and t else (1 if not minute else None))
                          for f, t in rows if f is not None and math.isfinite(f)]
        elif readings:
            v = _aggregate(on_x, readings)
            valued = [(f, t) for f, t in rows if f is not None and math.isfinite(f)]
            candidates = [(v, _record_floor(on_x, v, valued) if minute else 1)]
        else:
            candidates = []
        for v, floor in candidates:
            if not _is_number(v) or v < 0:
                continue
            if v > 0:
                points.append((x, v, None))
            elif floor is not None and math.isfinite(floor) and floor > 0:
                points.append((x, 0, floor))
    fn = _rolling_fn(chart, style.get("acrossXAgg"))
    if fn and on_x != "ohlc":
        if on_x == "raw" or on_x not in AGG:
            own = [(x, f if _is_number(f) and f > 0 else None) for x in sorted(columns) for f, _ in columns[x]]
        else:
            value_at = {x: v for x, v, _ in points if v > 0}
            own = [(x, value_at.get(x)) for x in sorted(columns)]
        rolled = rolling([x for x, _ in own], [v for _, v in own], fn, style["acrossXAgg"].get("window", 2))
        return [(x, v, None) for x, v in rolled if v > 0]
    return points


def plotted_points(chart, key, agg_id, axis):
    """[(x, value)] as the app plots legend row `agg_id` of `key`, zeros left out."""
    return [(x, v) for x, v, _ in column_points(chart, key, agg_id, axis) if v > 0]


def theil_sen(x, y):
    slopes = [(y[j] - y[i]) / (x[j] - x[i]) for i in range(len(x)) for j in range(i + 1, len(x)) if x[j] != x[i]]
    if not slopes:
        return None
    slope = statistics.median(slopes)
    return slope, statistics.median([yi - slope * xi for xi, yi in zip(x, y)])


def least_squares(x, y):
    n, sx, sy = len(x), sum(x), sum(y)
    sxy, sxx = sum(a * b for a, b in zip(x, y)), sum(a * a for a in x)
    denom = n * sxx - sx * sx
    if denom == 0:
        return None
    slope = (n * sxy - sx * sy) / denom
    return slope, (sy - slope * sx) / n


def quarter_intersect(x, y):
    mx = statistics.median(x)
    left = [(a, b) for a, b in zip(x, y) if a < mx]
    right = [(a, b) for a, b in zip(x, y) if a > mx]
    if not left or not right:
        return None
    x1, y1 = statistics.median([a for a, _ in left]), statistics.median([b for _, b in left])
    x2, y2 = statistics.median([a for a, _ in right]), statistics.median([b for _, b in right])
    if x2 == x1:
        return None
    slope = (y2 - y1) / (x2 - x1)
    return slope, y1 - slope * x1


def split_middle(x, y):
    base = quarter_intersect(x, y)
    if not base:
        return None
    slope, intercept = base
    return slope, intercept + statistics.median([yi - (slope * xi + intercept) for xi, yi in zip(x, y)])


def _count_below(sorted_values, t, inclusive):
    return (bisect.bisect_right if inclusive else bisect.bisect_left)(sorted_values, t)


def _kendall_balance(two_sided, up_to, down_from):
    two, up, down = sorted(two_sided), sorted(up_to), sorted(down_from)

    def score_after(t):
        return ((len(two) - _count_below(two, t, True)) - _count_below(two, t, True)
                + (len(up) - _count_below(up, t, True)) - _count_below(down, t, True))

    def score_before(t):
        return ((len(two) - _count_below(two, t, False)) - _count_below(two, t, False)
                + (len(up) - _count_below(up, t, False)) - _count_below(down, t, False))

    breaks = sorted(set(two) | set(up) | set(down))
    if not breaks:
        return None
    lo = hi = None
    if two or up:
        a, b = 0, len(breaks) - 1
        while a < b:
            mid = (a + b) // 2
            if score_after(breaks[mid]) <= 0:
                b = mid
            else:
                a = mid + 1
        lo = breaks[a]
    if two or down:
        a, b = 0, len(breaks) - 1
        while a < b:
            mid = (a + b + 1) // 2
            if score_before(breaks[mid]) >= 0:
                a = mid
            else:
                b = mid - 1
        hi = breaks[a]
    if lo is not None and hi is not None:
        return (lo + hi) / 2
    return lo if lo is not None else hi


def _median_with_zeros(values, zero_floors):
    if not zero_floors:
        return statistics.median(values) if values else None
    return _kendall_balance(values, [], zero_floors)


def _placed_median(values, zero_floors):
    if not zero_floors:
        return statistics.median(values) if values else None
    at_floor = statistics.median(list(values) + list(zero_floors))
    far_below = statistics.median(list(values) + [-math.inf] * len(zero_floors))
    return at_floor if at_floor == far_below else None


def _line_height_with_zeros(x, y, zero_x, zero_floors, slope, intercept):
    return _median_with_zeros([yi - (slope * xi + intercept) for xi, yi in zip(x, y)],
                              [f - (slope * zx + intercept) for zx, f in zip(zero_x, zero_floors)])


def _theil_sen_with_zeros(x, y, zero_x, zero_floors):
    pair_slopes = [(y[j] - y[i]) / (x[j] - x[i]) for i in range(len(x)) for j in range(i + 1, len(x)) if x[j] != x[i]]
    forward, backward = [], []
    for zx, f in zip(zero_x, zero_floors):
        for xj, yj in zip(x, y):
            dx = xj - zx
            if dx > 0:
                forward.append((yj - f) / dx)
            elif dx < 0:
                backward.append((yj - f) / dx)
    slope = _kendall_balance(pair_slopes, forward, backward)
    if slope is None:
        return None
    intercept = _line_height_with_zeros(x, y, zero_x, zero_floors, slope, 0)
    return None if intercept is None else (slope, intercept)


def _quarter_intersect_with_zeros(x, y, zero_x, zero_floors, method):
    mid_x = statistics.median(list(x) + list(zero_x))

    def half(keep):
        return ([a for a in x if keep(a)] + [a for a in zero_x if keep(a)],
                [b for a, b in zip(x, y) if keep(a)],
                [f for a, f in zip(zero_x, zero_floors) if keep(a)])
    first, second = half(lambda a: a < mid_x), half(lambda a: a > mid_x)
    if not first[0] or not second[0]:
        return None
    x1, x2 = statistics.median(first[0]), statistics.median(second[0])
    if x2 == x1:
        return None
    y1, y2 = _placed_median(first[1], first[2]), _placed_median(second[1], second[2])
    if y1 is None or y2 is None:
        raise TooManyZeros(method)
    slope = (y2 - y1) / (x2 - x1)
    return slope, y1 - slope * x1


def fit_with_zeros(x, y, zero_x, zero_floors, method):
    """Fit a line to log10 values that include zeros, without putting any number in place of a zero.

    A zero has no log, so a fit must either drop it, substitute a number for it (Avanza: half the
    floor) or treat it as "somewhere below the floor", the floor being 1 / minutes on Count Per
    Minute and 1 on Simple Count. Theil-Sen, Quarter-intersect, Split-middle-line and Median do the
    last: Theil-Sen is the Akritas-Theil-Sen estimator (Akritas, Murphy & LaValley 1995), the slope
    where Kendall's S between x and the residuals is zero, a pair voting only when its order is
    certain, the middle of the range when S is zero over a range; its height puts a zero below each
    value at or above its floor. Quarter-intersect, Split-middle-line and Median refuse when one of
    their medians lands on a zero (TooManyZeros). Least-squares, Mean and Power law drop zeros.

    Daily counts 2, 8, 0.
    Today the zero is dropped, leaving only 2 → 8: rising ×4 a day, plainly wrong since the count ended at zero.
    Substituting a number gives an answer that depends on the number: 0.5 → falling ÷2 a day, 0.1 → ÷4.5 a day, 0.01 → faster still.
    Zero-aware: Theil-Sen takes the middle of the slopes between pairs of days:
    - day 1 → 2 (2 → 8): rising ×4 a day, exact
    - day 2 → 3 (8 → 0): falling at least ÷8 a day, since 0 is below 1
    - day 1 → 3 (2 → 0): falling at least ÷1.4 a day
    Whatever the zero really was, the middle slope lies between ÷1.4 and ÷8 a day; the method takes the middle of that range, ÷3.4 a day.

    `y` is log10 of the values above zero, `zero_floors` log10 of each zero's floor. Returns
    (slope, intercept) or None; raises TooManyZeros.
    """
    if len(x) + len(zero_x) < MIN_POINTS or len(x) < MIN_NONZERO_POINTS:
        return None
    if method == "Theil-Sen":
        return _theil_sen_with_zeros(x, y, zero_x, zero_floors)
    if method in ("Quarter-intersect", "Split-middle-line"):
        base = _quarter_intersect_with_zeros(x, y, zero_x, zero_floors, method)
        if not base or method == "Quarter-intersect":
            return base
        slope, intercept = base
        shift = _placed_median([yi - (slope * xi + intercept) for xi, yi in zip(x, y)],
                               [f - (slope * zx + intercept) for zx, f in zip(zero_x, zero_floors)])
        if shift is None:
            raise TooManyZeros(method)
        return slope, intercept + shift
    if method == "Median":
        level = _placed_median(y, zero_floors)
        if level is None:
            raise TooManyZeros(method)
        return 0.0, level
    return None


STRAIGHT_FITS = {
    "Theil-Sen": theil_sen, "Least-squares": least_squares, "Quarter-intersect": quarter_intersect,
    "Split-middle-line": split_middle,
    "Mean": lambda _x, y: (0.0, statistics.fmean(y)),
    "Median": lambda _x, y: (0.0, statistics.median(y)),
}


GOLDEN = (math.sqrt(5) - 1) / 2
QUANTILE_SEARCH_STEPS = 200
MAX_BANDS = 4
BAND_SHAPES = ("fixed", "fitted")
POWER_LAW_FITS = ("Theil-Sen", "Least-squares")


def _quantile_loss(x, y, q, slope):
    residuals = [yi - slope * xi for xi, yi in zip(x, y)]
    ordered = sorted(residuals)
    intercept = ordered[min(len(ordered) - 1, max(0, math.ceil(len(ordered) * q) - 1))]
    loss = sum(q * (r - intercept) if r >= intercept else (q - 1) * (r - intercept) for r in residuals)
    return loss, intercept


def quantile_fit(x, y, q):
    """(slope, intercept) of the line below which a share q of the points lie, as the app's quantileFit finds it."""
    if len(x) < MIN_POINTS:
        return None
    centre = least_squares(x, y)
    if not centre:
        return None
    scale = (max(y) - min(y)) / ((max(x) - min(x)) or 1) or 1
    a, b = centre[0] - 10 * scale, centre[0] + 10 * scale
    c, d = b - GOLDEN * (b - a), a + GOLDEN * (b - a)
    fc, fd = _quantile_loss(x, y, q, c)[0], _quantile_loss(x, y, q, d)[0]
    for _ in range(QUANTILE_SEARCH_STEPS):
        if fc <= fd:
            b, d, fd = d, c, fc
            c = b - GOLDEN * (b - a)
            fc = _quantile_loss(x, y, q, c)[0]
        else:
            a, c, fc = c, d, fd
            d = a + GOLDEN * (b - a)
            fd = _quantile_loss(x, y, q, d)[0]
    slope = (a + b) / 2
    return slope, _quantile_loss(x, y, q, slope)[1]


def bounce_bounds(residuals, envelope, lower, upper):
    if envelope == "None":
        return None
    if envelope == "Percentile":
        return percentile(residuals, upper), percentile(residuals, lower)
    if envelope == "Interquartile range":
        return percentile(residuals, 75), percentile(residuals, 25)
    mean, sd = statistics.fmean(residuals), statistics.pstdev(residuals)
    if envelope == "Standard deviation":
        return mean + sd, mean - sd
    se = 1.645 * sd / math.sqrt(len(residuals))
    return mean + se, mean - se


def celeration_label(slope, chart_type, with_period=True):
    cel = 10 ** (slope * CEL_UNIT[chart_type])
    factor = f"{(cel if cel >= 1 else 1 / cel):.2f}"
    rate = ("÷" if cel < 1 and factor != "1.00" else "×") + factor
    return f"{rate} {CEL_PERIOD[chart_type]}" if with_period else rate


def bounce_label(entry):
    """The band's reach above and below the line, as the app labels it, or None without a band."""
    upper, lower = entry.get("bounceUpperOffset"), entry.get("bounceLowerOffset")
    if entry.get("bounceEnvelope", "None") == "None" or upper is None or lower is None:
        return None

    def factor(offset):
        return f"{'÷' if offset < 0 else '×'}{10 ** abs(offset):.2f}"
    return f"up {factor(upper)} / down {factor(lower)}"


def _split_zeros(points):
    above = [(x, math.log10(v)) for x, v, _ in points if v > 0]
    zeros = [(x, math.log10(f)) for x, v, f in points if v == 0]
    return [p[0] for p in above], [p[1] for p in above], [z[0] for z in zeros], [z[1] for z in zeros]


def recent_celeration(chart, key, axis):
    """Theil-Sen celeration of row 0 over the chart's default visible window, or None."""
    try:
        points = column_points(chart, key, "0", axis)
    except FitError:
        return None
    if not points:
        return None
    window_start = points[-1][0] - (chart.get("chartWindow") or 140)
    points = [p for p in points if p[0] >= window_start][-1500:]
    x, y, zero_x, zero_floors = _split_zeros(points)
    if len(points) < MIN_POINTS or len(x) < MIN_NONZERO_POINTS:
        return None
    result = fit_with_zeros(x, y, zero_x, zero_floors, "Theil-Sen") if zero_x else theil_sen(x, y)
    return (celeration_label(result[0], chart["chartType"]), len(points)) if result else None


def build_cel_entry(chart, key, agg_id="0", method="Theil-Sen", bounce="None", lower=5, upper=95,
                    date_from=None, date_to=None, forecast=0, origin=None, line_id=0,
                    extra_bands=(), band_shape="fixed", band_shading="lines", power_fit="Theil-Sen"):
    """Return (entry, power_law_origin_or_None, entry_count) for a CelLines entry.

    Theil-Sen, Quarter-intersect, Split-middle-line and Median count zeros (see fit_with_zeros);
    the other methods leave them out and the entry records how many in `zerosLeftOut`."""
    axis = axis_for(chart)
    points = column_points(chart, key, agg_id, axis)
    if date_from:
        points = [p for p in points if p[0] >= axis.x_of(parse_date(date_from))]
    if date_to:
        points = [p for p in points if p[0] <= axis.x_of(parse_date(date_to))]
    power = method == "Power law"
    origin_date, up_to_origin = None, 0
    if power:
        origin_date = parse_date(origin or (chart.get("fitDefaults", {}).get("Power law") or {}).get("origin") or axis.start.isoformat())
        after = [p for p in points if axis.date_of(p[0]) > origin_date]
        up_to_origin = sum(1 for p in points if p[1] > 0) - sum(1 for p in after if p[1] > 0)
        points = after
    x, y, zero_x, zero_floors = _split_zeros(points)
    with_zeros = method in ZERO_AWARE_METHODS
    found = len(x) + (len(zero_x) if with_zeros else 0)
    if found < MIN_POINTS:
        if found + up_to_origin >= MIN_POINTS:
            raise FitError("fewer than 5 points fall after the power-law origin")
        off_chart = count_off_chart(chart, key, date_from, date_to)
        left_out = (f" ({len(zero_x)} zeros left out by {method})" if zero_x and not with_zeros else "") \
            + (f" ({off_chart} more outside the chart)" if off_chart else "")
        raise FitError(f"only {found} entries in range{left_out}; at least {MIN_POINTS} are needed")
    if len(x) < MIN_NONZERO_POINTS:
        raise FitError(f"at least {MIN_NONZERO_POINTS} entries above zero are needed")

    if power:
        def fit_x(xi):
            day = axis.date_of(xi)
            days = (day - origin_date).days if day else 0
            return math.log10(days) if days > 0 else None

        fit_power = least_squares if power_fit == "Least-squares" else theil_sen
        result = fit_power([fit_x(xi) for xi in x], y)

        def predict(xi):
            return result[0] * fit_x(xi) + result[1]
    else:
        result = fit_with_zeros(x, y, zero_x, zero_floors, method) if with_zeros and zero_x \
            else STRAIGHT_FITS[method](x, y)

        def fit_x(xi):
            return xi

        def predict(xi):
            return result[0] * xi + result[1]
    if not result:
        raise FitError("the fit failed (all points share one x-position?)")
    slope, intercept = result

    fitted_x = x + zero_x if with_zeros else x
    first_x, last_x = min(fitted_x), max(fitted_x) + forecast
    level = method in ("Mean", "Median")
    uses_bands = bounce == "Percentile" and (extra_bands or band_shape == "fitted" or band_shading == "shaded")
    fitted = band_shape == "fitted" and not level
    bands, forecast_cut = None, None
    if uses_bands:
        fx = [(fit_x(xi), yi) for xi, yi in zip(x, y)]
        fx = [(a, b) for a, b in fx if a is not None]
        bx, by = [a for a, _ in fx], [b for _, b in fx]
        residuals = [yi - (slope * xi + intercept) for xi, yi in zip(bx, by)]
        bands = []
        for lo, up in [(lower, upper), *[tuple(pair) for pair in extra_bands]]:
            if fitted:
                lo, up = min(99, max(1, lo)), min(99, max(1, up))
                lower_fit, upper_fit = quantile_fit(bx, by, lo / 100), quantile_fit(bx, by, up / 100)
                if not lower_fit or not upper_fit:
                    raise FitError("a band could not be fitted")
            else:
                lower_fit = (slope, intercept + percentile(residuals, lo))
                upper_fit = (slope, intercept + percentile(residuals, up))
            bands.append({"lower": lo, "upper": up,
                          "lowerFit": {"slope": lower_fit[0], "intercept": lower_fit[1]},
                          "upperFit": {"slope": upper_fit[0], "intercept": upper_fit[1]}})
        if fitted and forecast > 0:
            edges = [e for band in bands for e in (band["lowerFit"], band["upperFit"])]

            def heights(xi):
                at = fit_x(xi)
                return None if at is None else [e["slope"] * at + e["intercept"] for e in edges]
            end = max(fitted_x)
            start = heights(end)
            for xi in range(math.floor(end) + 1, last_x + 1):
                now = heights(xi)
                if now is None:
                    continue
                sign = lambda v: (v > 0) - (v < 0)
                if any(sign(start[i] - start[j]) != sign(now[i] - now[j]) for i in range(len(edges)) for j in range(i + 1, len(edges))):
                    last_x = max(end, xi - 1)
                    while last_x > end and not axis.date_of(last_x):
                        last_x -= 1
                    forecast = last_x - end
                    forecast_cut = axis.date_of(last_x)
                    break
    date1, date2 = axis.date_of(first_x), axis.date_of(last_x)
    if not date1 or not date2:
        raise FitError("the line's end falls in a weekly dead zone; change --forecast by one")

    bounds = bounce_bounds([yi - predict(xi) for xi, yi in zip(x, y)], bounce, lower, upper)
    if power:
        text = f"Power law: b={slope:.2f}"
    elif method in ("Mean", "Median"):
        text = f"{method}: {10 ** intercept:.4g}"
    else:
        text = f"{method}: {celeration_label(slope, chart['chartType'], with_period=False)}"

    color = CEL_COLORS.get(key, "black")
    fit_params = {"slope": slope, "intercept": intercept}
    if power:
        fit_params["origin"] = origin_date.isoformat()
    entry = {
        "id": line_id, "seriesKey": key, "aggId": agg_id,
        "date1": date1.isoformat(), "siloId1": 0, "y1": 10 ** predict(first_x),
        "date2": date2.isoformat(), "siloId2": 0, "y2": 10 ** predict(last_x),
        "fitParams": fit_params, "fitMethod": method,
        "bounceEnvelope": bounce, "bouncePercentileLower": lower, "bouncePercentileUpper": upper,
        "forecast": forecast,
        "bounceUpperY1": None, "bounceUpperY2": None, "bounceLowerY1": None, "bounceLowerY2": None,
        "bounceUpperOffset": bounds[0] if bounds else None,
        "bounceLowerOffset": bounds[1] if bounds else None,
        "text": text,
        "style": {"color": color, "width": 2, "dash": "solid",
                  "bounceColor": color, "bounceWidth": 1, "bounceDash": "dot", "labelPosition": "middle"},
        "shapeIndices": [], "annotationIndex": None,
    }
    if zero_x and not with_zeros:
        entry["zerosLeftOut"] = len(zero_x)
    if power and power_fit == "Least-squares":
        entry["powerLawFit"] = "Least-squares"
    if bands:
        entry.update({"bands": bands, "bandShape": "fitted" if fitted else "fixed",
                      "bandShading": "shaded" if band_shading == "shaded" else "lines"})
    if forecast_cut:
        entry["_forecastCut"] = forecast_cut.isoformat()
    if bounds and not power:
        entry["bounceUpperY1"] = 10 ** (predict(first_x) + bounds[0])
        entry["bounceUpperY2"] = 10 ** (predict(last_x) + bounds[0])
        entry["bounceLowerY1"] = 10 ** (predict(first_x) + bounds[1])
        entry["bounceLowerY2"] = 10 ** (predict(last_x) + bounds[1])
    return entry, (origin_date.isoformat() if power else None), found
