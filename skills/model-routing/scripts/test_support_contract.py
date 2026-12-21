"""Exercise public routing entrypoints together, with synthetic external tools.

Catalog, configuration, CLI serialization, quota adapter, and Crew packets are
real. HOME/CODEX_HOME and CodexBar are isolated; no live accounts are accessed.
"""
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys

import pytest
import router

ROOT = Path(__file__).resolve().parents[3]
CREW = ROOT / 'skills/crew/scripts/assignment.py'


@pytest.fixture
def cli(tmp_path, monkeypatch):
    home, repo, bin_dir = (tmp_path / name for name in ('home', 'repo', 'bin'))
    for path in (home, repo, bin_dir):
        path.mkdir()
    monkeypatch.setenv('HOME', str(home))
    monkeypatch.setenv('CODEX_HOME', str(home / 'codex'))
    monkeypatch.setenv('PATH', str(bin_dir) + os.pathsep + os.environ['PATH'])
    subprocess.run(['git', 'init', '-q', str(repo)], check=True)
    fake = bin_dir / 'codexbar'
    fake.write_text('#!' + sys.executable + '\n' + '''
import datetime, json, sys
if sys.argv[1:] == ['--version']:
    print('CodexBar 0.77.0')
    raise SystemExit
if sys.argv[1:] == ['usage', '--provider', 'cursor', '--source', 'auto', '--format', 'json', '--no-credits']:
    print(json.dumps([{
        'provider': 'cursor', 'source': 'web',
        'rateWindowLabels': {'primary': 'Total', 'secondary': 'Cursor', 'tertiary': 'Third Party'},
        'usage': {
            'updatedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
            'identity': {'providerID': 'cursor', 'accountID': 'synthetic-cursor-account', 'loginMethod': 'Cursor Free'},
            'primary': {'usedPercent': 40, 'windowMinutes': 43200},
            'secondary': {'usedPercent': 20, 'windowMinutes': 43200},
            'tertiary': {'usedPercent': 80, 'windowMinutes': 43200},
        }
    }]))
    raise SystemExit
if sys.argv[1:] == ['usage', '--provider', 'antigravity', '--source', 'cli', '--format', 'json', '--no-credits']:
    print(json.dumps([{
        'provider': 'antigravity', 'source': 'cli',
        'rateWindowLabels': {'primary': 'Gemini Models', 'secondary': 'Claude and GPT'},
        'usage': {
            'updatedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
            'identity': {'providerID': 'antigravity'},
            'primary': {'usedPercent': 15, 'windowMinutes': 300},
            'secondary': {'usedPercent': 100, 'windowMinutes': 300},
            'tertiary': None,
            'extraRateWindows': [
                {'id': 'antigravity-quota-summary-gemini-5h', 'title': 'Gemini 5-hour',
                 'window': {'usedPercent': 15, 'windowMinutes': 300}},
                {'id': 'antigravity-quota-summary-gemini-weekly', 'title': 'Gemini weekly',
                 'window': {'usedPercent': 25, 'windowMinutes': 10080}},
                {'id': 'antigravity-quota-summary-3p-5h', 'title': 'Claude/GPT 5-hour',
                 'window': {'usedPercent': 100, 'windowMinutes': 300}},
                {'id': 'antigravity-quota-summary-3p-weekly', 'title': 'Claude/GPT weekly',
                 'window': {'usedPercent': 50, 'windowMinutes': 10080}},
            ],
        }
    }]))
    raise SystemExit
raise AssertionError(f'Unexpected codexbar invocation: {sys.argv[1:]}')
''')
    fake.chmod(0o700)

    def run(script, *args, code=0):
        result = subprocess.run([sys.executable, str(script), *args, '--repo', str(repo)],
                                capture_output=True, text=True, timeout=15)
        assert result.returncode == code, f'{result.args}\n{result.stdout}\n{result.stderr}'
        return result.stdout
    return repo, run


