"""Protocol 8: groups as streams of entries sealed in the browser. Design: Docs/marmot-state-sync.md."""

from collections import Counter
import time

from flask import Blueprint, g, jsonify, request

import config
from extensions import limiter, socketio
from gallery_models import PublicImage
from group_models import ContactRequest, Group, GroupAccess, GroupEntry, GroupGone, InviteAnswer, JoinRequest, server_epoch
from models import Chart, ChartAccess, db
from routes.group_checks import (ACCEPT, CONTACT, JOIN, KEYS, LEAVE, MAX_NAME_LENGTH, MAX_TEXT_LENGTH, STATE, Refused, check_group_id, check_head,
                                 check_key_message, check_schema, check_state, is_hash, is_id, is_number, read_object, read_sealed, read_signed, require, text_hash)
from routes.helpers import encode_blob, is_nostr_key, signed_endpoint, user_id_of
from routes.key_limits import check_chart_limit, check_group_quota, check_owner_entry_rate, check_team_limit
from routes.protocol7 import migrations_for

groups_bp = Blueprint('groups', __name__)

MAX_ITEMS = 100
MAX_ANSWER_BYTES = 8 * 1024 * 1024
# How far the server's clock may have been set back between two entries whose times are compared.
CLOCK_SLACK_MS = 60 * 60 * 1000
# Stands in for a group among what a push changed.
CONTACT_REQUESTS = 'contact requests'


def begin_write():
    """SQLite has no row locks, so there one writer at a time gets consecutive entry IDs."""
    db.session.commit()
    if db.engine.dialect.name == 'sqlite':
        db.session.execute(db.text('BEGIN IMMEDIATE'))


def locked(group_id):
    require(is_id(group_id), 'bad group')
    return Group.query.filter_by(group_id=group_id).with_for_update().one_or_none()


def listed_in(group):
    return {row.member: row for row in GroupAccess.query.filter_by(group_id=group.group_id)} if group else {}


def active_member(group_id, npub):
    row = db.session.get(GroupAccess, (group_id, npub))
    return row if row and not row.left else None


def open_team(team_id, owner, for_update=False):
    """The team, when it isn't deleted and the chart's owner is still in it."""
    team = locked(team_id) if for_update else db.session.get(Group, team_id)
    return team if team and team.kind == 'team' and not team.deleted and active_member(team_id, owner) else None


def teams_reaching(group, npub):
    rows = GroupAccess.query.filter_by(group_id=group.group_id, is_team=True).all()
    return [row for row in rows if open_team(row.member, group.owner_key) and active_member(row.member, npub)]


def can_read(group, npub):
    return not group.deleted and (group.owner_key == npub or active_member(group.group_id, npub) is not None
                                  or bool(teams_reaching(group, npub)))


def is_manager(group, npub):
    if group.kind == 'team':
        member = active_member(group.group_id, npub)
        return member is not None and member.role == 'admin'
    return group.owner_key == npub


def state_in_chain(team_id, gv, state_hash):
    row = GroupEntry.query.filter_by(group_id=team_id, kind='owner', gv=gv, state_hash=state_hash).first()
    return row is not None


def readers_of(group):
    """Everyone who hears about a new entry."""
    people = {member for member, in db.session.query(GroupAccess.member).filter_by(group_id=group.group_id, is_team=False, left=False)}
    if not group.owner_key:
        return people
    listed, owner_row, member = db.aliased(GroupAccess), db.aliased(GroupAccess), db.aliased(GroupAccess)
    through_teams = (db.session.query(member.member).select_from(listed)
                     .join(Group, db.and_(Group.group_id == listed.member, Group.kind == 'team', Group.deleted.is_(False)))
                     .join(owner_row, db.and_(owner_row.group_id == listed.member, owner_row.member == group.owner_key, owner_row.left.is_(False)))
                     .join(member, db.and_(member.group_id == listed.member, member.left.is_(False)))
                     .filter(listed.group_id == group.group_id, listed.is_team.is_(True)).distinct())
    return people | {group.owner_key} | {npub for npub, in through_teams}


class Changed:
    """Who hears about a push: the readers of each group it changed, worked out after its last item and before anyone's access changes."""

    def __init__(self):
        self.people, self.pending, self.urgent = {}, set(), set()

    def note(self, group_id, *people):
        self.pending.add(group_id)
        self.people.setdefault(group_id, set()).update(people)

    def before_access_changes(self, group):
        if group:
            self.pending.add(group.group_id)
        self.settle()

    def settle(self):
        for group_id in self.pending:
            self.people.setdefault(group_id, set()).update(readers_of(db.session.get(Group, group_id)))
        self.pending.clear()


def check_quota(size, reserve=False):
    ok, error = check_group_quota(g.user_key, g.user_id, size, reserve)
    require(ok, error, 'quota')


