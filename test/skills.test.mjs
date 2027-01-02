import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath, readdir, rename, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import metadata from '../package.json' with { type: 'json' };
import { experimentalMode, episodeHookCommand, install, updateInstallation, updateSkills, doctor, rollback } from '../src/setup.mjs';

const projectId = '8e68aeb1-3a40-454f-a74d-672307e12a37';
const workspaceId = '411212ef-b143-4cba-8411-5a7d48b616de';
const input = { version: 1, client: 'codex', projectId, workspaceId, attemptId: '8c11c83b-645d-4a76-8aaf-a9ae2f43e561', code: 'private_one_time_skill_fixture', exchangeUrl: 'https://api.example.test/setup/exchange', mcpUrl: 'https://api.example.test/mcp' };
const skillNames = ['SKILL.md', 'references/writing-guide.md'];
const hash = text => createHash('sha256').update(text).digest('hex');
const assetDirectory = client => `${client === 'codex' ? '.agents' : '.claude'}/skills/foundocs-capture-knowledge`;
const originalAgents = '# Existing project instructions\nKeep this unrelated rule.\n';

async function fixture(t, client = 'codex') {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'foundocs-skills-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "프로젝트 '#%"), storageDir = join(base, 'private');
  await mkdir(root);
  await writeFile(join(root, 'AGENTS.md'), originalAgents);
  if (client === 'claude') await writeFile(join(root, 'CLAUDE.md'), '# Unrelated Claude instructions\n');
  const calls = { exchange: 0, probe: 0, diagnostic: 0 };
  const options = {
    storageDir,
    probeClient: async () => { calls.probe++; return { client, version: 'fixture' }; },
    fetch: async () => { calls.exchange++; return Response.json({ value: 'private_skill_fixture_key', projectId, workspaceId }); },
    diagnose: async () => { calls.diagnostic++; return { status: 'diagnostic_passed', hostVerification: 'required' }; },
  };
  return { root, storageDir, client, calls, options, input: { ...input, client }, assetRoot: join(root, assetDirectory(client)) };
}

async function installation(f) {
  const [name] = await readdir(join(f.storageDir, 'projects'));
  const directory = join(f.storageDir, 'projects', name);
  return { directory, manifest: JSON.parse(await readFile(join(directory, 'installation.json'), 'utf8')) };
}

async function snapshot(paths) {
  return Object.fromEntries(await Promise.all(paths.map(async path => [path, await readFile(path, 'utf8')])));
}

function offlineOptions(f) {
  const forbidden = async () => assert.fail('update-skills must not probe clients, exchange keys, or diagnose MCP');
  return { ...f.options, fetch: forbidden, probeClient: forbidden, diagnose: forbidden };
}

async function preSkillInstallation(f, historical) {
  await install(f.root, f.input, f.options);
  const saved = await installation(f);
  await rm(f.assetRoot, { recursive: true });
  await rm(join(f.root, f.client === 'codex' ? '.agents' : '.claude', 'skills/foundocs'), { recursive: true });
  await rm(join(saved.directory, 'skills.json'), { force: true });
  await rm(join(saved.directory, 'rollback.json'), { force: true });
  const brand = historical ? 'steerdocs' : 'foundocs';
  const configName = f.client === 'codex' ? '.codex/config.toml' : '.mcp.json';
  await writeFile(join(f.root, 'AGENTS.md'), `${originalAgents}\n<!-- ${brand}:setup:start -->\nRead ${brand}.json and pass project_id explicitly.\n<!-- ${brand}:setup:end -->\n`);
  if (f.client === 'claude') await writeFile(join(f.root, 'CLAUDE.md'), `# Unrelated Claude instructions\n<!-- ${brand}:setup:start -->\nRead @AGENTS.md.\n<!-- ${brand}:setup:end -->\n`);
  if (historical) {
    delete saved.manifest.brandingVersion;
    await writeFile(join(saved.directory, 'installation.json'), JSON.stringify(saved.manifest));
    await rename(join(f.root, 'foundocs.json'), join(f.root, 'steerdocs.json'));
    const config = await readFile(join(f.root, configName), 'utf8');
    await writeFile(join(f.root, configName), f.client === 'codex'
      ? config.replace('[mcp_servers.foundocs]', '[mcp_servers.steerdocs]')
      : config.replace('"foundocs":', '"steerdocs":'));
  }
  return { ...saved, protectedPaths: [join(f.root, `${brand}.json`), join(f.root, configName), saved.manifest.credentialPath, saved.manifest.helperPath, join(dirname(saved.manifest.helperPath), 'legacy-compat.mjs'), ...(f.client === 'codex' ? [join(dirname(saved.manifest.helperPath), 'bridge-v1.mjs')] : []), join(saved.directory, 'installation.json')] };
}

