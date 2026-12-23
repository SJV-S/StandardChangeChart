"""Run only hash-pinned, reviewed upstream SCC JavaScript locally."""
import hashlib
import json
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parent / 'migration-runtime'


def run_reviewed(statement, value):
    """Run `statement`, which changes the JSON value `input`, with the reviewed modules' exports in reach."""
    reviewed = json.loads((ROOT / 'reviewed.json').read_text())
    for module in reviewed['modules']:
        path = ROOT / module['path'].lstrip('/')
        if hashlib.sha256(path.read_bytes()).hexdigest() != module['sha256']:
            raise RuntimeError('Migration module differs from reviewed hash; review diff before running')
    try:
        major = int(subprocess.check_output(['node', '--version'], text=True).strip().lstrip('v').split('.')[0])
    except FileNotFoundError:
        major = 0
    if major < 20:
        raise RuntimeError('Node 20+ required')
    entry = (ROOT / reviewed['entry'].lstrip('/')).as_uri()
    js = f"""import * as scc from {json.dumps(entry)};
let text = ''; for await (const chunk of process.stdin) text += chunk;
let input = JSON.parse(text);
try {{ {statement}; process.stdout.write(JSON.stringify(input)); }}
catch (e) {{ process.stderr.write(e.name); process.exitCode = 1; }}
"""
    run = subprocess.run(['node', '--input-type=module', '-e', js], input=json.dumps(value), text=True, capture_output=True, timeout=60,
                         env={'PATH': os.environ['PATH'], 'TZ': 'UTC'})
    if run.returncode:
        raise RuntimeError(run.stderr.strip() + ': stop writes; refetch agent-info and review updated modules')
    return json.loads(run.stdout), reviewed['currentVersion']


def migrate(chart):
    """Bring a whole chart to the current schema, in place."""
    value = {key: field for key, field in chart.items() if key != 'chartKey'}
    result, version = run_reviewed('await scc.migrateChart(input)', value)
    if result.get('_schemaVersion') != version:
        raise RuntimeError('Migration did not reach reviewed current version')
    if 'chartKey' in chart:
        result['chartKey'] = chart['chartKey']
    chart.clear()
    chart.update(result)
    return chart


def migrate_pieces(content):
    """The content of a sealed entry, {schema, pieces, deleted}, at the current schema."""
    return run_reviewed('input = scc.migratePieces(input)', content)[0]
