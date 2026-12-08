import { createHash, randomBytes } from 'node:crypto';
import { lstat, opendir, readFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { parseArgs, promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { SetupError } from './setup.mjs';

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const fail = message => { throw new SetupError('initial-import', message); };
const string = (s, limit) => typeof s === 'string' && s.trim().length > 0 && s.length <= limit;
const safeCode = code => typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? code : 'MCP_ERROR';

async function readJson(stream, limit) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of stream) {
    bytes += chunk.length;
    if (bytes > limit) fail('JSON input exceeds the size limit.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { fail('Expected a UTF-8 JSON object.'); }
}

function candidateRows(draft, binding) {
  if (!uuid.test(binding?.project_id) || draft?.projectId !== binding.project_id) fail('The draft must match the governed project binding.');
  if (!/^\d{4}-\d\d-\d\d$/.test(draft.created) || new Date(draft.created).toJSON()?.slice(0, 10) !== draft.created) fail('Invalid document creation date.');
  if (!Array.isArray(draft.items) || !draft.items.length) fail('No documents to review.');
  const paths = new Set();
  return draft.items.map((item, index) => {
    const { path, title, tldr, source, bodyMarkdown, tags = [] } = item ?? {};
    if (!string(path, 500) || !path.startsWith('docs/') || !path.endsWith('.md') || path !== path.normalize('NFC') ||
        /[\\\x00-\x1f\x7f]/.test(path) || path.split('/').some(part => !part.trim() || part !== part.trim() || part === '.' || part === '..') || paths.has(path)) fail('Invalid or duplicate destination at item ' + (index + 1));
    if (!string(title, 200) || !string(tldr, 500) || !string(source, 4000) || !string(bodyMarkdown, 1048576) || Buffer.byteLength(bodyMarkdown) > 1048576 ||
        !Array.isArray(tags) || tags.length > 20 || tags.some(tag => !string(tag, 50))) fail('Invalid document metadata or Markdown at item ' + (index + 1));
    paths.add(path);
    const args = { project_id: binding.project_id, path, title, tldr, tags, bodyMarkdown, created: draft.created, reason: 'Foundocs initial import' };
    // A lost acknowledgement can be replayed from the same draft, even after restart.
    const h = createHash('sha256').update(JSON.stringify(args)).digest('hex');
    args.requestId = [h.slice(0, 8), h.slice(8, 12), '4' + h.slice(13, 16), '8' + h.slice(17, 20), h.slice(20, 32)].join('-');
    return { args, source, selected: true, outcome: 'pending', code: null };
  });
}

async function connectImportClient(root, binding, clientName, storage) {
  const argv = binding.workspace_id
    ? ['mcp-global', '--client', clientName, '--workspace', binding.workspace_id, ...(storage ? ['--storage', storage] : [])]
    : ['mcp', '--project-id', binding.project_id];
  const client = new Client({ name: 'foundocs-initial-import', version: '1' });
  try {
    const env = { ...process.env, ...(storage ? { FOUNDOCS_SETUP_HOME: storage } : {}) };
    await client.connect(new StdioClientTransport({ command: process.execPath, cwd: root, env, stderr: 'ignore',
      args: [fileURLToPath(new URL('./cli.mjs', import.meta.url)), ...argv] }));
    return client;
  } catch (error) { await client.close().catch(() => {}); throw error; }
}

async function connectWriter(root, binding, clientName, storage) {
  const client = await connectImportClient(root, binding, clientName, storage);
  try {
    const { tools } = await client.listTools();
    const tool = tools.find(tool => tool.name === 'create_doc');
    if (!tool) fail('This binding has no create_doc tool.');
    const schema = tool.inputSchema.properties ?? {};
    const defaults = {};
    if (schema.scope) defaults.scope = 'project';
    if (schema.tree) defaults.tree = 'unified';
    if (schema.kind) defaults.kind = 'document';
    if (schema.category) defaults.category = null;
    return {
      async create(args) {
        const result = await client.callTool({ name: 'create_doc', arguments: { ...defaults, ...args } });
        const body = result.structuredContent ?? JSON.parse(result.content.find(part => part.type === 'text')?.text ?? '{}');
        if (result.isError || body.ok !== true) return safeCode(body.error?.code);
        return body.data?.path === args.path && body.data?.projectId === binding.project_id ? null : 'UNVERIFIED_RESPONSE';
      },
      close: () => client.close(),
    };
  } catch (error) { await client.close().catch(() => {}); throw error; }
}

const offerQuestion = '문서 초기 동기화를 하시겠어요? 초기 동기화를 하면 이 프로젝트에 있는 문서 및 파악 할 수 있는 정보를 Foundocs에 업로드합니다.';
const setupFiles = new Set(['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'FOUNDOCS.md', 'foundocs.json', 'steerdocs.json']);
const excludedFolders = new Set(['node_modules', 'vendor', 'venv', 'build', 'dist', 'coverage', 'target', '__pycache__']);
const ignoredName = name => name.startsWith('.') || excludedFolders.has(name);
const projectFile = path => !setupFiles.has(path) && !/^(?:LICENSE|LICENCE|COPYING)(?:\.|$)/i.test(path) &&
  !path.split('/').some(ignoredName);

async function existingProject(root) {
  // A repository may already contain ignored build output, even immediately after setup.
  const git = await lstat(join(root, '.git')).catch(() => null);
  if (git) {
    const { stdout } = await promisify(execFile)('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      { cwd: root, maxBuffer: 32 * 1024 * 1024 });
    for (const path of stdout.split('\0')) {
      if (!path || !projectFile(path)) continue;
      const info = await lstat(join(root, path)).catch(() => null);
      if (info?.isFile() && info.size) return true;
    }
    return false;
  }
  async function visit(directory, prefix) {
    for await (const entry of await opendir(directory)) {
      if (ignoredName(entry.name)) continue;
      const path = join(directory, entry.name);
      const relative = prefix + entry.name;
      if (entry.isFile() && projectFile(relative) && (await lstat(path)).size) return true;
      if (entry.isDirectory() && await visit(path, relative + '/')) return true;
    }
    return false;
  }
  return visit(root, '');
}

async function syncOffer(root, binding, clientName, storage) {
  if (!uuid.test(binding.project_id) || !await existingProject(root)) return { offer: false };
  const client = await connectImportClient(root, binding, clientName, storage);
  try {
    const { tools } = await client.listTools();
    const schema = tools.find(tool => tool.name === 'search_docs')?.inputSchema.properties;
    if (!schema?.scope || !schema.memoryStatus || !schema.view) return { offer: false };
    const result = await client.callTool({ name: 'search_docs', arguments: {
      project_id: binding.project_id, scope: 'project', view: 'preview', memoryStatus: 'all', limit: 1,
    } });
    const body = result.structuredContent ?? JSON.parse(result.content.find(part => part.type === 'text')?.text ?? '{}');
    const page = body.data;
    const empty = !result.isError && body.ok === true && Array.isArray(page?.items) &&
      page.items.length === 0 && page.nextCursor === null;
    return empty ? { offer: true, question: offerQuestion } : { offer: false };
  } finally { await client.close(); }
}

export async function openReview({ draft, binding, writer }) {
  const rows = candidateRows(draft, binding);
  const page = await readFile(new URL('../templates/initial-import.html', import.meta.url));
  let revision = 1, phase = 'review', origin;
  const prefix = '/' + randomBytes(24).toString('hex') + '/';
  const snapshot = () => ({ projectId: binding.project_id, revision, phase,
    items: rows.map(({ args, source, selected, outcome, code }) => ({ path: args.path, title: args.title, source, selected, outcome, code })) });

  async function upload(batch) {
    let connection;
    try {
      connection = await writer();
      for (const row of batch) {
        let code;
        try { code = await connection.create(row.args); }
        catch (error) { code = safeCode(error.data?.code); }
        row.code = code;
        row.outcome = !code ? 'created' : code === 'PATH_CONFLICT' ? 'skipped' : 'failed';
        if (['UNAUTHENTICATED', 'FORBIDDEN', 'RATE_LIMITED'].includes(code)) break;
      }
    } finally {
      for (const row of batch) {
        if (row.outcome === 'pending') { row.outcome = 'failed'; row.code = 'CONNECTION_INTERRUPTED'; }
      }
      phase = 'finished';
      await connection?.close().catch(() => {});
    }
  }
  function handleAction(action, data) {
    if (data?.revision !== revision || phase === 'uploading') return 409;
    if (action === 'retry') {
      if (phase !== 'finished') return 409;
      const failed = rows.filter(row => row.outcome === 'failed');
      if (!failed.length) return 409;
      failed.forEach(row => { row.outcome = 'pending'; row.code = null; });
      phase = 'uploading'; revision++;
      void upload(failed).catch(() => {});
      return 202;
    }
    if (phase !== 'review') return 409;
    if (action === 'select') {
      const { path, selected } = data;
      if (typeof path !== 'string' || typeof selected !== 'boolean') return 400;
      const matches = rows.filter(row => row.args.path === path || row.args.path.startsWith(path + '/'));
      if (!matches.length) return 400;
      matches.forEach(row => { row.selected = selected; });
    } else if (action === 'approve') {
      const exclude = data.exclude ?? [];
      if (!Array.isArray(exclude) || exclude.some(p => typeof p !== 'string' || !rows.some(r => r.args.path === p || r.args.path.startsWith(p + '/')))) return 400;
      const batch = rows.filter(r => r.selected && !exclude.some(p => r.args.path === p || r.args.path.startsWith(p + '/')));
      if (!batch.length) return 400;
      const selected = new Set(batch);
      rows.forEach(row => { row.selected = selected.has(row); });
      phase = 'uploading';
      void upload(batch).catch(() => {});
    } else return 404;
    revision++;
    return action === 'approve' ? 202 : 200;
  }
  const server = createServer(async (req, res) => {
    const reply = (status, data) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    try {
      if (req.headers.host !== new URL(origin).host || !req.url.startsWith(prefix)) return reply(404, {});
      const route = req.url.slice(prefix.length);
      if (req.method === 'GET') {
        if (route === '') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page);
        if (route === 'state') return reply(200, snapshot());
        if (/^document\/\d+$/.test(route)) {
          const row = rows[Number(route.slice(9))];
          if (row) return reply(200, { bodyMarkdown: row.args.bodyMarkdown, tldr: row.args.tldr, tags: row.args.tags });
        }
        return reply(404, {});
      }
      if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return reply(403, {});
      const data = await readJson(req, 1024 * 1024);
      const status = handleAction(route, data);
      return reply(status, snapshot());
    } catch { return reply(400, {}); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  origin = 'http://127.0.0.1:' + server.address().port;
  return { url: origin + prefix, server };
}

export async function initialImport([action, ...args]) {
  const { values } = parseArgs({ args, options: { root: { type: 'string' }, client: { type: 'string' }, storage: { type: 'string' }, url: { type: 'string' }, exclude: { type: 'string', multiple: true } } });
  if (action === 'review' || action === 'offer') {
    if (!isAbsolute(values.root ?? '') || !['codex', 'claude', 'gemini'].includes(values.client)) fail('Supply --root ABSOLUTE_PATH and --client codex, claude or gemini.');
    const root = await realpath(values.root);
    const readBinding = async () => JSON.parse(await readFile(join(root, 'foundocs.json'), 'utf8'));
    const binding = await readBinding();
    if (action === 'offer') {
      const result = await syncOffer(root, binding, values.client, values.storage);
      process.stdout.write(JSON.stringify(result) + '\n');
      return;
    }
    const draft = await readJson(process.stdin, 64 * 1024 * 1024);
    const review = await openReview({ draft, binding, writer: async () => {
      const current = await readBinding();
      if (current.project_id !== binding.project_id || current.workspace_id !== binding.workspace_id) fail('Project binding changed.');
      return connectWriter(root, binding, values.client, values.storage);
    } });
    process.stdout.write(JSON.stringify({ reviewUrl: review.url, count: draft.items.length }) + '\n');
    return;
  }
  if (!['status', 'approve', 'retry'].includes(action) || !/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}\/$/.test(values.url ?? '') ||
      (values.exclude && action !== 'approve')) fail('Use status, approve or retry with the URL printed by the local review.');
  const base = new URL(values.url);
  const request = async (path, init) => {
    const response = await fetch(new URL(path, base), { ...init, redirect: 'error' });
    if (!response.ok) fail('Review request was rejected (HTTP ' + response.status + '). Check the current selection and phase.');
    return response.json();
  };
  let state = await request('state');
  if (action !== 'status') state = await request(action, { method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base.origin },
    body: JSON.stringify({ revision: state.revision, exclude: values.exclude }) });
  process.stdout.write(JSON.stringify(state) + '\n');
}
