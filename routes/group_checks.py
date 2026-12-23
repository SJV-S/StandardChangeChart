"""Reads and checks the signed texts of protocol 8. Formats: Docs/marmot-state-sync.md, Formats."""

from base64 import b64decode
import hashlib
import json
import re

import config
from routes.helpers import is_nostr_key, valid_uuid, verify_signature

STATE, KEYS, SEALED = 'scc-group-state', 'scc-group-keys', 'scc-group-sealed'
LEAVE, ACCEPT, JOIN = 'scc-group-leave', 'scc-group-accept', 'scc-group-join'
CONTACT = 'scc-contact-request'

ROLES = {'chart': ('edit', 'view'), 'contacts': (), 'team': ('admin', 'member')}
LINK_ROLES = {'chart': ('edit', 'view'), 'contacts': (), 'team': ('member',)}
MAX_TEXT_LENGTH = 256 * 1024
MAX_SHORT_TEXT_LENGTH = 8 * 1024
MAX_NAME_LENGTH = 512
MAX_SIGNATURE_LENGTH = 200

_RE_ID = re.compile(r'[0-9a-f]{32}')
_RE_LINK = re.compile(r'[0-9a-f]{16}')
_RE_HASH = re.compile(r'[0-9a-f]{64}')


class Refused(Exception):
    """An item that isn't stored; `status` tells the browser why."""

    def __init__(self, status, error=None, **details):
        super().__init__(error or status)
        self.result = {'status': status, **({'error': error} if error else {}), **details}


def require(condition, error, status='invalid'):
    if not condition:
        raise Refused(status, error)


def is_id(value):
    return isinstance(value, str) and _RE_ID.fullmatch(value) is not None


def is_hash(value):
    return isinstance(value, str) and _RE_HASH.fullmatch(value) is not None


def is_link(value):
    return isinstance(value, str) and _RE_LINK.fullmatch(value) is not None


def is_number(value, minimum=1):
    return isinstance(value, int) and not isinstance(value, bool) and minimum <= value < 2 ** 31


def decoded(text):
    """Browsers refuse base64 with anything else in it, so nothing like that is stored."""
    return b64decode(text, validate=True)


def text_hash(text):
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def group_id_of(*parts):
    """Anyone can tell from a group's ID whose it is: see Formats, Group IDs."""
    return text_hash('\n'.join(('scc-group-id', *parts)))[:32]


def read_signed(context, signed, public_key, max_length=MAX_SHORT_TEXT_LENGTH):
    """The object a text holds, once its signature by `public_key` checks out."""
    require(isinstance(signed, dict) and isinstance(signed.get('text'), str) and isinstance(signed.get('sig'), str),
            'text and sig required')
    text = signed['text']
    require(len(text) <= max_length and len(signed['sig']) <= MAX_SIGNATURE_LENGTH, 'text too long', 'too_large')
    require(verify_signature(public_key, decoded(signed['sig']), f'{context}\n{text}'.encode('utf-8')), 'bad signature')
    return read_object(text)


def not_json(constant):
    raise ValueError(constant)


def read_object(text):
    value = json.loads(text, parse_constant=not_json)
    require(isinstance(value, dict), 'not an object')
    return value


def check_schema(text, allowed):
    """Content is stored at the server's own schema only; a state may name the schema that reading it takes."""
    if text['schema'] not in allowed:
        raise Refused('schema', schema=config.CURRENT_SCHEMA_VERSION)


def read_sealed(sealed, public_key, max_bytes):
    """(head, ciphertext, hash) of a sealed entry, once its signature checks out; a state names a full state by the hash."""
    require(isinstance(sealed, dict) and all(isinstance(sealed.get(k), str) for k in ('text', 'data', 'sig')),
            'text, data and sig required')
    require(len(sealed['text']) <= MAX_SHORT_TEXT_LENGTH and len(sealed['sig']) <= MAX_SIGNATURE_LENGTH, 'head too long', 'too_large')
    data = decoded(sealed['data'])
    require(len(data) <= max_bytes, 'entry too large', 'too_large')
    message = f"{SEALED}\n{sealed['text']}\n{hashlib.sha256(data).hexdigest()}"
    require(verify_signature(public_key, decoded(sealed['sig']), message.encode('utf-8')), 'bad signature')
    return read_object(sealed['text']), data, text_hash(message)


def check_group_id(state, signer):
    """The ID of a group is made from who owns it. A team's creator signs the first state, which holds the rest of it."""
    kind = state['kind']
    if kind == 'team':
        require(is_id(state.get('nonce')) and state['group'] == group_id_of('team', signer, state['nonce']), 'a team ID of someone else')
    elif kind == 'contacts':
        require(state['group'] == group_id_of('contacts', state['owner']), 'a group ID of someone else')
    else:
        require(state['group'] == group_id_of('chart', state['owner'], state['chart']), 'a group ID of someone else')


