import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { session } from '../dist/bridge.mjs'

const project_id = randomUUID()
const binding = { serverUrl:'http://127.0.0.1:8821', serverId:randomUUID(), projectId:project_id, token:randomUUID() }
const modern = { 'io.modelcontextprotocol/protocolVersion':'2026-07-28', 'io.modelcontextprotocol/clientCapabilities':{} }
const serverInfo = { 'io.modelcontextprotocol/serverInfo':{ name:'foundocs-local' } }
const schema = { type:'object', properties:{project_id:{type:'string'},question:{type:'string'}}, required:['project_id','question'], additionalProperties:false }
const text = 'docs/plan.md@4-abcdef012345:2-3\n배포는 금요일입니다.\nExcept holidays.'
const receipt = {readId:randomUUID(), retrievals:[{retrievalId:randomUUID(),version:4}]}

function fixture(t, protocol) {
  let serverId = binding.serverId
  let supportsAsk = true
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url,{headers,body}) => {
    if (url.endsWith('/api/local/capabilities')) {
      assert.equal(headers.authorization,undefined)
      return Response.json({serverId,capabilities:{features:['mcp']}})
    }
    assert.equal(url,binding.serverUrl+'/mcp')
    assert.equal(headers.authorization,'Bearer '+binding.token)
    const {method,id,params}=JSON.parse(body)
    const result = {}
    if (protocol) {
      assert.deepEqual(params._meta,protocol)
      assert.equal(headers['mcp-method'],method)
      assert.equal(headers['mcp-name'],params.name)
      result.resultType='complete'
      result._meta=serverInfo
    }
    if (method==='tools/list') {
      result.tools=[{name:'get_doc',inputSchema:schema}]
      if (supportsAsk) result.tools.push({name:'ask_docs',inputSchema:schema})
    } else {
      assert.equal(method,'tools/call')
      assert.equal(params.arguments.project_id,project_id)
      calls.push(params)
      if (!supportsAsk) return Response.json({jsonrpc:'2.0',id,error:{code:-32602,message:'Unknown tool'}})
      result.isError=params.arguments.question==='denied'
      result.structuredContent=result.isError
        ? {ok:false,error:{code:'FORBIDDEN'}}
        : {ok:true,data:{text,...receipt,sources:[{id:randomUUID()}]}}
      result.content=[{type:'text',text:JSON.stringify(result.structuredContent)}]
    }
    return Response.json({jsonrpc:'2.0',id,result})
  })
  const rpc=session(binding)
  return {
    calls, replace:()=>{serverId=randomUUID()}, legacy:()=>{supportsAsk=false},
    list:()=>rpc({jsonrpc:'2.0',id:1,method:'tools/list',params:{_meta:protocol}}),
    call:(args,name='ask_docs')=>rpc({jsonrpc:'2.0',id:2,method:'tools/call',params:{name,arguments:args,_meta:protocol}}),
  }
}

for (const protocol of [undefined,modern]) {
  test('ask_docs uses the verified binding and one text payload ('+(protocol?'modern':'legacy')+')',async t=>{
    const f=fixture(t,protocol)
    // Cached tool declarations may arrive on a new connection before tools/list.
    const args=Object.freeze({question:'When do we deploy?',seen:['docs/plan.md@4-abcdef012345:1-1']})
    const {result}=await f.call(args)
    assert.deepEqual(f.calls[0].arguments,{...args,project_id})
    assert.deepEqual(result.content,[{type:'text',text}])
    assert.equal(result.structuredContent,undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(result._meta['io.foundocs/read'])),receipt)
    if (protocol) {
      assert.equal(result.resultType,'complete')
      assert.deepEqual(result._meta['io.modelcontextprotocol/serverInfo'],serverInfo['io.modelcontextprotocol/serverInfo'])
    }
    const {tools}=(await f.list()).result
    const ask=tools.find(t=>t.name==='ask_docs').inputSchema
    assert.deepEqual(ask.required,['question'])
    assert.deepEqual(Object.keys(ask.properties),['question'])
    assert.deepEqual(tools.find(t=>t.name==='get_doc').inputSchema,schema)
    const error=(await f.call({question:'denied'})).result
    assert.equal(error.isError,true)
    assert.equal(error.structuredContent.error.code,'FORBIDDEN')
    assert.deepEqual(error.structuredContent,JSON.parse(error.content[0].text))
    for(const project_id of [randomUUID(),null,'']) {
      await assert.rejects(f.call({question:'wrong',project_id}),/project ID/)
    }
    await assert.rejects(f.call({},'get_doc'),/project ID/)
    assert.equal(f.calls.length,2)
    f.legacy()
    assert.ok(!(await f.list()).result.tools.some(t=>t.name==='ask_docs'))
    assert.equal((await f.call(args)).error.code,-32602)
    f.replace()
    await assert.rejects(f.call(args),/identity changed/)
    assert.equal(f.calls.length,3)
  })
}
