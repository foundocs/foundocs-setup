import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, realpath, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { install, loadInstallation } from '../src/setup.mjs';
import { openToolSession } from '../src/bridge.mjs';
import { projectTools } from '../src/project-tools.mjs';

const key = 'sd_private_bridge_error_test_key';
const privateValue = 'private_response_sentinel';
const outputSchema = { type: 'object', properties: { ok: { type: 'boolean' }, data: { type: 'object', properties: { count: { type: 'number' } }, required: ['count'], additionalProperties: false } }, required: ['ok', 'data'], additionalProperties: false };

async function bridge(t, options = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'foundocs-bridge-errors-')));
  const root = join(base, 'project'), storageDir = join(base, 'private');
  await mkdir(root);
  const projectId = randomUUID(), workspaceId = randomUUID();
  const tool = { name: 'get_doc', inputSchema: { type: 'object', properties: { project_id: { type: 'string' } }, required: ['project_id'] }, outputSchema: options.schema ?? outputSchema };
  const calls = [], requests = [];
  const server = createServer(async (request, response) => {
    assert.equal(request.headers.authorization, `Bearer ${key}`);
    if (request.method !== 'POST') { requests.push(request.method); response.writeHead(405).end(); return; }
    let text = ''; for await (const chunk of request) text += chunk;
    const rpc = JSON.parse(text);
    requests.push(rpc.method);
    if (rpc.method.startsWith('notifications/')) { response.writeHead(202).end(); return; }
    let result;
    if (rpc.method === 'initialize') result = { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'error-fixture', version: '1' }, instructions: 'remote-only-instructions' };
    if (rpc.method === 'tools/list') {
      const pages = options.pages ?? [[tool]];
      const page = Number(rpc.params?.cursor ?? 0);
      result = { tools: pages[page], ...(page + 1 < pages.length ? { nextCursor: String(page + 1) } : {}) };
    }
    if (rpc.method === 'tools/call') {
      calls.push(rpc.params);
      if (options.status) { response.writeHead(options.status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: `${key} ${privateValue}` })); return; }
      result = options.result ?? { content: [{ type: 'text', text: privateValue }], structuredContent: { ok: true, data: { count: 1, unexpected: `${key} ${privateValue}` } } };
    }
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const mcpUrl = `http://127.0.0.1:${server.address().port}/mcp`;
  let client;
  t.after(async () => { await client?.close(); if (server.listening) await new Promise(resolve => server.close(resolve)); await rm(base, { recursive: true, force: true }); });
  await install(root, { version: 1, client: 'codex', projectId, workspaceId, attemptId: randomUUID(), code: 'one_time_bridge_error_code', exchangeUrl: 'https://api.example.test/exchange', mcpUrl }, {
    storageDir, probeClient: async () => ({ client: 'codex', version: 'fixture', helper: 'supported' }),
    fetch: async () => Response.json({ value: key, projectId, workspaceId, key: { id: randomUUID() } }),
    diagnose: async () => ({ status: 'diagnostic_passed', hostVerification: 'required' }),
  });
  requests.length = 0; // Measure host startup separately from installation.
  const cli = new URL('../src/cli.mjs', import.meta.url).pathname;
  let args = [cli, 'mcp', '--project-id', projectId];
  if (options.standalone) {
    const { manifest } = await loadInstallation(root, { storageDir });
    args = [new URL('../src/bridge.mjs', import.meta.url).pathname, manifest.credentialPath, projectId, workspaceId, mcpUrl];
  } else if (options.global) {
    const dir = join(storageDir, 'global'), attemptId = randomUUID();
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'codex.json'), JSON.stringify({ workspaces: [{ id: workspaceId, attemptId, mcpUrl }] }));
    await writeFile(join(dir, `codex-${workspaceId}-${attemptId}.json`), JSON.stringify({ projectId: null, workspaceId, value: key }), { mode: 0o600 });
    await writeFile(join(root, 'foundocs.json'), JSON.stringify({ project_id: projectId, workspace_id: workspaceId }));
    args = [cli, 'mcp-global', '--client', 'codex', '--workspace', workspaceId];
  }
  let stderr = '';
  const registry = join(base, 'registry.mjs'), checks = join(base, 'checks');
  await writeFile(registry, `
    import { appendFileSync } from 'node:fs';
    const original = globalThis.fetch;
    globalThis.fetch = (url, init) => {
      if (String(url) !== 'https://registry.npmjs.org/foundocs/latest') return original(url, init);
      appendFileSync(${JSON.stringify(checks)}, '1');
      if (${JSON.stringify(options.registryFails === true)}) throw new Error('offline');
      return Response.json({ name: 'foundocs', version: ${JSON.stringify(options.latest ?? '0.0.0')} });
    };
  `);
  async function connect() {
    await client?.close();
    client = new Client({ name: 'bridge-error-test', version: '1' });
    // These fixtures assert exact MCP requests without a live agent session.
    const env = { ...process.env, FOUNDOCS_SETUP_HOME: storageDir, NODE_OPTIONS: `--import=${registry}` };
    for (const id of ['CODEX_THREAD_ID', 'CLAUDE_CODE_SESSION_ID', 'GROK_SESSION_ID']) delete env[id];
    const transport = new StdioClientTransport({ command: process.execPath, args, cwd: root, env, stderr: 'pipe' });
    transport.stderr?.on('data', chunk => { stderr += chunk; });
    await client.connect(transport);
    if (!options.skipDiscovery) await client.listTools();
  }
  await connect();
  const call = (name = 'get_doc', args = {}) => {
    const params = { name, arguments: { project_id: projectId, ...args } };
    return options.raw ? client.request({ method: 'tools/call', params }) : client.callTool(params);
  };
  return { client, connect, call, calls, requests, projectId, server, checks, root, storageDir, get stderr() { return stderr; } };
}

