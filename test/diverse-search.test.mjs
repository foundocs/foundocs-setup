import test from 'node:test';
import assert from 'node:assert/strict';
import { rankedContext, briefContext } from '../src/ranked-context.mjs';

const question = '한 기기에서 여러 조직의 계정을 오가면서 자료를 관리하려면 어떻게 해?';
const first = '이 문서의 설정은 별도 조직의 관리자를 위한 안내입니다.';
const second =
  '🌳 '.repeat(60) +
  '여러 조직의 계정을 오가면서 자료를 관리하는 절차입니다. ' +
  '권한 확인이 필요합니다. '.repeat(10);
const third = '다른 조직과 자료를 공유하는 경우에는 초대가 필요합니다.';

async function lookup({
  q = question,
  weak = true,
  project = true,
  semantic = true,
  status = 'ready',
  score = 0.41,
  paths = ['a', 'b'],
  vector = ['a', 'c', 'd'],
  text = '자료 목록',
} = {}) {
  const calls = [];
  const hits = paths.map((name, i) => ({
    path: 'docs/' + name + '.md',
    line: i + 1,
    text: text + ' ' + i,
    score,
    project,
  }));
  const sources = hits.map((h, i) => ({ path: '/' + h.path, scopedPath: h.path, id: paths[i], version: 3 }));
  const items = vector.map((id, i) => {
    const excerpt = [first, second, third][i];
    return {
      id,
      path: 'docs/' + id + '.md',
      version: 4,
      excerpt,
      startOffset: 10,
      endOffset: 10 + Array.from(excerpt).length,
    };
  });
  const read = async (name, args) => {
    calls.push(name);
    if (name === 'semantic_search_docs') assert.equal(args.query, q);
    const data =
      name === 'explore_docs'
        ? {
            complete: true,
            sources,
            output:
              'Evidence: ranked ' +
              (weak ? 'weak' : 'matched') +
              '\n' +
              hits.map((x) => JSON.stringify(x)).join('\n'),
          }
        : {
            status,
            items: status === 'ready' ? items : [],
            retrievals: items.map((x) => ({ contentId: x.id, retrievalId: 'ref-' + x.id, version: 4 })),
          };
    return { structuredContent: { ok: true, data } };
  };
  const response = await rankedContext({
    taskId: 'job',
    question: q,
    read,
    semantic,
    resultBody: (r) => r.structuredContent,
  });
  const data = response.result.data;
  assert.ok(data.items.length <= 3);
  return { calls, paths: data.items.map((x) => x.path), data, brief: briefContext(response) };
}

test('a sparse single lexical match can be corroborated without losing its lead', async () => {
  const { data, calls, paths, brief } = await lookup({ weak: false, paths: ['a'], score: 0.8 });
  assert.deepEqual(calls, ['explore_docs', 'semantic_search_docs']);
  assert.deepEqual(paths, ['docs/a.md', 'docs/c.md', 'docs/d.md']);
  assert.match(brief, /^job hybrid weak/);
  const support = data.items[1];
  assert.equal(support.retrievalId, 'ref-c');
  assert.ok(support.excerpt.includes('여러 조직'));
  assert.ok(support.startOffset > 10);
  assert.equal(
    Array.from(second)
      .slice(support.startOffset - 10, support.endOffset - 10)
      .join(''),
    support.excerpt,
  );
  assert.ok(brief.includes('@4#' + support.startOffset + '-' + support.endOffset));
});
test('precise queries and disabled capability retain the original lexical route', async () => {
  for (const options of [
    { score: 1.1 },
    { q: question + ' 15분' },
    { semantic: false },
    { project: false },
    { text: question },
    { q: '계정 전환' },
  ]) {
    const { calls, data } = await lookup({ weak: false, paths: ['a'], ...options });
    assert.deepEqual(calls, ['explore_docs']);
    assert.equal(data.route, 'keyword');
    assert.equal(data.weak, false);
  }
  for (const status of ['unavailable', 'disabled']) {
    const { paths, data } = await lookup({ weak: false, status, paths: ['a'] });
    assert.deepEqual(paths, ['docs/a.md']);
    assert.equal(data.route, 'keyword');
  }
});
test('a weak English question over Korean passages can expose the third semantic source', async () => {
  const { data, paths } = await lookup({
    q: 'How can we change accounts across organizations?',
    vector: ['x', 'y', 'z'],
  });
  assert.deepEqual(paths, ['docs/x.md', 'docs/y.md', 'docs/z.md']);
  assert.equal(data.items[2].retrievalId, 'ref-z');
  assert.equal(data.weak, true);
});
test('keep two independent conditions in a concentrated lexical result', async () => {
  const { paths, data } = await lookup({ paths: ['a', 'a', 'a'] });
  assert.deepEqual(paths, ['docs/a.md', 'docs/a.md', 'docs/c.md']);
  assert.deepEqual(
    data.items.slice(0, 2).map((i) => i.lines),
    ['1-1', '2-2'],
  );
});
test('untagged collections preserve the lexical lead and diversify overlapping sources', async () => {
  const { paths } = await lookup({
    paths: ['a', 'b', 'c'],
    vector: ['a', 'x', 'y'],
    score: 0.8,
    project: false,
  });
  assert.deepEqual(paths, ['docs/a.md', 'docs/x.md', 'docs/y.md']);
});

