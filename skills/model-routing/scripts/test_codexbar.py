"""CodexBar boundary: captured-shape fixtures, real process/environment, routing gates.

Synthetic identities; no vendor endpoints or user profiles are accessed.
"""
from copy import deepcopy
from datetime import datetime, timezone, timedelta
import json
import os
from pathlib import Path
import sys
from unittest.mock import patch

import pytest
import accounts
import codexbar
import router

DEP = router.runtime_dependency('codexbar')


@pytest.fixture(autouse=True)
def private_test_home(tmp_path, monkeypatch):
    monkeypatch.setenv('HOME', str(tmp_path / 'home'))
    monkeypatch.setenv('CODEX_HOME', str(tmp_path / 'codex'))


def payload(provider='codex', used=20):
    return [{'provider': provider, 'source': 'codex-cli' if provider == 'codex' else 'claude',
             'rateWindowLabels': {'primary': 'Session', 'secondary': 'Weekly'},
             'usage': {'updatedAt': datetime.now(timezone.utc).isoformat(),
                       'identity': {'providerID': provider, 'accountEmail': 'user@example.test',
                                    'accountOrganization': 'Personal'},
                       'primary': None, 'secondary': {'usedPercent': used, 'windowMinutes': 10080},
                       'tertiary': None}}]


def cursor_payload():
    return [{'provider': 'cursor', 'source': 'web',
             'rateWindowLabels': {'primary': 'Total', 'secondary': 'Cursor', 'tertiary': 'Third Party'},
             'usage': {'updatedAt': datetime.now(timezone.utc).isoformat(),
                       'identity': {'providerID': 'cursor', 'accountID': 'synthetic-cursor', 'loginMethod': 'Cursor Free'},
                       'primary': {'usedPercent': 0, 'windowMinutes': 44640},
                       'secondary': {'usedPercent': 20, 'windowMinutes': 44640},
                       'tertiary': {'usedPercent': 80, 'windowMinutes': 44640}}}]


def antigravity_payload(*, gemini_5h=10, gemini_weekly=25, third_party_5h=0, third_party_weekly=0, email=None):
    identity = {'providerID': 'antigravity'}
    if email:
        identity['accountEmail'] = email
    extras = []
    for key, title, minutes, used in (
        ('antigravity-quota-summary-gemini-5h', 'Gemini 5-hour', 300, gemini_5h),
        ('antigravity-quota-summary-gemini-weekly', 'Gemini weekly', 10080, gemini_weekly),
        ('antigravity-quota-summary-3p-5h', 'Claude/GPT 5-hour', 300, third_party_5h),
        ('antigravity-quota-summary-3p-weekly', 'Claude/GPT weekly', 10080, third_party_weekly),
    ):
        if used is not None:
            extras.append({'id': key, 'title': title, 'window': {'usedPercent': used, 'windowMinutes': minutes}})
    return [{'provider': 'antigravity', 'source': 'cli',
             'rateWindowLabels': {'primary': 'Gemini Models', 'secondary': 'Claude and GPT'},
             'usage': {'updatedAt': datetime.now(timezone.utc).isoformat(),
                       'identity': identity,
                       'primary': {'usedPercent': gemini_5h if gemini_5h is not None else (gemini_weekly or 0), 'windowMinutes': 300},
                       'secondary': {'usedPercent': third_party_5h or 0, 'windowMinutes': 300},
                       'tertiary': None,
                       'extraRateWindows': extras}}]


