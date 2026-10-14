import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';

test('cached heap growth is qualified and corrupt cache is an error',async()=>{
 const root=mkdtempSync(path.join(tmpdir(),'pattern-server-test-'));
 const url='https://fixture.test/';
 const dir=path.join(root,createHash('sha256').update(url).digest('hex'));
 mkdirSync(dir);
 const file=path.join(dir,'memory-snapshots-mcp-server.json');
 const observations=[10,40].map((mb,i)=>({type:'memory_snapshot',usedBytes:mb*1024*1024,timeOrigin:1,timestamp:new Date(1000+i*1000).toISOString()}));
 writeFileSync(file,JSON.stringify({observations}));
 const client=new Client({name:'cached-state-test',version:'1'});
 try{
  await client.connect(new StdioClientTransport({command:process.execPath,args:['mcp-server.js'],env:{...process.env,PATTERN_DETECTOR_STATE_DIR:root}}));
  const args={page_url:url,collect_fresh:false};
  const result=await client.callTool({name:'detect_memory_leaks',arguments:args});
  assert.ok(!result.isError);assert.match(result.content[0].text,/DETECTED HEAP GROWTH/);assert.doesNotMatch(result.content[0].text,/undefined|synthetic counter/);
  const json=await client.callTool({name:'detect_memory_leaks',arguments:{...args,format:'json'}});
  assert.equal(JSON.parse(json.content[0].text).patterns[0].type,'heap_growth');
  writeFileSync(file,'{ corrupt');
  const corrupt=await client.callTool({name:'detect_memory_leaks',arguments:args});assert.equal(corrupt.isError,true);
 }finally{await client.close();rmSync(root,{recursive:true,force:true});}
});
