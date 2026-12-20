import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { botFixture } from './bot-fixture.mjs';
import { dirname, join } from 'node:path';
import { onboardBots, withBots, botTools } from '../src/bot-profile.mjs';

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
  const files = await readdir(settings);
  const states = await Promise.all(files.map(async file => JSON.parse(await readFile(join(settings, file), 'utf8'))));
  assert.deepEqual(states.filter(state => state.id).map(state => state.id), [profiles[1].id]);
  assert.equal(states.filter(state => state.mode === 'human').length, 4);
  const [file] = files;
  if (process.platform !== 'win32') assert.equal((await stat(join(settings, file))).mode & 0o777, 0o600);
});

test('legacy ID is read unchanged only in the exact scope, and clear suppresses migration', async t => {
  const f = await botFixture(t, ['Codex']);
  const { id } = f.profiles[0];
  await mkdir(dirname(f.path), { recursive: true });
  await writeFile(f.path, JSON.stringify({ id }));
  assert.deepEqual((await f.run())._meta['io.foundocs/bot'], { id, fallback: true });
  await onboardBots(f.options);
  assert.deepEqual(await f.state(), { id });
  for (const delta of [{ projectId: randomUUID() }, { scope: 'b'.repeat(64) }, { client: 'claude' },
    { root: join(f.home, 'project2') }, { url: new URL('https://other.test') }]) {
    if (delta.root) await mkdir(delta.root);
    assert.equal((await f.run({}, 'get_doc', { ...f.options, ...delta }))._meta, undefined);
  }
  assert.equal((await f.run({ action: 'clear' }, 'bot_profile')).isError, false);
  assert.equal((await f.state()).mode, 'human');
  assert.equal((await f.run())._meta, undefined);
  assert.deepEqual(f.prompts, []);
});

test('either missing TTY or CI skips onboarding and migration without profile requests', async t => {
  const f = await botFixture(t);
  for (const [input, output, ci] of [[false, true, ''], [true, false, ''], [true, true, 'true'], [true, true, '1']]) {
    process.stdin.isTTY = input;
    process.stdout.isTTY = output;
    process.env.CI = ci;
    assert.equal(await onboardBots(f.options), false);
    assert.equal((await f.run()).name, 'capture_episode');
  }
  assert.deepEqual(f.prompts, []);
  assert.deepEqual(f.commands, []);
  await assert.rejects(f.state(), { code: 'ENOENT' });
});

for (const kind of ['git', 'directory symlink', 'file symlink']) test('unsafe settings reject reads and writes: ' + kind,
  { skip: process.platform === 'win32' && kind !== 'git' }, async t => {
    const f = await botFixture(t, ['Codex']);
    await mkdir(dirname(f.path), { recursive: true });
    const target = join(f.home, 'target');
    const data = JSON.stringify({ id: f.profiles[0].id });
    if (kind === 'directory symlink') {
      await rm(dirname(f.path), { recursive: true });
      await mkdir(target);
      await symlink(target, dirname(f.path));
    } else if (kind === 'git') await mkdir(join(f.home, '.config', '.git'));
    else { await writeFile(target, data); await symlink(target, f.path); }
    if (kind !== 'file symlink') await writeFile(f.path, data);
    assert.equal((await f.run({}, 'get_doc'))._meta, undefined);
    await assert.rejects(onboardBots(f.options));
    assert.equal((await f.run({ action: 'clear' }, 'bot_profile')).isError, true);
    assert.equal(await readFile(f.path, 'utf8'), data);
    assert.deepEqual(f.prompts, []);
  });

test('mode or promptedAt alone prevents repeat onboarding', async t => {
  const f = await botFixture(t);
  await mkdir(dirname(f.path), { recursive: true });
  for (const state of [{ mode: 'human' }, { mode: 'keep' }, { promptedAt: new Date().toISOString() }]) {
    await writeFile(f.path, JSON.stringify(state));
    await onboardBots(f.options);
    assert.equal((await f.run()).name, 'capture_episode');
    assert.deepEqual(await f.state(), state);
  }
  assert.deepEqual(f.prompts, []);
  assert.deepEqual(f.commands, []);
});

test('explicit management keeps the default on update and clears it on deletion', async t => {
  const f = await botFixture(t);
  const manage = async args => {
    const response = await f.run(args, 'bot_profile');
    assert.equal(response.isError, false);
    return response.structuredContent.data.defaultProfile;
  };
  const { id } = await manage({ action: 'create', name: 'Dot', useNow: true });
  assert.equal((await manage({ action: 'list' })).id, id);
  assert.equal((await manage({ action: 'update', id, name: 'Muse' })).name, 'Muse');
  assert.equal((await f.state()).id, id);
  assert.equal(await manage({ action: 'delete', id }), null);
  assert.equal((await f.state()).mode, 'human');
  assert.equal((await f.run())._meta, undefined);
  assert.deepEqual(f.prompts, []);
});