def check_protocol7(state, item):
    """A chart still on protocol 7 becomes a group only from its owner, built on its newest revision."""
    chart = db.session.get(Chart, state['chart'])
    if chart is None:
        return
    if chart.created_by != g.user_id:
        raise Refused('forbidden', 'someone else owns this chart')
    if chart.mode == 'deleted' and not state['deleted']:
        raise Refused('deleted')
    if item.get('protocol7_rev') != chart.rev:
        raise Refused('protocol7', rev=chart.rev)


def check_owner_change(group, state, item):
    if state['owner'] != g.user_key or (group and (group.kind != state['kind'] or group.owner_key != g.user_key)):
        raise Refused('forbidden')
    if group is None:
        check_group_id(state, g.user_key)
        if state['prev'] is not None:
            raise Refused('stale')
        if state['kind'] == 'chart':
            check_protocol7(state, item)
            ok, error = check_chart_limit(g.user_key)
            require(state['deleted'] or ok, error, 'quota')
        return
    require(group.chart_uuid == state['chart'], 'the chart of a group is fixed')
    if state['prev'] != group.state_hash:
        raise Refused('stale')
    require(state['gv'] > group.gv, 'gv goes up')


def check_team_change(group, state, signer):
    if group is None:
        check_group_id(state, signer)
        require(state['gv'] == 1 and state['prev'] is None, 'a team starts at gv 1')
        require(all((npub == signer) == (member['role'] == 'admin') for npub, member in state['members'].items())
                and signer in state['members'], 'a team starts with its creator as the only admin')
        return
    admin = active_member(group.group_id, signer)
    if group.kind != 'team' or not admin or admin.role != 'admin':
        raise Refused('forbidden')
    if state['prev'] != group.state_hash:
        raise Refused('stale')
    require(state['gv'] == group.gv + 1, 'gv goes up by one')


def check_new_admins(group, state, before):
    for npub, member in state['members'].items():
        row = before.get(npub)
        if member['role'] != 'admin' or group is None or (row and row.role == 'admin' and row.since == member['since']):
            continue
        answer = db.session.get(InviteAnswer, (group.group_id, npub))
        require(row and row.since == member['since'] and answer and answer.since == member['since'],
                'only someone who accepted can be an admin', 'not_accepted')


def check_listed_teams(state):
    """The newest state of every team a chart lists, locked."""
    teams = {}
    for team_id, listed in sorted(state['teams'].items()):
        team = open_team(team_id, state['owner'], for_update=True)
        if not team or not state_in_chain(team_id, listed['gv'], listed['hash']):
            raise Refused('team', team=team_id)
        teams[team_id] = team
    return teams


def read_keys(item, state, group, before):
    """The key message of an owner entry, when it has one, wrapped for everyone who needs it."""
    listed = {**state['members'], **state['teams']}
    added = {member for member, terms in listed.items() if member not in before or before[member].since != terms['since']}
    fresh = group is None or state['key']['id'] != group.key_id
    require(fresh or not before.keys() - listed.keys(), 'removing someone needs a new key')
    teams = check_listed_teams(state)
    behind = next((team_id for team_id, team in teams.items()
                   if team_id not in added and before[team_id].team_key != team.key_id), None)
    if behind and not fresh:
        raise Refused('team_key', team=behind)
    if not item.get('keys'):
        require(not fresh and not added, 'a key message is required')
        return None, added
    keys = read_signed(KEYS, item['keys'], g.user_key, MAX_TEXT_LENGTH)
    check_key_message(keys, state)
    readers = set(state['members']) | ({state['owner']} if state['owner'] else set())
    if fresh:
        require(set(keys['wrapped']) == readers and set(keys['teams']) == set(teams), 'a new key goes to exactly everyone listed')
    else:
        require(added <= set(keys['wrapped']) | set(keys['teams']) and set(keys['teams']) <= set(teams), 'a wrap is missing')
    for team_id, wrap in keys['teams'].items():
        if wrap['key'] != teams[team_id].key_id:
            raise Refused('team_key', team=team_id)
    return keys, added


def read_full(item, state, group, added):
    named_before = read_object(group.state).get('full') if group else None
    restarts = 'full' in state and state['full'] != named_before
    require('full' in state or not named_before or state['key']['id'] != group.key_id, 'a state keeps the full state its key began with')
    if not item.get('full'):
        require(group is not None, 'a new group needs a full state')
        require(not restarts, 'the full state that the state names is missing')
        if state['kind'] == 'chart' and added:
            holder = db.session.get(GroupEntry, (group.group_id, group.full_entry))
            require(holder and holder.key_id == state['key']['id'], 'whoever is added needs a full state under the current key')
        return None, None
    head, data, full_hash = read_sealed(item['full'], g.user_key, config.MAX_CHART_SIZE_BYTES)
    check_head(head, 'full', state['group'], state['chart'])
    last = group.last_entry if group else 0
    require(head['key'] == state['key']['id'] and is_number(head.get('covers'), 0)
            and head['covers'] <= last and isinstance(head.get('teams'), dict), 'bad full state')
    check_schema(head, (config.CURRENT_SCHEMA_VERSION,))
    if restarts:
        require(state['full'] == full_hash, 'another full state than the state names')
        if head['covers'] != last:
            raise Refused('stale')
    return head, data