test('managed stdio initializes locally and defers the remote handshake to a valid cached call', async t => {
  const f = await bridge(t, { skipDiscovery: true, raw: true, pages: [[scopeTool('get_doc')]], result: { content: [] } });
  const instructions = f.client.getInstructions();
  assert.match(instructions, /self-contained.*information only.*Skip rules, overview and updates.*foundocs skill.*server policies.*AGENTS\.md.*foundocs\.json.*Never fall back.*project_id/);
  assert.doesNotMatch(instructions, /remote-only/);
  assert.deepEqual(f.requests, []);
  await assert.rejects(f.call('get_doc', { project_id: 'missing' }), /project_id/);
  await assert.rejects(f.call('episode_checkpoint'), /retired/);
  await assert.rejects(f.call('check_session_update', { sessionId: 'invalid' }), /UUID/);
  assert.deepEqual(f.requests, []);
  await assert.rejects(readFile(f.checks), { code: 'ENOENT' });
  await f.call();
  assert.deepEqual(f.requests.filter(m => m === 'initialize' || m.startsWith('tools/')), ['initialize', 'tools/list', 'tools/call']);
  assert.deepEqual(f.calls, [{ name: 'get_doc', arguments: { project_id: f.projectId, scope: 'all' } }]);
});

const oldPrompt = 'Consult before carrying out requested project work.';
for (const global of [false, true]) test(`${global ? 'global' : 'project'} discovery compacts only known binding and rules text`, async t => {
  const reminder = global ? 'Read project_id from the exact project configuration file indicated by AGENTS.md (new installations use foundocs.json) and pass it explicitly; the account API key only authorizes workspaces within its scope. If that exact config file is missing or invalid, stop and ask for correction; never use another config file. ' : '';
  const compact = global ? 'Pass project_id from the exact AGENTS.md config (normally foundocs.json). Missing or invalid? Stop and ask, never substitute. Key scope applies. ' : '';
  const rules = { ...scopeTool('get_rules_index'), description: reminder + oldPrompt + ' Keep this guidance.' };
  const custom = { ...scopeTool('custom_tool'), description: oldPrompt };
  const doc = { ...scopeTool('get_doc'), description: 'Read. ' + reminder + 'Keep scope.' };
  const options = { global, skipDiscovery: true, pages: [[rules, custom, doc]] };
  const f = await bridge(t, options);
  if (global) assert.equal(f.client.getInstructions(), undefined);
  assert.deepEqual(f.requests, []);
  const list = async () => (await f.client.listTools(undefined, { cacheMode: 'refresh' })).tools.slice(0, -1);
  assert.deepEqual(await list(), [
    { ...rules, description: compact + 'Check relevant rules before changes or review. Skip for information-only requests unless asked. Keep this guidance.' },
    custom,
    { ...doc, description: 'Read. ' + compact + 'Keep scope.' },
  ]);
  assert.equal(f.requests.filter(m => m === 'initialize').length, 1);
  assert.deepEqual(f.calls, []);
  options.pages = [[{ ...rules, description: 'Custom guidance.' }]];
  assert.deepEqual(await list(), options.pages[0]);
});

