import unittest, importlib.util, copy
from pathlib import Path

class MigrationRunnerTests(unittest.TestCase):
    def test_client_uses_app_for_older_schemas(self):
        import scc
        chart = {'_schemaVersion': 15, 'chartType': 'Yearly', 'minuteChart': False, 'series': {'xValues': [], 'misc': {}}, 'traceStyles': {}, 'lineStyles': {}}
        scc.upgrade_chart(chart)
        self.assertEqual(chart['_schemaVersion'], 34)
        self.assertIn('Silos', chart)

    def test_app_migration_preserves_unrelated_fields(self):
        path = Path(__file__).with_name('migration_runner.py')
        self.assertTrue(path.exists(), 'Reviewed application migration wrapper missing')
        spec = importlib.util.spec_from_file_location('migration_runner', path)
        module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
        chart = {'_schemaVersion': 25, 'fanOffset': {'x': 2, 'y': 3}, 'credits': {'0': 'Keep'}, 'unknown': {'a': [1,2]}, 'chartKey': 'not-passed-to-node'}
        before = copy.deepcopy(chart)
        module.migrate(chart)
        expected = copy.deepcopy(before); expected['_schemaVersion'] = 34; expected['_protocol7'] = True; expected['fanOffset'] = {'x': 0, 'y': 0}; expected['celerationZoom'] = 1
        expected['lineVisibility'] = {'hiddenTrendlines': {}, 'hiddenAimLines': {}, 'hiddenPhaseLines': {}, 'trendLabels': True}
        self.assertEqual(chart, expected)
        module.migrate(chart)
        self.assertEqual(chart, expected)
        with self.assertRaisesRegex(RuntimeError, 'NewerSchemaError'):
            module.migrate({'_schemaVersion': 999})
        content = {'schema': 34, 'pieces': [[['chartName'], [1, 'a'], 'x']], 'deleted': []}
        self.assertEqual(module.migrate_pieces(content), content)

if __name__ == '__main__': unittest.main()
