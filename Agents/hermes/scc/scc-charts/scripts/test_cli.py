"""What the command line promises agents: help without the packages, one JSON object with --json, and dates that fit the chart."""
import contextlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import types
import unittest
import urllib.error
from unittest.mock import patch

import scc

HERE = Path(__file__).resolve().parent
MONDAY = 1767571200  # 2026-01-05 00:00 UTC
WITHOUT_PACKAGES = """
import runpy, sys
sys.modules["coincurve"] = sys.modules["cryptography"] = None
sys.argv = ["scc.py", *sys.argv[1:]]
sys.path.insert(0, {path!r})
runpy.run_path({path!r} + "/scc.py", run_name="__main__")
"""


def without_packages(*args):
    return subprocess.run([sys.executable, "-c", WITHOUT_PACKAGES.format(path=str(HERE)), *args], capture_output=True, text=True)


class ApiServer(unittest.TestCase):
    def address(self, answer):
        scc.api_server.cache_clear()
        self.addCleanup(scc.api_server.cache_clear)
        with patch("urllib.request.urlopen", **answer):
            return scc.api_server("https://app.test")

    def test_is_the_one_the_app_names(self):
        for info, expected in (({"connection": {"baseUrl": "https://api.test"}}, "https://api.test"),
                               ({"connection": {"baseUrl": "/"}}, "https://app.test"), ({}, "https://app.test")):
            with self.subTest(info=info):
                self.assertEqual(self.address({"return_value": io.BytesIO(json.dumps(info).encode())}), expected)

    def test_is_the_app_itself_when_it_has_no_agent_info(self):
        missing = urllib.error.HTTPError("https://app.test", 404, "", {}, io.BytesIO())
        self.assertEqual(self.address({"side_effect": missing}), "https://app.test")


class WithoutPackages(unittest.TestCase):
    def test_help_works(self):
        for args in (["--help"], ["append", "--help"]):
            result = without_packages(*args)
            self.assertEqual((result.returncode, result.stderr), (0, ""))
            self.assertIn("--json", result.stdout)

    def test_a_command_names_everything_to_install(self):
        result = without_packages("list")
        self.assertEqual(result.returncode, 1)
        self.assertIn("pip install cryptography coincurve", result.stderr)
        self.assertNotIn("Traceback", result.stderr)
        self.assertEqual(json.loads(without_packages("list", "--json").stdout)["error"]["code"], "missing_packages")


