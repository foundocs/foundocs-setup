import { botFixture } from './bot-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath, readdir, rename, symlink } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { parse, stringify } from 'smol-toml';
import { install, doctor, rollback, storageBase, helperCommand } from '../src/setup.mjs';
import { readCredential } from '../src/auth.mjs';

const projectId = '8e68aeb1-3a40-454f-a74d-672307e12a37';
const workspaceId = '411212ef-b143-4cba-8411-5a7d48b616de';
const attemptId = '8c11c83b-645d-4a76-8aaf-a9ae2f43e561';
const key = 'private_migration_fixture_key';
const input = { version: 1, client: 'codex', projectId, workspaceId, attemptId, code: 'private_one_time_migration_input', exchangeUrl: 'https://api.example.test/setup/exchange', mcpUrl: 'https://api.example.test/mcp' };

async function fixture(t, client = 'codex', { keepJournal = false } = {}) {
  const homeDir = await realpath(await mkdtemp(join(tmpdir(), 'migration-tests-')));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const root = join(homeDir, 'project'), storageDir = join(homeDir, '.local/share/steerdocs/setup');
  await mkdir(root);
  await writeFile(join(root, 'AGENTS.md'), '# User rules\nKeep this unchanged.\n');
  if (client === 'codex') {
    await mkdir(join(root, '.codex'));
    await writeFile(join(root, '.codex/config.toml'), '# Keep this comment\n[mcp_servers.other]\ncommand="other"\n');
  } else await writeFile(join(root, '.mcp.json'), '{"mcpServers":{"other":{"command":"other"}},"custom":true}');
  let exchanges = 0;
  const options = { homeDir, probeClient: async () => ({ client, version: 'fixture' }), diagnose: async () => ({ status: 'diagnostic_passed' }),
    fetch: async () => { exchanges++; return Response.json({ value: key, projectId, workspaceId }); } };
  await install(root, { ...input, client }, { ...options, storageDir });
  const [rootHash] = await readdir(join(storageDir, 'projects'));
  const directory = join(storageDir, 'projects', rootHash), manifestPath = join(directory, 'installation.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  delete manifest.brandingVersion;
  delete manifest.runtimeVersion;
  await writeFile(manifestPath, JSON.stringify(manifest));
  // A 0.1.x installation did not include the new skill assets or ownership state.
  const assetRoot = join(root, client === 'codex' ? '.agents' : '.claude', 'skills', 'foundocs-capture-knowledge');
  await rm(assetRoot, { recursive: true });
  const dreamingRoot = join(root, client === 'codex' ? '.agents' : '.claude', 'skills', 'foundocs');
  await rm(dreamingRoot, { recursive: true });
  await rm(join(directory, 'skills.json'));
  const hookFile = join(root, client === 'codex' ? '.codex/hooks.json' : '.claude/settings.json');
  await assert.rejects(readFile(hookFile), { code: 'ENOENT' });
  if (client === 'codex') {
    const configPath = join(root, '.codex/config.toml');
    const text = await readFile(configPath, 'utf8');
    const config = parse(text);
    config.mcp_servers.foundocs = { command: process.execPath, args: [join(storageDir, 'bridge-v1.mjs'), manifest.credentialPath, projectId, workspaceId, input.mcpUrl] };
    await writeFile(configPath, '# Keep this comment\n' + stringify(config));
    const journalPath = join(directory, 'rollback.json');
    const journal = JSON.parse(await readFile(journalPath, 'utf8'));
    journal.entries.find(entry => entry.path === configPath).after = await readFile(configPath, 'utf8');
    await writeFile(journalPath, JSON.stringify(journal));
  }
  if (client === 'claude') {
    const configPath = join(root, '.mcp.json');
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    config.mcpServers.foundocs = { type: 'http', url: input.mcpUrl, headersHelper: helperCommand([process.execPath, manifest.helperPath, '--headers', manifest.credentialPath, projectId, workspaceId]) };
    await writeFile(configPath, JSON.stringify(config));
    const journalPath = join(directory, 'rollback.json');
    const journal = JSON.parse(await readFile(journalPath, 'utf8'));
    journal.entries.find(entry => entry.path === configPath).after = await readFile(configPath, 'utf8');
    await writeFile(journalPath, JSON.stringify(journal));
  }
  const historical = value => value.replaceAll('foundocs', 'steerdocs').replaceAll('FOUNDOCS', 'STEERDOCS');
  const configName = client === 'codex' ? '.codex/config.toml' : '.mcp.json';
  for (const name of ['AGENTS.md', configName, ...(client === 'claude' ? ['CLAUDE.md'] : [])]) {
    const path = join(root, name); await writeFile(path, historical(await readFile(path, 'utf8')));
  }
  await rename(join(root, 'foundocs.json'), join(root, 'steerdocs.json'));
  const journalPath = join(directory, 'rollback.json');
  const withoutHook = JSON.parse(await readFile(journalPath, 'utf8'));
  withoutHook.entries = withoutHook.entries.filter(entry => entry.path !== hookFile);
  await writeFile(journalPath, JSON.stringify(withoutHook));
  if (keepJournal) {
    const journal = JSON.parse(await readFile(journalPath, 'utf8'));
    journal.entries = journal.entries.filter(entry => !entry.path.startsWith(`${assetRoot}/`) && !entry.path.startsWith(`${dreamingRoot}/`));
    await writeFile(journalPath, historical(JSON.stringify(journal)));
  } else {
    const journal = JSON.parse(historical(await readFile(journalPath, 'utf8')));
    journal.entries = journal.entries.filter(entry => entry.path === join(root, configName));
    journal.entries[0].before = journal.entries[0].after;
    await writeFile(journalPath, JSON.stringify(journal));
  }
  return { homeDir, root, storageDir, directory, manifest, configName, options, input: { ...input, client }, exchanges: () => exchanges };
}

for (const client of ['codex', 'claude']) test(`${client}: legacy doctor, migration, repeat and rollback preserve credentials and foreign settings`, async t => {
  const f = await fixture(t, client);
  const before = Object.fromEntries(await Promise.all(['steerdocs.json', 'AGENTS.md', f.configName, ...(client === 'claude' ? ['CLAUDE.md'] : [])].map(async name => [name, await readFile(join(f.root, name), 'utf8')])));
  const privateBefore = await readFile(f.manifest.credentialPath, 'utf8');
  await assert.rejects(doctor(f.root, f.options), { stage: 'skills', details: { skills: { status: 'missing' } } });
  assert.equal(await storageBase(f.options, f.root), f.storageDir);
  const result = await install(f.root, f.input, f.options);
  assert.equal(result.reusedCredential, true);
  assert.equal(f.exchanges(), 1);
  assert.equal(await readFile(f.manifest.credentialPath, 'utf8'), privateBefore);
  assert.equal(await readFile(join(f.root, 'steerdocs.json'), 'utf8').catch(e => e.code), 'ENOENT');
  const agents = await readFile(join(f.root, 'AGENTS.md'), 'utf8');
  assert.ok(agents.startsWith('# User rules\nKeep this unchanged.\n'));
  assert.ok(agents.includes('<!-- foundocs:setup:start -->'));
  assert.ok(!agents.includes('steerdocs'));
  const text = await readFile(join(f.root, f.configName), 'utf8');
  const servers = client === 'codex' ? parse(text).mcp_servers : JSON.parse(text).mcpServers;
  assert.ok(servers.foundocs); assert.ok(servers.other); assert.equal(servers.steerdocs, undefined);
  if (client === 'codex') assert.ok(text.startsWith('# Keep this comment\n'));
  assert.equal((await doctor(f.root, f.options)).status, 'configured');
  assert.deepEqual((await install(f.root, f.input, f.options)).changedFiles, []);
  assert.equal((await rollback(f.root, f.options)).ok, true);
  for (const [name, text] of Object.entries(before)) assert.equal(await readFile(join(f.root, name), 'utf8'), text);
  assert.equal(await readFile(join(f.root, 'foundocs.json'), 'utf8').catch(e => e.code), 'ENOENT');
  await assert.rejects(doctor(f.root, f.options), { stage: 'skills', details: { skills: { status: 'missing' } } });
});

test('migration preserves the original installation rollback baseline', async t => {
  const f = await fixture(t, 'codex', { keepJournal: true });
  await install(f.root, f.input, f.options);
  assert.equal((await rollback(f.root, f.options)).ok, true);
  assert.equal(await readFile(join(f.root, 'AGENTS.md'), 'utf8'), '# User rules\nKeep this unchanged.\n');
  for (const name of ['steerdocs.json', 'foundocs.json']) assert.equal(await readFile(join(f.root, name), 'utf8').catch(e => e.code), 'ENOENT');
});

for (const scenario of ['project', 'foreign-server', 'both-servers', 'markers', 'symlink']) test(`legacy ${scenario} conflict stops before exchange and preserves source files`, async t => {
  const f = await fixture(t, 'claude');
  if (scenario === 'project') await writeFile(join(f.root, 'foundocs.json'), JSON.stringify({ project_id: workspaceId }));
  if (scenario === 'foreign-server' || scenario === 'both-servers') {
    const config = JSON.parse(await readFile(join(f.root, f.configName), 'utf8'));
    if (scenario === 'foreign-server') config.mcpServers.steerdocs.url = 'https://other.test/mcp';
    else config.mcpServers.foundocs = config.mcpServers.steerdocs;
    await writeFile(join(f.root, f.configName), JSON.stringify(config));
  }
  if (scenario === 'markers') await writeFile(join(f.root, 'AGENTS.md'), '<!-- steerdocs:setup:start -->\n<!-- foundocs:setup:start -->\n<!-- foundocs:setup:end -->\n<!-- steerdocs:setup:end -->');
  if (scenario === 'symlink') { await rename(join(f.root, 'steerdocs.json'), join(f.root, 'outside.json')); await symlink(join(f.root, 'outside.json'), join(f.root, 'steerdocs.json')); }
  const before = await readFile(join(f.root, f.configName), 'utf8');
  await assert.rejects(install(f.root, { ...f.input, attemptId: '7bc0257d-dc37-4e4d-ae69-6d55002f3ec3' }, f.options), { stage: 'preflight' });
  assert.equal(f.exchanges(), 1);
  assert.equal(await readFile(join(f.root, f.configName), 'utf8'), before);
});

test('partial migration retains old configuration and retries with the saved key', async t => {
  const f = await fixture(t);
  const agents = await readFile(join(f.root, 'AGENTS.md'), 'utf8');
  await assert.rejects(install(f.root, f.input, { ...f.options, probeClient: async () => { await writeFile(join(f.root, 'AGENTS.md'), 'Concurrent edit'); return {}; } }), { stage: 'configuration' });
  assert.ok(await readFile(join(f.root, 'steerdocs.json'), 'utf8'));
  assert.ok(await readFile(join(f.root, 'foundocs.json'), 'utf8'));
  assert.equal(await readFile(join(f.root, 'AGENTS.md'), 'utf8'), 'Concurrent edit');
  await writeFile(join(f.root, 'AGENTS.md'), agents);
  await install(f.root, f.input, f.options);
  assert.equal(f.exchanges(), 1);
  assert.equal((await doctor(f.root, f.options)).status, 'configured');
  assert.equal((await rollback(f.root, f.options)).ok, true);
  assert.equal(await readFile(join(f.root, 'AGENTS.md'), 'utf8'), agents);
});

test('default storage refuses dual installations and chooses current name for new roots', async t => {
  const f = await fixture(t);
  const current = join(f.homeDir, '.local/share/foundocs/setup');
  const duplicate = join(current, 'projects', basename(f.directory));
  await mkdir(duplicate, { recursive: true });
  await writeFile(join(duplicate, 'installation.json'), JSON.stringify(f.manifest));
  await assert.rejects(storageBase(f.options, f.root), { stage: 'preflight' });
  assert.equal(await storageBase({ ...f.options, storageDir: f.storageDir }, f.root), f.storageDir);
  assert.equal(await storageBase(f.options, join(f.homeDir, 'new-project')), current);
});

test('legacy and new credential namespaces never mix or override another scope', async t => {
  const f = await fixture(t);
  const names = ['STEERDOCS_API_KEY', 'STEERDOCS_PROJECT_ID', 'STEERDOCS_WORKSPACE_ID', 'FOUNDOCS_API_KEY', 'FOUNDOCS_PROJECT_ID', 'FOUNDOCS_WORKSPACE_ID'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  try {
    for (const name of names) delete process.env[name];
    Object.assign(process.env, { STEERDOCS_API_KEY: 'old-override', STEERDOCS_PROJECT_ID: projectId, STEERDOCS_WORKSPACE_ID: workspaceId });
    assert.equal(await readCredential(f.manifest.credentialPath, projectId, workspaceId), 'old-override');
    process.env.FOUNDOCS_API_KEY = 'unscoped-new';
    assert.equal(await readCredential(f.manifest.credentialPath, projectId, workspaceId), key);
    Object.assign(process.env, { FOUNDOCS_PROJECT_ID: projectId, FOUNDOCS_WORKSPACE_ID: workspaceId });
    assert.equal(await readCredential(f.manifest.credentialPath, projectId, workspaceId), 'unscoped-new');
    process.env.FOUNDOCS_WORKSPACE_ID = projectId;
    assert.equal(await readCredential(f.manifest.credentialPath, projectId, workspaceId), key);
  } finally { for (const [name, value] of Object.entries(previous)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } }
});

test('legacy keep is prompted once across concurrent writes and leaves the server untouched except for writes', async t => {
  const f = await botFixture(t, ['Codex']);
  await f.run({}, 'get_doc');
  assert.deepEqual(f.prompts, []);
  f.answers.push('3');
  const results = await Promise.all([f.run(), f.run()]);
  assert.equal(f.prompts.length, 1);
  assert.match(f.prompts[0], /codex.*봇 프로필이 설정돼 있지 않은데 설정할까요\?/s);
  assert.ok(results.every(result => result.name === 'capture_episode' && !result._meta));
  assert.deepEqual(f.commands, []);
  const state = await f.state();
  assert.equal(state.mode, 'keep');
  assert.ok(Date.parse(state.promptedAt));
  assert.equal(state.id, undefined);
});

for (const [names, answers, index] of [[[], ['1'], 0], [['Codex'], ['1'], 0], [['Codex', 'Muse'], ['2', '2'], 1]]) {
  test('legacy author selection ' + JSON.stringify({ names, answers }), async t => {
    const f = await botFixture(t, names);
    f.answers.push(...answers);
    for (let i = 0; i < 2; i++) {
      const result = await f.run();
      assert.deepEqual(result._meta['io.foundocs/bot'], { id: f.profiles[index].id, fallback: true });
    }
    assert.equal(f.prompts.length, answers.length);
    assert.equal(f.commands.filter(c => c.action === 'create').length, names.length ? 0 : 1);
    const state = await f.state();
    assert.equal(state.mode, 'bot');
    assert.ok(Date.parse(state.promptedAt));
    assert.equal(state.id, f.profiles[index].id);
  });
}

test('one-off writes bypass migration and fail closed on unknown profiles', async t => {
  const f = await botFixture(t, ['Muse']);
  const wire = await f.run({ asBot: 'Muse' });
  assert.deepEqual(wire._meta['io.foundocs/bot'], { id: f.profiles[0].id, fallback: false });
  assert.equal(wire.arguments.asBot, undefined);
  assert.equal((await f.run({ asBot: 'missing' })).isError, true);
  assert.equal((await f.run({ asBot: 'Muse' }, 'create_doc', { ...f.options, scope: undefined })).isError, true);
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.prompts, []);
  await assert.rejects(f.state(), { code: 'ENOENT' });
});
