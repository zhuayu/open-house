"""Offline integrity and consistency checks only. Does not start either CLI."""
from pathlib import Path
import hashlib
import json
import re

root = Path(__file__).resolve().parents[1] / 'acceptance' / 'live-agents'
audit = json.loads((root / 'evidence.json').read_text())


def digest(value):
    if isinstance(value, str):
        value = value.encode('utf-8')
    return hashlib.sha256(value).hexdigest()


def verify(case):
    app, agent = case['app'], case['agent']
    first, second = case['versions']
    messages = case['messages']
    prompts = [m['content'] for m in messages if m['role'] == 'user']
    answers = [m for m in messages if m['role'] == 'assistant']
    assert len(prompts) == 2
    assert case['word'] in prompts[0] and case['word'] not in prompts[1]
    assert answers[-1]['content'].endswith(case['word'])
    assert case['exactWordOnly'] == (answers[-1]['content'].strip() == case['word'])
    assert len({m['id'] for m in messages}) == len(messages)
    assert [m['runId'] for m in answers] == [r['id'] for r in case['runs']]
    assert first['runIds'] + second['runIds'] == [r['id'] for r in case['runs']]
    assert all(r['agentId'] == agent and r['status'] == 'succeeded'
               and r['exitCode'] == 0 and r['eventCount'] > 0 for r in case['runs'])
    assert first['sessionHashPrefix'] and first['sessionHashPrefix'] == second['sessionHashPrefix']
    assert first['sha256'] != second['sha256']
    assert len({v['daemonPid'] for v in (first, second)} | {c['pid'] for c in case['checks']}) == 3
    assert second['daemonPid'] == case['checks'][0]['pid']
    assert len(case['checks']) == 2
    for n, version in enumerate((first, second), 1):
        check = case['checks'][n-1]
        assert check['n'] == n and all(check[k] for k in (
            'project', 'conversation', 'messages', 'session', 'file', 'preview', 'tabs'))
        expected = messages[:version['messages']]
        assert len(expected) == version['messages'] and expected[-1]['role'] == 'assistant'
        assert sum(m['role'] == 'user' for m in expected) == n
        fields = [(m['id'], m['role'], digest(m['content'])) for m in expected]
        assert digest(json.dumps(fields)) == version['messageDigest']
        assert version['file'] == f'{app}-{agent}-v{n}.html'
        raw = (root / version['file']).read_bytes()
        assert version['bytes'] == len(raw) and digest(raw) == version['sha256']
        html = raw.decode('utf-8')
        title = 'Amber Harbor' if n == 1 else 'Jade Harbor'
        assert re.search(r'<h1[^>]*>\s*' + title + r'\s*</h1>', html, re.I)
        assert re.search(r'<p[^>]*>\s*Blue Finch\s*</p>', html)
        assert re.search('navy|#000080' if n == 1 else 'green|#006400|#00875a', html, re.I)
        assert version['previewTitleVerified'] and case['word'] not in html
        if n == 2:
            assert 'Amber Harbor' not in html
    assert case['screenshot'] == f'{app}-{agent}.jpg'
    picture = (root / case['screenshot']).read_bytes()
    assert picture.startswith(b'\xff\xd8') and digest(picture) == case['screenshotSha256']
    print(f'✓ {app} / {agent} · {len(messages)} 条消息 · 两次恢复 · 两版 HTML · 截图')


assert len(audit['cases']) == 4
assert {(c['app'], c['agent']) for c in audit['cases']} == {
    (a, g) for a in ('original', 'house') for g in ('codex', 'claude')}
for key in ('project', 'conversation', 'word'):
    assert len({c[key] for c in audit['cases']}) == 4
for case in audit['cases']:
    verify(case)
assert {c['app'] for c in audit['failedFirstAttempt']} == {'original', 'house'}
for failed in audit['failedFirstAttempt']:
    assert not failed['file'] and any(r['toolErrors'] for r in failed['runs'])
print('✓ 两侧初次 Codex 写入失败均单独保留。仅检查本机文件，没有调用模型。')
