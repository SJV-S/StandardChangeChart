"""Trend fits with zeros and below the visible floor, as the app fits them (static/SCC/util/fit_lines.js)."""
import json
import math
import os
import random
import shutil
import statistics
import subprocess
import unittest

import sccmath

L = math.log10
START = 1767225600 + 43200  # 2026-01-01 noon UTC, a Thursday
REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), *[os.pardir] * 5))
FIT_LINES = os.path.join(REPO, "static", "SCC", "util", "fit_lines.js")
ENGINE_SERIES = os.path.join(REPO, "static", "SCC", "engine", "series.js")


def chart(values, method_row="raw", minute=False, timing=None, y_decades=None):
    c = {
        "chartType": "Daily", "minuteChart": minute,
        "Silos": [{"startDate": "2025-12-28"}],
        "series": {"xValues": [START + 86400 * i for i in range(len(values))], "corrects": list(values),
                   "timing": list(timing) if timing else [None] * len(values)},
        "traceStyles": {"corrects": {"0": {"onXAgg": method_row}}},
    }
    if y_decades:
        c["yDecades"] = y_decades
    return c


def weekly(entry):
    return 10 ** (entry["fitParams"]["slope"] * 7)


class ZeroAwareFits(unittest.TestCase):
    def test_kendall_balance_is_the_median_without_zeros(self):
        rng = random.Random(4)
        for n in range(1, 40):
            values = [rng.choice([rng.random(), 0.5, 0.25]) for _ in range(n)]
            self.assertEqual(sccmath._kendall_balance(values, [], []), statistics.median(values))

    def test_no_zeros_is_unchanged(self):
        values = [3, 5, 4, 8, 7, 12, 10, 15, 14]
        entry, _, count = sccmath.build_cel_entry(chart(values), "corrects")
        x = list(range(4, 4 + len(values)))
        self.assertEqual((entry["fitParams"]["slope"], entry["fitParams"]["intercept"]),
                         sccmath.theil_sen(x, [L(v) for v in values]))
        self.assertEqual(count, len(values))
        self.assertNotIn("zerosLeftOut", entry)
        for method in ("Quarter-intersect", "Split-middle-line", "Median"):
            entry, _, _ = sccmath.build_cel_entry(chart(values), "corrects", method=method)
            expected = sccmath.STRAIGHT_FITS[method](x, [L(v) for v in values])
            self.assertEqual((entry["fitParams"]["slope"], entry["fitParams"]["intercept"]), expected)

    def test_docstring_example_2_8_0(self):
        slope, _ = sccmath._theil_sen_with_zeros([1, 2], [L(2), L(8)], [3], [0.0])
        self.assertAlmostEqual(slope, (L(1 / 8) + L(1 / 2) / 2) / 2)
        self.assertEqual(round(10 ** -slope, 1), 3.4)
        self.assertEqual(round(10 ** (L(2) / 2), 1), 1.4)
        for substitute, per_day in ((0.5, 2.0), (0.1, 4.47)):
            slope, _ = sccmath.theil_sen([1, 2, 3], [L(2), L(8), L(substitute)])
            self.assertAlmostEqual(10 ** -slope, per_day, places=2)

    def test_research_series(self):
        cases = {"A": ([3, 1, 0, 0, 0], 1 / 2187), "D": ([8, 6, 5, 3, 2, 1, 0, 0, 0], 1 / 17.09),
                 "B": ([12, 8, 0, 15, 10, 0, 9, 14, 11, 0, 13, 10], 1.058),
                 "C": ([0, 0, 1, 0, 2, 3, 2, 5, 4, 8], 8.24)}
        for name, (values, rate) in cases.items():
            with self.subTest(series=name):
                entry, _, count = sccmath.build_cel_entry(chart(values), "corrects")
                self.assertEqual(count, len(values))
                self.assertAlmostEqual(weekly(entry) / rate, 1, places=2)
                self.assertEqual(entry["date2"], f"2026-01-{len(values):02d}")

    def test_zeros_count_toward_five_but_two_must_be_above_zero(self):
        with self.assertRaisesRegex(sccmath.FitError, "above zero"):
            sccmath.build_cel_entry(chart([3, 0, 0, 0, 0]), "corrects")
        with self.assertRaisesRegex(sccmath.FitError, r"only 3 entries .*2 zeros left out"):
            sccmath.build_cel_entry(chart([3, 1, 0, 2, 0]), "corrects", method="Least-squares")

    def test_median_landing_on_a_zero_is_refused(self):
        with self.assertRaisesRegex(sccmath.FitError, "a level can't be placed: too many zeros"):
            sccmath.build_cel_entry(chart([3, 1, 0, 0, 0]), "corrects", method="Median")
        with self.assertRaisesRegex(sccmath.FitError, "a level can't be placed"):
            sccmath.build_cel_entry(chart([3, 1, 0, 0, 2, 0]), "corrects", method="Median")
        for method in ("Quarter-intersect", "Split-middle-line"):
            with self.subTest(method=method), self.assertRaisesRegex(sccmath.FitError, "a trend line can't be placed: too many zeros"):
                sccmath.build_cel_entry(chart([3, 1, 0, 0, 0]), "corrects", method=method)
        entry, _, _ = sccmath.build_cel_entry(chart([3, 1, 0, 0, 0]), "corrects")
        self.assertAlmostEqual(weekly(entry) * 2187, 1, places=2)

    def test_median_above_the_zeros_is_placed(self):
        entry, _, _ = sccmath.build_cel_entry(chart([3, 1, 1, 0, 0]), "corrects", method="Median")
        self.assertEqual(entry["fitParams"]["intercept"], 0.0)
        entry, _, _ = sccmath.build_cel_entry(chart([4, 0, 6, 0, 5, 7, 0, 8]), "corrects", method="Median")
        self.assertEqual(entry["fitParams"]["intercept"], (L(4) + L(5)) / 2)
        entry, _, _ = sccmath.build_cel_entry(chart([12, 8, 0, 15, 10, 0, 9, 14, 11, 0, 13, 10]), "corrects",
                                              method="Quarter-intersect")
        self.assertAlmostEqual(entry["fitParams"]["slope"], (L(11) - L(8)) / 12)

    def test_least_squares_and_mean_leave_zeros_out_and_say_so(self):
        values = [4, 0, 6, 0, 5, 7, 0, 8]
        for method in ("Least-squares", "Mean", "Power law"):
            with self.subTest(method=method):
                entry, _, count = sccmath.build_cel_entry(chart(values), "corrects", method=method)
                self.assertEqual(entry["zerosLeftOut"], 3)
                self.assertEqual(count, 5)

    def test_values_below_visible_floor_are_fitted(self):
        values = [9, 7, 5, 4, 3, 2, 2, 1]
        base, _, _ = sccmath.build_cel_entry(chart(values), "corrects")
        for method in sccmath.METHODS:
            with self.subTest(method=method):
                low, _, _ = sccmath.build_cel_entry(chart(values), "corrects", method=method)
                cropped, _, count = sccmath.build_cel_entry(chart(values, y_decades=[1, 6]), "corrects", method=method)
                self.assertEqual(cropped["fitParams"], low["fitParams"])
                self.assertEqual(count, len(values))
        self.assertLess(weekly(base), 1)

    def test_minute_chart_zero_floor_is_one_over_minutes(self):
        points = sccmath.column_points(chart([5, 0, 3], minute=True, timing=[1, 10, 2]), "corrects",
                                       "0", sccmath.axis_for(chart([5, 0, 3])))
        self.assertEqual(points, [(4, 5.0, None), (5, 0.0, 0.1), (6, 1.5, None)])

    def test_median_aggregation_landing_on_zero_is_a_zero(self):
        c = chart([0, 0, 4, 2, 3, 5, 4])
        c["series"]["xValues"][1] = c["series"]["xValues"][0] + 60
        c["traceStyles"]["corrects"]["0"]["onXAgg"] = "median"
        points = sccmath.column_points(c, "corrects", "0", sccmath.axis_for(c))
        self.assertEqual(points[0], (4, 0, 1))
        self.assertEqual(len(points), 6)


    def test_a_zero_has_the_floor_of_the_reading_it_came_from(self):
        cases = {"min": ([0, 5, 0], [10, 1, 100], 1 / 100), "first": ([0, 5], [10, 1], 1 / 10), "last": ([5, 0], [10, 2], 1 / 2),
                 "max": ([0, 0], [10, 20], 1 / 20), "median": ([0, None, 0], [10, 1, 10], 1 / 10), "mean": ([0, "__SKIP__", 0, None], [20, 1, 40, 1], 1 / 30)}
        for on_x, (values, timing, floor) in cases.items():
            with self.subTest(on_x=on_x):
                c = chart(values, on_x, minute=True, timing=timing)
                c["series"]["xValues"] = [START + i for i in range(len(values))]
                self.assertEqual(sccmath.column_points(c, "corrects", "0", sccmath.axis_for(c)), [(4, 0, floor)])

    def test_flat_data_never_read_as_falling(self):
        for slope in (0, 1e-17, -1e-17, -0.0002):
            self.assertEqual(sccmath.celeration_label(slope, "Daily", with_period=False), "×1.00")
        self.assertEqual(sccmath.celeration_label(-0.001, "Daily", with_period=False), "÷1.02")