test('standalone stdio retains the original handshake, instructions and tool descriptions', async t => {
  const rules = { ...scopeTool('get_rules_index'), description: oldPrompt };
  const f = await bridge(t, { standalone: true, skipDiscovery: true, pages: [[rules]] });
  assert.equal(f.client.getInstructions(), 'remote-only-instructions');
  assert.ok(f.requests.includes('initialize'));
  assert.deepEqual((await f.client.listTools()).tools, [rules]);
});

for (const scenario of ['extra field', 'missing structured content', 'invalid output schema']) test(`stdio bridge identifies ${scenario} as output validation failure without exposing response data`, async t => {
  const options = scenario === 'missing structured content' ? { result: { content: [{ type: 'text', text: `${key} ${privateValue}` }] } }
    : scenario === 'invalid output schema' ? { raw: true, schema: { type: 'object', properties: { count: { type: 'invalid-schema-type' } } } } : {};
  const f = await bridge(t, options);
  await assert.rejects(f.call(), error => {
    assert.equal(error.data.code, 'OUTPUT_VALIDATION_ERROR');
    assert.equal(error.data.tool, 'get_doc');
    assert.equal(error.data.retryable, false);
    assert.match(error.message, /output schema/);
    assert.match(error.message, /same requestId and input/);
    assert.doesNotMatch(JSON.stringify(error) + error.message + f.stderr, new RegExp(`${key}|${privateValue}|invalid-schema-type`));
    return true;
  });
});

for (const [status, code, retryable] of [[401, 'UNAUTHENTICATED', false], [403, 'FORBIDDEN', false], [429, 'RATE_LIMITED', true], [503, 'REMOTE_HTTP_ERROR', true]]) test(`stdio bridge distinguishes HTTP ${status} from schema failures`, async t => {
  const f = await bridge(t, { status });
  await assert.rejects(f.call(), error => {
    assert.equal(error.data.code, code);
    assert.equal(error.data.httpStatus, status);
    assert.equal(error.data.retryable, retryable);
    assert.doesNotMatch(error.message, /project-pinned CLI/);
    assert.doesNotMatch(JSON.stringify(error) + error.message + f.stderr, new RegExp(`${key}|${privateValue}`));
    return true;
  });
});

