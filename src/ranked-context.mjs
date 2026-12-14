import { withinBudget } from '../dist/brief-budget.mjs';

// This protocol is opt-in. Old servers continue to receive plain evidence.
function readRanked(data) {
  if (!data?.complete || !Array.isArray(data.sources)) return;
  const [header, ...lines] = data.output?.split('\n') ?? [];
  if (!/^Evidence: ranked (weak|matched)\b/.test(header)) return;
  const rows = [];
  for (const line of lines) {
    if (!line) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      return;
    }
    const source = data.sources.find((x) => x.path === '/' + row?.path);
    if (
      !source ||
      !Number.isSafeInteger(row.line) ||
      row.line < 1 ||
      typeof row.text !== 'string' ||
      !row.text ||
      !Number.isFinite(row.score)
    )
      return;
    const receipt = data.retrievals?.find((x) => x.contentId === source.id);
    rows.push({
      source,
      receipt,
      text: row.text,
      lines: row.line + '-' + row.line,
      score: row.score,
      project: row.project === true,
    });
  }
  return { rows, weak: header.startsWith('Evidence: ranked weak') };
}

// A file name is a second signal when the first semantic match only
// mentions the topic in passing. Keep the existing lead and one other
// passage. Never displace exact numeric evidence.
function semanticAlternative(question, rows, dense) {
  if (
    dense.length < 2 ||
    rows.length < 2 ||
    (rows.length === 2 && !dense[0].complement) ||
    /\d/.test(question) ||
    rows.some((r) => r.score >= 1)
  ) return;
  const path = (r) => (r.source.scopedPath ?? r.source.path)?.replace(/^\//, '');
  const terms = new Set(question.toLowerCase().match(/[a-z][a-z0-9]*(?:\.[a-z]+)?/g) ?? []);
  const crossLanguage = !/[가-힣]/u.test(question) && terms.size >= 4 && /[가-힣]/u.test(dense[0].text);
  function relevance(r) {
    const file = path(r)?.split('/').pop()?.toLowerCase().replace(/\.md$/, '') ?? '';
    const words = file.split(/[-_.]/);
    let weight = 0;
    for (const term of terms) {
      if (term.length < 3 || /^(?:the|and|for|how|what|where|when|can|does|with|from|are)$/.test(term)) continue;
      if (!r.project && term.includes('.') && r.text.toLowerCase().includes(term)) weight += 3;
      else if (words.includes(term) || words.includes(term.replace(/s$/, ''))) weight += 2;
      else if (term.length >= 6 && words.some((w) => w.startsWith(term.slice(0, 6)))) weight++;
    }
    return weight;
  }
  const occupied = new Set([...rows, dense[0]].map(path));
  let best;
  let score = crossLanguage ? 0 : Math.max(1, ...rows.map(relevance));
  for (const candidate of dense.slice(1)) {
    if (!path(candidate) || occupied.has(path(candidate))) continue;
    const weight = relevance(candidate);
    if (weight > score) {
      best = candidate;
      score = weight;
    }
  }
  return best;
}

export async function rankedContext({ taskId, question, read, resultBody, semantic }) {
  const answer = await read('explore_docs', {
    command: 'evidence --ranked ' + JSON.stringify(question) + ' /docs',
    maxChars: 16000,
  });
  const raw = (result) => ({ taskId, result: resultBody(result) });
  const lexical = readRanked(answer.structuredContent?.data);
  if (!lexical || answer.isError || answer.structuredContent?.ok === false) return raw(answer);
  let route = 'keyword';
  const rows = lexical.rows.slice();
  let translated;
  if (lexical.weak && semantic && !(rows[0]?.project && rows.length === 3 && rows[0].score > 1.1)) {
    const reply = await read('semantic_search_docs', { query: question });
    if (reply.isError || reply.structuredContent?.ok === false) return raw(reply);
    const data = reply.structuredContent?.data;
    if (data?.status === 'ready' && data.items?.length) {
      route = rows.length ? 'hybrid' : 'semantic';
      const dense = data.items.map((source) => ({
        source,
        text: source.excerpt,
        receipt: data.retrievals?.find((x) => x.contentId === source.id),
      }));
      // A structured ranking already selects complementary passages. Use dense
      // agreement to break ties, and preserve distinct evidence on ambiguity.
      if (rows[0]?.project) {
        // Reserve one slot for a distinct semantic result on ambiguous
        // project queries. Preserve numeric queries and avoid expanding a concise
        // answer unless both alternatives are weak.
        const first = dense[0];
        const pathOf = (row) => (row.source.scopedPath ?? row.source.path)?.replace(/^\//, '');
        first.complement =
          rows.length >= 2 &&
          !rows.some((r) => pathOf(r) === pathOf(first)) &&
          rows.every((r) => r.score < (rows.length === 2 ? 0.7 : 0.8)) &&
          !/\d/.test(question);
        // In a Latin-script question over Korean prose the lexical matches
        // often consist of incidental product names. Rerank only after the
        // normal source, duplicate and scope checks have selected the set.
        if (
          first.complement &&
          !/[가-힣]/u.test(question) &&
          (question.match(/[a-z]+/gi)?.length ?? 0) >= 4 &&
          /[가-힣]/u.test(first.text)
        ) translated = first;
        if (first.complement && rows.length === 3) {
          // Prefer distinct sources, then agreement with another dense hit.
          // For two passages from one alternative, keep the stronger one.
          const [lead, second, third] = rows;
          const supported = dense.some((r) => pathOf(r) === pathOf(third));
          const keepThird =
            pathOf(second) === pathOf(third)
              ? third.score > second.score
              : pathOf(lead) === pathOf(second) ||
                (pathOf(lead) !== pathOf(third) && (supported || third.score >= second.score * 0.85));
          if (keepThird) rows.push(...rows.splice(1, 1));
        }
        const agrees = (r) =>
          dense.some(
            (d) =>
              (d.source.scopedPath ?? d.source.path) === (r.source.scopedPath ?? r.source.path) &&
              (d.text.includes(r.text) ||
                r.text.includes(d.text) ||
                (r.text.length > 40 && d.text.includes(r.text.slice(12, 40)))),
          );
        if (rows.length > 1 && !agrees(rows[0])) {
          const next = rows.findIndex((r) => r.score >= rows[0].score * 0.95 && agrees(r));
          if (next > 0) rows.unshift(...rows.splice(next, 1));
        }
      }
      const backup = rows[0]?.project && semanticAlternative(question, rows, dense);
      if (backup) {
        // Leave the displaced passages available if a duplicate is skipped.
        backup.complement = true;
        if (dense[0].complement) rows.splice(1, 0, dense[0], backup);
        else rows.splice(2, 0, backup, dense[0]);
        rows.push(...dense.slice(1).filter((r) => r !== backup));
      } else {
        const position = rows[0]?.project
          ? Math.min(dense[0].complement ? 2 : 3, rows.length)
          : rows[0]?.score >= 0.65 ? 1 : 0;
        rows.splice(position, 0, dense[0]);
        rows.splice(3, 0, ...dense.slice(1));
      }
    }
  }
  const items = [];
  for (const row of rows) {
    const { source, receipt, lines, text } = row;
    if (items.length === 3) break;
    if (items.some((i) => i.excerpt.includes(text) || text.includes(i.excerpt))) continue;
    if (
      items.length &&
      row.score === undefined &&
      items.some(
        (i) =>
          i.path === (source.scopedPath ?? source.path) &&
          text.length > 65 &&
          i.excerpt.includes(text.slice(22, 55)),
      )
    )
      continue;
    if (!row.project && items.length && !lexical.weak && row.score < 0.79 * lexical.rows[0].score) continue;
    if (!row.project && items.length === 2 && row.score !== undefined && row.score < 0.7 * lexical.rows[0].score)
      continue;
    if (items.length === 2 && row.score === undefined && !row.complement) continue;
    const path = source.scopedPath ?? source.path;
    // Do not spend a second citation on a near duplicate from the same file.
    const words = new Set(text.toLowerCase().match(/[\p{L}\p{N}_]+/gu));
    if (
      words.size >= 6 &&
      items.some(
        (i) =>
          i.path === path &&
          [...words].filter((w) => i.excerpt.toLowerCase().includes(w)).length >= 0.68 * words.size,
      )
    )
      continue;
    const version = receipt?.version ?? source.version ?? Number(source.versionToken?.match(/:(\d+)"?$/)?.[1]);
    if (!path || !Number.isSafeInteger(version)) return raw(answer);
    items.push({
      path,
      version,
      ...(lines ? { lines } : { startOffset: source.startOffset, endOffset: source.endOffset }),
      excerpt: text,
      retrievalId: receipt?.retrievalId,
    });
  }
  if (translated && items.length === 3) {
    const index = items.findIndex((item) => !item.lines && item.excerpt === translated.text);
    if (index > 0) items.unshift(...items.splice(index, 1));
  }
  // Vector similarity is not a proof that a missing constraint was satisfied.
  return { taskId, result: { ok: true, data: { route, weak: lexical.weak || !items.length, items } } };
}

export function briefContext(answer) {
  const data = answer.result?.data;
  if (
    answer.update ||
    !answer.result?.ok ||
    !['hybrid', 'keyword', 'semantic'].includes(data?.route) ||
    !Array.isArray(data.items)
  )
    return JSON.stringify(answer);
  // The task ID supports list_pending_retrievals without repeating UUIDs per row.
  const line = (item) => {
    const ref = item.lines
      ? ':' +
        item.lines.split('-')[0] +
        (item.lines.split('-')[0] === item.lines.split('-')[1] ? '' : '-' + item.lines.split('-')[1])
      : '#' + item.startOffset + '-' + item.endOffset;
    return JSON.stringify(item.path) + '@' + item.version + ref + ' ' + JSON.stringify(item.excerpt);
  };
  let out = answer.taskId + ' ' + data.route + (data.weak ? ' weak' : '');
  for (const item of data.items) {
    const next = out + '\n' + line(item);
    if (!withinBudget(next)) break;
    out = next;
  }
  if (!out.includes('\n') && !data.weak) out += ' weak';
  return out;
}
