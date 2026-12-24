import hashlib
import io
import json
import re
import zipfile
from pathlib import Path, PurePosixPath

from flask import Blueprint, jsonify, send_file

import config


agent_info_bp = Blueprint('agent_info', __name__)
REPO_ROOT = Path(__file__).resolve().parents[1]
SCC_ROOT = REPO_ROOT / 'static' / 'SCC'
DOCUMENTED_SCHEMA_VERSION = 34
MIGRATION_ENTRY = '/static/SCC/import/jsonBackwardsCompatibility.js'
SKILL_ROOT = REPO_ROOT / 'Agents' / 'hermes' / 'scc'
GROUP_DESIGN = 'Docs/marmot-state-sync.md in the source repository'
INFO_PATH = '/api/agent-info'
PROTOCOL_PATH = f'{INFO_PATH}/protocol'
CHART_SCHEMA_PATH = f'{INFO_PATH}/chart-schema'
SKILL_ARCHIVE_PATH = '/api/agent-skill'
SKILL_ARCHIVE_NAME = 'scc-agent-skills.zip'
API_BASE_URL = '/'
ZIP_EPOCH = (1980, 1, 1, 0, 0, 0)
RELATIVE_IMPORT = re.compile(r"""(?:\bfrom|\bimport)\s*['"](\.{1,2}/[^'"]+)['"]""")


def module_closure(entry):
    found, pending = [], [PurePosixPath(entry)]
    while pending:
        url = pending.pop()
        if url in found:
            continue
        found.append(url)
        source = (REPO_ROOT / str(url).lstrip('/')).read_text()
        for spec in RELATIVE_IMPORT.findall(source):
            parts = []
            for part in (url.parent / spec).parts:
                if part == '..':
                    parts.pop()
                elif part != '.':
                    parts.append(part)
            pending.append(PurePosixPath(*parts))
    return [str(url) for url in found]


def migration_runner():
    modules = []
    for url in module_closure(MIGRATION_ENTRY):
        content = (REPO_ROOT / url.lstrip('/')).read_bytes()
        modules.append({'path': url, 'sha256': hashlib.sha256(content).hexdigest()})
    return {
        'runtime': 'JavaScript ES module; runs unmodified in Node.js 20+ with no browser APIs',
        'entry': MIGRATION_ENTRY,
        'export': 'migrateChart',
        'signature': 'async migrateChart(chart) -> whether anything changed; the chart is changed in place to the current schema',
        'pieces': 'migratePieces({schema, pieces, deleted}) -> the same at the current schema, for an entry written at an older one',
        'newerSchemaError': 'NewerSchemaError is thrown when chart._schemaVersion exceeds the current version',
        'modules': modules,
        'installation': (
            'Download every listed module to the same relative path under one directory, '
            'then import the entry from that directory.'
        ),
        'example': (
            "import { migrateChart } from './static/SCC/import/jsonBackwardsCompatibility.js';\n"
            'await migrateChart(chart);'
        ),
        'verification': (
            'Run only code you have reviewed. Cache reviewed modules by sha256 and review again '
            'when a hash changes; migrate decrypted charts locally and never send them to the server unencrypted.'
        ),
    }


MIGRATION_RUNTIME = PurePosixPath('scc-charts/scripts/migration-runtime')
MIGRATION_REVIEW = (
    'Read all five complete modules before execution. Migration functions only transform their chart argument. '
    'No filesystem, network, dynamic imports, eval, credential access or key use. rowIds.js uses crypto.getRandomValues '
    'for the IDs the move to pieces gives each row. config.js defines an unused isMobile function referencing window; '
    'countSeries.js defines an unused randomUUID helper. Neither is called by migrateChart or migratePieces. Preserve '
    'these upstream modules unmodified. Diff and review changed hashes before approving replacements.'
)


def skill_files():
    runtime = SKILL_ROOT / MIGRATION_RUNTIME
    return sorted(
        path for path in SKILL_ROOT.rglob('*')
        if path.is_file() and '__pycache__' not in path.parts and path.suffix != '.pyc'
        and not any(part.startswith('.') for part in path.relative_to(SKILL_ROOT).parts) and runtime not in path.parents
    )


def migration_runtime_entries():
    """The live migration modules and a reviewed.json pinning them, as (archive path, bytes)."""
    runner = migration_runner()
    reviewed = {
        'appVersion': config.APP_VERSION,
        'currentVersion': DOCUMENTED_SCHEMA_VERSION,
        'entry': runner['entry'],
        'review': MIGRATION_REVIEW,
        'modules': runner['modules'],
    }
    entries = [(str(MIGRATION_RUNTIME / url.lstrip('/')), (REPO_ROOT / url.lstrip('/')).read_bytes())
               for url in (m['path'] for m in runner['modules'])]
    entries.append((str(MIGRATION_RUNTIME / 'reviewed.json'), (json.dumps(reviewed, indent=2) + '\n').encode()))
    return entries


_skill_archive_cache = {'signature': None, 'data': None}


def skill_archive():
    files = skill_files()
    if not files:
        raise OSError('Agent skill package is missing')
    runtime = migration_runtime_entries()
    signature = (tuple((str(path), path.stat().st_mtime_ns, path.stat().st_size) for path in files),
                 tuple((name, hashlib.sha256(data).hexdigest()) for name, data in runtime))
    if _skill_archive_cache['signature'] != signature:
        contents = sorted([(path.relative_to(SKILL_ROOT).as_posix(), path.read_bytes()) for path in files] + runtime)
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, 'w', zipfile.ZIP_DEFLATED) as archive:
            for name, data in contents:
                entry = zipfile.ZipInfo(name, ZIP_EPOCH)
                entry.compress_type = zipfile.ZIP_DEFLATED
                entry.external_attr = 0o644 << 16
                archive.writestr(entry, data)
        _skill_archive_cache.update(signature=signature, data=buffer.getvalue())
    return _skill_archive_cache['data']


def skill_front_matter(skill_md):
    match = re.match(r'---\n(.*?)\n---', skill_md.read_text(), re.S)
    fields = {}
    for line in (match[1].splitlines() if match else []):
        key, sep, value = line.partition(':')
        if sep and not line.startswith((' ', '\t')):
            fields[key.strip()] = value.strip()
    return fields


def agent_skills():
    data = skill_archive()
    skills = []
    for skill_md in sorted(SKILL_ROOT.glob('*/SKILL.md')):
        fields = skill_front_matter(skill_md)
        skills.append({
            'name': fields.get('name', skill_md.parent.name),
            'version': fields.get('version'),
            'description': fields.get('description'),
            'directory': skill_md.parent.name,
        })
    return {
        'path': SKILL_ARCHIVE_PATH,
        'format': 'zip',
        'fileName': SKILL_ARCHIVE_NAME,
        'sha256': hashlib.sha256(data).hexdigest(),
        'sizeBytes': len(data),
        'skillFormat': 'Agent Skills: one directory per skill with a SKILL.md (YAML front matter), scripts/ and references/',
        'skills': skills,
        'installation': (
            'Unzip and copy every skill directory, names unchanged, into the agent\'s skills directory. '
            'README.md in the archive lists requirements, the install location for Hermes, and how to connect an account.'
        ),
        'verification': (
            'Compare the archive sha256 with this value before installing, and review the scripts '
            'before running them. The archive contains no identity, keys or chart data.'
        ),
    }


