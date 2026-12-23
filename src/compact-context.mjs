// Compact output is opt-in. Keep remote authorization, source identities and
// feedback on the server. Never parse document text as shell instructions.
import { rankedContext } from './ranked-context.mjs';
const symbol = /[a-zA-Z0-9]+(?:[_-][a-zA-Z0-9]+)+|[a-z]+[A-Z][a-zA-Z0-9]*/g;
const stop = new Set('which what when where how does this that from into have with about 어떤 무슨 어떻게 언제 어디 대해 알려줘 경우'.split(' '));

function terms(question) {
  const words = question.toLowerCase().match(/[\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+)*/gu) ?? [];
  return [...new Set(words.map(word => word.replace(/(?<=[가-힣]{2})(?:에서|으로|에는|의|할|과|와|이|가|을|를|은|는|도|에)$/, ''))
    .filter(word => word.length > 1 && !stop.has(word)))];
}

function evidence(data) {
  const rows = [];
  if (!data?.output?.startsWith('Evidence: ') || !data.complete || !Array.isArray(data.sources)) return null;
  let source, lines;
  for (const line of data.output.split('\n').slice(1)) {
    const header = /^(\/.*):(\d+)-(\d+)$/.exec(line);
    if (header) {
      source = data.sources.find(x => x.path === header[1]);
      if (!source) return null;
      lines = header[2] + '-' + header[3];
    } else if (line.trim() && source) {
      rows.push({ source, lines, text: line.trim() });
    }
  }
  return rows;
}

function score(rows, words, identifiers) {
  return rows.map(row => {
    const text = row.text.toLowerCase();
    const hits = words.filter(word => text.includes(word)).length;
    const exact = identifiers.filter(id => text.includes(id)).length;
    const weight = hits + 3 * exact + (row.semantic ? 1.5 : 0) - (text.endsWith('?') ? 2 : 0);
    return { ...row, hits, exact, weight };
  }).sort((a,b) => b.weight - a.weight);
}

function project(taskId, rows, route, weak) {
  const items = [];
  let left = 1150;
  for (const row of rows) {
    const { source, lines, text, receipt } = row;
    if (items.some(x => x.excerpt.includes(text) || text.includes(x.excerpt))) continue;
    const chars = Array.from(text);
    const size = Math.min(left, 760);
    if (size < 90 || (items.length && chars.length > size)) continue;
    // Unicode scalar offsets are end-exclusive. Explorer ranges locate the
    // containing passage, since leading empty lines can be trimmed remotely.
    const item = { path: source.scopedPath ?? source.path, version: receipt?.version ?? source.version,
      ...(lines ? { lines } : { startOffset: source.startOffset, endOffset: source.endOffset }),
      excerpt: chars.slice(0, size).join(''), retrievalId: receipt?.retrievalId };
    if (chars.length > size) {
      item.truncated = true;
      if (!lines) item.endOffset = item.startOffset + size;
    }
    items.push(item);
    left -= Math.min(size, chars.length);
    if (items.length === 3) break;
  }
  return { taskId, result: { ok: true, data: { route, weak: weak || !items.length, items } } };
}

export async function compactContext({ taskId, question, available, read, resultBody, brief = false }) {
  const supports = name => available.some(tool => tool.name === name);
  const explorer = available.find(tool => tool.name === 'explore_docs')?.description;
  if (explorer?.includes('evidence --ranked') && Array.from(question).length <= 512) {
    const focused = explorer.includes('evidence --ranked --focus');
    const withContext = !focused && brief && question.trim().length > 1 &&
      explorer.includes('evidence --ranked --context');
    return rankedContext({ taskId, question, read, resultBody, focused, withContext,
      semantic: supports('semantic_search_docs') });
  }
  const words = terms(question);
  const ids = [...new Set((question.match(symbol) ?? []).map(x => x.toLowerCase()))];
  const full = result => ({ taskId, result: resultBody(result) });
  const failed = r => r.isError || r.structuredContent?.ok === false;
  const annotate = (row,data) => ({ ...row, receipt: data.retrievals?.find(x => x.contentId === row.source.id) });
  let lexical = [], weak = true, fallback;
  if (supports('explore_docs') && (Array.from(question).length <= 512 || !supports('semantic_search_docs')) &&
      question.trim() !== '--terms') {
    const result = await read('explore_docs', { command: 'evidence ' + JSON.stringify(question) + ' /docs' });
    const data = result.structuredContent?.data;
    if (failed(result)) return full(result);
    const rows = evidence(data);
    if (!rows) return full(result);
    fallback = result;
    lexical = score(rows.map(row => annotate(row,data)), words, ids);
    const top = lexical[0];
    weak = !data.output.startsWith('Evidence: matched') || !top || top.text.endsWith('?') ||
      top.exact < ids.length || (!ids.length && top.hits < Math.max(2, Math.ceil(words.length * .55)));
    if (!weak) {
      const relevant = lexical.filter(x => x.weight >= top.weight * .55 && x.weight > 0);
      return project(taskId, relevant, 'keyword', false);
    }
  }
  if (supports('semantic_search_docs')) {
    const result = await read('semantic_search_docs', { query: question });
    if (failed(result)) return full(result);
    const data = result.structuredContent?.data;
    if (data?.status === 'ready' && data.items?.length) {
      const semantic = data.items.map(source => annotate({source, text:source.excerpt, semantic:true}, data));
      const ranked = score([...lexical, ...semantic], words, ids);
      return project(taskId, ranked, lexical.length ? 'hybrid' : 'semantic',
        ranked[0].exact < ids.length || !ranked[0].hits);
    }
    if (!fallback) return full(result);
  }
  return fallback ? project(taskId, lexical, 'keyword', weak) : null;
}

// Preserve metadata needed for edits and paging on ordinary reads. Only the
// explicitly supported discovery views can omit edit data. Never filter writes.
export function compactRead(name, args, result) {
  if (result?.ok !== true || !result.data) return result;
  const data = result.data;
  const preview = ({ scopedPath, path, title, tldr, tldrTruncated, version, retrievalContext }) =>
    ({ path: scopedPath ?? path, title, tldr, tldrTruncated, version, retrievalContext });
  if (name === 'search_docs' && args.view === 'preview' && data.view === 'preview' && Array.isArray(data.items)) {
    return { ok: true, data: { ...data, items: data.items.map(preview) } };
  }
  if (name === 'get_project_context' && data.view === 'index-v2' && Array.isArray(data.documents?.items)) {
    return { ok: true, data: { ...data, documents: { ...data.documents, items: data.documents.items.map(preview) } } };
  }
  if (name === 'get_doc' || name === 'get_docs') {
    const doc = row => {
      if (typeof row?.bodyMarkdown !== 'string' || row.sharedLink || row.scope !== 'project') return row;
      const { workspaceId, projectId, projectSlug, categoryTag, deletedAt, ...body } = row;
      return deletedAt ? row : body;
    };
    if (name === 'get_doc') return { ok:true, data:doc(data) };
    if (Array.isArray(data.items)) return { ok:true, data:{ ...data, items:data.items.map(item =>
      item.ok ? { ...item, data:doc(item.data) } : item) } };
  }
  return result;
}
