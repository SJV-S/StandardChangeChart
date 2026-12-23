"""Charts as pieces: what an edited file sends, and how copies merge."""
import copy
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sccpieces as pieces  # noqa: E402


def chart(**fields):
    made = {"chartName": "Reading", "chartType": "Daily", "yDecades": [0, 6], "containerHeight": None, "notes": [{"text": "a", "timestamp": 7}],
            "series": {"xValues": [5, 5, 3], "siloIds": [0, 0, 0], "timing": [1, 1, 2], "errors": [1, None, 2], "corrects": [1, 2, "__SKIP__"]},
            "traceStyles": {"corrects": {"0": {}}, "timing": {"0": {}}}, "lineStyles": {"trend": {"corrects": {"color": "red"}}, "phase": {"width": 1.5}},
            "PhaseLines": {"12": {"id": 12}}, **fields}
    pieces.fill_note_ids(made)
    pieces.give_row_ids(made)
    return made


def sent(content, edited):
    """The pieces an edited file changes, its rows without IDs as files have them."""
    edited["series"].pop("ids", None)
    original = pieces.chart_from(content)
    pieces.give_row_ids(edited, original)
    return pieces.changes_between(pieces.pieces_of(original), pieces.pieces_of(edited))


class Pieces(unittest.TestCase):
    def setUp(self):
        self.content = pieces.content_of(chart())
        self.file = pieces.chart_from(self.content)

    def test_a_chart_is_the_same_after_being_taken_apart(self):
        self.assertEqual(pieces.pieces_of(self.file), self.content["pieces"])
        self.assertEqual(self.file["series"]["xValues"], [3, 5, 5])
        self.assertEqual([k for k in self.file["series"] if pieces.is_count_series_id(k)], ["errors", "corrects"])

    def test_an_edited_file_sends_only_what_changed_in_it(self):
        self.assertEqual(sent(self.content, copy.deepcopy(self.file)), {})
        self.file["series"]["corrects"][1] = 9
        self.file["credits"] = {"0": "SOURCE: x"}
        changes = sent(self.content, self.file)
        self.assertEqual(sorted(text[:6] for text in changes), ['["cred', '["row"'])

    def test_adding_and_removing_rows_leaves_the_others_alone(self):
        series = self.file["series"]
        for key, value in (("xValues", 4), ("siloIds", 0), ("timing", 1), ("errors", 7), ("corrects", 7)):
            series[key].insert(1, value)
            del series[key][0]
        changes = sent(self.content, self.file)
        self.assertEqual(sorted((text.split('"')[3].split(":")[0], value is pieces.DELETED) for text, value in changes.items()), [("3", True), ("4", False)])

    def test_rows_at_the_same_time_keep_their_ids(self):
        ids = pieces.split_row_ids(pieces.chart_from(self.content)["series"]["ids"])
        self.file["series"]["errors"][2] = 5
        self.file["series"].pop("ids")
        pieces.give_row_ids(self.file, pieces.chart_from(self.content))
        self.assertEqual(pieces.split_row_ids(self.file["series"]["ids"]), ids)

    def test_merging_gives_the_same_content_in_any_order(self):
        edits = [([[["chartName"], [5, "aaaaaaaa"], "A"]], []), ([[["chartName"], [5, "bbbbbbbb"], "B"]], []), ([], [[["line", "PhaseLines", "12"], [6, "cccccccc"]]]),
                 ([[["line", "PhaseLines", "12"], [6, "bbbbbbbb"], {"id": 12, "x": 1}], [["chartName"], [4, "zzzzzzzz"], "Z"]], [])]
        results = []
        for order in (edits, edits[::-1], [edits[2], edits[0], edits[3], edits[1]]):
            content = copy.deepcopy(self.content)
            for incoming in [*order, *order]:
                pieces.merge(content, *incoming)
            results.append(content)
        self.assertEqual(results[0]["pieces"]['["chartName"]'], "B")
        self.assertNotIn('["line","PhaseLines","12"]', results[0]["pieces"])
        self.assertEqual(results[0], results[1])
        self.assertEqual(results[0], results[2])

    def test_pieces_that_could_break_a_chart_are_not_taken(self):
        before = copy.deepcopy(self.content)
        pieces.merge(self.content, [[["__proto__"], [9, "aaaaaaaa"], {}], [["series", "xValues"], [9, "aaaaaaaa"], True], [["row", "5.0:abcde"], 0, [5, 0, 1, {}]], [["id"], [9, "aaaaaaaa"], "x"],
                                    [["line", "Other", "1"], [9, "aaaaaaaa"], {}], [["frame", "chart"], [9, "aaaaaaaa"], 5], [["chartName"], [True, "aaaaaaaa"], "x"], ["chartName", [9, "aaaaaaaa"], "x"]],
                     [[["frame", "chart"], [9, "aaaaaaaa"]]])
        self.assertEqual(self.content, before)

    def test_own_changes_are_newer_than_what_they_replace(self):
        self.content["v"]['["chartName"]'] = [5000, "xxxxxxxx"]
        written = pieces.write_own(self.content, {'["chartName"]': "New", '["series","misc1"]': True, '["series","misc2"]': True, '["row","9:abcde"]': [9, 0, 1, {}], '["nothing"]': pieces.DELETED}, 1000)
        self.assertEqual(written['["chartName"]'][0][0], 5001)
        self.assertLess(written['["series","misc1"]'][0][0], written['["series","misc2"]'][0][0])
        self.assertEqual(written['["row","9:abcde"]'][0], [0, ""])
        self.assertNotIn('["nothing"]', written)

    def test_a_deleted_series_keeps_its_counts_apart_and_out_of_a_full_state(self):
        row = '["row","9:abcde"]'
        pieces.merge(self.content, [[["row", "9:abcde"], 0, [9, 0, 1, {"misc1": 7}]], [["series", "misc1"], [5, ""], True]], [])
        pieces.merge(self.content, [], [[["series", "misc1"], [6, ""]]])
        self.assertEqual(self.content["pieces"][row][3], {"misc1": 7})
        self.assertNotIn("misc1", next(value for key, _, value in pieces.full_state(self.content)["pieces"] if key == ["row", "9:abcde"])[3])
        written = pieces.write_own(self.content, {'["series","misc1"]': True}, 1000)
        self.assertEqual(written[row][1][3], {})
        self.assertGreater(written[row][0][0], 0)

    def test_a_chart_shows_its_first_series_only(self):
        most = pieces.MAX_COUNT_SERIES
        content = pieces.empty_content()
        pieces.merge(content, [[["series", f"s{i}"], [i + 1, ""], True] for i in range(most + 20)], [])
        self.assertEqual(pieces.count_series_ids(pieces.chart_from(content)), [f"s{i}" for i in range(most)])
        self.assertEqual(len(content["pieces"]), most + 20)


if __name__ == "__main__":
    unittest.main()
