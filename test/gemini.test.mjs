import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { doctor, install, rollback, updateInstallation } from '../src/setup.mjs';

test('Gemini installs beside existing project settings, retries, detects conflicts, and rolls back', async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'foundocs-gemini-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'project');
  await mkdir(join(root, '.gemini'), { recursive: true });
  const path = join(root, '.gemini/settings.json');
  const original = JSON.stringify({ theme: 'custom', mcpServers: { other: { command: 'other' } } });
  await writeFile(path, original);
  await writeFile(join(root, 'GEMINI.md'), 'Existing instructions\n');
  const projectId = randomUUID(), workspaceId = randomUUID();
  const input = { version: 1, projectId, workspaceId, attemptId: randomUUID(), client: 'gemini',
    code: 'test-connection-code', exchangeUrl: 'https://example.test/exchange', mcpUrl: 'https://example.test/mcp' };
  let exchanges = 0;
  const options = { storageDir: join(base, 'private'), probeClient: async () => ({}), diagnose: async () => ({}),
    fetch: async () => { exchanges++; return Response.json({ value: 'test-installation-key', projectId, workspaceId }); } };
  const first = await install(root, input, options);
  assert.match(first.skills.next, /Gemini CLI or Antigravity/);
  assert.match(first.skills.next, /--client gemini/);
  assert.deepEqual(first.antigravityPermissions.rules, [
    'command(' + (first.cliPath.includes(' ') ? '"' + first.cliPath + '"' : first.cliPath) + ')',
    'read_file(' + options.storageDir + ')', 'read_url(example.test)',
  ]);
  assert.deepEqual(first.antigravityPermissions.optionalWrites, ['write_file(' + options.storageDir + ')']);
  assert.match(first.antigravityPermissions.next, /Never edit grants/);
  assert.deepEqual(first.initialImport, { offer: false });
  assert.equal(first.next, undefined);
  assert.equal(first.cliPath, join(options.storageDir, 'bin', process.platform === 'win32' ? 'foundocs.ps1' : 'foundocs'));
  assert.deepEqual(first.cliArgs, [first.cliVersion, 'call', '--root', root, '--client', 'gemini',
    '--name', 'get_project_context', '--json', JSON.stringify({ project_id: projectId })]);
  const installed = await readFile(path, 'utf8');
  assert.equal(installed, original);
  assert.match(await readFile(join(root, 'GEMINI.md'), 'utf8'), /^Existing instructions[\s\S]+@\.\/AGENTS\.md/);
  assert.match(await readFile(join(root, 'AGENTS.md'), 'utf8'), /\.agents\/skills\/foundocs\/SKILL.md/);
  const repeated = await install(root, input, options);
  assert.deepEqual(repeated.changedFiles, []);
  assert.equal(repeated.next, undefined);
  assert.equal(repeated.antigravityPermissions, undefined);
  assert.equal(repeated.initialImport, undefined);
  assert.equal((await doctor(root, options)).status, 'configured');
  assert.deepEqual((await updateInstallation(root, options)).changedFiles, []);
  const skill = join(root, '.agents/skills/foundocs/SKILL.md');
  const managed = await readFile(skill, 'utf8');
  assert.doesNotMatch(managed, /\$HOME|\$\{FOUNDOCS_SETUP_HOME/);
  assert.ok(!managed.includes(base));
  await writeFile(skill, 'User changes');
  await assert.rejects(install(root, input, options), { stage: 'preflight' });
  assert.equal(exchanges, 1);
  await writeFile(skill, managed);
  await rollback(root, options);
  assert.equal(await readFile(path, 'utf8'), original);
  assert.equal(await readFile(join(root, 'GEMINI.md'), 'utf8'), 'Existing instructions\n');
});

test('unavailable one-time import check preserves the verified install and stays silent on retry', async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'foundocs-offer-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'project');
  await mkdir(root);
  // Simulate a checkout whose Git metadata is unavailable during the optional file scan.
  await writeFile(join(root, '.git'), 'gitdir: missing-directory');
  const projectId = randomUUID(), workspaceId = randomUUID();
  const input = { version: 1, projectId, workspaceId, attemptId: randomUUID(), client: 'gemini',
    code: 'test-connection-code', exchangeUrl: 'https://example.test/exchange', mcpUrl: 'https://example.test/mcp' };
  let checks = 0;
  const options = { storageDir: join(base, 'private) command(all'),
    diagnose: async () => { checks++; return { status: 'diagnostic_passed' }; },
    fetch: async () => Response.json({ value: 'test-installation-key', projectId, workspaceId }) };
  const first = await install(root, input, options);
  assert.equal(first.ok, true);
  assert.deepEqual(first.antigravityPermissions.rules, ['read_url(example.test)']);
  assert.deepEqual(first.antigravityPermissions.optionalWrites, []);
  assert.match(first.antigravityPermissions.note, /manual review/);
  assert.equal(checks, 1);
  assert.deepEqual(first.initialImport, { offer: false, unavailable: true });
  assert.equal(first.next, undefined);
  const retry = await install(root, input, options);
  assert.equal(retry.reusedCredential, true);
  assert.equal(retry.initialImport, undefined);
});
