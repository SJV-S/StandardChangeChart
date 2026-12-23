import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

from flask import Flask


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
spec = importlib.util.spec_from_file_location('agent_info', ROOT / 'routes' / 'agent_info.py')
agent_info = importlib.util.module_from_spec(spec)
spec.loader.exec_module(agent_info)


class AgentInfoTests(unittest.TestCase):
    def test_schema_covers_application_state(self):
        result = subprocess.run([
            'node', '--experimental-default-type=module', '--input-type=module', '-e',
            "import { chartState } from './static/SCC/chartState.js';"
            'console.log(JSON.stringify(chartState));',
        ], cwd=ROOT, text=True, capture_output=True, check=True)
        state = json.loads(result.stdout)
        info = agent_info.build_chart_schema_info()
        schema = info['chartSchema']['schema']
        self.assertEqual(set(state), set(schema['properties']))
        self.assertEqual(state['_schemaVersion'], info['chartSchema']['currentVersion'])
        self.assertTrue(set(schema['required']).issubset(state))

    def test_documented_migration_matches_application_and_preserves_content(self):
        before = {
            '_schemaVersion': 25, 'fanOffset': {'x': 0.2, 'y': -0.1},
            'series': {'xValues': [1735732800], 'corrects': [94000], 'timing': [1]},
            'chartKey': 'test-key', 'collaborators': [{'publicKey': 'test-public-key'}],
            'credits': {'0': 'Keep me'}, 'traceStyles': {'corrects': {'0': {'color': 'red'}}},
            'CelLines': {'test': {'fitMethod': 'Power law', 'origin': '2009-01-03'}},
        }
        for offset in ({'x': 0.2, 'y': -0.1}, {'x': 0, 'y': 0}):
            with self.subTest(offset=offset):
                before['fanOffset'] = offset
                result = subprocess.run([
                    'node', '--experimental-default-type=module', '--input-type=module', '-e',
                    "import { migrateChart } from './static/SCC/import/jsonBackwardsCompatibility.js';"
                    'const chart = JSON.parse(process.argv[1]);'
                    'await migrateChart(chart); console.log(JSON.stringify(chart));',
                    json.dumps(before),
                ], cwd=ROOT, text=True, capture_output=True, check=True)
                expected = copy.deepcopy(before)
                migration = agent_info.build_chart_schema_info()['chartSchema']['migrationNotes'][0]
                expected['_schemaVersion'] = migration['versionAfterMigration']
                expected['fanOffset'] = migration['changes'][0]['value']
                migrated = json.loads(result.stdout)
                # Later migrations add fields of their own; row IDs are random.
                self.assertEqual(len(migrated['series'].pop('ids')), 5)
                self.assertEqual({key: migrated[key] for key in expected if key not in ('_schemaVersion', 'traceStyles', 'CelLines')},
                                 {key: value for key, value in expected.items() if key not in ('_schemaVersion', 'traceStyles', 'CelLines')})
                self.assertEqual(migrated['traceStyles']['corrects']['0']['color'], 'red')
                self.assertEqual(migrated['CelLines']['test']['origin'], '2009-01-03')
                self.assertEqual(migrated['_schemaVersion'], agent_info.DOCUMENTED_SCHEMA_VERSION)

    def test_migration_runner_modules_are_self_contained(self):
        runner = agent_info.build_chart_schema_info()['chartSchema']['migrationRunner']
        self.assertEqual(runner['modules'][0]['path'], runner['entry'])
        with tempfile.TemporaryDirectory() as directory:
            for module in runner['modules']:
                content = (ROOT / module['path'].lstrip('/')).read_bytes()
                self.assertEqual(hashlib.sha256(content).hexdigest(), module['sha256'])
                target = Path(directory) / module['path'].lstrip('/')
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(content)
            chart = {'series': {'xValues': [1735732800], 'corrects': [5], 'timing': [1]}}
            result = subprocess.run([
                'node', '--experimental-default-type=module', '--input-type=module', '-e',
                f"import {{ {runner['export']} }} from '.{runner['entry']}';"
                'const chart = JSON.parse(process.argv[1]);'
                f"await {runner['export']}(chart); console.log(chart._schemaVersion);",
                json.dumps(chart),
            ], cwd=directory, text=True, capture_output=True, check=True)
        self.assertEqual(int(result.stdout), agent_info.DOCUMENTED_SCHEMA_VERSION)

    def test_stale_documentation_is_rejected(self):
        with patch.object(agent_info, 'DOCUMENTED_SCHEMA_VERSION', 25):
            for build in (lambda: agent_info.build_agent_info(3, {3}), lambda: agent_info.build_protocol_info(3, {3}), agent_info.build_chart_schema_info):
                with self.assertRaises(ValueError):
                    build()

    def test_public_endpoint_and_unavailable_response(self):
        isolated_app = Flask(__name__)
        isolated_app.register_blueprint(agent_info.agent_info_bp)
        helpers = types.ModuleType('routes.helpers')
        helpers.TC2_VERSION = 3
        helpers.ACCEPTED_CLIENT_VERSIONS = {3}
        with patch.dict(sys.modules, {'routes.helpers': helpers}):
            client = isolated_app.test_client()
            response = client.get('/api/agent-info')
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers['Cache-Control'], 'no-cache')
            self.assertEqual(response.json['infoVersion'], 3)
            self.assertLess(len(response.data), 8000)
            self.assertEqual(response.json['connection']['protocol']['acceptedVersions'], [3])
            for document in response.json['documents'][:2]:
                self.assertEqual(client.get(document['path']).status_code, 200)
            with patch.object(agent_info, 'DOCUMENTED_SCHEMA_VERSION', 25):
                self.assertEqual(client.get('/api/agent-info').status_code, 503)

    def test_source_links_exist(self):
        paths = list(agent_info.build_chart_schema_info()['chartSchema']['sourceDefinitions'].values())
        paths.extend(value for key, value in agent_info.build_protocol_info(3, {3})['connection'].items() if key.endswith('Source'))
        for path in paths:
            with self.subTest(path=path):
                self.assertTrue((ROOT / path.lstrip('/')).is_file())


if __name__ == '__main__':
    unittest.main()