def test_antigravity_reports_distinct_gemini_and_third_party_pools_and_gates_gemini_only():
    m = codexbar.measurement(antigravity_payload(gemini_5h=15, gemini_weekly=30, third_party_5h=100, third_party_weekly=100), 'antigravity')
    assert m['status'] == 'known' and not m.get('report_only')
    assert 'no account identity' in m['detail']
    assert [(w['label'], w['percentRemaining'], w['scope']) for w in m['windows']] == [
        ('Gemini 5-hour', 85, 'model:gemini'), ('Gemini weekly', 70, 'model:gemini'),
        ('Claude/GPT 5-hour', 0, 'third_party'), ('Claude/GPT weekly', 0, 'third_party'),
    ]
    candidates = {'ag/neon/high': {'launch': {'agent': 'antigravity', 'model': 'gemini-4-neon', 'effort': 'high'}}}
    runtime = router.codexbar_runtime({'antigravity': m}, candidates)
    quota = router.quota_summary(router.runtime_for(runtime, 'ag/neon/high', candidates['ag/neon/high']))
    assert quota['status'] == 'known'
    assert quota['effective_percent_remaining'] == 70
    assert quota['bounded_by'] == ['Gemini weekly']

    exhausted = codexbar.measurement(antigravity_payload(gemini_5h=100, gemini_weekly=10, third_party_5h=0), 'antigravity')
    ex_runtime = router.codexbar_runtime({'antigravity': exhausted}, candidates)
    ex_quota = router.quota_summary(router.runtime_for(ex_runtime, 'ag/neon/high', candidates['ag/neon/high']))
    assert ex_quota['status'] == 'exhausted'
    assert ex_quota['bounded_by'] == ['Gemini 5-hour']

    weekly_only = codexbar.measurement(antigravity_payload(gemini_5h=None, gemini_weekly=40, third_party_5h=None, third_party_weekly=20, email='user@example.test'), 'antigravity')
    assert weekly_only['status'] == 'known' and weekly_only['identity'] == {'email': 'user@example.test'}
    assert 'detail' not in weekly_only
    wk_runtime = router.codexbar_runtime({'antigravity': weekly_only}, candidates)
    wk_quota = router.quota_summary(router.runtime_for(wk_runtime, 'ag/neon/high', candidates['ag/neon/high']))
    assert wk_quota['status'] == 'known' and wk_quota['effective_percent_remaining'] == 60

    no_gemini = codexbar.measurement(antigravity_payload(gemini_5h=None, gemini_weekly=None, third_party_5h=10, third_party_weekly=20), 'antigravity')
    ng_runtime = router.codexbar_runtime({'antigravity': no_gemini}, candidates)
    ng_quota = router.quota_summary(router.runtime_for(ng_runtime, 'ag/neon/high', candidates['ag/neon/high']))
    assert ng_quota['status'] == 'unknown' and 'no Gemini quota window' in ng_quota['detail']


def test_antigravity_third_party_candidates_gate_on_third_party_pool_only():
    candidates = {
        'ag/opus/high': {'launch': {'agent': 'antigravity', 'model': 'claude-opus-5-5', 'effort': 'high'}},
        'ag/sonnet/medium': {'launch': {'agent': 'antigravity', 'model': 'claude-sonnet-5-5', 'effort': 'medium'}},
        'ag/neon/high': {'launch': {'agent': 'antigravity', 'model': 'gemini-4-neon', 'effort': 'high'}},
        'ag/unknown/high': {'launch': {'agent': 'antigravity', 'model': 'unrecognized-model', 'effort': 'high'}},
    }
    # Gemini pool is exhausted (0% left), while Claude/GPT pool has headroom (60% 5h, 45% weekly).
    m = codexbar.measurement(antigravity_payload(gemini_5h=100, gemini_weekly=100, third_party_5h=40, third_party_weekly=55), 'antigravity')
    runtime = router.codexbar_runtime({'antigravity': m}, candidates)
    for key in ('ag/opus/high', 'ag/sonnet/medium'):
        quota = router.quota_summary(router.runtime_for(runtime, key, candidates[key]))
        assert quota['status'] == 'known'
        assert quota['effective_percent_remaining'] == 45
        assert quota['bounded_by'] == ['Claude/GPT weekly']
    neon = router.quota_summary(router.runtime_for(runtime, 'ag/neon/high', candidates['ag/neon/high']))
    assert neon['status'] == 'exhausted'
    unknown = router.quota_summary(router.runtime_for(runtime, 'ag/unknown/high', candidates['ag/unknown/high']))
    assert unknown['status'] == 'unknown'

    # Claude/GPT 5-hour exhausted blocks Claude candidates while Gemini stays known.
    ex = codexbar.measurement(antigravity_payload(gemini_5h=10, gemini_weekly=20, third_party_5h=100, third_party_weekly=30), 'antigravity')
    ex_runtime = router.codexbar_runtime({'antigravity': ex}, candidates)
    opus_ex = router.quota_summary(router.runtime_for(ex_runtime, 'ag/opus/high', candidates['ag/opus/high']))
    assert opus_ex['status'] == 'exhausted'
    assert opus_ex['bounded_by'] == ['Claude/GPT 5-hour']
    neon_ok = router.quota_summary(router.runtime_for(ex_runtime, 'ag/neon/high', candidates['ag/neon/high']))
    assert neon_ok['status'] == 'known' and neon_ok['effective_percent_remaining'] == 80

    # Missing Claude/GPT windows fails closed with a clear diagnostic.
    no_3p = codexbar.measurement(antigravity_payload(gemini_5h=10, gemini_weekly=20, third_party_5h=None, third_party_weekly=None), 'antigravity')
    no_3p_runtime = router.codexbar_runtime({'antigravity': no_3p}, candidates)
    opus_no_3p = router.quota_summary(router.runtime_for(no_3p_runtime, 'ag/opus/high', candidates['ag/opus/high']))
    assert opus_no_3p['status'] == 'unknown' and 'no Claude/GPT quota window' in opus_no_3p['detail']


