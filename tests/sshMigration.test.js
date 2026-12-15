import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { waitForMysqlGreeting, runSequence, migrations, sshArgs } from '../scripts/lib/ssh-migration.js';

test('SSH greeting readiness waits for full packet and preserves every byte',async()=>{
 const stream=new PassThrough();
 const packet=Buffer.from([4,0,0,0,10,1,2,3]);
 let ready=false;const result=waitForMysqlGreeting(stream,1000).then(()=>ready=true);
 stream.write(packet.subarray(0,5));await new Promise(resolve=>setImmediate(resolve));assert.equal(ready,false);
 stream.write(packet.subarray(5));await result;assert.deepEqual(stream.read(),packet);stream.destroy();
});
test('bounded greeting wait rejects silence, EOF, malformed and non-MySQL packets',async()=>{
 const silent=new PassThrough();await assert.rejects(waitForMysqlGreeting(silent,20),/timeout/);silent.destroy();
 const ended=new PassThrough();const wait=waitForMysqlGreeting(ended,1000);ended.end();await assert.rejects(wait,/closed/);
 for(const packet of [Buffer.from([0,0,0,0]),Buffer.from([1,0,0,0,255])]) {
  const stream=new PassThrough();const result=waitForMysqlGreeting(stream,1000);stream.end(packet);await assert.rejects(result,/Invalid|Expected/);
 }
 assert.ok(sshArgs('key').includes('StrictHostKeyChecking=yes'));assert.ok(sshArgs('key').includes('BatchMode=yes'));
});
test('read-only mode never schedules a migration',async()=>{
 const calls=[],journal=[];await runSequence({apply:false,runStep:async step=>calls.push(step),record:async x=>journal.push(x)});
 assert.deepEqual(calls,['check']);assert.deepEqual(journal.map(x=>x.status),['started','complete']);
});
test('connection failure stops before later migrations, with no retries',async()=>{
 const calls=[],journal=[];
 await assert.rejects(runSequence({apply:true,runStep:async step=>{calls.push(step);throw Error('connection failed');},record:async x=>journal.push(x)}),/STOP/);
 assert.deepEqual(calls,[migrations[0]]);assert.equal(journal.at(-1).status,'failed-or-uncertain');
});
test('failure after a migration side effect is not retried or followed by another step',async()=>{
 let writes=0;const calls=[],journal=[];
 await assert.rejects(runSequence({apply:true,record:async x=>journal.push(x),runStep:async step=>{
  calls.push(step);writes++;if(step===migrations[1])throw Error('response lost after DDL');
 }}),/may have started/);
 assert.equal(writes,2);assert.deepEqual(calls,migrations.slice(0,2));
 assert.deepEqual(journal.map(x=>x.status),['started','complete','started','failed-or-uncertain']);
});
test('journal failure prevents starting the migration',async()=>{
 let called=false;await assert.rejects(runSequence({apply:true,runStep:async()=>{called=true;},record:async()=>{throw Error('disk full');}}));assert.equal(called,false);
});
test('registry-only mode cannot schedule historical migrations',async()=>{
 const calls=[],journal=[];
 await runSequence({apply:true,registryOnly:true,runStep:async step=>calls.push(step),record:async x=>journal.push(x)});
 assert.deepEqual(calls,['migrate-registration-name-registry.js']);
 assert.deepEqual(journal.map(x=>x.status),['started','complete']);
 calls.length=0;
 await runSequence({apply:false,registryOnly:true,runStep:async step=>calls.push(step),record:async()=>{}});
 assert.deepEqual(calls,['check']);
});
