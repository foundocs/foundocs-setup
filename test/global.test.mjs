import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { experimentalMode } from '../src/setup.mjs';
import { bindProject, globalCommand, installGlobal } from '../src/global.mjs';

async function fixture(t, client = 'codex') {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'foundocs-global-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'my-project');
  await mkdir(root);
  const storage = join(base, 'private');
  const catalogs = new Map(), requests = new Map();
  let exchanges = 0, loseResponse = false;
  const options = { storage, prepareHost: async () => async () => {}, fetch: async (url, init) => {
    const body = init.body && JSON.parse(init.body);
    if (new URL(url).pathname === '/api/setup/exchange') {
      exchanges++;
      return Response.json({ workspaceId: body.workspaceId, projectId: null, value: 'private-' + body.workspaceId });
    }
    const workspaceId = new URL(url).pathname.split('/')[4];
    const catalog = catalogs.get(workspaceId);
    assert.equal(init.headers.Authorization, 'Bearer private-' + workspaceId);
    if (!body) return Response.json(catalog);
    if (!requests.has(body.requestId)) {
      const project = { id: randomUUID(), name: body.name };
      requests.set(body.requestId, project);
      catalog.projects.push(project);
    }
    if (loseResponse) { loseResponse = false; throw Error('Response lost'); }
    return Response.json({ workspace: { ...catalog.workspace, project: requests.get(body.requestId) } });
  } };
  async function register(name) {
    const workspace = { id: randomUUID(), name };
    catalogs.set(workspace.id, { workspace, projects: [] });
    const input = { version: 2, client, projectId: null, workspaceId: workspace.id, workspaceName: name, attemptId: randomUUID(),
      code: 'sd_setup_' + 'a'.repeat(43), exchangeUrl: 'https://foundocs.test/api/setup/exchange', mcpUrl: 'https://foundocs.test/mcp' };
    await installGlobal(input, options);
    await installGlobal(input, options);
    return workspace;
  }
  const project = (action, args = {}) => bindProject(action, { root, client, storage, ...args }, options);
  return { root, storage, project, catalogs, register, exchanges: () => exchanges, loseResponse: () => { loseResponse = true; } };
}

test('global registration, default workspace, explicit workspace, ambiguity, and confirmed rebinding', async t => {
  const f = await fixture(t);
  const first = await f.register('Personal'), second = await f.register('Team');
  assert.equal(f.exchanges(), 2);
  await assert.rejects(readFile(join(f.root, 'foundocs.json')), { code: 'ENOENT' });
  const created = await f.project('create');
  assert.equal(created.project.name, 'my-project');
  assert.match(created.afterConnection, /bot_profile.*suggest.*configured.*consent/s);
  assert.match(await readFile(join(f.root, '.agents/skills/foundocs-capture-knowledge/SKILL.md'), 'utf8'), /verified reusable learnings/);
  assert.equal(created.workspace.id, first.id);
  const candidates = [1, 2].map(() => ({ id: randomUUID(), name: 'Shop' }));
  f.catalogs.get(second.id).projects.push(...candidates);
  await assert.rejects(f.project('link', { workspace: 'Team', name: 'Shop' }), error => error.details.candidates.length === 2);
  await assert.rejects(f.project('link', { workspace: 'Team', name: 'Missing' }), error => error.details.candidates.length === 0);
  const target = { workspace: second.id, id: candidates[1].id };
  const file = join(f.root, 'foundocs.json');
  const entry = join(f.root, '.agents/skills/foundocs/SKILL.md');
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file)), experimental: true }));
  await f.project('link', { workspace: first.id, id: created.project.id });
  assert.match(await readFile(entry, 'utf8'), /--client HOST --compact --brief/);
  const mode = await experimentalMode(f.root, 'status', f.storage);
  assert.equal(mode.skills.status, 'synced');
  assert.deepEqual(mode.skills.installed[0].clients, ['codex']);
  await assert.rejects(f.project('link', target), error => error.stage === 'confirmation' && error.details.previous.projectId === created.project.id);
  assert.equal((await f.project('link', { ...target, replace: created.project.id })).project.id, target.id);
  assert.equal((await f.project('link', target)).status, 'already_linked');
  assert.match(await readFile(entry, 'utf8'), /--client HOST --compact --brief -- "QUESTION"/);
  const config = JSON.parse(await readFile(join(f.root, 'foundocs.json')));
  assert.deepEqual(config, { workspace_id: second.id, project_id: target.id, session_history_since: config.session_history_since });
  assert.ok(Number.isFinite(Date.parse(config.session_history_since)));
  const other = join(f.root, '..', 'another');
  await mkdir(other);
  assert.equal((await f.project('create', { root: other })).workspace.id, first.id);
  const args = ['--client', 'codex', '--storage', f.storage];
  const selected = await globalCommand('workspace', ['default', '--workspace', 'Team', ...args]);
  assert.equal(selected.defaultId, second.id);
  assert.equal((await globalCommand('workspace', ['list', ...args])).defaultId, second.id);
  assert.equal((await f.project('link', { id: target.id })).project.id, target.id);
});