async function mockToolSession(t, onCall, tools = [], managedStdio = false) {
  const base = await mkdtemp(join(tmpdir(), 'foundocs-session-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const credentialPath = join(base, 'private.json');
  const projectId = randomUUID(), workspaceId = randomUUID();
  await writeFile(credentialPath, JSON.stringify({ projectId, workspaceId, value: key }), { mode: 0o600 });
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    if (init.method !== 'POST') return new Response(null, { status: 405 });
    const { id, method } = JSON.parse(init.body);
    if (method.startsWith('notifications/')) return new Response(null, { status: 202 });
    const result = method === 'tools/call' ? onCall(credentialPath)
      : method === 'initialize'
      ? { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
      : { tools };
    return Response.json({ jsonrpc: '2.0', id, result });
  });
  const session = await openToolSession({ credentialPath, projectId, workspaceId, mcpUrl: 'https://example.test/mcp', managedStdio });
  t.after(session.close);
  return { session, projectId, base };
}

test('FOU-450: a closed remote connection returns safe recovery advice without retrying the write', async t => {
  let writes = 0;
  const { session, projectId, base } = await mockToolSession(t, credentialPath => {
    writes++;
    throw new TypeError('fetch failed', { cause: new Error(`${credentialPath} ${key} ${privateValue}`) });
  });
  await session.listTools();
  await assert.rejects(session.callTool({ name: 'update_doc', arguments: { project_id: projectId, requestId: randomUUID() } }), error => {
    assert.equal(error.data.code, 'CONNECTION_ERROR');
    assert.match(error.message, /Reconnect MCP.*project-pinned CLI.*same requestId and input/);
    for (const value of [base, key, privateValue]) assert.ok(!(error.message + JSON.stringify(error)).includes(value));
    return true;
  });
  assert.equal(writes, 1);
});

test('stdio bridge identifies a failed connection without claiming authentication failed', async t => {
  const f = await bridge(t);
  await new Promise(resolve => f.server.close(resolve));
  await assert.rejects(f.call(), error => {
    assert.equal(error.data.code, 'CONNECTION_ERROR');
    assert.equal(error.data.retryable, true);
    assert.doesNotMatch(error.message, /Authentication failed/);
    return true;
  });
});

test('stdio bridge preserves structured server output validation errors', async t => {
  const structuredContent = { ok: false, error: { code: 'OUTPUT_VALIDATION_ERROR', message: 'Tool response contract mismatch', retryable: false, details: { tool: 'get_doc', issues: [{ path: 'data.relations.0', code: 'unrecognized_keys' }] } } };
  const f = await bridge(t, { result: { isError: true, content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent } });
  const reply = await f.call();
  assert.equal(reply.isError, true);
  assert.deepEqual(reply.structuredContent, structuredContent);
});

function scopeTool(name, scopes = ['project', 'shared', 'all']) {
  return { name, inputSchema: { type: 'object', properties: {
    project_id: { type: 'string' }, ...(scopes ? { scope: { type: 'string', enum: scopes } } : {}),
  }, required: ['project_id'] } };
}

test('stdio bridge defaults only supported reads to all, through paged discovery and continuations', async t => {
  const names = ['get_project_context', 'search_docs', 'explore_docs', 'get_doc', 'get_docs'];
  const readTools = names.map(name => scopeTool(name));
  const pages = [[scopeTool('create_doc'), scopeTool('unrecognized_read')], readTools];
  const f = await bridge(t, { pages, result: { content: [] } });
  const inventory = (await f.client.listTools()).tools;
  assert.equal(inventory.at(-1).name, 'check_session_update');
  assert.deepEqual(inventory.slice(0, -1), pages.flat());
  for (const name of names) {
    await f.call(name);
    assert.deepEqual(f.calls.at(-1), { name, arguments: { project_id: f.projectId, scope: 'all' } });
  }
  const readId = randomUUID();
  await f.call('search_docs', { cursor: 'opaque', query: 'matching', readId });
  assert.deepEqual(f.calls.at(-1).arguments, { project_id: f.projectId, cursor: 'opaque', query: 'matching', readId, scope: 'all' });
  for (const scope of ['project', 'shared', 'all']) {
    await f.call('get_docs', { scope });
    assert.equal(f.calls.at(-1).arguments.scope, scope);
  }
  for (const name of ['create_doc', 'mutate_shared_content', 'unrecognized_read']) {
    await f.call(name);
    assert.deepEqual(f.calls.at(-1), { name, arguments: { project_id: f.projectId } });
  }
});

test('stdio bridge checks the server even for a cached host and refreshes capability on rediscovery', async t => {
  const options = { pages: [[scopeTool('get_doc')]], raw: true, skipDiscovery: true, result: { content: [] } };
  const f = await bridge(t, options);
  await f.call();
  assert.equal(f.calls.at(-1).arguments.scope, 'all');

  options.pages = [[scopeTool('get_doc', null), scopeTool('search_docs', ['project', 'shared'])]];
  await f.client.listTools(undefined, { cacheMode: 'refresh' });
  await f.call();
  await f.call('search_docs', { cursor: 'old-project-cursor' });
  assert.deepEqual(f.calls.slice(-2).map(call => call.arguments), [
    { project_id: f.projectId }, { project_id: f.projectId, cursor: 'old-project-cursor' },
  ]);
});

test('rules use direct references only when advertised, keeping the bound project, cursors and explicit scope', async t => {
  const name = 'get_rules_index';
  const options = { pages: [[scopeTool(name, ['project', 'references'])]], result: { content: [] } };
  const f = await bridge(t, options);
  const project_id = f.projectId;
  await f.call(name);
  await f.call(name, { directory: '.', cursor: 'root-page' });
  await f.call(name, { scope: 'project', directory: 'ui' });
  options.pages = [[scopeTool(name, null)]];
  await f.client.listTools(undefined, { cacheMode: 'refresh' });
  await f.call(name);
  assert.deepEqual(f.calls.map(call => call.arguments), [
    { project_id, scope: 'references' },
    { project_id, scope: 'references', directory: '.', cursor: 'root-page' },
    { project_id, scope: 'project', directory: 'ui' },
    { project_id },
  ]);
});

test('stdio bridge negotiates the unified tree per tool and retains explicit arguments', async t => {
  const tree = { const: 'unified' };
  const branch = { type: 'object', properties: { tree } };
  const tool = (name, schema) => ({ name, inputSchema: { type: 'object', ...schema } });
  const read = scopeTool('get_doc');
  read.inputSchema.properties.tree = { enum: ['legacy', 'unified'] };
  const options = { raw: true, skipDiscovery: true, result: { content: [] }, pages: [
    [read, tool('move_docs', branch), tool('get_dream', branch), tool('set_content_status', branch)],
    [tool('mutate_discussion', { oneOf: [branch, branch] }), tool('ambiguous_option', { anyOf: [branch, { type: 'object' }] })],
  ] };
  const f = await bridge(t, options);
  for (const name of ['move_docs', 'get_dream', 'mutate_discussion', 'set_content_status']) {
    await f.call(name);
    assert.deepEqual(f.calls.at(-1).arguments, { tree: 'unified', project_id: f.projectId });
  }
  await f.call('get_doc');
  assert.deepEqual(f.calls.at(-1).arguments, { project_id: f.projectId, tree: 'unified', scope: 'all' });
  await f.call('get_doc', { tree: 'legacy', scope: 'project' });
  assert.deepEqual(f.calls.at(-1).arguments, { project_id: f.projectId, tree: 'legacy', scope: 'project' });
  await f.call('ambiguous_option');
  assert.deepEqual(f.calls.at(-1).arguments, { project_id: f.projectId });
  // Canonical-default (and older) servers may omit the transitional parameter.
  options.pages = [[scopeTool('get_doc'), scopeTool('move_docs', null)]];
  await f.client.listTools(undefined, { cacheMode: 'refresh' });
  await f.call('move_docs');
  assert.deepEqual(f.calls.at(-1).arguments, { project_id: f.projectId });
});

test('call --overview uses the newest advertised index in one request and falls back to a summary on legacy servers', async t => {
  const name = 'get_project_context';
  const index = scopeTool(name);
  const options = { pages: [[index]], skipDiscovery: true, result: { content: [] } };
  const f = await bridge(t, options);
  const invoke = (...flags) => projectTools('call', ['--root', f.root, '--client', 'codex', '--overview', ...flags], f.storageDir);
  for (const flags of [['--rules'], ['--known-rules', 'stamp'], ['--name', 'get_doc'], ['--json', '{}']]) {
    await assert.rejects(invoke(...flags), { stage: 'input' });
  }
  assert.deepEqual(f.calls, []);
  const properties = index.inputSchema.properties;
  properties.includeRetrievalContext = { const: true };
  properties.view = { enum: ['index', 'index-v3', 'index-v2'] };
  await invoke();
  properties.view = { enum: ['index', 'index-v2'] };
  await invoke();
  properties.view = { const: 'index' };
  delete properties.includeRetrievalContext;
  await invoke();
  delete properties.view;
  delete properties.scope;
  await invoke();
  const project_id = f.projectId;
  assert.deepEqual(f.calls.map(call => [call.name, call.arguments]), [
    [name, { project_id, scope: 'all', view: 'index-v3', includeRetrievalContext: true }],
    [name, { project_id, scope: 'all', view: 'index-v2', includeRetrievalContext: true }],
    [name, { project_id, scope: 'all', view: 'index' }],
    [name, { project_id }],
  ]);
});

test('stdio bridge defaults retrieval context only for index calls on compatible servers', async t => {
  const index = scopeTool('get_project_context');
  index.inputSchema.properties.view = { enum: ['index', 'index-v2', 'index-v3'] };
  index.inputSchema.properties.includeRetrievalContext = { const: true };
  const search = scopeTool('search_docs');
  search.inputSchema.properties.view = { const: 'preview' };
  const options = { pages: [[index, search]], raw: true, skipDiscovery: true, result: { content: [] } };
  const f = await bridge(t, options);

  await f.call('get_project_context', { view: 'index', scope: 'project' });
  await f.call('get_project_context', { view: 'index-v2' });
  await f.call('get_project_context', { view: 'index-v3' });
  await f.call('get_project_context', { view: 'index-v3', scope: 'project' });
  await f.call('get_project_context', { view: 'index-v3', scope: 'shared' });
  await f.call('get_project_context');
  await f.call('search_docs', { query: 'migration' });
  await f.call('search_docs', { query: 'migration', view: 'preview' });
  assert.deepEqual(f.calls.map(call => call.arguments), [
    { project_id: f.projectId, view: 'index', scope: 'project', includeRetrievalContext: true },
    { project_id: f.projectId, view: 'index-v2', scope: 'all', includeRetrievalContext: true },
    { project_id: f.projectId, view: 'index-v3', scope: 'all', includeRetrievalContext: true },
    { project_id: f.projectId, view: 'index-v3', scope: 'project', includeRetrievalContext: true },
    { project_id: f.projectId, view: 'index-v3', scope: 'shared', includeRetrievalContext: true },
    { project_id: f.projectId, scope: 'all' },
    { project_id: f.projectId, scope: 'all', query: 'migration' },
    { project_id: f.projectId, scope: 'all', query: 'migration', view: 'preview' },
  ]);

  // The host can keep its cached call shape after the live server changes.
  options.pages = [[scopeTool('get_project_context'), search]];
  await f.client.listTools(undefined, { cacheMode: 'refresh' });
  await f.call('get_project_context', { view: 'index' });
  assert.deepEqual(f.calls.at(-1).arguments, { project_id: f.projectId, scope: 'all', view: 'index' });
});

test('shared bridge checks each chat once, including races and reconnects', async t => {
  const structuredContent = { ok: true, data: { count: 1 } };
  const f = await bridge(t, { latest: '999.0.0', result: { structuredContent, content: [{ type: 'text', text: 'document' }] } });
  const sessionId = randomUUID();
  const check = async id => (await f.call('check_session_update', { sessionId: id })).structuredContent;
  await assert.rejects(readFile(f.checks), { code: 'ENOENT' });
  const first = await Promise.all([check(sessionId), check(sessionId)]);
  assert.deepEqual(first.map(r => r.status).sort(), ['already_checked', 'update_available']);
  assert.equal(first.find(r => r.latestVersion)?.latestVersion, '999.0.0');
  assert.equal(first.find(r => r.latestVersion)?.installedVersion, JSON.parse(await readFile(new URL('../package.json', import.meta.url))).version);
  assert.equal((await check(randomUUID())).status, 'update_available');
  await f.connect();
  assert.equal((await check(sessionId)).status, 'already_checked');
  assert.deepEqual((await f.call()).structuredContent, structuredContent);
  assert.equal(await readFile(f.checks, 'utf8'), '11');
  assert.deepEqual(f.calls.map(c => c.name), ['get_doc']);
});

for (const [options, status] of [[{ latest: '0.0.0' }, 'up_to_date'], [{ latest: '999.0.0-beta.1' }, 'unavailable'], [{ registryFails: true }, 'unavailable']]) {
  test(`session check returns ${status} without blocking work or retrying`, async t => {
    const f = await bridge(t, { ...options, pages: [[scopeTool('get_doc')]], result: { content: [] } });
    const args = { sessionId: randomUUID() };
    await assert.rejects(f.call('check_session_update', { ...args, project_id: randomUUID() }));
    assert.deepEqual((await f.call('check_session_update', args)).structuredContent, { status });
    assert.deepEqual((await f.call()).content, []);
    await f.connect();
    assert.deepEqual((await f.call('check_session_update', args)).structuredContent, { status: 'already_checked' });
    assert.equal(await readFile(f.checks, 'utf8'), '1');
  });
}

test('stdio rejects oversized UTF-8 fields and serialized arguments before remote discovery', async t => {
  let calls = 0;
  const { session, projectId } = await mockToolSession(t, () => {
    calls++;
    return { content: [] };
  }, [scopeTool('get_doc')], true);
  const call = (name, args) => session.callTool({ name, arguments: { project_id: projectId, ...args } });
  const MiB = 1024 * 1024;
  const oversized = 'é'.repeat(MiB / 2) + 'x';
  const overhead = Buffer.byteLength(JSON.stringify({ project_id: projectId, text: '' }));
  const text = 'a'.repeat(2 * MiB - overhead);
  for (const [name, args, field, limitBytes] of [
    ['create_doc', { artifactHtml: oversized }, 'artifactHtml', MiB],
    ['update_doc', { changes: { artifactHtml: oversized } }, 'changes.artifactHtml', MiB],
    ['create_doc', { bodyMarkdown: oversized }, 'bodyMarkdown', MiB],
    ['update_doc', { changes: { bodyMarkdown: oversized } }, 'changes.bodyMarkdown', MiB],
    ['create_doc', { text: text.slice(1) + '\n' }, 'arguments', 2 * MiB],
  ]) {
    await assert.rejects(call(name, args), error => {
      assert.equal(error.code, -32602);
      assert.deepEqual(error.data, { code: 'PAYLOAD_TOO_LARGE', field, bytes: limitBytes + 1, limitBytes, retryable: false });
      assert.ok(error.message.includes(`Foundocs ${name} [PAYLOAD_TOO_LARGE]: ${field} is ${limitBytes + 1} UTF-8 bytes`));
      assert.ok(error.message.includes(`${limitBytes} bytes`));
      return true;
    });
  }
  assert.equal(globalThis.fetch.mock.callCount(), 0);
  await call('create_doc', { artifactHtml: 'a'.repeat(MiB) });
  await call('create_doc', { text });
  // The same arguments exceed the limit once the bridge adds scope.
  await assert.rejects(call('get_doc', { text }), error => error.code === -32602 && error.data.field === 'arguments');
  assert.equal(calls, 2);
});