class OffTheChart(unittest.TestCase):
    def test_a_trend_uses_only_entries_on_the_chart(self):
        values = [10 * 1.01 ** i for i in range(274)] + [1] * 60
        entry, _, count = sccmath.build_cel_entry(chart(values), "corrects")
        self.assertEqual((count, entry["date1"], entry["date2"]), (276, "2026-01-01", "2026-10-03"))
        self.assertGreater(weekly(entry), 1)
        self.assertEqual(sccmath.count_off_chart(chart(values), "corrects"), 58)
        self.assertEqual(sccmath.count_off_chart(chart(values), "corrects", date_to="2026-10-05"), 2)

    def test_entries_up_to_the_first_column_are_left_out(self):
        c = chart([5, None, "__SKIP__", 4, 3, 2, 6, 7])
        c["Silos"][0]["startDate"] = "2026-01-04"
        self.assertEqual([x for x, _, _ in sccmath.column_points(c, "corrects", "0", sccmath.axis_for(c))], [1, 2, 3, 4])
        self.assertEqual(sccmath.count_off_chart(c, "corrects"), 2)
        self.assertEqual(list(sccmath.row_values(c, "corrects", "0")), [1, 2, 3, 4])
        with self.assertRaisesRegex(sccmath.FitError, r"only 4 entries in range \(2 more outside the chart\)"):
            sccmath.build_cel_entry(c, "corrects")

    def test_entries_are_judged_by_their_own_silo(self):
        c = chart([1, 2, 3, 4, 5, 6])
        c.update(siloWidthUnits=20, Silos=[{"id": 0, "startDate": "2025-12-28"}, {"id": 1, "startDate": "2026-01-04"}])
        c["series"]["siloIds"] = [0, 0, 1, 1, 1, 2]
        points = sccmath.column_points(c, "corrects", "0", sccmath.axis_for(c))
        self.assertEqual([v for _, v, _ in points], [1, 2, 5])

    def test_a_power_law_leaves_out_entries_up_to_its_origin(self):
        c = chart([5, 0, 4, 1, 2, 3, 4, 5, 6])
        for fit in sccmath.POWER_LAW_FITS:
            entry, origin, count = sccmath.build_cel_entry(c, "corrects", method="Power law", origin="2026-01-03", power_fit=fit)
            self.assertEqual((origin, count, entry["date1"]), ("2026-01-03", 6, "2026-01-04"))
            self.assertNotIn("zerosLeftOut", entry)
            self.assertAlmostEqual(entry["fitParams"]["slope"], 1)
        with self.assertRaisesRegex(sccmath.FitError, "after the power-law origin"):
            sccmath.build_cel_entry(c, "corrects", method="Power law", origin="2026-01-06")