def chart_schema():
    properties = {}
    for name in ('chartType', 'chartName', 'siloMode', 'creditColor', 'chartUrl'):
        properties[name] = {'type': 'string'}
    for name in ('id', 'chartKey', 'publicKey', 'ownerName'):
        properties[name] = {'type': ['string', 'null']}
    for name in ('shared', 'acceptingEdits', 'minuteChart', 'hasTimestamps',
                 'fanVisible', 'placeZerosBelowFloor'):
        properties[name] = {'type': 'boolean'}
    for name in ('chartCapacity', 'chartWindow', 'binDay'):
        properties[name] = {'type': 'integer'}
    for name in ('lastModified', 'containerHeight'):
        properties[name] = {'type': ['number', 'null']}
    for name in ('legend', 'LineCuts', 'CelLines',
                 'fitDefaults', 'TextNotes', 'lineVisibility', 'seriesVisibility',
                 'lineStyles', 'traceStyles', 'credits'):
        properties[name] = {'type': 'object', 'additionalProperties': True}
    properties['Silos'] = {'type': 'array', 'items': {'type': 'object'}}
    properties['notes'] = {'type': 'array', 'items': {'type': 'object'}, 'description': (
        "Messages between the people who can edit a shared chart, shown in its Chat tab: {id, text, author, timestamp}. author is the writer's "
        'public key (64 hex characters), timestamp and edited (there once the text was changed) are Unix seconds, and id is a number no other '
        'note has. At most 500 characters each and 100 per chart: whoever adds one over that removes the oldest. Change or remove only your '
        "own, and write one only when the user asks. Notes with any other author aren't shown; leave them alone."
    )}
    for name, who in (('memberNames', 'person it is shared with, by public key'), ('teamNames', 'team it is shared with, by ID')):
        properties[name] = {'type': 'object', 'additionalProperties': {'type': 'string'},
                            'description': f"The name of each {who}, written by the owner's client. Never edit it."}
    properties.update({
        'AimLines': {'type': 'object', 'additionalProperties': {'type': 'object'}, 'description': (
            'Goals by ID. direction is horizontal (a level, y1 equal to y2), diagonal (from y1 at date1 to y2 at date2) or range: '
            'a band shaded in style.color at 25% opacity from y1 (lowest) to y2 (highest), between date1 and date2. scc.py add-aim.'
        )},
        'PhaseLines': {'type': 'object', 'additionalProperties': {'type': 'object'}, 'description': (
            'Event markers by ID. direction is top or bottom (a line at verticalLineDate with its label at verticalLineY) or range: '
            'the dates from verticalLineDate to horizontalEndDate shaded in style.color at 25% opacity, with the label at the top. scc.py add-phase.'
        )},
        'lineVisibility': {'type': 'object', 'properties': {
            'hiddenAimLines': {'type': 'object', 'additionalProperties': {'const': True}, 'description': 'Individually hidden AimLines IDs. Remove the entry to show the line.'},
            'hiddenPhaseLines': {'type': 'object', 'additionalProperties': {'const': True}, 'description': 'Individually hidden PhaseLines IDs. Remove the entry to show the line.'},
            'hiddenTrendlines': {'type': 'object', 'additionalProperties': {'const': True},
                                 'description': 'Map of hidden CelLines IDs. Remove an ID to enable the line; global and series visibility still apply.'},
        }},
        '_schemaVersion': {'const': DOCUMENTED_SCHEMA_VERSION},
        'tags': {
            'type': 'array', 'items': {'type': 'string', 'maxLength': 50},
            'description': (
                "The chart's labels in its owner's chart list, where each label opens like a folder; a chart can have several. "
                'Users may call them folders, tags or groups. A label is there to group charts: use a few broad ones that '
                'several charts share, never one per chart. Case is kept and compared ignoring case. The app applies only the '
                "owner's tags; a member's own labels for a chart shared with them stay on their device. scc.py label changes them."
            ),
        },
        'siloWidthUnits': {'type': 'number'},
        'fanOffset': {
            'type': 'object', 'required': ['x', 'y'],
            'properties': {'x': {'type': 'number'}, 'y': {'type': 'number'}},
        },
        'yDecades': {
            'type': 'array', 'minItems': 2, 'maxItems': 2,
            'items': {'type': 'integer', 'minimum': -3, 'maximum': 6},
        },
        'celerationZoom': {
            'type': 'integer', 'enum': [1, 2, 3, 6],
            'description': ('Celeration zoom z: the 34-degree line stands for x2 per z standard celeration periods, '
                            'and each decade is z times as tall. 1 is the Standard Celeration Chart.'),
        },
        'series': {
            'type': 'object', 'required': ['xValues', 'siloIds', 'timing'],
            'properties': {
                'xValues': {'type': 'array', 'items': {'type': 'number'}},
                'siloIds': {'type': 'array', 'items': {'type': 'integer'}},
                'timing': {
                    'type': 'array', 'items': {'anyOf': [{'type': ['number', 'null']}, {'const': '__SKIP__'}]},
                    'description': 'Observation length in minutes. On a minuteChart chart every row needs a value above 0.',
                },
                'ids': {'type': 'string', 'description': 'Five characters per row, its ID among the rows at the same time, in the order of xValues. '
                                                         'scc.py leaves them out of files and gives every row its own back.'},
            },
            'additionalProperties': {
                'type': 'array',
                'items': {'anyOf': [{'type': ['number', 'null']}, {'const': '__SKIP__'}]},
            },
        },
    })
    return {
        '$schema': 'https://json-schema.org/draft/2020-12/schema',
        'title': f'SCC decrypted chart structure, version {DOCUMENTED_SCHEMA_VERSION}',
        'description': (
            'Structural schema, not a complete chart validator. Nested presentation and '
            'annotation objects are intentionally open; preserve their existing contents. '
            'Consult sourceDefinitions for their application definitions.'
        ),
        'type': 'object',
        'required': ['_schemaVersion', 'series', 'chartType', 'minuteChart', 'traceStyles'],
        'properties': properties,
        'additionalProperties': True,
    }


def check_documented_schema():
    migration_source = (SCC_ROOT / 'import' / 'jsonBackwardsCompatibility.js').read_text()
    match = re.search(r'export const CURRENT_SCHEMA_VERSION = (\d+);', migration_source)
    if not match or int(match[1]) != DOCUMENTED_SCHEMA_VERSION:
        raise ValueError('Agent schema documentation must be updated for the application schema')


