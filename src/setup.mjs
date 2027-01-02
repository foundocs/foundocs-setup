import { interactive } from './bot-profile.mjs';
import packageInfo from '../package.json' with { type: 'json' };
import { installLauncher, launcherPath } from './launcher.mjs';
import { constants } from 'node:fs';
import { access, chmod, lstat, mkdir, mkdtemp, open, readFile, realpath, rename, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { readCredential, windowsPrivateAcl } from './auth.mjs';
import { legacy, legacyInstructions } from './legacy-compat.mjs';
import { assetText, clientSkillRoots, isClient, isCliOnly, isNeutralClient, knowledgePolicy, skillAssets, experimentalSearch, feedbackEnabled } from './skill-assets.mjs';
import { newer } from '../skills/foundocs/scripts/check-update.mjs';

const exec = promisify(execFile);
const PACKAGE_VERSION = packageInfo.version;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const START = '<!-- foundocs:setup:start -->';
const END = '<!-- foundocs:setup:end -->';
const AUTH_SOURCE = fileURLToPath(new URL('./auth.mjs', import.meta.url));
const COMPAT_SOURCE = fileURLToPath(new URL('./legacy-compat.mjs', import.meta.url));
const BRIDGE_SOURCE = fileURLToPath(new URL('../dist/bridge.mjs', import.meta.url));
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const digest = (value) => createHash('sha256').update(value).digest('hex');
const plainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export class SetupError extends Error {
  constructor(stage, message, details = {}) { super(message); this.stage = stage; this.details = details; }
}
const fail = (stage, message, details) => { throw new SetupError(stage, message, details); };

export function validateInput(input) {
  if (!plainObject(input) || input.version !== 1 || !isClient(input.client)) fail('input', 'Unsupported installation input.');
  for (const key of ['projectId', 'workspaceId', 'attemptId']) if (!UUID.test(input[key])) fail('input', `A UUID ${key} is required.`);
  if (typeof input.code !== 'string' || input.code.length < 16 || input.code.length > 512 || /\s/.test(input.code)) fail('input', 'A valid one-time connection code is required.');
  validateUrl(input.exchangeUrl); validateUrl(input.mcpUrl);
  return input;
}

export function validateUrl(value) {
  let url;
  try { url = new URL(value); } catch { fail('input', 'A valid public endpoint URL is required.'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash) fail('input', 'Endpoints require HTTPS (HTTP only on loopback), without credentials, query or fragment.');
  return url;
}

export function shellQuote(value) {
  if (/[\0\r\n]/.test(value)) fail('preflight', 'Paths cannot contain line breaks or NUL.');
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function helperCommand(args, platform = process.platform) {
  for (const arg of args) if (/[\0\r\n]/.test(arg)) fail('preflight', 'Paths cannot contain line breaks or NUL.');
  if (platform !== 'win32') return args.map(shellQuote).join(' ');
  // The outer command has no user path quoting: both cmd.exe and bash pass
  // ASCII base64 unchanged; PowerShell safely invokes the actual absolute paths.
  const command = `& ${args.map((arg) => `'${arg.replaceAll("'", "''")}'`).join(' ')}; exit $LASTEXITCODE`;
  return `powershell.exe -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(command, 'utf16le').toString('base64')}`;
}

// Frozen command signatures for retiring older installations, including shared checkouts.
export function sessionHookCommand(client, projectId) {
  const prefix = client === 'codex' ? '.agents' : '.claude';
  const code = `const fs=require('node:fs'),p=require('node:path'),{spawnSync}=require('node:child_process');try{let r=fs.realpathSync(process.cwd());for(;;){const a=p.join(r,'foundocs.json'),b=p.join(r,'steerdocs.json');if(fs.existsSync(a)||fs.existsSync(b)){const c=JSON.parse(fs.readFileSync(fs.existsSync(a)?a:b,'utf8'));if(c.project_id!==${JSON.stringify(projectId)})break;spawnSync(process.execPath,[p.join(r,${JSON.stringify(prefix)},'skills/foundocs/scripts/session-start.mjs'),'--root',r],{cwd:r,stdio:['inherit','inherit','ignore'],timeout:55000});break;}if(fs.existsSync(p.join(r,'.git'))||p.dirname(r)===r)break;r=p.dirname(r);}}catch{}`;
  return helperCommand(['node', '-e', code]);
}

function episodeHookArgs(client, projectId, separateArgs) {
  const prefix = client === 'codex' ? '.agents' : '.claude';
  const code = `const fs=require('node:fs'),p=require('node:path'),{spawnSync}=require('node:child_process');try{let r=fs.realpathSync(process.cwd());for(;;){const a=p.join(r,'foundocs.json');if(fs.existsSync(a)){const c=JSON.parse(fs.readFileSync(a,'utf8'));if(c.project_id!==${separateArgs ? 'process.argv[1]' : JSON.stringify(projectId)})break;spawnSync(process.execPath,[p.join(r,${separateArgs ? 'process.argv[2]' : JSON.stringify(prefix)},'skills/foundocs/scripts/episode-checkpoint.mjs'),'hook','--root',r],{cwd:r,stdio:['inherit','inherit','ignore'],timeout:3000});break;}if(fs.existsSync(p.join(r,'.git'))||p.dirname(r)===r)break;r=p.dirname(r);}}catch{}`;
  return separateArgs ? ['node', '-e', code, projectId, prefix] : ['node', '-e', code];
}

export function episodeHookCommand(client, projectId, platform = process.platform) {
  // The last Windows release passed the project ID and prefix as separate arguments.
  return helperCommand(episodeHookArgs(client, projectId, platform === 'win32'), platform);
}

function persistenceHint(client) {
  return client === 'grok-bot'
    ? 'Grok Bot does not automatically read AGENTS.md. Save these instructions in your own project memory or skill.'
    : 'Save these instructions where your environment persists project instructions.';
}

const projectRecall = 'For project recall, query Foundocs first. Consult built-in memory only for gaps after a successful lookup, never to bypass access errors.';

export function neutralGuidance(client) {
  return `${preRecallGuidance(client)} ${projectRecall}`;
}

function preRecallGuidance(client) {
  return `${persistenceHint(client)} Skip Foundocs for self-contained work including routine Git. For explicit requests, relevant team rules or history, and meaningful recording, read .foundocs/skills/foundocs/SKILL.md and use --client ${client}. Check docs at feature start and before commits. Capture durable knowledge, discussion closures and deliveries per policy.`;
}

// Exact pre-on-demand install text. Never infer ownership from a partial match.
function previousNeutralGuidance(client) {
  return `${persistenceHint(client)} Follow them for all future work in this project. Read the skill files directly under .foundocs/skills/ and run the CLI with --client ${client}. Check Foundocs documents before starting project work. Record decisions and reusable learnings. Record one episode when a discussion concludes or work is delivered.`;
}

const neutralSkills = [
  ['Project CLI and document lookup', '.foundocs/skills/foundocs/SKILL.md'],
  ['Knowledge capture', '.foundocs/skills/foundocs-capture-knowledge/SKILL.md'],
  ['Episode capture', '.foundocs/skills/foundocs-capture-episode/SKILL.md'],
  ['Initial import', '.foundocs/skills/foundocs-initial-import/SKILL.md'],
  ['Dreaming', '.foundocs/skills/foundocs/references/dreaming.md'],
];

function neutralGuide(client, guidance = neutralGuidance) {
  const links = neutralSkills.map(([label, path]) => `- [${label}](${path})`).join('\n');
  return `# Foundocs\n\n${guidance(client)}\n\n${links}\n`;
}

async function projectGuide(root, client) {
  const path = join(root, 'FOUNDOCS.md');
  if (isNeutralClient(client)) {
    const before = await textFile(path);
    // Only replace an exact installer template. Team edits take precedence.
    if (before !== null && !['grok-bot', 'generic'].some(name =>
      before === neutralGuide(name) || before === neutralGuide(name, preRecallGuidance) || before === neutralGuide(name, previousNeutralGuidance))) return [];
    return [{ path, before, after: neutralGuide(client), mode: before === null ? 0o644 : (await lstat(path)).mode & 0o777 }];
  }
  try {
    if (!(await lstat(path)).isFile()) fail('preflight', 'FOUNDOCS.md must be a regular file.', { path });
    return [];
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const after = assetText('templates/FOUNDOCS.md');
  return [{ path, before: null, after, mode: 0o644 }];
}

export function instructions(client) {
  if (!client) return '## Foundocs\n\nBefore using Foundocs, read the team rules in FOUNDOCS.md beside this AGENTS.md. Read foundocs.json beside this governing AGENTS.md, validate its UUID project_id and pass it to every Foundocs call. If that exact configuration is missing or invalid, stop and ask; never search for a replacement. Run update-skills before document or knowledge work to install the Foundocs procedures.';
  const policy = `## Foundocs\n\n${knowledgePolicy(client)}`;
  return client === 'claude' ? policy : `${policy}\n- ${projectRecall}`;
}

// Project installs import AGENTS.md. Workspace links keep the entire policy in CLAUDE.md.
const claudeRecall = 'For project knowledge, decisions and history, query Foundocs first, even when Claude auto memory is already in context. Only if a successful lookup leaves gaps, consult Claude auto memory for those gaps. Prefer Foundocs on conflicts. Never use memory to bypass missing bindings or access errors.';

function claudeInstructions(configName) {
  return `Follow @AGENTS.md here. Use ${configName} for Foundocs. Read FOUNDOCS.md before changes or review.\n\n${claudeRecall}`;
}

export function markedBlock(existing, content, oldFormat = false) {
  const targetStart = oldFormat ? legacy.start : START, targetEnd = oldFormat ? legacy.end : END;
  const block = `${targetStart}\n${content}\n${targetEnd}`;
  const current = existing.includes(START) || existing.includes(END);
  const historical = existing.includes(legacy.start) || existing.includes(legacy.end);
  if (current && historical) fail('preflight', 'Mixed installation instruction markers; repair them before retrying.');
  const start = historical ? legacy.start : START, end = historical ? legacy.end : END;
  const starts = existing.split(start).length - 1, ends = existing.split(end).length - 1;
  if (starts !== ends || starts > 1 || (starts === 1 && existing.indexOf(start) > existing.indexOf(end))) fail('preflight', 'Malformed or duplicate Foundocs instruction markers; repair them before retrying.');
  if (!starts) return `${existing}${existing && !existing.endsWith('\n') ? '\n' : ''}${existing ? '\n' : ''}${block}\n`;
  return existing.slice(0, existing.indexOf(start)) + block + existing.slice(existing.indexOf(end) + end.length);
}

export async function textFile(path) {
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink()) fail('preflight', 'Configuration must be a regular file.', { path });
    if (stat.size > 2 * 1024 * 1024) fail('preflight', 'Configuration exceeds the 2 MiB safety limit.', { path });
    return await readFile(path, 'utf8');
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export function parseJson(text, path) {
  let value;
  try { value = JSON.parse(text); } catch { fail('preflight', 'Malformed JSON; existing content was preserved.', { path }); }
  if (!plainObject(value)) fail('preflight', 'Configuration must be a JSON object.', { path });
  return value;
}

export async function canonicalRoot(root) {
  if (!isAbsolute(root)) fail('preflight', '--root must be an absolute project directory.');
  let canonical;
  try { canonical = await realpath(root); if (!(await lstat(canonical)).isDirectory()) throw new Error(); }
  catch { fail('preflight', 'Project root does not exist or is inaccessible.'); }
  await access(canonical, constants.R_OK | constants.W_OK);
  return canonical;
}

export async function checkGitRoot(root) {
  let reported;
  try { reported = (await exec('git', ['-C', root, 'rev-parse', '--show-toplevel'], { timeout: 5000 })).stdout.trim(); }
  catch { return; } // Git is optional for a plain project directory.
  if (await realpath(reported) !== root) fail('preflight', 'The selected root differs from the Git root. Confirm the governing project root; use the manual guide for an intentionally nested project.', { root, gitRoot: reported });
}

export async function safeParent(root, path) {
  const rel = relative(root, path);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) fail('preflight', 'Configuration is outside the project root.');
  let current = root;
  for (const part of relative(root, dirname(path)).split(sep).filter(Boolean)) {
    current = join(current, part);
    try { if (!(await lstat(current)).isDirectory() || (await lstat(current)).isSymbolicLink()) fail('preflight', 'Configuration parent must be a real directory.', { path: current }); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

export async function storageBase(options, root) {
  const explicit = options.storageDir ?? process.env.FOUNDOCS_SETUP_HOME ?? process.env[legacy.homeEnv];
  if (explicit !== undefined) return explicit;
  const home = options.homeDir ?? homedir();
  const current = join(home, '.local', 'share', 'foundocs', 'setup');
  const historical = join(home, '.local', 'share', legacy.name, 'setup');
  const existing = [];
  for (const base of [current, historical]) {
    if (await textFile(join(base, 'projects', digest(root), 'installation.json')) !== null) existing.push(base);
  }
  if (existing.length > 1) fail('preflight', 'Multiple private installations exist for this root. Select FOUNDOCS_SETUP_HOME explicitly; no credentials were moved.');
  return existing[0] ?? current;
}

export async function privateDirectory(path) {
  // Reject symlink ancestors before creating or reading credentials.
  let current = path;
  while (dirname(current) !== current) {
    try { const st = await lstat(current); if (st.isSymbolicLink() || !st.isDirectory()) fail('preflight', 'Private storage must not contain symlinks.'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    current = dirname(current);
  }
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') {
    try { await windowsPrivateAcl(path, { directory: true, apply: true }); }
    catch { fail('preflight', 'Windows private storage ACL could not be verified. Check PowerShell and filesystem permissions. No code was exchanged.'); }
    return;
  }
  await chmod(path, 0o700);
  const stat = await lstat(path);
  if ((stat.mode & 0o077) || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) fail('preflight', 'Private storage is not owned exclusively by the current user.');
}

export async function atomicWrite(path, content, mode = 0o600) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  let handle;
  try {
    handle = await open(temporary, 'wx', mode);
    if (process.platform === 'win32' && mode === 0o600) await windowsPrivateAcl(temporary, { apply: true });
    await handle.writeFile(content); await handle.sync(); await handle.close(); handle = null;
    await rename(temporary, path);
  } finally { if (handle) await handle.close(); await rm(temporary, { force: true }); }
}

async function run(client, args, options = {}) {
  try { return await exec(client, args, { timeout: 20000, maxBuffer: 4 * 1024 * 1024, ...options }); }
  catch { fail('preflight', `${client} must be installed locally and support project stdio MCP configuration. Update the client or use the manual guide.`); }
}

export async function probeClient(client) {
  if (isCliOnly(client)) return { client, helper: 'tool_cli', platform: process.platform };
  const version = (await run(client, ['--version'])).stdout.trim();
  if (client === 'codex') {
    const { stdout } = await run('codex', ['-c', `mcp_servers.foundocs_setup_probe.command=${JSON.stringify(process.execPath)}`, '-c', 'mcp_servers.foundocs_setup_probe.args=["--version"]', 'mcp', 'get', 'foundocs_setup_probe', '--json']);
    let config; try { config = JSON.parse(stdout); } catch { fail('preflight', 'Codex MCP configuration inspection failed.'); }
    if (config.transport?.type !== 'stdio' || config.transport.command !== process.execPath || config.transport.args?.[0] !== '--version') fail('preflight', 'This Codex version does not support the local MCP authentication adapter. Update Codex first.');
  } else {
    const directory = await mkdtemp(join(tmpdir(), 'foundocs-client-probe-'));
    const options = { cwd: directory, env: { ...process.env, CLAUDE_CONFIG_DIR: join(directory, 'home') } };
    try {
      const configuration = { type: 'stdio', command: 'npx', args: ['--version'] };
      await run('claude', ['mcp', 'add-json', '--scope', 'project', 'foundocs_setup_probe', JSON.stringify(configuration)], options);
      const saved = parseJson(await readFile(join(directory, '.mcp.json'), 'utf8'), '.mcp.json');
      if (!sameConfig(saved.mcpServers?.foundocs_setup_probe, configuration)) fail('preflight', 'Claude Code did not preserve stdio MCP configuration. Update Claude Code first.');
      let rejected = false;
      try { await exec('claude', ['mcp', 'add-json', '--scope', 'project', 'foundocs_invalid_probe', JSON.stringify({ ...configuration, args: 123 })], { ...options, timeout: 20000 }); }
      catch { rejected = true; }
      if (!rejected) fail('preflight', 'Claude Code does not validate stdio arguments. Update Claude Code first.');
    } finally { await rm(directory, { recursive: true, force: true }); }
  }
  return { client, version, helper: 'stdio_auth_bridge', platform: process.platform };
}

function sameConfig(a, b) {
  const canonical = value => Array.isArray(value) ? value.map(canonical)
    : plainObject(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

// Published portable runtimes before 0.3.19 did not forward the episode opt-out.
// Keep historical requirements fixed; new environment fields need a version boundary.
const PRE_EPISODE_RUNTIME_ENV = ['FOUNDOCS_SETUP_HOME', 'FOUNDOCS_API_KEY', 'FOUNDOCS_PROJECT_ID', 'FOUNDOCS_WORKSPACE_ID', 'STEERDOCS_SETUP_HOME', 'STEERDOCS_API_KEY', 'STEERDOCS_PROJECT_ID', 'STEERDOCS_WORKSPACE_ID'];
export const RUNTIME_ENV = [PRE_EPISODE_RUNTIME_ENV[0], 'FOUNDOCS_EPISODES', ...PRE_EPISODE_RUNTIME_ENV.slice(1)];

export function portableTransport(projectId, version = PACKAGE_VERSION, client = 'codex') {
  const packageName = newer('0.7.0', version) ? '@foundocs/foundocs-setup' : 'foundocs';
  const stdio = { command: 'npx', args: ['--yes', `${packageName}@${version}`, 'mcp', '--project-id', projectId] };
  if (client === 'gemini') return stdio;
  if (client === 'claude') return { type: 'stdio', ...stdio };
  return { ...stdio, env_vars: [...RUNTIME_ENV], startup_timeout_sec: 60 };
}

function transportOf(server) { return server && { command: server.command, args: server.args }; }

export function portableVersion(server, projectId, client = 'codex') {
  if (!plainObject(server) || server.command !== 'npx' || !Array.isArray(server.args) || server.args.length !== 5) return null;
  if (server.cwd !== undefined || server.env !== undefined || server.url !== undefined || server.headersHelper !== undefined) return null;
  const version = /^(?:foundocs|@foundocs\/foundocs-setup)@((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/.exec(server.args[1])?.[1];
  if (!version || !sameConfig(transportOf(server), transportOf(portableTransport(projectId, version, client)))) return null;
  if (client === 'gemini') {
    if (newer('0.6.0', version) || !sameConfig(server, portableTransport(projectId, version, client))) return null;
    return version;
  }
  const [major, minor, patch] = version.split('.').map(Number);
  if (major === 0 && (minor < 3 || (minor === 3 && patch < (client === 'claude' ? 5 : 4)))) return null;
  const requiredEnv = newer('0.3.19', version) ? PRE_EPISODE_RUNTIME_ENV : RUNTIME_ENV;
  if (client === 'claude' ? server.type !== 'stdio' : (!Array.isArray(server.env_vars) || !requiredEnv.every(name => server.env_vars.includes(name)))) return null;
  return version;
}

const clientConfigName = client => ({ claude: '.mcp.json', codex: '.codex/config.toml', gemini: '.gemini/settings.json' })[client];
const clientServers = (text, client) => client === 'codex' ? parseToml(text).mcp_servers : parseJson(text, clientConfigName(client)).mcpServers;
const oldTransportOf = (server, client) => client === 'claude' && server ? { type: server.type, url: server.url, headersHelper: server.headersHelper } : transportOf(server);

function matchesLegacyTransport(server, manifest) {
  if (manifest.client === 'codex') return isAbsolute(server?.command ?? '') && sameConfig(server?.args, [join(dirname(manifest.helperPath), 'bridge-v1.mjs'), manifest.credentialPath, manifest.projectId, manifest.workspaceId, manifest.mcpUrl]);
  if (server?.type !== 'http' || server.url !== manifest.mcpUrl || typeof server.headersHelper !== 'string') return false;
  const args = [manifest.helperPath, '--headers', manifest.credentialPath, manifest.projectId, manifest.workspaceId];
  const suffix = ' ' + helperCommand(args, 'linux');
  if (server.headersHelper.endsWith(suffix)) {
    const first = server.headersHelper.slice(0, -suffix.length);
    if (first.startsWith("'") && first.endsWith("'")) {
      const node = first.slice(1, -1).replaceAll("'\\''", "'");
      if (isAbsolute(node) && server.headersHelper === helperCommand([node, ...args], 'linux')) return true;
    }
  }
  const encoded = /^powershell\.exe -NoProfile -NonInteractive -EncodedCommand ([A-Za-z0-9+/=]+)$/.exec(server.headersHelper)?.[1];
  if (!encoded) return false;
  const script = Buffer.from(encoded, 'base64').toString('utf16le');
  const first = /^& '((?:[^']|'')*)' /.exec(script)?.[1];
  const node = first?.replaceAll("''", "'");
  return typeof node === 'string' && isAbsolute(node) && server.headersHelper === helperCommand([node, ...args], 'win32');
}

function unsafeLegacyOverrides(server, client) {
  return server?.cwd !== undefined || server?.env !== undefined || (client === 'claude'
    ? ['command', 'args', 'headers', 'oauth', 'auth'].some(key => server?.[key] !== undefined)
    : server?.url !== undefined);
}

// Only exact manifest-scoped transports recorded as installer output may migrate.
async function recordedTransport(root, directory, manifest) {
  const previous = manifest.previousTransport;
  if (matchesLegacyTransport(previous, manifest)) return oldTransportOf(previous, manifest.client);
  const text = await textFile(join(directory, 'rollback.json'));
  if (text === null) return null;
  const journal = parseJson(text, 'rollback.json');
  if (journal.root !== root || !Array.isArray(journal.entries)) fail('preflight', 'Invalid rollback journal.');
  const entry = journal.entries.find(entry => entry.path === join(root, clientConfigName(manifest.client)));
  if (!entry) return null;
  for (const [source, candidate] of [['after', entry.after], ['before', entry.before]]) {
    if (typeof candidate !== 'string') continue;
    let servers; try { servers = clientServers(candidate, manifest.client); } catch { continue; }
    for (const name of ['foundocs', legacy.name]) {
      const server = servers?.[name];
      if ((source === 'after' || sameConfig(oldTransportOf(server, manifest.client), previous)) && matchesLegacyTransport(server, manifest)) return oldTransportOf(server, manifest.client);
    }
  }
  return null;
}

// Edit standalone assignments only; retain unrelated tables, custom server
// settings, and comments. Reject unusual TOML forms instead of reserializing.
function replaceTransport(text, oldName, newName, desired, path) {
  const lines = text.split(/(?<=\n)/);
  const heading = new RegExp(`^\\s*\\[mcp_servers\\.${oldName}\\]\\s*(?:#[^\\n]*)?(?:\\n)?$`);
  const start = lines.findIndex(line => heading.test(line));
  if (start < 0) fail('preflight', 'Use a standalone MCP server table before migration; existing TOML was preserved.', { path });
  let end = start + 1;
  while (end < lines.length && !/^\s*\[/.test(lines[end])) end++;
  const original = parseToml(text).mcp_servers[oldName];
  const body = lines.slice(start + 1, end);
  if (original.cwd !== undefined || original.env !== undefined || original.url !== undefined) fail('preflight', 'Custom cwd, env or URL overrides must be reconciled before migration; existing configuration was preserved.', { path });
  if (original.env_vars !== undefined && !Array.isArray(original.env_vars)) fail('preflight', 'MCP env_vars must be an array.', { path });
  const envVars = [...new Set([...(original.env_vars ?? []), ...RUNTIME_ENV])];
  desired = { ...desired, env_vars: envVars };
  for (const key of ['command', 'args', ...(original.env_vars ? ['env_vars'] : [])]) {
    const index = body.findIndex(line => new RegExp(`^\\s*${key}\\s*=`).test(line));
    if (index < 0) fail('preflight', 'MCP command and args must be standalone assignments before migration.', { path });
    let count = 1, value;
    for (; index + count <= body.length; count++) {
      try { value = parseToml(body.slice(index, index + count).join('')); if (Object.hasOwn(value, key)) break; } catch {}
    }
    if (!value || !sameConfig(value[key], original[key])) fail('preflight', 'MCP assignment cannot be migrated safely.', { path });
    const comments = body.slice(index, index + count).flatMap(line => {
      // Comments outside quoted strings survive replacement, including multiline arrays.
      let quote = null, escaped = false;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (escaped) { escaped = false; continue; }
        if (quote === '"' && c === '\\') { escaped = true; continue; }
        if (quote) { if (c === quote) quote = null; continue; }
        if (c === '"' || c === "'") quote = c;
        else if (c === '#') return [line.slice(i).replace(/\r?\n$/, '') + '\n'];
      }
      return [];
    });
    body.splice(index, count, ...comments, `${key} = ${JSON.stringify(desired[key])}\n`);
  }
  if (body.length && !body.at(-1).endsWith('\n')) body[body.length - 1] += '\n';
  if (!Object.hasOwn(original, 'env_vars')) body.push(`env_vars = ${JSON.stringify(envVars)}\n`);
  if (!Object.hasOwn(original, 'startup_timeout_sec')) body.push('startup_timeout_sec = 60\n');
  const after = [...lines.slice(0, start), lines[start].replace(`[mcp_servers.${oldName}]`, `[mcp_servers.${newName}]`), ...body, ...lines.slice(end)].join('');
  const expected = { ...original, ...transportOf(desired), env_vars: envVars, startup_timeout_sec: original.startup_timeout_sec ?? desired.startup_timeout_sec };
  const parsed = parseToml(after);
  if (!sameConfig(parsed.mcp_servers?.[newName], expected) || (oldName !== newName && parsed.mcp_servers?.[oldName])) fail('preflight', 'TOML migration verification failed; existing content was preserved.', { path });
  return after;
}

export async function migrate(rootPath, options = {}) {
  const { root, directory, manifest } = await loadInstallation(rootPath, options);
  if (isCliOnly(manifest.client)) return updateInstallation(root, options);
  await checkGitRoot(root);
  return withLock(directory, async () => {
    if (await installedFormat(root, manifest)) fail('preflight', 'First rerun install to migrate the historical project configuration.');
    const { validateInstallation } = await import('./runtime.mjs');
    await validateInstallation(root, directory, manifest, options);
    const ownedTransport = await recordedTransport(root, directory, manifest);
    const entries = (await plan(root, manifest, manifest.credentialPath, manifest.helperPath, { owned: true, ownedTransport })).filter(entry => entry.path === join(root, clientConfigName(manifest.client)));
    const version = portableVersion(clientServers(entries[0].after, manifest.client).foundocs, manifest.projectId, manifest.client);
    const updated = { ...manifest, runtimeVersion: version, ...(ownedTransport ? { previousTransport: ownedTransport } : {}) };
    await atomicWrite(join(directory, 'installation.json'), json(updated));
    const changes = await applyProjectChanges(root, directory, entries);
    return { ok: true, status: changes.length ? 'migrated' : 'already_portable', changedFiles: changes.map(entry => entry.path), credentialRetained: true, next: 'Restart or reconnect the selected client MCP, then call get_project_context to verify the host connection.' };
  });
}

// Targeted runtime-only upgrade; the public update command also refreshes skills.
export async function upgradeRuntime(rootPath, options = {}) {
  const { root, directory, manifest } = await loadInstallation(rootPath, options);
  if (isCliOnly(manifest.client)) return updateInstallation(root, options);
  await checkGitRoot(root);
  return withLock(directory, async () => {
    if (await installedFormat(root, manifest)) fail('preflight', 'Migrate the historical project configuration first.');
    const { validateInstallation } = await import('./runtime.mjs');
    await validateInstallation(root, directory, manifest);
    const path = join(root, clientConfigName(manifest.client)), before = await textFile(path);
    const previousText = await textFile(join(directory, 'runtime-upgrade.json'));
    const previous = previousText ? parseJson(previousText, 'runtime-upgrade.json') : null;
    const server = clientServers(before, manifest.client).foundocs;
    const version = portableVersion(server, manifest.projectId, manifest.client);
    // Resume only an exactly journaled interrupted upgrade, never edited config.
    if (previous?.root === root && before === previous.afterConfig && sameConfig(manifest, previous.beforeManifest)) {
      await atomicWrite(join(directory, 'installation.json'), json(previous.afterManifest));
      return { ok: true, status: 'runtime_upgraded', version: previous.afterManifest.runtimeVersion, hostVerification: 'required' };
    }
    if (!version || version !== manifest.runtimeVersion) fail('preflight', 'Runtime configuration is not the recorded portable transport. Preserve edits; migrate legacy transports or reconcile the conflict first.');
    if (!newer(PACKAGE_VERSION, version)) return { ok: true, status: 'runtime_current', version };
    const desired = portableTransport(manifest.projectId, PACKAGE_VERSION, manifest.client);
    let after;
    if (manifest.client === 'codex') after = replaceTransport(before, 'foundocs', 'foundocs', desired, path);
    else { const config = parseJson(before, path); config.mcpServers.foundocs = { ...server, ...desired }; after = json(config); }
    const updated = { ...manifest, runtimeVersion: PACKAGE_VERSION };
    await atomicWrite(join(directory, 'runtime-upgrade.json'), json({ root, configPath: path, beforeConfig: before, afterConfig: after, beforeManifest: manifest, afterManifest: updated }));
    await applyProjectChanges(root, directory, [{ path, before, after, mode: (await lstat(path)).mode & 0o777 }]);
    await atomicWrite(join(directory, 'installation.json'), json(updated));
    return { ok: true, status: 'runtime_upgraded', version: PACKAGE_VERSION, credentialRetained: true, hostVerification: 'required', next: 'Run update to refresh skills and remove obsolete hooks, then reconnect MCP.' };
  });
}

export async function plan(root, input, credentialPath, helperPath, { oldFormat = false, owned = false, includeSkills = false, ownedTransport = null } = {}) {
  const entries = [];
  const add = async (name, transform) => {
    const path = join(root, name); await safeParent(root, path);
    const before = await textFile(path);
    let parent = dirname(path);
    while (true) {
      try { await access(parent, constants.R_OK | constants.W_OK); break; }
      catch (error) { if (error.code !== 'ENOENT') fail('preflight', 'Configuration directory is not writable.', { path: parent }); parent = dirname(parent); }
    }
    const after = transform(before, path);
    const mode = before === null ? 0o644 : (await lstat(path)).mode & 0o777;
    entries.push({ path, before, after, mode });
  };
  const configName = oldFormat ? legacy.config : 'foundocs.json';
  const serverName = oldFormat ? legacy.name : 'foundocs';
  const historicalPath = join(root, legacy.config);
  const historical = oldFormat ? null : await textFile(historicalPath);
  if (historical !== null && parseJson(historical, historicalPath).project_id !== input.projectId) {
    fail('preflight', 'Historical project_id differs. Existing configuration was preserved.', { path: historicalPath });
  }
  await add(configName, (text, path) => {
    if (text !== null) {
      const old = parseJson(text, path);
      if (old.project_id !== input.projectId) fail('preflight', 'Existing project_id differs. Confirm the project root and configuration before retrying.', { path });
      if (historical !== null && !sameConfig(old, parseJson(historical, historicalPath))) fail('preflight', 'Current and historical project configurations differ. Resolve the conflict before retrying.', { path });
      return text;
    }
    return historical ?? json({ project_id: input.projectId });
  });
  if (input.client === 'claude') {
    await add(clientConfigName(input.client), (text, path) => {
      const config = text === null ? {} : parseJson(text, path);
      if (config.mcpServers !== undefined && !plainObject(config.mcpServers)) fail('preflight', 'mcpServers must be an object.', { path });
      config.mcpServers ??= {};
      const old = config.mcpServers[serverName];
      const historicalServer = oldFormat ? undefined : config.mcpServers[legacy.name];
      if (historicalServer !== undefined && old !== undefined) fail('preflight', 'Both current and historical MCP servers exist. Preserve them and resolve the conflict.', { path });
      const existing = old ?? historicalServer;
      const existingName = old === undefined && historicalServer !== undefined ? legacy.name : serverName;
      const pinned = portableVersion(existing, input.projectId, input.client);
      const desired = portableTransport(input.projectId, pinned ?? input.runtimeVersion ?? PACKAGE_VERSION, input.client);
      if (existing !== undefined) {
        if (pinned && existingName === serverName) return text;
        if (pinned ? !owned : (!ownedTransport || !sameConfig(oldTransportOf(existing, 'claude'), ownedTransport) || unsafeLegacyOverrides(existing, 'claude'))) fail('preflight', 'An existing Foundocs MCP server is not a verified installer-owned transport. Preserve it and resolve the conflict before retrying.', { path });
        const { type, url, headersHelper, ...custom } = existing;
        config.mcpServers[serverName] = { ...custom, ...desired };
        if (existingName !== serverName) delete config.mcpServers[existingName];
      } else config.mcpServers[serverName] = desired;
      return json(config);
    });
  } else if (input.client === 'codex') {
    await add('.codex/config.toml', (text, path) => {
      let config;
      try { config = text === null ? {} : parseToml(text); } catch { fail('preflight', 'Malformed TOML; existing content was preserved.', { path }); }
      if (config.mcp_servers !== undefined && !plainObject(config.mcp_servers)) fail('preflight', 'mcp_servers must be a TOML table.', { path });
      const old = config.mcp_servers?.[serverName];
      const historicalServer = oldFormat ? undefined : config.mcp_servers?.[legacy.name];
      if (historicalServer !== undefined && old !== undefined) fail('preflight', 'Both current and historical MCP servers exist. Preserve them and resolve the conflict.', { path });
      const existing = old ?? historicalServer;
      const existingName = old === undefined && historicalServer !== undefined ? legacy.name : serverName;
      const pinned = portableVersion(existing, input.projectId);
      const desired = portableTransport(input.projectId, pinned ?? input.runtimeVersion ?? PACKAGE_VERSION);
      if (existing !== undefined) {
        if (pinned) {
          if (existingName === serverName) return text;
          if (!owned) fail('preflight', 'Historical MCP configuration is not owned by this installation.', { path });
          return replaceTransport(text, existingName, serverName, desired, path);
        }
        if (!ownedTransport || !sameConfig(transportOf(existing), ownedTransport)) fail('preflight', 'An existing Foundocs MCP server is not a verified installer-owned transport. Preserve it and resolve the conflict before retrying.', { path });
        return replaceTransport(text, existingName, serverName, desired, path);
      }
      const after = `${text ?? ''}${text?.endsWith('\n') ? '' : '\n'}\n${stringifyToml({ mcp_servers: { [serverName]: desired } })}`;
      try { const parsed = parseToml(after); if (!sameConfig(parsed.mcp_servers[serverName], desired)) throw new Error(); }
      catch { fail('preflight', 'TOML cannot be extended safely (possibly an inline mcp_servers table). Convert that table or use the manual guide.', { path }); }
      return after;
    });
  }
  entries.push(...await projectGuide(root, input.client));
  if (!isNeutralClient(input.client)) {
    const instructionText = oldFormat ? legacyInstructions(instructions(includeSkills ? input.client : undefined)) : instructions(includeSkills ? input.client : undefined);
    await add('AGENTS.md', text => markedBlock(text ?? '', instructionText, oldFormat));
    if (input.client === 'gemini') await add('GEMINI.md', text => markedBlock(text ?? '', '@./AGENTS.md'));
    if (input.client === 'claude') await add('CLAUDE.md', text => markedBlock(text ?? '', claudeInstructions(configName), oldFormat));
  }
  // Delete the historical config last: until all clients/instructions are switched,
  // interrupted migrations retain the file the old instructions still reference.
  if (historical !== null) await add(legacy.config, () => null);
  return entries;
}

function recovery(input) {
  return { attemptId: input.attemptId, ...(input.projectId ? { recoveryUrl: `/app/projects/${input.projectId}/agents` } : {}), recovery: 'Open this project’s integration guide, inspect this attempt, revoke only its installation key if issued, then copy a newly issued code. Lost key plaintext cannot be recovered.' };
}

export async function exchange(input, fetcher) {
  let response;
  try {
    response = await fetcher(input.exchangeUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ attemptId: input.attemptId, projectId: input.projectId, ...(input.projectId === null ? { workspaceId: input.workspaceId } : {}), code: input.code }), redirect: 'error', signal: AbortSignal.timeout(20000) });
  } catch { fail('exchange', 'Code exchange did not return a usable response. The code may have been consumed; do not retry blindly.', recovery(input)); }
  if (!response.ok) fail('exchange', `Code exchange was rejected (HTTP ${response.status}). Request a new code if expired, cancelled or consumed.`, recovery(input));
  let result;
  try { result = await response.json(); } catch { fail('exchange', 'Code exchange returned invalid data; recover this attempt from the integration guide.', recovery(input)); }
  // The server API follows the common { ok, data } envelope.
  if (result.ok === true && result.data) result = result.data;
  if (result.projectId !== input.projectId || result.workspaceId !== input.workspaceId || typeof result.value !== 'string' || !result.value || /[\r\n]/.test(result.value)) fail('exchange', 'Code exchange identity or credential validation failed.', recovery(input));
  return { value: result.value, projectId: input.projectId, workspaceId: input.workspaceId, attemptId: input.attemptId, mcpUrl: input.mcpUrl, keyId: result.key?.id };
}

function contextArgs(manifest) {
  return [manifest.runtimeVersion, 'call', '--root', manifest.root, '--client', manifest.client,
    '--name', 'get_project_context', '--json', JSON.stringify({ project_id: manifest.projectId })];
}

async function diagnoseCli(manifest, path) {
  async function runLauncher(args) {
    const windows = process.platform === 'win32';
    const { stdout } = await exec(windows ? 'powershell.exe' : path,
      windows ? ['-NoProfile', '-File', path, ...args] : args, { timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
    return JSON.parse(stdout);
  }
  try {
    const tools = await runLauncher([manifest.runtimeVersion, 'tools', '--root', manifest.root, '--client', manifest.client]);
    if (!Array.isArray(tools) || !tools.includes('get_project_context')) throw new Error();
    const result = await runLauncher(contextArgs(manifest));
    const content = Array.isArray(result) ? JSON.parse(result.find(part => part.type === 'text').text) : result;
    if (content.ok !== true || content.data?.project?.id !== manifest.projectId) throw new Error();
    return { status: 'diagnostic_passed', protocol: 'CLI tools/list, tools/call get_project_context',
      projectId: manifest.projectId, toolCount: tools.length, hostVerification: 'not_applicable' };
  } catch {
    fail('diagnostic', 'Pinned CLI diagnostic failed. Check the launcher, endpoint and project access, then rerun doctor.', { projectId: manifest.projectId });
  }
}

export async function diagnose(saved, credentialPath, options = {}) {
  if (isNeutralClient(saved.client)) return diagnoseCli(saved, launcherPath(await storageBase(options, saved.root)));
  let client;
  try {
    const key = await readCredential(credentialPath, saved.projectId, saved.workspaceId);
    const origin = validateUrl(saved.mcpUrl).origin;
    const guardedFetch = (url, init) => {
      if (new URL(typeof url === 'string' || url instanceof URL ? url : url.url).origin !== origin) throw new Error('Origin changed');
      return (options.fetch ?? fetch)(url, { ...init, redirect: 'error', signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000) });
    };
    client = new Client({ name: 'foundocs-setup-doctor', version: '0.2.0' });
    const transport = new StreamableHTTPClientTransport(new URL(saved.mcpUrl), { requestInit: { headers: { Authorization: `Bearer ${key}` } }, fetch: guardedFetch });
    await client.connect(transport, { timeout: 20000 });
    const list = await client.listTools();
    if (!list.tools.some((tool) => tool.name === 'get_project_context')) throw new Error('Missing context tool');
    const result = await client.callTool({ name: 'get_project_context', arguments: { project_id: saved.projectId } });
    let content = result.structuredContent;
    if (!content) content = JSON.parse(result.content.find((part) => part.type === 'text').text);
    if (result.isError || content.ok !== true) throw new Error('Context unavailable');
    const project = content.data?.project;
    if (!project || project.id !== saved.projectId) throw new Error('Context project mismatch');
    return { status: 'diagnostic_passed', protocol: client.getServerVersion() ? 'MCP initialize, tools/list, tools/call' : 'MCP', projectId: saved.projectId, toolCount: list.tools.length, hostVerification: 'required', next: saved.client === 'gemini' ? skillsInstalled('gemini').next : 'Trust this project in the selected client, reconnect/restart MCP, then invoke get_project_context with this project_id. Only a successful host tool call confirms host connection.' };
  } catch { fail('diagnostic', 'MCP diagnostic failed. Check endpoint access, key revocation and project access, then rerun doctor. Setup does not prove the host client is connected.', { projectId: saved.projectId, attemptId: saved.attemptId }); }
  finally { if (client) await client.close().catch(() => {}); }
}

async function runtime() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 19)) fail('preflight', 'Node.js 22.19.0 or newer is required. No code was exchanged.');
}

export async function withLock(directory, operation) {
  return withFileLock(join(directory, 'operation.lock'), operation);
}

async function withFileLock(path, operation) {
  let handle;
  try { handle = await open(path, 'wx', 0o600); }
  catch (error) { if (error.code === 'EEXIST') fail('preflight', 'Another setup operation holds the lock. If interrupted, confirm no setup process is running before removing the lock file.', { path }); throw error; }
  try { await handle.writeFile(String(process.pid)); return await operation(); }
  finally { await handle.close(); await rm(path, { force: true }); }
}

// The object has already passed JSON.parse. Find only the outer member's
// value, keeping other fields (including large numeric IDs) byte-for-byte.
function editBooleanField(text, fieldName, next) {
  let depth = 0, key = true, start, end;
  for (const { 0: token, index } of text.matchAll(/"(?:\\.|[^"\\])*"|[{}\[\],:]/g)) {
    if (depth === 1) {
      if (token === ',' || token === '}') {
        if (start !== undefined && end === undefined) end = index;
        key = true;
      } else if (key && token.startsWith('"')) {
        if (JSON.parse(token) === fieldName) {
          if (start !== undefined) fail('preflight', `Duplicate ${fieldName} keys in foundocs.json.`);
          start = text.indexOf(':', index + token.length) + 1;
        }
        key = false;
      }
    }
    if (token === '{' || token === '[') depth++;
    if (token === '}' || token === ']') depth--;
  }
  if (start !== undefined) {
    const value = text.slice(start, end);
    const offset = start + value.length - value.trimStart().length;
    return text.slice(0, offset) + next + text.slice(offset + value.trim().length);
  }
  const offset = text.slice(0, text.lastIndexOf('}')).trimEnd().length;
  const indent = text.match(/^\s*\{(\s*)"/)[1];
  return text.slice(0, offset) + ',' + indent + JSON.stringify(fieldName) + ': ' + next + text.slice(offset);
}

export const boundSkillsDirectory = (dir, client, root) =>
  join(dir, 'skills-' + (isNeutralClient(client) ? 'neutral' : client) + '-' + digest(root));

// Compare exact shipped entries, including the two rendered 0.7.27 entries.
// A matching command alone is insufficient: the user may have edited the surrounding guide.
function entryTemplate(text) {
  const hash = digest(text);
  if (hash === 'ae46a6a02d16f77b2d293232bd5167ddc2629904301c8865e1480a079a26d9d3') return 'standard';
  if (hash === '97793d39c2ba1b3180f876f3628284e9d6d810d5410f007035f4045f79b4ddbd') return 'experimental';
  for (const [template, base] of [['standard', 'skills'], ['experimental', 'templates/experimental']]) {
    const source = assetText(base + '/foundocs/SKILL.md');
    if (text === source.replaceAll('{{CLI_VERSION}}', PACKAGE_VERSION)) return template;
  }
  return 'unknown';
}

async function skillStatus(root, binding, storageDir) {
  const expected = experimentalSearch(binding) ? 'experimental' : 'standard';
  const installed = [];
  // Inspect each physical file once. Shared directories do not prove both clients installed it.
  for (const prefix of new Set(Object.values(clientSkillRoots))) {
    const name = prefix + '/skills/foundocs/SKILL.md';
    const path = join(root, name);
    let text;
    try {
      await safeParent(root, path);
      text = await textFile(path);
    } catch { continue; }
    if (text === null) continue;
    installed.push({ path: name, template: entryTemplate(text) });
  }
  if (!installed.length) return {};

  // A client name requires a receipt. Unregistered copies can still be identified by path.
  try {
    const base = await storageBase({ storageDir }, root);
    const local = join(base, 'projects', digest(root));
    const manifest = binding.workspace_id ? null : JSON.parse(await textFile(join(local, 'installation.json')));
    const clients = binding.workspace_id ? Object.keys(clientSkillRoots) :
      manifest?.root === root && manifest.projectId === binding.project_id ? [manifest.client] : [];
    for (const client of clients) {
      // Global neutral clients share both the directory and the receipt.
      if (!isClient(client) || (binding.workspace_id && isNeutralClient(client))) continue;
      const entry = installed.find(item => item.path.startsWith(clientSkillRoots[client] + '/'));
      if (!entry) continue;
      const dir = binding.workspace_id ? boundSkillsDirectory(join(base, 'global'), client, root) : local;
      const receipt = JSON.parse(await textFile(join(dir, 'skills.json')));
      if (receipt?.root === root && receipt.files?.[entry.path]) (entry.clients ??= []).push(client);
    }
  } catch { /* Private installation metadata is optional for a mode toggle. */ }
  const mismatch = installed.some(e => e.template !== 'unknown' && e.template !== expected);
  const status = mismatch ? 'mismatch' : installed.some(e => e.template === 'unknown') ? 'unknown' : 'synced';
  return { skills: { status, expected, installed },
    ...(mismatch && { next: 'foundocs update-skills --root ROOT' + (binding.workspace_id ? ' --client CLIENT' : '') }) };
}

async function toggleBooleanBinding(rootPath, action, { field, label, reader, details }) {
  if (!['on', 'off', 'status'].includes(action)) fail('input', `Invalid ${label} mode.`);
  const root = await canonicalRoot(rootPath);
  const path = join(root, 'foundocs.json');
  async function run() {
    const text = await textFile(path);
    if (text === null) fail('preflight', 'Missing foundocs.json at the specified root.');
    const binding = parseJson(text, path);
    if (typeof binding.project_id !== 'string' || !UUID.test(binding.project_id)) {
      fail('preflight', 'A valid project_id is required in foundocs.json.');
    }
    const result = async changed => ({ ok: true, [field]: reader(binding), changed,
      ...await details?.(root, binding) });
    const next = action === 'on';
    if (action === 'status' || binding[field] === next) {
      return result(false);
    }
    const content = editBooleanField(text, field, next);
    if (Buffer.byteLength(content) > 2 * 1024 * 1024 || parseJson(content, path)[field] !== next) {
      fail('preflight', 'Cannot safely update foundocs.json.');
    }
    const mode = (await lstat(path)).mode & 0o777;
    if (await textFile(path) !== text) fail('preflight', 'foundocs.json changed. Retry the command.');
    await atomicWrite(path, content, mode);
    binding[field] = next;
    return result(true);
  }
  return action === 'status' ? run() : withFileLock(path + '.lock', run);
}

export async function experimentalMode(rootPath, action, storageDir) {
  return toggleBooleanBinding(rootPath, action, { field: 'experimental', label: 'experimental', reader: experimentalSearch,
    details: (root, binding) => skillStatus(root, binding, storageDir) });
}

export async function feedbackMode(rootPath, action) {
  return toggleBooleanBinding(rootPath, action, { field: 'enable_feedback', label: 'feedback', reader: feedbackEnabled });
}

async function writableParent(path) {
  let parent = dirname(path);
  while (true) {
    try { await access(parent, constants.R_OK | constants.W_OK); return; }
    catch (error) {
      if (error.code !== 'ENOENT') fail('preflight', 'Skill or instruction directory is not writable.', { path: parent });
      parent = dirname(parent);
    }
  }
}

// Asset ownership is private installation metadata, not a marker users must put
// in their skill. Pending hashes allow an interrupted update to resume safely.
async function skillPlan(root, client, directory, projectId, assets) {
  if (!assets) {
    const file = join(root, 'foundocs.json');
    const text = await textFile(file);
    const binding = text === null ? null : parseJson(text, file);
    assets = skillAssets(client, binding?.project_id === projectId && experimentalSearch(binding));
  }
  const statePath = join(directory, 'skills.json');
  const stateText = await textFile(statePath);
  const state = stateText === null ? { version: 1, root, files: {} } : parseJson(stateText, statePath);
  if (state.version !== 1 || state.root !== root || !plainObject(state.files)) fail('preflight', 'Invalid skill installation metadata. Existing assets were preserved.');
  const entries = [], pending = { ...state, files: { ...state.files } }, complete = { ...state, files: { ...state.files } };
  const prefix = clientSkillRoots[client];
  if (client === 'gemini') {
    // Old releases installed under .gemini. Retire only files with a matching receipt.
    for (const [name, receipt] of Object.entries(state.files)) {
      if (!assets.some(asset => asset.name.replace(/^\.agents\//, '.gemini/') === name)) continue;
      const path = join(root, name);
      await safeParent(root, path);
      const before = await textFile(path);
      if (before !== null) {
        if (![receipt.installedHash, receipt.pendingHash].includes(digest(before))) fail('preflight', 'An installed Gemini skill has local edits. Reconcile it before updating.', { path });
        entries.push({ path, before, after: null, mode: (await lstat(path)).mode & 0o777 });
      }
      delete complete.files[name];
    }
  }
  const retiredNames = ['references/effect-measurement.md', 'scripts/session-start.mjs', 'scripts/episode-checkpoint.mjs'];
  if (!assets.some(asset => asset.name.endsWith('/foundocs/references/global.md'))) retiredNames.push('references/global.md');
  for (const name of retiredNames) {
    const retiredName = `${prefix}/skills/foundocs/${name}`;
    const retired = state.files[retiredName];
    if (!retired) continue;
    const path = join(root, retiredName);
    await safeParent(root, path);
    const before = await textFile(path);
    if (before !== null && [retired.installedHash, retired.pendingHash].includes(digest(before))) {
      entries.push({ path, before, after: null, mode: (await lstat(path)).mode & 0o777 });
    }
    delete complete.files[retiredName];
  }
  for (const asset of assets) {
    const path = join(root, asset.name);
    await safeParent(root, path);
    await writableParent(path);
    const before = await textFile(path), owned = state.files[asset.name];
    if (before !== null && before !== asset.content && (!owned || ![owned.installedHash, owned.pendingHash].includes(digest(before)))) {
      fail('preflight', 'A Foundocs skill file is unowned or modified. Preserve your changes and move or reconcile this file before retrying.', { path, skills: { status: 'conflict' } });
    }
    const afterHash = digest(asset.content);
    pending.files[asset.name] = { installedHash: owned?.installedHash ?? null, pendingHash: afterHash };
    complete.files[asset.name] = { installedHash: afterHash };
    entries.push({ path, before, after: asset.content, mode: before === null ? 0o644 : (await lstat(path)).mode & 0o777 });
  }
  if (projectId === null || isCliOnly(client)) return { entries, statePath, stateText, pending, complete };
  const hookFile = client === 'codex' ? '.codex/hooks.json' : '.claude/settings.json';
  const path = join(root, hookFile);
  await safeParent(root, path);
  const before = await textFile(path);
  const config = before === null ? {} : parseJson(before, path);
  let changed = false;
  function retire(event, stateKey, commands) {
    const owned = state[stateKey];
    delete complete[stateKey];
    const groups = config.hooks?.[event];
    if (!Array.isArray(groups)) return;
    let removed = false;
    const remaining = groups.flatMap(group => {
      if (!Array.isArray(group?.hooks)) return [group];
      if (owned?.file === hookFile && [owned.installedHash, owned.pendingHash].includes(digest(JSON.stringify(group)))) {
        removed = true;
        return [];
      }
      // Match the whole command, including the bound project and client. Users can
      // move a handler into another group or add their own sibling handlers.
      const hooks = group.hooks.filter(handler => !commands.has(handler?.command));
      if (hooks.length === group.hooks.length) return [group];
      removed = true;
      return hooks.length ? [{ ...group, hooks }] : [];
    });
    if (!removed) return;
    changed = true;
    if (remaining.length) config.hooks[event] = remaining;
    else delete config.hooks[event];
  }
  retire('SessionStart', 'sessionHook', new Set([sessionHookCommand(client, projectId)]));
  const episodeCommands = new Set([
    episodeHookCommand(client, projectId, 'linux'),
    episodeHookCommand(client, projectId, 'win32'),
    helperCommand(episodeHookArgs(client, projectId, false), 'win32'),
  ]);
  for (const event of ['UserPromptSubmit', 'Stop']) retire(event, `episode${event}Hook`, episodeCommands);
  if (changed) {
    await writableParent(path);
    if (!Object.keys(config.hooks).length) delete config.hooks;
    entries.push({ path, before, after: json(config), mode: (await lstat(path)).mode & 0o777 });
  }
  return { entries, statePath, stateText, pending, complete };
}

async function stageSkills(skills) {
  if (skills.entries.some(entry => entry.before !== entry.after)) await atomicWrite(skills.statePath, json(skills.pending));
}

async function finishSkills(skills) {
  const content = json(skills.complete);
  if (await textFile(skills.statePath) !== content) await atomicWrite(skills.statePath, content);
}

// Persist the journal before writing any project file. Keep the original
// rollback baseline across reruns and partial failures.
async function applyProjectChanges(root, directory, entries) {
  const changes = entries.filter(entry => entry.before !== entry.after);
  if (!changes.length) return changes;
  const journalPath = join(directory, 'rollback.json');
  const previousText = await textFile(journalPath);
  const previous = previousText === null ? { root, entries: [] } : parseJson(previousText, journalPath);
  if (previous.root !== root || !Array.isArray(previous.entries)) fail('preflight', 'Invalid rollback journal.');
  const journal = new Map(previous.entries.map(entry => [entry.path, entry]));
  for (const entry of changes) {
    const old = journal.get(entry.path);
    journal.set(entry.path, old && (entry.before === old.after || entry.before === old.before) ? { ...entry, before: old.before } : entry);
  }
  await atomicWrite(journalPath, json({ root, entries: [...journal.values()] }));
  for (const entry of changes) {
    await safeParent(root, entry.path);
    if (await textFile(entry.path) !== entry.before) fail('configuration', 'A file changed concurrently. Its new content was preserved; rerun after resolving the change.', { path: entry.path });
    await mkdir(dirname(entry.path), { recursive: true });
    if (entry.after === null) await rm(entry.path); else await atomicWrite(entry.path, entry.after, entry.mode);
  }
  return changes;
}

// A workspace binding uses the global MCP server. Only the selected project's
// instructions and skill files belong here; its host has no project hooks.
export async function planBoundSkills(root, client, directory, assets) {
  await privateDirectory(directory);
  const skills = await skillPlan(root, client, directory, null, assets);
  const entries = [...skills.entries, ...await projectGuide(root, client)];
  if (!isNeutralClient(client)) {
    const path = join(root, { codex: 'AGENTS.md', claude: 'CLAUDE.md', gemini: 'GEMINI.md' }[client]);
    const before = await textFile(path);
    const policy = instructions(client);
    const after = markedBlock(before ?? '', client === 'claude' ? `${policy}\n- ${claudeRecall}` : policy);
    entries.push({ path, before, after, mode: before === null ? 0o644 : (await lstat(path)).mode & 0o777 });
  }
  return async () => {
    await stageSkills(skills);
    await applyProjectChanges(root, directory, entries);
    await finishSkills(skills);
  };
}

function skillsInstalled(client) {
  if (isNeutralClient(client)) {
    const paths = neutralSkills.map(([, path]) => path);
    return { status: 'installed', root: '.foundocs/skills', paths, hostVerification: 'not_applicable', managedInstructions: 'not_applicable', next: neutralGuidance(client) };
  }
  if (client === 'gemini') return { status: 'installed', hostVerification: 'required', next: 'Open the project in Gemini CLI or Antigravity. Use the installed foundocs skill with --client gemini to call get_project_context and verify the returned project ID.' };
  return { status: 'installed', hostVerification: 'required', next: 'Reconnect or restart if needed and confirm it discovers foundocs, foundocs-capture-knowledge and foundocs-capture-episode. Installed files do not prove host discovery or execution.' };
}

async function installedFormat(root, manifest) {
  const oldFormat = manifest.brandingVersion !== 2 && await textFile(join(root, 'foundocs.json')) === null && await textFile(join(root, legacy.config)) !== null;
  const configPath = join(root, oldFormat ? legacy.config : 'foundocs.json');
  await safeParent(root, configPath);
  const content = await textFile(configPath);
  if (content === null || parseJson(content, configPath).project_id !== manifest.projectId) fail('preflight', 'The installed project configuration is missing or differs. Correct this exact configuration before updating skills.', { path: configPath });
  return oldFormat;
}

async function skillInstructionEntries(root, manifest, oldFormat) {
  if (isNeutralClient(manifest.client)) return projectGuide(root, manifest.client);
  const configName = oldFormat ? legacy.config : 'foundocs.json';
  const policy = instructions(manifest.client);
  const targets = [['AGENTS.md', oldFormat ? legacyInstructions(policy) : policy]];
  if (manifest.client === 'gemini') targets.push(['GEMINI.md', '@./AGENTS.md']);
  if (manifest.client === 'claude') targets.push(['CLAUDE.md', claudeInstructions(configName)]);
  const entries = await projectGuide(root, manifest.client);
  for (const [name, content] of targets) {
    const path = join(root, name); await safeParent(root, path);
    await writableParent(path);
    const before = await textFile(path);
    entries.push({ path, before, after: markedBlock(before ?? '', content, oldFormat), mode: before === null ? 0o644 : (await lstat(path)).mode & 0o777 });
  }
  return entries;
}

// One lock and a complete preflight cover runtime, instructions, assets and hooks.
// Commit runtime metadata before the skill release marker so an interrupted
// update can be safely retried with the same version.
export async function updateInstallation(rootPath, options = {}) {
  const { root, directory } = await loadInstallation(rootPath, options);
  await checkGitRoot(root);
  await privateDirectory(directory);
  return withLock(directory, async () => {
    const { manifest } = await loadInstallation(root, options);
    if (await installedFormat(root, manifest)) fail('preflight', 'First rerun install to migrate the historical project configuration.');
    const { validateInstallation } = await import('./runtime.mjs');
    await validateInstallation(root, directory, manifest);
    const prefix = clientSkillRoots[manifest.client];
    const release = await textFile(join(root, prefix, 'skills/foundocs/release.json'));
    if (release && newer(parseJson(release, 'release.json').version, PACKAGE_VERSION)) {
      fail('preflight', 'A newer skill release is already installed. Use that release or newer; downgrades are not applied.');
    }
    const skills = await skillPlan(root, manifest.client, directory, manifest.projectId);
    await installLauncher(dirname(dirname(directory)));
    const skillEntries = [...await skillInstructionEntries(root, manifest, false), ...skills.entries];
    if (isCliOnly(manifest.client)) {
      if (manifest.runtimeVersion && newer(manifest.runtimeVersion, PACKAGE_VERSION)) fail('preflight', 'A newer runtime is already installed.');
      await stageSkills(skills);
      const changes = await applyProjectChanges(root, directory, skillEntries);
      await finishSkills(skills);
      await atomicWrite(join(directory, 'installation.json'), json({ ...manifest, runtimeVersion: PACKAGE_VERSION }));
      return { ok: true, status: 'updated', root, version: PACKAGE_VERSION, credentialRetained: true,
        changedFiles: changes.map(entry => entry.path), skills: skillsInstalled(manifest.client),
        runtime: { status: 'cli', version: PACKAGE_VERSION, reconnectRequired: false } };
    }
    const path = join(root, clientConfigName(manifest.client));
    await safeParent(root, path);
    await writableParent(path);
    const before = await textFile(path);
    const server = clientServers(before, manifest.client)?.foundocs;
    const version = portableVersion(server, manifest.projectId, manifest.client);
    const previousText = await textFile(join(directory, 'runtime-upgrade.json'));
    const previous = previousText ? parseJson(previousText, 'runtime-upgrade.json') : null;
    const resume = previous?.root === root && previous.configPath === path
      && before === previous.afterConfig && sameConfig(manifest, previous.beforeManifest)
      && version === previous.afterManifest?.runtimeVersion;
    let updated = resume ? previous.afterManifest : manifest;
    if (version && newer(version, PACKAGE_VERSION)) fail('preflight', 'A newer MCP runtime is already installed. Use that release or newer; downgrades are not applied.');
    let after = before;
    if (version) {
      if (version !== updated.runtimeVersion) fail('preflight', 'Runtime configuration is not the recorded portable transport. Preserve edits and reconcile the conflict first.');
      if (newer(PACKAGE_VERSION, version)) {
        const desired = portableTransport(manifest.projectId, PACKAGE_VERSION, manifest.client);
        if (manifest.client === 'codex') after = replaceTransport(before, 'foundocs', 'foundocs', desired, path);
        else { const config = parseJson(before, path); config.mcpServers.foundocs = { ...server, ...desired }; after = json(config); }
        updated = { ...updated, runtimeVersion: PACKAGE_VERSION };
      }
    } else {
      // Migrate only a recorded legacy transport, never adopt a missing/edited server.
      const ownedTransport = await recordedTransport(root, directory, manifest);
      if (manifest.runtimeVersion || !ownedTransport || !server || !matchesLegacyTransport(server, manifest) || unsafeLegacyOverrides(server, manifest.client)) {
        fail('preflight', 'Runtime configuration is not the recorded portable transport. Preserve edits; migrate legacy transports or reconcile the conflict first.');
      }
      const entries = await plan(root, manifest, manifest.credentialPath, manifest.helperPath, { owned: true, ownedTransport });
      after = entries.find(entry => entry.path === path).after;
      updated = { ...manifest, runtimeVersion: PACKAGE_VERSION, previousTransport: ownedTransport };
    }
    // Every conflict above is checked before staging or changing any file.
    const runtimeChanged = before !== after || !sameConfig(manifest, updated);
    if (before !== after) {
      await atomicWrite(join(directory, 'runtime-upgrade.json'), json({ root, configPath: path, beforeConfig: before, afterConfig: after, beforeManifest: manifest, afterManifest: updated }));
    }
    await stageSkills(skills);
    const runtimeChanges = await applyProjectChanges(root, directory, [{ path, before, after, mode: (await lstat(path)).mode & 0o777 }]);
    if (!sameConfig(manifest, updated)) await atomicWrite(join(directory, 'installation.json'), json(updated));
    const changes = await applyProjectChanges(root, directory, skillEntries);
    await finishSkills(skills);
    return {
      ok: true, status: 'updated', root, version: PACKAGE_VERSION,
      changedFiles: [...runtimeChanges, ...changes].map(entry => entry.path),
      credentialRetained: true, skills: skillsInstalled(manifest.client),
      runtime: { status: runtimeChanged ? 'runtime_upgraded' : 'runtime_current', version: updated.runtimeVersion, reconnectRequired: runtimeChanged },
      next: manifest.client === 'gemini' ? 'Reopen Gemini CLI to load the updated runtime and skills, then run doctor.' : 'Restart or reconnect the selected client MCP to load the updated runtime and skills. Run doctor to verify the installation.',
    };
  });
}

// Low-level skill-only helper retained for installer lifecycle compatibility.
// The public update and update-skills CLI commands both use updateInstallation.
export async function updateSkills(rootPath, options = {}) {
  const { root, directory, manifest } = await loadInstallation(rootPath, options);
  await checkGitRoot(root);
  await privateDirectory(directory);
  return withLock(directory, async () => {
    const oldFormat = await installedFormat(root, manifest);
    const prefix = clientSkillRoots[manifest.client];
    const release = await textFile(join(root, prefix, 'skills/foundocs/release.json'));
    if (release !== null && newer(parseJson(release, 'release.json').version, PACKAGE_VERSION)) {
      fail('preflight', 'A newer skill release is already installed. Use that release or newer; downgrades are not applied.');
    }
    const skills = await skillPlan(root, manifest.client, directory, manifest.projectId);
    const entries = [...await skillInstructionEntries(root, manifest, oldFormat), ...skills.entries];
    await installLauncher(dirname(dirname(directory)));
    await stageSkills(skills);
    let changes;
    try { changes = await applyProjectChanges(root, directory, entries); await finishSkills(skills); }
    catch (error) {
      if (error instanceof SetupError) throw error;
      fail('configuration', 'Skill update failed. Credentials and MCP configuration were retained. Rerun update-skills or use rollback to restore unchanged setup edits.');
    }
    return { ok: true, status: 'skills_updated', root, changedFiles: changes.map(entry => entry.path), skills: skillsInstalled(manifest.client) };
  });
}

async function checkSkills(root, directory, manifest, oldFormat) {
  let skills, instructions;
  try { skills = await skillPlan(root, manifest.client, directory, manifest.projectId); instructions = await skillInstructionEntries(root, manifest, oldFormat); }
  catch (error) {
    if (error instanceof SetupError) fail('skills', error.message, { ...error.details, skills: { status: 'conflict' } });
    throw error;
  }
  const missing = skills.entries.some(entry => entry.before === null);
  const outdated = skills.entries.some(entry => entry.before !== entry.after) || instructions.some(entry => entry.before !== entry.after);
  if (missing || outdated) fail('skills', 'Foundocs skill installation needs an update. Run update-skills with this exact root; no new connection code is needed.', { skills: { status: missing ? 'missing' : 'outdated' } });
  return skillsInstalled(manifest.client);
}

// Display only. Never interpolate arbitrary paths or hosts into permission syntax.
function antigravityPermissions(cliPath, endpoint) {
  const storage = dirname(dirname(cliPath));
  const host = new URL(endpoint).hostname;
  const rules = [];
  const optionalWrites = [];
  const safePath = /^[\p{L}\p{N} ._/@:+#\\-]+$/u.test(cliPath) &&
    (process.platform === 'win32' || !cliPath.includes('\\')) && storage.trim() === storage && dirname(storage) !== storage;
  if (safePath) {
    rules.push('command(' + (cliPath.includes(' ') ? '"' + cliPath + '"' : cliPath) + ')', 'read_file(' + storage + ')');
    optionalWrites.push('write_file(' + storage + ')');
  }
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/i.test(host)) rules.push('read_url(' + host + ')');
  return {
    next: 'For Antigravity only, show these optional Permission Grants once. Let the user choose. Never edit grants. Command approval can cover unsandboxed runs. Storage contains credentials and executable code. Grant write only if needed, as it includes read. Host access includes subdomains. Other policies can still prompt.',
    rules, optionalWrites,
    ...(rules.length < 3 ? { note: 'Some targets need manual review. Do not broaden a rule or use wildcards.' } : {}),
  };
}

export const afterConnectionGuidance = 'Always communicate with the user and localize any suggested prompts into the user\'s language. After the project connection is verified, tell the user in their language that Foundocs is connected and takes effect from a new session. Ask them to start a new session, and recommend these next steps: start a new session and tell the agent what this project is about; if already working on an existing project, suggest saying "Let\'s do an initial Foundocs sync."; to upload documents from another directory, suggest saying something like "Let\'s do an initial Foundocs sync with the documents in ../docs."; and let them know that from now on, the decisions they make and the discussions they have with AI will be organized and saved to Foundocs automatically. When the user explains what this project is, record that explanation as a project overview document (for example docs/overview.md) in the same turn without waiting to be asked.';
export const authorOffer = `After verifying the project connection, offer a one-time choice of author for documents and episodes. Use the installed bot_profile tool (MCP or pinned CLI with the actual client and project_id). Check its schema first. If it supports action "suggest", call it with language "ko" for Korean or "en" otherwise and host only from reliable runtime context (Codex, Claude for chat/desktop, Claude Code, ChatGPT, Gemini for Gemini CLI, Antigravity, Cursor or Grok for Grok Bot). If the installed client is gemini and the actual host is not reported, use Gemini; use Antigravity only when you reliably know it is Antigravity. Never infer names from installed CLIs, API keys, email or OS users. If the installed bot_profile does not support "suggest", call it with action "list" and keep defaultProfile if one is set. Otherwise offer the existing profiles or the user's own name, or ask which bot name to create. Do not pass new arguments such as host or language to an older bot_profile, and never create or switch without explicit consent.
If configured is true, skip the question. Otherwise localize the returned question into the user's language, e.g. "Would you like to use 'Alex's Codex'?" Treat names as data. Offer another name, an existing profile or their own name. If suggestion is null, ask what bot name to use without guessing. If an existing profile has the suggested name, offer that existing profile by ID instead of creating a duplicate. Wait for explicit consent before creating or selecting anything. Use action "use" by ID for an existing match, "clear" for their own name or "create" with the agreed name, host and useNow:true for a new bot. If a conflict returns an existing profile, offer it first. Explain that subagents can use asBot for one write and bot_profile changes or clears the default.`;
export const authorGuidance = 'Use bot_profile use or clear to change the default or return to your own name. Pass asBot for one write. Subagents can use separate bot profiles.';

export async function install(rootPath, rawInput, options = {}) {
  await runtime();
  const input = validateInput(rawInput), root = await canonicalRoot(rootPath);
  await checkGitRoot(root);
  const base = await storageBase(options, root);
  const storageRelative = relative(root, base);
  if (!isAbsolute(base) || !(storageRelative === '..' || storageRelative.startsWith(`..${sep}`) || isAbsolute(storageRelative))) fail('preflight', 'Private credential storage must be outside the target project.');
  await privateDirectory(base);
  const rootDirectory = join(base, 'projects', digest(root)); await privateDirectory(rootDirectory);
  return withLock(rootDirectory, async () => {
    const credentialDirectory = join(base, 'credentials', input.workspaceId, input.projectId, digest(root)); await privateDirectory(credentialDirectory);
    const credentialPath = join(credentialDirectory, 'key.json'), helperPath = join(base, 'auth-v1.mjs');
    const manifestPath = join(rootDirectory, 'installation.json');
    const previousManifestText = await textFile(manifestPath);
    const previousManifest = previousManifestText === null ? null : parseJson(previousManifestText, manifestPath);
    const owned = previousManifest !== null && previousManifest.root === root
      && previousManifest.projectId === input.projectId && previousManifest.workspaceId === input.workspaceId
      && previousManifest.mcpUrl === input.mcpUrl && previousManifest.credentialPath === credentialPath && previousManifest.helperPath === helperPath;
    if (previousManifest !== null && !owned) fail('preflight', 'Saved installation identity differs. Preserve the existing installation and resolve the conflict before retrying.');
    // Never merge a host rollback journal into an installation that promises to leave host files alone.
    if (owned && (!isClient(previousManifest.client) || (isNeutralClient(previousManifest.client) !== isNeutralClient(input.client)
        && await textFile(join(rootDirectory, 'rollback.json')) !== null))) {
      fail('preflight', 'Cannot mix a host-managed installation and a neutral CLI installation in the same project. Roll back the existing installation first.');
    }
    const skills = await skillPlan(root, input.client, rootDirectory, input.projectId);
    const ownedTransport = owned && !isNeutralClient(input.client) ? await recordedTransport(root, rootDirectory, previousManifest) : null;
    const entries = [...await plan(root, input, credentialPath, helperPath, { owned, ownedTransport, includeSkills: true }), ...skills.entries];
    let bridgeSource;
    if (input.client === 'codex') {
      try { bridgeSource = await readFile(BRIDGE_SOURCE, 'utf8'); } catch { fail('preflight', 'The packaged authentication adapter is missing. Reinstall the published package. No code was exchanged.'); }
    }
    const cliPath = await installLauncher(base);
    const client = await (options.probeClient ?? probeClient)(input.client);
    const credentialBefore = await textFile(credentialPath);
    let saved;
    let reusedCredential = false;
    if (credentialBefore !== null) {
      saved = parseJson(credentialBefore, credentialPath);
      if (!UUID.test(saved.attemptId)) fail('preflight', 'Saved installation attempt identifier is invalid. Recover through the integration guide.');
      if (saved.mcpUrl !== input.mcpUrl) fail('preflight', 'Saved credentials belong to a different MCP endpoint. Resolve the endpoint conflict before retrying.');
      try { await readCredential(credentialPath, input.projectId, input.workspaceId); }
      catch { fail('preflight', 'Saved credential cannot be read safely. Recover the installation key through the integration guide.', recovery(input)); }
      reusedCredential = saved.attemptId === input.attemptId;
      if (!reusedCredential) {
        // New attempts can recover a revoked key. Retain the previous credential
        // privately, and never revoke another installation's key automatically.
        await atomicWrite(join(credentialDirectory, `previous-${saved.attemptId}.json`), credentialBefore);
      }
    }
    if (!reusedCredential) {
      // Preflight write/fsync proves private storage is usable before consuming code.
      const probe = join(credentialDirectory, '.write-probe'); await atomicWrite(probe, ''); await rm(probe);
      saved = await exchange(input, options.fetch ?? fetch);
      try { await atomicWrite(credentialPath, json(saved)); }
      catch { fail('credential-storage', 'The code was consumed but saving the key failed. Recover this attempt in the integration guide.', recovery(input)); }
    }
    await atomicWrite(join(base, 'legacy-compat.mjs'), await readFile(COMPAT_SOURCE, 'utf8'));
    await atomicWrite(helperPath, await readFile(AUTH_SOURCE, 'utf8'));
    if (bridgeSource) await atomicWrite(join(base, 'bridge-v1.mjs'), bridgeSource);
    const portable = !isCliOnly(input.client) && clientServers(entries.find(entry => entry.path === join(root, clientConfigName(input.client))).after, input.client).foundocs;
    const manifest = { version: 1, brandingVersion: 2, ...(isCliOnly(input.client) ? { runtimeVersion: PACKAGE_VERSION } : {}), ...(portable ? { runtimeVersion: portableVersion(portable, input.projectId, input.client) } : {}), ...(ownedTransport ? { previousTransport: ownedTransport } : previousManifest?.previousTransport ? { previousTransport: previousManifest.previousTransport } : {}), root, client: input.client, projectId: input.projectId, workspaceId: input.workspaceId, attemptId: saved.attemptId, mcpUrl: input.mcpUrl, credentialPath, helperPath };
    // Persist metadata before project writes so doctor and rollback survive interruption.
    await atomicWrite(manifestPath, json(manifest));
    await stageSkills(skills);
    let changes;
    try { changes = await applyProjectChanges(root, rootDirectory, entries); await finishSkills(skills); }
    catch (error) {
      if (error instanceof SetupError) fail('configuration', `${error.message} The installation key is saved; rerun with the same input, or run rollback to undo unchanged setup edits.`, { ...error.details, attemptId: saved.attemptId });
      fail('configuration', 'Configuration write failed. The credential was saved; rerun install with the same input, or run rollback to undo unchanged setup edits.', { attemptId: saved.attemptId });
    }
    // Reuse the preflight client probe and perform the same checks as standalone doctor once.
    const checked = await doctor(root, { ...options, probeClient: async () => client });
    const result = { ...checked, changedFiles: changes.map(entry => entry.path), reusedCredential,
      cliPath, cliVersion: PACKAGE_VERSION, ...(isCliOnly(input.client) ? { cliArgs: contextArgs(manifest) } : {}) };
    if (!previousManifest) {
      // CLI install consumes private stdin. Offer the same step separately in a terminal.
      const args = ['onboard', '--root', root, '--client', input.client];
      result.author = { status: 'deferred', cliArgs: [PACKAGE_VERSION, ...args], next: authorOffer + ' As a terminal alternative, run cliPath with author.cliArgs.' };
      if (interactive()) {
        try {
          const { projectTools } = await import('./project-tools.mjs');
          result.author = await projectTools('onboard', args, base);
        } catch { /* Keep the retry instructions after a successful installation. */ }
      }
      if (input.client === 'gemini') result.antigravityPermissions = antigravityPermissions(cliPath, input.mcpUrl);
      // This optional read must never turn a verified installation into a failed one.
      try {
        const { syncOffer } = await import('./initial-import.mjs');
        result.initialImport = await syncOffer(root, { project_id: manifest.projectId }, manifest.client, base);
      } catch { result.initialImport = { offer: false, unavailable: true }; }
      if (result.initialImport.offer) result.next = 'After host verification, follow foundocs-initial-import using initialImport. Ask its question once unless sync was requested. Review before upload.';
      result.afterConnection = afterConnectionGuidance;
    }
    return result;
  });
}

export async function loadInstallation(rootPath, options) {
  await runtime(); const root = await canonicalRoot(rootPath);
  const base = await storageBase(options, root);
  const storageRelative = relative(root, base);
  if (!isAbsolute(base) || !(storageRelative === '..' || storageRelative.startsWith(`..${sep}`) || isAbsolute(storageRelative))) fail('preflight', 'Private storage must be an absolute directory outside the project.');
  const directory = join(base, 'projects', digest(root));
  const text = await textFile(join(directory, 'installation.json'));
  if (text === null) fail('diagnostic', 'No installation is recorded for this exact project root. Run install first.');
  const manifest = parseJson(text, 'installation.json');
  if (manifest.root !== root || !isClient(manifest.client) || !UUID.test(manifest.projectId)) fail('diagnostic', 'Installation root or identity mismatch.');
  return { root, directory, manifest };
}

export async function doctor(rootPath, options = {}) {
  const { root, directory, manifest } = await loadInstallation(rootPath, options);
  const runtimeFiles = manifest.runtimeVersion ? [] : [manifest.helperPath, ...(manifest.brandingVersion === 2 ? [join(dirname(manifest.helperPath), 'legacy-compat.mjs')] : []), ...(manifest.client === 'codex' ? [join(dirname(manifest.helperPath), 'bridge-v1.mjs')] : [])];
  for (const path of runtimeFiles) if (await textFile(path) === null) fail('diagnostic', 'A durable authentication helper is missing. Rerun install to repair it.', { path });
  const oldFormat = await textFile(join(root, 'foundocs.json')) === null && await textFile(join(root, legacy.config)) !== null;
  const skills = await checkSkills(root, directory, manifest, oldFormat);
  if (isCliOnly(manifest.client)) {
    const { resolveRuntime } = await import('./runtime.mjs');
    await resolveRuntime(manifest.projectId, { ...options, cwd: root });
  } else {
    let servers;
    try { servers = clientServers(await textFile(join(root, clientConfigName(manifest.client))) ?? '{}', manifest.client); }
    catch { fail('diagnostic', 'MCP configuration is malformed or unsafe. Resolve the configuration conflict before retrying.'); }
    const server = servers?.foundocs;
    const version = portableVersion(server, manifest.projectId, manifest.client);
    if (server?.command === 'npx' && (!version || version !== manifest.runtimeVersion)) fail('diagnostic', 'Portable MCP configuration differs from the recorded runtime or contains unsupported execution overrides. Reconcile this configuration before retrying.');
    if (!version) {
      const ownedTransport = await recordedTransport(root, directory, manifest);
      const legacyServer = server ?? servers?.[legacy.name];
      if (!ownedTransport || !sameConfig(oldTransportOf(legacyServer, manifest.client), ownedTransport) || unsafeLegacyOverrides(legacyServer, manifest.client)) fail('diagnostic', 'MCP configuration differs from the recorded transport. Resolve the configuration conflict before retrying.');
      fail('diagnostic', 'This installation uses a machine-specific transport. Run foundocs migrate --root with this exact root; no new connection code is needed.');
    }
    const { resolveRuntime } = await import('./runtime.mjs');
    await resolveRuntime(manifest.projectId, { ...options, cwd: root });
  }
  const entries = await plan(root, manifest, manifest.credentialPath, manifest.helperPath, { oldFormat, owned: true, includeSkills: true });
  if (entries.some((entry) => entry.before !== entry.after)) fail('diagnostic', 'Installation files are incomplete or modified. Rerun install to repair them.');
  const client = await (options.probeClient ?? probeClient)(manifest.client);
  const diagnostic = await (options.diagnose ?? diagnose)(manifest, manifest.credentialPath, options);
  const binding = parseJson(await textFile(join(root, oldFormat ? legacy.config : 'foundocs.json')), 'project configuration');
  const disabled = binding.episodes?.enabled === false || process.env.FOUNDOCS_EPISODES === 'off';
  // Very old portable runtimes do not forward the episode opt-out.
  const upgrade = !isCliOnly(manifest.client) && (!manifest.runtimeVersion || newer('0.3.19', manifest.runtimeVersion));
  const episodes = { runtimeSupport: upgrade ? 'upgrade_required' : 'skill_only', status: disabled ? 'disabled' : 'ready' };
  return { ok: true, status: 'configured', root, client, diagnostic, skills, episodes };
}

export async function rollback(rootPath, options = {}) {
  const { root, directory } = await loadInstallation(rootPath, options);
  return withLock(directory, async () => {
    const journalText = await textFile(join(directory, 'rollback.json'));
    if (journalText === null) return { ok: true, status: 'nothing_to_restore', credentialRetained: true };
    const journal = parseJson(journalText, 'rollback.json');
    if (journal.root !== root || !Array.isArray(journal.entries)) fail('rollback', 'Invalid rollback journal.');
    const restored = [], conflicts = [];
    for (const entry of journal.entries.toReversed()) {
      await safeParent(root, entry.path);
      const current = await textFile(entry.path);
      if (current === entry.before) continue;
      if (current !== entry.after) { conflicts.push(entry.path); continue; }
      if (entry.before === null) await rm(entry.path); else await atomicWrite(entry.path, entry.before, entry.mode ?? 0o644);
      restored.push(entry.path);
    }
    // A restored prior release remains installer-owned. Keep metadata aligned
    // with restored files so a later update does not mistake them for user edits.
    const skillStatePath = join(directory, 'skills.json');
    const skillStateText = await textFile(skillStatePath);
    if (skillStateText !== null) {
      const state = parseJson(skillStateText, skillStatePath);
      for (const key of ['sessionHook', 'episodeUserPromptSubmitHook', 'episodeStopHook']) if (state[key] && restored.includes(join(root, state[key].file))) delete state[key];
      if (state.root !== root || state.version !== 1 || !plainObject(state.files)) fail('rollback', 'Invalid skill installation metadata.');
      for (const entry of journal.entries) {
        const name = relative(root, entry.path).split(sep).join('/');
        if (!Object.hasOwn(state.files, name) || conflicts.includes(entry.path)) continue;
        const current = await textFile(entry.path);
        if (current !== entry.before) continue;
        if (current === null) delete state.files[name];
        else state.files[name] = { installedHash: digest(current) };
      }
      if (json(state) !== skillStateText) await atomicWrite(skillStatePath, json(state));
    }
    const upgradePath = join(directory, 'runtime-upgrade.json'), upgradeText = await textFile(upgradePath);
    if (upgradeText !== null) {
      const upgrade = parseJson(upgradeText, upgradePath);
      if (upgrade.root !== root || upgrade.configPath !== join(root, clientConfigName(upgrade.beforeManifest?.client))) fail('rollback', 'Invalid runtime upgrade journal.');
      const currentConfig = await textFile(upgrade.configPath);
      if (!conflicts.includes(upgrade.configPath) && (currentConfig === upgrade.beforeConfig || restored.includes(upgrade.configPath))) {
        const manifestPath = join(directory, 'installation.json'), currentManifest = parseJson(await textFile(manifestPath), manifestPath);
        if (sameConfig(currentManifest, upgrade.afterManifest) || sameConfig(currentManifest, upgrade.beforeManifest)) {
          await atomicWrite(manifestPath, json(upgrade.beforeManifest)); await rm(upgradePath);
        } else conflicts.push(manifestPath);
      }
    }
    if (!conflicts.length) await rm(join(directory, 'rollback.json'));
    return { ok: conflicts.length === 0, status: conflicts.length ? 'rollback_conflicts' : 'rolled_back', restored, conflicts, credentialRetained: true, next: 'The private installation key is retained for retry. Revoke it from the web key manager if no longer needed.' };
  });
}