def check_state(state, group_id):
    """Every field of a group state has the shape its kind asks for."""
    if 'schema' in state:
        require(is_number(state['schema']), 'bad schema')
        check_schema(state, range(config.CURRENT_SCHEMA_VERSION + 1))
    kind = state.get('kind')
    require(state.get('group') == group_id and is_id(group_id) and isinstance(kind, str) and kind in ROLES, 'wrong group or kind')
    require(is_number(state.get('gv')) and isinstance(state.get('deleted'), bool), 'bad gv or deleted')
    gv = state['gv']
    key = state.get('key')
    require(isinstance(key, dict) and is_number(key.get('n')) and is_id(key.get('id')), 'bad key')
    members, teams, gone, links = (state.get(field) for field in ('members', 'teams', 'gone', 'links'))
    require(all(isinstance(part, dict) for part in (members, teams, links)) and isinstance(gone, list), 'bad lists')
    most = config.MAX_TEAM_MEMBERS if kind == 'team' else config.MAX_CHART_MEMBERS
    require(len(members) <= most, f'at most {most} people', 'too_many')
    require(len(teams) <= config.MAX_CHART_TEAMS and len(links) <= config.MAX_LINKS, 'too many teams or links', 'too_many')
    for npub, member in members.items():
        require(is_nostr_key(npub) and isinstance(member, dict) and member.get('role') in ROLES[kind]
                and is_number(member.get('since')) and member['since'] <= gv
                and ('via' not in member or is_link(member['via'])), 'bad member')
    for team, listed in teams.items():
        require(kind == 'chart' and is_id(team) and isinstance(listed, dict) and listed.get('role') in ROLES['chart']
                and is_number(listed.get('since')) and listed['since'] <= gv
                and is_number(listed.get('gv')) and is_hash(listed.get('hash')), 'bad team')
    for link, terms in links.items():
        require(is_link(link) and isinstance(terms, dict) and terms.get('role') in LINK_ROLES[kind]
                and isinstance(terms.get('expires'), int) and not isinstance(terms['expires'], bool) and 0 <= terms['expires'] < 2 ** 53, 'bad link')
    require(all(is_nostr_key(member) or is_id(member) for member in gone), 'bad gone')
    require(not set(gone) & (set(members) | set(teams)), 'someone is both listed and gone')
    require('prev' in state and (state['prev'] is None or is_hash(state['prev'])), 'bad prev')
    require('full' not in state or (kind == 'chart' and is_hash(state['full'])), 'bad full')
    require('also' not in state or (kind != 'team' and isinstance(state['also'], list) and all(is_hash(h) for h in state['also'])), 'bad also')
    if kind == 'team':
        require(state.get('chart') == '' and 'owner' in state and state['owner'] is None, 'a team has no chart or owner')
        require(state['deleted'] or any(m['role'] == 'admin' for m in members.values()), 'a team needs an admin', 'last_admin')
    else:
        require(is_nostr_key(state.get('owner')) and state['owner'] not in members, 'bad owner')
        require(valid_uuid(state.get('chart')) if kind == 'chart' else state.get('chart') == '', 'bad chart')
    if kind == 'contacts':
        require(not gone and not links, 'a contacts group has only its owner')


def check_key_message(message, state):
    require(message.get('group') == state['group'] and message.get('gv') == state['gv']
            and message.get('n') == state['key']['n'] and message.get('id') == state['key']['id'], 'key message for another state')
    wrapped, teams = message.get('wrapped'), message.get('teams')
    require(isinstance(wrapped, dict) and all(is_nostr_key(k) and isinstance(v, str) for k, v in wrapped.items()), 'bad wraps')
    require(isinstance(teams, dict) and all(is_id(k) and isinstance(v, dict) and is_id(v.get('key')) and isinstance(v.get('wrapped'), str)
                                            for k, v in teams.items()), 'bad team wraps')
    older = message.get('older')
    if state['kind'] != 'team':
        require(older is None, 'only a team has older keys')
        return
    require(isinstance(older, list) and all(isinstance(key, dict) and is_number(key.get('n')) and is_id(key.get('id')) and isinstance(key.get('wrapped'), str)
                                            for key in older), 'bad older keys')


def check_head(head, kind, group_id, chart_uuid):
    require(head.get('type') == kind and head.get('group') == group_id and head.get('chart') == chart_uuid
            and is_id(head.get('key')) and is_number(head.get('schema')), 'head for another entry')
