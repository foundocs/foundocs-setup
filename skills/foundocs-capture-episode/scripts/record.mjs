import { spawn } from 'node:child_process';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { episodeCheckpoint } from '../../foundocs/scripts/episode-checkpoint.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const dispositions = new Set(['created', 'updated', 'corrected', 'unchanged', 'deferred', 'skipped']);

export async function recordEpisode({ root, client, storage, input, submit }) {
  if (!isAbsolute(root) || !['codex', 'claude', 'gemini', 'grok-bot', 'generic'].includes(client)) throw new Error('Supply the absolute project root and the installed client.');
  root = await realpath(root);
  const config = JSON.parse(await readFile(join(root, 'foundocs.json'), 'utf8'));
  if (!uuid.test(config.project_id)) throw new Error('Invalid project binding.');
  if (config.episodes?.enabled === false || process.env.FOUNDOCS_EPISODES === 'off') return { status: 'disabled' };

  const { checkpoint, slot, capture } = input;
  const projectId = config.project_id;
  if (!capture || typeof capture !== 'object' || Array.isArray(capture) ||
      (capture.project_id !== undefined && capture.project_id !== projectId)) throw new Error('Invalid capture for the bound project.');
  const local = (op, args) => episodeCheckpoint(op, root, { checkpoint, ...args }, { projectId, client, storageDir: storage });
  let payload;
  if (checkpoint !== undefined || slot !== undefined) {
    if (typeof checkpoint !== 'string' || !checkpoint || typeof slot !== 'string' || !/^[a-z0-9_-]{1,40}$/.test(slot)) throw new Error('Supply the trusted checkpoint and a stable slot together.');
    const prepared = await local('prepare', { slot, capture });
    if (prepared.status !== 'prepared') return prepared;
    payload = prepared.payload;
  } else {
    if (!uuid.test(capture.requestId) || (capture.event && (!capture.event.sourceEventId || !capture.event.occurredAt))) throw new Error('Direct capture needs a reusable requestId and an observed event identity and time.');
    payload = { ...capture, project_id: projectId };
  }

  const result = await submit(payload);
  if (!dispositions.has(result?.disposition) || !uuid.test(result?.candidate?.id)) throw new Error('Unconfirmed capture response. Preserve the original input for recovery.');
  if (checkpoint) {
    const ack = await local('ack', { requestId: payload.requestId, result });
    if (ack.status !== 'acknowledged') return { status: 'ack_pending', disposition: result.disposition, requestId: payload.requestId };
  }
  return { status: 'confirmed', disposition: result.disposition, episode: result.episode ?? null };
}

async function callPinnedCli(values, payload, cliPath) {
  let executable = process.execPath;
  let args;
  if (cliPath) args = [cliPath];
  else {
    const release = JSON.parse(await readFile(new URL('../../foundocs/release.json', import.meta.url), 'utf8'));
    if (!/^\d+\.\d+\.\d+$/.test(release.version)) throw new Error('Invalid installed release.');
    if (process.platform === 'win32') args = [join(dirname(process.execPath), 'node_modules/npm/bin/npx-cli.js')];
    else { executable = 'npx'; args = []; }
    args.push('--yes', 'foundocs@' + release.version);
  }
  args.push('call', '--root', values.root, '--client', values.client, '--name', 'capture_episode');
  if (values.storage) args.push('--storage', values.storage);
  const child = spawn(executable, args, { stdio: ['pipe', 'pipe', 'ignore'] });
  const output = [];
  child.stdout.on('data', chunk => output.push(chunk));
  child.stdin.on('error', () => {}); // A failed child can close stdin before reading.
  const exit = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  child.stdin.end(JSON.stringify(payload));
  const status = await exit;
  let body;
  try { body = JSON.parse(Buffer.concat(output).toString('utf8')); } catch { /* Unknown delivery. */ }
  if (status !== 0 || body?.ok !== true) {
    const code = body?.error?.code;
    throw new Error('Capture was not confirmed' + (typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? ' (' + code + ')' : '') + '. Keep the original input for recovery.');
  }
  return body.data;
}

export async function runRecord(argv, cliPath) {
  const { values } = parseArgs({ args: argv, options: { root: { type: 'string' }, client: { type: 'string' }, storage: { type: 'string' } } });
  const chunks = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 1024 * 1024) throw new Error('Capture input exceeds 1 MiB.');
    chunks.push(chunk);
  }
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const result = await recordEpisode({ ...values, input, submit: payload => callPinnedCli(values, payload, cliPath) });
  process.stdout.write(JSON.stringify(result) + '\n');
  if (!['disabled', 'confirmed', 'already_acknowledged'].includes(result.status)) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await runRecord(process.argv.slice(2)); }
  catch { process.stderr.write('Foundocs could not confirm this capture. Keep the same input and check the binding and recovery guide.\n'); process.exitCode = 1; }
}
