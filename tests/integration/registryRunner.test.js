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

test('registry-only runner and backup/restore rehearsal, isolated synthetic server only',{skip:!process.env.MYSQLD_BIN,timeout:90000},async t=>{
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
 await admin.query(`CREATE DATABASE railway; USE railway;
 CREATE TABLE customers (id INT PRIMARY KEY, fullName VARCHAR(255) NOT NULL, registration_name_key VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL, booking_token VARCHAR(255), lessonsUsed INT) ENGINE=InnoDB;
 CREATE TABLE payments (id INT PRIMARY KEY, customer_id INT, amount INT) ENGINE=InnoDB;
 CREATE TABLE bookings (id INT PRIMARY KEY, customer_id INT, status VARCHAR(32)) ENGINE=InnoDB;`);
 for(let i=1;i<=505;i++) {
  const name=i<=464?`Learner ${i}`:`Learner ${1+(i-465)%33}`;
  await admin.query('INSERT INTO customers VALUES (?,?,?,?,?)',[i,name,name.toLowerCase(),`synthetic-token-${i}`,i%10]);
  await admin.query('INSERT INTO payments VALUES (?,?,?)',[i,i,100]);
  await admin.query('INSERT INTO bookings VALUES (?,?,?)',[i,i,'accepted']);
 }
 const before=(await admin.query('SELECT * FROM customers ORDER BY id'))[0];
 const paymentBefore=(await admin.query('SELECT * FROM payments ORDER BY id'))[0];
 const bookingsBefore=(await admin.query('SELECT * FROM bookings ORDER BY id'))[0];
 const dumpArgs=['--no-defaults','--protocol=SOCKET',`--socket=${socket}`,'--user=root','--single-transaction','--quick','--routines','--events','--triggers','--hex-blob','--no-tablespaces','--set-gtid-purged=OFF','--order-by-primary','--skip-comments'];
 const dump=database=>execFileSync(process.env.MYSQLDUMP_BIN||'mysqldump',[...dumpArgs,database],{env:{...process.env,MYSQL_PWD:password},stdio:['ignore','pipe','pipe']});
 await t.test('backup restores with identical schema/data and passes integrity checks',async()=>{
  const backup=dump('railway');
  await admin.query('CREATE DATABASE restore_copy');
  execFileSync(process.env.MYSQL_BIN||'mysql',['--no-defaults','--protocol=SOCKET',`--socket=${socket}`,'--user=root','restore_copy'],{input:backup,env:{...process.env,MYSQL_PWD:password},stdio:['pipe','pipe','pipe']});
  assert.deepEqual(dump('restore_copy'),backup);
  const [checked]=await admin.query('CHECK TABLE restore_copy.customers, restore_copy.payments, restore_copy.bookings');
  assert.ok(checked.every(r=>r.Msg_text==='OK'));
 });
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
 async function run(apply,extra=[],gates=['--maintenance-confirmed','--backup-verified']) {
  const journal=root+'/journal-'+(++serial);
  const child=spawn(process.execPath,['scripts/migrate-ssh.js','--registry-only',apply?'--apply':'--check','--ssh-key',root+'/unused-key','--ca',root+'/ca.pem','--journal',journal,'--tls-servername',identity,'--greeting-timeout-ms','1000',...(apply?gates:[]),...extra],{cwd:backend,env:{PATH:bin+':'+process.env.PATH,HOME:root},stdio:['ignore','pipe','pipe']});
  let output='';child.stdout.on('data',x=>output+=x);child.stderr.on('data',x=>output+=x);
  const [code]=await once(child,'exit');return {code,output,journal:await readFile(journal,'utf8').catch(()=> '')};
 }
 await t.test('apply requires both maintenance and backup confirmations before connecting',async()=>{
  for(const gates of [[],['--maintenance-confirmed'],['--backup-verified']]) {
   await writeFile(counter,'0');const r=await run(true,[],gates);
   assert.equal(r.code,1);assert.equal(r.journal,'');assert.equal(await readFile(counter,'utf8'),'0');
  }
 });
 await t.test('read-only check creates no registry',async()=>{
  const r=await run(false);assert.equal(r.code,0,r.output);
  assert.equal((await admin.query("SHOW TABLES LIKE 'registration_name_registry'"))[0].length,0);
 });
 await t.test('failed tunnel stops without retry or migration',async()=>{
  await writeFile(counter,'0');settings.failAt=1;await writeFile(config,JSON.stringify(settings));
  const r=await run(true);assert.equal(r.code,1);assert.equal(await readFile(counter,'utf8'),'1');
  assert.match(r.journal,/failed-or-uncertain/);
  assert.equal((await admin.query("SHOW TABLES LIKE 'registration_name_registry'"))[0].length,0);
  settings.failAt=0;await writeFile(config,JSON.stringify(settings));
 });
 await t.test('invalid key blocks before DDL and corrected synthetic fixture can retry explicitly',async()=>{
  await admin.query("UPDATE customers SET registration_name_key='invalid' WHERE id=1");
  const r=await run(true);assert.equal(r.code,1);
  assert.equal((await admin.query("SHOW TABLES LIKE 'registration_name_registry'"))[0].length,0);
  await admin.query("UPDATE customers SET registration_name_key='learner 1' WHERE id=1");
 });
 await t.test('only registry migration runs; 505 historical records preserved and 464 names reserved',async()=>{
  await writeFile(counter,'0');const r=await run(true);assert.equal(r.code,0,r.output);
  assert.equal(await readFile(counter,'utf8'),'1');
  const events=r.journal.trim().split('\n').map(JSON.parse);
  assert.deepEqual(events.map(e=>[e.step,e.status]),[['migrate-registration-name-registry.js','started'],['migrate-registration-name-registry.js','complete']]);
  assert.equal((await admin.query('SELECT COUNT(*) n FROM registration_name_registry'))[0][0].n,464);
  assert.deepEqual((await admin.query('SELECT * FROM customers ORDER BY id'))[0],before);
  assert.deepEqual((await admin.query('SELECT * FROM payments ORDER BY id'))[0],paymentBefore);
  assert.deepEqual((await admin.query('SELECT * FROM bookings ORDER BY id'))[0],bookingsBefore);
  assert.equal((await admin.query("SHOW TABLES LIKE 'staff'"))[0].length,0);
  assert.equal(r.output.includes(password),false);assert.equal(r.journal.includes(password),false);
 });
 await t.test('explicit registry rerun is idempotent',async()=>{
  const r=await run(true);assert.equal(r.code,0,r.output);
  assert.equal((await admin.query('SELECT COUNT(*) n FROM registration_name_registry'))[0][0].n,464);
  assert.deepEqual((await admin.query('SELECT * FROM customers ORDER BY id'))[0],before);
 });
});