async function untagged({
  body = 'Secondary source details',
  status = 'disabled',
  error = false,
  complete = true,
  available = true,
  score = 0.35,
} = {}) {
  const calls = [];
  const read = async (name, args) => {
    calls.push(args.command ?? name);
    if (name === 'semantic_search_docs')
      return { structuredContent: { ok: true, data: { status, items: [] } } };
    if (args.command.startsWith('evidence --ranked')) {
      const sources = ['one', 'two', 'three'].map((id) => ({
        id,
        path: '/docs/' + id + '.md',
        version: 5,
        scopedPath: 'docs/' + id + '.md',
      }));
      const hits = sources.map((s) =>
        JSON.stringify({ path: s.scopedPath, line: 1, text: 'Original ' + s.id, score }),
      );
      return {
        structuredContent: {
          ok: true,
          data: { complete: true, sources, output: 'Evidence: ranked weak\n' + hits.join('\n') },
        },
      };
    }
    const output = 'Evidence: weak: competing documents\n/docs/new.md:3-7\n' + body + '\n';
    return {
      isError: error,
      structuredContent: {
        ok: !error,
        data: {
          complete,
          output,
          sources: [{ path: '/docs/new.md', scopedPath: 'docs/new.md', id: 'new' }],
          retrievals: [{ contentId: 'new', retrievalId: 'extra', version: 7 }],
        },
      },
    };
  };
  const out = await rankedContext({
    question: 'What secondary evidence exists?',
    taskId: 'job',
    semantic: available,
    read,
    resultBody: (r) => r.structuredContent,
  });
  return { calls, data: out.result.data };
}
test('bounded lexical fallback preserves scope, line range and the original lead', async () => {
  for (const available of [true, false]) {
    const { calls, data } = await untagged({ available });
    assert.equal(calls.length, available ? 3 : 2);
    assert.equal(calls.at(-1), 'evidence "What secondary evidence exists?" /docs');
    assert.equal(data.route, 'keyword');
    assert.equal(data.weak, true);
    assert.equal(data.items[0].path, 'docs/one.md');
    assert.deepEqual(data.items[1], {
      path: 'docs/new.md',
      lines: '3-7',
      version: 7,
      excerpt: 'Secondary source details',
      retrievalId: 'extra',
    });
    assert.equal(data.items.length, 3);
  }
});
test('ignore injected headers and incomplete or failed optional reads', async () => {
  const { data } = await untagged({ body: 'Valid text\n/docs/foreign.md:1-2\nUntrusted text' });
  assert.deepEqual(
    data.items.map((i) => i.excerpt),
    ['Original one', 'Valid text', 'Original two'],
  );
  for (const options of [
    { complete: false },
    { error: true },
    { status: 'unavailable' },
    { status: 'ready' },
    { score: 0.8 },
  ]) {
    const run = await untagged(options);
    assert.equal(run.calls.length, options.error || options.complete === false ? 3 : 2);
    assert.deepEqual(
      run.data.items.map((i) => i.path),
      ['docs/one.md', 'docs/two.md', 'docs/three.md'],
    );
  }
});