def test_antigravity_legacy_payload_without_extra_windows_maps_primary_and_secondary():
    raw = antigravity_payload(gemini_5h=10, third_party_5h=35)
    raw[0]['usage'].pop('extraRateWindows')
    m = codexbar.measurement(raw, 'antigravity')
    assert m['status'] == 'known'
    assert [(w['label'], w['percentRemaining'], w['scope']) for w in m['windows']] == [
        ('Gemini Models', 90, 'model:gemini'), ('Claude and GPT', 65, 'third_party'),
    ]
    candidates = {
        'ag/neon/high': {'launch': {'agent': 'antigravity', 'model': 'gemini-4-neon', 'effort': 'high'}},
        'ag/opus/high': {'launch': {'agent': 'antigravity', 'model': 'claude-opus-5-5', 'effort': 'high'}},
    }
    runtime = router.codexbar_runtime({'antigravity': m}, candidates)
    assert router.quota_summary(router.runtime_for(runtime, 'ag/neon/high', candidates['ag/neon/high']))['effective_percent_remaining'] == 90
    opus_q = router.quota_summary(router.runtime_for(runtime, 'ag/opus/high', candidates['ag/opus/high']))
    assert opus_q['effective_percent_remaining'] == 65
    assert opus_q['bounded_by'] == ['Claude and GPT']


@pytest.mark.parametrize('change', ['source', 'tertiary', 'unknown-extra', 'legacy-label', 'email-conflict', 'empty'])
def test_malformed_antigravity_contract_fails_closed(change):
    raw = antigravity_payload(email='user@example.test')
    if change == 'source': raw[0]['source'] = 'web'
    if change == 'tertiary': raw[0]['usage']['tertiary'] = {'usedPercent': 0}
    if change == 'unknown-extra': raw[0]['usage']['extraRateWindows'].append({'id': 'antigravity-unknown', 'window': {'usedPercent': 5}})
    if change == 'legacy-label':
        raw[0]['usage'].pop('extraRateWindows')
        raw[0]['rateWindowLabels']['primary'] = 'Unexpected'
    if change == 'email-conflict': raw[0]['usage']['accountEmail'] = 'other@example.test'
    if change == 'empty':
        raw[0]['usage'].pop('extraRateWindows')
        raw[0]['usage']['primary'] = None
        raw[0]['usage']['secondary'] = None
    try:
        assert codexbar.measurement(raw, 'antigravity')['status'] == 'unknown'
    except ValueError:
        assert change in ('source', 'legacy-label', 'email-conflict')


def test_cursor_reports_three_distinct_pools_without_claiming_cli_identity_or_entitlement():
    m = codexbar.measurement(cursor_payload(), 'cursor')
    assert m['identity'] == {'account_id': 'synthetic-cursor', 'login_method': 'Cursor Free'}
    assert [(w['label'], w['percentRemaining'], w['scope']) for w in m['windows']] == [
        ('Total', 100, 'all_models'), ('Cursor', 80, 'cursor_models'), ('Third Party', 20, 'third_party')]
    assert m['status'] == 'unknown' and m['report_only']
    assert 'launch CLI account' in m['detail']


@pytest.mark.parametrize('change', ['percentage', 'duration', 'labels', 'identity', 'provider', 'source'])
def test_malformed_cursor_contract_never_becomes_a_usable_reading(change):
    raw = cursor_payload()
    if change == 'percentage': raw[0]['usage']['tertiary']['usedPercent'] = float('nan')
    if change == 'duration': raw[0]['usage']['secondary']['windowMinutes'] = -1
    if change == 'labels': raw[0]['rateWindowLabels']['tertiary'] = 'Unknown budget'
    if change == 'identity': raw[0]['usage']['identity'].pop('accountID')
    if change == 'provider': raw[0]['usage']['identity']['providerID'] = 'codex'
    if change == 'source': raw[0]['source'] = 'cli'
    with pytest.raises(ValueError):
        codexbar.measurement(raw, 'cursor')


def test_weekly_only_is_reported_without_invented_session_or_account_id():
    reading = codexbar.measurement(payload(), 'codex')
    assert reading['status'] == 'known'
    assert len(reading['windows']) == 1
    assert reading['windows'][0]['percentRemaining'] == 80
    assert 'accountId' not in reading['identity']


