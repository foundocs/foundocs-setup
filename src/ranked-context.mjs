import { posix } from 'node:path';
import { withinBudget } from '../dist/brief-budget.mjs';

function compactRecovery(recovery) {
  if (!recovery) return;
  const short = value => typeof value === 'string' && value.length > 0 && value.length <= 160;
  const terms = Array.isArray(recovery.unmatchedTerms) ? recovery.unmatchedTerms.filter(short).slice(0, 8) : [];
  const candidates = [];
  if (Array.isArray(recovery.candidates)) {
    for (const doc of recovery.candidates) {
      if (!short(doc?.path)) continue;
      const outline = [];
      if (Array.isArray(doc.outline)) {
        for (const section of doc.outline) {
          if (short(section)) outline.push(section);
          else {
            const heading = section?.heading ?? section?.text ?? section?.title;
            if (Number.isSafeInteger(section?.line) && section.line > 0 && short(heading))
              outline.push({ line: section.line, heading });
          }
          if (outline.length === 4) break;
        }
      }
      candidates.push({
        path: doc.path,
        ...(short(doc.title) && { title: doc.title }),
        ...(outline.length && { outline }),
      });
      if (candidates.length === 3) break;
    }
  }
  if (terms.length || candidates.length)
    return { ...(terms.length && { unmatchedTerms: terms }), ...(candidates.length && { candidates }) };
}

