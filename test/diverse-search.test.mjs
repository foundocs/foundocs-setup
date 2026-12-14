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
  passages = [first, second, third],
  titles = [],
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
    score: Array.isArray(score) ? score[i] : score,
    project,
  }));
  const sources = hits.map((h, i) => ({ path: '/' + h.path, scopedPath: h.path, id: paths[i], version: 3 }));
  const items = vector.map((id, i) => {
    const excerpt = passages[i];
    return {
      id,
      title: titles[i],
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

test('weak Korean questions prefer independent semantic evidence without rereading', async () => {
  const options = { vector: ['x', 'y', 'z'], paths: ['a', 'b', 'c'], text: '자료 목록', score: 0.45 };
  const { calls, paths, data } = await lookup(options);
  assert.deepEqual(calls, ['explore_docs', 'semantic_search_docs']);
  assert.equal(paths[0], 'docs/x.md');
  assert.ok(paths.includes('docs/a.md'));
  assert.equal(data.items[0].retrievalId, 'ref-x');
  assert.equal((await lookup({ ...options, score: 0.9 })).paths[0], 'docs/a.md');
  assert.equal((await lookup({ ...options, status: 'disabled' })).paths[0], 'docs/a.md');
});

test('distinct issue report beats repeated lines for the exact ticket only', async () => {
  const options = {
    q: '저장소 동기화 작업 ABC-37 관련해서 지난번 구현하고 테스트한 범위가 어디까지야?',
    vector: ['report', 'plan', 'other'],
    paths: ['plan', 'plan', 'plan'],
    text: 'ABC-37 작업 계획',
    score: 0.74,
  };
  const match = await lookup({ ...options, passages: ['ABC-37 검증 결과', 'ABC-37 계획', '다른 작업'] });
  assert.equal(match.paths[0], 'docs/report.md');
  assert.equal(match.paths.filter((path) => path === 'docs/plan.md').length, 1);
  assert.ok(match.brief.includes('ABC-37 검증 결과'));
  for (const q of [options.q, options.q + ' 20개']) {
    const miss = await lookup({
      ...options,
      q,
      passages: [q === options.q ? 'ABC-370 참조' : 'ABC-37 참조', second, third],
    });
    assert.equal(miss.paths[0], 'docs/plan.md');
  }
});

test('corroborating API identifier gets a distinct citation even from the semantic tail', async () => {
  const options = {
    q: '긴 요청을 나누어 보내면 이전 단계에서 받은 식별자는 어디에 넣어야 할까?',
    text: '요청 목록',
    paths: ['a', 'b', 'c'],
    vector: ['x', 'y', 'z'],
  };
  const { paths, data } = await lookup({
    ...options,
    passages: ['요청 continuationKey 사용', '다른 단계', '예제 continuationKey 재사용'],
  });
  assert.deepEqual(paths, ['docs/x.md', 'docs/a.md', 'docs/z.md']);
  assert.equal(data.items[2].retrievalId, 'ref-z');
  assert.equal(data.items[2].startOffset, 10);
  assert.equal(data.items[2].excerpt, '예제 continuationKey 재사용');
});

test('semantic candidates stay in rank order when repeated lexical hits free a slot', async () => {
  const { paths, data } = await lookup({
    q: 'Which tests passed for the release of LIB-51?',
    paths: ['plan', 'plan', 'plan'],
    vector: ['review', 'other', 'related'],
    score: 0.79,
    text: 'LIB-51 release plan',
  });
  assert.deepEqual(paths, ['docs/plan.md', 'docs/review.md']);
  assert.equal(data.items[1].retrievalId, 'ref-review');
});

test('a shared document lead cannot lose to a lower score because of passage overlap', async () => {
  const options = {
    q: 'Which constraint applies?',
    paths: ['clock', 'sound'],
    vector: ['clock', 'sound'],
    passages: ['Other passage from the same source', 'Timing detail 1'],
    text: 'Timing detail',
    score: 0.7,
  };
  const { paths, calls } = await lookup(options);
  assert.deepEqual(paths, ['docs/clock.md', 'docs/sound.md']);
  assert.deepEqual(calls, ['explore_docs', 'semantic_search_docs']);
  assert.equal((await lookup({ ...options, score: [0.7, 0.68] })).paths[0], 'docs/clock.md');
  assert.equal((await lookup({ ...options, score: [0.7, 0.75] })).paths[0], 'docs/sound.md');
  const different = await lookup({ ...options, vector: ['another', 'sound'] });
  assert.equal(different.paths[0], 'docs/sound.md');
});

test('a corroborating semantic lead can outrank a summary pointing to it', async () => {
  const options = {
    paths: ['guide/intro'],
    vector: ['rules/account', 'other'],
    score: 0.73,
    weak: false,
  };
  for (const target of ['account.md', '../rules/account.md#start']) {
    const { paths, data, calls } = await lookup({ ...options, text: '[조직 계정](' + target + ')' });
    assert.deepEqual(paths, ['docs/rules/account.md', 'docs/guide/intro.md', 'docs/other.md']);
    assert.equal(data.items[0].retrievalId, 'ref-rules/account');
    assert.equal(data.items[1].lines, '1-1');
    assert.deepEqual(calls, ['explore_docs', 'semantic_search_docs']);
  }
});

test('ambiguous, unrelated and off-project links cannot redirect the semantic lead', async () => {
  const options = { paths: ['intro'], vector: ['rules/account', 'other'], score: 0.73, weak: false };
  for (const text of [
    '[조직 계정](other/account.md)',
    '[조직 계정](https://other.test/account.md)',
    '[계정](account.md)',
    '[조직 계정](../../account.md)',
  ]) {
    assert.equal((await lookup({ ...options, text })).paths[0], 'docs/intro.md');
  }
  const duplicate = await lookup({
    ...options,
    vector: ['rules/account', 'old/account'],
    text: '[조직 계정](account.md)',
  });
  assert.equal(duplicate.paths[0], 'docs/intro.md');
});

test('a weak secondary mention does not pin the lexical source over its linked primary source', async () => {
  const result = await lookup({
    paths: ['summary', 'guide/start'],
    vector: ['rules/account', 'summary', 'other'],
    text: '[조직 계정](../rules/account.md)',
    score: 0.55,
  });
  assert.equal(result.paths[0], 'docs/rules/account.md');
  assert.ok(result.paths.includes('docs/summary.md'));
});

test('a spare slot can cite a linked secondary passage without reading the link', async () => {
  const options = {
    q: '여러 조직에 소속된 사용자가 계정을 전환하려면 어떻게 시작할까?',
    paths: ['notes/intro', 'notes/index'],
    text: '[조직 계정](steps.md)',
    score: 0.72,
    vector: ['notes/index', 'notes/steps', 'other'],
  };
  const { paths, data, calls } = await lookup(options);
  assert.deepEqual(paths, ['docs/notes/intro.md', 'docs/notes/index.md', 'docs/notes/steps.md']);
  assert.equal(data.items[2].retrievalId, 'ref-notes/steps');
  assert.equal(Array.from(data.items[2].excerpt).length, 96);
  assert.deepEqual(calls, ['explore_docs', 'semantic_search_docs']);
  for (const target of ['https://example.com/steps.md', '../other/steps.md', '/steps.md']) {
    const result = await lookup({ ...options, text: '[조직 계정](' + target + ')' });
    assert.equal(result.paths.length, 2);
  }
});

test('weak Korean evidence can use a secondary title with a shared name without adding reads', async () => {
  const options = {
    paths: ['overview', 'unrelated', 'extra'],
    score: [0.34, 0.32, 0.27],
    text: '자료를 관리하는 조직에서는 Archive를 사용한다.',
    vector: ['guide', 'policy', 'misc'],
    titles: ['안내', '자료 보관과 Archive', '일반 설명'],
    passages: ['Archive에 자료를 보관하면 여러 조직에서 계정을 전환할 수 있다.', 'Archive에서 자료를 관리한다.', '기타'],
  };
  const result = await lookup(options);
  assert.deepEqual(result.paths, ['docs/guide.md', 'docs/overview.md', 'docs/policy.md']);
  assert.equal(result.data.items[2].retrievalId, 'ref-policy');
  assert.deepEqual(result.calls, ['explore_docs', 'semantic_search_docs']);
  const baseline = (await lookup({ ...options, titles: [] })).paths;
  assert.deepEqual(baseline, ['docs/guide.md', 'docs/overview.md', 'docs/unrelated.md']);
  for (const overrides of [
    { titles: ['안내', '자료의 관리', '기타'] },
    { passages: [options.passages[0], '자료를 관리한다.', '기타'] },
    { titles: ['안내', '자료 보관과 Archive', 'Archive 자료'], passages: [...options.passages.slice(0, 2), '자료 Archive'] },
  ]) {
    assert.deepEqual((await lookup({ ...options, ...overrides })).paths, baseline);
  }
});

test('a matching link caption can recover the third vector result without following the URL', async () => {
  const input = {
    paths: ['menu', 'overview', 'state'],
    score: [0.73, 0.37, 0.66],
    text: '[조직별 계정 관리 보기](https://example.invalid/artifacts/opaque)',
    vector: ['overview', 'other', 'account'],
    titles: ['개요', '기타', '서비스 · 조직별 계정 관리'],
    passages: ['개요', '기타', '조직 계정 관리 안내입니다.'],
  };
  const result = await lookup(input);
  assert.deepEqual(result.paths, ['docs/menu.md', 'docs/overview.md', 'docs/account.md']);
  assert.deepEqual(result.calls, ['explore_docs', 'semantic_search_docs']);
  assert.equal(result.data.items[2].retrievalId, 'ref-account');
  for (const change of [
    { score: [0.95, 0.37, 0.66] },
    { text: '[다른 자료](https://example.invalid/artifacts/opaque)' },
    { q: question + ' 2026' },
    { vector: ['overview', 'state', 'account'] },
    { titles: [] },
  ]) {
    assert.deepEqual((await lookup({ ...input, ...change })).paths, ['docs/menu.md', 'docs/overview.md', 'docs/state.md']);
  }
});
