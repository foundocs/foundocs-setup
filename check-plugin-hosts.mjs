// Local smoke check with disposable host profiles. No model or sign-in calls.
import { execFileSync, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('.', import.meta.url));
const name = 'foundocs@foundocs';
const skills = ['foundocs', 'foundocs-capture-episode', 'foundocs-capture-knowledge', 'foundocs-initial-import'];
const { version } = JSON.parse(readFileSync(join(root, 'plugins/foundocs/plugin.json')));
const home = mkdtempSync(join(tmpdir(), 'foundocs-plugin-check-'));
const env = {
  HOME: home, PATH: process.env.PATH, CODEX_HOME: join(home, 'codex'),
  CLAUDE_CONFIG_DIR: join(home, 'claude'), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
};
const run = (command, ...args) => execFileSync(command, args, { cwd: home, env, timeout: 30000, encoding: 'utf8' });

// An enabled plugin can still have an invalid server declaration. Inspect the
// actual inventory loaded by Codex, using the same JSON-RPC API as the desktop.
async function inventory() {
  const cli = spawn('codex', ['app-server'], { env, cwd: home, stdio: ['pipe', 'pipe', 'inherit'] });
  const timer = setTimeout(() => cli.kill(), 15000);
  const send = msg => cli.stdin.write(JSON.stringify(msg) + '\n');
  try {
    send({ id: 0, method: 'initialize', params: {
      clientInfo: { name: 'foundocs_plugin_check', version }, capabilities: { experimentalApi: true },
    } });
    for await (const line of createInterface({ input: cli.stdout })) {
      const response = JSON.parse(line);
      if (response.error) throw Error(response.error.message);
      if (response.id === 0) {
        send({ method: 'initialized' });
        send({ id: 1, method: 'plugin/read', params: {
          marketplacePath: join(root, '.agents/plugins/marketplace.json'), pluginName: 'foundocs',
        } });
      }
      if (response.id === 1) return response.result.plugin;
    }
    throw Error('No response to plugin/read');
  } finally {
    cli.stdin.end();
    clearTimeout(timer);
    cli.kill();
  }
}

try {
  mkdirSync(env.CODEX_HOME);
  mkdirSync(env.CLAUDE_CONFIG_DIR);
  console.log(run('codex', '--version').trim());
  run('codex', 'plugin', 'marketplace', 'add', root, '--json');
  const installed = JSON.parse(run('codex', 'plugin', 'add', name, '--json'));
  assert.equal(installed.pluginId, name);
  assert.equal(installed.version, version);
  const plugin = await inventory();
  assert.equal(plugin.summary.enabled, true);
  assert.deepEqual(plugin.mcpServers, ['foundocs']);
  assert.deepEqual(plugin.skills.filter(s => s.enabled).map(s => s.name).sort(), skills.map(s => 'foundocs:' + s));
  console.log('Codex loaded all four skills and the Foundocs server.');

  console.log(run('claude', '--version').trim());
  run('claude', 'plugin', 'validate', root, '--strict');
  run('claude', 'plugin', 'validate', join(root, 'plugins/foundocs'), '--strict');
  run('claude', 'plugin', 'marketplace', 'add', '--scope', 'local', root);
  run('claude', 'plugin', 'install', '--scope', 'local', name);
  const local = JSON.parse(readFileSync(join(home, '.claude/settings.local.json')));
  assert.ok(local.extraKnownMarketplaces.foundocs);
  assert.equal(local.enabledPlugins[name], true);
  const details = run('claude', 'plugin', 'details', name);
  console.log(details);
  assert.ok(details.includes('foundocs ' + version));
  assert.match(details, /MCP servers \(1\)\s+foundocs/);
  const [, names] = details.match(/Skills \(4\)\s+([^\n]+)/) ?? [];
  assert.deepEqual(names?.split(', ').sort(), skills);
} finally {
  rmSync(home, { recursive: true, force: true });
}
