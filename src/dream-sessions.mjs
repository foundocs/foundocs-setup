import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { UUID, hash } from './effect-core.mjs';
import { storageBase } from './setup.mjs';
import { isClient } from './skill-assets.mjs';
import { privateDir, readJson, saveJson, withStateLock } from './effect-storage.mjs';
import { INPUT_CHARS, WINDOW, boundDirectory, readMessages, safeText, transcripts } from './dream-transcripts.mjs';

async function binding(root) {
  const f = await open(join(root, 'foundocs.json'), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const s = await f.stat();
    if (!s.isFile() || s.size > 64 * 1024) throw Error('invalid_binding');
    const cfg = JSON.parse(await f.readFile('utf8'));
    if (!UUID.test(cfg.project_id)) throw Error('invalid_binding');
    return cfg;
  } finally { await f.close(); }
}

const MAX_FINDINGS = 60;

function findings(value, messages) {
  if (!value || !Array.isArray(value.findings) || value.findings.length > MAX_FINDINGS) throw Error('invalid_findings');
  const refs = new Map(messages.map(m => [m.id, m]));
  return value.findings.map(item => {
    if (!['agreed', 'started', 'open', 'withdrawn'].includes(item?.state) || typeof item.summary !== 'string' || !item.summary.trim() || item.summary.length > 1200 || !Array.isArray(item.evidence) || !item.evidence.length || item.evidence.length > 16) throw Error('invalid_finding');
    const summary = safeText(item.summary.trim());
    if (!summary || summary !== item.summary.trim()) throw Error('unsafe_finding');
    const evidence = item.evidence.map(ref => {
      const msg = refs.get(ref?.id);
      if (!msg || typeof ref.quote !== 'string' || !ref.quote.trim() || ref.quote.length > 640 || !msg.text.includes(ref.quote) || safeText(ref.quote) !== ref.quote) throw Error('unverified_evidence');
      return { id: msg.id, session: msg.session, source: msg.source, timestamp: msg.timestamp, line: msg.line, role: msg.role, quote: ref.quote };
    });
    if (evidence.some(ref => ref.session !== evidence[0].session)) throw Error('unverified_evidence');
    const state = evidence.some(m => m.role === 'user') ? item.state : 'open';
    return { summary, state, evidence };
  });
}

function emptyState() { return { seen: {}, pending: {}, receipts: {}, scanId: null, coverage: null }; }

function serverStart(value, now) {
  if (value === undefined) return undefined;
  // get_dream serializes UTC instants; reject local dates and Date.parse's
  // silent normalization of impossible dates before creating a checkpoint.
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) throw Error('invalid_initial_since');
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || ms > now || new Date(ms).toISOString() !== (value.includes('.') ? value : value.replace('Z', '.000Z'))) throw Error('invalid_initial_since');
  return ms;
}

function prune(state, cutoff) {
  for (const key of ['seen', 'receipts']) for (const [id, time] of Object.entries(state[key])) if (time < cutoff) delete state[key][id];
  for (const [id, group] of Object.entries(state.pending)) {
    // Findings spanning the cutoff must be re-evaluated against the surviving
    // messages. Never surface quotes or claims based on expired evidence.
    if (group.messages.some(m => m.timestamp < cutoff)) delete state.pending[id];
  }
}

function page(state, after = '') {
  const groups = Object.values(state.pending).sort((a, b) => a.id.localeCompare(b.id));
  if (after && !groups.some(group => group.id === after)) throw Error('invalid_page');
  const start = after ? groups.findIndex(group => group.id === after) + 1 : 0;
  const items = [];
  let bytes = 0;
  for (const entry of groups.slice(start, start + 10)) {
    const item = { id: entry.id, session: entry.session, source: entry.source, findings: entry.findings };
    const size = Buffer.byteLength(JSON.stringify(item));
    if (items.length && bytes + size > 40_000) break;
    bytes += size; items.push(item);
  }
  return { scanId: state.scanId, nextBatchId: Object.keys(state.batches ?? {})[0] ?? null, coverage: { ...state.coverage, exclusionCount: state.coverage.exclusions.length }, groups: items, pendingGroups: groups.length, next: start + items.length < groups.length ? items.at(-1).id : null };
}

// Pack whole session chunks, largest first. Never mix transcript providers or
// combine two chunks from the same session. Leave room for one finding per
// message in both individual and combined batches.
function packBatches(chunks) {
  const packs = [];
  for (const { part, chars } of chunks.sort((a, b) => b.chars - a.chars)) {
    const { source, session, ids } = part;
    let pack = chars <= INPUT_CHARS / 2 && packs.find(p => p.source === source &&
      p.chars + chars <= INPUT_CHARS && p.count + ids.length <= MAX_FINDINGS &&
      !p.parts.some(item => item.session === session));
    if (!pack) {
      pack = { source, parts: [], chars: 0, count: 0 };
      packs.push(pack);
    }
    pack.parts.push(part);
    pack.count += ids.length;
    pack.chars += chars;
  }
  return Object.fromEntries(packs.map(({ source, parts }) => [
    hash([source, parts.map(({ session, ids }) => [session, ids])]), { source, parts }
  ]));
}

