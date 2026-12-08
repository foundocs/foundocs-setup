import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { dreamSessions } from '../src/dream-sessions.mjs';
import { WINDOW, safeText } from '../src/dream-transcripts.mjs';

const timestamp = ms => new Date(ms).toISOString();
const jsonl = data => data.map(x => JSON.stringify(x) + '\n').join('');
const codexMessage = (ms, role, text) => ({ type: 'response_item', timestamp: timestamp(ms), payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } });

async function fixture(t) {
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'dream-tests-')));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const root = join(tmp, 'project'), home = join(tmp, 'home'), projectId = randomUUID(), now = Date.now() + WINDOW + 10_000;
  const codexHome = join(home, '.codex'), claudeHome = join(home, '.claude'), storage = join(tmp, 'private');
  const claudeFolder = join(claudeHome, 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'));
  for (const p of [root, join(codexHome, 'sessions'), claudeFolder]) await mkdir(p, { recursive: true });
  await writeFile(join(root, 'foundocs.json'), JSON.stringify({ project_id: projectId }));
  const called = [];
  const analyze = async (source, msgs) => {
    called.push({ source, msgs });
    return { findings: msgs.filter(m => !m.text.startsWith('routine')).map(m => ({
      state: 'agreed', summary: m.text.slice(0, 80), evidence: [{ id: m.id, quote: m.text.slice(0, 40) }]
    })) };
  };
  const options = { now, home, storage, codexHome, claudeHome, analyze };
  const call = (action, args = {}, override = {}) => dreamSessions(action, root, { projectId, ...args }, { ...options, ...override });
  async function run(action = 'scan', args = {}, override = {}) {
    if (action !== 'scan') return call(action, args, override);
    let report = await call('scan', { host: 'codex', ...args }, override);
    while (report.nextBatchId) {
      const ref = { scanId: report.scanId, batchId: report.nextBatchId };
      const batch = await call('batch', ref, override);
      let result;
      try {
        result = await (override.analyze ?? analyze)(batch.source, batch.messages);
      } catch {
        report = await call('defer', { ...ref, reason: 'subagent_unavailable' }, override);
        continue;
      }
      try {
        report = await call('submit', { ...ref, findings: result.findings }, override);
      } catch (e) {
        if (e.message !== 'unverified_evidence') throw e;
        report = await call('defer', { ...ref, reason: 'unverified_model_output' }, override);
      }
    }
    return report;
  }
  async function codex(data, cwd = root) {
    const id = randomUUID(), file = join(codexHome, 'sessions', 'rollout-old-' + id + '.jsonl');
    await writeFile(file, jsonl([{ type: 'session_meta', payload: { id, cwd } }, ...data]));
    await utimes(file, new Date(now), new Date(now));
    return file;
  }
  async function claude(data) {
    const sessionId = randomUUID(), file = join(claudeFolder, sessionId + '.jsonl');
    await writeFile(file, jsonl(data.map(e => ({ type: 'user', cwd: root, sessionId, timestamp: timestamp(now), ...e }))));
    await utimes(file, new Date(now), new Date(now));
    return file;
  }
  return { tmp, root, now, run, call, called, codex, claude, projectId, storage, options };
}

