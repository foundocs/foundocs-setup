// Drive the installed clients, including their real stdio MCP runtimes.
// Claude Code receives deterministic tool-use instructions from a loopback
// model fixture. Codex app-server supports direct MCP calls without a model.
import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { parse } from 'smol-toml'
import { measureReads } from './projections.mjs'

const bin=process.env.FOUNDOCS_LOCAL_BIN && resolve(process.env.FOUNDOCS_LOCAL_BIN)
const directory=fileURLToPath(new URL('..',import.meta.url))
const skillNames=['foundocs-local','foundocs-local-capture-episode','foundocs-local-capture-knowledge','foundocs-local-initial-import']
const deadline=20000
const run=(command,args,settings,input='')=>new Promise((resolve,reject)=>{
  const p=spawn(command,args,{...settings,timeout:deadline})
  const parts=[],errors=[]
  p.on('error',reject).on('close',code=>code===0?resolve(parts.join('')):reject(new Error('Host exit '+code+': '+errors.join('').slice(0,1000))))
  p.stdout.on('data',v=>parts.push(v))
  p.stderr.on('data',v=>errors.push(v))
  p.stdin.end(input)
})

// Build once, then run strictly from the resources available inside Desktop.
// The optional path exercises a real signed Desktop app without modifying it.
let bundle,staging
test.after(()=>staging && rm(staging,{recursive:true,force:true}))
test.before(async()=>{
  assert.ok(bin,'Point FOUNDOCS_LOCAL_BIN at the Rust foundocs-local binary.')
  if(process.env.FOUNDOCS_LOCAL_BUNDLE){
    bundle=await realpath(process.env.FOUNDOCS_LOCAL_BUNDLE)
    return
  }
  const work=await realpath(await mkdtemp(join(tmpdir(),'fnd-bundle-')))
  staging=work
  const archive=execFileSync('npm',['pack','--silent','--offline','--pack-destination',work],{cwd:directory,encoding:'utf8'}).trim()
  execFileSync('tar',['-xzf',join(work,archive),'-C',work])
  bundle=join(work,"Tester's Foundocs.app/Contents/Resources/foundocs-local")
  for(const file of ['cli.mjs','package.json','skills','dist/bridge.mjs']){
    await cp(join(work,'package',file),join(bundle,file),{recursive:true})
  }
})

const guideName={codex:'AGENTS.md',claude:'CLAUDE.md'}
async function instructions(root,host,projectId){
  const body=await readFile(join(root,guideName[host]),'utf8')
  const blocks=[...body.matchAll(/<!-- foundocs-local:start -->([\s\S]*?)<!-- foundocs-local:end -->/g)]
  assert.equal(blocks.length,1,guideName[host])
  assert.match(blocks[0][1],/foundocs_local/)
  assert.match(blocks[0][1],/foundocs-local/)
  assert.ok(!blocks[0][1].includes(projectId))
  return body
}