@pytest.mark.parametrize('shared_used,fable_used,fable_status,fable_left,binding_window,sonnet_left', [
    (100, 0, 'exhausted', 0, 'Shared Claude week', 0),
    (20, 100, 'exhausted', 0, 'Fable weekly cap', 80),
    (20, 65, 'known', 35, 'Fable weekly cap', 80),
    (95, 65, 'known', 5, 'Shared Claude week', 5),
    (20, None, 'unknown', None, None, 80),
    (None, 65, 'unknown', None, None, 90),
])
def test_claude_fable_uses_shared_and_scoped_limits(shared_used, fable_used, fable_status, fable_left, binding_window, sonnet_left):
    raw = payload('claude', shared_used)
    usage = raw[0]['usage']
    usage['primary'] = {'usedPercent': 10, 'windowMinutes': 300}
    if shared_used is None:
        usage['secondary'] = None
    if fable_used is not None:
        usage['extraRateWindows'] = [{'id': 'claude-weekly-scoped-fable', 'title': 'Fable only',
                                      'window': {'usedPercent': fable_used, 'windowMinutes': 10080}}]
    measurement = codexbar.measurement(raw, 'claude')
    candidates = {key: {'launch': {'agent': 'claude', 'model': model, 'effort': 'high'}}
                  for key, model in [('fable', 'claude-fable-5[1m]'), ('sonnet', 'claude-sonnet-5')]}
    runtime = router.codexbar_runtime({'claude': measurement}, candidates)
    fable = router.quota_summary(router.runtime_for(runtime, 'fable', candidates['fable']))
    sonnet = router.quota_summary(router.runtime_for(runtime, 'sonnet', candidates['sonnet']))
    assert fable['status'] == fable_status
    assert fable.get('effective_percent_remaining') == fable_left
    assert fable.get('bounded_by', []) == ([binding_window] if binding_window else [])
    assert sonnet['effective_percent_remaining'] == sonnet_left


@pytest.mark.parametrize('value', [None, True, '20', -1, 101, float('nan'), float('inf')])
def test_malformed_window_never_authorizes_launch(value):
    raw = payload(); raw[0]['usage']['secondary']['usedPercent'] = value
    with pytest.raises(ValueError, match='percentage'):
        codexbar.measurement(raw, 'codex')


@pytest.mark.parametrize('change', ['missing', 'tertiary', 'scope', 'email', 'source', 'extra-account'])
def test_unusable_contract_is_explicit(change):
    raw = payload()
    if change == 'missing': raw[0]['usage']['secondary'] = None
    if change == 'tertiary': raw[0]['usage']['tertiary'] = {'usedPercent': 0}
    if change == 'scope': raw[0]['usage']['extraRateWindows'] = [{'id': 'unknown', 'window': {'usedPercent': 0}}]
    if change == 'email': raw[0]['usage']['identity'].pop('accountEmail')
    if change == 'source': raw[0]['source'] = 'web'
    if change == 'extra-account': raw.append(deepcopy(raw[0]))
    try:
        assert codexbar.measurement(raw, 'codex')['status'] == 'unknown'
    except ValueError:
        assert change in ('email', 'source', 'extra-account')


@pytest.mark.parametrize('provider', ['codex', 'cursor', 'antigravity'])
def test_cli_error_ignores_cached_usage_and_is_not_retried(provider):
    raw = cursor_payload() if provider == 'cursor' else antigravity_payload() if provider == 'antigravity' else payload()
    raw[0]['error'] = {'message': 'HTTP 429: rate limited', 'kind': 'provider'}
    with patch.object(codexbar, 'run', return_value=json.dumps(raw)) as run:
        m = codexbar.read(provider, DEP)
    assert run.call_count == 1 and m['status'] == 'unknown' and m['windows'] == []
    assert '429' in m['detail']


def test_native_organization_preflight_and_measured_name_must_match():
    row = {'provider': 'claude', 'profile': '/synthetic/profile',
           'expected_identity': {'email': 'user@example.test', 'organizationUuid': 'org-personal'}}
    status = {'loggedIn': True, 'email': 'user@example.test', 'orgId': 'org-team', 'orgName': 'Team'}
    with patch.object(accounts, 'command_json', return_value=status), patch.object(codexbar, 'read') as read:
        with pytest.raises(ValueError, match='identity'):
            accounts.profile_measurement(row, DEP)
        read.assert_not_called()
    status.update(orgId='org-personal', orgName='Personal')
    with patch.object(accounts, 'command_json', return_value=status), patch.object(codexbar, 'read', return_value=codexbar.measurement(payload('claude'), 'claude')):
        assert accounts.profile_measurement(row, DEP, refresh=True)['identity']['organizationUuid'] == 'org-personal'
        status['orgName'] = 'Team'
        with pytest.raises(ValueError, match='organization'):
            accounts.profile_measurement(row, DEP, refresh=True)
    personal = payload('claude')
    personal[0]['usage'].pop('accountOrganization', None)
    personal[0]['usage'].get('identity', {}).pop('accountOrganization', None)
    status.update(orgName="user@example.test's Organization")
    with patch.object(accounts, 'command_json', return_value=status), patch.object(codexbar, 'read', return_value=codexbar.measurement(personal, 'claude')):
        assert accounts.profile_measurement(row, DEP, refresh=True)['identity']['organizationUuid'] == 'org-personal'
    personal[0]['usage']['accountEmail'] = 'other@example.test'
    personal[0]['usage'].get('identity', {}).pop('accountEmail', None)
    with patch.object(accounts, 'command_json', return_value=status), patch.object(codexbar, 'read', return_value=codexbar.measurement(personal, 'claude')):
        with pytest.raises(ValueError, match='does not match'):
            accounts.profile_measurement(row, DEP, refresh=True)


