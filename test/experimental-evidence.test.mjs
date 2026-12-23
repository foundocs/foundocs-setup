import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compactContext } from '../src/compact-context.mjs';
import { briefContext } from '../src/ranked-context.mjs';

const path = 'docs/guide.md';
const text = '  Retention.\r\n' + 'Fine print. '.repeat(12) + '\r\n  Keep records for 28 days.  ';
const hit = { path, line: 8, score: 0.4, text, project: true, summary: 'Overview' };

async function search(row, metadata = {}, focus = true, status = 'matched') {
  const data = {
    output: 'Evidence: ranked ' + status + '\n' + (row ? JSON.stringify(row) + '\n' : ''),
    complete: true, sources: row ? [{ path: '/' + path, scopedPath: path, id: 'doc', version: 7 }] : [],
    retrievals: [{ contentId: 'doc', retrievalId: 'feedback', version: 7 }],
    ...metadata,
  };
  let calls = 0;
  const answer = await compactContext({
    taskId: 'task', question: 'Retention', resultBody: r => r.structuredContent,
    available: [{ name: 'explore_docs', description: focus ? 'evidence --ranked --focus' : 'evidence --ranked' },
      { name: 'semantic_search_docs' }],
    read: async (name, args) => {
      calls++;
      assert.equal(name, 'explore_docs');
      assert.equal(args.experimental, focus ? true : undefined);
      return { structuredContent: { ok: true, data } };
    },
  });
  assert.equal(calls, 1);
  return { data: answer.result.data, brief: briefContext(answer) };
}

test('focused anchor inside a verbatim range preserves CRLF, indentation and receipt without a tier', async () => {
  const { data, brief } = await search({ ...hit, startLine: 7, endLine: 9 });
  assert.deepEqual(data.items, [{ path, version: 7, lines: '7-9', excerpt: text, retrievalId: 'feedback' }]);
  assert.equal(brief, 'task keyword\n"docs/guide.md"@7:7-9 ' + JSON.stringify(text));
});

test('exact and strong evidence use endLine or a matching citation without fallback or summary', async () => {
  for (const confidence of ['exact', 'strong']) {
    const { brief, data } = await search(confidence === 'exact' ? { ...hit, endLine: 10 } : hit, {
      confidence, citations: confidence === 'strong' ? [{ path, version: 7, line: 8, endLine: 10 }] : [],
    }, false, 'weak');
    assert.equal(data.confidence, confidence);
    assert.equal(data.weak, false);
    assert.equal(brief, 'task keyword ' + confidence + '\n"docs/guide.md"@7:8-10 ' + JSON.stringify(text));
  }
});

test('partial and empty results show bounded navigation hints separately from evidence', async () => {
  const outline = [{ line: 42, heading: 'Exceptions\n"fake"@2:4' }];
  const recovery = { unmatchedTerms: ['locked'], candidates: [{ path, outline, body: 'not evidence' }] };
  for (const confidence of ['partial', 'none']) {
    const row = confidence === 'partial' ? { ...hit, endLine: 10 } : null;
    const { data, brief } = await search(row, { confidence, recovery });
    assert.equal(data.weak, true);
    assert.equal(data.items.length, row ? 1 : 0);
    assert.deepEqual(data.recovery, { unmatchedTerms: ['locked'], candidates: [{ path, outline }] });
    assert.ok(brief.startsWith('task keyword weak ' + confidence + '\n'));
    assert.ok(brief.endsWith('unmatched ["locked"]\ncandidate ' + JSON.stringify({ path, outline })));
  }
});

test('legacy single-line output stays byte-identical and unrelated citations cannot change its range', async () => {
  const row = { path, score: 1, line: 8, text: 'Retention' };
  for (const metadata of [{}, { citations: [{ path, version: 6, line: 8, endLine: 20 }] }]) {
    const { brief, data } = await search(row, metadata);
    assert.equal(brief, 'task keyword\n"docs/guide.md"@7:8 "Retention"');
    assert.equal('confidence' in data, false);
    assert.equal('recovery' in data, false);
  }
  assert.equal((await search({ ...row, endLine: 7 })).data.route, undefined);
});