async function fixture(t,client){
  const work=await realpath(await mkdtemp(join(tmpdir(),'fnd-host-')))
  const root=join(work,'checkout'), home=join(work,'home'), data=join(work,'data')
  await mkdir(root)
  await mkdir(home)
  const env={PATH:process.env.PATH,HOME:home,LANG:'en_US.UTF-8',TERM:'dumb',NO_PROXY:'localhost,127.0.0.1'}
  const settings={cwd:root,env}
  const server=spawn(bin,['serve','--data',data,'--listen','127.0.0.1:0'],settings)
  t.after(async()=>{server.kill();await rm(work,{recursive:true,force:true})})
  const line=await Promise.race([
    once(server.stdout,'data').then(([v])=>v.toString()),
    once(server,'close').then(([code])=>{throw new Error('Rust server stopped before startup: '+code)}),
  ])
  const serverUrl=line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
  assert.ok(serverUrl)
  const owner=(await readFile(join(data,'owner.key'),'utf8')).trim()
  const request=async(path,body,method=body?'POST':'GET')=>{
    const response=await fetch(serverUrl+'/api/'+path,{method,headers:{'Content-Type':'application/json','X-Foundocs-Desktop':owner},body:body&&JSON.stringify(body)})
    assert.equal(response.ok,true,'HTTP '+response.status+' '+path)
    if(response.status!==204)return response.json()
  }
  const {workspace}=await request('workspaces',{name:'Test',projectName:'Sandbox'})
  const projectId=workspace.project.id
  async function install(host,role,source=bundle){
    const pair=await request('local/pair',{projectId,role})
    const name=host==='claude' ? "Tester's assistant" : '테스트용 Codex'
    const cli=join(source,'cli.mjs')
    const flags=['--root',root,'--client',host]
    const result=await run(process.execPath,[cli,'install','--desktop',...flags,'--name',name],settings,JSON.stringify({...pair,serverUrl}))
    if(source===bundle){
      const guide=await instructions(root,host,projectId)
      assert.ok(!guide.includes(pair.code) && !guide.includes(serverUrl))
    }
    const checked=await run(process.execPath,[cli,'doctor',...flags],settings)
    for(const output of [result,checked]){
      const report=JSON.parse(output)
      assert.equal(report.projectId,projectId)
      assert.equal(report.serverId,pair.serverId)
      assert.equal(report.canWrite,role==='member')
      assert.ok(!output.includes(pair.code))
    }
    // Reusing a consumed code must fail, even for the already confirmed client.
    const retry=await fetch(serverUrl+'/api/local/exchange',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({projectId,client:host,name,code:pair.code})})
    assert.equal(retry.status,401)
    return name
  }
  const name=await install(client,'member')
  assert.ok(!(await readdir(root)).includes(guideName[client==='codex'?'claude':'codex']))
  const {profiles}=await request('projects/'+projectId+'/bot-profiles',{action:'list'})
  assert.deepEqual(profiles.map(p=>[p.name,p.image]),[[name,client==='claude'?'Claude':'Codex']])
  const path='docs/hosts/'+client+'.md'
  const text='verified through '+client+' '+randomUUID()
  const create={project_id:projectId,path,title:client,tldr:'Host roundtrip',tags:['test'],bodyMarkdown:text,created:'2026-01-01',reason:'E2E',requestId:randomUUID()}
  const read={project_id:projectId,path}
  const verify=async()=>assert.equal((await request('projects/'+projectId+'/content-by-path?path='+encodeURIComponent(path))).bodyMarkdown,text)
  return {home,settings,root,projectId,create,read,verify,text,install,request,work}
}