def store_state(group, state, signed, sender, keys=None, keys_signed=None, full=None, full_signed=None, data=None):
    """Append an owner entry and make its state the group's newest."""
    now = time.time()
    if group is None:
        group = Group(group_id=state['group'], kind=state['kind'], chart_uuid=state['chart'], owner_key=state['owner'],
                      last_entry=0, answers=0, full_entry=0, full_covers=0, compacted=0, created_at=int(now))
        db.session.add(group)
    group.last_entry += 1
    group.state, group.state_hash = signed['text'], text_hash(signed['text'])
    group.gv, group.key_id, group.deleted = state['gv'], state['key']['id'], state['deleted']
    entry = GroupEntry(group_id=group.group_id, entry_id=group.last_entry, kind='owner', sender=sender, created_at=int(now * 1000),
                       gv=state['gv'], state=signed['text'], state_sig=signed['sig'], state_hash=group.state_hash, key_id=group.key_id,
                       keys=keys_signed['text'] if keys_signed else None, keys_sig=keys_signed['sig'] if keys_signed else None,
                       size=stored_size(signed, keys_signed, full_signed if full else None, data))
    if full:
        entry.text, entry.data, entry.sig = full_signed['text'], data, full_signed['sig']
        group.full_entry, group.full_covers = group.last_entry, full['covers']
        g.bytes_uploaded = getattr(g, 'bytes_uploaded', 0) + len(data)
    db.session.add(entry)

    before = listed_in(group)
    listed = {**{m: (terms, False) for m, terms in state['members'].items()}, **{t: (terms, True) for t, terms in state['teams'].items()}}
    for member, row in before.items():
        if member not in listed:
            db.session.delete(row)
    for member, (terms, is_team) in listed.items():
        row = before.get(member)
        if row is None:
            row = GroupAccess(group_id=group.group_id, member=member, is_team=is_team, left=False)
            db.session.add(row)
        elif row.since != terms['since']:
            row.left = False
        row.role, row.since = terms['role'], terms['since']
        if is_team and keys and member in keys['teams']:
            row.team_key = keys['teams'][member]['key']
    gone = {row.member: row for row in GroupGone.query.filter_by(group_id=group.group_id)}
    for member, row in gone.items():
        if member not in state['gone']:
            db.session.delete(row)
    # A team the chart never listed gets no row: it would open the team's states to the chart's readers.
    for member in {m for m in state['gone'] if is_nostr_key(m) or m in before} - gone.keys():
        db.session.add(GroupGone(group_id=group.group_id, member=member, entry_id=group.last_entry))

    answered = [row for row in JoinRequest.query.filter_by(group_id=group.group_id)
                if row.npub in state['members'] or row.link_id not in state['links'] or state['deleted']]
    for row in answered:
        db.session.delete(row)
    if answered:
        group.answers += 1
    if state['deleted']:
        group.deleted_at = int(now)
        drop_content(group, group.last_entry)
        if state['kind'] == 'chart':
            Chart.query.filter_by(chart_uuid=state['chart'], created_by=user_id_of(state['owner'])).update({'data': b''}, synchronize_session=False)
            PublicImage.query.filter_by(chart_uuid=state['chart'].lower(), owner_key=state['owner']).delete(synchronize_session=False)
    db.session.flush()
    return group


def stored_size(signed, keys=None, full=None, data=None):
    return len(signed['text']) + (len(keys['text']) if keys else 0) + (len(full['text']) + len(data) if full else 0)


def drop_content(group, up_to, keep_key=None):
    """Drop sealed content up to an entry, and the key messages that aren't for `keep_key`; states and leaves stay."""
    db.session.flush()
    rows = GroupEntry.query.filter(GroupEntry.group_id == group.group_id, GroupEntry.entry_id <= up_to)
    rows.filter(GroupEntry.kind == 'pieces').delete(synchronize_session=False)
    owner_rows = rows.filter(GroupEntry.kind == 'owner')
    owner_rows.update({'text': None, 'data': None, 'sig': None}, synchronize_session=False)
    outdated = owner_rows.filter(GroupEntry.key_id != keep_key) if keep_key else owner_rows
    outdated.update({'keys': None, 'keys_sig': None}, synchronize_session=False)
    owner_rows.update({'size': db.func.length(GroupEntry.state) + db.func.coalesce(db.func.length(GroupEntry.keys), 0)}, synchronize_session=False)
    db.session.expire_all()
    group.compacted = max(group.compacted, up_to)