// Keep only source references in the private journal. The parent host delegates
// the bounded text returned by batch; submit verifies it against the live source.
async function scan(options, state, persist) {
  const { now, since, host, config, home, codexHome, claudeHome } = options;
  const coverage = { since: new Date(since).toISOString(), through: new Date(now).toISOString(), host,
    sessions: 0, preBindingMessages: 0, unprocessedMessages: 0, analyzedMessages: 0, reusedMessages: 0, failures: [], exclusions: [] };
  const bindings = new Map(), sessions = new Set();
  const known = new Set([...Object.keys(state.seen), ...Object.values(state.pending).flatMap(g => g.messages.map(m => m.id))]);
  const chunks = [];
  for await (const file of transcripts({ home, codexHome, claudeHome, failures: coverage.failures })) {
    let ids = [], attribution = [], chars = 0;
    function queue() {
      if (!ids.length) return;
      // Existing message IDs omit role and cwd. Bind them to this handoff
      // separately so that older receipts still suppress processed messages.
      chunks.push({ part: { ...file, ids, attributionHash: hash(attribution) }, chars });
      coverage.unprocessedMessages += ids.length;
      ids = []; attribution = []; chars = 0;
    }
    try {
      for await (const message of readMessages(file.path, file.source, file.session, config, since, now, bindings, coverage)) {
        sessions.add(file.source + '/' + file.session);
        if (known.has(message.id)) { coverage.reusedMessages++; continue; }
        known.add(message.id);
        if (ids.length >= MAX_FINDINGS || chars + message.text.length + 300 > INPUT_CHARS) queue();
        ids.push(message.id);
        attribution.push([message.role, message.cwd]);
        chars += message.text.length + 300;
      }
    } catch {
      coverage.failures.push({ source: file.source, reason: 'unreadable_session' });
    }
    queue();
  }
  coverage.sessions = sessions.size;
  Object.assign(state, { scanId: randomUUID(), batches: packBatches(chunks), batchReceipts: {}, coverage });
  await persist();
  return page(state);
}

async function readPart(batch, config, coverage, now) {
  const since = Math.max(Date.parse(coverage.since), now - WINDOW);
  const wanted = new Set(batch.ids), messages = [];
  for await (const m of readMessages(batch.path, batch.source, batch.session, config, since,
    Date.parse(coverage.through), new Map(), { preBindingMessages: 0 })) {
    if (wanted.has(m.id)) messages.push(m);
    if (messages.length === wanted.size) break;
  }
  if (messages.length !== batch.ids.length || messages.some((m, i) => m.id !== batch.ids[i])) throw Error('batch_changed');
  if (batch.attributionHash !== undefined && hash(messages.map(m => [m.role, m.cwd])) !== batch.attributionHash) throw Error('batch_changed');
  return messages;
}

function savePart(state, projectId, batch, messages, items) {
  if (items.length) {
    const refs = messages.map(({ id, timestamp }) => ({ id, timestamp }));
    const dates = new Map();
    for (const m of messages) dates.set(m.cwd, Math.min(m.timestamp, dates.get(m.cwd) ?? Infinity));
    const origins = Array.from(dates, ([cwd, first]) => ({ cwd, first }));
    const id = hash([projectId, batch.source, batch.session, refs]);
    state.pending[id] = { id, source: batch.source, session: batch.session, origins, messages: refs, findings: items };
  } else {
    for (const m of messages) state.seen[m.id] = m.timestamp;
  }
  state.coverage.analyzedMessages += messages.length;
  state.coverage.unprocessedMessages -= messages.length;
}

