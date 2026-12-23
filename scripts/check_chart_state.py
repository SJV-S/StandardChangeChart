"""Fail when drawing code reads the active chart instead of taking the chart as an argument."""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCC = ROOT / 'static' / 'SCC'
DRAWING = [
    *sorted((SCC / 'engine').glob('*.js')),
    SCC / 'util' / 'silos.js',
    SCC / 'util' / 'dates.js',
    SCC / 'util' / 'fit_lines.js',
    SCC / 'series' / 'tracePipeline.js',
    SCC / 'lines' / 'lineLabels.js',
]
NAMED_IMPORT = re.compile(r'\bimport\s*\{([^}]*)\}\s*from\s*[\'"][^\'"]*chartState\.js[\'"]')
WHOLE_MODULE = re.compile(r'\bimport\s*(?:\*\s*as\s*\w+\s*from\s*|\()\s*[\'"][^\'"]*chartState\.js[\'"]')


def main():
    problems = []
    for path in DRAWING:
        text = path.read_text(encoding='utf-8')
        names = [name.strip().split(' as ')[0] for group in NAMED_IMPORT.findall(text) for name in group.split(',')]
        if 'chartState' in names or WHOLE_MODULE.search(text):
            problems.append(f'{path.relative_to(ROOT)}: imports chartState; take the chart as an argument')
    if problems:
        print('Chart state check failed:', *problems, sep='\n  ')
        sys.exit(1)
    print('Chart state check passed')


if __name__ == '__main__':
    main()
