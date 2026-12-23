#!/usr/bin/env python3
import os
import re
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
TEMPLATES = os.path.join(ROOT, 'templates')
PAGES = ['SCC/chart_explorer.html', 'SCC/phone.html', 'SCC/new_chart.html', 'SCC/view_chart.html', 'SCC/embed_chart.html']

TEMPLATE_REF = re.compile(r'{%\s*(?:extends|include)\s+["\']([^"\']+)["\']')
ASSET_REF = re.compile(r'<(?:script|link)\b[^>]*?\b(?:src|href)="([^"]+)"')
URL_FOR = re.compile(r"{{\s*url_for\('static',\s*filename='([^']+)'\)\s*}}")
JS_IMPORT = re.compile(
    r'''^\s*(?:import|export)\b[^;`'"()]*?from\s*['"]([^'"]+)['"]'''
    r'''|^\s*import\s*['"]([^'"]+)['"]'''
    r'''|\bimport\(\s*['"`]([^'"`]+)['"`]\s*\)''',
    re.M,
)
CSS_URL = re.compile(r'''url\(\s*['"]?([^'")]+)['"]?\s*\)''')
COMMENTS = re.compile(r'/\*[\s\S]*?\*/|^\s*//.*$', re.M)


def read(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


def disk(url):
    return os.path.join(ROOT, url.lstrip('/'))


def template_assets(name, seen):
    if name in seen:
        return set()
    seen.add(name)
    src = read(os.path.join(TEMPLATES, name))
    src = URL_FOR.sub(lambda m: '/static/' + m.group(1), src)
    assets = {url.split('?')[0] for url in ASSET_REF.findall(src) if url.startswith('/static/')}
    for ref in TEMPLATE_REF.findall(src):
        assets |= template_assets(ref, seen)
    return assets


def resolve(base, ref):
    if ref.startswith('/'):
        return ref
    return os.path.normpath(os.path.join(os.path.dirname(base), ref))


def asset_closure(entries):
    reached, stack, problems = set(), list(entries), []
    while stack:
        url = stack.pop()
        if url in reached:
            continue
        reached.add(url)
        path = disk(url)
        if not os.path.isfile(path):
            problems.append(f'referenced but missing on disk: {url}')
            continue
        if url.endswith('.js'):
            src = COMMENTS.sub('', read(path))
            for m in JS_IMPORT.finditer(src):
                ref = m.group(1) or m.group(2) or m.group(3)
                if ref.startswith(('.', '/')):
                    stack.append(resolve(url, ref))
                else:
                    problems.append(f'bare import {ref!r} in {url}')
        elif url.endswith('.css'):
            for ref in CSS_URL.findall(COMMENTS.sub('', read(path))):
                if not ref.startswith(('data:', 'http:', 'https:', '#')):
                    stack.append(resolve(url, ref.split('?')[0]))
    return reached, problems


def precache_list():
    src = read(os.path.join(ROOT, 'service-worker.js'))
    block = re.search(r'const PRECACHE_STATIC = \[(.*?)\];', src, re.S)
    if not block:
        sys.exit('PRECACHE_STATIC not found in service-worker.js')
    return set(re.findall(r"'(/static/[^']+)'", block.group(1)))


def main():
    entries = set()
    seen = set()
    for page in PAGES:
        entries |= template_assets(page, seen)
    reached, problems = asset_closure(entries)
    cached = precache_list()

    problems += [f'not in PRECACHE_STATIC: {url}' for url in sorted(reached - cached)]
    problems += [f'in PRECACHE_STATIC but missing on disk: {url}'
                 for url in sorted(cached) if not os.path.isfile(disk(url))]

    for line in problems:
        print(line, file=sys.stderr)
    if problems:
        sys.exit(1)
    print(f'precache OK: {len(reached)} assets reachable from {len(PAGES)} pages, all cached')


if __name__ == '__main__':
    main()