for (const client of ['codex', 'claude']) {
  test(`${client}: install and update seed missing team rules and preserve existing bytes`, async t => {
    const f = await fixture(t, client);
    const path = join(f.root, 'FOUNDOCS.md');
    const template = '# Foundocs\n\n<!-- Enter the guidelines to follow when using Foundocs in this project. -->\n';
    await install(f.root, f.input, f.options);
    assert.equal(await readFile(path, 'utf8'), template);
    const shared = await readFile(join(f.root, 'AGENTS.md'), 'utf8');
    assert.match(shared, /FOUNDOCS\.md/);
    assert.doesNotMatch(shared, /Claude auto memory/);
    if (client === 'codex') {
      assert.match(shared, /query Foundocs first.*built-in memory only for gaps after a successful lookup, never to bypass access errors/);
    } else {
      assert.doesNotMatch(shared, /built-in memory/);
      const instructions = await readFile(join(f.root, 'CLAUDE.md'), 'utf8');
      assert.match(instructions, /@AGENTS\.md/);
      assert.match(instructions, /FOUNDOCS\.md/);
      assert.match(instructions, /query Foundocs first.*Claude auto memory is already in context/);
      const binding = await readFile(new URL('../plugins/foundocs/skills/foundocs/references/binding.md', import.meta.url), 'utf8');
      const pluginRecall = binding.match(/^> (For project knowledge, .+)$/m)?.[1];
      assert.ok(pluginRecall && instructions.includes(pluginRecall), 'npm and plugin instructions must agree on Claude memory');
    }
    await rm(path);
    await updateInstallation(f.root, offlineOptions(f));
    assert.equal(await readFile(path, 'utf8'), template);
    for (const rules of ['', '# 팀 규칙\r\n회의 후 결정을 남긴다.']) {
      await writeFile(path, rules);
      await install(f.root, f.input, f.options);
      await updateInstallation(f.root, offlineOptions(f));
      assert.equal(await readFile(path, 'utf8'), rules);
    }
  });
}

test('Claude update adds Foundocs-first recall once without changing team text or opt-outs', async t => {
  const f = await fixture(t, 'claude');
  await install(f.root, f.input, f.options);
  const path = join(f.root, 'CLAUDE.md');
  const prefix = '# Team notes\r\nKeep this rule.\r\n';
  const suffix = '\n## Local notes\nKeep these too.';
  const old = 'Follow @AGENTS.md here. Use foundocs.json for Foundocs. Read FOUNDOCS.md before changes or review.';
  await writeFile(path, `${prefix}<!-- foundocs:setup:start -->\n${old}\n<!-- foundocs:setup:end -->${suffix}`);
  const config = join(f.root, 'foundocs.json');
  const optedOut = JSON.stringify({ ...JSON.parse(await readFile(config, 'utf8')), episodes: { enabled: false } });
  await writeFile(config, optedOut);
  await updateInstallation(f.root, offlineOptions(f));
  const updated = await readFile(path, 'utf8');
  assert.ok(updated.startsWith(prefix) && updated.endsWith(suffix));
  assert.match(updated, /@AGENTS\.md.*foundocs\.json/);
  assert.match(updated, /query Foundocs first.*Only if a successful lookup leaves gaps, consult Claude auto memory/);
  assert.match(updated, /Prefer Foundocs on conflicts.*Never use memory to bypass missing bindings or access errors/);
  assert.equal(updated.match(/query Foundocs first/g).length, 1);
  await updateInstallation(f.root, offlineOptions(f));
  assert.equal(await readFile(path, 'utf8'), updated);
  assert.equal(await readFile(config, 'utf8'), optedOut);
});