@unittest.skipUnless(shutil.which("node") and os.path.exists(FIT_LINES), "needs node and the app source")
class SameAsTheApp(unittest.TestCase):
    @staticmethod
    def python_fit(c, meth):
        try:
            r = sccmath.fit_with_zeros(c["x"], c["y"], c["zx"], c["zf"], meth)
        except sccmath.TooManyZeros:
            return "too-many-zeros"
        return list(r) if r else None

    def test_js_and_python_agree(self):
        rng = random.Random(7)
        cases = []
        for _ in range(60):
            n = rng.randint(5, 30)
            values = [rng.choice([0, 0, 1, 2, 3, 5, 8, 13, 0.5, 40]) for _ in range(n)]
            floors = [L(rng.choice([1, 0.1, 0.5])) for _ in values]
            x = [i + rng.choice([0, 0, 1]) for i in range(n)]
            cases.append({"x": [a for a, v in zip(x, values) if v > 0], "y": [L(v) for v in values if v > 0],
                          "zx": [a for a, v in zip(x, values) if v == 0],
                          "zf": [f for f, v in zip(floors, values) if v == 0]})
        script = ("const m = await import(%s); const cases = %s; const out = [];"
                  "for (const c of cases) for (const meth of %s) {"
                  " const r = m.fitWithZeros(c.x, c.y, c.zx, c.zf, meth); out.push(r ? (r.error ?? [r.slope, r.intercept]) : null); }"
                  "console.log(JSON.stringify(out));") % (
            json.dumps("file://" + FIT_LINES), json.dumps(cases), json.dumps(list(sccmath.ZERO_AWARE_METHODS)))
        result = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, check=True)
        js = json.loads(result.stdout)
        py = [self.python_fit(c, meth) for c in cases for meth in sccmath.ZERO_AWARE_METHODS]
        self.assertEqual(js, py)
        self.assertIn("too-many-zeros", py)
        self.assertGreater(sum(isinstance(r, list) for r in py), len(py) // 2)

    def test_the_points_to_fit_are_the_apps(self):
        rng, cases = random.Random(11), []
        for _ in range(800):
            chart_type = rng.choice(list(sccmath.COLUMNS))
            days = {"Daily": 1, "Weekly": 7, "Monthly": 30, "Yearly": 365}[chart_type]
            size = rng.randint(1, 60)
            stamps = sorted(START + 86400 * days * rng.randint(-40, 300) + rng.randint(-40000, 40000) for _ in range(size))
            c = chart([rng.choice([0, 0, 1, 2, 7, 0.5, None, "__SKIP__"]) for _ in stamps], rng.choice(["raw", "ohlc", *sccmath.AGG]),
                      minute=rng.random() < 0.6, timing=[rng.choice([1, 2, 10, 60, 100]) for _ in stamps])
            c.update(chartType=chart_type, hasTimestamps=True, binDay=1, siloMode="timeSlice", yDecades=[-3, 3], LineCuts={}, chartWindow=100,
                     siloWidthUnits=rng.choice([0, 0, 4, 12, 20]))
            c["Silos"] = [{"id": i, "startDate": f"{2026 + rng.randint(-2, 1)}-01-04T00:00:00.000Z"} for i in range(12)]
            c["series"].update(xValues=stamps, siloIds=[rng.choice([0, 0, 0, 1, 2, 11]) for _ in stamps])
            cases.append(c)
        script = ("const m = await import(process.argv[1]); let text = ''; for await (const part of process.stdin) text += part;"
                  "console.log(JSON.stringify(JSON.parse(text).map(c => m.buildSeries(c).find(s => s.seriesKey === 'corrects' && s.trace.meta.fitPoints)"
                  "?.trace.meta.fitPoints ?? { x: [], y: [], floor: [] })));")
        done = subprocess.run(["node", "--input-type=module", "-e", script, "file://" + ENGINE_SERIES], input=json.dumps(cases), env={**os.environ, "TZ": "UTC"},
                              capture_output=True, text=True, check=True)
        compared = 0
        for c, app in zip(cases, json.loads(done.stdout)):
            ours = sccmath.column_points(c, "corrects", "0", sccmath.axis_for(c))
            theirs = list(zip(app["x"], app["y"], app["floor"]))
            divided = c["siloWidthUnits"] > 0
            if divided and c["traceStyles"]["corrects"]["0"]["onXAgg"] != "raw":
                continue
            if divided:
                # Silos stand beside each other in the app; here they share one row of columns.
                ours, theirs = (sorted((v, f or 0) for _, v, f in points) for points in (ours, theirs))
            self.assertEqual(len(ours), len(theirs), c)
            for a, b in zip(ours, theirs):
                self.assertEqual([v is None for v in a], [v is None for v in b])
                for u, v in zip(a, b):
                    if u is not None:
                        self.assertAlmostEqual(u, v, places=9)
            compared += len(ours)
        self.assertGreater(compared, 1000)


if __name__ == "__main__":
    unittest.main()
