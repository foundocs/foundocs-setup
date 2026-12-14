import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { windowsPrivateAcl } from '../src/auth.mjs';
import { install, loadInstallation, episodeHookCommand } from '../src/setup.mjs';
import { episodeHookCommand as oldCommand } from 'foundocs-setup-before-rename/src/setup.mjs';

const json = async path => JSON.parse(await readFile(path, 'utf8'));
const digest = data => createHash('sha256').update(data).digest('hex');

test('Windows PowerShell 5.1: update privately without SeSecurityPrivilege', { skip: process.platform !== 'win32' }, async t => {
  assert.doesNotMatch(execFileSync('whoami.exe', ['/priv'], { encoding: 'utf8' }), /SeSecurityPrivilege/i);
  const ps = script => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' }).trim();
  assert.equal(ps('$PSVersionTable.PSVersion.ToString(2)'), '5.1');
  const base = await mkdtemp(join(tmpdir(), "foundocs ' 한글 "));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'project'), storageDir = join(base, 'private');
  await mkdir(root);
  const client = 'claude', projectId = randomUUID(), workspaceId = randomUUID();
  await install(root, {
    version: 1, client, projectId, workspaceId, attemptId: randomUUID(), code: 'one_time_fixture_code',
    exchangeUrl: 'https://example.test/exchange', mcpUrl: 'https://example.test/mcp',
  }, {
    storageDir, probeClient: async () => ({}), diagnose: async () => ({}),
    fetch: async () => Response.json({ value: 'windows_test_fixture', projectId, workspaceId }),
  });
  const { directory, manifest } = await loadInstallation(root, { storageDir });
  const credential = await readFile(manifest.credentialPath);
  await windowsPrivateAcl(storageDir, { directory: true });
  await windowsPrivateAcl(manifest.credentialPath);

  // Seed the exact old Windows command (identical from 0.6.11 through 0.7.4)
  // and its receipts so the CLI must write both the project and private state.
  const hooksPath = join(root, '.claude/settings.json'), hooks = await json(hooksPath);
  const statePath = join(directory, 'skills.json'), state = await json(statePath);
  const version = manifest.runtimeVersion;
  const mcpPath = join(root, '.mcp.json'), mcp = await json(mcpPath);
  mcp.mcpServers.foundocs.args[1] = 'foundocs@0.7.4';
  await writeFile(mcpPath, JSON.stringify(mcp));
  await writeFile(join(directory, 'installation.json'), JSON.stringify({ ...manifest, runtimeVersion: '0.7.4' }));
  for (const event of ['UserPromptSubmit', 'Stop']) {
    const group = hooks.hooks[event][0];
    group.hooks[0].command = oldCommand(client, projectId);
    state['episode' + event + 'Hook'].installedHash = digest(JSON.stringify(group));
  }
  await writeFile(hooksPath, JSON.stringify(hooks));
  await writeFile(statePath, JSON.stringify(state));

  const update = () => JSON.parse(execFileSync(process.execPath, [
    fileURLToPath(new URL('../src/cli.mjs', import.meta.url)), 'update', '--root', root,
  ], { env: { ...process.env, FOUNDOCS_SETUP_HOME: storageDir }, encoding: 'utf8' }));
  assert.equal(update().credentialRetained, true);
  assert.equal((await json(mcpPath)).mcpServers.foundocs.args[1], 'foundocs@' + version);
  for (const groups of Object.values((await json(hooksPath)).hooks)) {
    assert.equal(groups[0].hooks[0].command, episodeHookCommand(client, projectId));
  }
  assert.deepEqual(update().changedFiles, []);
  assert.deepEqual(await readFile(manifest.credentialPath), credential);
  await windowsPrivateAcl(join(directory, 'installation.json'));
  await windowsPrivateAcl(statePath);

  const inherited = join(storageDir, 'inherited');
  await writeFile(inherited, 'fixture');
  await assert.rejects(windowsPrivateAcl(inherited));
  await windowsPrivateAcl(inherited, { apply: true });
  await windowsPrivateAcl(inherited);
});