@pytest.mark.parametrize('command', ['accounts', 'list'])
def test_catalog_models_and_billing_providers_reach_public_reports(cli, command):
    repo, run = cli
    # An unfamiliar harness must be visible as unsupported, rather than vanish.
    config = repo / '.furanku-skills/model-routing/config.json'
    config.parent.mkdir(parents=True)
    config.write_text(json.dumps({'version': 4, 'routes': {}, 'candidates': {
        'future/test/high': {'launch': {'agent': 'future', 'model': 'test', 'effort': 'high'},
                             'features': [], 'capabilities': {}}
    }}))
    brief = json.loads(run(router.__file__, 'brief', '--format', 'json'))
    catalog = json.loads(router.CATALOG.read_text())['candidates']
    assert set(catalog) <= set(brief['candidates']), 'Catalog additions were excluded from the routing brief'
    models = json.loads(run(Path(router.__file__).with_name('config.py'), 'models', '--format', 'json'))['models']
    assert set(brief['candidates']) == {row['candidate'] for row in models}
    expected = {
        (row.get('quota_pool') or row.get('quota_provider') or {}).get('provider')
        or row.get('quota_account') or row['launch']['agent']
        for row in brief['candidates'].values()
    }
    report = json.loads(run(router.__file__, command, '--format', 'json'))
    assert expected <= {row['provider'] for row in report['accounts']}, 'A routing billing provider silently disappeared from the account report'
    future = next(row for row in report['accounts'] if row['provider'] == 'future')
    assert future['measurement']['status'] == 'unknown'
    assert future['measurement']['detail'], 'Unsupported providers need an actionable explanation'
    cursor = next(row for row in report['accounts'] if row['provider'] == 'cursor')
    assert cursor['id'] == 'synthetic-cursor-account'
    assert [(w['label'], w['percentRemaining']) for w in cursor['measurement']['windows']] == [
        ('Total', 60), ('Cursor', 80), ('Third Party', 20),
    ]
    rendered = run(router.__file__, command)
    for provider in expected:
        assert f'| {provider.title()} |' in rendered
    assert 'Unverified' in rendered and 'Third Party: 20%' in rendered
    antigravity = next(row for row in report['accounts'] if row['provider'] == 'antigravity')
    assert antigravity['measurement']['status'] == 'known'
    assert [(w['label'], w['percentRemaining']) for w in antigravity['measurement']['windows']] == [
        ('Gemini 5-hour', 85), ('Gemini weekly', 75), ('Claude/GPT 5-hour', 0), ('Claude/GPT weekly', 50),
    ]
    assert 'Gemini 5-hour: 85%' in rendered and 'Gemini weekly: 75%' in rendered
    assert 'Claude/GPT 5-hour: 0%' in rendered


def test_cursor_web_usage_does_not_silently_authorize_a_cli_launch(cli):
    _, run = cli
    args = ('check', '--candidate', 'cursor/claude-opus-5-5/high', '--codexbar',
            '--launchable-via', 'cursor', '--reason', 'Check the requested Cursor tuple.')
    pending = json.loads(run(router.__file__, *args, code=2))
    assert pending['status'] == 'needs-acceptance'
    assert pending['quota']['account']['provider'] == 'cursor'
    assert pending['quota']['account']['account_id'] == 'synthetic-cursor-account'
    assert 'report-only' in pending['quota']['detail']
    selected = json.loads(run(router.__file__, *args, '--accept-quota-unknown', 'Synthetic contract-test acceptance.'))
    assert selected['status'] == 'selected'


def test_builtin_crew_launchers_have_catalog_models_and_preserve_packet_tuples(cli):
    _, run = cli
    # Read the actual manifest rather than maintain a parallel list of harnesses.
    import importlib.util
    spec = importlib.util.spec_from_file_location('crew_contract', CREW)
    crew = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(crew)
    catalog = json.loads(router.CATALOG.read_text())['candidates']
    for agent in crew.KNOWN_MANIFESTS['orca']['launchable_agents']:
        matches = [(key, row) for key, row in catalog.items() if row['launch']['agent'] == agent]
        assert matches, f'Crew advertises {agent}, but routing has no candidate for it'
        key, candidate = matches[0]
        decision = {'status': 'selected', 'selected': {'id': key, **candidate['launch']},
                    'reason': 'Synthetic support contract; no agent is launched.', 'quota': {'status': 'known'}}
        packet = json.loads(run(CREW, 'packet', '--title', 'Check launch support', '--role', 'worker',
                                '--reports-to', 'user', '--manifest', 'orca', '--extra', 'front_key=test/support',
                                '--work-ref', 'beads:synthetic', '--decision-json', json.dumps(decision)))
        assert {field: packet['routing'][field] for field in ('agent', 'model', 'effort')} == candidate['launch']
        assert packet.get('launch_argv'), f'No launch command for advertised harness {agent}'
        assert shlex.split(packet['launch_command']) == packet['launch_argv']
        for field in ('model', 'effort'):
            if not any(candidate['launch'][field] in arg for arg in packet['launch_argv']):
                assert field in packet.get('launch_warning', ''), f'{agent} silently lost {field}'