test('resumes the same creation after remote success and leaves unrelated configuration intact', async t => {
  const f = await fixture(t);
  const ws = await f.register('Workspace');
  f.loseResponse();
  await assert.rejects(f.project('create'), /Response lost/);
  await assert.rejects(f.project('create', { name: 'Different' }), error => error.stage === 'recovery');
  const result = await f.project('create');
  assert.equal(f.catalogs.get(ws.id).projects.length, 1);
  assert.equal((await f.project('create')).project.id, result.project.id);
  await writeFile(join(f.root, 'foundocs.json'), 'invalid');
  await assert.rejects(f.project('create'));
  assert.equal(await readFile(join(f.root, 'foundocs.json'), 'utf8'), 'invalid');
});

for (const client of ['codex', 'claude', 'gemini']) {
  test(`${client}: linked project exposes capture skills for a local app handoff without a PR`, async t => {
    const f = await fixture(t, client);
    const ws = await f.register('Workspace');
    const prefix = client === 'claude' ? '.claude' : '.agents';
    const instructions = join(f.root, { codex: 'AGENTS.md', claude: 'CLAUDE.md', gemini: 'GEMINI.md' }[client]);
    const skills = join(f.root, prefix, 'skills');
    await assert.rejects(readFile(join(skills, 'foundocs/SKILL.md')), { code: 'ENOENT' });
    await writeFile(instructions, '# App instructions\n');

    // An old global binding already works for reads but has no discoverable project skills.
    const project = { id: randomUUID(), name: 'Local App' };
    f.catalogs.get(ws.id).projects.push(project);
    const original = JSON.stringify({ workspace_id: ws.id, project_id: project.id, episodes: { enabled: false } });
    const config = join(f.root, 'foundocs.json');
    await writeFile(config, original);
    const link = () => f.project('link', { workspace: ws.id, id: project.id });
    assert.equal((await link()).status, 'already_linked');
    assert.equal(await readFile(config, 'utf8'), original);
    const guidance = await readFile(instructions, 'utf8');
    assert.ok(guidance.startsWith('# App instructions\n'));
    assert.match(guidance, /FOUNDOCS\.md/);
    const teamGuide = join(f.root, 'FOUNDOCS.md');
    assert.equal(await readFile(teamGuide, 'utf8'), '# Foundocs\n\n<!-- Enter the guidelines to follow when using Foundocs in this project. -->\n');
    await writeFile(teamGuide, 'Our own rules\r\n');
    assert.match(guidance, /Skip Foundocs for self-contained work/);
    if (client === 'claude') {
      assert.match(guidance, /query Foundocs first.*successful lookup leaves gaps, consult Claude auto memory/);
      assert.doesNotMatch(guidance, /@AGENTS\.md/);
    } else {
      assert.doesNotMatch(guidance, /Claude auto memory/);
      assert.match(guidance, /query Foundocs first.*built-in memory only for gaps after a successful lookup/);
    }
    assert.match(guidance, /Capture substantive discussions at closure.*episode.*local handoff/);
    for (const name of ['foundocs', 'foundocs-capture-knowledge', 'foundocs-capture-episode']) {
      const relative = `${prefix}/skills/${name}/SKILL.md`;
      assert.ok(guidance.includes(`(${relative})`));
      const skill = await readFile(join(f.root, relative), 'utf8');
      assert.ok(skill.startsWith(`---\nname: ${name}\n`));
      if (name === 'foundocs') assert.match(skill, /check_session_update/);
      if (name === 'foundocs-capture-episode') assert.match(skill, /handing a running local app to the user without a PR/);
    }
    const selection = await readFile(join(skills, 'foundocs/references/configuration.md'), 'utf8');
    assert.match(selection, /workspace_id/);
    assert.match(selection, /project_id/);
    await link();
    assert.equal(await readFile(instructions, 'utf8'), guidance);
    assert.equal(await readFile(teamGuide, 'utf8'), 'Our own rules\r\n');
    await assert.rejects(readFile(join(f.root, client === 'codex' ? '.codex/hooks.json' : `.${client}/settings.json`)), { code: 'ENOENT' });

    const descriptor = join(skills, 'foundocs-capture-episode/SKILL.md');
    await writeFile(descriptor, 'User-edited skill');
    await assert.rejects(link(), /unowned or modified/);
    assert.equal(await readFile(descriptor, 'utf8'), 'User-edited skill');
    assert.equal(await readFile(config, 'utf8'), original);
  });
}

