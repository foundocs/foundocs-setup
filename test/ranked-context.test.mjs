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