def protocol_summary(protocol_version, accepted_protocol_versions):
    return {
        'header': 'X-TC2-Version',
        'currentVersion': protocol_version,
        'acceptedVersions': sorted(accepted_protocol_versions),
        'rejectionStatus': 426,
        'onRejection': f'Install agentSkills from {INFO_PATH} again; it always speaks the current protocol.',
        'note': 'Transport protocol version is distinct from chart schema version.',
    }


def build_agent_info(protocol_version, accepted_protocol_versions):
    check_documented_schema()
    return {
        'infoVersion': 3,
        'product': 'SCC',
        'what': (
            'Standard Change Chart: a web app for Standard Celeration Charts, time series on a calendar x-axis and a ratio y-axis. '
            'Charts are end-to-end encrypted, so there is no plain endpoint to read or write one: use the client in agentSkills.'
        ),
        'appVersion': config.APP_VERSION,
        'start': [
            f'Download {SKILL_ARCHIVE_PATH}, compare its SHA-256 with agentSkills.sha256, and unzip it into your skills directory.',
            'Install its packages: python3 -m pip install cryptography coincurve (in a virtual environment if the system refuses).',
            'Ask the user for an account of your own: chart list, App Settings, tick Use our server and Advanced settings, then Manage '
            'accounts, Add account, "Is this for an AI agent? Yes". Never take their main account or a backup file.',
            "Run python3 scc-charts/scripts/scc.py setup --invite '<link>' at once: the link works once, for 15 minutes, and nothing else may open it.",
            'Run python3 scc-charts/scripts/scc.py list, then read scc-charts/SKILL.md. Every command takes --json and --help.',
        ],
        'agentSkills': agent_skills(),
        'connection': {
            'baseUrl': API_BASE_URL,
            'protocol': protocol_summary(protocol_version, accepted_protocol_versions),
            'changesPerMinute': config.PER_KEY_WRITE_LIMIT_PER_MINUTE,
            'requestsPerMinute': config.PER_KEY_READ_LIMIT_PER_MINUTE,
            'details': PROTOCOL_PATH,
        },
        'chartSchema': {'currentVersion': DOCUMENTED_SCHEMA_VERSION, 'details': CHART_SCHEMA_PATH},
        'documents': [
            {'path': PROTOCOL_PATH, 'readWhen': 'You write a client of your own instead of using scc.py: signing, endpoints, groups, encryption, all limits.'},
            {'path': CHART_SCHEMA_PATH, 'readWhen': 'You edit chart files field by field, or check the migration code: JSON schema, invariants, module hashes.'},
            {'path': '/static/SCC/scc-manual-ai-prompt.md', 'readWhen': 'The user asks how to do something in the app. The complete manual, in markdown; it is long.'},
        ],
        'privateKeys': 'Never send private identity keys or plaintext chart keys to this server.',
    }