test('Codex discovers four Desktop skills and uses the local MCP bridge through app-server',{timeout:45000},async t=>{
  const f=await fixture(t,'codex')
  const codexHome=join(f.home,'.codex')
  await mkdir(codexHome)
  await writeFile(join(codexHome,'config.toml'),'check_for_update_on_startup = false\n[analytics]\nenabled = false\n[projects.'+JSON.stringify(f.root)+']\ntrust_level = "trusted"\n')
  f.settings.env.CODEX_HOME=codexHome
  execFileSync('git',['init','--quiet'],f.settings)
  const host=spawn(process.env.CODEX_BIN??'codex',['app-server','--stdio'],f.settings)
  t.after(()=>host.kill())
  let cursor=0
  const pending=new Map()
  const lines=createInterface({input:host.stdout})
  const stderr=[]
  host.stderr.on('data',v=>stderr.push(v))
  host.on('close',code=>{for(const [,p]of pending)p.reject(new Error('Codex stopped '+code+': '+stderr.join('').slice(-500)))})
  lines.on('line',line=>{
    const data=JSON.parse(line)
    const active=pending.get(data.id)
    if(!active)return
    pending.delete(data.id)
    clearTimeout(active.timer)
    if(data.error)active.reject(new Error(active.method+' '+data.error.message))
    else active.resolve(data.result)
  })
  const rpc=(method,params)=>new Promise((resolve,reject)=>{
    const id=++cursor
    pending.set(id,{method,resolve,reject,timer:setTimeout(()=>reject(new Error('Timed out '+method+': '+stderr.join('').slice(-500))),deadline)})
    host.stdin.write(JSON.stringify({id,method,params})+'\n')
  })
  await rpc('initialize',{clientInfo:{name:'foundocs_local_test',title:'Foundocs Local',version:'1.0.0'},capabilities:{experimentalApi:true}})
  host.stdin.write('{"method":"initialized","params":{}}\n')
  const skills=await rpc('skills/list',{cwds:[f.root],forceReload:true})
  const enabled=skills.data.flatMap(d=>d.skills.filter(s=>s.enabled).map(s=>s.name))
  for(const name of skillNames)assert.ok(enabled.includes(name),'Missing Codex skill: '+name)
  const {thread}=await rpc('thread/start',{cwd:f.root,ephemeral:true,approvalPolicy:'never',sandbox:'read-only'})
  const threadId=thread.id
  const server='foundocs_local'
  let status
  for(let i=0;i<30;i++){
    const {data}=await rpc('mcpServerStatus/list',{threadId,serverName:server})
    status=data.find(x=>x.name===server)
    if(status?.tools?.create_doc)break
    await delay(100)
  }
  assert.ok(status?.tools?.create_doc,'Codex MCP startup: '+status?.toolsError+' '+stderr.join('').slice(-350))
  for(const name of ['read_compact','execute_read','ask_docs'])assert.ok(status.tools[name],name)
  const call=(tool,args)=>rpc('mcpServer/tool/call',{threadId,server,tool,arguments:args})
  const created=await call('create_doc',f.create)
  assert.equal(created.structuredContent?.ok,true,JSON.stringify(created))
  const read=await call('get_doc',f.read)
  assert.equal(read.structuredContent?.data?.bodyMarkdown,f.text)
  const cited=await call('ask_docs',{question:'verified through codex'})
  assert.ok(cited.content[0].text.includes(f.text),JSON.stringify(cited))
  assert.ok(cited.content[0].text.includes(f.read.path))
  const projected=await call('execute_read',{project_id:f.projectId,code:'const d=await fd.get_doc({path:"docs/hosts/codex.md"});return d.bodyMarkdown'})
  assert.equal(projected.structuredContent?.data?.value,f.text)
  await f.verify()
})

test('Claude Code loads CLAUDE.md and invokes write and read with its real MCP client and a loopback model',{timeout:45000},async t=>{
  const f=await fixture(t,'claude')
  const steps=[['create_doc',f.create],['read_compact',{project_id:f.projectId,tool:'get_doc',args:{path:f.read.path}}]]
  const seen=[]
  let found=false,readBack=false
  let initialGuide
  const fixtureModel=createServer(async(req,res)=>{
    const chunks=[]
    for await(const c of req)chunks.push(c)
    const body=JSON.parse(Buffer.concat(chunks))
    if(!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')){
      res.writeHead(200,{'Content-Type':'application/json'});return res.end('{"input_tokens":10}')
    }
    const tools=body.tools??[]
    if (tools.some(t=>t.name==='mcp__foundocs_local__create_doc')){
      found=true
      if(initialGuide===undefined){
        const prompt=JSON.stringify([body.system,body.messages])
        initialGuide=prompt.includes('query paired Foundocs Local first') &&
          prompt.includes('Use auto memory only for gaps after a successful Local lookup')
      }
    }
    const results=body.messages.flatMap(m=>Array.isArray(m.content)?m.content.filter(c=>c.type==='tool_result'):[])
    if(results.length===2 && JSON.stringify(results.at(-1)).includes(f.text))readBack=true
    const step=steps[results.length]
    const id='msg_'+randomUUID()
    const tool=step && {type:'tool_use',id:'toolu_'+randomUUID(),name:'mcp__foundocs_local__'+step[0],input:step[1]}
    const stop=tool?'tool_use':'end_turn'
    seen.push([req.url,tools.length,results.length,results.at(-1)?.is_error])
    const block=tool||{type:'text',text:'verified'}
    const message={type:'message',id,role:'assistant',model:body.model,usage:{input_tokens:10,output_tokens:5},stop_reason:null,stop_sequence:null,content:[]}
    if(!body.stream) {
      res.writeHead(200,{'Content-Type':'application/json'})
      return res.end(JSON.stringify({...message,stop_reason:stop,content:[block]}))
    }
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'})
    const send=(type,data={})=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n')
    send('message_start',{message})
    send('content_block_start',{index:0,content_block:tool?{...tool,input:{}}:{type:'text',text:''}})
    send('content_block_delta',{index:0,delta:tool?{type:'input_json_delta',partial_json:JSON.stringify(tool.input)}:{type:'text_delta',text:block.text}})
    send('content_block_stop',{index:0})
    send('message_delta',{delta:{stop_reason:stop,stop_sequence:null},usage:{output_tokens:5}})
    send('message_stop')
    res.end()
  })
  await new Promise(resolve=>fixtureModel.listen(0,'127.0.0.1',resolve))
  t.after(()=>{fixtureModel.closeAllConnections();fixtureModel.close()})
  Object.assign(f.settings.env,{
    ANTHROPIC_BASE_URL:'http://127.0.0.1:'+fixtureModel.address().port,
    ANTHROPIC_API_KEY:'local-test-only', CLAUDE_CONFIG_DIR:join(f.home,'.claude'),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1', DISABLE_AUTOUPDATER:'1',ENABLE_TOOL_SEARCH:'false',
  })
  // Normal project discovery loads CLAUDE.md. Bare mode skips these instructions.
  const output=await run(process.env.CLAUDE_BIN??'claude',['--setting-sources','project','--print','--strict-mcp-config','--mcp-config',join(f.root,'.mcp.json'),
    '--allowedTools','mcp__foundocs_local__create_doc,mcp__foundocs_local__read_compact','--no-session-persistence','--output-format','stream-json','--verbose','--max-turns','4','--','Verify test document'],f.settings)
  const init=output.trim().split('\n').map(line=>JSON.parse(line)).find(event=>event.type==='system'&&event.subtype==='init')
  for(const name of skillNames)assert.ok(init?.skills?.includes(name),'Missing Claude skill: '+name)
  assert.ok(found,'Missing tool discovery. '+JSON.stringify(seen)+' '+output.slice(-400))
  assert.ok(initialGuide,'Missing CLAUDE.md recall policy in the first Claude Code request')
  assert.ok(readBack,'Missing document read. '+JSON.stringify(seen)+' '+output.slice(-400))
  await f.verify()
})