def push_owner_entry(item, changed):
    signed = item['state']
    state = read_signed(STATE, signed, g.user_key, MAX_TEXT_LENGTH)
    check_state(state, state.get('group'))
    group = locked(state['group'])
    if group and group.deleted:
        raise Refused('deleted')
    before = listed_in(group)
    if state['kind'] == 'team':
        check_team_change(group, state, g.user_key)
        check_new_admins(group, state, before)
        ok, error = check_team_limit(g.user_key) if group is None else (True, None)
        require(ok, error, 'quota')
    else:
        check_owner_change(group, state, item)
    keys, added, full, data = None, set(), None, None
    if not state['deleted']:
        ok, error = check_owner_entry_rate(state['group'], g.user_key)
        require(ok, error, 'too_often')
        keys, added = read_keys(item, state, group, before)
        full, data = read_full(item, state, group, added)
        check_quota(stored_size(signed, item['keys'] if keys else None, item['full'] if full else None, data), reserve=group is not None)
    changed.before_access_changes(group)
    group = store_state(group, state, signed, g.user_key, keys, item.get('keys') if keys else None, full, item.get('full'), data)
    changed.note(group.group_id)
    return {'status': 'ok', 'id': group.last_entry, 'gv': group.gv}


def push_lost_team_state(item, changed):
    """A team state the server lost in a restore, handed back by a member as its admin signed it."""
    by = item.get('by')
    require(is_nostr_key(by), 'by required')
    state = read_signed(STATE, item['state'], by, MAX_TEXT_LENGTH)
    check_state(state, state.get('group'))
    require(state['kind'] == 'team', 'only for teams')
    group = locked(state['group'])
    if g.user_key not in state['members'] and not (group and active_member(group.group_id, g.user_key)):
        raise Refused('forbidden')
    if group and group.deleted:
        raise Refused('deleted')
    check_team_change(group, state, by)
    ok, error = check_owner_entry_rate(state['group'], by)
    require(ok, error, 'too_often')
    keys = None
    if item.get('keys'):
        keys = read_signed(KEYS, item['keys'], by, MAX_TEXT_LENGTH)
        check_key_message(keys, state)
    changed.before_access_changes(group)
    group = store_state(group, state, item['state'], by, keys, item.get('keys') if keys else None)
    changed.note(group.group_id)
    return {'status': 'ok', 'id': group.last_entry, 'gv': group.gv}


def may_write(group, via):
    """Whether the caller may post pieces, as the group's newest state, and the team the entry names, have it."""
    if group.owner_key == g.user_key:
        return True
    if via is None:
        member = active_member(group.group_id, g.user_key)
        return member is not None and (group.kind == 'team' or member.role == 'edit')
    require(isinstance(via, dict) and is_id(via.get('team')), 'bad via')
    listed = active_member(group.group_id, via['team'])
    if not listed or listed.role != 'edit':
        return False
    team = open_team(via['team'], group.owner_key, for_update=True)
    if not team or not active_member(team.group_id, g.user_key):
        return False
    require(is_number(via.get('gv')), 'bad via')
    if (via['gv'], via.get('hash')) != (team.gv, team.state_hash):
        raise Refused('team', team=team.group_id)
    return True


def push_pieces(item, changed):
    urgent = item.get('urgent', False)
    require(isinstance(urgent, bool), 'malformed')
    head, data, _ = read_sealed(item['entry'], g.user_key, config.MAX_CHART_SIZE_BYTES)
    group = locked(head.get('group'))
    if not group:
        raise Refused('forbidden')
    check_head(head, 'pieces', group.group_id, group.chart_uuid)
    if group.deleted:
        raise Refused('deleted')
    if not may_write(group, head.get('via')):
        raise Refused('forbidden')
    if head['key'] != group.key_id:
        raise Refused('key')
    check_schema(head, (config.CURRENT_SCHEMA_VERSION,))
    size = len(item['entry']['text']) + len(data)
    check_quota(size)
    group.last_entry += 1
    db.session.add(GroupEntry(group_id=group.group_id, entry_id=group.last_entry, kind='pieces', sender=g.user_key,
                              created_at=int(time.time() * 1000), key_id=head['key'], text=item['entry']['text'], data=data,
                              sig=item['entry']['sig'], size=size))
    g.bytes_uploaded = getattr(g, 'bytes_uploaded', 0) + len(data)
    changed.note(group.group_id)
    if urgent:
        changed.urgent.add(group.group_id)
    return {'status': 'ok', 'id': group.last_entry}


def push_leave(item, changed):
    leave = read_signed(LEAVE, item['leave'], g.user_key)
    group = locked(leave.get('group'))
    member = active_member(group.group_id, g.user_key) if group else None
    if not member or leave.get('npub') != g.user_key or group.deleted:
        raise Refused('forbidden')
    require(is_number(leave.get('gv')) and member.since <= leave['gv'] <= group.gv, 'bad gv')
    require(member.role != 'admin', 'an admin becomes a member before leaving', 'admin')
    changed.before_access_changes(group)
    group.last_entry += 1
    group.answers += 1
    member.left = True
    db.session.add(GroupEntry(group_id=group.group_id, entry_id=group.last_entry, kind='leave', sender=g.user_key,
                              created_at=int(time.time() * 1000), text=item['leave']['text'], sig=item['leave']['sig'],
                              size=stored_size(item['leave'])))
    db.session.flush()
    changed.note(group.group_id)
    return {'status': 'ok', 'id': group.last_entry}


