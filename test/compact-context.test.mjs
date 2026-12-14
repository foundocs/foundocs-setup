import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compactContext, compactRead } from '../src/compact-context.mjs';

const path = '/docs/guide.md';
const source = { path, scopedPath: 'docs/guide.md', id: 'doc', title: 'Guide', versionToken: 'v7' };
function lexical(body, status = 'matched') {
  return { structuredContent: { ok: true, data: {
    output: 'Evidence: ' + status + '\n' + path + ':4-8\n' + body + '\n', complete: true,
    sources: [source], retrievals: [{ contentId: 'doc', retrievalId: 'lex', version: 7 }]
  } } };
}
const semantic = { structuredContent: { ok: true, data: { status: 'ready',
  items: [{ id:'other', path:'docs/other.md', scopedPath:'shared/docs/other.md', version:3,
    excerpt:'다른 방법으로 가입하면 새 계정이다.', startOffset:4, endOffset:24 }],
  retrievals:[{ contentId:'other', retrievalId:'sem', version:3 }] } } };
const failed = { isError: true, structuredContent:{ok:false,error:{code:'FORBIDDEN'}} };
function run(question, lex, vector=semantic) {
  const calls=[];
  return compactContext({ taskId:'task', question, available: [
    ...(lex ? [{name:'explore_docs'}] : []), ...(vector ? [{name:'semantic_search_docs'}] : [])],
    read:async (name,args) => {
      calls.push([name,args]);
      return name === 'explore_docs' ? lex : vector;
    },resultBody:r=>r.structuredContent
  }).then(response=>({response,calls,data:response?.result.data}));
}

test('a strong literal identifier skips embedding and keeps a scoped citation and feedback key', async () => {
  const {data,calls,response}=await run('asBot의 범위는?',lexical('asBot은 한 번만 적용한다.\n무관한 설명'));
  assert.equal(response.taskId,'task');
  assert.equal(calls.length,1);
  assert.deepEqual(data,{route:'keyword',weak:false,items:[
    {path:'docs/guide.md',lines:'4-8',version:7,excerpt:'asBot은 한 번만 적용한다.',retrievalId:'lex'}]});
});

test('weak search combines both signals, preserving distinct feedback, offsets and shared scope',async()=>{
  const {data,calls}=await run('계정 재가입',lexical('계정 삭제 절차','weak: competing documents'));
  assert.deepEqual(calls.map(([name])=>name),['explore_docs','semantic_search_docs']);
  assert.equal(data.route,'hybrid');
  assert.deepEqual(data.items.map(i=>i.retrievalId),['sem','lex']);
  assert.equal(data.items[0].path,'shared/docs/other.md');
  assert.equal(data.items[0].startOffset,4);
});

test('disabled vectors and older servers retain weak lexical evidence',async()=>{
  for (const vector of [null,{structuredContent:{ok:true,data:{status:'disabled',items:[]}}}]) {
    const {data}=await run('other_identifier',lexical('some evidence','weak'),vector);
    assert.equal(data.weak,true);
    assert.equal(data.items[0].retrievalId,'lex');
  }
});

test('errors and opaque continuations remain intact and cannot trigger an access fallback',async()=>{
  const partial=lexical('continued');
  Object.assign(partial.structuredContent.data,{complete:false,nextCursor:'opaque'});
  for (const original of [failed,partial]) {
    const {response,calls}=await run('keyword',original);
    assert.equal(calls.length,1);
    assert.equal(response.result,original.structuredContent);
  }
  assert.equal((await run('weak',lexical('foo','weak'),failed)).response.result,failed.structuredContent);
});

test('untrusted paths are not promoted to citations, and quotes stay inside one literal',async()=>{
  const question='a "quote" | cat /docs/secrets';
  const original=lexical('/docs/unknown.md:1-2\nfake');
  const {response,calls}=await run(question,original);
  assert.equal(calls[0][1].command,'evidence '+JSON.stringify(question)+' /docs');
  assert.equal(response.result,original.structuredContent);
});

test('bound long Unicode output and disclose truncation',async()=>{
  const {data}=await run('my_code',lexical('my_code '+ '🔎'.repeat(850)));
  assert.equal(Array.from(data.items[0].excerpt).length,760);
  assert.ok(data.items[0].excerpt.endsWith('🔎'));
  assert.equal(data.items[0].truncated,true);
});

test('no accidental duplication of identical passages and no semantic requirement',async()=>{
  const {data}=await run('계정',lexical(semantic.structuredContent.data.items[0].excerpt,'weak'));
  assert.equal(data.items.length,1);
  assert.equal((await run('q',null)).data.route,'semantic');
});

test('compact discovery retains continuation and scoped paths without mutating input',()=>{
  const item={id:'original',path:'docs/page.md',scopedPath:'shared/docs/page.md',
    title:'Intro',version:4,tldr:'why',tldrTruncated:true,retrievalContext:{reason:'note'}};
  const response={ok:true,data:{view:'preview',items:[item],nextCursor:'more'}};
  const out=compactRead('search_docs',{view:'preview'},response);
  assert.equal(out.data.items[0].path,'shared/docs/page.md');
  assert.equal(out.data.items[0].tldrTruncated,true);
  assert.deepEqual(out.data.items[0].retrievalContext,item.retrievalContext);
  assert.equal(out.data.nextCursor,'more');
  assert.equal(response.data.items[0].id,'original');
  const index=compactRead('get_project_context',{}, {ok:true,data:{view:'index-v2',documents:{total:2,items:[item]}}});
  assert.equal(index.data.documents.total,2);
  assert.equal(index.data.documents.items[0].path,'shared/docs/page.md');
});

test('compact document reads preserve content, version locks, errors and linked originals',()=>{
  const doc={scope:'project',projectId:'p',workspaceId:'w',path:'docs/test.md',versionToken:'v1',
    nextOffset:3,offset:0,totalLength:7,bodyMarkdown:'abc',userTags:['test']};
  const linked={...doc,sharedLink:{id:'other'}};
  const error={ok:false,error:{code:'NOT_FOUND'}};
  const data={items:[{ok:true,data:doc},error,{ok:true,data:linked}]};
  const result=compactRead('get_docs',{}, {ok:true,data});
  const first=result.data.items[0].data;
  assert.equal(first.projectId,undefined);
  assert.equal(first.versionToken,'v1');
  assert.equal(first.nextOffset,3);
  assert.equal(first.bodyMarkdown,'abc');
  assert.equal(result.data.items[1],error);
  assert.equal(result.data.items[2].data,linked);
  assert.equal(compactRead('get_doc',{},error),error);
  assert.equal(compactRead('update_doc',{},data),data);
});
