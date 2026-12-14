// Run from a trusted checkout with its own npm pack tarball. Never ship this probe.
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import metadata from '../package.json' with { type: 'json' };

const origin = 'https://api.staging.foundocs.com';

export function stagingInput(input) {
  if (input?.version !== 1 || !input.projectId || !input.code ||
      input.exchangeUrl !== origin + '/api/setup/exchange' || input.mcpUrl !== origin + '/mcp') {
    throw new Error('Expected project installation JSON for Foundocs staging.');
  }
  return { ...input, client: input.client ?? 'generic' };
}

function check(file, input) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'foundocs-stage-')));
  const root = join(base, 'project');
  const env = { ...process.env, HOME: base, CODEX_HOME: join(base, '.codex-home'),
    CLAUDE_CONFIG_DIR: join(base, '.claude-home'), GEMINI_CLI_HOME: join(base, '.gemini-home'),
    FOUNDOCS_SETUP_HOME: join(base, 'private'), npm_config_cache: join(base, 'npm-cache') };
  for (const key of Object.keys(env)) {
    if (/^(FOUNDOCS|STEERDOCS)_(API_KEY|PROJECT_ID|WORKSPACE_ID)$/.test(key)) delete env[key];
  }
  const run = (cmd, args, stdin) => {
    const result = spawnSync(cmd, args, { cwd: root, env, input: stdin, encoding: 'utf8', timeout: 90000 });
    if (result.status !== 0) throw new Error('Command failed');
    return result.stdout;
  };
  try {
    mkdirSync(root);
    run('npm', ['install', '--prefix', root, '--ignore-scripts', '--no-audit', '--no-fund',
      '--no-save', '--package-lock=false', file]);
    const pkg = join(root, 'node_modules', 'foundocs');
    const info = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'));
    if (info.name !== metadata.name || info.version !== metadata.version) throw new Error('Wrong build');
    const cli = (cmd, stdin) => JSON.parse(run(process.execPath,
      [join(pkg, 'src/cli.mjs'), cmd, '--root', root], stdin));
    const install = cli('install', JSON.stringify(input));
    const doctor = cli('doctor');
    if ([install, doctor].some(r => r.diagnostic?.status !== 'diagnostic_passed')) throw new Error('Diagnostic failed');
    const launcher = join(env.FOUNDOCS_SETUP_HOME, 'bin/foundocs');
    const args = ['--root', root, '--client', input.client];
    const rules = JSON.parse(run(launcher, [info.version, 'call', ...args, '--rules']));
    const binding = join(root, 'foundocs.json');
    writeFileSync(binding, JSON.stringify({ ...JSON.parse(readFileSync(binding, 'utf8')), experimental: true }));
    const result = JSON.parse(run(launcher, [info.version, 'context', ...args, '--compact', '프로젝트 개요']));
    if (!rules.ok || !result.result?.ok) throw new Error('Missing tools');
    const { route, weak, items } = result.result.data;
    if (!['keyword', 'semantic', 'hybrid'].includes(route) || !Array.isArray(items)) throw new Error('Unexpected search format');
    console.log(JSON.stringify({ version: info.version, origin, install: 'PASS', doctor: 'PASS', rules: 'PASS',
      route, weak, excerpts: items.length }));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3 || !process.argv[2].endsWith('.tgz') || process.stdin.isTTY) throw new Error();
    check(resolve(process.argv[2]), stagingInput(JSON.parse(readFileSync(0, 'utf8'))));
  } catch {
    // Suppress child diagnostics, source paths, credentials and project text.
    console.error('Staging check failed. Use the local .tgz and staging project JSON on stdin. Check the staging key before retrying.');
    process.exitCode = 1;
  }
}