@pytest.mark.parametrize('effort', ['high', 'xhigh'])
def test_terra_61_reaches_crew_as_an_exact_codex_tuple(cli, effort):
    _, run = cli
    key = f'codex/gpt-6.1-terra/{effort}'
    brief = json.loads(run(router.__file__, 'brief', '--format', 'json'))
    candidate = brief['candidates'][key]
    assert candidate['launch'] == {'agent': 'codex', 'model': 'gpt-6.1-terra', 'effort': effort}
    decision = {'status': 'selected', 'selected': {'id': key, **candidate['launch']},
                'reason': 'Synthetic contract test.', 'quota': {'status': 'known'}}
    packet = json.loads(run(CREW, 'packet', '--title', 'Check Terra', '--role', 'worker',
                            '--reports-to', 'user', '--manifest', 'orca', '--extra', 'front_key=test/terra',
                            '--work-ref', 'beads:synthetic', '--decision-json', json.dumps(decision)))
    assert packet['routing']['model'] == 'gpt-6.1-terra'
    assert packet['routing']['effort'] == effort
    assert 'gpt-6.1-terra' in packet['launch_argv']


@pytest.mark.parametrize('model,effort', [
    ('gemini-4-carbon', 'high'),
    ('gemini-4-neon', 'high'),
    ('gemini-4-neon', 'xhigh'),
    ('gemini-4-hydrogen', 'high'),
    ('gemini-4-hydrogen', 'xhigh'),
])
def test_gemini_4_reaches_check_and_crew_as_exact_antigravity_tuple(cli, model, effort):
    _, run = cli
    key = f'antigravity/{model}/{effort}'
    brief = json.loads(run(router.__file__, 'brief', '--format', 'json'))
    candidate = brief['candidates'][key]
    assert candidate['launch'] == {'agent': 'antigravity', 'model': model, 'effort': effort}
    assert set(candidate['features']) == {'vision', 'video'}
    # Claude/GPT pool is 0% in synthetic fixture, but Gemini pool has 75% weekly / 85% 5h.
    decision = json.loads(run(
        router.__file__, 'check', '--candidate', key, '--codexbar',
        '--launchable-via', 'antigravity', '--require-feature', 'vision', '--require-feature', 'video',
        '--reason', 'Synthetic Antigravity Gemini 4 contract test.',
    ))
    assert decision['status'] == 'selected'
    assert decision['quota']['effective_percent_remaining'] == 75
    assert decision['quota']['bounded_by'] == ['Gemini weekly']
    assert decision['quota']['account']['provider'] == 'antigravity'
    packet = json.loads(run(
        CREW, 'packet', '--title', 'Check Gemini 4', '--role', 'worker',
        '--reports-to', 'user', '--manifest', 'orca', '--extra', 'front_key=test/gemini4',
        '--work-ref', 'beads:synthetic', '--decision-json', json.dumps(decision),
    ))
    assert {field: packet['routing'][field] for field in ('agent', 'model', 'effort')} == candidate['launch']
    assert packet['launch_argv'] == ['agy', '--model', model, '--effort', effort]
    assert shlex.split(packet['launch_command']) == packet['launch_argv']
    assert 'launch_warning' not in packet


