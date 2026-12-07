import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { install, updateSkills, sessionHookCommand } from '../src/setup.mjs';

const projectId = '8e68aeb1-3a40-454f-a74d-672307e12a37';
const workspaceId = '411212ef-b143-4cba-8411-5a7d48b616de';

async function fixture(t, client = 'codex') {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'foundocs-session-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "project ' $(literal) 한글"), storageDir = join(base, 'private');
  await mkdir(root);
  const hookFile = join(root, client === 'codex' ? '.codex/hooks.json' : '.claude/settings.json');
  await mkdir(join(root, client === 'codex' ? '.codex' : '.claude'));
  const original = { permissions: { allow: ['keep'] }, hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo keep' }] }], Stop: [{ hooks: [{ type: 'command', command: 'echo stop' }] }] } };
  await writeFile(hookFile, JSON.stringify(original));
  const options = { storageDir, probeClient: async () => ({}), diagnose: async () => ({}), fetch: async () => Response.json({ value: 'private_fixture_key', projectId, workspaceId }) };
  const input = { version: 1, client, projectId, workspaceId, attemptId: '8c11c83b-645d-4a76-8aaf-a9ae2f43e561', code: 'private_one_time_fixture', exchangeUrl: 'https://example.test/exchange', mcpUrl: 'https://example.test/mcp' };
  return { root, options, input, hookFile, original };
}

for (const client of ['codex', 'claude']) test(`${client}: retire only the Foundocs updater and keep episode hooks`, async t => {
  const f = await fixture(t, client);
  await install(f.root, f.input, f.options);
  const current = JSON.parse(await readFile(f.hookFile, 'utf8'));
  assert.deepEqual(current.hooks.SessionStart, f.original.hooks.SessionStart);
  assert.equal(current.hooks.Stop.length, 2);
  assert.equal(current.hooks.UserPromptSubmit.length, 1);
  const script = join(f.root, client === 'codex' ? '.agents' : '.claude', 'skills/foundocs/scripts/session-start.mjs');
  await assert.rejects(readFile(script), { code: 'ENOENT' });
  const mixed = structuredClone(current);
  mixed.hooks.SessionStart[0].hooks.push({ type: 'command', command: sessionHookCommand(client, projectId) });
  await writeFile(f.hookFile, JSON.stringify(mixed));
  await updateSkills(f.root, f.options);
  assert.deepEqual(JSON.parse(await readFile(f.hookFile, 'utf8')), current);
  assert.deepEqual((await updateSkills(f.root, f.options)).changedFiles, []);
});