def push_accept(item, changed):
    accept = read_signed(ACCEPT, item['accept'], g.user_key)
    group = locked(accept.get('group'))
    member = active_member(group.group_id, g.user_key) if group else None
    if not member or accept.get('npub') != g.user_key or group.deleted:
        raise Refused('forbidden')
    require(isinstance(accept.get('at'), int) and accept['at'] > 0, 'at required')
    if accept.get('since') != member.since:
        raise Refused('stale')
    if group.kind == 'team':
        require(is_number(accept.get('gv')) and is_hash(accept.get('hash'))
                and state_in_chain(group.group_id, accept['gv'], accept['hash']), 'not a state of this team')
    else:
        require(accept.get('chart') == group.chart_uuid and accept.get('owner') == group.owner_key
                and isinstance(accept.get('name'), str) and len(accept['name']) <= MAX_NAME_LENGTH, 'accept for another chart')
    answer = db.session.get(InviteAnswer, (group.group_id, g.user_key))
    if answer is None:
        answer = InviteAnswer(group_id=group.group_id, npub=g.user_key)
        db.session.add(answer)
    if answer.text != item['accept']['text']:
        answer.since, answer.text, answer.sig = member.since, item['accept']['text'], item['accept']['sig']
        group.answers += 1
        changed.note(group.group_id)
    return {'status': 'ok'}


def push_refusal(item, changed):
    group = locked(item.get('group'))
    if not group or not is_manager(group, g.user_key):
        raise Refused('forbidden')
    row = db.session.get(JoinRequest, (group.group_id, item.get('npub'))) if is_nostr_key(item.get('npub')) else None
    if row:
        db.session.delete(row)
        group.answers += 1
        changed.note(group.group_id, row.npub)
    return {'status': 'ok'}


def push_compaction(item, changed):
    group = locked(item.get('group'))
    if not group or group.deleted or not is_manager(group, g.user_key):
        raise Refused('forbidden')
    if item.get('covers') != group.full_covers:
        raise Refused('stale')
    if group.full_covers > group.compacted:
        in_force = (GroupEntry.query.filter(GroupEntry.group_id == group.group_id, GroupEntry.kind == 'owner',
                                            GroupEntry.entry_id <= group.full_covers).order_by(GroupEntry.entry_id.desc()).first())
        drop_content(group, group.full_covers, keep_key=in_force.key_id)
    return {'status': 'ok'}


def push_contact_request(item, changed):
    ask = read_signed(CONTACT, item['request'], g.user_key)
    to = ask.get('to')
    require(is_nostr_key(to) and to != g.user_key and ask.get('npub') == g.user_key and isinstance(ask.get('at'), int) and ask['at'] > 0
            and isinstance(ask.get('name'), str) and len(ask['name']) <= MAX_NAME_LENGTH, 'malformed')
    theirs = db.session.get(ContactRequest, (g.user_key, to))
    if theirs:
        # Whoever adds the sender has answered them.
        db.session.delete(theirs)
        changed.people.setdefault(CONTACT_REQUESTS, set()).add(g.user_key)
    row = db.session.get(ContactRequest, (to, g.user_key))
    if row and row.declined:
        return {'status': 'ok'}
    if row is None:
        recent = ContactRequest.created_at > time.time() - config.CONTACT_REQUEST_DAYS * 86400
        counted = ContactRequest.query.filter(ContactRequest.sender == g.user_key, db.or_(ContactRequest.declined.is_(True), recent)).count()
        require(counted < config.MAX_CONTACT_REQUESTS, 'too many contact requests wait for an answer', 'too_many')
        row = ContactRequest(recipient=to, sender=g.user_key, declined=False, created_at=int(time.time()))
        db.session.add(row)
        changed.people.setdefault(CONTACT_REQUESTS, set()).add(to)
    row.text, row.sig = item['request']['text'], item['request']['sig']
    db.session.flush()
    return {'status': 'ok'}


def push_contact_answer(item, changed):
    npub, declined = item.get('npub'), item.get('declined', False)
    require(is_nostr_key(npub) and isinstance(declined, bool), 'malformed')
    row = db.session.get(ContactRequest, (g.user_key, npub))
    if row is None:
        return {'status': 'ok'}
    if not row.declined:
        changed.people.setdefault(CONTACT_REQUESTS, set()).add(g.user_key)
    if declined:
        row.declined, row.text, row.sig = True, None, None
    else:
        db.session.delete(row)
    db.session.flush()
    return {'status': 'ok'}


PUSHES = {'owner': push_owner_entry, 'team_state': push_lost_team_state, 'pieces': push_pieces, 'leave': push_leave,
          'accept': push_accept, 'refuse': push_refusal, 'compact': push_compaction,
          'contact_request': push_contact_request, 'contact_answer': push_contact_answer}


def summary(group):
    return {'group': group.group_id, 'gv': group.gv, 'last': group.last_entry, 'answers': group.answers}


