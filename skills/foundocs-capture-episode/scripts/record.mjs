import { homedir } from 'node:os';
import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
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

export async function runRecord(argv, { storage, submit }) {
  const { values } = parseArgs({ args: argv, options: {
    root: { type: 'string' }, client: { type: 'string' }, storage: { type: 'string', default: storage },
    json: { type: 'string', multiple: true },
  } });
  if (values.json?.length > 1) throw new Error('Supply a single capture.');
  const chunks = [];
  let bytes = 0;
  const source = values.json ? [Buffer.from(values.json[0])] : process.stdin;
  for await (const chunk of source) {
    bytes += chunk.length;
    if (bytes > 1024 * 1024) throw new Error('Capture input exceeds 1 MiB.');
    chunks.push(chunk);
  }
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (values.json && (input?.checkpoint !== undefined || input?.slot !== undefined)) throw new Error('Use private stdin for checkpoints.');
  const result = await recordEpisode({ ...values, input, submit: payload => submit(values, payload) });
  process.stdout.write(JSON.stringify(result) + '\n');
  if (!['disabled', 'confirmed', 'already_acknowledged'].includes(result.status)) process.exitCode = 1;
}

// Older instructions may still invoke the script directly. Use the same installed pin.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const args = process.argv.slice(2);
    // --storage selects data only. Never use a command-line override as an import path.
    const storage = process.env.FOUNDOCS_SETUP_HOME ?? process.env.STEERDOCS_SETUP_HOME ?? join(homedir(), '.local/share/foundocs/setup');
    const { version } = JSON.parse(await readFile(new URL('../../foundocs/release.json', import.meta.url), 'utf8'));
    if (!isAbsolute(storage) || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid installed release.');
    const { runToolCli } = await import(pathToFileURL(join(storage, 'cli', version + '.mjs')));
    await runToolCli('episode', ['record', ...args], storage);
  } catch { process.stderr.write('Foundocs could not confirm this capture. Keep the same input and check the binding and recovery guide.\n'); process.exitCode = 1; }
}
