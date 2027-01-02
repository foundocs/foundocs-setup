// Compare tool names, arguments and one structured result (o200k_base).
// Exclude discovery, protocol framing, the duplicate text mirror and host caching.
// All results come from a real, disposable Desktop project. UUID sizes can vary.
import { encode } from 'gpt-tokenizer/encoding/o200k_base'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const tokens=value=>encode(JSON.stringify(value)).length

export async function measureReads(t,member,project_id){
  async function measure(run){
    const cost={calls:0,request:0,result:0}
    await run(async (name,args={})=>{
      const data=await member(name,args)
      cost.calls++
      cost.request+=tokens({name,arguments:{project_id,...args}})
      cost.result+=tokens({ok:true,data})
      return data
    })
    return {...cost,total:cost.request+cost.result}
  }
  async function create(path,title,bodyMarkdown){
    return member('create_doc',{path,title,bodyMarkdown,tldr:'Review the verification checklist before release.',
      tags:['test'],reason:'Synthetic test',created:'2026-01-01',requestId:randomUUID()})
  }

  for(let i=0;i<12;i++)await create('docs/knowledge/rules/rule-'+i+'.md','Guideline '+i,'Check number '+i)
  const sessionId=randomUUID()
  const rules={}
  let baseline
  for(const mode of ['direct','compact','stamp']){
    rules[mode]=await measure(async call=>{
      let knownStamp
      for(let i=0;i<10;i++){
        const data=mode==='direct' ? await call('get_rules_index') :
          await call('read_compact',{tool:'get_rules_index',...mode==='stamp'?{sessionId,knownStamp}:{}})
        if(knownStamp){
          assert.deepEqual(data,{unchanged:true})
          continue
        }
        if(mode==='stamp'){
          assert.ok(data.stamp)
          knownStamp=data.stamp
        }
        if(mode==='direct'){
          baseline=data
          assert.equal(data.rootRules.length,12)
        }else{
          assert.deepEqual(data.rootRules,baseline.rootRules.map(row=>[row.file,row.title,row.tldr]))
          assert.deepEqual(data.directories,baseline.directories.map(row=>[row.directory,row.description]))
        }
      }
    })
  }
  assert.ok(rules.stamp.total<rules.compact.total && rules.compact.total<rules.direct.total)

  for(const [i,name] of ['api','desktop','search','web'].entries()){
    const status=i%2?'Ready':'Check'
    await create('docs/release/'+name+'.md','Rollout '+name,status+' package for '+name+'.\nVerify the checklist before publishing.')
  }
  const excerpts={}
  const search={query:'Rollout',view:'preview'}
  const tracking={taskId:'rollout',readId:randomUUID()}
  const code=`const hits=await fd.search_docs(${JSON.stringify(search)});
const r=await fd.get_docs({items:hits.items.map(x=>({path:x.path})),readId:"${tracking.readId}",taskId:"rollout"});
return r.items.filter(x=>x.ok&&x.data.bodyMarkdown[0]==="C").map(x=>({path:x.data.path,version:x.data.version,excerpt:x.data.bodyMarkdown}))`
  let expected
  for(const mode of ['direct','compact','code']){
    excerpts[mode]=await measure(async call=>{
      let citations,receipt
      if(mode==='code'){
        const data=await call('execute_read',{code})
        citations=data.value
        receipt=data.reads.find(r=>r.readId===tracking.readId)
      }else{
        const read=(tool,args)=>mode==='direct'?call(tool,args):call('read_compact',{tool,args})
        const hits=await read('search_docs',search)
        assert.equal(hits.items.length,4)
        receipt=await read('get_docs',{items:hits.items.map(x=>({path:x.path})),...tracking})
        citations=receipt.items.filter(x=>x.ok&&x.data.bodyMarkdown.startsWith('Check')).map(({data})=>
          ({path:data.path,version:data.version,excerpt:data.bodyMarkdown}))
      }
      assert.deepEqual(citations.map(item=>item.path).sort(),['docs/release/api.md','docs/release/search.md'])
      assert.equal(receipt.readId,tracking.readId)
      assert.equal(receipt.retrievals.length,4)
      expected??={citations,retrievals:receipt.retrievals}
      assert.deepEqual({citations,retrievals:receipt.retrievals},expected)
    })
  }
  assert.ok(excerpts.code.total<excerpts.compact.total && excerpts.compact.total<excerpts.direct.total)
  t.diagnostic(JSON.stringify({encoding:'o200k_base',rulesTen:rules,searchFourReadFourCiteTwo:excerpts}))
}
