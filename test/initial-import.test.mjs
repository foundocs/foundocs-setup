import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, realpath, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { installLauncher } from '../src/launcher.mjs';
import metadata from '../package.json' with { type: 'json' };
import { openReview } from '../src/initial-import.mjs';

const projectId = randomUUID(), binding = { project_id: projectId };
const paths = ['docs/start.md', 'docs/guides/setup.md', 'docs/guides/run.md', 'docs/knowledge/learnings/stack.md'];
const draft = { projectId, created: '2026-12-08', items: paths.map(path => ({
  path, title: path, source: 'README.md', tldr: 'Project guide', bodyMarkdown: 'Reviewed Markdown ' + path,
})) };
const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
async function command(...args) {
  const { stdout } = await promisify(execFile)(process.execPath, [cli, 'initial-import', ...args]);
  return JSON.parse(stdout);
}
const state = url => fetch(url + 'state').then(r => r.json());
async function post(url, action, data, origin = new URL(url).origin) {
  return fetch(url + action, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(data) });
}
async function finished(url) {
  for (let i = 0; i < 150; i++) {
    const value = await state(url);
    if (value.phase === 'finished') return value.items;
    await delay(50);
  }
  assert.fail('Import did not finish');
}

test('directory exclusions survive chat approval, stale/foreign approvals fail and retries retain request identity', async t => {
  const writes = [];
  let failFirst = true;
  const { url, server } = await openReview({ draft, binding, writer: async () => ({
    async create(args) {
      writes.push(args);
      if (args.path === paths[3] && failFirst) { failFirst = false; throw new Error('lost acknowledgement'); }
      return args.path === paths[0] ? 'PATH_CONFLICT' : null;
    }, async close() {},
  }) });
  t.after(() => server.close());
  assert.equal((await post(url, 'approve', { revision: 1 }, 'https://other.example')).status, 403);
  assert.equal((await post(url, 'select', { revision: 1, path: 'docs/guides', selected: false })).status, 200);
  assert.equal((await post(url, 'approve', { revision: 1 })).status, 409);
  assert.equal((await post(url, 'approve', { revision: 2, exclude: ['docs'] })).status, 400);
  assert.deepEqual(writes, []);
  await command('approve', '--url', url);
  const rows = await finished(url);
  assert.deepEqual(rows.map(r => r.selected), [true, false, false, true]);
  assert.deepEqual(rows.map(r => r.outcome), ['skipped', 'pending', 'pending', 'failed']);
  assert.equal((await post(url, 'approve', { revision: 3 })).status, 409);
  await command('retry', '--url', url);
  assert.equal((await finished(url))[3].outcome, 'created');
  assert.deepEqual(writes.map(r => r.path), [paths[0], paths[3], paths[3]]);
  assert.deepEqual(writes[1], writes[2]);
  assert.equal(writes[1].bodyMarkdown, draft.items[3].bodyMarkdown);
});