class Json(unittest.TestCase):
    def setUp(self):
        self.addCleanup(setattr, scc, "JSON_RESULT", None)

    def run_command(self, *args):
        out = io.StringIO()
        with patch.object(sys, "argv", ["scc.py", *args]), contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            try:
                scc.main()
                code = 0
            except SystemExit as e:
                code = e.code
        return code, json.loads(out.getvalue())

    def test_failures_have_a_code_and_keep_their_exit_code(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict("os.environ", {"SCC_IDENTITY_FILE": f"{directory}/identity.json"}):
            for args in (["list", "--json"], ["--json", "list"]):
                code, result = self.run_command(*args)
                self.assertEqual((code, result["ok"], result["error"]["code"]), (3, False, "no_identity"))
            code, result = self.run_command("check", f"{directory}/nothing.json", "--json")
            self.assertEqual((code, result["error"]["code"]), (1, "file"))
        code, result = self.run_command("append", "--json")
        self.assertEqual((code, result["error"]["code"]), (2, "usage"))

    def test_an_invalid_chart_lists_its_errors(self):
        with tempfile.NamedTemporaryFile("w", suffix=".json") as f:
            json.dump({"series": 5}, f)
            f.flush()
            code, result = self.run_command("check", f.name, "--json")
        self.assertEqual((code, result["error"]["code"]), (5, "invalid_chart"))
        self.assertIn("series must be an object", result["error"]["errors"])

    def test_an_unexpected_failure_is_still_json(self):
        with patch.object(scc, "load_identity", side_effect=KeyError("x")):
            code, result = self.run_command("list", "--json")
        self.assertEqual((code, result["error"]["code"]), (1, "unexpected"))


class Dates(unittest.TestCase):
    def times(self, stored, *dates):
        with tempfile.NamedTemporaryFile("w", suffix=".csv") as f:
            f.write("date,a\n" + "".join(f"{d},1\n" for d in dates))
            f.flush()
            return [(x - MONDAY) / 3600 for x, _ in scc.read_rows(f.name, stored)[1]]

    def test_a_plain_date_is_noon_on_a_new_chart(self):
        self.assertEqual(self.times([], "2026-01-05", "2026-01-06"), [12, 36])

    def test_a_plain_date_follows_the_points_of_the_chart(self):
        self.assertEqual(self.times([MONDAY, MONDAY + 86400], "2026-01-06", "2026-01-07"), [24, 48])
        self.assertEqual(self.times([MONDAY + 43200], "2026-01-05", "2026-01-06"), [12, 36])

    def test_a_date_at_the_less_usual_time_is_recognised(self):
        self.assertEqual(self.times([MONDAY, MONDAY + 86400, MONDAY + 2 * 86400 + 43200], "2026-01-07"), [60])

    def test_unix_seconds_stay_as_they_are(self):
        self.assertEqual(self.times([MONDAY], MONDAY + 7200), [2])

    def test_a_date_at_midnight_is_a_plain_date(self):
        self.assertEqual(self.times([], "2026-01-05 00:00:00", "2026-01-06T00:00:00Z", "2026-01-07T00:00:00+00:00"), [12, 36, 60])

    def test_dates_that_could_mean_something_else_are_refused(self):
        for text in ("20260106", "2026-01-07x", "2026-01-08T23:30:00Z", "2026-01-08 14:30", "2026-01-08T00:00:00+02:00", "2026-13-01", "", "Jan 5"):
            with self.subTest(date=text), patch.object(scc, "die", side_effect=ValueError) as die, self.assertRaises(ValueError):
                self.times([], text)
            self.assertIn("YYYY-MM-DD", die.call_args[0][0])

    def test_a_second_point_on_a_date_is_pointed_out(self):
        with patch.object(scc, "warn") as warn:
            scc.warn_of_second_points([MONDAY + 50000], [(MONDAY + 43200, {}), (MONDAY + 86400, {})])
            scc.warn_of_second_points([MONDAY], [(MONDAY + 86400, {})])
        self.assertEqual(warn.call_count, 1)
        self.assertIn("2026-01-05", warn.call_args[0][0])


class SeriesKeys(unittest.TestCase):
    CONTENT = {"pieces": {'["row","5:aaaaa"]': [5, 0, None, {"misc1": 1, "misc3": 2}]}, "v": {}, "deleted": {'["series","misc2"]': [9, "abcdefgh"], '["tags"]': [9, "abcdefgh"]}}

    @staticmethod
    def chart(**more):
        chart = scc.chart_skeleton({"nostrPublicKey": "a", "displayName": "A"}, "Daily", "Gold", False, None)
        scc.add_named_series(chart, "One")
        return {**chart, **more}

    def test_a_new_series_never_gets_the_key_of_one_that_was_deleted(self):
        self.assertEqual(scc.add_named_series(self.chart(), "New"), "misc2")
        chart = self.chart()
        self.assertEqual([scc.add_named_series(chart, name, self.CONTENT) for name in ("New", "Newer")], ["misc4", "misc5"])

    def test_a_pulled_file_names_the_chart_it_came_from(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict("os.environ", {"SCC_IDENTITY_FILE": f"{directory}/identity.json"}):
            pulled = Path(directory, "cache", "pulled")
            pulled.mkdir(parents=True)
            (pulled / "x-1-ab.json").write_text(json.dumps(self.CONTENT))
            self.assertEqual(scc.add_named_series(self.chart(_pulled="x-1-ab"), "New"), "misc4")


class Published(unittest.TestCase):
    """Only what `publish` put in a gallery here is ever sent in the clear, whatever the server lists."""

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        account = types.SimpleNamespace(charts={c: types.SimpleNamespace(changed_at=5000) for c in ("mine", "private")},
                                        document=lambda group: {"chartName": "A chart"})
        self.sent, self.listing = [], {"galleries": [], "copies": {}}
        for change in (patch.dict("os.environ", {"SCC_IDENTITY_FILE": f"{directory.name}/identity.json"}), patch.object(scc, "ACCOUNT", account),
                       patch.object(scc, "api", self.api), patch.object(scc, "info")):
            change.start()
            self.addCleanup(change.stop)

    def api(self, _ident, method, _path, body=None):
        if method == "POST":
            self.sent += [copy["chart"] for copy in body["copies"]]
        return self.listing

    def list(self, *charts):
        self.listing = {"galleries": [{"id": "g", "name": "G", "charts": list(charts)}], "copies": {c: 0 for c in charts}}

    def test_a_chart_the_server_calls_published_is_not_sent(self):
        self.list("mine", "private")
        for chart_uuids in (None, ["private"]):
            scc.send_gallery_copies({}, chart_uuids)
        self.assertEqual(self.sent, [])
        scc.note_published("g", ["mine"])
        scc.send_gallery_copies({})
        self.assertEqual(self.sent, ["mine"])

    def test_a_list_kept_by_an_older_client_counts_for_nothing(self):
        Path(scc.cache_path()).mkdir()
        Path(scc.galleries_file()).write_text(json.dumps({"galleries": [], "copies": {"private": 0}}))
        self.assertEqual(scc.published_here(), {})

    def test_the_server_can_only_shorten_the_list(self):
        scc.note_published("g", ["mine"])
        scc.send_gallery_copies({})
        self.list("mine")
        scc.send_gallery_copies({})
        self.assertEqual((self.sent, scc.published_here()), ([], {}))

    def test_what_was_taken_out_here_stays_out(self):
        self.list("mine", "private")
        scc.note_published("g", ["mine", "private"])
        scc.note_published("h", ["mine"])
        scc.note_unpublished("g", {"private"})
        self.assertEqual(scc.published_here(), {"mine": ["g", "h"]})
        scc.note_unpublished("h")
        scc.send_gallery_copies({})
        self.assertEqual((self.sent, scc.published_here()), (["mine"], {"mine": ["g"]}))


class HiddenRows(unittest.TestCase):
    """Rows on or before a silo's first column, or after its last, aren't drawn."""

    def chart(self, chart_type, silos, starts):
        chart = scc.chart_skeleton({"nostrPublicKey": "k", "displayName": "A"}, chart_type, "A chart", False, None)
        days = [(day, silo) for silo, dates in enumerate(silos) for day in dates]
        chart["series"] = {"xValues": [scc.sccmath.dt.datetime.fromisoformat(f"{day}T12:00+00:00").timestamp() for day, _ in days],
                           "siloIds": [silo for _, silo in days], "timing": [1] * len(days)}
        chart["Silos"] = [{"id": i, "label": None, "startDate": start} for i, start in enumerate(starts)]
        if len(silos) > 1:
            chart["siloWidthUnits"] = 10
        return chart

    def set(self, chart, *assignments):
        after = json.loads(json.dumps(chart))
        with patch.object(scc, "edit_chart", lambda _args, mutate: mutate(after)):
            scc.cmd_set(types.SimpleNamespace(assignments=list(assignments), remove=None))
        return after

    def test_a_start_given_with_a_new_type_is_kept(self):
        chart = self.chart("Daily", [["2024-06-04"]], ["2024-06-02"])
        after = self.set(chart, "chartType=Monthly", "start=2023-01-01")
        self.assertEqual((after["chartType"], after["Silos"][0]["startDate"]), ("Monthly", "2023-01-01"))
        self.assertIsNone(self.set(chart, "chartType=Monthly")["Silos"][0]["startDate"])

    def test_a_new_type_shows_the_rows_of_every_silo(self):
        chart = self.chart("Daily", [["2024-06-04"], ["2024-08-06"]], ["2024-06-02", "2024-08-04"])
        self.assertEqual(scc.hidden_rows(chart), 0)
        after = self.set(chart, "chartType=Monthly")
        self.assertEqual(([s["startDate"] for s in after["Silos"]], scc.hidden_rows(after)), ([None, None], 0))
        after = self.set(chart, "chartType=Yearly", "Silos.1.startDate=2010-01-01")
        self.assertEqual([s["startDate"] for s in after["Silos"]], [None, "2010-01-01"])

    def test_rows_that_end_up_outside_the_chart_are_pointed_out(self):
        before = self.chart("Daily", [["2024-06-04"]], ["2024-06-02"])
        more = self.chart("Daily", [["2024-05-01", "2024-06-02", "2024-06-04", "2025-06-04"]], ["2024-06-02"])
        with patch.object(scc, "warn") as warn:
            scc.warn_of_hidden_rows(before, more)
            self.assertTrue(warn.call_args.args[0].startswith("3 more row(s) are outside the chart now"))
            warn.reset_mock()
            scc.warn_of_hidden_rows(more, more)
            scc.warn_of_hidden_rows(more, before)
            scc.warn_of_hidden_rows(None, before)
            warn.assert_not_called()


if __name__ == "__main__":
    unittest.main()
