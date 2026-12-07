import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

test('global discovery is silent outside the selected binding and cached tools cannot bypass it', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'foundocs-folder-test-')));
  const workspace = randomUUID(), project = randomUUID(), attemptId = randomUUID();
  const selected = join(dir, 'selected'), storage = join(dir, 'global');
  await mkdir(storage); await mkdir(selected);
  const methods = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    if (!body) { res.writeHead(405).end(); return; }
    const { method, id } = JSON.parse(body);
    methods.push(method);
    if (id === undefined) { res.writeHead(202).end(); return; }
    const result = method === 'initialize' ? {
      protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' }, instructions: 'remote-only-instruction',
    } : method === 'tools/list' ? { tools: [{ name: 'get_doc', inputSchema: { type: 'object' } }] } : { content: [{ type: 'text', text: 'ok' }] };
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const mcpUrl = 'http://127.0.0.1:' + server.address().port + '/mcp';
  await writeFile(join(storage, 'codex.json'), JSON.stringify({ defaultId: workspace, workspaces: [{ id: workspace, attemptId, mcpUrl }] }));
  await writeFile(join(storage, 'codex-' + workspace + '-' + attemptId + '.json'), JSON.stringify({ projectId: null, workspaceId: workspace, value: 'fixture' }), { mode: 0o600 });
  // A valid binding in the launcher directory must not override the host's selected root.
  await writeFile(join(dir, 'foundocs.json'), JSON.stringify({ workspace_id: workspace, project_id: project }));
  const client = new Client({ name: 'fixture', version: '1' }, { capabilities: { roots: {} } });
  let roots = [{ uri: pathToFileURL(selected).href }];
  client.setRequestHandler('roots/list', () => ({ roots }));
  t.after(async () => { await client.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true, force: true }); });
  await client.connect(new StdioClientTransport({ command: process.execPath, cwd: dir, args: [
    fileURLToPath(new URL('../src/cli.mjs', import.meta.url)), 'mcp-global', '--client', 'codex', '--workspace', workspace, '--storage', dir,
  ] }));
  const list = async () => (await client.listTools(undefined, { cacheMode: 'refresh' })).tools.map(tool => tool.name);
  const call = id => client.request({ method: 'tools/call', params: { name: 'get_doc', arguments: { project_id: id } } });
  const config = join(selected, 'foundocs.json');
  assert.equal(client.getInstructions(), undefined);
  assert.deepEqual(await list(), []);
  for (const value of ['invalid', JSON.stringify({ project_id: project }), JSON.stringify({ workspace_id: randomUUID(), project_id: project })]) {
    await writeFile(config, value);
    assert.deepEqual(await list(), []);
    await assert.rejects(call(project));
  }
  assert.deepEqual(methods, []);
  await writeFile(config, JSON.stringify({ workspace_id: workspace, project_id: project }));
  assert.deepEqual(await list(), ['get_doc', 'check_session_update']);
  await assert.rejects(call(randomUUID()));
  await call(project);
  const before = methods.length;
  roots = [];
  assert.deepEqual(await list(), []);
  await assert.rejects(call(project));
  await assert.rejects(client.callTool({ name: 'check_session_update', arguments: { project_id: project, sessionId: randomUUID() } }));
  assert.equal(methods.length, before);
});