test('AC-26: both clients install the same English skill and references with resolvable instruction links', async t => {
  const contents = [];
  for (const client of ['codex', 'claude']) {
    const f = await fixture(t, client);
    const foreign = join(f.root, client === 'codex' ? '.agents' : '.claude', 'skills', 'unrelated', 'SKILL.md');
    await mkdir(dirname(foreign), { recursive: true });
    await writeFile(foreign, 'Keep my unrelated skill.');
    const result = await install(f.root, f.input, f.options);
    assert.equal(result.skills.status, 'installed');
    assert.equal(result.skills.hostVerification, 'required');
    const files = await Promise.all(skillNames.map(name => readFile(join(f.assetRoot, name), 'utf8')));
    assert.match(files[0], /name: foundocs-capture-knowledge/);
    for (const text of files) assert.doesNotMatch(text.replaceAll(/결정|배움|규칙/g, ''), /[\uac00-\ud7a3]/);
    assert.match(files[1], /docs\/knowledge\/<category>/);
    assert.match(files[1], /userTags/);
    contents.push(files);
    const agents = await readFile(join(f.root, 'AGENTS.md'), 'utf8');
    assert.ok(agents.startsWith(originalAgents));
    const block = agents.split('<!-- foundocs:setup:start -->')[1]?.split('<!-- foundocs:setup:end -->')[0]
      ?? agents.split('<!-- steerdocs:setup:start -->')[1].split('<!-- steerdocs:setup:end -->')[0];
    assert.match(block, /Skip Foundocs.*routine Git.*local code questions/);
    assert.doesNotMatch(block, /Before requested project work|Before the completion reply/);
    const skillRoot = join(f.root, client === 'codex' ? '.agents' : '.claude', 'skills/foundocs');
    const entry = await readFile(join(skillRoot, 'SKILL.md'), 'utf8');
    assert.ok(Buffer.byteLength(entry) < 3000);
    assert.match(entry, /context --root ROOT/);
    for (const [, relative] of entry.matchAll(/\]\(([^)#]+)\)/g)) await readFile(join(skillRoot, relative));
    const recall = await readFile(join(skillRoot, 'references/recall.md'), 'utf8');
    assert.match(recall, /search_episodes.*memberId.*original creator/);
    assert.match(recall, /keyOwnerUserId/);
    const guide = await readFile(join(skillRoot, 'references/lookup.md'), 'utf8');
    assert.ok(guide.includes('evidence "QUESTION" /docs'));
    assert.ok(guide.includes('evidence --terms /docs "TERM 1" "TERM 2"'));
    assert.match(guide, /older servers.*`rg` and `sed`/i);
    assert.ok(block.length < 1200, 'always-loaded bootstrap must stay compact');
    assert.doesNotMatch(block, /view: "index"|shouldPrompt/);
    assert.match(block, /server policies and local opt-outs/);
    assert.match(block, /same turn/);
    assert.match(block, /durable knowledge.*foundocs-capture-knowledge/);
    assert.match(block, /explicit user request/);
    const prefix = client === 'codex' ? '.agents' : '.claude';
    assert.ok(block.includes(`](${prefix}/skills/foundocs/SKILL.md)`));
    const documents = await readFile(join(f.root, prefix, 'skills/foundocs/references/documents.md'), 'utf8');
    const references = join(skillRoot, 'references');
    const attachments = await readFile(join(references, 'attachments.md'), 'utf8');
    assert.ok(documents.includes('](attachments.md)'));
    assert.equal(attachments, await readFile(new URL('../skills/foundocs/references/attachments.md', import.meta.url), 'utf8'));
    assert.equal(documents, await readFile(new URL('../skills/foundocs/references/documents.md', import.meta.url), 'utf8'));
    assert.match(documents, /view: "index"/);
    assert.match(documents, /missing entries do not prove absence/);
    assert.match(documents, /older server lacks index mode/);
    assert.match(documents, /Explicit user destinations and formats take precedence/);
    assert.match(documents, /ordinary `docs\/` tree/);
    assert.ok(documents.includes('If they request the `docs/` root, save it there'));
    assert.match(documents, /Choose the existing subdirectory that best fits the topic/);
    assert.match(documents, /If none fits, create a topic-specific subdirectory/);
    assert.match(block, /Capture substantive discussions at closure/);
    assert.match(block, /Check docs at feature start and before commits/);
    assert.match(documents, /If no documentation change is needed, proceed with the commit/);
    assert.match(documents, /At implementation start/);
    assert.match(documents, /If project relevance or sharing intent is unclear/);
    const episode = await readFile(join(f.root, prefix, 'skills/foundocs-capture-episode/references/capture.md'), 'utf8');
    assert.match(episode, /Use `discussion` for the event and episode kind/);
    assert.match(episode, /one summary block with one or two short sentences/);
    const configuration = await readFile(join(f.root, prefix, 'skills/foundocs/references/configuration.md'), 'utf8');
    assert.match(configuration, /never reinterpret the root/);
    assert.match(configuration, /stop all Foundocs calls/);
    const discoverySkill = await readFile(join(f.root, client === 'codex' ? '.agents' : '.claude', 'skills/foundocs/references/project-work.md'), 'utf8');
    assert.match(discoverySkill, /Before changes or review.*get_rules_index/);
    assert.match(discoverySkill, /Skip discovery for self-contained tasks/);
    assert.match(discoverySkill, /get_project_context` when the task needs a broader overview/);
    assert.match(discoverySkill, /rootNextCursor/);
    assert.match(discoverySkill, /Whenever you consult the rules index[^\n]+description is null/);
    assert.match(discoverySkill, /fill_rule_directory_descriptions/);
    assert.match(discoverySkill, /recently beneficial retrievals/);
    assert.match(discoverySkill, /Never conclude that a document does not exist/);
    assert.match(discoverySkill, /unsupported-view validation error/);

    assert.match(discoverySkill, /Before committing code in a bound project/);
    assert.match(discoverySkill, /If the need is unclear, tell the user what you would document and why/);
    assert.ok(agents.includes(`](${assetDirectory(client)}/SKILL.md)`));
    assert.equal(await readFile(foreign, 'utf8'), 'Keep my unrelated skill.');
    if (client === 'claude') assert.ok((await readFile(join(f.root, 'CLAUDE.md'), 'utf8')).startsWith('# Unrelated Claude instructions\n'));
    assert.deepEqual((await install(f.root, f.input, f.options)).changedFiles, []);
    assert.equal(f.calls.exchange, 1);
  }
  assert.deepEqual(contents[0], contents[1]);
});

for (const client of ['codex', 'claude']) for (const historical of [false, true]) {
  test(`AC-28: ${client} ${historical ? 'historical' : 'current'} pre-skill installation updates offline without touching connection files`, async t => {
    const f = await fixture(t, client);
    const saved = await preSkillInstallation(f, historical);
    const before = await snapshot(saved.protectedPaths);
    const result = await updateSkills(f.root, offlineOptions(f));
    assert.equal(result.ok, true);
    assert.equal(result.status, 'skills_updated');
    assert.equal(result.skills.status, 'installed');
    assert.equal(result.skills.hostVerification, 'required');
    for (const name of skillNames) assert.ok(result.changedFiles.includes(join(f.assetRoot, name)));
    assert.deepEqual(await snapshot(saved.protectedPaths), before);
    const agents = await readFile(join(f.root, 'AGENTS.md'), 'utf8');
    assert.ok(agents.startsWith(originalAgents));
    const block = agents.split('<!-- foundocs:setup:start -->')[1]?.split('<!-- foundocs:setup:end -->')[0]
      ?? agents.split('<!-- steerdocs:setup:start -->')[1].split('<!-- steerdocs:setup:end -->')[0];
    assert.match(block, /Skip Foundocs.*routine Git.*local code questions/);
    assert.doesNotMatch(block, /Before requested project work|Before the completion reply/);
    assert.ok(block.length < 1200, 'always-loaded bootstrap must stay compact');
    assert.doesNotMatch(block, /view: "index"|shouldPrompt/);
    assert.match(block, /server policies and local opt-outs/);
    assert.match(block, /same turn/);
    assert.match(block, /durable knowledge.*foundocs-capture-knowledge/);
    assert.match(block, /explicit user request/);
    const prefix = client === 'codex' ? '.agents' : '.claude';
    assert.ok(block.includes(`](${prefix}/skills/foundocs/SKILL.md)`));
    const documents = await readFile(join(f.root, prefix, 'skills/foundocs/references/documents.md'), 'utf8');
    assert.match(documents, /view: "index"/);
    assert.match(documents, /missing entries do not prove absence/);
    assert.match(documents, /older server lacks index mode/);
    assert.match(documents, /Explicit user destinations and formats take precedence/);
    const configuration = await readFile(join(f.root, prefix, 'skills/foundocs/references/configuration.md'), 'utf8');
    assert.match(configuration, /never reinterpret the root/);
    assert.match(configuration, /stop all Foundocs calls/);
    const discoverySkill = await readFile(join(f.root, client === 'codex' ? '.agents' : '.claude', 'skills/foundocs/references/project-work.md'), 'utf8');
    assert.match(discoverySkill, /Before changes or review.*get_rules_index/);
    assert.match(discoverySkill, /Skip discovery for self-contained tasks/);
    assert.match(discoverySkill, /get_project_context` when the task needs a broader overview/);
    assert.match(discoverySkill, /rootNextCursor/);
    assert.match(discoverySkill, /Whenever you consult the rules index[^\n]+description is null/);
    assert.match(discoverySkill, /fill_rule_directory_descriptions/);
    assert.match(discoverySkill, /recently beneficial retrievals/);
    assert.match(discoverySkill, /Never conclude that a document does not exist/);
    assert.match(discoverySkill, /unsupported-view validation error/);

    assert.ok(agents.includes(`${historical ? 'steerdocs' : 'foundocs'}.json`));
    assert.ok(agents.includes(`${assetDirectory(client)}/SKILL.md`));
    assert.deepEqual((await updateSkills(f.root, offlineOptions(f))).changedFiles, []);
    assert.deepEqual(await snapshot(saved.protectedPaths), before);
    assert.equal(f.calls.exchange, 1);
  });
}

for (const client of ['codex', 'claude']) test(`AC-29: ${client} foreign same-name assets stop fresh installation before exchange or project writes`, async t => {
  const f = await fixture(t, client);
  await mkdir(f.assetRoot, { recursive: true });
  const path = join(f.assetRoot, 'SKILL.md');
  await writeFile(path, '# My own same-name skill\n');
  const before = await snapshot([path, join(f.root, 'AGENTS.md')]);
  await assert.rejects(install(f.root, f.input, f.options), { stage: 'preflight' });
  assert.equal(f.calls.exchange, 0);
  assert.deepEqual(await snapshot(Object.keys(before)), before);
  assert.equal(await readFile(join(f.root, 'foundocs.json')).catch(e => e.code), 'ENOENT');
});

test('AC-29: modified managed assets stop both update and new-attempt install without changing instructions or consuming a code', async t => {
  const f = await fixture(t);
  await install(f.root, f.input, f.options);
  const path = join(f.assetRoot, 'references/writing-guide.md');
  await writeFile(path, `${await readFile(path, 'utf8')}\nMy local customization.\n`);
  const saved = await installation(f);
  const before = await snapshot([path, join(f.root, 'AGENTS.md'), join(saved.directory, 'skills.json'), saved.manifest.credentialPath]);
  await assert.rejects(updateSkills(f.root, offlineOptions(f)), { stage: 'preflight' });
  await assert.rejects(install(f.root, { ...f.input, attemptId: '7bc0257d-dc37-4e4d-ae69-6d55002f3ec3' }, f.options), { stage: 'preflight' });
  assert.equal(f.calls.exchange, 1);
  assert.deepEqual(await snapshot(Object.keys(before)), before);
});

test('AC-29: malformed update markers preserve missing assets and existing instructions', async t => {
  const f = await fixture(t);
  await preSkillInstallation(f, false);
  const path = join(f.root, 'AGENTS.md');
  const malformed = '<!-- foundocs:setup:start -->\nUser content with no end marker.\n';
  await writeFile(path, malformed);
  await assert.rejects(updateSkills(f.root, offlineOptions(f)), { stage: 'preflight' });
  assert.equal(await readFile(path, 'utf8'), malformed);
  assert.equal(await readFile(join(f.assetRoot, 'SKILL.md')).catch(e => e.code), 'ENOENT');
});

for (const linkedName of ['.agents', '.agents/skills', '.agents/skills/foundocs-capture-knowledge', '.agents/skills/foundocs-capture-knowledge/SKILL.md']) {
  test(`AC-29: symlink ${linkedName} is rejected before exchange and preserves its target`, async t => {
    const f = await fixture(t);
    const target = join(dirname(f.root), 'outside');
    if (linkedName.endsWith('SKILL.md')) await writeFile(target, 'Unrelated external file');
    else await mkdir(target);
    const path = join(f.root, linkedName);
    await mkdir(dirname(path), { recursive: true });
    await symlink(target, path);
    await assert.rejects(install(f.root, f.input, f.options), { stage: 'preflight' });
    assert.equal(f.calls.exchange, 0);
    assert.equal(await readFile(join(f.root, 'AGENTS.md'), 'utf8'), originalAgents);
    if (linkedName.endsWith('SKILL.md')) assert.equal(await readFile(target, 'utf8'), 'Unrelated external file');
    else assert.deepEqual(await readdir(target), []);
  });
}

test('AC-29: interrupted asset writes retry using the saved key and rollback includes assets', async t => {
  const f = await fixture(t);
  const obstructed = join(f.assetRoot, 'references/writing-guide.md');
  const fetch = async (...args) => {
    await mkdir(obstructed, { recursive: true });
    return f.options.fetch(...args);
  };
  await assert.rejects(install(f.root, f.input, { ...f.options, fetch }), { stage: 'configuration' });
  await rm(obstructed, { recursive: true });
  const result = await install(f.root, f.input, f.options);
  assert.equal(result.reusedCredential, true);
  assert.equal(f.calls.exchange, 1);
  for (const name of skillNames) assert.ok((await readFile(join(f.assetRoot, name), 'utf8')).length > 0);
  const restored = await rollback(f.root, f.options);
  assert.equal(restored.ok, true);
  for (const name of skillNames) assert.equal(await readFile(join(f.assetRoot, name)).catch(e => e.code), 'ENOENT');
  assert.equal(await readFile(join(f.root, 'AGENTS.md'), 'utf8'), originalAgents);
});

test('AC-29: rollback preserves concurrent skill edits while removing untouched assets', async t => {
  const f = await fixture(t);
  await install(f.root, f.input, f.options);
  const path = join(f.assetRoot, 'SKILL.md');
  const modified = `${await readFile(path, 'utf8')}\nMy concurrent change.\n`;
  await writeFile(path, modified);
  const result = await rollback(f.root, f.options);
  assert.equal(result.ok, false);
  assert.deepEqual(result.conflicts, [path]);
  assert.equal(await readFile(path, 'utf8'), modified);
  assert.equal(await readFile(join(f.assetRoot, 'references/writing-guide.md')).catch(e => e.code), 'ENOENT');
  assert.equal(await readFile(join(f.root, 'AGENTS.md'), 'utf8'), originalAgents);
});

for (const scenario of ['missing', 'outdated', 'conflict']) test(`AC-30: doctor reports ${scenario} skill assets separately from connection diagnostics`, async t => {
  const f = await fixture(t);
  await install(f.root, f.input, f.options);
  const path = join(f.assetRoot, 'SKILL.md');
  if (scenario === 'missing') await rm(path);
  else {
    const changed = '# Earlier or locally modified skill content\n';
    await writeFile(path, changed);
    if (scenario === 'outdated') {
      const { directory } = await installation(f);
      const statePath = join(directory, 'skills.json');
      const state = JSON.parse(await readFile(statePath, 'utf8'));
      state.files[`${assetDirectory(f.client)}/SKILL.md`].installedHash = hash(changed);
      await writeFile(statePath, JSON.stringify(state));
    }
  }
  await assert.rejects(doctor(f.root, f.options), error => {
    assert.equal(error.stage, 'skills');
    assert.equal(error.details.skills.status, scenario);
    return true;
  });
  if (scenario !== 'conflict') {
    await updateSkills(f.root, offlineOptions(f));
    const result = await doctor(f.root, f.options);
    assert.equal(result.skills.status, 'installed');
    assert.equal(result.skills.hostVerification, 'required');
    assert.equal(result.diagnostic.status, 'diagnostic_passed');
  }
});


test('AC-29: an owned earlier skill remains updateable after update and rollback', async t => {
  const f = await fixture(t);
  await install(f.root, f.input, f.options);
  const { directory } = await installation(f);
  const path = join(f.assetRoot, 'SKILL.md');
  const bundled = await readFile(path, 'utf8');
  const earlier = '# Earlier released skill content\n';
  await writeFile(path, earlier);
  const statePath = join(directory, 'skills.json');
  const state = JSON.parse(await readFile(statePath, 'utf8'));
  state.files[`${assetDirectory(f.client)}/SKILL.md`].installedHash = hash(earlier);
  await writeFile(statePath, JSON.stringify(state));
  await rm(join(directory, 'rollback.json'));
  await updateSkills(f.root, offlineOptions(f));
  assert.equal(await readFile(path, 'utf8'), bundled);
  assert.equal((await rollback(f.root, f.options)).ok, true);
  assert.equal(await readFile(path, 'utf8'), earlier);
  await updateSkills(f.root, offlineOptions(f));
  assert.equal(await readFile(path, 'utf8'), bundled);
  assert.deepEqual((await updateSkills(f.root, offlineOptions(f))).changedFiles, []);
  assert.equal(f.calls.exchange, 1);
});

test('AC-30: doctor distinguishes malformed managed instructions as a skill conflict', async t => {
  const f = await fixture(t);
  await install(f.root, f.input, f.options);
  const path = join(f.root, 'AGENTS.md');
  const malformed = '<!-- foundocs:setup:start -->\nKeep this malformed content.\n';
  await writeFile(path, malformed);
  await assert.rejects(doctor(f.root, f.options), error => {
    assert.equal(error.stage, 'skills');
    assert.equal(error.details.skills.status, 'conflict');
    return true;
  });
  assert.equal(await readFile(path, 'utf8'), malformed);
});

for (const client of ['codex', 'claude']) test(`${client}: existing knowledge bundle gains Dreaming offline and rollback preserves the prior bundle`, async t => {
  const f = await fixture(t, client);
  await install(f.root, f.input, f.options);
  const { directory, manifest } = await installation(f);
  const prefix = client === 'codex' ? '.agents' : '.claude';
  const dreamRoot = join(f.root, prefix, 'skills/foundocs');
  await rm(dreamRoot, { recursive: true });
  const statePath = join(directory, 'skills.json');
  const state = JSON.parse(await readFile(statePath, 'utf8'));
  for (const name of Object.keys(state.files)) if (name.startsWith(`${prefix}/skills/foundocs/`)) delete state.files[name];
  await writeFile(statePath, JSON.stringify(state));
  await rm(join(directory, 'rollback.json'));
  const protectedPaths = [...skillNames.map(name => join(f.assetRoot, name)), join(f.root, 'foundocs.json'), manifest.credentialPath, manifest.helperPath];
  const before = await snapshot(protectedPaths);
  await assert.rejects(doctor(f.root, f.options), error => error.details.skills.status === 'missing');
  const result = await updateSkills(f.root, offlineOptions(f));
  for (const name of ['SKILL.md', 'references/dreaming.md']) assert.ok(result.changedFiles.includes(join(dreamRoot, name)));
  assert.deepEqual(await snapshot(protectedPaths), before);
  const agents = await readFile(join(f.root, 'AGENTS.md'), 'utf8');
  assert.ok(agents.includes(`](${assetDirectory(client)}/SKILL.md)`));
  assert.ok(agents.includes(`](${prefix}/skills/foundocs/SKILL.md)`));
  assert.deepEqual((await updateSkills(f.root, offlineOptions(f))).changedFiles, []);
  assert.equal((await doctor(f.root, f.options)).ok, true);
  assert.equal((await rollback(f.root, f.options)).ok, true);
  assert.deepEqual(await snapshot(protectedPaths), before);
  assert.equal(await readFile(join(dreamRoot, 'SKILL.md')).catch(error => error.code), 'ENOENT');
  assert.equal(f.calls.exchange, 1);
});

for (const client of ['codex', 'claude']) test(`${client}: update replaces a verbose managed block while preserving surrounding instructions and rollback`, async t => {
  const f = await fixture(t, client);
  const saved = await preSkillInstallation(f, false);
  const agentsPath = join(f.root, 'AGENTS.md');
  const suffix = '\n# User instructions after Foundocs\nKeep these too.\n';
  const before = `${originalAgents}\n<!-- foundocs:setup:start -->\n## Foundocs\n${'Detailed setup policy. '.repeat(300)}\n<!-- foundocs:setup:end -->${suffix}`;
  await writeFile(agentsPath, before);
  const protectedBefore = await snapshot(saved.protectedPaths);
  await updateSkills(f.root, offlineOptions(f));
  const after = await readFile(agentsPath, 'utf8');
  assert.ok(after.startsWith(originalAgents));
  assert.ok(after.endsWith(suffix));
  assert.ok(after.length < before.length / 4);
  if (client === 'codex') assert.match(after, /query Foundocs first.*built-in memory only for gaps/);
  assert.equal(after.split('<!-- foundocs:setup:start -->').length, 2);
  assert.deepEqual(await snapshot(saved.protectedPaths), protectedBefore);
  assert.deepEqual((await updateSkills(f.root, offlineOptions(f))).changedFiles, []);
  assert.equal((await rollback(f.root, offlineOptions(f))).ok, true);
  assert.equal(await readFile(agentsPath, 'utf8'), before);
});

for (const client of ['grok-bot', 'generic']) test(client + ': direct skill paths, persistent instructions and safe guide refresh', async t => {
  const f = await fixture(t, client);
  const { skills } = await install(f.root, f.input, f.options);
  assert.equal(skills.root, '.foundocs/skills');
  assert.equal(skills.paths.length, 5);
  const guide = join(f.root, 'FOUNDOCS.md');
  const text = await readFile(guide, 'utf8');
  assert.ok(text.includes(skills.next));
  assert.match(skills.next, /Skip Foundocs for self-contained work.*team rules.*Capture durable knowledge/);
  assert.match(skills.next, /query Foundocs first.*built-in memory only for gaps/);
  if (client === 'grok-bot') assert.match(skills.next, /Grok Bot.*AGENTS.md.*memory or skill/);
  else {
    assert.doesNotMatch(skills.next, /AGENTS.md|Grok Bot/);
    assert.match(skills.next, /environment persists.*read .foundocs.*--client generic/);
  }
  for (const path of skills.paths) {
    assert.ok(path.startsWith('.foundocs/skills/') && text.includes(path));
    assert.ok((await readFile(join(f.root, path), 'utf8')).length);
  }
  const skill = join(f.root, skills.root, 'foundocs/SKILL.md');
  assert.match(await readFile(skill, 'utf8'), /grok-bot.*generic/);
  await rm(skill);
  await assert.rejects(doctor(f.root, f.options), { stage: 'skills' });
  assert.deepEqual((await updateInstallation(f.root, offlineOptions(f))).changedFiles, [skill]);
  const preRecall = text.replace(/ For project recall,[^\n]+/, '');
  await writeFile(guide, preRecall);
  assert.deepEqual((await updateInstallation(f.root, offlineOptions(f))).changedFiles, [guide]);
  assert.equal(await readFile(guide, 'utf8'), text);
  const previous = text.replace(/Skip Foundocs[^\n]+/, `Follow them for all future work in this project. Read the skill files directly under .foundocs/skills/ and run the CLI with --client ${client}. Check Foundocs documents before starting project work. Record decisions and reusable learnings. Record one episode when a discussion concludes or work is delivered.`);
  assert.notEqual(previous, text);
  await writeFile(guide, previous);
  assert.deepEqual((await updateInstallation(f.root, offlineOptions(f))).changedFiles, [guide]);
  assert.equal(await readFile(guide, 'utf8'), text);
  await writeFile(guide, previous + 'Team rule');
  await updateInstallation(f.root, offlineOptions(f));
  assert.equal(await readFile(guide, 'utf8'), previous + 'Team rule');
  await writeFile(guide, text + 'Team rule');
  await install(f.root, { ...f.input, client: client === 'generic' ? 'grok-bot' : 'generic' }, f.options);
  assert.equal(await readFile(guide, 'utf8'), text + 'Team rule');
  await writeFile(skill, 'Custom');
  await assert.rejects(updateInstallation(f.root, offlineOptions(f)), { stage: 'preflight' });
  assert.equal(f.calls.exchange, 1);
});

for (const client of ['claude', 'codex']) test(client + ': remove only exact Windows commands from a shared checkout', async t => {
  const f = await fixture(t, client);
  // The published 0.6.11 and 0.7.4 generators produce the same Windows command.
  const old = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { episodeHookCommand } from 'foundocs-setup-before-rename/src/setup.mjs';
    Object.defineProperty(process, 'platform', { value: 'win32' });
    process.stdout.write(episodeHookCommand(process.argv[1], process.argv[2]));
  `, client, projectId], { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
  const hookFile = join(f.root, client === 'claude' ? '.claude/settings.json' : '.codex/hooks.json');
  const group = command => ({ hooks: [{ type: 'command', command, timeout: 5 }] });
  const other = group('echo user');
  const config = { hooks: { UserPromptSubmit: [group(old)], Stop: [other, group(old)] } };
  await mkdir(dirname(hookFile));
  await writeFile(hookFile, JSON.stringify(config));
  const before = await readFile(hookFile, 'utf8');
  await install(f.root, f.input, f.options);
  assert.deepEqual(JSON.parse(await readFile(hookFile, 'utf8')).hooks, { Stop: [other] });
  assert.deepEqual((await updateInstallation(f.root, offlineOptions(f))).changedFiles, []);
  assert.equal((await rollback(f.root, f.options)).ok, true);
  assert.equal(await readFile(hookFile, 'utf8'), before);

  const edited = await fixture(t, client);
  const editedPath = join(edited.root, client === 'claude' ? '.claude/settings.json' : '.codex/hooks.json');
  await mkdir(dirname(editedPath));
  config.hooks.Stop[1].hooks[0].timeout = 10;
  config.hooks.Stop.push(group(episodeHookCommand(client, projectId, 'win32')));
  await writeFile(editedPath, JSON.stringify(config));
  await install(edited.root, edited.input, edited.options);
  assert.deepEqual(JSON.parse(await readFile(editedPath, 'utf8')).hooks, { Stop: [other] });
});

for (const experimental of [false, true]) test(`FOU-450: installed ${experimental ? 'experimental' : 'standard'} references explain MCP recovery`, async t => {
  const f = await fixture(t);
  await writeFile(join(f.root, 'foundocs.json'), JSON.stringify({ project_id: projectId, experimental }));
  await install(f.root, f.input, f.options);
  const refs = join(f.root, '.agents/skills/foundocs/references');
  const guide = await readFile(join(refs, 'configuration.md'), 'utf8');
  const recovery = guide.split('### MCP disconnects\n')[1].split('\n## ')[0];
  assert.match(recovery, /Transport closed.*reconnect.*restart.*project-pinned CLI/);
  assert.match(recovery, /Stop on authentication, permission or configuration errors/);
  assert.match(recovery, /project_id.*foundocs\.json/);
  const cli = `"SETUP/bin/foundocs" ${metadata.version}`;
  assert.ok(recovery.includes(`${cli} context --root ROOT --client HOST -- "QUESTION"`));
  assert.ok(recovery.includes(`${cli} call --root ROOT --client HOST --name TOOL --json '{"project_id":"PROJECT"}'`));
  assert.match(recovery, /uncertain write only with the same `requestId` and identical input/);
  assert.match(await readFile(join(refs, 'mcp-examples.md'), 'utf8'), /Transport closed.*configuration\.md#mcp-disconnects/);
});

test('project updates preserve configuration, select skills locally and revert cleanly', async t => {
  const f = await fixture(t);
  const file = join(f.root, 'foundocs.json');
  const skill = join(f.root, '.agents/skills/foundocs/SKILL.md');
  const guide = join(f.root, '.agents/skills/foundocs/references/global.md');
  const config = experimental => JSON.stringify({ project_id: projectId, experimental, custom: { preserve: true } });
  await writeFile(file, config(true));
  await install(f.root, f.input, f.options);
  assert.match(await readFile(skill, 'utf8'), /--client HOST --compact --brief/);
  assert.equal(await readFile(file, 'utf8'), config(true));
  assert.match(await readFile(guide, 'utf8'), /expectedGlobalVersionToken/);
  for (const value of [false, 'true', true, undefined]) {
    await writeFile(file, config(value));
    await updateSkills(f.root, offlineOptions(f));
    assert.match(await readFile(skill, 'utf8'), /--client HOST --compact --brief/);
    assert.equal(await readFile(file, 'utf8'), config(value));
    if (value !== true) await assert.rejects(readFile(guide), { code: 'ENOENT' });
  }
  assert.equal(f.calls.exchange, 1);
});

test('experimental mode checks the installed project entry after each toggle without changing it', async t => {
  const f = await fixture(t);
  await install(f.root, f.input, f.options);
  const mode = action => experimentalMode(f.root, action, f.storageDir);
  const file = join(f.root, '.agents/skills/foundocs/SKILL.md');
  const standard = await readFile(file, 'utf8');
  assert.equal((await mode('status')).skills.status, 'synced');
  const enabled = await mode('on');
  assert.equal(enabled.skills.status, 'mismatch');
  assert.deepEqual(enabled.skills.installed, [{ path: '.agents/skills/foundocs/SKILL.md', template: 'standard', clients: ['codex'] }]);
  assert.equal(enabled.next, 'foundocs update-skills --root ROOT');
  assert.deepEqual(await mode('status'), { ...enabled, changed: false });
  assert.deepEqual(await mode('on'), { ...enabled, changed: false });
  assert.equal(await readFile(file, 'utf8'), standard);
  await updateSkills(f.root, offlineOptions(f));
  assert.equal((await mode('status')).skills.status, 'synced');
  const disabled = await mode('off');
  assert.equal(disabled.skills.status, 'mismatch');
  assert.equal(disabled.skills.installed[0].template, 'experimental');
  assert.equal(disabled.next, enabled.next);
  await writeFile(file, standard + 'User notes');
  const edited = await mode('on');
  assert.equal(edited.skills.status, 'unknown');
  assert.equal(edited.next, undefined);
  await rm(file);
  assert.equal((await mode('status')).skills, undefined);
});