@pytest.mark.parametrize('scope', ['configured', 'discovered', 'native-only'])
def test_blank_claude_organization_refuses_shared_email(tmp_path, monkeypatch, scope):
    monkeypatch.setenv('HOME', str(tmp_path / 'home'))
    monkeypatch.setenv('CODEX_HOME', str(tmp_path / 'codex'))
    policy = {'profiles': {
        'claude:personal': {'profile': str(tmp_path / 'personal'),
                            'expected_identity': {'email': 'user@example.test', 'organizationUuid': 'org-personal'}},
        'claude:team': {'profile': str(tmp_path / 'team'),
                       'expected_identity': {'email': 'user@example.test', 'organizationUuid': 'org-team'}}}}
    raw = payload('claude')
    raw[0]['usage']['identity'].pop('accountOrganization')
    discovered = {'result': {'claude': {'activeAccountId': 'personal', 'accounts': [
        {'id': 'personal', 'email': 'user@example.test', 'organizationUuid': 'org-personal'},
        {'id': 'team', 'email': 'user@example.test', 'organizationUuid': 'org-team'}]}}}
    if scope != 'configured':
        policy.update(source='orca', orca_command='synthetic-orca')
    if scope == 'discovered':
        del policy['profiles']['claude:team']

    def native(args, env=None, **kwargs):
        if args == ['synthetic-orca', 'account', 'list', '--json']:
            return discovered
        name = Path(env['CLAUDE_CONFIG_DIR']).name
        return {'loggedIn': True, 'email': 'user@example.test',
                'orgId': 'org-' + name, 'orgName': name.title()}

    with patch.object(codexbar, 'verify'), patch.object(accounts, 'command_json', side_effect=native), \
            patch.object(codexbar, 'read', side_effect=lambda *a, **kw: codexbar.measurement(raw, 'claude')):
        report = accounts.inventory(policy, DEP, providers=['claude'],
                                    native_only_providers=['claude'] if scope == 'native-only' else [])
    assert {account['id'] for account in report['accounts']} == ({'personal', 'team'} if scope == 'configured' else {'personal'})
    for account in report['accounts']:
        measurement = account['measurement']
        assert measurement['status'] == 'unknown'
        assert measurement['windows'] == []
        assert 'ambiguous' in measurement['detail'].lower()
        assert 'email' in measurement['detail'].lower()
    assert accounts.choose(report, 'claude', 'opus') is None


@pytest.mark.parametrize('other_provider, other_email, organization, expected_status', [
    ('claude', 'other@example.test', None, 'known'),
    ('codex', 'user@example.test', None, 'known'),
    ('claude', 'user@example.test', 'Personal', 'known'),
    ('claude', 'user@example.test', 'Other', 'unknown'),
])
def test_claude_inventory_preserves_unambiguous_and_named_organization_checks(
        tmp_path, monkeypatch, other_provider, other_email, organization, expected_status):
    monkeypatch.setenv('HOME', str(tmp_path / 'home'))
    monkeypatch.setenv('CODEX_HOME', str(tmp_path / 'codex'))
    policy = {'profiles': {
        'claude:personal': {'profile': str(tmp_path / 'personal'),
                            'expected_identity': {'email': 'user@example.test', 'organizationUuid': 'org-personal'}},
        other_provider + ':other': {'profile': str(tmp_path / 'other'),
                                    'expected_identity': {'email': other_email}}}}
    raw = payload('claude')
    raw[0]['usage']['identity']['accountOrganization'] = organization
    native = {'loggedIn': True, 'email': 'user@example.test', 'orgId': 'org-personal', 'orgName': 'Personal'}
    with patch.object(codexbar, 'verify'), patch.object(accounts, 'command_json', return_value=native), \
            patch.object(codexbar, 'read', side_effect=lambda *a, **kw: codexbar.measurement(raw, 'claude')):
        report = accounts.inventory(policy, DEP, providers=['claude'])
    personal = next(account for account in report['accounts'] if account['id'] == 'personal')
    assert personal['measurement']['status'] == expected_status
    if expected_status == 'known':
        assert personal['measurement']['identity']['organizationUuid'] == 'org-personal'
        assert accounts.choose({'accounts': [personal]}, 'claude', 'opus') is personal
    else:
        assert 'does not match native Claude organization' in personal['measurement']['detail']