test('message time includes an old session with a fresh turn, scopes nested bindings, ignores non-spoken content and other roots', async t => {
  const f = await fixture(t);
  const nested = join(f.root, 'checkout'), same = join(f.root, 'module'), other = join(f.tmp, 'other');
  for (const p of [nested, same, other]) await mkdir(p);
  await writeFile(join(nested, 'foundocs.json'), JSON.stringify({ project_id: randomUUID() }));
  await f.codex([codexMessage(f.now, 'user', 'other root')], other);
  await f.codex([codexMessage(f.now - WINDOW - 1, 'user', 'outside window'),
    codexMessage(f.now - WINDOW, 'user', 'include boundary'), codexMessage(f.now + 1, 'user', 'future'),
    codexMessage(f.now, 'developer', 'private instruction'), { type: 'turn_context', payload: { cwd: nested } },
    codexMessage(f.now, 'user', 'nested project'), { type: 'turn_context', payload: { cwd: same } },
    { type: 'response_item', payload: { type: 'function_call_output', output: 'secret tool output' } },
    codexMessage(f.now, 'user', 'Use blue. token? api_key=abcdefghijk'), codexMessage(f.now, 'assistant', 'Perhaps green')]);
  await f.claude([{ type: 'user', message: { role: 'user', content: 'Use blue again' } },
    { isSidechain: true, message: { role: 'user', content: 'private sidechain' } },
    { message: { role: 'user', content: [{ type: 'tool_result', content: 'hidden tool result' }] } }]);
  const r = await f.run();
  assert.deepEqual(r.coverage.failures, []);
  assert.equal(r.coverage.sessions, 2); assert.equal(r.coverage.analyzedMessages, 4);
  assert.deepEqual(f.called.flatMap(c => c.msgs.map(m => m.text)).sort(), ['include boundary', 'Use blue. token? api_key=[redacted]', 'Perhaps green', 'Use blue again'].sort());
  assert.equal(r.groups.flatMap(g => g.findings).find(i => i.summary === 'Perhaps green').state, 'open');
});

test('pending batches survive restart, ack replay is safe, later messages in a processed session remain eligible', async t => {
  const f = await fixture(t);
  const file = await f.codex([codexMessage(f.now - 2000, 'user', 'Adopt blue')]);
  const first = await f.run();
  const again = await f.run();
  assert.equal(f.called.length, 1);
  assert.deepEqual(first.groups, again.groups);
  await assert.rejects(f.run('ack', { scanId: first.scanId, groups: [first.groups[0].id] }), /stale_scan/);
  const ack = { scanId: again.scanId, groups: [again.groups[0].id] };
  await f.run('ack', ack); await f.run('ack', ack);
  await appendFile(file, jsonl([codexMessage(f.now, 'user', 'Withdraw blue')]));
  await utimes(file, new Date(f.now), new Date(f.now));
  const later = await f.run();
  assert.equal(later.groups.length, 1); assert.equal(later.groups[0].findings[0].summary, 'Withdraw blue');
  assert.deepEqual(f.called[1].msgs.map(m => m.text), ['Withdraw blue']);
});

test('stale evidence is excluded after 30 days even for a previously unacknowledged claim', async t => {
  const f = await fixture(t);
  await f.codex([codexMessage(f.now - WINDOW + 100, 'user', 'earlier proposal'), codexMessage(f.now - 1000, 'user', 'later proposal')]);
  const first = await f.run();
  assert.equal(first.groups[0].findings.length, 2);
  const later = await f.run('scan', {}, { now: f.now + 101 });
  assert.equal(later.groups.length, 1);
  assert.deepEqual(later.groups[0].findings.map(i => i.summary), ['later proposal']);
});

test('rejects provider citations unrelated to a spoken message, retries that batch, and keeps evidence scoped to its source batch', async t => {
  const f = await fixture(t);
  await f.codex([codexMessage(f.now, 'user', 'Use teal')]);
  await f.claude([{ message: { role: 'user', content: 'Use ochre' } }]);
  const broken = await f.run('scan', {}, { analyze: async (source, messages) => source === 'claude' ? f.options.analyze(source, messages) : ({ findings: [{ summary: 'Use red', state: 'agreed', evidence: [{ id: messages[0].id, quote: 'fabricated quote' }] }] }) });
  assert.equal(broken.coverage.failures[0].source, 'codex');
  assert.deepEqual(broken.groups.map(g => g.source), ['claude']);
  const fixed = await f.run();
  assert.deepEqual(fixed.coverage.failures, []);
  assert.equal(fixed.groups.length, 2);
  assert.deepEqual(f.called.map(c => [c.source, c.msgs[0].text]), [['claude', 'Use ochre'], ['codex', 'Use teal']]);
});