// This protocol is opt-in. Old servers continue to receive plain evidence.
function readRanked(data) {
  if (!data?.complete || !Array.isArray(data.sources)) return;
  const [header, ...lines] = data.output?.split('\n') ?? [];
  if (!/^Evidence: ranked (weak|matched)\b/.test(header)) return;
  const rows = [];
  let tier = data.confidence;
  let recovery = data.recovery;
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
    // The match can be inside the passage. Never infer a range from document text.
    const citations = row.citations ?? data.citations;
    const citation = row.endLine == null && Array.isArray(citations) && citations.find(c =>
      c && (c.path === row.path || c.path === source.path || (row.citations && c.path == null)) &&
      (c.version == null || c.version === versionOf({ source, receipt })) &&
      (c.startLine ?? c.line) <= row.line && row.line <= (c.endLine ?? c.line));
    const start = row.startLine ?? citation?.startLine ?? citation?.line ?? row.line;
    const end = row.endLine ?? citation?.endLine ?? row.line;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || start > row.line || end < row.line)
      return;
    if (!rows.length) {
      tier ??= row.confidence;
      recovery ??= row.recovery;
    }
    rows.push({
      source,
      receipt,
      text: row.text,
      lines: start + '-' + end,
      ranged: row.endLine != null || !!citation,
      score: row.score,
      project: row.project === true,
      prose: row.prose,
      summary: typeof row.summary === 'string' && row.summary.length <= 400 ? row.summary : undefined,
    });
  }
  const confidence = ['exact', 'strong', 'partial', 'none'].includes(tier) ? tier : undefined;
  const weak = confidence ? ['partial', 'none'].includes(confidence) : header.startsWith('Evidence: ranked weak');
  return { rows, weak, confidence, recovery: weak ? compactRecovery(recovery) : undefined };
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
  )
    return;
  const path = (r) => (r.source.scopedPath ?? r.source.path)?.replace(/^\//, '');
  const terms = new Set(question.toLowerCase().match(/[a-z][a-z0-9]*(?:\.[a-z]+)?/g) ?? []);
  const crossLanguage = !/[가-힣]/u.test(question) && terms.size >= 4 && /[가-힣]/u.test(dense[0].text);
  function relevance(r) {
    const file = path(r)?.split('/').pop()?.toLowerCase().replace(/\.md$/, '') ?? '';
    const words = file.split(/[-_.]/);
    let weight = 0;
    for (const term of terms) {
      if (term.length < 3 || /^(?:the|and|for|how|what|where|when|can|does|with|from|are)$/.test(term))
        continue;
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

function sourcePath(row) {
  return (row.source.scopedPath ?? row.source.path)?.replace(/^\//, '');
}

// Two-syllable prefixes tolerate common Korean particles. These are only
// coverage hints; they never replace the original question sent to search.
function koreanPrefixes(question) {
  return [...new Set((question.match(/[가-힣]{2,}/gu) ?? []).map((w) => w.slice(0, 2)))];
}

function needsCorroboration(question, rows) {
  if (rows.length !== 1 || !rows[0].project || rows[0].score >= 1 || /\d/.test(question)) return false;
  const keys = koreanPrefixes(question);
  return keys.length >= 6 && keys.filter((k) => rows[0].text.includes(k)).length * 2 <= keys.length;
}

// A secondary vector citation is a navigation aid. Keep one contiguous
// source span, using the same Unicode scalar offsets as the server.
function focusAlternative(row, question, anchors = []) {
  const { text, source } = row;
  const chars = Array.from(text);
  const limit = anchors.length ? 80 : 96;
  if (
    chars.length <= limit ||
    !Number.isSafeInteger(source.startOffset) ||
    source.startOffset < 0 ||
    source.endOffset - source.startOffset !== chars.length
  )
    return row;
  const terms = [...koreanPrefixes(question), ...(question.toLowerCase().match(/[a-z]{4,}/g) ?? [])];
  let start = 0,
    best = -1;
  for (let i = 0; i <= chars.length - limit; i++) {
    if (i && !/\s/u.test(chars[i - 1])) continue;
    const window = chars
      .slice(i, i + limit)
      .join('')
      .toLowerCase();
    const score =
      (anchors.some((word) => window.includes(word.toLowerCase())) ? terms.length + 1 : 0) +
      (anchors.length && !i ? 1 : 0) +
      (anchors.some((word) => window.startsWith(word.toLowerCase())) ? 1 : 0) +
      terms.filter((t) => window.includes(t)).length + (i && /[.!?。\n]/u.test(chars[i - 2]) ? 0.5 : 0);
    if (score > best) {
      best = score;
      start = i;
    }
  }
  const startOffset = source.startOffset + start;
  const excerpt = chars.slice(start, start + limit).join('');
  if (!excerpt.trim()) return row;
  return {
    ...row,
    text: excerpt,
    source: { ...source, startOffset, endOffset: startOffset + limit },
  };
}

// Give weak matches a distinct second source. Preserve the first two
// citations when the lexical evidence is concentrated in a single file.
function projectPrefix(question, rows, dense, verify) {
  if (/\d/.test(question)) return;
  const max = Math.max(...rows.map((r) => r.score));
  const crossLanguage =
    !/[가-힣]/u.test(question) &&
    (question.match(/[a-z]+/gi)?.length ?? 0) >= 4 &&
    (dense[0].text.match(/[가-힣]/gu)?.length ?? 0) >= 8;
  // Lexical hits on names alone are unreliable across languages.
  if (crossLanguage && max < 0.8) return [];
  if (verify) return rows;
  const keys = koreanPrefixes(question);
  if (max >= 0.65 || keys.length < 5) return;
  if (rows.length < 3) return rows.filter((r, i) => !i || sourcePath(r) !== sourcePath(rows[0]));
  const paths = new Set(rows.map(sourcePath));
  if (paths.size === 1) return rows.slice(0, 2);
  const coverage = (row) => keys.filter((k) => row.text.includes(k)).length;
  if (coverage(dense[1]) < coverage(dense[0])) return;
  const supported = paths.size < rows.length || dense.some((d) => paths.has(sourcePath(d)));
  if (supported && coverage(rows[1]) > 1 && coverage(dense[1]) <= coverage(rows[1])) return;
  return rows.slice(0, 1);
}

function diverseCandidates(question, rows, dense, verify) {
  if (!rows.length || dense.length < 2) return;
  let prefix;
  if (rows[0].project) {
    prefix = projectPrefix(question, rows, dense, verify);
    if (!prefix) return;
  } else {
    if (rows.length < 3) return;
    prefix = rows[0].score >= 0.65 ? [rows[0], dense[0]] : [dense[0], rows[0]];
  }
  const selected = rows[0].project ? [...prefix] : [];
  const used = new Set(selected.map(sourcePath));
  const candidates = rows[0].project ? [...dense, ...rows] : [...prefix, ...dense.slice(1), ...rows.slice(1)];
  for (const row of candidates) {
    const path = sourcePath(row);
    if (used.has(path)) continue;
    used.add(path);
    if (row.score !== undefined || !selected.length) selected.push(row);
    else selected.push({ ...focusAlternative(row, question), complement: true });
  }
  return selected;
}

// Extract a single continuous line fragment from a five-line evidence
// window. Its citation refers to the containing range, not inferred offsets.
function windowText(block, terms) {
  let text = '',
    best = -1;
  for (const line of block.split('\n')) {
    const chars = Array.from(line.trim());
    for (let i = 0; i < chars.length; i += 100) {
      const part = chars
        .slice(i, i + 150)
        .join('')
        .trim();
      const lower = part.toLowerCase();
      const score = terms.filter((t) => lower.includes(t)).length;
      if (part && score > best) {
        text = part;
        best = score;
      }
      if (i + 150 >= chars.length) break;
    }
  }
  return text;
}

function windowSources(data, question) {
  if (!data?.complete || !data.output?.startsWith('Evidence: ') || !data.sources?.length) return [];
  const blocks = data.output.split(/^(\/[^\n]+:\d+-\d+)\n/gm);
  if (blocks.length < 3 || !/^Evidence: [^\n]*\n$/.test(blocks[0])) return [];
  // Sources are unique and ordered by first occurrence. Repeated passages
  // and header-like lines in the body make later boundaries ambiguous.
  const sources = blocks.length === 1 + 2 * data.sources.length ? data.sources : data.sources.slice(0, 1);
  const terms = [...koreanPrefixes(question), ...(question.toLowerCase().match(/[a-z]{3,}/g) ?? [])];
  const alternatives = [];
  for (const [i, source] of sources.entries()) {
    const header = blocks[2 * i + 1].match(/^(\/.+):(\d+)-(\d+)$/u);
    if (!header || source.path !== header[1] || !source.id) return [];
    const start = Number(header[2]),
      end = Number(header[3]);
    if (start < 1 || !Number.isSafeInteger(end) || end < start || end - start > 4) return [];
    const receipt = data.retrievals?.find((r) => r.contentId === source.id);
    if (!Number.isSafeInteger(receipt?.version ?? source.version)) return [];
    const text = windowText(blocks[2 * i + 2], terms);
    if (text) alternatives.push({ source, lines: start + '-' + end, receipt, text, complement: true });
  }
  return alternatives;
}

// On vector-disabled collections, weak line hits may miss a phrase
// split across lines. Spend one bounded read only on uncertain results.
async function windowFallback(question, rows, read) {
  if (
    rows[0]?.project ||
    (rows.length === 1 && rows[0].score >= 1) ||
    /^--(?:ranked|terms)$/.test(question.trim())
  )
    return;
  if (rows.length >= 3 && rows[0].score >= 0.5 && rows[2].score >= 0.7 * rows[0].score) return;
  const reply = await read('explore_docs', {
    command: 'evidence ' + JSON.stringify(question) + ' /docs',
    maxChars: 16000,
  });
  if (reply.isError || !reply.structuredContent?.ok) return;
  const alternatives = windowSources(reply.structuredContent.data, question);
  if (!alternatives.length) return;
  const paths = new Set(rows.map(sourcePath));
  const shared = alternatives.filter((r) => paths.has(sourcePath(r)));
  // If only the lead is confirmed, keep the other ranked passages.
  if (shared.length === 1 && sourcePath(shared[0]) === sourcePath(rows[0])) return;
  const result = rows.slice(0, 1);
  const used = new Set(result.map(sourcePath));
  for (const r of [...alternatives, ...rows.slice(1)]) {
    if (used.has(sourcePath(r))) continue;
    used.add(sourcePath(r));
    result.push(r);
  }
  rows.splice(0, rows.length, ...result);
}

// For a long Korean question, a few literal matches may be incidental.
// Promote the semantic lead when the keyword answer is weak and lacks
// independent support. Reuse an existing line citation whenever possible.
function koreanProjectOrder(question, lexical, rows, dense) {
  const lead = lexical.rows[0];
  if (!lead?.project || !lexical.weak || lead.score >= 0.8) return;
  const keys = koreanPrefixes(question);
  if (keys.length < 5) return;
  const first = dense[0];
  const path = sourcePath(first);
  const index = rows.findIndex((r) => sourcePath(r) === path);
  if (!path || index <= 0) return;
  const numbers = (text) => text.toLowerCase().match(/[a-z]+[-_]\d+|\d+/g) ?? [];
  const ids = numbers(question);
  const ticket = ids.length > 0 && ids.every((id) => /^[a-z]/.test(id) && numbers(first.text).includes(id));
  const coverage = keys.filter((k) => lead.text.includes(k)).length;
  if (!ticket) {
    if (/\d/.test(question) || lead.score >= 0.62 || !coverage || coverage * 2 > keys.length) return;
    const supported = (r) => dense.some((d) => sourcePath(d) === sourcePath(r));
    if (supported(lead)) return;
    // For two weak lines, a document-level match alone is insufficient.
    // Require some shared wording between that line and its vector passage.
    const challenger = rows[index];
    if (
      challenger.project &&
      challenger.score < 0.5 &&
      !keys.some((k) => challenger.text.includes(k) && first.text.includes(k))
    )
      return;
    // Avoid pushing out a distinct top-three result for a multi-term lookup.
    if (
      index >= 3 &&
      (coverage * 3 > keys.length ||
        lexical.rows.some(supported) ||
        (question.match(/[a-z]+/gi)?.length ?? 0) > 1)
    )
      return;
  }
  rows.unshift(...rows.splice(index, 1));
  if (ticket || coverage * 3 > keys.length) return;
  // Independent passages naming the same API symbol can disambiguate a
  // generic word such as “ID”. Keep the lexical lead as a counterweight.
  const symbols = (text) => text.match(/\b(?:[a-z]+[A-Z]\w+|\w+_\w+)\b/g) ?? [];
  const names = new Set(symbols(first.text));
  const agreement = dense
    .slice(1)
    .find(
      (d) =>
        sourcePath(d) !== path &&
        sourcePath(d) !== sourcePath(lead) &&
        symbols(d.text).some((word) => names.has(word)),
    );
  if (agreement) rows.splice(2, 0, { ...focusAlternative(agreement, question), complement: true });
}
// A document mentioned by a result can itself be the answer. Use link
// captions only to corroborate semantic results we already received.
// Never follow a link, change scopes or replace a selected passage.
function referencedByAnswer(items, primary, question, shorthand = false) {
  if (!primary?.startsWith('docs/') || /\d/.test(question)) return;
  const keys = koreanPrefixes(question);
  if (keys.length < 5) return;
  const file = posix.basename(primary);
  const unique = items.filter((item) => posix.basename(item.path) === file).length === 1;
  for (const item of items) {
    if (!item.lines || !item.path.startsWith('docs/') || item.path === primary) continue;
    for (const [, label, target] of item.excerpt.matchAll(
      /\[([^\]\n]+)\]\(([^()\s#?]+\.md)(?:#[^)\s]*)?\)/g,
    )) {
      if (keys.filter((k) => label.includes(k)).length < 2) continue;
      // A bare filename may be a shorthand reference across folders.
      // Qualified paths must resolve to the same project document.
      if (target.startsWith('/') || target.includes(':') || target.includes('\\')) continue;
      const match =
        !shorthand || target.includes('/')
          ? posix.join(posix.dirname(item.path), target) === primary
          : unique && target === file;
      if (match) return true;
    }
  }
}

// If the first two passages already include the semantic leader, a title
// corroborated by those passages can beat an unconfirmed keyword tail.
// Only compare text returned by the same search. Never resolve a link.
function corroboratedThird(question, rows, dense) {
  const [first, second, third] = rows;
  if (
    !third?.project ||
    dense.length < 2 ||
    /\d/.test(question) ||
    rows.slice(0, 3).some((r) => r.score >= 0.8)
  )
    return;
  const keys = koreanPrefixes(question);
  if (keys.length < 5) return;
  const lead = sourcePath(dense[0]);
  const pair = [first, second];
  const paths = new Set(pair.map(sourcePath));
  if (!paths.has(lead) || paths.size !== 2 || dense.some((d) => sourcePath(d) === sourcePath(third))) return;

  const labels = pair.flatMap((r) =>
    Array.from(r.text.matchAll(/\[([^\]\n]+)\]\(/g), (match) => match[1].trim()),
  );
  const names = (s) => s.match(/\b[A-Z][A-Za-z]{3,}\b/g) ?? [];
  const shared = names(first.text).filter((name) => names(second.text).includes(name));
  const matches = [];
  for (const d of dense.slice(1, 3)) {
    const title = d.source.title;
    const path = sourcePath(d);
    if (typeof title !== 'string' || !path?.startsWith('docs/') || paths.has(path)) continue;
    const label = labels.find(
      (label) =>
        keys.filter((k) => label.includes(k) && title.includes(k)).length >= 2 &&
        title.split(/\s+[·|–—]\s+/).some((part) => part.length >= 6 && label.includes(part)),
    );
    const entity = shared.find((name) => names(title).includes(name) && names(d.text).includes(name));
    if (label) {
      matches.push(focusAlternative(d, question, koreanPrefixes(label)));
    } else if (third.score < 0.5 && entity && keys.some((k) => title.includes(k) && d.text.includes(k))) {
      matches.push(focusAlternative(d, question, [entity]));
    }
  }
  if (matches.length === 1) rows.splice(2, 0, { ...matches[0], complement: true });
}

// Both offsets are Unicode scalar positions. Only join intervals when their
// overlap agrees exactly, including newlines and whitespace.
function passageFor(item, row) {
  const prose = row.prose;
  if (!prose || typeof prose.text !== 'string' || prose.text.length > 3600 ||
      !prose.text.includes(row.text) || !Number.isSafeInteger(prose.startOffset) || prose.startOffset < 0 ||
      sourcePath(row) !== item.path || versionOf(row) !== item.version) return;
  const text = Array.from(prose.text);
  const old = Array.from(item.excerpt);
  if (item.lines) {
    if (prose.text.indexOf(row.text) !== prose.text.lastIndexOf(row.text)) return;
    if (item.lines !== row.lines || row.text !== item.excerpt) return;
    return { text, at: Array.from(prose.text.slice(0, prose.text.indexOf(item.excerpt))).length };
  }
  const start = item.startOffset;
  if (!Number.isSafeInteger(start) || start < 0 || item.endOffset !== start + old.length) return;
  const shift = prose.startOffset - start;
  const a = Math.max(shift, 0);
  const b = Math.min(shift + text.length, old.length);
  if (b - a < 12 || old.slice(a, b).join('') !== text.slice(a - shift, b - shift).join('')) return;
  return {
    text: [...text.slice(0, a - shift), ...old, ...text.slice(b - shift)],
    at: a - shift,
  };
}

function versionOf({ receipt, source }) {
  return receipt?.version ?? source.version ?? Number(source.versionToken?.match(/:(\d+)"?$/)?.[1]);
}

// Preserve every citation selected by the ranker. Use sparse context only
// when the complete rendered answer still fits the original brief limit.
function widenPassages(answer, rows, semantic) {
  const { items } = answer.result.data;
  if (!items.length || renderBrief(answer, true) === undefined) return;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const length = Array.from(item.excerpt).length;
    for (const row of rows) {
      const passage = passageFor(item, row);
      if (!passage || passage.text.length <= length) continue;
      const { text, at } = passage;
      // Limit added prose on the last keyword-only alternative. Never cut the ranked excerpt.
      const limit = row.project ? (i ? 280 : 495) : (i === 2 && !semantic ? 400 : i ? 720 : 1600);
      for (let size = Math.min(text.length, limit); size > length; size = Math.floor(size * 0.74)) {
        const start = Math.max(0, Math.min(text.length - size, at - Math.floor((size - length) / 2)));
        const excerpt = text.slice(start, start + size).join('');
        if (items.some((other, j) => j !== i && excerpt.includes(other.excerpt))) continue;
        const next = { ...item, excerpt };
        if (item.lines) {
          const line = Number(item.lines.split('-')[0]);
          const breaks = (s) => (s.match(/\r\n?|\n/g) ?? []).length;
          const from = line - breaks(text.slice(start, at).join(''));
          if (from < 1) continue;
          next.lines = from + '-' + (from + breaks(excerpt));
        } else {
          next.startOffset = item.startOffset - at + start;
          next.endOffset = next.startOffset + size;
        }
        items[i] = next;
        if (renderBrief(answer, true) !== undefined) break;
        items[i] = item;
      }
      if (items[i] !== item) break;
    }
  }
}

export async function rankedContext({ taskId, question, read, resultBody, semantic, withContext = false, focused = false }) {
  const request = {
    ...(focused && { experimental: true }),
    command: 'evidence --ranked ' + (focused ? '--focus ' : withContext ? '--context ' : '') + JSON.stringify(question) + ' /docs',
    maxChars: 16000,
  };
  let answer = await read('explore_docs', request);
  // A concurrent edit invalidated a read before any evidence was returned.
  if (focused && answer.structuredContent?.error?.code === 'STALE_CURSOR') {
    answer = await read('explore_docs', request);
  }
  const raw = (result) => ({ taskId, result: resultBody(result) });
  const lexical = readRanked(answer.structuredContent?.data);
  if (!lexical || answer.isError || answer.structuredContent?.ok === false) return raw(answer);
  if (focused || lexical.confidence || lexical.recovery || lexical.rows.some(row => row.ranged))
    return focusedAnswer(taskId, lexical, question);
  let route = 'keyword';
  const rows = lexical.rows.slice();
  let translated, primary;
  let vectorOff = !semantic;
  const verify = !lexical.weak && semantic && needsCorroboration(question, rows);
  if (
    (lexical.weak || verify) &&
    semantic &&
    !(rows[0]?.project && rows.length === 3 && rows[0].score > 1.1)
  ) {
    const reply = await read('semantic_search_docs', { query: question });
    if (reply.isError || reply.structuredContent?.ok === false) return raw(reply);
    const data = reply.structuredContent?.data;
    // During an outage keep the lexical answer without an extra request.
    vectorOff = data?.status === 'disabled';
    if (data?.status === 'ready' && data.items?.length) {
      route = rows.length ? 'hybrid' : 'semantic';
      const dense = data.items.map((source) => ({
        source,
        text: source.excerpt,
        receipt: data.retrievals?.find((x) => x.contentId === source.id),
      }));
      primary = sourcePath(dense[0]);
      const diverse = diverseCandidates(question, rows, dense, verify);
      // A structured ranking already selects complementary passages. Use dense
      // agreement to break ties, and preserve distinct evidence on ambiguity.
      if (!diverse && rows[0]?.project) {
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
        )
          translated = first;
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
        // Require stronger evidence to overturn a shared document winner.
        if (rows.length > 1 && !agrees(rows[0])) {
          const lead = rows[0];
          const consensus = primary && sourcePath(lead) === primary;
          const next = rows.findIndex(
            (r) => (consensus ? r.score > lead.score : r.score >= lead.score * 0.95) && agrees(r),
          );
          if (next > 0) rows.unshift(...rows.splice(next, 1));
        }
      }
      const backup = !diverse && rows[0]?.project && semanticAlternative(question, rows, dense);
      if (diverse) rows.splice(0, rows.length, ...diverse);
      else if (backup) {
        // Leave the displaced passages available if a duplicate is skipped.
        backup.complement = true;
        if (dense[0].complement) rows.splice(1, 0, dense[0], backup);
        else rows.splice(2, 0, backup, dense[0]);
        rows.push(...dense.slice(1).filter((r) => r !== backup));
      } else {
        const position = rows[0]?.project
          ? Math.min(dense[0].complement ? 2 : 3, rows.length)
          : rows[0]?.score >= 0.65
            ? 1
            : 0;
        rows.splice(position, 0, dense[0]);
        // A rejected duplicate can free a slot. Always try the semantic lead first.
        rows.splice(Math.max(3, position + 1), 0, ...dense.slice(1));
      }
      koreanProjectOrder(question, lexical, rows, dense);
      if (lexical.weak && lexical.rows[0]?.project) corroboratedThird(question, rows, dense);
      // Only try linked alternatives after the normal candidates. A spare
      // slot must not displace a selected citation or trigger another read.
      if (lexical.weak && lexical.rows[0]?.project) {
        for (const candidate of dense.slice(1)) {
          rows.push({ ...candidate, linkedFallback: true, complement: true });
        }
      }
    }
  }
  // A ranked window already covers the surrounding prose. Re-query only
  // when the server did not supply one. Retain legacy fallback on old servers.
  if (lexical.weak && vectorOff && !(withContext && rows.some(r => typeof r.prose?.text === 'string' && r.prose.text.includes(r.text)))) {
    await windowFallback(question, rows, read);
  }
  const items = [];
  for (let row of rows) {
    if (items.length === 3) break;
    if (row.linkedFallback) {
      const path = sourcePath(row);
      if (items.some((item) => item.path === path) || !referencedByAnswer(items, path, question)) continue;
      row = focusAlternative(row, question);
    }
    const { source, receipt, lines, text } = row;
    // Keep different constraints from a corroborated source, but do not let
    // one competing file occupy several slots in an uncertain answer.
    if (
      primary &&
      lexical.weak &&
      lexical.rows[0]?.project &&
      items.some((i) => i.path === sourcePath(row))
    ) {
      if (sourcePath(row) !== primary) continue;
      if (row.score < 0.5 && !/\d/.test(question)) {
        const matches = koreanPrefixes(question).filter((key) => text.includes(key));
        if (
          matches.length >= 2 &&
          items.some((i) => i.path === primary && matches.every((key) => i.excerpt.includes(key)))
        )
          continue;
      }
    }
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
    if (!row.project && items.length && !lexical.weak && row.score < (withContext ? 0.63 : 0.79) * lexical.rows[0].score) continue;
    if (
      !row.project &&
      items.length === 2 &&
      row.score !== undefined &&
      row.score < (withContext && !row.project ? 0.42 : 0.7) * lexical.rows[0].score
    )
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
    const version = versionOf(row);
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
  if (primary && lexical.rows[0]?.project && (verify || lexical.weak)) {
    const index = items.findIndex((item) => item.path === primary);
    if (index > 0 && referencedByAnswer(items, primary, question, true)) {
      items.unshift(...items.splice(index, 1));
    }
  }
  // Vector similarity is not a proof that a missing constraint was satisfied.
  const response = {
    taskId,
    result: {
      ok: true,
      data: { route, weak: lexical.weak || (verify && route === 'hybrid') || !items.length, items },
    },
  };
  if (withContext) widenPassages(response, lexical.rows, semantic);
  return response;
}

// Preserve exact source spans: summaries have no body line, and body
// fragments are contiguous substrings of the ranked line.
function tightLine(text, keys, numeric) {
  // A high scoring sentence can state the rule while an exception is
  // several sentences away. Keep the authorized line intact in that case.
  if (text.length <= 115 || /경우에만|때만|한해서|한하여|제외하고|예외|다만|하지만|반면|\b(?:only if|except|unless|however)\b/i.test(text)) return text;
  const sentences = text.split(/(?<=[.!?。])(?=\s)/u);
  const score = s => {
    const lower = s.toLowerCase();
    const terms = keys.filter(k => lower.includes(k)).length;
    const amount = numeric && /\d/.test(s) ? 2 : 0;
    return terms + amount + (/제외|않|단,|예외|대신|unless|except/i.test(s) ? 0.7 : 0);
  };
  let best = -1, excerpt = text;
  for (let i = 0; i < sentences.length; i++) {
    const sentence = sentences[i];
    if (!sentence.trim()) continue;
    const next = sentences[i+1];
    let candidate = sentence;
    if (next && sentence.length+next.length <= 155 &&
        (score(sentence+next) > score(sentence) || /^(?:단,|다만|하지만|except|unless)/i.test(next.trim()))) {
      candidate += next;
    }
    const value = score(candidate) / Math.sqrt(0.8+candidate.length/420);
    if (value > best) { excerpt = candidate.trim(); best = value; }
  }
  return excerpt;
}

function focusedAnswer(taskId, lexical, question) {
  const items = [];
  const first = lexical.rows[0];
  const keys = [...new Set([...koreanPrefixes(question), ...(question.toLowerCase().match(/[a-z0-9_]{2,}/g) ?? [])])];
  const numeric = /몇|언제|얼마|금액|기간|주기|크기|최대|최소|상한|수치|건수|개수|how many|when/i.test(question);
  const compound = /각각|모두|둘|차이|비교|조건|이후|\band\b/i.test(question);
  let seen = '';
  for (const [index, row] of lexical.rows.slice(0,3).entries()) {
    const path = row.source.scopedPath ?? row.source.path;
    const version = versionOf(row);
    if (!path || !Number.isSafeInteger(version)) continue;
    const base = {path,version,retrievalId:row.receipt?.retrievalId};
    const verbatim = row.ranged || lexical.confidence === 'exact' || lexical.confidence === 'strong';
    if (!verbatim && row.project && !index && row.summary && !row.text.includes(row.summary)) {
      items.push({...base,summary:true,excerpt:row.summary});
      seen = row.summary.toLowerCase();
    }
    const excerpt = !verbatim && row.project ? tightLine(row.text, keys, numeric) : row.text;
    const lower = excerpt.toLowerCase();
    if (!lower || seen.includes(lower)) continue;
    if (!verbatim && row.project && index) {
      const gain = keys.filter(k => !seen.includes(k) && lower.includes(k)).length;
      const extraNumber = numeric && (lower.match(/\d+(?:[.,]\d+)*/g) ?? []).some(v => !seen.includes(v));
      const same = sourcePath(first) === sourcePath(row);
      if (index === 2 && gain < 2 && !(same && extraNumber)) continue;
      if (!gain && !extraNumber && !(same && compound) && !lexical.weak) continue;
      if (index === 1 && !same && !gain && seen.length > 145 && !compound) continue;
    }
    items.push({...base,lines:row.lines,excerpt});
    seen += '\n' + lower;
  }
  const { confidence, recovery } = lexical;
  return { taskId, result: { ok: true, data: {
    route: 'keyword', grouped: true, weak: lexical.weak || !items.length, items,
    ...(confidence && { confidence }), ...(recovery && { recovery }),
  } } };
}

export function briefContext(answer) {
  return renderBrief(answer, false);
}

function renderBrief(answer, requireAll) {
  const data = answer.result?.data;
  if (
    answer.update ||
    !answer.result?.ok ||
    !['hybrid', 'keyword', 'semantic'].includes(data?.route) ||
    !Array.isArray(data.items)
  )
    return JSON.stringify(answer);
  // The task ID supports list_pending_retrievals without repeating UUIDs per row.
  let lastSource;
  const line = (item) => {
    const ref = item.summary ? ':summary' : item.lines
      ? ':' +
        item.lines.split('-')[0] +
        (item.lines.split('-')[0] === item.lines.split('-')[1] ? '' : '-' + item.lines.split('-')[1])
      : '#' + item.startOffset + '-' + item.endOffset;
    const source = JSON.stringify(item.path) + '@' + item.version;
    const prefix = data.grouped && source === lastSource ? '  ' : source;
    lastSource = source;
    return prefix + ref + ' ' + JSON.stringify(item.excerpt);
  };
  let out = answer.taskId + ' ' + data.route + (data.weak ? ' weak' : '');
  if (data.confidence) out += ' ' + data.confidence;
  for (const item of data.items) {
    const next = out + '\n' + line(item);
    if (!withinBudget(next)) {
      if (requireAll) return;
      break;
    }
    out = next;
  }
  if (!out.includes('\n') && (!data.weak || data.confidence === 'exact' || data.confidence === 'strong'))
    return answer.taskId + ' ' + data.route + ' weak';
  if (data.recovery) {
    const { unmatchedTerms, candidates } = data.recovery;
    const append = (label, value) => {
      const next = out + '\n' + label + ' ' + JSON.stringify(value);
      if (withinBudget(next)) out = next;
    };
    if (unmatchedTerms) append('unmatched', unmatchedTerms);
    for (const candidate of candidates ?? []) append('candidate', candidate);
  }
  return out;
}
