import test from 'node:test';
import assert from 'node:assert/strict';
import mysql from 'mysql2/promise';
import { createServer,connect } from 'node:net';
import { mkdtemp,readFile,writeFile,mkdir,chmod,rm } from 'node:fs/promises';
import { spawn,execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { X509Certificate } from 'node:crypto';
import { databaseOptions } from '../../db/options.js';
import { fileURLToPath } from 'node:url';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('real MySQL TLS identity and packaged SSH runner, isolated synthetic server only',{skip:!process.env.MYSQL_TEST_SOCKET,timeout:90000},async t=>{
 const binary=process.env.MYSQLD_BIN;assert.ok(binary,'isolated harness supplies MYSQLD_BIN');
 const root=await mkdtemp('/tmp/sna-runner-'),data=root+'/data',socket=root+'/mysql.sock';await mkdir(data);
 execFileSync(binary,['--no-defaults','--initialize-insecure',`--datadir=${data}`],{stdio:'pipe'});
 const server=spawn(binary,['--no-defaults',`--datadir=${data}`,`--socket=${socket}`,'--skip-networking','--mysqlx=OFF','--event-scheduler=OFF',`--log-error=${root}/mysql.log`],{stdio:'ignore'});
 const stopped=once(server,'exit');let admin,proxy;const sockets=new Set();
 t.after(async()=>{for(const s of sockets)s.destroy();if(proxy)await new Promise(r=>proxy.close(r));await admin?.end();server.kill('SIGTERM');await stopped;await rm(root,{recursive:true,force:true});});
 for(let i=0;i<150;i++)try {admin=await mysql.createConnection({socketPath:socket,user:'root',multipleStatements:true});break;}catch{await pause(50);}
 assert.ok(admin);const password='synthetic-runner-password';await admin.query("ALTER USER 'root'@'localhost' IDENTIFIED BY ?",[password]);
 const [[{uuid}]]=await admin.query('SELECT @@server_uuid uuid');
 const ca=await readFile(data+'/ca.pem','utf8'),cert=new X509Certificate(await readFile(data+'/server-cert.pem'));
 const identity=cert.subject.match(/CN=(.+)/)[1];
 proxy=createServer(client=>{const upstream=connect(socket);sockets.add(client);sockets.add(upstream);client.on('error',()=>upstream.destroy());upstream.on('error',()=>client.destroy());client.pipe(upstream);upstream.pipe(client);});
 proxy.listen(0,'127.0.0.1');await once(proxy,'listening');
 const options=databaseOptions({DB_HOST:'127.0.0.1',DB_PORT:String(proxy.address().port),DB_TLS:'true',DB_TLS_SERVERNAME:identity,DB_SSL_CA:ca,DB_USER:'root',DB_PASSWORD:password});
 await t.test('strict TLS works through the actual separate network/identity options',async()=>{
  const db=await mysql.createConnection(options);assert.equal((await db.query('SELECT @@server_uuid uuid'))[0][0].uuid,uuid);await db.end();
 });
 await t.test('wrong identity and wrong CA are rejected',async()=>{
  await assert.rejects(mysql.createConnection({...options,host:'wrong.example.test'}),/Hostname\/IP does not match/);
  const wrongCa=await readFile((await mysql.createConnection({socketPath:process.env.MYSQL_TEST_SOCKET,user:'root'}).then(async db=>{const [[r]]=await db.query('SELECT @@datadir path');await db.end();return r.path;}))+'ca.pem','utf8');
  await assert.rejects(mysql.createConnection({...options,ssl:{...options.ssl,ca:wrongCa}}));
 });
 const schema=await readFile(new URL('../fixtures/sna-live-schema.sql',import.meta.url),'utf8');
 await admin.query('CREATE DATABASE railway; USE railway');await admin.query(schema);
 const bin=root+'/bin';await mkdir(bin);
 const settings={socket,password,ca,uuid,failAt:0};
 const config=root+'/fake-ssh.json';const counter=root+'/calls';
 await writeFile(config,JSON.stringify(settings),{mode:0o600});await writeFile(root+'/ca.pem',ca);await writeFile(root+'/unused-key','synthetic');
 // Test-only SSH substitute: connects exclusively to the synthetic Unix socket.
 // The production runner itself, child process and migration files run unchanged.
 await writeFile(bin+'/ssh',`#!${process.execPath}
const fs=require('node:fs'),net=require('node:net');
const p=process.env.HOME,c=JSON.parse(fs.readFileSync(p+'/fake-ssh.json'));
if(process.argv.includes('-W')) {
 const count=Number(fs.existsSync(p+'/calls')?fs.readFileSync(p+'/calls','utf8'):0)+1;fs.writeFileSync(p+'/calls',String(count));
 if(c.failAt===count)process.exit(23);
 if(c.hangAt===count){setInterval(()=>{},1000);return;}
 const s=net.connect(c.socket);s.on('error',()=>process.exit(24));process.stdin.pipe(s);s.pipe(process.stdout);process.stdin.on('end',()=>s.end());
} else process.stdout.write(c.password+'\\0'+c.ca+'\\0'+c.uuid+'\\n');
`,{mode:0o700});await chmod(bin+'/ssh',0o700);
 const backend=fileURLToPath(new URL('../../',import.meta.url));
 let serial=0;
 async function run(apply,extra=[]) {
  const journal=root+'/journal-'+(++serial);
  const child=spawn(process.execPath,['scripts/migrate-ssh.js',apply?'--apply':'--check','--ssh-key',root+'/unused-key','--ca',root+'/ca.pem','--journal',journal,'--tls-servername',identity,'--greeting-timeout-ms','1000',...(apply?['--maintenance-confirmed','--backup-verified']:[]),...extra],{cwd:backend,env:{PATH:bin+':'+process.env.PATH,HOME:root},stdio:['ignore','pipe','pipe']});
  let output='';child.stdout.on('data',x=>output+=x);child.stderr.on('data',x=>output+=x);
  const [code]=await once(child,'exit');return {code,output,journal:await readFile(journal,'utf8').catch(()=> '')};
 }
 await t.test('packaged read-only check passes without schema changes',async()=>{
  const r=await run(false);assert.equal(r.code,0,r.output);assert.match(r.output,/No migration ran/);
  assert.equal((await admin.query("SHOW COLUMNS FROM staff LIKE 'booking_enabled'"))[0].length,0);
 });
 await t.test('packaged greeting timeout is bounded and does not start a migration',async()=>{
  await writeFile(counter,'0');settings.hangAt=1;await writeFile(config,JSON.stringify(settings));
  const before=Date.now(),r=await run(false);assert.equal(r.code,1);assert.ok(Date.now()-before<6000);
  assert.equal(await readFile(counter,'utf8'),'1');assert.match(r.journal,/failed-or-uncertain/);
  assert.equal((await admin.query("SHOW COLUMNS FROM staff LIKE 'booking_enabled'"))[0].length,0);
  settings.hangAt=0;await writeFile(config,JSON.stringify(settings));
 });
 await t.test('second migration connection fails: first persists, later steps never run or retry',async()=>{
  await writeFile(counter,'0');settings.failAt=2;await writeFile(config,JSON.stringify(settings));
  const r=await run(true);assert.equal(r.code,1);assert.match(r.output,/STOP/);
  assert.equal(await readFile(counter,'utf8'),'2');
  const events=r.journal.trim().split('\n').map(JSON.parse);assert.deepEqual(events.map(e=>e.status),['started','complete','started','failed-or-uncertain']);
  assert.equal((await admin.query("SHOW COLUMNS FROM staff LIKE 'booking_enabled'"))[0].length,1);
  assert.equal((await admin.query("SHOW TABLES LIKE 'auth_sessions'"))[0].length,0);
 });
 await t.test('explicit new isolated run executes all four migrations and does not leak secrets',async()=>{
  settings.failAt=0;await writeFile(config,JSON.stringify(settings));await writeFile(counter,'0');
  const r=await run(true);assert.equal(r.code,0,r.output);assert.equal(await readFile(counter,'utf8'),'4');
  assert.equal(r.journal.trim().split('\n').length,8);assert.equal(r.output.includes(password),false);assert.equal(r.journal.includes(password),false);
  assert.equal((await admin.query("SHOW COLUMNS FROM bookings LIKE 'active_slot'"))[0].length,1);
 });
});
