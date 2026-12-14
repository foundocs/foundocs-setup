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