def build_protocol_info(protocol_version, accepted_protocol_versions):
    check_documented_schema()
    return {
        'infoVersion': 3,
        'appVersion': config.APP_VERSION,
        'overview': INFO_PATH,
        'connection': {
            'baseUrl': API_BASE_URL,
            'urlResolution': 'Send API requests to baseUrl, which may be another host than this one. Resolve it, and every other relative URL, '
                             'against the origin serving this document: the agent documents, the skill, /static/ and links people open stay there.',
            'discoveryRequiresAuthentication': False,
            'transport': 'HTTPS with JSON request and response bodies',
            'protocol': protocol_summary(protocol_version, accepted_protocol_versions),
            'limits': {
                'changesPerMinute': config.PER_KEY_WRITE_LIMIT_PER_MINUTE,
                'requestsPerMinute': config.PER_KEY_READ_LIMIT_PER_MINUTE,
                'chartBytes': config.MAX_CHART_SIZE_BYTES,
                'storageBytes': config.PER_KEY_STORAGE_LIMIT_BYTES,
                'storageBytesPerDayOfTheAccount': config.PER_KEY_STORAGE_RATE_BYTES,
                'charts': config.PER_KEY_CHART_LIMIT,
                'peoplePerChart': config.MAX_CHART_MEMBERS,
                'teamsPerChart': config.MAX_CHART_TEAMS,
                'linksPerGroup': config.MAX_LINKS,
                'joinRequestsPerLink': config.MAX_JOIN_REQUESTS_PER_LINK,
                'peoplePerTeam': config.MAX_TEAM_MEMBERS,
                'teamsAnAccountIsAdminOf': config.MAX_TEAMS_PER_KEY,
                'ownerEntriesPerPersonGroupAndDay': config.MAX_OWNER_ENTRIES_PER_DAY,
                'invitesListed': config.MAX_INVITES_LISTED,
                'contactRequestsPerAccount': config.MAX_CONTACT_REQUESTS,
                'contactRequestsListed': config.MAX_CONTACT_REQUESTS_LISTED,
                'chartsPerGallery': config.MAX_GALLERY_CHARTS,
                'galleriesPerAccount': config.MAX_GALLERIES_PER_KEY,
                'onExcess': 'HTTP 429 for too many requests: wait a minute. Beyond the other limits the item is refused with too_large, quota, too_many '
                            'or too_often. Everything stored counts as storage, states and key messages too; a full account can still remove people '
                            'and delete charts.',
            },
            'identity': {
                'keyType': 'Nostr key: one secp256k1 key pair both signs and encrypts',
                'signing': 'BIP-340 Schnorr over the SHA-256 of the UTF-8 message bytes (as Nostr signs an event id); '
                           'signatures are base64 of the 64 raw bytes',
                'publicKeyEncoding': '64-character lowercase hex x-only public key (the npub, NIP-19, is for display only). '
                                     'Uppercase hex is refused.',
                'contactCode': 'What people give each other to become contacts: the npub, or a link to the website with '
                               '#contact={npub}&name={display name}, also shown as a QR code. Only the key counts; the name is a suggestion.',
                'userId': 'SHA-256 hex digest of the UTF-8 public-key hex string',
                'keyAgreement': 'secp256k1 ECDH; the shared secret is the 32-byte x-coordinate of the shared point',
                'requestSigning': (
                    'Every chart request sends X-TC2-Key (the hex public key; the server derives user_id from it), '
                    'X-Timestamp (Unix seconds, within 300 s of server time) and X-Signature: base64 Schnorr signature '
                    'over the UTF-8 string "METHOD\\nPATH?QUERY\\nTIMESTAMP\\nSHA256_HEX_OF_RAW_BODY". Unsigned '
                    'requests get HTTP 401; a 401 on a signed request means clock skew over 300 s or a message/body mismatch.'
                ),
                'legacyKeys': (
                    'Identities made before protocol 7 had a P-256 ECDSA signing key and a P-256 ECDH key (base64 DER '
                    'SPKI public keys). A request made with such a key gets HTTP 410: {migrated_to} if it was migrated, '
                    'else {error: "migrate_first"}. The only thing a P-256 key can still do is be migrated (see '
                    'endpoints.migrateIdentity). Charts still on protocol 7 can carry old P-256 signatures, so clients '
                    'verify ECDSA P-256 (P1363 r||s) there for keys that are not 64-hex. Groups have Schnorr signatures only.'
                ),
                'keyDerivation': (
                    'An old identity\'s Nostr private key is derived from its P-256 signing private key, so every '
                    'device holding it reaches the same key: take the 32-byte private scalar, HKDF-SHA256 with an empty '
                    'salt and info "scc-nostr-key-v1", 32 bytes; if the result is 0 or not below the secp256k1 order, '
                    'repeat with info "scc-nostr-key-v1:1", ":2" and so on.'
                ),
                'migrationRecord': (
                    'UTF-8 "scc-identity-migration-v1\\n{old_key}\\n{nostr_key}" (old_key base64 SPKI, nostr_key hex, '
                    'no trailing newline), signed by the old key (old_sig, ECDSA P-256 P1363) and by the Nostr key '
                    '(nostr_sig, Schnorr). It proves both keys are one identity; the server cannot forge it.'
                ),
                'subKeyHeader': (
                    'Signed requests also send X-TC2-Sub-Key: "1" for a sub-identity, "0" for a primary identity. '
                    'It is not signed and only feeds usage statistics. Agents always send "1".'
                ),
                'onboarding': (
                    'Install agentSkills of the overview first; its client implements everything below. '
                    'Ask the user for a sub-identity account link generated by the app. '
                    'Redeem it client-side and retain its identity keys locally. '
                    'The user must share existing charts with that identity, which accepts the invite (scc.py invites, accept); '
                    'knowing a chart UUID does not grant access.'
                ),
            },
            'endpoints': {
                'index': {
                    'method': 'GET', 'path': '/api/groups',
                    'returns': 'epoch, now (the server\'s time in Unix ms) and groups: [{group, gv, last, answers}] for every group the '
                               'identity owns, is a member of or reaches through a team it accepted: the newest gv and entry ID, and a number '
                               'that goes up with every accept, leave and join request. invite: true marks a group it was added to and has not '
                               'accepted; anyone can send those. No group is listed for a chart of a team whose owner left it. contact_requests: '
                               '[{npub, text, sig}] has the unanswered contact requests to the identity, oldest first (see groups.contactRequests).',
                },
                'fetch': {
                    'method': 'POST', 'path': '/api/groups/fetch',
                    'body': 'groups: {group: {last, gv, answers}} with what you have of each, or {} to start over; at most 100',
                    'returns': 'epoch, now and groups: {group, gv, last, answers, start, entries, more?, accept?, accepts?, requests?, migrations?} for '
                               'a group you are in. For others only {group} and one of {ended} with the owner entry that ended your access; {left} with '
                               'your own leave; {waiting: true} while your join request is open; {states} for a team you are not in, asked for '
                               'with through: the group of a chart that names it. start is true when entries holds all a client that starts over '
                               'needs: every owner entry and leave, the newest full state, and the pieces entries after it. With more, ask again '
                               'from the last entry ID you got, and add starting: true for the rest of a start; read its parts as one. accept is '
                               'your own newest accept; accepts and requests are for owners and team admins. migrations, in the start of a chart '
                               'you had under protocol 7, are the records (see migrateIdentity) that tie the key you may have pinned for its owner '
                               'to the one they have now. postponed lists groups to ask for in the next request.',
                    'entry': '{id, at (Unix ms), kind, by (public key)} and, for an owner entry, state, keys? and full?; for pieces, entry; for a '
                             'leave, leave. Signed texts travel as {text, sig}, sealed ones as {text, data, sig}.',
                },
                'push': {
                    'method': 'POST', 'path': '/api/groups/push',
                    'body': 'items, at most 100: {type: "owner", state, keys?, full?, protocol7_rev?}, which builds on the state its prev names '
                            '(null makes the group); {type: "pieces", entry, urgent?: true}; {type: "accept", accept}; {type: "leave", leave}; {type: "refuse", '
                            'group, npub}; {type: "compact", group, covers}, right after a full state; {type: "team_state", by, state, keys?}, a '
                            'team state a restored server lost; {type: "contact_request", request: {text, sig}}; {type: "contact_answer", npub, declined?: true}, '
                            'your answer to the request of npub. urgent is for chat messages: the socket event groups_updated passes it on to '
                            'everyone but the sender, and their apps then fetch that chart at once.',
                    'returns': 'epoch, now and results in item order: {status: "ok", id?, gv?} or a refusal. The HTTP status is 200 even when '
                               'an item is refused.',
                    'refusals': {
                        'stale': 'the group went on: prev is not its newest state, a full state that a new state names does not cover its last '
                                 'entry, or an accept is not for your current since. Read it and build the change again',
                        'key': 'the entry is under an old group key: read the group and seal it again',
                        'team': 'a listed team has a newer state; team names it: read the team, then try again',
                        'team_key': 'a listed team has a newer key, so this owner entry needs a new group key; team names it',
                        'schema': 'the entry is at another chart schema than the server\'s, given in schema, or a state asks for a newer one: '
                                  'update the client',
                        'protocol7': 'the chart has a protocol-7 copy at revision rev: take it in first and name it in protocol7_rev',
                        'forbidden': 'the identity may not do this',
                        'deleted': 'the group is deleted', 'quota': 'the account\'s storage is full, or it has too many charts or teams',
                        'too_large': 'sealed content over 2 MB, a state or key message over 256 KB, or another signed text over 8 KB',
                        'too_many': 'too many people, teams, links or unanswered contact requests, see limits', 'too_often': 'too many owner entries in this group today',
                        'last_admin': 'a team keeps at least one admin',
                        'admin': 'an admin becomes a member before leaving', 'not_accepted': 'only someone who accepted can be an admin',
                        'invalid': 'malformed; error says how',
                    },
                },
                'join': {
                    'method': 'POST', 'path': '/api/groups/{group}/join',
                    'body': 'request: a signed join request; proof (see groups.links)',
                    'returns': 'status: ok (the owner or a team admin decides), member, link (expired or deleted), too_many or invalid (malformed)',
                },
                'verifyFail': {
                    'method': 'POST', 'path': '/api/sync/verify-fail', 'signed': True,
                    'body': '{group, reason}: something in the group that failed your checks, and why (up to 120 characters)',
                    'returns': '204, or 400 when group is not a group ID. Optional and only for diagnosis: nothing else happens.',
                    'limit': f'{config.RATELIMIT_VERIFY_FAIL} per IP address',
                },
                'protocol7': 'Charts whose owner has not moved them to a group yet: GET /api/charts lists them, and in migrations the records of the '
                             'people on your own charts whose key has changed. POST /api/charts/fetch {charts: {uuid: {rev, hv}}} returns the '
                             'charts, and POST /api/charts/push takes an editor\'s last change. DELETE /api/charts/{uuid}/access {left_at, sig} '
                             'leaves such a chart: left_at is the current Unix seconds, sig the identity\'s signature over '
                             '"tc2-left\\n{uuid}\\n{left_at}". Everything else about '
                             'protocol 7 is gone. protocol7Source shows how they are verified; scc.py moves an account\'s own charts by itself.',
                'redeemAccountLink': {'method': 'GET', 'path': '/api/secret-link/{link_id}'},
                'migrateIdentity': {
                    'method': 'POST', 'path': '/api/identity/migrate',
                    'body': 'the migration record: old_key, nostr_key, old_sig, nostr_sig. Not request-signed.',
                    'returns': '200 {migrated_to} when done or already done with the same key; 403 bad signature; '
                               '409 when the old key migrated to a different key, or the Nostr key already has an identity. '
                               'Everything the old key owned or could access moves to the Nostr key; chart UUIDs and content stay.',
                    'when': 'Once, before any other request with an identity made before protocol 7.',
                },
                'galleries': {
                    'what': 'A public gallery shows charts their owner published, to anyone with its link {server}/g/{id}, and lets them copy one '
                            'into their own charts. Its charts are readable copies on the server, not encrypted: publish only when the user asked. '
                            'Only charts the account owns. A copy leaves out notes (the chart\'s and each series\' traceStyles notes), memberNames, '
                            'teamNames, ownerName, keys and sync fields (galleries.js publicCopy). Copies count towards the storage limit.',
                    'mine': {'method': 'GET', 'path': '/api/galleries', 'signed': True,
                             'returns': '{galleries: [{id, name, charts: [uuid], created}], copies: {uuid: changed}}; changed is the Unix ms of the '
                                        'newest change the server\'s copy has. Every gallery call below returns the same.'},
                    'publish': {'method': 'POST', 'path': '/api/galleries', 'signed': True,
                                'body': '{name (1 to 100 characters, only the owner sees it), charts: [uuid] in order, copies: [{chart, changed, content}]}',
                                'returns': 'the same as mine, plus id of the new gallery'},
                    'change': {'method': 'POST', 'path': '/api/galleries/{id}', 'signed': True,
                               'body': '{charts?: the whole new list, name?, copies?}. The link stays the same; a chart no gallery lists any more loses its copy. Deleting a chart '
                                       'does not change galleries: take it out of them too. Fetch mine first, since charts replaces what other devices added.'},
                    'unpublish': {'method': 'DELETE', 'path': '/api/galleries/{id}', 'signed': True, 'returns': 'the same as mine; the link stops working'},
                    'sendCopies': {'method': 'POST', 'path': '/api/galleries/copies', 'signed': True,
                                   'body': '{copies: [{chart, changed, content}]} for charts in one of the account\'s galleries. A copy whose changed is not '
                                           'above the stored one is ignored, so a device that is behind changes nothing. '
                                           'Each chart at most once in a request, here and in publish and change.',
                                   'when': 'After every change to a published chart, as the app does. changed: the newest piece version\'s ms, or the '
                                           'time of the group\'s newest entry. Send only charts the user published through your client, by '
                                           'your own record: take charts off it that the server no longer lists, never add those it lists.'},
                    'public': 'GET /api/galleries/{id}/charts gives {charts: [{chart, name, labels, changed}]} and GET /api/galleries/{id}/charts/{uuid} '
                              'one copy, both unsigned. 404 when the gallery or chart is not published.',
                    'errors': '400 malformed (error says how), 403 a copy of a chart in none of your galleries, 404 not your gallery, '
                              '413 too large or storage full, 429 too many galleries or requests.',
                    'client': 'scc.py galleries, publish, gallery-remove, unpublish, update-galleries; push sends a published chart\'s copy by itself. '
                              'Only charts published with its publish are kept current; publish others once more to the same gallery.',
                    'source': ['/static/Server/galleries.js', '/static/SCC/galleryPage.js'],
                },
                'publicLinks': {
                    'what': 'A public link {server}/p/{id} shows one chart to anyone, on a page with a preview picture for social media. The app draws the image, and draws it again after '
                            'changes, yours too, once the device that made the link has them. scc.py can\'t draw one: the user makes the link in the app, '
                            'with Share > Public > Create public link. Images are not encrypted and count towards the storage limit.',
                    'mine': {'method': 'GET', 'path': '/api/public-links', 'signed': True,
                             'returns': '{links: [{id, chart, changed}]}; changed is the Unix ms of the newest change the image shows'},
                    'put': {'method': 'POST', 'path': '/api/public-links', 'signed': True,
                            'body': '{chart: uuid, changed, svg, png, id?}. A chart has one link: this makes it, or replaces its image when changed is newer. '
                                    'With id it only updates, and is refused with 404 when that link was deleted. svg is well-formed SVG without doctype, '
                                    'comments, script, a or foreignObject. png is the preview: 1200 by 630 pixels, in base64, 1 MB at most.',
                            'returns': '{id, chart, changed}'},
                    'delete': {'method': 'DELETE', 'path': '/api/public-links/{chart uuid}', 'signed': True,
                               'returns': '{deleted: whether there was one}. Deleting the chart itself deletes its link too.'},
                    'public': 'GET /p/{id} (page), /p/{id}.svg and /p/{id}.png (preview), unsigned, or 404 once the link is deleted.',
                    'errors': '400 malformed (error says how), 404 no such link, 413 too large or storage full, 429 too many requests.',
                    'source': ['/static/Server/publicLinks.js', '/static/SCC/ui/publicLinkDialog.js'],
                },
            },
            'groups': {
                'what': (
                    'Every synced chart is a group with one ordered stream of entries. The server keeps the stream, hands each member what '
                    'it has not seen and enforces who may read and write, but can read or forge nothing: clients check every signature '
                    'and role themselves. Groups are of kind chart, contacts (an identity\'s own contact list; an entry for the identity itself is the name '
                    'it was given on one of its devices) or team. Design and '
                    'reasons: ' + GROUP_DESIGN + '.'
                ),
                'signedTexts': (
                    'A signed text is JSON, sent and stored exactly as it was signed. Its signature is identity.signing over '
                    '"{context}\\n{text}". The hash of a state is the SHA-256 of its text, in hex.'
                ),
                'texts': {
                    'state': 'scc-group-state: {group, kind, chart, owner, members: {npub: {role, since, via?}}, teams: {team: {role, since, gv, '
                             'hash}}, gone, links: {link: {role, expires}}, key: {n, id}, gv, deleted, prev, also?, full?, schema?}. prev is the hash of '
                             'the state before it, null in the first; also lists states taken in that are not before it (see serverRestore); full '
                             'is the hash of the full state everyone started afresh from, carried on by later states under the same key. schema, '
                             'which no state has today, is the chart schema it takes to read the state: if it is above yours, check only who signed '
                             'it and stop. A team has owner null and chart "", neither also nor full, and nonce in its first state. Roles are view and edit, or admin '
                             'and member in a team. since is the gv that added someone; the owner is not in members. Signed by the owner, or by an '
                             'admin of the state before.',
                    'keys': 'scc-group-keys: {group, gv, n, id, wrapped: {npub: wrap}, teams: {team: {key, wrapped}}}; a team\'s also has older: '
                            '[{n, id, wrapped}]. Comes with the owner entry that needs it.',
                    'sealed': 'scc-group-sealed: the head {type: pieces|full, group, chart, key, schema}; a full state adds covers, the last entry '
                              'it includes, and teams, the highest gv named for each; a pieces entry written through a team adds via: {team, '
                              'gv, hash}. The signature is over "scc-group-sealed\\n{head}\\n{SHA256_HEX(sealed bytes)}", and the hash of a full '
                              'state is the SHA-256 of that text.',
                    'leave': 'scc-group-leave: {group, npub, gv}; counts when gv is at least the member\'s since',
                    'accept': 'scc-group-accept: {group, npub, chart, owner, since, name, at}; for a team {group, npub, since, gv, hash, at} with the '
                              'state it starts from. at is Unix ms, above that of your last accept of the group. Counts for the member\'s current '
                              'since only.',
                    'join': 'scc-group-join: {group, link, npub, name}',
                    'contactRequest': 'scc-contact-request: {npub, to, name, at}: the sender, the recipient, the sender\'s name encrypted like that of a '
                                      'chart\'s member (keys.names) with the recipient\'s contacts group ID as the salt, and Unix ms.',
                },
                'sealing': (
                    'data = base64(12-byte IV || AES-256-GCM(gzip(JSON))) under the group key, with additional authenticated data '
                    '"scc-group-sealed\\n{head}". The JSON is {chart, schema, pieces: [[key, version, value]], deleted: [[key, version]]}. It may '
                    'unpack to 32 MB at most. Drop an entry whose JSON is not strict (NaN, a byte order mark), or with a value that nests more '
                    'than 32 deep, holds an infinite number or has a key "__proto__".'
                ),
                'groupIds': {
                    'what': 'The first 32 hex characters of the SHA-256 of these texts. Check the ID of every group: it says whose it is.',
                    'chart': 'scc-group-id\\nchart\\n{owner}\\n{uuid}',
                    'contacts': 'scc-group-id\\ncontacts\\n{owner}',
                    'team': 'scc-group-id\\nteam\\n{creator}\\n{nonce}, with the nonce (32 hex characters) of its first state, which its creator '
                            'signs as the only admin',
                },
                'contactRequests': (
                    'Whoever adds someone as a contact by their code sends them a contact_request, so that they can add the sender too. Sent only '
                    'when the user adds someone themselves. The recipient reads it from contact_requests in the index, checks that npub signed it and '
                    'that to is the recipient, and asks the user, who knows the name only as the sender typed it. Accepting writes the sender into the '
                    'recipient\'s own contacts, then sends a contact_answer, which deletes the request. A sender who is in the contacts already gets that '
                    'answer without the user being asked. With declined: true the server keeps no more than that npub was declined: it answers later '
                    'requests of theirs with ok and drops them, until the recipient sends them a request. The sender is never told of an answer. '
                    f'An account can have {config.MAX_CONTACT_REQUESTS} requests that were declined or have waited for less than {config.CONTACT_REQUEST_DAYS} days. '
                    'The server announces new and answered ones to the recipient with the socket event contact_requests_updated. '
                    'scc.py invites, accept and decline handle them.'
                ),
                'keys': {
                    'derivation': 'HKDF-SHA256 to 32 bytes unless said otherwise; "shared" is identity.keyAgreement of one person\'s private '
                                  'and the other\'s public key. Wraps are base64 AES-256-KW.',
                    'groupKey': '32 random bytes; its ID is the first 32 hex characters of SHA-256("scc-key-id\\n{group}\\n{key hex}"). A new one '
                                'whenever someone is removed, has left or may only view from now on, or a listed team has a new key.',
                    'wrapForMember': 'from shared, salt the group, info "scc-key-wrap"',
                    'wrapForTeam': 'from the team\'s key, salt the chart\'s group, info "scc-team-wrap"',
                    'wrapOlderTeamKey': 'from the team\'s key, salt the team, info "scc-older-key"',
                    'names': 'AES-256-GCM, IV in front, base64: key from shared, or in a team\'s join request from the link\'s secret, salt the '
                             'group, info "scc-name"',
                },
                'links': (
                    'https://<server or link host>/join/{group}/{link}#c.{owner}.{secret} for a chart, #t.{gv}.{hash}.{secret} for a team. '
                    'The proof of a join request is HMAC-SHA256, in hex, of "scc-group-join\\n{text}" under the secret. The owner, or an '
                    'admin, approves each request in the app; then the group lists the joiner, who posts an accept. Links last 14 days.'
                ),
                'linkHost': 'Join links and account invites may use a link host (e.g. link.example.org) that '
                            'answers every request with a redirect to the same path and query on the server. Find the '
                            'server by requesting the link without its #part and reading the Location header; scc.py '
                            'does this (link_server).',
                'pieces': {
                    'what': 'The units a chart is stored, sent and merged in. A key is a JSON array, compared as text: ["row", "{x}:{row ID}"] with '
                            'the value [x, siloId, timing, {series: count}]; ["series", id] true; ["style", id] {styles, trend}; ["line", '
                            'collection, id]; ["note", id]; ["frame", "chart"|"zoom"|"silos"] with the fields that change together; ["member", '
                            'npub] and ["team", id] names; ["lineStyles"] without trend; and [field] for every other top-level field. The names and '
                            '["ownerName"] count only from the owner.',
                    'accepted': 'Every client leaves out a piece that does not fit, so send only ones that do. A key takes at most 1024 characters, and '
                                'a value at most 262144 as canonical JSON. A count or time is a number, null or "__SKIP__"; siloId is a whole number '
                                'from 0; x is written in the key as JavaScript writes it. Styles, lines, notes and frames are objects; a frame has '
                                'only its own fields and can not be deleted; the id in a note is the one in its key. A known top-level field has the '
                                'type that ' + CHART_SCHEMA_PATH + ' gives it, or null. piecesSource has every rule (isWritablePiece, isPlain).',
                    'versions': '[ms, random] with ms in server time (stop if that is more than a day from your own clock) and above every version it replaces, and random 8 characters of 0-9A-Za-z. The higher '
                                'one wins; at the same version the greater value as canonical JSON. A deletion leaves a marker with a version. A new '
                                'row has version 0, and so has whatever nobody changed since the chart came from protocol 7 or another chart. Count '
                                'series are shown in the order of their versions.',
                    'canonicalJson': 'No spaces, keys sorted by UTF-16 units, numbers as JavaScript writes them, and every character from U+007F on as '
                                     '\\uXXXX in lower case. Control characters are \\b, \\f, \\n, \\r, \\t or \\u00xx.',
                    'merging': 'Any order, any number of times, gives the same chart, so there are no conflicts to resolve. Send only what you changed.',
                    'neverSent': 'id, chartKey, publicKey, shared, acceptingEdits, lastModified and _schemaVersion; take the owner and roles from the '
                                 'group state',
                },
                'reading': (
                    'Check that each state names the one before it in prev, gv goes up and the newest is signed by the pinned owner. Start from the '
                    'newest full state, take the entries after its covers in order, and judge each by the group state in force at its point: signed '
                    'by its author, under that state\'s key, by the owner or an editor, or through a listed team with edit whose named state has both '
                    'the author and the chart\'s owner, and, in a pieces entry, no version more than a day ahead of at. Drop what fails and go on. '
                    'When a state names another full than the one before it, its entry must carry that full state: drop what you have of the chart '
                    'but your own unsent changes, and go on from it. Stop at a state that does not fit, a named full state that is missing, or a '
                    'schema above yours. Keep the hashes of all states you accepted; if your newest is neither among the server\'s nor in an also '
                    'of theirs, stop, or as the owner see serverRestore.'
                ),
                'accepting': (
                    'Take a group in only when you own it, your own accept names it with its chart and owner, you asked through its link, '
                    'it comes through a team you accepted, or the user accepts the invite. Pin the owner then, and treat a group that '
                    'names a chart you have from another owner as a conflict. Anyone can invite anyone under any name, so show the public key of '
                    'someone the user does not know.'
                ),
                'ownerWork': (
                    'An owner\'s client, when it sees them: a new key after a member left or when a listed team has one; members\' names as pieces; '
                    'and after 200 entries a full state, then compact. Whenever someone loses the right to read or write, the entry has a new key '
                    'and a full state named in full that covers every entry before it. scc.py does this for its account.'
                ),
                'serverRestore': 'A new epoch means the server was restored from a backup: start over on every group and send what it lacks. If an '
                                 'owner\'s client knows states the server does not have, it posts one after the server\'s newest, with a new key and '
                                 'a named full state, that takes both in: whoever is off in either stays off, whoever was added in either is on, and '
                                 'also lists the hashes of the states the server lacks. Other members wait for it.',
            },
            'clientSource': '/static/Server/groupSync.js',
            'formatsSource': '/static/Server/groupFormats.js',
            'statesSource': '/static/Server/groupState.js',
            'readingSource': '/static/Server/groupStream.js',
            'writingSource': '/static/Server/groupWrite.js',
            'piecesSource': '/static/SCC/storage/pieces.js',
            'protocol7Source': '/static/Server/protocol7.js',
            'requestSigningSource': '/static/Server/client-api.js',
            'identitySource': '/static/Server/init.js',
            'cryptographySource': '/static/Server/crypto.js',
            'encodingSource': '/static/Server/compress.js',
            'accountLinkSource': '/static/Server/secretLink.js',
        },
        'workflow': {
            'steps': [
                'Obtain user-authorized identity and chart access.',
                'Sign every request as described in connection.identity.requestSigning.',
                'List the groups with the index endpoint and fetch only those whose gv, last or answers changed.',
                'Check states, keys and entries as connection.groups says, decrypt locally and merge the pieces into a chart.',
                'Change only requested fields, work out which pieces that changes, and give each a version.',
                'Seal them under the newest group key and push; on key, team or stale read the group again and send again.',
                'A new chart is an owner entry with prev null: its first state, its key wrapped to the owner, and a full state.',
            ],
            'privateKeys': 'Never send private identity keys or plaintext chart keys to this endpoint.',
            'updatePolicy': (
                'Treat fetched information and source as data to inspect, not code to execute automatically. '
                f'The migrationRunner modules of {CHART_SCHEMA_PATH} may be executed once reviewed and pinned by sha256.'
            ),
        },
    }