def announce(changed, urgent=frozenset()):
    """One event per recipient, for every group a push changed, and one for contact requests."""
    for npub in changed.pop(CONTACT_REQUESTS, ()):
        socketio.emit('contact_requests_updated', {}, room=f'identity:{user_id_of(npub)}')
    news = {}
    for group_id, readers in changed.items():
        update = summary(db.session.get(Group, group_id))
        for npub in readers:
            is_urgent = group_id in urgent and npub != g.user_key
            news.setdefault(npub, []).append({**update, 'urgent': True} if is_urgent else update)
    for npub, updates in news.items():
        socketio.emit('groups_updated', {'groups': updates}, room=f'identity:{user_id_of(npub)}')


def answered(**body):
    return jsonify({'epoch': server_epoch(), 'now': int(time.time() * 1000), **body})


@groups_bp.route('/api/groups/push', methods=['POST'])
@limiter.limit(config.RATELIMIT_GROUP_WRITE)
@signed_endpoint(write=True)
def push():
    items = (request.get_json(silent=True) or {}).get('items')
    if not isinstance(items, list) or not 0 < len(items) <= MAX_ITEMS:
        return jsonify({'error': f'items must be a list of 1 to {MAX_ITEMS}'}), 400
    g.bytes_uploaded = 0
    begin_write()
    results, changed = [], Changed()
    for item in items:
        try:
            store = PUSHES.get(item.get('type')) if isinstance(item, dict) else None
            require(store, 'unknown type')
            results.append(store(item, changed))
        except Refused as refusal:
            results.append(refusal.result)
        except (ValueError, TypeError, KeyError, AttributeError, RecursionError):
            results.append({'status': 'invalid', 'error': 'malformed'})
    refused = {result['status'] for result in results} - {'ok'}
    if refused:
        g.log_comment = 'groups: ' + ','.join(sorted(refused))
    answer = answered(results=results)
    changed.settle()
    db.session.commit()
    announce(changed.people, changed.urgent)
    return answer


@groups_bp.route('/api/groups', methods=['GET'])
@signed_endpoint()
def index():
    npub = g.user_key
    fields = (Group.group_id, Group.gv, Group.last_entry, Group.answers)
    live = db.session.query(*fields).filter(Group.deleted.is_(False))
    mine = live.join(GroupAccess, GroupAccess.group_id == Group.group_id).filter(GroupAccess.member == npub, GroupAccess.left.is_(False))
    answer = db.and_(InviteAnswer.group_id == GroupAccess.group_id, InviteAnswer.npub == npub, InviteAnswer.since == GroupAccess.since)
    accepted = mine.join(InviteAnswer, answer)

    teams = accepted.filter(Group.kind == 'team').with_entities(Group.group_id)
    listed, owner_row = db.aliased(GroupAccess), db.aliased(GroupAccess)
    through = (live.join(listed, listed.group_id == Group.group_id).filter(listed.is_team.is_(True), listed.member.in_(teams))
               .join(owner_row, db.and_(owner_row.group_id == listed.member, owner_row.member == Group.owner_key, owner_row.left.is_(False))))
    groups = {row.group_id: summary(row) for query in (live.filter(Group.owner_key == npub), accepted, through) for row in query}
    for row in unanswered_invites(mine.outerjoin(InviteAnswer, answer).filter(InviteAnswer.npub.is_(None)), fields):
        groups.setdefault(row.group_id, {**summary(row), 'invite': True})
    asks = (ContactRequest.query.filter_by(recipient=npub, declined=False).order_by(ContactRequest.created_at)
            .limit(config.MAX_CONTACT_REQUESTS_LISTED))
    return answered(groups=list(groups.values()), contact_requests=[{'npub': row.sender, 'text': row.text, 'sig': row.sig} for row in asks])


def unanswered_invites(invites, fields):
    """The first of each person who sent some, then the second, so that nobody can crowd out the others'."""
    sent = (invites.join(GroupEntry, db.and_(GroupEntry.group_id == Group.group_id, GroupEntry.kind == 'owner', GroupEntry.gv == GroupAccess.since))
            .with_entities(*fields, GroupEntry.sender).order_by(GroupEntry.created_at))
    counts, in_turns = Counter(), []
    for row in sent:
        in_turns.append((counts[row.sender], row))
        counts[row.sender] += 1
    in_turns.sort(key=lambda pair: pair[0])
    return [row for _, row in in_turns[:config.MAX_INVITES_LISTED]]


def entry_json(row, only_state=False):
    entry = {'id': row.entry_id, 'at': row.created_at, 'kind': row.kind, 'by': row.sender}
    if row.kind == 'leave':
        return {**entry, 'leave': {'text': row.text, 'sig': row.sig}}
    sealed = {'text': row.text, 'data': encode_blob(row.data), 'sig': row.sig} if row.data else None
    if row.kind == 'pieces':
        return {**entry, 'entry': sealed}
    entry['state'] = {'text': row.state, 'sig': row.state_sig}
    if row.keys and not only_state:
        entry['keys'] = {'text': row.keys, 'sig': row.keys_sig}
    if sealed and not only_state:
        entry['full'] = sealed
    return entry


