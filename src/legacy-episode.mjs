import { constants } from 'node:fs';
import { open, lstat, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const hash = value => createHash('sha256').update(value).digest('hex');
const TTL = 14 * 86400000;
const unavailable = () => { throw new Error('unavailable'); };
async function privateDirectory(path) {
  // Fail closed on Windows until equivalent ACL verification is available here.
  if (process.platform === 'win32') unavailable();
  let ancestor = path;
  while (dirname(ancestor) !== ancestor) {
    const st = await lstat(ancestor).catch(e => { if (e.code !== 'ENOENT') throw e; return null; });
    if (st && (!st.isDirectory() || st.isSymbolicLink())) unavailable();
    ancestor = dirname(ancestor);
  }
  const st = await lstat(path);
  if (st.mode & 0o077 || st.uid !== process.getuid()) unavailable();
}
async function readState(path) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const st = await file.stat();
    if (!st.isFile() || st.nlink !== 1 || st.mode & 0o077 || st.uid !== process.getuid() || st.size > 3 * 1024 * 1024) unavailable();
    return JSON.parse(await file.readFile('utf8'));
  } catch (e) { if (e.code === 'ENOENT') return { checkpoints: [], outbox: [] }; throw e; }
  finally { await file?.close(); }
}
async function writeState(path, state) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  let file;
  try {
    file = await open(temporary, 'wx', 0o600);
    await file.writeFile(JSON.stringify(state)); await file.sync(); await file.close(); file = null;
    await rename(temporary, path);
  } finally { await file?.close(); await rm(temporary, { force: true }); }
}
async function locked(directory, action) {
  const lock = join(directory, 'checkpoint.lock');
  const file = await open(lock, 'wx', 0o600); // Contention/crash: soft failure, never steal a live lock.
  try { await file.writeFile(String(process.pid)); return await action(); } finally { await file.close(); await rm(lock, { force: true }); }
}

// Only an explicit retry of the original private input may resume a request
// prepared before the upgrade. Never create checkpoints or queue new writes.
export async function legacyEpisode({ root, storage, client, projectId, input }, confirmed) {
  if (!isAbsolute(storage) || !['codex', 'claude'].includes(client)) unavailable();
  const directory = join(storage, 'episodes', hash(root));
  await privateDirectory(directory);
  return locked(directory, async () => {
    const path = join(directory, 'checkpoints.json');
    const state = await readState(path);
    const checkpoint = state.checkpoints.find(c => c.id === input.checkpoint && c.client === client);
    if (!checkpoint) return { status: 'checkpoint_unavailable' };
    const inputHash = hash(JSON.stringify(input.capture));
    const settled = checkpoint.settled?.find(e => e.slot === input.slot);
    if (settled) return { status: settled.inputHash === inputHash ? 'already_acknowledged' : 'payload_conflict', requestId: settled.requestId, disposition: settled.disposition };
    const entry = state.outbox.find(e => e.checkpoint === checkpoint.id && e.slot === input.slot);
    if (!entry || entry.payload.project_id !== projectId) return { status: 'request_unavailable' };
    if (!Number.isFinite(entry.createdAt) || entry.createdAt + TTL <= Date.now()) {
      state.outbox = state.outbox.filter(e => e !== entry);
      await writeState(path, state);
      return { status: 'request_unavailable' };
    }
    if (entry.inputHash !== inputHash) return { status: 'payload_conflict' };
    if (!confirmed) return { status: 'prepared', payload: entry.payload };
    if (entry.payload.requestId !== confirmed.requestId) return { status: 'request_unavailable' };
    checkpoint.settled ??= [];
    checkpoint.settled.push({ slot: entry.slot, inputHash, ...confirmed });
    state.outbox = state.outbox.filter(e => e !== entry);
    await writeState(path, state);
    return { status: 'acknowledged' };
  });
}