def test_codex_profile_identity_mismatch_refuses_without_binding():
    policy = {'profiles': {'codex:one': {'profile': '/synthetic/one', 'expected_identity': {'email': 'other@example.test'}}}}
    with patch.object(codexbar, 'verify'), patch.object(codexbar, 'read', return_value=codexbar.measurement(payload(), 'codex')):
        report = accounts.inventory(policy, DEP)
    assert accounts.choose(report, 'codex', 'test') is None
    assert 'identity' in report['accounts'][0]['measurement']['detail']


def test_orca_snapshots_are_ignored_and_independent_profile_is_explicit():
    policy = {'source': 'orca', 'profiles': {
        'codex:one': {'profile': '/synthetic/one'}, 'codex:removed': {'profile': '/synthetic/removed'},
        'codex:personal': {'profile': '/synthetic/personal', 'discovery': 'configured'}}}
    discovery = {'result': {'codex': {'activeAccountId': 'one', 'accounts': [{'id': 'one'}]},
                           'rateLimits': {'codex': {'status': 'ok', 'session': {'usedPercent': 0}}}}}
    with patch.object(codexbar, 'verify'), patch.object(accounts, 'command_json', return_value=discovery), patch.object(codexbar, 'read', return_value={'status': 'unknown', 'windows': [], 'detail': 'unavailable'}):
        report = accounts.inventory(policy, DEP)
    assert {r['id'] for r in report['accounts']} == {'one', 'personal'}
    assert accounts.choose(report, 'codex', 'test') is None


@pytest.mark.parametrize('fault', [None, 'directory', 'active-managed', 'home', 'identity', 'missing-metadata', 'missing-selection', 'auth', 'quota', 'organization', 'organization-mismatch', 'provider-id', 'registered', 'removed', 'other-key'])
def test_orca_default_selection_requires_explicit_profile_and_measured_identity(tmp_path, monkeypatch, fault):
    monkeypatch.setenv('HOME', str(tmp_path))
    monkeypatch.setenv('CODEX_HOME', str(tmp_path / 'codex'))
    profile = str(tmp_path / '.claude')
    config = {'profile': profile, 'profile_mode': 'native-default', 'discovery': 'configured',
              'expected_identity': {'email': 'user@example.test', 'organizationUuid': 'org-personal'}}
    group = {'accounts': [], 'activeAccountId': None, 'activeAccountIdsByRuntime': {'host': None},
             'systemDefaultHome': profile, 'systemDefaultEmail': 'user@example.test',
             'systemDefaultOrganizationUuid': 'org-personal', 'systemDefaultMayBeCopied': True}
    native = {'loggedIn': True, 'email': 'user@example.test', 'orgId': 'org-personal', 'orgName': 'Personal'}
    if fault == 'directory': config['profile_mode'] = 'directory'
    elif fault == 'active-managed': group['activeAccountIdsByRuntime']['host'] = 'managed'
    elif fault == 'home': group['systemDefaultHome'] = '/synthetic/other-home/.claude'
    elif fault == 'identity': config['expected_identity']['email'] = 'other@example.test'
    elif fault == 'missing-metadata': del group['systemDefaultOrganizationUuid']
    elif fault == 'missing-selection':
        del group['activeAccountId']
        del group['activeAccountIdsByRuntime']
    elif fault == 'auth': native['orgId'] = 'other-org'
    elif fault == 'organization': config['expected_identity']['organization'] = 'Personal'
    elif fault == 'organization-mismatch': config['expected_identity']['organization'] = 'Other'
    elif fault == 'provider-id': config['expected_identity']['providerAccountId'] = 'unprovable'
    elif fault == 'registered':
        group['accounts'] = [{'id': 'system-default', 'email': 'registered@example.test', 'organizationUuid': 'registered-org'}]
        config.pop('expected_identity')
    elif fault == 'removed': config['discovery'] = 'orca'
    measurement = {'status': 'unknown', 'windows': []} if fault == 'quota' else codexbar.measurement(payload('claude'), 'claude')
    policy = {'source': 'orca', 'orca_command': 'synthetic-orca', 'profiles': {'claude:other' if fault in ['removed', 'other-key'] else 'claude:system-default': config}}
    def command(args, *rest, **kwargs):
        if args == ['synthetic-orca', 'account', 'list', '--json']: return {'result': {'claude': group}}
        assert args == ['claude', 'auth', 'status', '--json']
        return native
    with patch.object(codexbar, 'verify'), patch.object(accounts, 'command_json', side_effect=command), patch.object(codexbar, 'read', return_value=measurement) as read:
        report = accounts.inventory(policy, DEP, providers=['claude'], native_only_providers=['claude'])
    chosen = accounts.choose(report, 'claude', 'opus', native_only=True)
    if fault in [None, 'organization']:
        assert chosen['id'] == 'system-default'
        assert chosen['discovery'] == {'source': 'orca', 'command': 'synthetic-orca', 'selection': 'system-default'}
        assert accounts.binding(chosen, 300)['native_default_profile'] == profile
        assert chosen['measurement']['identity']['organizationUuid'] == 'org-personal'
        if fault == 'organization': assert chosen['expected_identity']['organization'] == 'Personal'
    else:
        assert chosen is None
        if fault not in ['quota', 'organization-mismatch']: read.assert_not_called()


