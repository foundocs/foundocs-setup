import { Interface } from 'node:readline/promises';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withBots } from '../src/bot-profile.mjs';

export async function botFixture(t, names = []) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'author-')));
  const root = join(home, 'project');
  await mkdir(root);
  const env = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
  for (const key of [env, 'CI']) {
    const old = process.env[key];
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  process.env[env] = home;
  delete process.env.CI;
  for (const stream of [process.stdin, process.stdout]) {
    const old = Object.getOwnPropertyDescriptor(stream, 'isTTY');
    Object.defineProperty(stream, 'isTTY', { configurable: true, writable: true, value: true });
    t.after(() => { if (old) Object.defineProperty(stream, 'isTTY', old); else delete stream.isTTY; });
  }
  t.after(() => rm(home, { recursive: true, force: true }));
  const profiles = names.map(name => ({ id: randomUUID(), name }));
  const commands = [], prompts = [], answers = [], sent = [];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const command = JSON.parse(init.body);
    commands.push(command);
    if (command.action === 'create') profiles.push({ name: command.name, id: randomUUID() });
    if (command.action === 'update') profiles.find(p => p.id === command.id).name = command.name;
    if (command.action === 'delete') profiles.splice(profiles.findIndex(p => p.id === command.id), 1);
    return Response.json({ profiles });
  });
  t.mock.method(Interface.prototype, 'question', async message => {
    prompts.push(message);
    return answers.shift();
  });
  const options = { root, client: 'codex', projectId: randomUUID(), scope: 'a'.repeat(64),
    url: new URL('https://example.test/mcp'), credential: async () => 'fixture',
    send: async params => { sent.push(params); return params; } };
  const hash = createHash('sha256').update(JSON.stringify([options.url.origin, options.scope, options.projectId, root, options.client])).digest('hex');
  const path = join(home, '.config', 'foundocs', 'bots', hash + '.json');
  const state = async () => JSON.parse(await readFile(path, 'utf8'));
  const run = (args = {}, name = 'capture_episode', context = options) =>
    withBots({ name, arguments: { project_id: context.projectId, ...args } }, context);
  return { home, path, options, profiles, commands, prompts, answers, sent, state, run };
}