def up_to_budget(sizes, budget):
    """(how many of these fit an answer, at least one, the bytes they take)."""
    used = count = 0
    for size in sizes:
        if count and used + size > budget:
            break
        used, count = used + size, count + 1
    return count, used


def states_answer(group, up_to, known, budget):
    """(the group's states after the one the caller has, the bytes they take, whether there are more)."""
    query = GroupEntry.query.filter(GroupEntry.group_id == group.group_id, GroupEntry.kind == 'owner', GroupEntry.gv > (known.get('gv') or 0),
                                    GroupEntry.entry_id <= up_to).order_by(GroupEntry.entry_id)
    sizes = [size for size, in query.with_entities(db.func.length(GroupEntry.state))]
    count, used = up_to_budget(sizes, budget)
    return [entry_json(row, only_state=True) for row in query.limit(count)], used, count < len(sizes)


def last_seen_by(group, npub):
    """What someone who lost a group may still fetch: the entry that ended it for them."""
    if group.deleted and (group.owner_key == npub or db.session.get(GroupAccess, (group.group_id, npub))
                          or any(db.session.get(GroupAccess, (row.member, npub)) or db.session.get(GroupGone, (row.member, npub))
                                 for row in listed_in(group).values() if row.is_team)):
        return group.last_entry
    gone = [row.entry_id for row in GroupGone.query.filter_by(group_id=group.group_id)
            if row.member == npub or (is_id(row.member) and (db.session.get(GroupAccess, (row.member, npub))
                                                             or db.session.get(GroupGone, (row.member, npub))))]
    return max(gone, default=None)


def ended_answer(group, npub, known, budget):
    """(how the group ended for someone, the bytes it takes), or None when they never had it."""
    left = (GroupEntry.query.filter_by(group_id=group.group_id, kind='leave', sender=npub)
            .order_by(GroupEntry.entry_id.desc()).first())
    row = db.session.get(GroupAccess, (group.group_id, npub))
    end = last_seen_by(group, npub)
    if row and row.left and left and left.entry_id > (end or 0):
        return {'left': entry_json(left)}, left.size
    if end is None:
        return None
    if group.kind != 'team':
        # One state says it all for a chart's reader; a team's member checks every state in turn.
        last = GroupEntry.query.filter(GroupEntry.group_id == group.group_id, GroupEntry.kind == 'owner', GroupEntry.entry_id <= end).order_by(GroupEntry.entry_id.desc()).first()
        return {'ended': [entry_json(last, only_state=True)]}, last.size
    states, used, more = states_answer(group, end, known, budget)
    return {'ended': states, **({'more': True} if more else {})}, used


def team_entry_for(chart_group, team, npub):
    """The last entry of a team that a reader of a chart needs to check who wrote through it: none after the chart lost the team."""
    chart = db.session.get(Group, chart_group) if is_id(chart_group) else None
    if not chart or chart.kind != 'chart' or not can_read(chart, npub):
        return None
    owner_row = db.session.get(GroupAccess, (team.group_id, chart.owner_key))
    owner_gone = db.session.get(GroupGone, (team.group_id, chart.owner_key))
    if db.session.get(GroupAccess, (chart_group, team.group_id)):
        if owner_row and not owner_row.left:
            return team.last_entry
        chart_lost_it = None
    else:
        row = db.session.get(GroupGone, (chart_group, team.group_id))
        if not row:
            return None
        chart_lost_it = db.session.get(GroupEntry, (chart_group, row.entry_id)).created_at + CLOCK_SLACK_MS
    ends = [team.last_entry]
    if owner_gone:
        ends.append(owner_gone.entry_id)
    if chart_lost_it is not None:
        ends.append(db.session.query(db.func.max(GroupEntry.entry_id)).filter(GroupEntry.group_id == team.group_id, GroupEntry.created_at <= chart_lost_it).scalar() or 0)
    return min(ends)


def answers_for(group, npub):
    answer = {}
    own = db.session.get(InviteAnswer, (group.group_id, npub))
    if own:
        answer['accept'] = {'text': own.text, 'sig': own.sig}
    if is_manager(group, npub):
        answer['accepts'] = [{'npub': row.npub, 'text': row.text, 'sig': row.sig}
                             for row in InviteAnswer.query.filter_by(group_id=group.group_id)]
        answer['requests'] = [{'npub': row.npub, 'text': row.text, 'sig': row.sig, 'proof': row.proof}
                              for row in JoinRequest.query.filter_by(group_id=group.group_id).order_by(JoinRequest.created_at)]
    return answer