test('review CLI uploads through the actual workspace bridge only after web approval', async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'initial-import-')));
  const root = join(base, 'project'), global = join(base, 'global');
  const workspace = randomUUID(), attempt = randomUUID(), writes = [];
  await mkdir(root); await mkdir(global);
  let remoteItems = [];
  let searches = 0;
  const endpoint = createServer(async (req, res) => {
    if (req.method !== 'POST') return res.writeHead(405).end();
    let body = ''; for await (const chunk of req) body += chunk;
    const { id, method, params } = JSON.parse(body);
    if (id === undefined) return res.writeHead(202).end();
    let result;
    if (method === 'initialize') result = { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } };
    else if (method === 'tools/list') result = { tools: [
      { name: 'create_doc', inputSchema: { type: 'object', properties: { scope: { type: 'string' }, tree: { const: 'unified' } } } },
      { name: 'search_docs', inputSchema: { type: 'object', properties: { scope: { type: 'string' }, view: { type: 'string' }, memoryStatus: { type: 'string' } } } },
    ] };
    else if (params.name === 'search_docs') {
      searches++;
      assert.deepEqual(params.arguments, { project_id: projectId, scope: 'project', view: 'preview', memoryStatus: 'all', limit: 1 });
      const content = { ok: true, data: { items: remoteItems, nextCursor: null } };
      result = { content: [{ type: 'text', text: JSON.stringify(content) }], structuredContent: content };
    }
    else {
      assert.equal(params.name, 'create_doc');
      assert.equal(req.headers.authorization, 'Bearer fixture');
      writes.push(params.arguments);
      const content = { ok: true, data: { projectId, path: params.arguments.path } };
      result = { content: [{ type: 'text', text: JSON.stringify(content) }], structuredContent: content };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }));
  });
  endpoint.listen(0,'127.0.0.1'); await once(endpoint,'listening');
  t.after(async () => { endpoint.close(); await rm(base, { recursive: true, force: true }); });
  const mcpUrl = 'http://127.0.0.1:' + endpoint.address().port + '/mcp';
  await writeFile(join(global, 'codex.json'), JSON.stringify({ workspaces: [{ id: workspace, attemptId: attempt, mcpUrl }] }));
  await writeFile(join(global, 'codex-' + workspace + '-' + attempt + '.json'), JSON.stringify({ projectId: null, workspaceId: workspace, value: 'fixture' }), { mode: 0o600 });
  await writeFile(join(root, 'foundocs.json'), JSON.stringify({ ...binding, workspace_id: workspace }));
  const offer = () => command('offer', '--client', 'codex', '--root', root, '--storage', base);
  await writeFile(join(root, 'AGENTS.md'), 'Foundocs managed policies');
  await mkdir(join(root, '.foundocs/skills/foundocs'), { recursive: true });
  await writeFile(join(root, '.foundocs/skills/foundocs/SKILL.md'), 'Installed skill');
  for (const client of ['grok-bot', 'generic']) {
    assert.deepEqual(await command('offer', '--client', client, '--root', root, '--storage', base), { offer: false });
  }
  await mkdir(join(root, 'src'));
  assert.deepEqual(await offer(), { offer: false });
  assert.equal(searches, 0);
  const source = join(root, 'src', 'app.js');
  await writeFile(source, 'export const app = true;');
  assert.deepEqual(await offer(), { offer: true, question: '문서 초기 동기화를 하시겠어요? 초기 동기화를 하면 이 프로젝트에 있는 문서 및 파악 할 수 있는 정보를 Foundocs에 업로드합니다.' });
  remoteItems = [{ path: 'docs/old.md', memoryStatus: 'archived' }];
  assert.deepEqual(await offer(), { offer: false });
  assert.equal(searches, 2);
  await promisify(execFile)('git', ['init', '--quiet', root]);
  await writeFile(join(root, '.gitignore'), 'src/\n');
  assert.deepEqual(await offer(), { offer: false });
  assert.equal(searches, 2);
  const launcher = await installLauncher(base);
  const args = [metadata.version, 'initial-import', 'review', '--client', 'codex', '--root', root];
  const child = process.platform === 'win32'
    ? spawn('powershell.exe', ['-NoProfile', '-File', launcher, ...args], { stdio: ['pipe','pipe','inherit'] })
    : spawn(launcher, args, { env: { PATH: '' }, stdio: ['pipe','pipe','inherit'] });
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout });
  const ready = Promise.race([once(lines,'line'), once(child,'exit').then(() => { throw new Error('Review closed'); })]);
  child.stdin.end(JSON.stringify(draft));
  const [line] = await ready;
  const url = JSON.parse(line).reviewUrl;
  assert.equal((await fetch(url)).status, 200);
  assert.equal((await state(url)).phase, 'review');
  assert.deepEqual(writes, []);
  const approved = await post(url, 'approve', { revision: 1, exclude: ['docs/guides'] });
  assert.equal(approved.status, 202);
  const items = await finished(url);
  assert.deepEqual(items.filter(i => i.outcome === 'created').map(i => i.path), [paths[0], paths[3]], JSON.stringify({items,writes}));
  assert.deepEqual(writes.map(w => [w.project_id,w.scope,w.tree,w.bodyMarkdown]), [0,3].map(i => [projectId,'project','unified',draft.items[i].bodyMarkdown]));
});

test('review rejects mismatched projects and ambiguous destinations', async () => {
  await assert.rejects(openReview({ draft, binding: { project_id: randomUUID() } }), /binding/);
  await assert.rejects(openReview({ draft: { ...draft, items: [draft.items[0], draft.items[0]] }, binding }), /duplicate/);
});
