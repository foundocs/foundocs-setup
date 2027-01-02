import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { mkdtemp, mkdir, symlink, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { syncSkills } from '../plugins/foundocs/skills/foundocs/scripts/sync-skills.mjs';

const sha = data => createHash('sha256').update(data).digest('hex');
const base = 'https://raw.githubusercontent.com/foundocs/agent-kit/' + '3'.repeat(40) + '/plugins/foundocs/';
const legacyBase = base.replace('/agent-kit/', '/foundocs-setup/');
const version = '0.1.0';
const fixtures = {
  'skills/foundocs/SKILL.md': 'Foundocs 도움말',
  'skills/foundocs/references/link.md': 'Reference',
  'skills/foundocs/scripts/setup.mjs': 'throw Error("must not run")',
  'skills/foundocs-initial-import/SKILL.md': 'Import',
};

async function fixture(t, modify = () => {}, releaseBase = base) {
  const root = await mkdtemp(join(tmpdir(), 'plugin-sync-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = Object.entries(fixtures).map(([path, body]) => ({ path, bytes: Buffer.byteLength(body), sha256: sha(body) }));
  modify(files);
  const json = JSON.stringify({ version, files });
  const release = { version, unchanged: false, manifestUrl: releaseBase + 'skills-manifest.json', sha256: sha(json) };
  const requests = [];
  const send = async (url, options) => {
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    assert.ok(!options.headers);
    requests.push(url);
    if (url === release.manifestUrl) return new Response(json);
    return new Response(fixtures[url.slice(releaseBase.length)]);
  };
  return { root, release, send, requests };
}

for (const [client, host] of [['codex', '.agents'], ['claude', '.claude']]) {
  test(client + ' standalone install verifies pinned content and preserves existing skills', async t => {
    const { root, release, send, requests } = await fixture(t);
    await mkdir(join(root, host, 'skills', 'unrelated'), { recursive: true });
    assert.deepEqual(await syncSkills(root, client, release, send), { installed: ['foundocs', 'foundocs-initial-import'], version, files: 4 });
    assert.deepEqual(requests.sort(), [release.manifestUrl, ...Object.keys(fixtures).map(path => base + path)].sort());
    for (const [path, text] of Object.entries(fixtures)) assert.equal(await readFile(join(root, host, path), 'utf8'), text);
    const file = join(root, host, 'skills/foundocs/SKILL.md');
    await writeFile(file, 'user edit');
    await assert.rejects(syncSkills(root, client, release, send), /existing destination/);
    assert.equal(await readFile(file, 'utf8'), 'user edit');
    assert.deepEqual(await readdir(join(root, host, 'skills/unrelated')), []);
  });
}

test('a legacy server pin keeps all downloads on the same repository and commit', async t => {
  const { root, release, send, requests } = await fixture(t, undefined, legacyBase);
  await syncSkills(root, 'claude', release, send);
  assert.deepEqual(requests.sort(), [release.manifestUrl, ...Object.keys(fixtures).map(path => legacyBase + path)].sort());
});

test('standalone skills ship the consent flow and separate shared and Claude prompts without editing project instructions', async t => {
  const { root } = await fixture(t);
  const plugin = new URL('../plugins/foundocs/', import.meta.url);
  const manifest = await readFile(new URL('skills-manifest.json', plugin));
  const release = {
    version: JSON.parse(manifest).version, unchanged: false,
    manifestUrl: base + 'skills-manifest.json', sha256: sha(manifest),
  };
  const guide = join(root, 'AGENTS.md');
  await writeFile(guide, 'Keep team conventions.\n');
  await syncSkills(root, 'claude', release, async url => new Response(await readFile(new URL(url.slice(base.length), plugin))));
  assert.equal(await readFile(guide, 'utf8'), 'Keep team conventions.\n');
  await assert.rejects(readFile(join(root, 'CLAUDE.md')), { code: 'ENOENT' });

  const skill = join(root, '.claude', 'skills', 'foundocs');
  const entry = await readFile(join(skill, 'SKILL.md'), 'utf8');
  assert.match(entry, /\]\(references\/binding\.md\)/);
  const binding = await readFile(join(skill, 'references/binding.md'), 'utf8');
  assert.match(binding, /explicit consent/i);
  const prompts = [...binding.matchAll(/^> (.+)$/gm)].map(match => match[1]);
  assert.equal(prompts.length, 2);
  const [shared, claude] = prompts;
  assert.match(shared, /foundocs\.json.*project_id/);
  assert.doesNotMatch(shared, /Claude|auto memory/);
  assert.match(claude, /Foundocs first.*successful lookup.*Claude auto memory/);
  assert.match(claude, /conflicts.*access errors/);
});

test('rejects unpinned or unrelated releases and avoids downloads when unchanged', async t => {
  const { root, release, send, requests } = await fixture(t);
  await syncSkills(root, 'codex', { version, unchanged: true }, send);
  for (const manifestUrl of [
    base.replace('3'.repeat(40), 'main'), base.replace('githubusercontent.com', 'example.org'),
    base.replace('/foundocs/', '/other/'), base.replace('/agent-kit/', '/agent-kit-fork/'),
    legacyBase.replace('/foundocs-setup/', '/foundocs-setup-fork/'),
  ]) {
    await assert.rejects(syncSkills(root, 'codex', { ...release, manifestUrl: manifestUrl + 'skills-manifest.json' }, send));
  }
  assert.deepEqual(requests, []);
  await assert.rejects(syncSkills(root, 'codex', { ...release, sha256: '0'.repeat(64) }, send));
  assert.deepEqual(await readdir(root), []);
});

test('rejects tampering, duplicate files and traversal before installation', async t => {
  for (const mutate of [files => files.push(files[0]), files => { files[3].bytes++; },
    files => { files[2].path = 'skills/foundocs/../other.md'; }, files => { files[1].sha256 = '0'.repeat(64); }]) {
    const { root, release, send } = await fixture(t, mutate);
    await assert.rejects(syncSkills(root, 'claude', release, send));
    assert.deepEqual(await readdir(root), []);
  }
});

test('refuses redirected folders without writing into their destination', async t => {
  const { root, release, send } = await fixture(t);
  await mkdir(join(root, 'other'));
  await symlink(join(root, 'other'), join(root, '.agents'));
  await assert.rejects(syncSkills(root, 'codex', release, send));
  assert.deepEqual(await readdir(join(root, 'other')), []);
});