// Connect to the generated stdio entries, never to an owner-authenticated server.
// Different clients on the same checkout may have different access ceilings.
async function connect(t,f,host,mode){
  const config=host==='codex'
    ? parse(await readFile(join(f.root,'.codex/config.toml'),'utf8')).mcp_servers.foundocs_local
    : JSON.parse(await readFile(join(f.root,'.mcp.json'),'utf8')).mcpServers.foundocs_local
  const client=new Client({name:'desktop-fixture',version:'1'},{versionNegotiation:{mode}})
  t.after(()=>client.close())
  await client.connect(new StdioClientTransport({...f.settings,command:config.command,args:config.args}))
  const {tools}=await client.listTools()
  const invoke=async(name,args={},expectedError)=>{
    const result=await client.callTool({name,arguments:name==='ask_docs'?args:{project_id:f.projectId,...args}})
    if(name==='ask_docs'&&!expectedError){
      assert.equal(result.isError,false,JSON.stringify(result))
      assert.equal(result.content.length,1)
      assert.equal(result.structuredContent,undefined)
      return result.content[0].text
    }
    const body=result.structuredContent
    assert.deepEqual(JSON.parse(result.content[0].text),body,name+' text mirror')
    assert.equal(result.isError,!!expectedError,name+' '+JSON.stringify(body?.error))
    assert.equal(body?.ok,!expectedError)
    if(expectedError)assert.equal(body.error.code,expectedError)
    return expectedError ? body.error : body.data
  }
  const capabilities=await invoke('get_server_capabilities')
  const folder=join(f.root,host==='codex'?'.agents':'.claude','skills')
  const paths=(await readdir(folder,{recursive:true})).filter(path=>path.endsWith('.md'))
  const guidance=(await Promise.all(paths.map(path=>readFile(join(folder,path),'utf8')))).join('\n')
  assert.doesNotMatch(guidance,/{{PROJECT_ID}}|{{CLIENT}}/)
  for(const {name} of tools){
    const documented=guidance.includes('`'+name+'`')
    assert.ok(documented,'Local skill coverage: '+name)
  }
  assert.deepEqual(capabilities.tools.sort(),tools.map(t=>t.name).sort())
  assert.equal(capabilities.canWrite,host==='codex')
  if(!capabilities.canWrite)assert.ok(tools.every(t=>t.annotations.readOnlyHint))
  for(const name of ['read_compact','execute_read'])assert.ok(tools.find(t=>t.name===name)?.annotations.readOnlyHint)
  assert.deepEqual(tools.find(t=>t.name==='ask_docs')?.inputSchema.required,['question'])
  return invoke
}