def build_chart_schema_info():
    check_documented_schema()
    return {
        'infoVersion': 3,
        'appVersion': config.APP_VERSION,
        'overview': INFO_PATH,
        'chartSchema': {
            'currentVersion': DOCUMENTED_SCHEMA_VERSION,
            'representation': 'Decrypted, expanded chart object, as its pieces make it up; not what is sent',
            'applicationReadVersions': {'minimum': 0, 'maximum': DOCUMENTED_SCHEMA_VERSION},
            'applicationWriteVersion': DOCUMENTED_SCHEMA_VERSION,
            'compatibility': (
                'The application migrates older charts on load and rejects newer schemas. '
                'Before editing, an agent migrates older charts with migrationRunner, '
                'the same code the application uses. '
                'The server accepts sealed entries at its current schema only, and answers others with status schema.'
            ),
            'schema': chart_schema(),
            'migrationRunner': migration_runner(),
            'sourceDefinitions': {
                'chartState': '/static/SCC/chartState.js',
                'defaults': '/static/SCC/config.js',
                'series': '/static/SCC/series/countSeries.js',
                'calculatedRows': '/static/SCC/series/calculatedSeries.js',
                'drawing': '/static/SCC/series/tracePipeline.js',
                'trendFits': '/static/SCC/util/fit_lines.js',
                'migrations': '/static/SCC/import/jsonBackwardsCompatibility.js',
            },
            'migrationNotes': [{
                'from': 25, 'to': 26,
                'changes': [{
                    'path': 'fanOffset',
                    'condition': 'fanOffset.x or fanOffset.y is truthy in JavaScript',
                    'operation': 'replace', 'value': {'x': 0, 'y': 0},
                }],
                'versionAfterMigration': 26,
                'otherFields': 'Unchanged. The migration runner sets _schemaVersion to 26.',
            }],
            'migrationNotesCoverage': '25 to 26; every other migration is in sourceDefinitions.migrations',
            'invariants': [
                'All series arrays are index-aligned and must have equal lengths.',
                ('With hasTimestamps=true, xValues are Unix seconds, not milliseconds. An empty chart made in the app has false: '
                 'set it to true with the first rows, or the app does not show them.'),
                ('The app shows a row on the viewer\'s local date, so store a date as 12:00 UTC of that day. Midnight UTC is the '
                 'day before everywhere in the Americas.'),
                'For daily feeds, compare UTC calendar dates when deduplicating; old rows may not be at midnight.',
                ('Rows outside the chart are stored but not drawn, and no trend uses them: those in or before the column of their silo\'s '
                 'startDate, and those past its last column (Daily 280, Weekly 200, Monthly 240 and Yearly 200 columns, or the silo\'s share).'),
                'Never reuse the key of a deleted series: rows can still hold its values.',
                ('A chart shows at most 50 series: those whose ["series", id] pieces have the lowest versions. The others and their counts '
                 'stay in the pieces, and show once one of the 50 is deleted.'),
                ('Leave the counts of deleted series out of a full state and out of rows you write. To bring a series back, also '
                 'write again the rows that hold counts of it.'),
                'Multiple observations on one date are valid; deduplicate only as required by the feed.',
                'Preserve unknown fields and all unrelated data, styles, credits and lines.',
                'yDecades contains a lower and upper exponent; the lower must be less than the upper.',
                'celerationZoom is 1, 2, 3 or 6. At zoom z the standard height holds 6/z decades.',
                'legend.width is the user\'s legend width in unscaled pixels, or null to fit the series names. Leave it as it is.',
                'Each count series needs matching traceStyles entries; series keys are opaque identifiers.',
                ('traceStyles rows carry errorBars (none, range, percentile, sd), errorBarPercentiles [lower 0-49, upper 51-100], '
                 'errorBarCap (pixels) and candleColors (redGreen, the default, or mono). Error bars are drawn only on mean, median, min, max, '
                 'first and last rows without acrossXAgg, from every reading in the column including zeros and below-floor values.'),
                ('onXAgg ohlc draws a candle per column from its readings ordered by timestamp (open first, close last), '
                 'leaving out zeros and below-floor values. Give each reading its real timestamp in xValues: '
                 'readings stamped with one shared time give an arbitrary open and close.'),
                ('CelLines entries carry style.labelPosition (start, middle or end; middle is the middle of the fitted part, '
                 'before any forecast): where the app writes the line\'s rate on the chart. lineVisibility.trendLabels false '
                 'hides every rate label. A line with a band (bounceEnvelope not None) also shows the band under its rate as '
                 '"▲×A / ▼÷B" (the hover text says up and down): A = 10^bounceUpperOffset, B = 10^-bounceLowerOffset, the sign flipping when an edge '
                 'is on the other side of the line; the two usually differ. Hovering a line adds the dates it covers, the end marked (forecast) when forecast > 0. '
                 'Leave both as they are unless the user asks.'),
                ('Trend fits use every value at its real value, whatever yDecades shows. Theil-Sen, Quarter-intersect, '
                 'Split-middle-line and Median count each zero as "below the floor" (1/timing on minute charts, else 1; '
                 'Akritas-Theil-Sen, no substitute value): zeros count toward the 5-entry minimum and at least 2 entries must be '
                 'above zero. An aggregated zero of a minute chart has the floor of the reading it came from for min, max, first and last '
                 '(the lowest when several are equal), and for mean and median 1 over the minutes aggregated alike, of the rows where the series has a value. '
                 'Median, Quarter-intersect and Split-middle-line refuse when a median they use lands on a zero (half or more of the entries zero): '
                 '"A level can\'t be placed: too many zeros." / "A trend line can\'t be placed: too many zeros."; Theil-Sen still fits. '
                 'Least-squares, Mean and Power law leave zeros out; their CelLines entry then carries zerosLeftOut, '
                 'the number left out, shown on the hover. A power law leaves out entries on or before its origin. Bands use only values above zero. scc.py add-cel fits the same way.'),
                ('Since schema 34 a traceStyles row may carry combine {op: divide, multiply, add or subtract, series, agg}: a calculated row. '
                 'It is drawn per column from its own series with its own onXAgg (raw counts as median, ohlc as close), combined with '
                 'traceStyles[series][agg] as that row is drawn (its acrossXAgg included, itself calculated or not), then its own acrossXAgg. '
                 'Where either side has no value, or the result is 0 or less (dividing by 0 too), there is no point; no floor shadow, no error bars. '
                 'A loop of calculated rows, or a missing series or row, draws nothing. Its seriesName is its own: renaming the series '
                 'leaves it, and the legend, hover and crosshair show it without an aggregation. Never store calculated values as entries. '
                 'Deleting a series or row it needs first turns it into a new count series holding the values it showed (onXAgg raw, '
                 'no acrossXAgg) and moves its trend lines there. acrossXAgg fn sum is a rolling total of the last window columns that '
                 'have a value, below the bottom of the axis too, as rolling means are; not on minute charts. scc.py add-calculated makes one.'),
                ('Since schema 34 a CelLines entry may carry powerLawFit Least-squares (a power law fitted by least squares; absent is '
                 'Theil-Sen), and bands [{lower, upper, lowerFit, upperFit}] with bandShape (fixed or fitted) and bandShading (lines or '
                 'shaded). Each fit is {slope, intercept} in the same space as fitParams: log10 of the value against the x position, or for '
                 'a power law against log10 of the days since fitParams.origin. fixed: the trend\'s slope with the intercept moved by that '
                 'percentile of the residuals. fitted: a quantile regression for that share (1 to 99), so bands can narrow or widen; '
                 'the forecast then stops before the first position where two band edges change order. With bands present the app draws '
                 'them instead of the bounce fields, which still hold the first band at a fixed distance. bounceEnvelope is Percentile. '
                 'scc.py add-cel --bands fits them the same way.'),
            ],
        },
    }