test('wrong or changed project binding blocks reads and ack, and symlinked transcripts are ignored', async t => {
  const f = await fixture(t);
  const file = await f.codex([codexMessage(f.now, 'user', 'One')]);
  await symlink(file, join(f.options.codexHome, 'sessions', 'rollout-copy-' + randomUUID() + '.jsonl'));
  await assert.rejects(f.run('scan', { projectId: randomUUID() }), /binding_changed/);
  const first = await f.run();
  assert.equal(first.groups.length, 1);
  assert.deepEqual(first.coverage.failures, []);
  await writeFile(join(f.root, 'foundocs.json'), JSON.stringify({ project_id: randomUUID() }));
  await assert.rejects(f.run('ack', { scanId: first.scanId, groups: [first.groups[0].id] }), /binding_changed/);
});

test('page through all cached findings; oversized messages are split and no-op batches advance', async t => {
  const f = await fixture(t);
  for (let n = 0; n < 12; n++) await f.codex([codexMessage(f.now, 'user', 'proposal ' + n)]);
  await f.codex([codexMessage(f.now, 'user', 'routine '.repeat(6000))]);
  const first = await f.run();
  assert.equal(first.groups.length, 10);
  assert.ok(first.next);
  const last = await f.run('page', { scanId: first.scanId, after: first.next });
  assert.equal(last.next, null);
  assert.equal(first.groups.length + last.groups.length, first.pendingGroups);
  const batchCount = f.called.length; const again = await f.run();
  assert.equal(f.called.length, batchCount);
  assert.equal(again.coverage.analyzedMessages, 0);
});

test('inspects another positively bound checkout, reports pre-binding messages, omits internal assistant messages, and rejects stale pending after re-binding', async t => {
  const f = await fixture(t);
  const second = join(f.tmp, 'worktree'), sub = join(second, 'app');
  await mkdir(sub, { recursive: true });
  const cutoff = f.now - 1000;
  await writeFile(join(second, 'foundocs.json'), JSON.stringify({ project_id: f.projectId, session_history_since: timestamp(cutoff) }));
  await f.codex([codexMessage(cutoff - 1, 'user', 'previous project'), codexMessage(cutoff, 'user', 'new project')], sub);
  const hidden = codexMessage(f.now, 'assistant', 'internal rationale'); hidden.payload.channel = 'analysis';
  const tool = codexMessage(f.now, 'assistant', 'tool argument'); tool.payload.recipient = 'functions.exec';
  await f.codex([hidden, tool, codexMessage(f.now, 'assistant', 'perhaps automate')]);
  const report = await f.run();
  assert.equal(report.coverage.preBindingMessages, 1);
  assert.deepEqual(f.called.flatMap(c => c.msgs.map(m => m.text)).sort(), ['new project', 'perhaps automate']);
  await writeFile(join(second, 'foundocs.json'), JSON.stringify({ project_id: randomUUID() }));
  const pending = await f.run('page', { scanId: report.scanId });
  assert.deepEqual(pending.groups.flatMap(g => g.findings.map(m => m.summary)), ['perhaps automate']);
});

for (const host of ['codex', 'claude']) test('native ' + host + ' handoff handles both transcript sources without model CLIs', async t => {
  const f = await fixture(t);
  const now = Date.now() + 10;
  await f.codex([codexMessage(now, 'user', 'Inspect mock logging')]);
  await f.claude([{ timestamp: timestamp(now), message: { role: 'user', content: 'Keep text small' } }]);
  const env = { PATH: '', HOME:f.options.home, FOUNDOCS_SETUP_HOME:f.storage, CODEX_HOME:f.options.codexHome, CLAUDE_CONFIG_DIR:f.options.claudeHome };
  function command(action, args = {}) {
    const child = execFile(process.execPath, ['src/cli.mjs', 'dream-sessions', action, '--root', f.root], { env, timeout: 15_000 }, () => {});
    child.stdin.end(JSON.stringify({projectId:f.projectId,...args}));
    return new Promise((resolve, reject) => {
      let out = '', err = ''; child.stdout.on('data', b => out += b); child.stderr.on('data', b => err += b);
      child.once('close', code => { try { if(code) throw Error(err); resolve(JSON.parse(out)); } catch(e) { reject(e); } });
    });
  }
  let report = await command('scan', { host });
  assert.equal(report.coverage.host, host);
  assert.equal(report.coverage.unprocessedMessages, 2);
  assert.doesNotMatch(JSON.stringify(report), /Keep text small|Inspect mock logging/);
  while (report.nextBatchId) {
    const ref = { scanId: report.scanId, batchId: report.nextBatchId };
    const batch = await command('batch', ref);
    assert.equal(batch.host, host);
    const m = batch.messages[0];
    const input = { ...ref, findings: [{ summary: m.text, state: 'agreed', evidence: [{ id: m.id, quote: m.text }] }] };
    report = await command('submit', input);
    assert.deepEqual(await command('submit', input), report);
  }
  assert.deepEqual(report.coverage.failures, []);
  assert.equal(report.coverage.analyzedMessages, 2);
  assert.deepEqual(report.groups.map(g => g.source).sort(), ['claude', 'codex']);
  const page = await command('page', {scanId:report.scanId});
  assert.equal(page.groups.length, 2);
  assert.equal((await command('ack',{scanId:report.scanId,groups:page.groups.map(g=>g.id)})).pendingGroups, 0);
});