test('skill conflicts are discovered before creating or binding a project', async t => {
  const f = await fixture(t);
  const workspace = await f.register('Workspace');
  const directory = join(f.root, '.agents/skills/foundocs');
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'SKILL.md'), 'User-authored instructions');
  await assert.rejects(f.project('create'), /unowned or modified/);
  assert.equal(f.catalogs.get(workspace.id).projects.length, 0);
  assert.equal(await readFile(join(directory, 'SKILL.md'), 'utf8'), 'User-authored instructions');
  await assert.rejects(readFile(join(f.root, 'foundocs.json')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(f.root, 'AGENTS.md')), { code: 'ENOENT' });
});

for (const client of ['codex', 'claude', 'gemini']) {
  test(client + ': workspace update moves the managed 0.6.11 installation to foundocs', async t => {
    const f = await fixture(t, client);
    const workspace = await f.register('Project');
    const home = join(f.root, 'host');
    await mkdir(home);
    const env = { ...process.env, CODEX_HOME: home, CLAUDE_CONFIG_DIR: home, GEMINI_CLI_HOME: home,
      PATH: home + ':' + process.env.PATH };
    const config = join(home, client === 'codex' ? 'config.toml' : '.claude.json');
    if (client !== 'gemini') {
      await symlink(process.execPath, join(home, client));
      const hash = createHash('sha256').update(workspace.id).digest('hex').slice(0, 12);
      const name = 'foundocs_' + hash;
      const args = ['--yes', '@foundocs/foundocs-setup@0.6.11', 'mcp-global', '--client', client,
        '--workspace', workspace.id, '--storage', f.storage];
      await writeFile(config, client === 'codex'
        ? '[mcp_servers.' + name + ']\ncommand = "npx"\nargs = ' + JSON.stringify(args) + '\n'
        : JSON.stringify({ mcpServers: { [name]: { type: 'stdio', command: 'npx', args } } }));
    }
    const args = ['workspace', 'update', '--client', client, '--storage', f.storage];
    const exec = promisify(execFile);
    const previousCli = new URL('../node_modules/foundocs-setup-before-rename/src/cli.mjs', import.meta.url);
    const currentCli = new URL('../src/cli.mjs', import.meta.url);
    await exec(process.execPath, [previousCli.pathname, ...args], { env });
    const { stdout } = await exec(process.execPath, [currentCli.pathname, ...args], { env });
    const pin = 'foundocs@' + JSON.parse(stdout).version;
    const skillRoot = client === 'gemini' ? join(home, '.gemini') : home;
    const skill = await readFile(join(skillRoot, 'skills/foundocs-workspace/SKILL.md'), 'utf8');
    assert.ok(skill.includes('npx --yes ' + pin));
    if (client !== 'gemini') assert.ok((await readFile(config, 'utf8')).includes('"' + pin + '"'));
    assert.equal(f.exchanges(), 1);
  });
}

for (const client of ['grok-bot', 'generic']) test(client + ': workspace update and relink use private bootstrap and neutral skills', async t => {
  const f = await fixture(t, client);
  await f.register('Team');
  const args = ['--client', client, '--storage', f.storage];
  assert.equal((await globalCommand('workspace', ['list', ...args])).workspaces[0].transport, 'cli');
  assert.equal((await globalCommand('workspace', ['update', ...args])).workspaces, 1);
  assert.ok((await readFile(join(f.storage, 'global', client, 'skills/foundocs-workspace/SKILL.md'), 'utf8')).includes('--client ' + client));
  const created = await f.project('create');
  assert.equal(created.transport, 'cli');
  assert.equal((await f.project('link', { id: created.project.id })).status, 'already_linked');
  assert.match(await readFile(join(f.root, 'FOUNDOCS.md'), 'utf8'), /\.foundocs\/skills/);
  await readFile(join(f.root, '.foundocs/skills/foundocs/SKILL.md'));
  await assert.rejects(readFile(join(f.root, 'AGENTS.md')), { code: 'ENOENT' });
});