def document_response(build, *args):
    try:
        info = build(*args)
    except (OSError, ValueError):
        return jsonify(infoVersion=3, error='Agent schema information is temporarily unavailable'), 503
    response = jsonify(info)
    response.headers['Cache-Control'] = 'no-cache'
    return response


@agent_info_bp.get(INFO_PATH)
def agent_info():
    from routes.helpers import ACCEPTED_CLIENT_VERSIONS, TC2_VERSION
    return document_response(build_agent_info, TC2_VERSION, ACCEPTED_CLIENT_VERSIONS)


@agent_info_bp.get(PROTOCOL_PATH)
def agent_protocol():
    from routes.helpers import ACCEPTED_CLIENT_VERSIONS, TC2_VERSION
    return document_response(build_protocol_info, TC2_VERSION, ACCEPTED_CLIENT_VERSIONS)


@agent_info_bp.get(CHART_SCHEMA_PATH)
def agent_chart_schema():
    return document_response(build_chart_schema_info)


@agent_info_bp.get(SKILL_ARCHIVE_PATH)
def agent_skill():
    try:
        data = skill_archive()
    except OSError:
        return jsonify(error='Agent skill package is temporarily unavailable'), 503
    response = send_file(
        io.BytesIO(data),
        mimetype='application/zip',
        as_attachment=True,
        download_name=SKILL_ARCHIVE_NAME,
        etag=hashlib.sha256(data).hexdigest(),
    )
    response.headers['Cache-Control'] = 'no-cache'
    return response