test('first scan starts at last completed dream start and failed ranges remain eligible after later server runs', async t => {
  const f = await fixture(t);
  const start = f.now - 3_600_000;
  await f.codex([codexMessage(start - 1, 'user', 'before prior dream'), codexMessage(start, 'user', 'during prior dream'), codexMessage(start + 45_000, 'user', 'after prior dream')]);
  const broken = await f.run('scan', { initialSince: timestamp(start) }, { analyze: async () => { throw Error('offline'); } });
  assert.equal(broken.coverage.since, timestamp(start));
  assert.equal(broken.coverage.unprocessedMessages, 2);
  const recovered = await f.run('scan', { initialSince: timestamp(f.now - 500) });
  assert.deepEqual(f.called.flatMap(batch => batch.msgs.map(m => m.text)), ['during prior dream', 'after prior dream']);
  const page = await f.run('page', { scanId: recovered.scanId });
  assert.equal(page.coverage.since, timestamp(start));
  assert.equal(page.groups.length, 1);
});

test('server start and absent history both respect the rolling limit; malformed and future values never establish a baseline', async t => {
  for (const hasHistory of [true, false]) {
    const f = await fixture(t);
    const start = f.now - WINDOW;
    await f.codex([codexMessage(start - 1, 'user', 'expired'), codexMessage(start, 'user', 'eligible')]);
    for (const bad of [timestamp(f.now + 1), '2026-02-30T12:00:00Z', '2026-01-01', 'yesterday', null, 12]) {
      await assert.rejects(f.run('scan', { initialSince: bad }), /invalid_initial_since/);
    }
    assert.equal(f.called.length, 0);
    const r = await f.run('scan', hasHistory ? { initialSince: timestamp(start - WINDOW) } : {});
    assert.equal(r.coverage.since, timestamp(start));
    assert.deepEqual(f.called.flatMap(batch => batch.msgs.map(m => m.text)), ['eligible']);
    const later = await f.run('scan', {}, { now: f.now + 1 });
    assert.equal(later.coverage.since, timestamp(start + 1));
    assert.deepEqual(later.groups, []);
  }
});

test('redacts complete authorization credentials before model input or evidence storage', () => {
  assert.equal(safeText('Authorization: Bearer fixture-token'), 'Authorization: [redacted]');
  assert.equal(safeText('authorization=Basic Zml4dHVyZQ=='), 'authorization=[redacted]');
});

test('host handoff rejects changed source evidence before submission and leaves it eligible', async t => {
  const f = await fixture(t);
  const file = await f.codex([codexMessage(f.now, 'user', 'first wording')]);
  const scan = await f.call('scan', { host: 'codex' });
  const ref = { scanId: scan.scanId, batchId: scan.nextBatchId };
  const batch = await f.call('batch', ref);
  const m = batch.messages[0];
  await writeFile(file, '');
  await assert.rejects(f.call('submit', { ...ref, findings: [{ summary: m.text, state: 'open', evidence: [{ id: m.id, quote: m.text }] }] }), /batch_changed/);
  const deferred = await f.call('defer', { ...ref, reason: 'batch_changed' });
  assert.equal(deferred.coverage.analyzedMessages, 0);
  assert.equal(deferred.coverage.unprocessedMessages, 1);
});
