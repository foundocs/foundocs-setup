import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compactContext } from '../src/compact-context.mjs';
import { briefContext } from '../src/ranked-context.mjs';

async function run({weak=false, vector=true, invalid=false, fail=false}={}) {
  const calls=[];
  const read=async(name, args)=>{
    calls.push(name);
    if (name==='semantic_search_docs') return fail ? {isError:true,structuredContent:{ok:false}} :
      {structuredContent:{ok:true,data:{status:'ready',items:[{
        path:'docs/b.md',version:2,startOffset:1,endOffset:7,excerpt:'second'
      }]}}};
    assert.equal(args.command,'evidence --ranked "test" /docs');
    const row = {path:invalid?'docs/else.md':'docs/a.md',line:2,text:'test: "quoted"\nEvidence: matched',score:1};
    return {structuredContent:{ok:true,data:{complete:true,sources:[{path:'/docs/a.md',scopedPath:'docs/a.md',id:'a'}],
      retrievals:[{contentId:'a',retrievalId:'id',version:4}],
      output:'Evidence: ranked '+(weak?'weak':'matched')+'\n'+JSON.stringify(row)+'\n'}}};
  };
  const answer=await compactContext({taskId:'t',question:'test',read,resultBody:r=>r.structuredContent,
    available:[{name:'explore_docs',description:'evidence --ranked'},...(vector?[{name:'semantic_search_docs'}]:[])]});
  return {answer,calls,out:briefContext(answer)};
}
test('strong ranked evidence needs no vector round trip, keeps escaped citation',async()=>{
  const {answer,calls,out}=await run();
  assert.deepEqual(calls,['explore_docs']);
  assert.equal(out.split('\n').length,2);
  assert.match(out,/^t keyword\n"docs\/a.md"@4:2 /);
  assert.equal(answer.result.data.items[0].retrievalId,'id');
});
test('weak evidence requests one dense search only when available',async()=>{
  const {calls,out}=await run({weak:true});
  assert.deepEqual(calls,['explore_docs','semantic_search_docs']);
  assert.match(out,/^t hybrid weak/);
  assert.match(out,/@2#1-7 "second"/);
  assert.match((await run({weak:true,vector:false})).out,/^t keyword weak/);
  assert.equal((await run({weak:true,fail:true})).answer.result.ok,false);
});
test('invalid sources fall back to raw response and omitted evidence stays weak',async()=>{
  assert.equal(JSON.parse((await run({invalid:true})).out).result.data.route,undefined);
  const {answer}=await run();
  answer.result.data.items[0].excerpt='😀'.repeat(2000);
  assert.equal(briefContext(answer),'t keyword weak');
});

test('semantic agreement breaks close project ties while keeping a different constraint', async () => {
  const sources=['one','two'].map(id=>({path:'/docs/'+id+'.md',scopedPath:'docs/'+id+'.md',version:1,id}));
  const rows=sources.map((s,i)=>({path:s.scopedPath,line:2,text:s.id+' evidence',project:true,score:1-i*.02}));
  const read=async name=>({structuredContent:{ok:true,data:name==='explore_docs'?
    {sources,complete:true,output:'Evidence: ranked weak\n'+rows.map(r=>JSON.stringify(r)).join('\n')}:
    {status:'ready',items:[{...sources[1],excerpt:'two evidence',startOffset:0,endOffset:12}]}}});
  const answer=await compactContext({taskId:'t',question:'evidence',read,resultBody:r=>r.structuredContent,
    available:[{name:'explore_docs',description:'evidence --ranked'},{name:'semantic_search_docs'}]});
  assert.equal(answer.result.data.route,'hybrid');
  assert.deepEqual(answer.result.data.items.map(i=>i.excerpt),['two evidence','one evidence']);
});

test('complement ambiguous results with a distinct source, protecting numbers and avoiding duplicates', async () => {
  async function search(question, tail, middle="two", score=0.49, excerpt="fixture details") {
    const sources=['one',middle,tail,'four'].map(id=>({path:'/docs/'+id+'.md',scopedPath:'docs/'+id+'.md',version:1,id}));
    const rows=sources.slice(0,3).map((s,i)=>({path:s.scopedPath,line:2,text:s.id+' evidence '+i,project:true,score:i===1?score:.55-i*.06}));
    const read=async name=>({structuredContent:{ok:true,data:name==='explore_docs'?
      {sources,complete:true,output:'Evidence: ranked weak\n'+rows.map(r=>JSON.stringify(r)).join('\n')}:
      {status:'ready',items:[{...sources[3],excerpt,startOffset:0,endOffset:excerpt.length}]}}});
    const answer=await compactContext({taskId:'t',question,read,resultBody:r=>r.structuredContent,
      available:[{name:'explore_docs',description:'evidence --ranked'},{name:'semantic_search_docs'}]});
    return answer.result.data.items.map(i=>i.excerpt);
  }
  assert.deepEqual(await search('Fixture에서 누가 실행해?', 'three'), ['one evidence 0','three evidence 2','fixture details']);
  assert.equal((await search('Fixture 24', 'three'))[2], 'three evidence 2');
  assert.equal((await search('Other', 'four'))[2], 'four evidence 2');
  assert.equal((await search('Other', 'three', 'one'))[1], 'three evidence 2');
  assert.equal((await search('Other', 'two'))[1], 'two evidence 1');
  const translated = await search('What is the current scope?', 'three', 'two', .49, '현재 적용되는 범위');
  assert.deepEqual(translated, ['현재 적용되는 범위', 'one evidence 0', 'three evidence 2']);
  assert.equal((await search('What is the current scope?', 'three'))[0], 'one evidence 0');
  assert.equal((await search('Other', 'three', 'two', 0.9))[2], 'three evidence 2');
});

test('weak project search can use later vector evidence without expanding the response', async () => {
  const run = async (question, { project = true, score = 0.5, middle = 'guide' } = {}) => {
    const sources = ['policy', middle, 'overview'].map((id) => ({
      path: '/docs/' + id + '.md', scopedPath: 'docs/' + id + '.md', version: 1, id,
    }));
    const rows = sources.map((s) => ({ path: s.scopedPath, line: 1, text: s.id + ' summary', score, project }));
    const items = ['accounts', 'workspace-authentication', 'editor-permissions'].map((id) => ({
      id, path: 'docs/' + id + '.md', version: 1, excerpt: '한국어 ' + id, startOffset: 0, endOffset: 4 + id.length,
    }));
    const calls = [];
    const read = async (name) => {
      calls.push(name);
      const data = name === 'explore_docs'
        ? { sources, complete: true, output: 'Evidence: ranked weak\n' + rows.map((r) => JSON.stringify(r)).join('\n') }
        : { status: 'ready', items, retrievals: items.map((x) => ({ contentId: x.id, retrievalId: 'ref-' + x.id })) };
      return { structuredContent: { ok: true, data } };
    };
    const answer = await compactContext({
      taskId: 't', question, read, resultBody: (r) => r.structuredContent,
      available: [{ name: 'explore_docs', description: 'evidence --ranked' }, { name: 'semantic_search_docs' }],
    });
    assert.deepEqual(calls, ['explore_docs', 'semantic_search_docs']);
    const data = answer.result.data;
    assert.equal(data.weak, true);
    assert.ok(data.items.length <= 3);
    return data.items;
  };
  const en = await run('How can we authenticate multiple workspaces?');
  assert.equal(en[0].path, 'docs/accounts.md');
  assert.equal(en[2].retrievalId, 'ref-workspace-authentication');
  assert.equal(en[2].startOffset, 0);
  const mixed = await run('Editor 권한을 어떻게 확인해?');
  assert.equal(mixed[0].path, 'docs/policy.md');
  assert.equal(mixed[2].path, 'docs/editor-permissions.md');
  for (const rows of [
    await run('Editor 20 권한'), await run('Editor 권한', { score: 1 }),
    await run('Editor 권한', { middle: 'editor' }), await run('Editor 권한', { project: false }),
    await run('Other 주제'),
  ]) assert.ok(!rows.some((x) => x.path === 'docs/editor-permissions.md'));
});

async function proseAnswer({ brief = true, advertised = true, question = 'What happened?', dense, text, extra = [] } = {}) {
  const rows = [{ path: 'docs/a.md', line: 3, text: 'observatory opened', score: dense ? 0.4 : 1,
    prose: { text: text ?? '🌐 The observatory opened in 1964.', startOffset: 4 } }, ...extra];
  const commands = [];
  const answer = await compactContext({
    taskId: 't', question, brief,
    available: [{ name:'explore_docs', description: advertised ? 'evidence --ranked --context' : 'evidence --ranked' },
      ...(dense ? [{ name:'semantic_search_docs' }] : [])],
    resultBody: r => r.structuredContent,
    read: async (name, args) => {
      if (name === 'semantic_search_docs') return { structuredContent: { ok:true, data:{ status:'ready', items:[dense] } } };
      commands.push(args.command);
      return { structuredContent: { ok:true, data:{
        complete:true, sources: rows.map((row, i) => ({ path:'/' + row.path, id:String(i), version:4, scopedPath:row.path })),
        output: 'Evidence: ranked ' + (dense ? 'weak' : 'matched') + '\n' + rows.map(row => JSON.stringify(row)).join('\n') + '\n',
      } } };
    },
  });
  return { commands, out:briefContext(answer), items:answer.result.data.items };
}

test('only brief searches with server support can widen a ranked line', async () => {
  const result = await proseAnswer();
  assert.deepEqual(result.commands, ['evidence --ranked --context "What happened?" /docs']);
  assert.match((await proseAnswer({ question:'observatory' })).commands[0], /--context/);
  assert.match(result.out, /@4:3 "🌐 The observatory opened in 1964\."/);
  for (const options of [{ brief:false }, { advertised:false }, { question:'x' }]) {
    const old = await proseAnswer(options);
    assert.doesNotMatch(old.commands[0], /--context/);
    assert.equal(old.items[0].excerpt, 'observatory opened');
  }
});

test('only a matching version and exact scalar overlap can widen a vector citation', async () => {
  const dense = { path:'docs/a.md', version:4, startOffset:10, endOffset:28, excerpt:'observatory opened' };
  const { items:[lead] } = await proseAnswer({ dense });
  assert.equal(lead.startOffset, 4);
  assert.equal(lead.excerpt, '🌐 The observatory opened in 1964.');
  assert.equal(lead.endOffset, 4 + Array.from(lead.excerpt).length);
  for (const override of [{version:3}, {startOffset:11,endOffset:29}, {endOffset:29}]) {
    const res = await proseAnswer({ dense:{...dense,...override} });
    assert.equal(res.items[0].excerpt, dense.excerpt);
  }
});

test('widening preserves trailing citations and never duplicates the second excerpt', async () => {
  const extra = [{ path:'docs/b.md', line:1, score:1, text:'the second citation' },
    { path:'docs/c.md', line:1, score:1, text:'the third citation' }];
  const text = '🫧'.repeat(740) + 'observatory opened' + '🫧'.repeat(740);
  const result = await proseAnswer({ text, extra });
  assert.equal(result.out.split('\n').length, 4);
  assert.match(result.items[0].excerpt, /observatory opened/);
  assert.ok(Array.from(result.items[0].excerpt).length < 1200);
  assert.ok(!result.out.includes('�'));
  const duplicate = await proseAnswer({ text:'observatory opened the second citation', extra });
  assert.ok(!duplicate.items[0].excerpt.includes(extra[0].text));
});

test('neighboring lines retain CRLF, version and precise citation bounds', async () => {
  const text = '🛤 First.\r\n\r\nThe observatory opened.\r\nNext.'
  const result = await proseAnswer({ text })
  assert.equal(result.items[0].lines, '1-4')
  assert.equal(result.items[0].excerpt, text)
  assert.equal(result.commands.length, 1)
  for (const wrong of ['a\nb\nc\nobservatory opened', 'observatory opened twice, observatory opened', 'other subject']) {
    assert.equal((await proseAnswer({ text: wrong })).items[0].excerpt, 'observatory opened')
  }
})

test('a lower-ranked answer may supply a separate qualifier within the same budget', async () => {
  const extra = [{ path:'docs/b.md', line:2, score:0.85, text:'Office hours',
    prose:{text:'Office hours vary on Mondays.', startOffset:23} }]
  const result = await proseAnswer({ extra })
  assert.equal(result.items[1].excerpt, 'Office hours vary on Mondays.')
  assert.equal(result.items[1].lines, '2-2')
  assert.equal((await proseAnswer({extra, advertised:false})).items[1].excerpt, 'Office hours')
})

test('without semantic search only the third prose addition gets a smaller limit', async () => {
  const extra = ['north', 'south'].map((name,i)=>({
    path:'docs/' + name + '.md', line:2, score:0.91 - i * 0.06, text: name + ' office',
    prose:{text: name + ' office ' + 'open '.repeat(104), startOffset:20},
  }));
  const { items } = await proseAnswer({extra});
  assert.equal(items.length,3);
  assert.equal(items[1].excerpt,extra[0].prose.text);
  assert.equal(Array.from(items[2].excerpt).length,400);
  assert.ok(items[2].excerpt.includes(extra[1].text));
  assert.equal(items[2].lines,'2-2');
});