async function handleBatch(action, input, state, config, now, persist) {
  const { batchId } = input;
  if (typeof batchId !== 'string' || !/^[a-f0-9]{64}$/.test(batchId)) throw Error('invalid_batch');
  const signature = action === 'batch' ? null : hash([action, input.findings ?? null, input.reason ?? null]);
  if (signature && state.batchReceipts?.[batchId] === signature) return page(state);
  const batch = state.batches?.[batchId];
  if (!batch) throw Error('unknown_batch');
  const parts = batch.parts ?? [batch]; // also accept in-flight single-session journals
  if (action === 'defer') {
    if (!['subagent_unavailable', 'unverified_model_output', 'batch_changed', 'user_excluded'].includes(input.reason)) throw Error('invalid_reason');
    const records = input.reason === 'user_excluded' ? state.coverage.exclusions : state.coverage.failures;
    for (const { source, session } of parts) records.push({ source, session, reason: input.reason });
  } else {
    // Revalidate every source and every citation before advancing any receipt.
    const groups = [];
    for (const part of parts) groups.push(await readPart(part, config, state.coverage, now));
    if (action === 'batch') return { scanId: state.scanId, batchId, source: batch.source, host: state.coverage.host,
      messages: groups.flatMap((group, index) => group.map(({ id, role, timestamp, text }) =>
        ({ id, role, timestamp, text, ...(groups.length > 1 && { segment: index + 1 }) }))) };
    const items = findings(input, groups.flat());
    for (const [index, part] of parts.entries()) {
      savePart(state, input.projectId, part, groups[index], items.filter(item => item.evidence[0].session === part.session));
    }
  }
  delete state.batches[batchId];
  state.batchReceipts[batchId] = signature;
  await persist();
  return page(state);
}

export async function dreamSessions(action, directory, input, options = {}) {
  if (!isAbsolute(directory) || !UUID.test(input?.projectId)) throw Error('invalid_project');
  const root = await realpath(directory);
  const config = await binding(root);
  const check = async () => {
    const current = await binding(root);
    if (current.project_id !== input.projectId || current.workspace_id !== config.workspace_id) throw Object.assign(Error('binding_changed'), { code: 'binding_changed' });
  };
  await check();
  const home = options.home ?? homedir();
  const base = options.storage ?? await storageBase({}, root);
  const dir = join(base, 'dream-sessions', input.projectId);
  await privateDir(dir);
  const path = join(dir, 'review.json');
  return withStateLock(path, async () => {
    await check();
    const now = options.now ?? Date.now();
    const suppliedSince = serverStart(input.initialSince, now);
    if (suppliedSince !== undefined && action !== 'scan') throw Error('invalid_initial_since');
    const previous = await readJson(path).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    const state = previous ?? emptyState();
    prune(state, now - WINDOW);
    const bindings = new Map();
    for (const entry of Object.values(state.pending)) {
      for (const { cwd, first } of entry.origins) {
        const current = await boundDirectory(cwd, config, bindings);
        if (!current || first < current.since) { delete state.pending[entry.id]; break; }
      }
    }
    const persist = async () => {
      await check();
      try { await saveJson(path, state); }
      catch { throw Object.assign(Error('cannot_save_review'), { code: 'cannot_save_review' }); }
    };
    if (action === 'scan') {
      if (!isClient(input.host)) throw Error('invalid_host');
      // Other clients may receive Codex/Claude history only after explicit consent.
      if (!['codex', 'claude'].includes(input.host) && input.conversationConsent !== true) throw Error('consent_required');
      if (state.initialSince === undefined) {
        // Older journals may already contain unacknowledged or failed ranges.
        // Preserve their effective lower bound instead of moving it to a newer server run.
        const legacySince = previous ? Date.parse(state.coverage?.since) : NaN;
        state.initialSince = previous ? (Number.isFinite(legacySince) ? legacySince : now - WINDOW) : (suppliedSince ?? now - WINDOW);
        await persist(); // even a crash before the first model call must retain this baseline
      }
      if (!Number.isSafeInteger(state.initialSince) || state.initialSince > now) throw Error('invalid_initial_since');
      const since = Math.max(state.initialSince, now - WINDOW);
      return scan({ config, home, host: input.host, now, since, codexHome: options.codexHome ?? process.env.CODEX_HOME, claudeHome: options.claudeHome ?? process.env.CLAUDE_CONFIG_DIR }, state, persist);
    }
    if (!state.scanId || input.scanId !== state.scanId) throw Error('stale_scan');
    state.coverage.exclusions ??= [];
    if (['batch', 'submit', 'defer'].includes(action)) return handleBatch(action, input, state, config, now, persist);
    if (action === 'page') return page(state, input.after);
    if (action !== 'ack' || !Array.isArray(input.groups) || !input.groups.length || input.groups.length > 100) throw Error('invalid_ack');
    for (const id of input.groups) {
      if (!Object.hasOwn(state.pending, id) && !Object.hasOwn(state.receipts, id)) throw Error('unknown_group');
    }
    for (const id of input.groups) {
      const entry = state.pending[id];
      if (!entry) continue;
      for (const m of entry.messages) state.seen[m.id] = m.timestamp;
      state.receipts[id] = now;
      delete state.pending[id];
    }
    await persist();
    return { acknowledged: input.groups.length, pendingGroups: Object.keys(state.pending).length };
  });
}
