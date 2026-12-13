import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withBots, botTools } from '../src/bot-profile.mjs';

test('unadvertised bot support never changes a legacy tool call', async () => {
  const args = { name: 'create_doc', arguments: { project_id: randomUUID(), requestId: randomUUID() } };
  const result = await withBots(args, { projectId: args.arguments.project_id, root: '.', send: async wire => wire });
  assert.equal(result, args);
  const tool = { name: 'create_doc', inputSchema: { properties: {} } };
  assert.ok(botTools([tool])[0].inputSchema.properties.asBot);
  assert.deepEqual(tool.inputSchema.properties, {});
});

test('preferences live outside Git, are per account and host, and one-off choices never change defaults', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bot-test-'));
  const home = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
  const old = process.env[home];
  process.env[home] = dir;
  t.after(async () => {
    if (old === undefined) delete process.env[home]; else process.env[home] = old;
    await rm(dir, { recursive: true, force: true });
  });
  const root = join(dir, 'checkout');
  await mkdir(root);
  const projectId = randomUUID();
  const profiles = ['Dot', 'Muse'].map(name => ({ id: randomUUID(), name }));
  t.mock.method(globalThis, 'fetch', async () => Response.json({ profiles }));
  const run = (client, args, scope = 'a'.repeat(64)) => withBots({
    name: args.action ? 'bot_profile' : 'create_doc', arguments: { ...args, project_id: projectId },
  }, { root, client, scope, projectId, url: new URL('https://example.test/mcp'),
    credential: async () => 'test', send: async wire => wire });
  const author = async (...args) => (await run(...args))._meta?.['io.foundocs/bot']?.id;
  await Promise.all([run('codex', { action: 'use', name: 'Dot' }), run('claude', { action: 'use', name: 'Muse' })]);
  assert.equal(await author('codex', { asBot: 'Muse' }), profiles[1].id);
  assert.equal(await author('codex', {}), profiles[0].id);
  assert.equal(await author('codex', {}, 'b'.repeat(64)), undefined);
  for (const client of ['gemini', 'grok-bot', 'generic']) {
    assert.equal(await author(client, {}), undefined);
    await run(client, { action: 'use', name: 'Muse' });
    assert.equal(await author(client, {}), profiles[1].id);
    await run(client, { action: 'clear' });
  }
  assert.equal((await run('codex', { asBot: 'missing' })).isError, true);
  await run('codex', { action: 'clear' });
  assert.equal(await author('codex', {}), undefined);
  assert.equal(await author('claude', {}), profiles[1].id);
  assert.deepEqual(await readdir(root), []);
  await mkdir(join(dir, '.config', '.git'));
  assert.equal((await run('codex', { action: 'use', name: 'Dot' })).isError, true);
  assert.equal(await author('codex', {}), undefined);
  const settings = join(dir, '.config', 'foundocs', 'bots');
  const [file] = await readdir(settings);
  assert.deepEqual(JSON.parse(await readFile(join(settings, file), 'utf8')), { id: profiles[1].id });
  if (process.platform !== 'win32') assert.equal((await stat(join(settings, file))).mode & 0o777, 0o600);
});