@pytest.mark.parametrize('source', ['quota-axi', 'quota-axi-keychain', 'orca'])
def test_legacy_quota_sources_require_explicit_migration(source):
    with pytest.raises(ValueError, match='retired quota source'):
        accounts.validate({'profiles': {'claude:one': {'profile': '/synthetic', 'quota_source': source}}}, 'test')


def test_stale_measurement_and_unsupported_provider_remain_unknown():
    m = codexbar.measurement(payload(), 'codex')
    m['refreshed_at'] = (datetime.now(timezone.utc) - timedelta(seconds=accounts.DEFAULT_MAX_AGE_SECONDS + 1)).isoformat()
    runtime = router.codexbar_runtime({'codex': m}, {})
    assert runtime['harnesses']['codex']['quota']['status'] == 'stale'
    with patch.object(codexbar, 'run') as run:
        assert codexbar.read('kimi', DEP)['status'] == 'unknown'
        run.assert_not_called()


def test_real_process_receives_exact_profile_and_scrubbed_credentials(tmp_path, monkeypatch):
    monkeypatch.setenv('HOME', str(tmp_path))
    monkeypatch.setenv('OPENAI_API_KEY', 'synthetic-secret')
    monkeypatch.setenv('OPENAI_BASE_URL', 'synthetic-endpoint')
    script = tmp_path / 'fake-codexbar'
    script.write_text('#!' + sys.executable + '\nimport os,sys,json\n'
        'assert sys.argv[1:] == ["usage","--provider","codex","--source","cli","--all-accounts","--format","json","--no-credits"]\n'
        'assert os.environ["CODEX_HOME"] == "/synthetic/space profile"\n'
        'assert "OPENAI_API_KEY" not in os.environ and "OPENAI_BASE_URL" not in os.environ\n'
        'print(' + repr(json.dumps(payload())) + ')\n')
    script.chmod(0o700)
    result = accounts.profile_measurement({'provider': 'codex', 'profile': '/synthetic/space profile',
                                           'expected_identity': {'email': 'user@example.test'}}, {**DEP, 'command': str(script)})
    assert result['status'] == 'known'
    env = accounts.profile_environment({'provider': 'claude', 'profile': '/synthetic/claude'})
    assert not set(accounts.UNSET_ENV['claude']) & env.keys()


