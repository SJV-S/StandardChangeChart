"""python3 -I test_calculated_bands.py: calculated rows, rolling rows and trend bands as the app draws them."""
import datetime as dt
import json
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import sccmath  # noqa: E402

DATES_JS = Path(__file__).resolve().parents[5] / "static" / "SCC" / "util" / "dates.js"


def stamp(i):
    month = dt.date(2020 + i // 12, i % 12 + 1, 1)
    return int(dt.datetime(month.year, month.month, 1, 12, tzinfo=dt.timezone.utc).timestamp())


def chart(a, b, rows=None):
    n = len(a)
    return {
        "chartType": "Monthly", "minuteChart": False, "Silos": [{"id": 0, "startDate": "2019-01-01"}],
        "series": {"xValues": [stamp(i) for i in range(n)], "siloIds": [0] * n, "timing": [1] * n, "a": a, "b": b},
        "traceStyles": {"a": {"0": {"seriesName": "A", "onXAgg": "mean"}, **(rows or {})}, "b": {"0": {"seriesName": "B", "onXAgg": "mean"}}},
    }


class CalculatedRowTest(unittest.TestCase):
    def test_divides_per_column_and_leaves_out_what_cannot_be_drawn(self):
        c = chart([10, 20, 30, 40], [2, 4, 0, 8], {"1": {"seriesName": "A ÷ B", "onXAgg": "mean", "combine": {"op": "divide", "series": "b", "agg": "0"}}})
        self.assertEqual(list(sccmath.row_values(c, "a", "1").values()), [5, 5, 5])
        self.assertEqual([v for _, v, _ in sccmath.column_points(c, "a", "1", sccmath.axis_for(c))], [5, 5, 5])

    def test_rolling_sum_after_the_calculation(self):
        c = chart([10, 20, 30, 40], [2, 4, 0, 8], {"1": {"seriesName": "A ÷ B", "onXAgg": "mean", "acrossXAgg": {"fn": "sum", "window": 2},
                                                        "combine": {"op": "divide", "series": "b", "agg": "0"}}})
        self.assertEqual(list(sccmath.row_values(c, "a", "1").values()), [10])

    def test_a_loop_or_a_missing_row_draws_nothing(self):
        c = chart([1, 2, 3, 4, 5], [1, 1, 1, 1, 1], {"1": {"seriesName": "Loop", "onXAgg": "mean", "combine": {"op": "divide", "series": "a", "agg": "1"}}})
        self.assertIsNone(sccmath.row_values(c, "a", "1"))
        with self.assertRaises(sccmath.FitError):
            sccmath.column_points(c, "a", "1", sccmath.axis_for(c))

    def test_a_rolling_row_is_fitted_on_its_rolled_values(self):
        c = chart([1, 2, 3, 4, 5, 6], [1] * 6, {"1": {"seriesName": "A", "onXAgg": "mean", "acrossXAgg": {"fn": "mean", "window": 3}}})
        self.assertEqual([v for _, v, _ in sccmath.column_points(c, "a", "1", sccmath.axis_for(c))], [2, 3, 4, 5])

    def test_a_raw_rolling_row_is_fitted_on_its_rolled_readings(self):
        c = chart([1, 2, 3, 0, 5, 6, 7], [1] * 7, {"1": {"seriesName": "A", "onXAgg": "raw", "acrossXAgg": {"fn": "sum", "window": 2}}})
        c["series"]["xValues"][1] = c["series"]["xValues"][0] + 86400
        self.assertEqual(sccmath.column_points(c, "a", "1", sccmath.axis_for(c)), [(12, 3, None), (14, 5, None), (17, 11, None), (18, 13, None)])


class BandTest(unittest.TestCase):
    def setUp(self):
        values = [10 ** (0.02 * i + (0.3 if i % 2 else -0.3) * (1 - i / 60)) for i in range(48)]
        self.chart = chart(values, [1] * 48)

    def test_fixed_bands_keep_the_trend_slope(self):
        entry, _, _ = sccmath.build_cel_entry(self.chart, "a", method="Least-squares", bounce="Percentile", lower=10, upper=90, extra_bands=[[25, 75]])
        self.assertEqual(entry["bandShape"], "fixed")
        for band in entry["bands"]:
            self.assertEqual(band["lowerFit"]["slope"], entry["fitParams"]["slope"])
            self.assertEqual(band["upperFit"]["slope"], entry["fitParams"]["slope"])

    def test_fitted_bands_narrow_and_stop_the_forecast_where_they_cross(self):
        entry, _, _ = sccmath.build_cel_entry(self.chart, "a", method="Least-squares", bounce="Percentile", lower=0, upper=100,
                                              forecast=200, band_shape="fitted", band_shading="shaded")
        band = entry["bands"][0]
        self.assertEqual((band["lower"], band["upper"]), (1, 99))
        self.assertLess(band["upperFit"]["slope"], band["lowerFit"]["slope"])
        self.assertLess(entry["forecast"], 200)
        self.assertIn("_forecastCut", entry)

    def test_a_weekly_forecast_passes_months_with_four_weeks(self):
        monday = dt.datetime(2025, 1, 6, 12, tzinfo=dt.timezone.utc)
        values = [10 ** (1 + 0.02 * i + (0.3 if i % 2 else -0.3) * (1 - i / 60)) for i in range(48)]
        c = {**chart(values, [1] * 48), "chartType": "Weekly", "binDay": 1, "Silos": [{"id": 0, "startDate": None}]}
        c["series"]["xValues"] = [int((monday + dt.timedelta(weeks=i)).timestamp()) for i in range(48)]
        axis = sccmath.axis_for(c)
        end = max(x for x, _, _ in sccmath.column_points(c, "a", "0", axis))
        for method in ("Power law", "Least-squares"):
            crossed = 0
            for forecast in range(1, 200):
                if not axis.date_of(end + forecast):
                    continue
                with self.subTest(method=method, forecast=forecast):
                    entry, _, _ = sccmath.build_cel_entry(c, "a", method=method, bounce="Percentile", lower=10, upper=90,
                                                          forecast=forecast, origin="2024-01-01" if method == "Power law" else None,
                                                          band_shape="fitted", band_shading="shaded")
                    self.assertEqual(entry["date2"], axis.date_of(end + entry["forecast"]).isoformat())
                    crossed += "_forecastCut" in entry
            self.assertGreater(crossed, 0)

    def test_quantile_fit_is_as_good_as_the_best_line_through_two_points(self):
        x = list(range(30))
        y = [0.1 * i + ((i * 7) % 5 - 2) * 0.3 for i in x]
        for q in (0.1, 0.5, 0.9):
            best = min(sccmath._quantile_loss(x, y, q, (y[j] - y[i]) / (x[j] - x[i]))[0] for i in x for j in x if j > i)
            slope, _ = sccmath.quantile_fit(x, y, q)
            self.assertLessEqual(sccmath._quantile_loss(x, y, q, slope)[0], best + 1e-9)


class FirstColumnTest(unittest.TestCase):
    CASES = [
        ("Yearly", "1970-01-01", None, "1960-01-01"),
        ("Yearly", "1971-06-01", None, "1970-01-01"),
        ("Yearly", "1971-06-01", "1965-01-01", "1960-01-01"),
        ("Daily", "2026-01-04", None, "2025-12-28"),
        ("Daily", "2026-01-05", None, "2026-01-04"),
        ("Daily", "2026-01-05", "2026-01-01", "2025-12-28"),
        ("Daily", "2026-01-05", "2026-01-03T23:00:00.000Z", "2026-01-04"),
        ("Daily", "2026-01-05", "2026-01-04T05:00:00.000Z", "2026-01-04"),
        ("Weekly", "2026-01-05", None, "2025-12-01"),
        ("Weekly", "2026-01-05", "2025-12-17", "2025-12-01"),
        ("Monthly", "2020-01-01", None, "2019-01-01"),
        ("Monthly", "2020-05-01", "2020-03-01", "2020-01-01"),
    ]

    @staticmethod
    def chart(chart_type, first, start):
        noon = int(dt.datetime.fromisoformat(first + "T12:00:00+00:00").timestamp())
        step = {"Yearly": 366, "Monthly": 31, "Weekly": 7, "Daily": 1}[chart_type] * 86400
        values = [10 ** (1 + 0.04 * i + (0.1 if i % 2 else -0.1)) for i in range(20)]
        return {
            "chartType": chart_type, "minuteChart": False, "binDay": 1, "Silos": [{"id": 0, "startDate": start}],
            "series": {"xValues": [noon + i * step for i in range(20)], "siloIds": [0] * 20, "timing": [1] * 20, "a": values},
            "traceStyles": {"a": {"0": {"seriesName": "A", "onXAgg": "mean"}}},
        }

    def test_first_column(self):
        for chart_type, first, start, expected in self.CASES:
            with self.subTest(chart_type=chart_type, first=first, start=start):
                self.assertEqual(sccmath.axis_for(self.chart(chart_type, first, start)).start.isoformat(), expected)

    def test_straight_bands_lie_around_the_line_counted_from_the_first_column(self):
        for chart_type, first, start, expected in self.CASES:
            with self.subTest(chart_type=chart_type, first=first, start=start):
                entry, _, _ = sccmath.build_cel_entry(self.chart(chart_type, first, start), "a", method="Least-squares",
                                                      bounce="Percentile", lower=10, upper=90, band_shading="shaded")
                x = sccmath.Axis(chart_type, dt.date.fromisoformat(expected), 1).x_of(dt.date.fromisoformat(entry["date1"]))
                band = entry["bands"][0]
                low, high = (10 ** (band[edge]["slope"] * x + band[edge]["intercept"]) for edge in ("lowerFit", "upperFit"))
                self.assertLess(low, entry["y1"])
                self.assertGreater(high, entry["y1"])

    @unittest.skipUnless(shutil.which("node") and DATES_JS.exists(), "needs node and the app's source")
    def test_first_column_is_the_apps(self):
        script = """
            const { ensureSiloStartDates, formatDateISO } = await import(process.argv[1]);
            const { resolveSilo } = await import(new URL('silos.js', process.argv[1]));
            const starts = JSON.parse(process.argv[2]).map(chart => {
                for (const silo of chart.Silos) silo.startDate &&= new Date(silo.startDate.includes('T') ? silo.startDate : `${silo.startDate}T00:00`);
                ensureSiloStartDates(chart);
                return formatDateISO(resolveSilo(chart, 0).startDate);
            });
            console.log(JSON.stringify(starts));
        """
        charts = [{**self.chart(*case[:3]), "hasTimestamps": True} for case in self.CASES]
        done = subprocess.run(["node", "--input-type=module", "-e", script, DATES_JS.as_uri(), json.dumps(charts)],
                              capture_output=True, text=True, check=True)
        self.assertEqual(json.loads(done.stdout), [case[3] for case in self.CASES])


if __name__ == "__main__":
    unittest.main()