test('Desktop bridge keeps reads scoped, rechecks stamps and compares equivalent projections',{timeout:45000},async t=>{
  const f=await fixture(t,'codex')
  await f.install('claude','viewer')
  const member=await connect(t,f,'codex','auto')
  const viewer=await connect(t,f,'claude','legacy')
  await measureReads(t,member,f.projectId)

  const rules={tool:'get_rules_index',sessionId:randomUUID()}
  const {stamp:knownStamp}=await viewer('read_compact',rules)
  assert.ok(knownStamp)
  assert.deepEqual(await viewer('read_compact',{...rules,knownStamp}),{unchanged:true})
  assert.notEqual((await member('read_compact',{...rules,knownStamp})).stamp,knownStamp)
  await member('create_doc',{...f.create,path:'docs/knowledge/rules/updated.md'})
  for(const invoke of [member,viewer]){
    const evidence=await invoke('ask_docs',{question:'verified through codex'})
    assert.ok(evidence.includes('docs/knowledge/rules/updated.md'),evidence)
    assert.ok(evidence.includes(f.text),evidence)
  }
  const next=await viewer('read_compact',{...rules,knownStamp})
  assert.notEqual(next.stamp,knownStamp)
  assert.ok(next.rootRules.some(([file])=>file==='updated.md'))

  await viewer('create_doc',{...f.create,requestId:randomUUID()},'FORBIDDEN')
  for(const code of ['return await fd.create_doc({})','return await fd.search_docs({scope:"workspace"})',
      'return await fd.get_doc({project_id:"'+randomUUID()+'"})']){
    await viewer('execute_read',{code},'INVALID_INPUT')
  }
  const {value,reads}=await viewer('execute_read',{code:'const r=await fd.get_docs({items:[{path:"docs/release/api.md",length:3},{path:"docs/missing.md"}]});return r.items[0].data.bodyMarkdown'})
  assert.equal(value,'Che')
  const [{partial,retrievals}]=reads
  assert.deepEqual(retrievals,[])
  assert.equal(partial[0].nextOffset,3)
  assert.ok(partial[0].versionToken)
  assert.equal(partial[1].error.code,'NOT_FOUND')

  const {items}=await f.request('account/keys')
  const key=items.find(item=>item.role==='viewer')
  assert.ok(key.lastUsedAt)
  await f.request('account/keys/'+key.id,undefined,'DELETE')
  await viewer('read_compact',{...rules,knownStamp:next.stamp},'READ_FAILED')
})

