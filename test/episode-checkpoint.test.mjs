import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { install as previousInstall } from 'foundocs-setup-before-rename/src/setup.mjs';
import { install, loadInstallation, updateSkills, updateInstallation, rollback, doctor, episodeHookCommand } from '../src/setup.mjs';

async function fixture(t, client, installer) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'foundocs-episodes-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "project ' $(literal) 한글"), storageDir = join(base, 'private');
  const projectId = randomUUID(), workspaceId = randomUUID();
  await mkdir(root);
  const options = { storageDir, probeClient: async () => ({}), diagnose: async () => ({}), fetch: async () => Response.json({ value: 'private_fixture_key', projectId, workspaceId }) };
  await installer(root, { version: 1, client, projectId, workspaceId, attemptId: randomUUID(), code: 'private_one_time_fixture', exchangeUrl: 'https://example.test/exchange', mcpUrl: 'https://example.test/mcp' }, options);
  const { directory } = await loadInstallation(root, options);
  const hooks = join(root, client === 'codex' ? '.codex/hooks.json' : '.claude/settings.json');
  const skills = join(root, client === 'codex' ? '.agents' : '.claude', 'skills');
  return { root, options, projectId, hooks, skills, state: join(directory, 'skills.json'), helper: join(skills, 'foundocs/scripts/episode-checkpoint.mjs') };
}
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const absent = path => assert.rejects(readFile(path), { code: 'ENOENT' });

for (const client of ['codex', 'claude']) {
  test(client + ': fresh install and repeated update use only the episode skill', async t => {
    const f = await fixture(t, client, install);
    await absent(f.hooks);
    await absent(f.helper);
    const skill = join(f.skills, 'foundocs-capture-episode');
    for (const file of ['SKILL.md', 'references/capture.md', 'references/recovery.md']) {
      assert.doesNotMatch(await readFile(join(skill, file), 'utf8'), /checkpoint|acknowledge|Stop reminder/i);
    }
    assert.match(await readFile(join(skill, 'references/capture.md'), 'utf8'), /episode record/);
    assert.deepEqual((await updateSkills(f.root, f.options)).changedFiles, []);
    await absent(f.hooks);
    await absent(join(f.options.storageDir, 'episodes'));
    assert.equal((await doctor(f.root, f.options)).episodes.runtimeSupport, 'skill_only');
    await writeFile(join(f.root, 'foundocs.json'), JSON.stringify({ project_id: f.projectId, experimental: true, episodes: { enabled: false } }));
    await updateInstallation(f.root, f.options);
    assert.equal((await doctor(f.root, f.options)).episodes.status, 'disabled');
    assert.doesNotMatch(await readFile(join(skill, 'SKILL.md'), 'utf8'), /checkpoint|acknowledge|Stop reminder/i);
    await absent(f.hooks);
  });

  test(client + ': update removes managed handlers inside mixed groups, leaving other projects and custom settings intact', async t => {
    const f = await fixture(t, client, previousInstall);
    const config = await json(f.hooks);
    const other = { type: 'command', command: episodeHookCommand(client, randomUUID()) };
    const custom = { type: 'command', command: 'echo keep' };
    const edited = { type: 'command', command: config.hooks.Stop[0].hooks[0].command + ' # customized' };
    config.hooks.Stop[0].hooks.push(custom, other);
    config.hooks.Stop[0].matcher = 'keep';
    config.hooks.Stop.push({ hooks: [edited] });
    config.permissions = { allow: ['Read'] };
    await writeFile(f.hooks, JSON.stringify(config));
    await updateInstallation(f.root, f.options);
    assert.deepEqual(await json(f.hooks), {
      hooks: { Stop: [{ matcher: 'keep', hooks: [custom, other] }, { hooks: [edited] }] },
      permissions: config.permissions,
    });
    const state = await json(f.state);
    assert.equal(state.episodeUserPromptSubmitHook, undefined);
    assert.equal(state.episodeStopHook, undefined);
    assert.ok(!Object.keys(state.files).some(file => file.endsWith('episode-checkpoint.mjs')));
    await absent(f.helper);
    assert.deepEqual((await updateSkills(f.root, f.options)).changedFiles, []);
  });

  test(client + ': previously deleted hooks stay absent, customized files survive migration', async t => {
    const f = await fixture(t, client, previousInstall);
    await rm(f.hooks);
    await writeFile(f.helper, '// local changes');
    await updateSkills(f.root, f.options);
    await absent(f.hooks);
    assert.equal(await readFile(f.helper, 'utf8'), '// local changes');
    assert.equal((await json(f.state)).episodeStopHook, undefined);
  });

  test(client + ': conflicting skill edits prevent partial removal, rollback restores pre-install state', async t => {
    const f = await fixture(t, client, previousInstall);
    const before = await readFile(f.hooks, 'utf8');
    const skill = join(f.skills, 'foundocs-capture-episode/SKILL.md');
    const original = await readFile(skill, 'utf8');
    await writeFile(skill, original + 'my edits');
    await assert.rejects(updateSkills(f.root, f.options), /skill file is unowned or modified/);
    assert.equal(await readFile(f.hooks, 'utf8'), before);
    await writeFile(skill, original);
    await updateSkills(f.root, f.options);
    assert.deepEqual(await json(f.hooks), {});
    assert.equal((await rollback(f.root, f.options)).ok, true);
    await absent(f.hooks);
  });
}