@pytest.mark.parametrize('model,effort', [
    ('claude-opus-5-5', 'low'),
    ('claude-opus-5-5', 'medium'),
    ('claude-opus-5-5', 'high'),
    ('claude-sonnet-5-5', 'low'),
    ('claude-sonnet-5-5', 'medium'),
    ('claude-sonnet-5-5', 'high'),
])
def test_antigravity_partner_claude_reaches_check_and_crew_with_third_party_pool_gating(cli, model, effort):
    _, run = cli
    key = f'antigravity/{model}/{effort}'
    brief = json.loads(run(router.__file__, 'brief', '--format', 'json'))
    candidate = brief['candidates'][key]
    assert candidate['launch'] == {'agent': 'antigravity', 'model': model, 'effort': effort}
    assert candidate['features'] == ['vision']
    # In the synthetic fixture, Claude/GPT 5-hour is 100% used (0% left) while Gemini has 75% left.
    refused = json.loads(run(
        router.__file__, 'check', '--candidate', key, '--codexbar',
        '--launchable-via', 'antigravity', '--require-feature', 'vision',
        '--reason', 'Synthetic Antigravity partner Claude pool-exhausted check.',
        code=1,
    ))
    assert refused['status'] == 'refused'
    assert any('exhausted' in reason for reason in refused['reasons'])
    decision = {'status': 'selected', 'selected': {'id': key, **candidate['launch']},
                'reason': 'Synthetic Antigravity partner Claude contract test.', 'quota': {'status': 'known'}}
    packet = json.loads(run(
        CREW, 'packet', '--title', 'Check Antigravity Claude', '--role', 'worker',
        '--reports-to', 'user', '--manifest', 'orca', '--extra', 'front_key=test/ag-claude',
        '--work-ref', 'beads:synthetic', '--decision-json', json.dumps(decision),
    ))
    assert {field: packet['routing'][field] for field in ('agent', 'model', 'effort')} == candidate['launch']
    assert packet['launch_argv'] == ['agy', '--model', model, '--effort', effort]
    assert shlex.split(packet['launch_command']) == packet['launch_argv']
    assert 'launch_warning' not in packet


@pytest.mark.parametrize('effort', ['medium', 'high', 'xhigh', 'max'])
def test_astra_63_reaches_crew_as_an_exact_codex_tuple(cli, effort):
    _, run = cli
    key = f'codex/gpt-6.3-astra/{effort}'
    brief = json.loads(run(router.__file__, 'brief', '--format', 'json'))
    candidate = brief['candidates'][key]
    assert candidate['launch'] == {'agent': 'codex', 'model': 'gpt-6.3-astra', 'effort': effort}
    assert candidate['features'] == ['vision']
    decision = {'status': 'selected', 'selected': {'id': key, **candidate['launch']},
                'reason': 'Synthetic GPT-6.3 Astra contract test.', 'quota': {'status': 'known'}}
    packet = json.loads(run(
        CREW, 'packet', '--title', 'Check Astra 6.3', '--role', 'worker',
        '--reports-to', 'user', '--manifest', 'orca', '--extra', 'front_key=test/astra63',
        '--work-ref', 'beads:synthetic', '--decision-json', json.dumps(decision),
    ))
    assert {field: packet['routing'][field] for field in ('agent', 'model', 'effort')} == candidate['launch']
    assert packet['launch_argv'] == [
        'codex', '--no-alt-screen', '--model', 'gpt-6.3-astra', '-c', f'model_reasoning_effort={effort}',
    ]
    assert shlex.split(packet['launch_command']) == packet['launch_argv']
    assert 'launch_warning' not in packet


@pytest.mark.parametrize('model', ['claude-opus-5-6', 'claude-sonnet-5-6'])
@pytest.mark.parametrize('effort', ['low', 'medium', 'high', 'xhigh', 'max'])
def test_claude_56_reaches_crew_as_an_exact_claude_tuple(cli, model, effort):
    _, run = cli
    key = f'claude/{model}/{effort}'
    brief = json.loads(run(router.__file__, 'brief', '--format', 'json'))
    candidate = brief['candidates'][key]
    assert candidate['launch'] == {'agent': 'claude', 'model': model, 'effort': effort}
    assert candidate['features'] == ['vision']
    decision = {'status': 'selected', 'selected': {'id': key, **candidate['launch']},
                'reason': 'Synthetic Claude 5.6 contract test.', 'quota': {'status': 'known'}}
    packet = json.loads(run(
        CREW, 'packet', '--title', 'Check Claude 5.6', '--role', 'worker',
        '--reports-to', 'user', '--manifest', 'orca', '--extra', 'front_key=test/claude56',
        '--work-ref', 'beads:synthetic', '--decision-json', json.dumps(decision),
    ))
    assert {field: packet['routing'][field] for field in ('agent', 'model', 'effort')} == candidate['launch']
    assert f'--model {model} --effort {effort}' in packet['launch_command']
    assert 'launch_warning' not in packet