test('Desktop member edits an artifact, discusses it and links evidence to a readable episode',{timeout:30000},async t=>{
  const f=await fixture(t,'codex')
  await f.install('claude','viewer')
  const member=await connect(t,f,'codex','legacy')
  const viewer=await connect(t,f,'claude','auto')
  const image=await member('upload_image',{base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aAfEAAAAASUVORK5CYII=',alt:'Local example'})
  const artifactHtml='<section><h1>Local release checklist</h1></section>'
  const {id,versionToken}=await member('create_doc',{...f.create,artifactHtml})
  assert.equal((await viewer('get_doc',{id,format:'html'})).artifactHtml,artifactHtml)
  const bodyMarkdown=f.text+'\n'+image.markdown
  const update={id,versionToken,reason:'Add diagram',changes:{bodyMarkdown}}
  await member('update_doc',{...update,requestId:randomUUID()})
  await member('update_doc',{...update,requestId:randomUUID()},'VERSION_CONFLICT')
  assert.equal((await viewer('read_compact',{tool:'get_doc',args:{id}})).bodyMarkdown,bodyMarkdown)
  const {threadId}=await member('mutate_discussion',{documentId:id,action:'create',body:'Check attachment',requestId:randomUUID()})
  await member('mutate_discussion',{documentId:id,threadId,action:'reply',body:'Verified',requestId:randomUUID()})
  const {threads}=await viewer('list_discussions',{documentId:id})
  assert.equal(threads[0].replies[0].body,'Verified')
  const {episode}=await member('capture_episode',{requestId:randomUUID(),expectedEpisodeVersion:0,
    event:{sourceEventId:randomUUID(),taskKey:'local-artifact',boundaryKey:'test',kind:'result',
      observation:'Verified attachment',occurredAt:new Date().toISOString(),links:[{contentId:id,relation:'used'}],
      evidence:[{kind:'verification',sourceRef:'check',label:'Local MCP',detail:'Viewer read the updated artifact'}]},
    judgment:{significance:'important',novelty:'new',grounding:'confirmed',outcome:'succeeded',reason:'Read back',evidenceRefs:['check']},
    episode:{title:'Local verification',summary:['Attached an image.','Verified viewer access.'],kind:'result',status:'completed',tags:[],remainingWork:null}})
  const read=await viewer('get_episode',{id:episode.id})
  assert.equal(read.links[0].contentId,id)
  assert.equal(read.permissions.canArchive,false)
})

test('Desktop startup upgrades both 0.2.0 bindings, preserving project instructions, MCP config and grants',{timeout:30000},async t=>{
  const f=await fixture(t,'codex')
  const previous=join(f.work,'old-bundle')
  await cp(bundle,previous,{recursive:true})
  const manifest=join(previous,'package.json')
  await writeFile(manifest,JSON.stringify({...JSON.parse(await readFile(manifest,'utf8')),version:'0.2.0'}))
  const path='foundocs-local/SKILL.md'
  const old='Old skill content for {{CLIENT}}'
  await writeFile(join(previous,'skills',path),old)
  await f.install('claude','viewer',previous)
  const skill=join(f.root,'.claude/skills',path)
  assert.equal(await readFile(skill,'utf8'),'Old skill content for claude')

  // Preserve the real project bindings and server keys, but restore the state
  // before Desktop managed host guidance. Codex had a user file, Claude none.
  const storage=join(f.home,'.foundocs-local')
  for(const id of await readdir(storage)){
    const file=join(storage,id,'connection.json')
    const binding=JSON.parse(await readFile(file,'utf8'))
    binding.bundleVersion='0.2.0'
    delete binding.instructions
    await writeFile(file,JSON.stringify(binding))
  }
  const user='## Team conventions\n\nKeep the existing release checklist.\n'
  await writeFile(join(f.root,'AGENTS.md'),user)
  await rm(join(f.root,'CLAUDE.md'),{force:true})
  const configs=()=>Promise.all(['.codex/config.toml','.mcp.json'].map(file=>readFile(join(f.root,file),'utf8')))
  const original=await configs()
  const keys=async()=> (await f.request('account/keys')).items.map(({id,role})=>({id,role}))
  const before=await keys()
  const cli=join(bundle,'cli.mjs')
  const sync=async()=>JSON.parse(await run(process.execPath,[cli,'sync'],{cwd:f.home,env:{HOME:f.home}}))
  assert.equal((await sync()).updated,2)
  const guides=()=>Promise.all(['codex','claude'].map(host=>instructions(f.root,host,f.projectId)))
  const updated=await guides()
  assert.ok(updated[0].includes(user))
  const current=await readFile(join(bundle,'skills',path),'utf8')
  assert.equal(await readFile(skill,'utf8'),current.replaceAll('{{CLIENT}}','claude').replaceAll('{{PROJECT_ID}}',f.projectId))
  assert.equal((await sync()).unchanged,2)
  assert.deepEqual(await guides(),updated)
  assert.deepEqual(await configs(),original)
  for(const host of ['codex','claude']){
    const status=JSON.parse(await run(process.execPath,[cli,'doctor','--client',host],f.settings))
    assert.equal(status.canWrite,host==='codex')
    assert.equal(status.projectId,f.projectId)
  }
  assert.deepEqual(await keys(),before)
})
