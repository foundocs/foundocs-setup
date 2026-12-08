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
  assert.match(first.skills.next, /Gemini CLI/);
  assert.match(first.next, /initial-import offer/);
  const installed = await readFile(path, 'utf8');
  const config = JSON.parse(installed);
  assert.deepEqual(config.mcpServers.other, { command: 'other' });
  assert.equal(config.theme, 'custom');
  assert.equal(config.mcpServers.foundocs.command, 'npx');
  assert.equal(config.mcpServers.foundocs.args.at(-1), projectId);
  assert.match(await readFile(join(root, 'GEMINI.md'), 'utf8'), /^Existing instructions[\s\S]+@\.\/AGENTS\.md/);
  assert.match(await readFile(join(root, 'AGENTS.md'), 'utf8'), /\.gemini\/skills\/foundocs\/SKILL.md/);
  const repeated = await install(root, input, options);
  assert.deepEqual(repeated.changedFiles, []);
  assert.equal(repeated.next, undefined);
  assert.equal((await doctor(root, options)).status, 'configured');
  assert.deepEqual((await updateInstallation(root, options)).changedFiles, []);
  config.mcpServers.foundocs.httpUrl = 'https://other.example.test/mcp';
  await writeFile(path, JSON.stringify(config));
  await assert.rejects(install(root, input, options), { stage: 'preflight' });
  assert.equal(exchanges, 1);
  await writeFile(path, installed);
  await rollback(root, options);
  assert.equal(await readFile(path, 'utf8'), original);
  assert.equal(await readFile(join(root, 'GEMINI.md'), 'utf8'), 'Existing instructions\n');
});
