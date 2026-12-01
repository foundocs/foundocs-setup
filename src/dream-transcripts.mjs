import { constants } from 'node:fs';
import { open, realpath, readdir, lstat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { UUID, sha256 } from './effect-core.mjs';

export const WINDOW = 30 * 24 * 60 * 60 * 1000;
export const INPUT_CHARS = 24_000;

async function* files(dir, failures, source, top = true) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); }
  catch (error) {
    if (!top || error.code !== 'ENOENT') failures.push({ source, reason: 'unreadable_directory' });
    return;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(path, failures, source, false);
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) yield path;
  }
}

export function safeText(text) {
  if (typeof text !== 'string' || /-----BEGIN [A-Z ]*PRIVATE KEY-----|<environment_context>|^# AGENTS\.md instructions|^<local-command|^<command-name>|^<system-reminder>|^<instructions>|^<INSTRUCTIONS>|^<environment_context>|^<user_instructions>|^<turn_aborted>|^<local-command-caveat>|^<subagent_notification>|^<permissions instructions>/i.test(text.trim())) return '';
  return text.replace(/(\bauthorization\s*[:=]\s*)(?:bearer|basic)\s+[^\s,;]+/ig, '$1[redacted]')
    .replace(/\b(?:sk-[\w-]{12,}|sd_(?:agent|setup|key)_[\w-]{8,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[\w]{16,}|AKIA[A-Z0-9]{16})\b/g, '[redacted]')
    .replace(/\bBearer\s+[a-z0-9+/.=_-]+/ig, 'Bearer [redacted]')
    .replace(/(\b(?:authorization|api[_-]?key|password|access[_-]?token|secret)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/ig, '$1[redacted]');
}

async function readBindingAt(path) {
  let file;
  try {
    file = await open(join(path, 'foundocs.json'), constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 64 * 1024) return null;
    const cfg = JSON.parse(await file.readFile('utf8'));
    // A folder may have been rebound or the config copied into a new checkout.
    // Only trust messages after the current binding is known to have existed.
    // ctime guards manual replacement or an in-place edit carrying an old epoch.
    const stamp = Date.parse(cfg.session_history_since);
    return { ...cfg, since: Math.max(Math.ceil(stat.ctimeMs), Number.isFinite(stamp) ? stamp : 0) };
  } catch (e) { return e.code === 'ENOENT' ? undefined : null; }
  finally { await file?.close(); }
}

// The destination always comes from the explicit invocation. These local
// bindings only prove attribution of transcript metadata, including another
// checkout linked to the same exact project. A Git boundary ends the search.
export async function boundDirectory(cwd, config, bindings = new Map()) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) return null;
  if (bindings.has(cwd)) return bindings.get(cwd);
  let path = await realpath(cwd).catch(() => null), found = null;
  while (path) {
    const cfg = await readBindingAt(path);
    if (cfg !== undefined) {
      if (cfg?.project_id === config.project_id && (!cfg.workspace_id || !config.workspace_id || cfg.workspace_id === config.workspace_id)) found = { root: path, since: cfg.since };
      break;
    }
    try { await lstat(join(path, '.git')); break; }
    catch (e) { if (e.code !== 'ENOENT') break; }
    if (dirname(path) === path) break;
    path = dirname(path);
  }
  bindings.set(cwd, found);
  return found;
}

function spokenText(role, content) {
  const types = role === 'user' ? ['text', 'input_text'] : ['text', 'output_text'];
  if (typeof content === 'string') return safeText(content);
  if (!Array.isArray(content)) return '';
  return content.filter(part => types.includes(part?.type)).map(part => safeText(part.text)).filter(Boolean).join('\n');
}

export async function* readMessages(path, source, session, config, since, now, bindings, coverage) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.mtimeMs < since) return;
    const input = file.createReadStream({ autoClose: false, end: stat.size - 1 });
    const lines = createInterface({ input, crlfDelay: Infinity });
    let position = 0, origin = null, cwd;
    try {
      for await (const line of lines) {
        position++;
        if (!line.trim()) continue;
        // A concurrently appended, incomplete record is left for a later scan.
        const event = JSON.parse(line);
        if (source === 'codex') {
          const p = event.payload;
          if (position === 1) {
            if (event.type !== 'session_meta' || p?.id !== session || p.source === 'subagent' || p.source?.subagent) return;
            cwd = p.cwd;
            origin = await boundDirectory(cwd, config, bindings);
            if (!origin) return;
            continue;
          }
          if (event.type === 'session_meta') return;
          if (event.type === 'turn_context') { cwd = p?.cwd; origin = await boundDirectory(cwd, config, bindings); continue; }
          if (!origin || event.type !== 'response_item' || p?.type !== 'message') continue;
          if (p.channel && !['final', 'commentary'].includes(p.channel)) continue;
          if (p.phase && !['final_answer', 'commentary'].includes(p.phase)) continue;
          if (p.recipient && p.recipient !== 'all') continue;
        } else {
          if (event.type !== 'user' && event.type !== 'assistant') continue;
          if (event.sessionId !== session || event.isMeta || event.isSidechain || event.parent_tool_use_id || event.isCompactSummary || event.isApiErrorMessage) continue;
          const first = cwd === undefined;
          cwd = event.cwd;
          origin = await boundDirectory(cwd, config, bindings);
          if (!origin) { if (first) return; continue; }
        }
        const msg = source === 'codex' ? event.payload : event.message;
        if (!['user', 'assistant'].includes(msg?.role) || (source === 'claude' && msg.role !== event.type)) continue;
        const timestamp = Date.parse(event.timestamp);
        if (!Number.isFinite(timestamp) || timestamp < since || timestamp > now) continue;
        if (timestamp < origin.since) { coverage.preBindingMessages++; continue; }
        const text = spokenText(msg.role, msg.content);
        if (!text.trim()) continue;
        // Split very long messages instead of skipping their remaining content.
        for (let start = 0; start < text.length; start += INPUT_CHARS - 1024) {
          const part = text.slice(start, start + INPUT_CHARS - 1024);
          const id = sha256(JSON.stringify([source, session, position, start, timestamp, part]));
          yield { id, source, session, cwd, line: position, start, timestamp, role: msg.role, text: part };
        }
      }
    } finally { lines.close(); input.destroy(); }
  } finally { await file.close(); }
}

export async function* transcripts({ home, codexHome, claudeHome, failures }) {
  const codex = codexHome || join(home, '.codex');
  const claude = claudeHome || join(home, '.claude');
  const directories = [{ source: 'codex', path: join(codex, 'sessions') }, { source: 'codex', path: join(codex, 'archived_sessions') }];
  const projects = join(claude, 'projects');
  let entries;
  try { entries = await readdir(projects, { withFileTypes: true }); }
  catch (error) { if (error.code !== 'ENOENT') failures.push({ source: 'claude', reason: 'unreadable_directory' }); }
  // Claude project directory names are lossy encodings and can be truncated.
  // Inspect per-session cwd metadata instead of inferring identity from a name.
  for (const entry of entries ?? []) if (entry.isDirectory()) directories.push({ source: 'claude', path: join(projects, entry.name) });
  for (const dir of directories) {
    for await (const path of files(dir.path, failures, dir.source)) {
      const name = basename(path, '.jsonl');
      if (dir.source === 'codex' && !name.startsWith('rollout-')) continue;
      const session = dir.source === 'codex' ? name.slice(-36) : name;
      if (UUID.test(session)) yield { source: dir.source, session, path };
    }
  }
}