def stream_answer(group, known, budget):
    """The entries a reader lacks, or what starting over needs; cut off once `budget` bytes are used. A reader who starts over
    asks for the rest of it with `starting`."""
    last = known.get('last') or 0
    require(is_number(last, 0), 'bad position')
    start = known.get('starting') is True or not last or last < group.compacted or last > group.last_entry
    query = GroupEntry.query.filter(GroupEntry.group_id == group.group_id)
    if start:
        query = query.filter(db.or_(GroupEntry.kind != 'pieces', GroupEntry.entry_id > group.full_covers))
    if not start or known.get('starting') is True:
        query = query.filter(GroupEntry.entry_id > last)
    query = query.order_by(GroupEntry.entry_id)
    sizes = [size for size, in query.with_entities(GroupEntry.size)]
    count, used = up_to_budget(sizes, budget)
    entries = [entry_json(row) for row in query.limit(count)]
    if start:
        for entry in entries:
            if entry['id'] != group.full_entry:
                entry.pop('full', None)
    answer = {'start': start, 'entries': entries, **({'more': True} if count < len(sizes) else {})}
    if start or known.get('answers') != group.answers:
        answer.update(answers_for(group, g.user_key))
    return answer, used


@groups_bp.route('/api/groups/fetch', methods=['POST'])
@signed_endpoint()
def fetch():
    wanted = (request.get_json(silent=True) or {}).get('groups')
    if not isinstance(wanted, dict) or len(wanted) > MAX_ITEMS:
        return jsonify({'error': f'groups must map at most {MAX_ITEMS} group ids to what you have of them'}), 400
    npub, sent, answers, postponed = g.user_key, 0, [], []
    for group_id, known in wanted.items():
        group = db.session.get(Group, group_id) if is_id(group_id) else None
        if not group or not isinstance(known, dict) or not is_number(known.get('gv') or 0, 0):
            continue
        if sent >= MAX_ANSWER_BYTES:
            postponed.append(group_id)
            continue
        budget = MAX_ANSWER_BYTES - sent
        if can_read(group, npub):
            try:
                answer, used = stream_answer(group, known, budget)
            except Refused:
                continue
            answer = {**summary(group), **answer}
            if answer['start'] and group.kind == 'chart' and db.session.get(ChartAccess, (group.chart_uuid, g.user_id)):
                # Who had the chart under protocol 7 may know its owner only by the key from before Nostr.
                answer['migrations'] = migrations_for([group.owner_key])
        else:
            team_end = team_entry_for(known.get('through'), group, npub) if group.kind == 'team' else None
            if team_end is not None:
                states, used, more = states_answer(group, team_end, known, budget)
                answer = {'states': states, **({'more': True} if more else {})}
            else:
                ended = ended_answer(group, npub, known, budget)
                if ended is None:
                    if db.session.get(JoinRequest, (group_id, npub)):
                        answers.append({'group': group_id, 'waiting': True})
                    continue
                answer, used = ended
            # Nothing here says what went on in the group since.
            answer = {'group': group_id, **answer}
        sent = MAX_ANSWER_BYTES if answer.get('more') else sent + used
        answers.append(answer)
    if sent:
        g.bytes_downloaded = sent
    return answered(groups=answers, **({'postponed': postponed} if postponed else {}))


@groups_bp.route('/api/groups/<group_id>/join', methods=['POST'])
@limiter.limit(config.RATELIMIT_GROUP_JOIN)
@signed_endpoint(write=True)
def join(group_id):
    body = request.get_json(silent=True) or {}
    g.bytes_uploaded = 0
    begin_write()
    try:
        ask = read_signed(JOIN, body.get('request'), g.user_key)
        require(ask.get('group') == group_id and ask.get('npub') == g.user_key and is_hash(body.get('proof'))
                and isinstance(ask.get('name'), str) and len(ask['name']) <= MAX_NAME_LENGTH, 'malformed')
        group = locked(group_id)
        link = read_object(group.state)['links'].get(ask.get('link')) if group and not group.deleted else None
        if not link or link['expires'] < time.time():
            raise Refused('link')
        if group.owner_key == g.user_key or active_member(group_id, g.user_key):
            return answered(status='member')
        row = db.session.get(JoinRequest, (group_id, g.user_key))
        waiting = JoinRequest.query.filter_by(group_id=group_id, link_id=ask['link']).count()
        require(row or waiting < config.MAX_JOIN_REQUESTS_PER_LINK, 'too many requests wait on this link', 'too_many')
    except Refused as refusal:
        g.log_comment = f"join: {refusal.result['status']}"
        return answered(**refusal.result)
    except (ValueError, TypeError, KeyError, AttributeError, RecursionError):
        return answered(status='invalid')
    if row is None:
        row = JoinRequest(group_id=group_id, npub=g.user_key)
        db.session.add(row)
    row.link_id, row.text, row.sig, row.proof = ask['link'], body['request']['text'], body['request']['sig'], body['proof']
    row.created_at = int(time.time())
    group.answers += 1
    managers = ({group.owner_key} if group.owner_key else
                {member.member for member in GroupAccess.query.filter_by(group_id=group_id, role='admin', left=False)})
    answer = answered(status='ok')
    db.session.commit()
    announce({group_id: managers})
    return answer
