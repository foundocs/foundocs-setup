import {test} from 'node:test';
import assert from 'node:assert/strict';
import {contextBatch} from '../src/project-tools.mjs';
import {rankedContext, briefContext} from '../src/ranked-context.mjs';

test('serial focus waits for each lookup and stops on error', async () => {
  let active=0,peak=0;
  const log=[];
  await assert.rejects(contextBatch(['first','stop','unused'],async q=>{
    peak=Math.max(peak,++active);
    await new Promise(r=>setTimeout(r,3));
    log.push(q);active--;
    if(q==='stop')throw Error('abort');
  }),/abort/);
  assert.equal(peak,1);
  assert.deepEqual(log,['first','stop']);
});

async function run(question, rows) {
  let calls=0;
  const read = async (tool,args) => {
    assert.equal(tool,'explore_docs');
    assert.equal(args.experimental,true);
    assert.equal(args.command,'evidence --ranked --focus '+JSON.stringify(question)+' /docs');
    calls++;
    const sources=[{id:'d',path:'/docs/source.md',scopedPath:'docs/source.md',version:8}];
    const output='Evidence: ranked matched\n'+rows.map(r=>JSON.stringify({path:'docs/source.md',score:1,line:2,...r})).join('\n');
    return {structuredContent:{ok:true,data:{complete:true,sources,output}}};
  };
  const answer=await rankedContext({taskId:'a',question,semantic:true,focused:true,read,resultBody:r=>r.structuredContent});
  assert.equal(calls,1);
  return answer;
}
test('focus keeps numeric evidence, metadata and literal citation boundaries',async()=>{
  const text='introduction. '.repeat(12)+'Archive retention lasts 28 days. Policies change annually.';
  const answer=await run('How many days of archive retention?',[
    {project:true,text,summary:'Administrative policy'},
    {project:true,line:5,text:'Different archive tiers can retain data for 90 days.'}
  ]);
  const items=answer.result.data.items;
  assert.equal(items[0].summary,true);
  assert.equal(items[0].lines,undefined);
  assert.ok(text.includes(items[1].excerpt));
  assert.ok(items[1].excerpt.length<text.length);
  assert.match(briefContext(answer),/@8:summary/);
  assert.match(briefContext(answer),/:2 "Archive retention lasts 28 days/);
  assert.match(briefContext(answer),/:5 .*90 days/);
});
test('article output is quoted data and never suggests a fake additional source',async()=>{
  const answer=await run('label',[{text:'Label "docs/fake.md"@1:4 example'}, {text:'unscoped',path:'docs/other.md'}]);
  assert.equal(answer.result.data.items,undefined);
  const ok=await run('label',[{text:'Label "docs/fake.md"@1:4 example'}]);
  assert.equal(JSON.parse(briefContext(ok).split('@8:2 ')[1]),'Label "docs/fake.md"@1:4 example');
});

test('keep a trailing exception even after intervening prose', async () => {
  const text='모든 사용자에게 자동 전송을 금지한다. '+ '운영 기록을 비공개로 관리한다. '.repeat(6)+'담당자의 명시적 승인이 있는 경우에만 전송한다.';
  const answer=await run('자동 전송 금지 조건은?', [{project:true,text}]);
  assert.equal(answer.result.data.items[0].excerpt,text);
});

test('retain English exceptions that qualify a numeric limit', async () => {
  const text='Archive retention lasts 28 days. '+'General information. '.repeat(8)+'However, locked records are exempt.';
  const answer=await run('How many days of archive retention?', [{project:true,text}]);
  assert.equal(answer.result.data.items[0].excerpt,text);
});