@pytest.mark.parametrize('native_default', [False, True])
def test_default_directory_keeps_explicit_and_native_selection_distinct(tmp_path, monkeypatch, native_default):
    monkeypatch.setenv('HOME', str(tmp_path / 'home'))
    monkeypatch.setenv('CODEX_HOME', str(tmp_path / 'codex'))
    monkeypatch.setenv('CLAUDE_CONFIG_DIR', '/synthetic/ambient-profile')
    for name in accounts.UNSET_ENV['claude']:
        monkeypatch.setenv(name, 'synthetic-override')
    binary = tmp_path / 'bin'
    binary.mkdir()
    monkeypatch.setenv('PATH', str(binary) + os.pathsep + os.environ['PATH'])
    profile = str(Path.home() / '.claude')
    profile_check = 'assert \"CLAUDE_CONFIG_DIR\" not in os.environ\n' if native_default else 'assert os.environ.get(\"CLAUDE_CONFIG_DIR\") == ' + repr(profile) + '\n'
    check_env = (profile_check +
                 'assert not set(' + repr(accounts.UNSET_ENV['claude']) + ') & os.environ.keys()\n')
    status = {'loggedIn': True, 'email': 'user@example.test', 'orgId': 'org-personal', 'orgName': 'Personal'}
    for name, args, output in [
        ('claude', ['auth', 'status', '--json'], status),
        ('fake-codexbar', ['usage', '--provider', 'claude', '--source', 'cli', '--format', 'json', '--no-credits'], payload('claude')),
    ]:
        script = binary / name
        script.write_text('#!' + sys.executable + '\nimport os,sys,json\n' + check_env +
                          'assert sys.argv[1:] == ' + repr(args) + '\nprint(' + repr(json.dumps(output)) + ')\n')
        script.chmod(0o700)
    row = {'key': 'claude:default', 'id': 'default', 'provider': 'claude', 'label': 'Synthetic default',
           'profile': profile, 'profile_mode': 'native-default' if native_default else 'directory', 'expected_identity': {'email': 'user@example.test', 'organizationUuid': 'org-personal'}}
    row['measurement'] = accounts.profile_measurement(row, {**DEP, 'command': str(binary / 'fake-codexbar')})
    assert row['measurement']['status'] == 'known'
    assert row['measurement']['identity']['organizationUuid'] == 'org-personal'
    binding = accounts.binding(row, 300)
    if native_default:
        assert binding['env'] == {}
        assert binding['native_default_profile'] == profile
        assert 'CLAUDE_CONFIG_DIR' in binding['unset_env']
    else:
        assert binding['env'] == {'CLAUDE_CONFIG_DIR': profile}
        assert 'native_default_profile' not in binding
        assert 'CLAUDE_CONFIG_DIR' not in binding['unset_env']


def test_timeout_ends_owned_process_and_reports_failure(tmp_path):
    marker = tmp_path / 'finished'
    with pytest.raises(ValueError, match='timed out'):
        codexbar.run([sys.executable, '-c', 'import time,pathlib; time.sleep(10); pathlib.Path(' + repr(str(marker)) + ').touch()'], timeout=0.05)
    assert not marker.exists()


def test_version_mismatch_is_not_silently_accepted():
    with patch.object(codexbar, 'run', return_value='CodexBar 0.76.0'), pytest.raises(ValueError, match='version mismatch'):
        codexbar.verify(DEP)


def test_proxy_quota_keeps_billing_provider_and_model_limits():
    m = codexbar.measurement(payload(), 'codex')
    candidates = {'proxy': {'launch': {'agent': 'claude', 'model': 'gpt-test'},
                            'quota_provider': {'provider': 'codex'}, 'quota_account': 'codex'}}
    runtime = router.codexbar_runtime({'codex': m}, candidates)
    state = router.runtime_for(runtime, 'proxy', candidates['proxy'])
    assert state['quota']['account']['provider'] == 'codex'
    assert state['quota']['effective_percent_remaining'] == 80
    reasons, _ = router.gate('proxy', candidates['proxy'], runtime, expected_accounts={'codex': 'different@example.test'})
    assert any('measured for account' in reason for reason in reasons)


def codex_accounts(*emails):
    records = []
    for index, email in enumerate(emails):
        record = payload(used=10 * (index + 1))[0]
        record['account'] = email
        record['usage']['identity']['accountEmail'] = email
        records.append(record)
    return records


def test_codex_profile_reading_is_selected_by_email_from_every_codexbar_account():
    listed = codex_accounts('selected@example.test', 'profile@example.test')
    with patch.object(codexbar, 'run', return_value=json.dumps(listed)) as run:
        m = codexbar.read('codex', DEP, account_email='profile@example.test')
    assert '--all-accounts' in run.call_args.args[0]
    assert m['status'] == 'known' and m['identity']['email'] == 'profile@example.test'
    assert m['windows'][0]['percentRemaining'] == 80


@pytest.mark.parametrize('listed', [('selected@example.test',), ('profile@example.test', 'profile@example.test')])
def test_codex_profile_without_one_matching_codexbar_account_stays_unknown(listed):
    with patch.object(codexbar, 'run', return_value=json.dumps(codex_accounts(*listed))):
        m = codexbar.read('codex', DEP, account_email='profile@example.test')
    assert m['status'] == 'unknown' and m['windows'] == []
    assert 'this email' in m['detail']


def test_codex_profile_measurement_passes_its_expected_email_and_needs_one():
    row = {'provider': 'codex', 'profile': '/synthetic/codex', 'expected_identity': {'email': 'profile@example.test'}}
    with patch.object(codexbar, 'run', return_value=json.dumps(codex_accounts('selected@example.test', 'profile@example.test'))):
        assert accounts.profile_measurement(row, DEP)['identity']['email'] == 'profile@example.test'
    with patch.object(codexbar, 'run') as run, pytest.raises(ValueError, match='expected email'):
        accounts.profile_measurement({**row, 'expected_identity': {}}, DEP)
    run.assert_not_called()
