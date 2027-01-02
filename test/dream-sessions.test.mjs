import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises';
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

test('other hosts require explicit consent before scanning either source', async t => {
  const f = await fixture(t);
  for (const host of ['gemini', 'grok-bot', 'generic']) {
    for (const conversationConsent of [undefined, false, 'true']) {
      await assert.rejects(f.call('scan', { host, conversationConsent }), /consent_required/);
    }
  }
  await assert.rejects(f.call('scan', { host: 'unknown', conversationConsent: true }), /invalid_host/);
});

for (const host of ['codex', 'claude', 'gemini', 'grok-bot', 'generic']) test('native ' + host + ' handoff handles both transcript sources without model CLIs', async t => {
  const f = await fixture(t);
  const now = Date.now() + 10;
  await f.codex([codexMessage(now, 'user', 'Inspect mock logging')]);
  await f.codex([codexMessage(now, 'assistant', 'Consider a smaller buffer')]);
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
  const consent = ['codex', 'claude'].includes(host) ? {} : { conversationConsent: true };
  let report = await command('scan', { host, ...consent });
  assert.equal(report.coverage.host, host);
  assert.equal(report.coverage.unprocessedMessages, 3);
  assert.doesNotMatch(JSON.stringify(report), /Keep text small|Inspect mock logging|Consider a smaller buffer/);
  while (report.nextBatchId) {
    const ref = { scanId: report.scanId, batchId: report.nextBatchId };
    const batch = await command('batch', ref);
    assert.equal(batch.host, host);
    const findings = batch.messages.map(m => ({ summary: m.text, state: 'agreed', evidence: [{ id: m.id, quote: m.text }] }));
    if (batch.source === 'codex') {
      assert.deepEqual(batch.messages.map(m => m.segment), [1, 2]);
      const mixed = { ...findings[0], evidence: findings.flatMap(x => x.evidence) };
      await assert.rejects(command('submit', { ...ref, findings: [mixed] }), /Session review did not complete/);
    } else {
      assert.deepEqual(batch.messages.map(m => m.segment), [undefined]);
    }
    const input = { ...ref, findings };
    report = await command('submit', input);
    assert.deepEqual(await command('submit', input), report);
  }
  assert.deepEqual(report.coverage.failures, []);
  assert.equal(report.coverage.analyzedMessages, 3);
  assert.deepEqual(report.groups.map(g => g.source).sort(), ['claude', 'codex', 'codex']);
  assert.equal(report.groups.flatMap(g => g.findings).find(i => i.summary === 'Consider a smaller buffer').state, 'open');
  const page = await command('page', {scanId:report.scanId});
  assert.equal(page.groups.length, 3);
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

test('packs small sessions into bounded handoffs without losing individual evidence or ack receipts', async t => {
  const f = await fixture(t);
  // Synthetic messages with fixed lengths. These sizes need at least three
  // handoffs at 24,000 characters including the 300 per-message allowance.
  const sizes = [2, 34, 32, 21, 3, 8, 9, 2];
  for (const [n, size] of sizes.entries()) {
    await f.codex(Array.from({ length: size }, (_, i) => codexMessage(f.now, 'user', ('idea ' + n + '/' + i).padEnd(320, '.'))));
  }
  const report = await f.run();
  assert.equal(report.coverage.analyzedMessages, 111);
  assert.equal(report.coverage.unprocessedMessages, 0);
  assert.equal(f.called.length, 3);
  for (const { msgs } of f.called) {
    assert.ok(msgs.reduce((n, m) => n + m.text.length + 300, 0) <= 24_000);
    assert.equal(new Set(msgs.map(m => m.segment)).size, new Set(msgs.map(m => m.text.split('/')[0])).size);
    assert.ok(msgs.every(m => Number.isInteger(m.segment) && !m.session && !m.cwd && !m.path));
  }
  const groups = [...report.groups];
  let page = report;
  while (page.next) {
    page = await f.call('page', { scanId: report.scanId, after: page.next });
    groups.push(...page.groups);
  }
  assert.equal(groups.length, sizes.length);
  assert.equal(new Set(groups.map(g => g.session)).size, sizes.length);
  for (const g of groups) {
    const n = Number(g.findings[0].summary.split('/')[0].slice(5));
    assert.equal(g.findings.length, sizes[n]);
    assert.ok(g.findings.every((item, i) => item.summary.startsWith('idea ' + n + '/' + i + '.') &&
      item.evidence[0].session === g.session && item.evidence[0].line === i + 2));
  }
  await f.call('ack', { scanId: report.scanId, groups: [groups[0].id] });
  const again = await f.run();
  assert.equal(again.pendingGroups, 7);
  assert.equal(again.coverage.reusedMessages, 111);
  assert.equal(f.called.length, 3);
});

test('mixed citations cannot promote a separate assistant idea, and a no-finding session advances on its own', async t => {
  const f = await fixture(t);
  await f.codex([codexMessage(f.now, 'user', 'Confirm blue')]);
  await f.codex([codexMessage(f.now, 'assistant', 'Maybe green')]);
  await f.codex([codexMessage(f.now, 'user', 'routine ok')]);
  const scan = await f.call('scan', { host: 'codex' });
  const ref = { scanId: scan.scanId, batchId: scan.nextBatchId };
  const { messages } = await f.call('batch', ref);
  assert.equal(messages.length, 3);
  const { findings } = await f.options.analyze('codex', messages);
  const mixed = { ...findings[1], evidence: findings.flatMap(x => x.evidence) };
  await assert.rejects(f.call('submit', { ...ref, findings: [findings[0], mixed] }), /unverified_evidence/);
  assert.equal((await f.call('page', { scanId: scan.scanId })).coverage.unprocessedMessages, 3);
  const report = await f.call('submit', { ...ref, findings });
  assert.deepEqual(await f.call('submit', { ...ref, findings }), report);
  assert.equal(report.pendingGroups, 2);
  assert.equal(report.groups.flatMap(g => g.findings).find(x => x.summary === 'Maybe green').state, 'open');
  const again = await f.run();
  assert.equal(again.coverage.reusedMessages, 3);
  assert.equal(again.coverage.analyzedMessages, 0);
});

test('changed input invalidates the whole handoff and defer keeps every affected session retryable', async t => {
  const f = await fixture(t);
  await f.codex([codexMessage(f.now, 'user', 'Keep original decision')]);
  const file = await f.codex([codexMessage(f.now, 'user', 'Changed')]);
  const scan = await f.call('scan', { host: 'codex' });
  const ref = { scanId: scan.scanId, batchId: scan.nextBatchId };
  const { messages } = await f.call('batch', ref);
  assert.equal(messages.length, 2);
  await writeFile(file, '');
  await assert.rejects(f.call('submit', { ...ref, findings: [] }), /batch_changed/);
  const result = await f.call('defer', { ...ref, reason: 'batch_changed' });
  assert.equal(result.coverage.unprocessedMessages, 2);
  assert.equal(new Set(result.coverage.failures.map(x => x.session)).size, 2);
  assert.equal((await f.run()).coverage.analyzedMessages, 1);
});

test('packing respects the 60-finding budget even when messages fit by length alone', async t => {
  const f = await fixture(t);
  for (const size of [40, 21]) await f.codex(Array.from({ length: size }, () => codexMessage(f.now, 'user', 'x')));
  assert.equal((await f.run()).coverage.analyzedMessages, 61);
  assert.equal(f.called.length, 2);
});

test('in-flight single-session journals from before packing still verify and submit', async t => {
  const f = await fixture(t);
  await f.codex([codexMessage(f.now, 'user', 'Keep blue')]);
  const scan = await f.call('scan', { host: 'codex' });
  const ref = { scanId: scan.scanId, batchId: scan.nextBatchId };
  const journal = join(f.storage, 'dream-sessions', f.projectId, 'review.json');
  const raw = await readFile(journal, 'utf8');
  assert.doesNotMatch(raw, /Keep blue/);
  const state = JSON.parse(raw);
  state.batches[ref.batchId] = state.batches[ref.batchId].parts[0];
  delete state.batches[ref.batchId].attributionHash;
  await writeFile(journal, JSON.stringify(state));
  const { messages } = await f.call('batch', ref);
  assert.equal(messages[0].segment, undefined);
  const { findings } = await f.options.analyze('codex', messages);
  assert.equal((await f.call('submit', { ...ref, findings })).pendingGroups, 1);
});

test('only combines session chunks within the exact existing character allowance', async t => {
  for (const over of [0, 1]) {
    const f = await fixture(t);
    for (const size of [11_700, 11_700 + over]) await f.codex([codexMessage(f.now, 'user', 'x'.repeat(size))]);
    assert.equal((await f.run()).coverage.analyzedMessages, 2);
    assert.equal(f.called.length, 1 + over);
  }
});

test('a single busy session can report one finding per message within the review limit', async t => {
  const f = await fixture(t);
  await f.codex(Array.from({ length: 61 }, (_, i) => codexMessage(f.now, 'user', 'Plan ' + i)));
  const report = await f.run();
  assert.deepEqual(f.called.map(c => c.msgs.length), [60, 1]);
  assert.equal(report.coverage.analyzedMessages, 61);
  assert.equal(report.coverage.unprocessedMessages, 0);
  assert.equal(report.groups.flatMap(g => g.findings).length, 61);
});

test('a packed submission fails atomically when identical words change speaker or bound directory', async t => {
  for (const change of ['speaker', 'directory']) {
    const f = await fixture(t);
    await f.codex([codexMessage(f.now, 'user', 'Confirm red')]);
    const file = await f.codex([codexMessage(f.now, 'assistant', 'Try yellow')]);
    const scan = await f.call('scan', { host: 'codex' });
    const ref = { scanId: scan.scanId, batchId: scan.nextBatchId };
    const { messages } = await f.call('batch', ref);
    assert.equal(messages.length, 2);
    const { findings } = await f.options.analyze('codex', messages);
    const meta = JSON.parse((await readFile(file, 'utf8')).split('\n', 1)[0]);
    if (change === 'directory') {
      meta.payload.cwd = join(f.root, 'other');
      await mkdir(meta.payload.cwd);
    }
    await writeFile(file, jsonl([meta, codexMessage(f.now, change === 'speaker' ? 'user' : 'assistant', 'Try yellow')]));
    await utimes(file, new Date(f.now), new Date(f.now));
    await assert.rejects(f.call('submit', { ...ref, findings }), /batch_changed/);
    const report = await f.call('page', { scanId: ref.scanId });
    assert.equal(report.coverage.analyzedMessages, 0);
    assert.equal(report.coverage.unprocessedMessages, 2);
    assert.equal(report.pendingGroups, 0);
    assert.equal((await f.run()).coverage.analyzedMessages, 2);
  }
});

test('user exclusions survive replay on an older journal and stay eligible next scan', async t => {
  const f = await fixture(t);
  for (const text of ['First', 'Second']) await f.codex([codexMessage(f.now, 'user', text)]);
  const scan = await f.call('scan', { host: 'codex' });
  assert.deepEqual(scan.coverage.exclusions, []);
  const journal = join(f.storage, 'dream-sessions', f.projectId, 'review.json');
  const state = JSON.parse(await readFile(journal, 'utf8'));
  delete state.coverage.exclusions;
  await writeFile(journal, JSON.stringify(state));

  const input = { scanId: scan.scanId, batchId: scan.nextBatchId, reason: 'user_excluded' };
  const report = await f.call('defer', input);
  assert.deepEqual(report.coverage.failures, []);
  assert.equal(report.coverage.exclusionCount, 2);
  assert.deepEqual(report.coverage.exclusions, state.batches[input.batchId].parts.map(({ source, session }) =>
    ({ source, session, reason: 'user_excluded' })));
  assert.equal(report.coverage.unprocessedMessages, 2);
  assert.equal(report.coverage.analyzedMessages, 0);
  assert.equal(report.nextBatchId, null);
  assert.deepEqual(await f.call('defer', input), report);
  assert.deepEqual(await f.call('page', { scanId: scan.scanId }), report);
  const next = await f.run();
  assert.equal(next.coverage.analyzedMessages, 2);
  assert.equal(next.coverage.exclusionCount, 0);
});
