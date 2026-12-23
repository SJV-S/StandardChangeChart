"""Regression tests for the inspected SCC v27 migration contract."""
import copy
import unittest
import scc


def upgrade(chart):
    """Run the app's migrations, and take off what the last one adds to every chart: its mark, row IDs and series versions."""
    scc.upgrade_chart(chart)
    series = chart.get('series') or {}
    assert chart.pop('_protocol7') is True
    assert len(series.pop('ids', '')) == 5 * len(series.get('xValues') or [])
    chart.pop('_v', None)


class Schema27Tests(unittest.TestCase):
    def test_v25_migration_preserves_every_unrelated_field(self):
        for offset in ({'x': 9, 'y': 0, 'extra': 'old'}, {'x': 0, 'y': -3},
                       {'x': 0, 'y': 0, 'extra': 'keep'}, None,
                       {'x': [], 'y': 0}, {'x': {}, 'y': 0}):
            with self.subTest(offset=offset):
                chart = {'_schemaVersion': 25, 'fanOffset': offset,
                         'series': {'xValues': [1704067201], 'custom': [7]},
                         'TextNotes': {'custom': {'unknown': [1, 2]}},
                         'legend': {'unknown': 'keep'}, 'futureField': {'keep': True}}
                expected = copy.deepcopy(chart)
                expected['_schemaVersion'] = scc.SCHEMA_VERSION
                expected['celerationZoom'] = 1
                expected['legend']['width'] = None
                expected['lineVisibility'] = {'hiddenTrendlines': {}, 'hiddenAimLines': {}, 'hiddenPhaseLines': {}, 'trendLabels': True}
                if offset and any(isinstance(v, (list, dict)) or bool(v)
                                  for v in (offset.get('x'), offset.get('y'))):
                    expected['fanOffset'] = {'x': 0, 'y': 0}
                upgrade(chart)
                self.assertEqual(chart, expected)

    def test_v27_preserves_visibility_preferences(self):
        chart = {'_schemaVersion': 27, 'fanOffset': {'x': 4, 'y': 5}, 'unknown': [1]}
        chart['lineVisibility'] = {'change': False, 'grid': {'minorGrid': True}}
        expected = copy.deepcopy(chart)
        expected['_schemaVersion'] = scc.SCHEMA_VERSION
        expected['celerationZoom'] = 1
        expected['lineVisibility'].update(hiddenTrendlines={}, hiddenAimLines={}, hiddenPhaseLines={}, trendLabels=True)
        upgrade(chart)
        self.assertEqual(chart, expected)

    def test_v26_frequency_collections_becomes_daily(self):
        chart = {'_schemaVersion': 26, 'chartType': 'FrequencyCollections', 'unknown': [1]}
        upgrade(chart)
        self.assertEqual(chart, {'_schemaVersion': scc.SCHEMA_VERSION, 'celerationZoom': 1, 'chartType': 'Daily', 'unknown': [1], 'lineVisibility': {'hiddenTrendlines': {}, 'hiddenAimLines': {}, 'hiddenPhaseLines': {}, 'trendLabels': True}})

    def test_v24_chains_migrations(self):
        chart = {'_schemaVersion': 24, 'minuteChart': False, 'fanOffset': {'x': 2, 'y': 0}}
        upgrade(chart)
        self.assertEqual(chart, {'_schemaVersion': scc.SCHEMA_VERSION, 'celerationZoom': 1, 'minuteChart': False, 'lineVisibility': {'hiddenTrendlines': {}, 'hiddenAimLines': {}, 'hiddenPhaseLines': {}, 'trendLabels': True},
                                'fanOffset': {'x': 0, 'y': 0}, 'yDecades': [0, 6]})

    def test_v27_validates_but_future_version_is_rejected(self):
        chart = scc.chart_skeleton({'nostrPublicKey': 'test', 'displayName': 'test'},
                                   'Monthly', 'Test', False, '2026-01-01')
        errors, _ = scc.validate(chart, None)
        self.assertEqual(errors, [])
        chart['_schemaVersion'] = scc.SCHEMA_VERSION + 1
        errors, _ = scc.validate(chart, None)
        self.assertTrue(any('_schemaVersion' in e for e in errors))
        before = copy.deepcopy(chart)
        with self.assertRaisesRegex(RuntimeError, 'NewerSchemaError'):
            scc.upgrade_chart(chart)
        self.assertEqual(chart, before)


    def test_v28_adds_standard_celeration_zoom(self):
        chart = {'_schemaVersion': 28, 'unknown': [1]}
        upgrade(chart)
        self.assertEqual(chart, {'_schemaVersion': scc.SCHEMA_VERSION, 'celerationZoom': 1, 'unknown': [1], 'lineVisibility': {'trendLabels': True}})
        chart = {'_schemaVersion': 28, 'celerationZoom': 3}
        upgrade(chart)
        self.assertEqual(chart, {'_schemaVersion': scc.SCHEMA_VERSION, 'celerationZoom': 3, 'lineVisibility': {'trendLabels': True}})

    def test_v31_adds_trend_rate_labels(self):
        chart = {'_schemaVersion': 31, 'lineVisibility': {'change': False},
                 'CelLines': {'settings': {}, '1': {'id': 1, 'style': {'color': 'red'}},
                              '2': {'id': 2, 'style': {'labelPosition': 'end'}}}}
        upgrade(chart)
        self.assertEqual(chart['lineVisibility'], {'change': False, 'trendLabels': True})
        self.assertEqual(chart['CelLines']['1']['style'], {'color': 'red', 'labelPosition': 'middle'})
        self.assertEqual(chart['CelLines']['2']['style'], {'labelPosition': 'end'})
        self.assertEqual(chart['CelLines']['settings'], {})

    def test_trend_label_position_is_validated(self):
        chart = scc.chart_skeleton({'nostrPublicKey': 'test', 'displayName': 'test'},
                                   'Daily', 'Test', False, '2026-01-01')
        chart['CelLines'] = {'1': {'id': 1, 'date1': '2026-01-01', 'date2': '2026-02-01', 'style': {}}}
        for position, ok in (('start', True), ('middle', True), ('end', True), ('top', False)):
            with self.subTest(position=position):
                chart['CelLines']['1']['style']['labelPosition'] = position
                errors, _ = scc.validate(chart, None)
                self.assertEqual(not any('labelPosition' in e for e in errors), ok)

    def test_celeration_zoom_is_validated(self):
        chart = scc.chart_skeleton({'nostrPublicKey': 'test', 'displayName': 'test'},
                                   'Daily', 'Test', False, '2026-01-01')
        for zoom, ok in ((1, True), (6, True), (4, False), (2.0, False), (True, False)):
            with self.subTest(zoom=zoom):
                chart['celerationZoom'] = zoom
                errors, _ = scc.validate(chart, None)
                self.assertEqual(not any('celerationZoom' in e for e in errors), ok)

    def test_a_value_of_another_type_is_refused(self):
        chart = scc.chart_skeleton({'nostrPublicKey': 'test', 'displayName': 'test'},
                                   'Daily', 'Test', False, '2026-01-01')
        self.assertEqual(scc.wrong_types(chart), [])
        chart.update(tags='Reading', containerHeight='tall', PhaseLines={'1': 'x'}, AimLines=['x'])
        errors, _ = scc.validate(chart, None)
        self.assertEqual(errors, ['containerHeight must be a number', 'tags must be a list',
                                  'PhaseLines.1 must be an object', 'AimLines must be an object'])


if __name__ == '__main__':
    unittest.main()
