import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';

test('experimental companion is search-only and honors the fixed project binding',async t=>{
  const root=await mkdtemp(join(tmpdir(),'foundocs companion '));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'foundocs.json'),JSON.stringify({project_id:'a121a121-4b92-45ca-9d85-b71875effbd2',experimental:false}));
  const client=new Client({name:'test',version:'1'});
  t.after(()=>client.close());
  await client.connect(new StdioClientTransport({command:process.execPath,args:[
    fileURLToPath(new URL('../src/cli.mjs',import.meta.url)),'search-mcp','--root',root
  ]}));
  const inventory=await client.listTools();
  assert.deepEqual(inventory.tools.map(x=>x.name),['search']);
  assert.equal(inventory.tools[0].annotations.readOnlyHint,true);
  for(const args of [{queries:['one'],root:'/'},{queries:[]},{queries:['one']}]){
    const r=await client.callTool({name:'search',arguments:args});
    assert.equal(r.isError,true);
    assert.equal(r.content[0].text.includes(root),false);
  }
});
