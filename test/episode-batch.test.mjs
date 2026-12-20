import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { install, UUID } from '../src/setup.mjs';
import { runToolCli } from '../src/project-tools.mjs';

const projectId = randomUUID(), workspaceId = randomUUID();
const failure = { id: 'active', code: 'EPISODE_NOT_ARCHIVED', message: 'Archive first.' };
const tools = ['archive_episodes', 'restore_episodes', 'delete_episodes', 'search_episodes'];

async function fixture(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'foundocs-batch-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'project'), storageDir = join(base, 'private');
  await mkdir(root);
  await install(root, {
    version: 1, client: 'codex', projectId, workspaceId, attemptId: randomUUID(), code: 'private_episode_test_code',
    exchangeUrl: 'https://example.test/exchange', mcpUrl: 'https://example.test/mcp',
  }, {
    storageDir, probeClient: async () => ({}), diagnose: async () => ({}),
    fetch: async () => Response.json({ value: 'private_episode_test_key', projectId, workspaceId }),
  });

  const calls = [];
  const transport = t.mock.method(globalThis, 'fetch', async (_, init) => {
    if (init.method !== 'POST') return new Response(null, { status: 405 });
    const { id, method, params } = JSON.parse(init.body);
    if (method.startsWith('notifications/')) return new Response(null, { status: 202 });
    let result;
    if (method === 'initialize') {
      result = { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'batch', version: '1' } };
    } else if (method === 'tools/list') {
      result = { tools: tools.map(name => ({ name, inputSchema: { type: 'object' } })) };
    } else {
      const { name, arguments: args } = params;
      calls.push({ name, args });
      const batch = { succeeded: [], failed: [] };
      for (const target of args.episodeIds ?? []) {
        if (target === failure.id) batch.failed.push(failure);
        else batch.succeeded.push(name === 'delete_episodes' ? { id: target } : { id: target, changed: false });
      }
      const structuredContent = name === 'restore_episodes' ? batch : { ok: true, data: batch };
      result = { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
    }
    return Response.json({ jsonrpc: '2.0', id, result });
  });

  async function run(action, flags, input = '') {
    const stdin = Object.getOwnPropertyDescriptor(process, 'stdin');
    const previous = process.exitCode;
    let stdout = '', stderr = '';
    const out = t.mock.method(process.stdout, 'write', chunk => { stdout += chunk; return true; });
    const err = t.mock.method(process.stderr, 'write', chunk => { stderr += chunk; return true; });
    try {
      Object.defineProperty(process, 'stdin', { configurable: true, value: Readable.from([Buffer.from(input)]) });
      process.exitCode = 0;
      const args = ['--root', root, '--client', 'codex', ...flags];
      if (action === 'call') await runToolCli('call', args, storageDir);
      else await runToolCli('episode', [action, ...args], storageDir);
      return { code: process.exitCode, output: stdout && JSON.parse(stdout), stderr };
    } finally {
      out.mock.restore();
      err.mock.restore();
      Object.defineProperty(process, 'stdin', stdin);
      process.exitCode = previous;
    }
  }
  return { run, calls, transport };
}

test('episode batches reject invalid targets and unconfirmed deletion before connecting', async t => {
  const { run, transport } = await fixture(t);
  const refused = await run('delete', ['--id', 'a'], '{"episodeIds":["a","b"],"yes":true}');
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /2 episode.*--yes/);
  const ids = Array.from({ length: 100 }, (_, i) => String(i));
  for (const action of ['archive', 'restore', 'delete']) {
    const flags = action === 'delete' ? ['--yes'] : [];
    for (const extra of [[], ['--id', 'extra', '--json', JSON.stringify({ episodeIds: ids })]]) {
      const result = await run(action, [...flags, ...extra]);
      assert.equal(result.code, 1);
      assert.match(result.stderr, /1 to 100/);
    }
  }
  for (const input of ['bad json', '{"episodeIds":"a"}', '{"episodeIds":[1]}', '{"requestId":"invalid"}']) {
    assert.equal((await run('archive', ['--id', 'a'], input)).code, 1);
  }
  assert.equal(transport.mock.callCount(), 0);
});

test('episode batches use the installed project, merge IDs and preserve request IDs', async t => {
  const { run, calls } = await fixture(t);
  const requestId = randomUUID();
  for (const action of ['archive', 'restore', 'delete']) {
    const flags = action === 'delete' ? ['--yes'] : [];
    const name = action + '_episodes';
    const success = id => action === 'delete' ? { id } : { id, changed: false };
    const single = await run(action, [...flags, '--id', 'a']);
    assert.deepEqual(single, { code: 0, output: { succeeded: [success('a')], failed: [] }, stderr: '' });
    const generated = calls.at(-1).args.requestId;
    assert.match(generated, UUID);
    assert.deepEqual(calls.at(-1), { name, args: { project_id: projectId, episodeIds: ['a'], requestId: generated } });

    const input = JSON.stringify({ episodeIds: ['b', 'c', 'c'], requestId });
    const batch = await run(action, [...flags, '--id', 'a', '--id', 'b', '--id', 'a', '--json', input]);
    assert.deepEqual(batch, { code: 0, output: { succeeded: ['a', 'b', 'c'].map(success), failed: [] }, stderr: '' });
    assert.deepEqual(calls.at(-1), { name, args: { project_id: projectId, episodeIds: ['a', 'b', 'c'], requestId } });
  }
  const ids = Array.from({ length: 100 }, (_, i) => String(i));
  const full = await run('archive', ['--id', '0'], JSON.stringify({ episodeIds: ids, requestId }));
  assert.equal(full.output.succeeded.length, 100);
  assert.deepEqual(calls.at(-1).args, { project_id: projectId, episodeIds: ids, requestId });
  const partial = await run('delete', ['--yes', '--json', '{"episodeIds":["a","active"]}']);
  assert.deepEqual(partial, { code: 1, output: { succeeded: [{ id: 'a' }], failed: [failure] }, stderr: '' });

  const before = calls.length;
  const mismatch = JSON.stringify({ project_id: workspaceId, episodeIds: ['a'] });
  assert.equal((await run('delete', ['--yes', '--json', mismatch])).code, 1);
  assert.equal(calls.length, before);

  const search = { project_id: projectId, archived: 'only' };
  assert.equal((await run('call', ['--name', 'search_episodes', '--json', JSON.stringify(search)])).code, 0);
  assert.deepEqual(calls.at(-1), { name: 'search_episodes', args: search });
});
