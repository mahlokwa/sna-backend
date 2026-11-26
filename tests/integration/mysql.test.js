import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import mysql from 'mysql2/promise';
import bcrypt from 'bcrypt';
import { readFile } from 'node:fs/promises';
import { fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createRecoveryQueue } from '../../services/recoveryQueue.js';
import { schoolDate } from '../../utils/bookingRules.js';

const socket = process.env.MYSQL_TEST_SOCKET;
const backend = fileURLToPath(new URL('../../', import.meta.url));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

test('real MySQL staging rehearsal', { skip: !socket, timeout: 120000 }, async t => {
  assert.match(socket, /^\/(?:private\/)?tmp\/sna-mysql[^/]*\/mysql\.sock$/, 'Only an isolated SNA local Unix socket is allowed');
  const database = `sna_test_${Date.now()}_${process.pid}`;
  assert.match(database, /^sna_test_\d+_\d+$/);
  const admin = await mysql.createConnection({ socketPath: socket, user:'root' });
  await admin.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  const pool = mysql.createPool({ socketPath: socket, user:'root', database, dateStrings:['DATE'], connectionLimit:10 });
  const children = new Set();
  const deliveries=[];
  let failMail=false;
  const sink = createServer(async (req,res) => {
    let body=''; for await(const chunk of req) body+=chunk;
    const mail=JSON.parse(body);
    if(failMail) {res.writeHead(503);res.end();return;}
    deliveries.push(mail);res.writeHead(200);res.end('{}');
  });
  sink.listen(0,'127.0.0.1');await once(sink,'listening');
  const env={...process.env,NODE_ENV:'test',DB_TLS:'false',DB_SSL_CA:'',DB_SOCKET:socket,DB_HOST:'127.0.0.1',DB_PORT:'1',DB_USER:'root',DB_PASSWORD:'',DB_NAME:database,PORT:'0',FRONTEND_ORIGIN:'http://localhost:3000',TRUST_PROXY_HOPS:'',RESEND_API_KEY:'',TEST_MAIL_SINK:`http://127.0.0.1:${sink.address().port}`};
  async function stop(child) { if(child.exitCode===null && child.signalCode===null) {const exited=once(child,'exit');child.kill('SIGKILL');await exited;} children.delete(child); }
  t.after(async()=>{
    for(const child of children) await stop(child);
    await new Promise(resolve=>sink.close(resolve));
    await pool.end();
    await admin.query(`DROP DATABASE \`${database}\``);await admin.end();
  });
  async function command(file) {
    const child=spawn(process.execPath,[file],{cwd:backend,env});
    let output='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);
    const [code]=await once(child,'exit');return {code,output};
  }
  async function start() {
    const child=fork('server.js',[],{cwd:backend,env,silent:true});children.add(child);
    let output='';child.stderr.on('data',d=>output+=d);child.stdout.resume();
    const port=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('API startup timeout: '+output)),10000);
      child.once('message',m=>{clearTimeout(timer);resolve(m.port);});
      child.once('exit',()=>{clearTimeout(timer);reject(Error('API startup failed: '+output));});
    });
    return {child,port};
  }
  async function request(server,path,method='GET',token,body) {
    const response=await fetch(`http://127.0.0.1:${server.port}/api${path}`,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},...(body?{body:JSON.stringify(body)}:{})});
    return {status:response.status,body:response.status===204?null:await response.json()};
  }
  const schema=await readFile(new URL('../fixtures/representative-schema.sql',import.meta.url),'utf8');
  for(const sql of schema.split(';').filter(s=>s.trim())) await pool.query(sql);
  const password='Synthetic-test-password-123!';
  await pool.query("INSERT INTO staff (fullName,role,email,username,passwordHash) VALUES ('Synthetic Instructor','instructor','instructor@example.test','instructor',?),('Synthetic Employer','employer','employer@example.test','employer',?)",[await bcrypt.hash(password,10),await bcrypt.hash(password,10)]);
  await pool.query("INSERT INTO customers (fullName,phoneNumber,email,package_type,packagePrice,drivingLessonsPrice,learnersFee,totalLessons,pricePerLesson,lessonsUsed,booking_token) VALUES ('Synthetic Learner','0123456789','learner@example.test','code8',3000,3000,0,20,150,1,'CUST-ABCDEFGH')");
  await pool.query("INSERT INTO payments (customerId,amountPaid,amountTowardLessons) VALUES (1,3000,3000)");
  await pool.query("INSERT INTO trucks (number_plate,instructor_id) VALUES ('SYNTHETIC-1',1)");
  await pool.query("INSERT INTO bookings (customerId,lessonDate,startTime,endTime,status,truck_id,instructorId) VALUES (1,?,'07:00','07:30','confirmed',1,1)",[schoolDate(-1)]);

  await t.test('booking migration detects duplicate names, then both migrations apply and rerun safely',async()=>{
    await pool.query("INSERT INTO customers (fullName,packagePrice,drivingLessonsPrice,learnersFee,totalLessons,pricePerLesson,booking_token) VALUES ('  SYNTHETIC   LEARNER ',3000,3000,0,20,150,'CUST-BCDEFGHJ')");
    const duplicate=await command('scripts/migrate-booking-updates.js');assert.notEqual(duplicate.code,0);assert.match(duplicate.output,/duplicate learner names/);
    await pool.query("DELETE FROM customers WHERE booking_token='CUST-BCDEFGHJ'");
    for(const file of ['scripts/migrate-booking-updates.js','scripts/migrate-security.js','scripts/migrate-booking-updates.js','scripts/migrate-security.js']) {
      const result=await command(file);assert.equal(result.code,0,result.output);
    }
    const [[row]]=await pool.query('SELECT status FROM bookings WHERE bookingId=1');assert.equal(row.status,'accepted');
    const [engines]=await pool.query('SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=?',[database]);assert.ok(engines.every(row=>row.ENGINE==='InnoDB'));
    const [[version]]=await pool.query('SELECT VERSION() version');t.diagnostic(`Actual database: MySQL ${version.version}; synthetic schema only.`);
  });
  let a=await start(), b=await start();
  await t.test('real readiness reports migrated schema and fails closed when a required table is absent',async()=>{
    const check=()=>fetch(`http://127.0.0.1:${a.port}/health/ready`);
    assert.equal((await check()).status,200);
    await pool.query('RENAME TABLE auth_rate_limits TO auth_rate_limits_temporarily_missing');
    try {const result=await check();assert.equal(result.status,503);assert.deepEqual(await result.json(),{status:'not_ready'});}
    finally {await pool.query('RENAME TABLE auth_rate_limits_temporarily_missing TO auth_rate_limits');}
    assert.equal((await check()).status,200);
  });
  let staffToken, learnerToken, employerToken;
  async function login(server,username) {
    const result=await request(server,'/staff/login','POST',undefined,{username,password});assert.equal(result.status,200,JSON.stringify(result.body));return result.body.token;
  }
  async function learnerLogin(server) {
    const result=await request(server,'/bookings/verify-token','POST',undefined,{token:'CUST-ABCDEFGH'});assert.equal(result.status,200);return result.body.token;
  }
  await t.test('real bcrypt and learner token login survive a killed backend and work on another instance',async()=>{
    assert.equal((await request(a,'/staff/login','POST',undefined,{username:'instructor',password:'wrong'})).status,401);
    staffToken=await login(a,'instructor');employerToken=await login(a,'employer');learnerToken=await learnerLogin(a);
    assert.equal((await request(b,'/staff/me','GET',staffToken)).status,200);
    assert.equal((await request(b,'/customers/1','GET',learnerToken)).status,200);
    const [stored]=await pool.query('SELECT token_hash FROM auth_sessions');assert.ok(stored.every(row=>row.token_hash.length===64 && row.token_hash!==staffToken));
    await stop(a.child);a=await start();
    assert.equal((await request(a,'/staff/me','GET',staffToken)).status,200);
    assert.equal((await request(a,'/customers/1','GET',learnerToken)).status,200);
  });
  await t.test('staff and learner logout revoke access across processes without resurrection',async()=>{
    assert.equal((await request(a,'/staff/logout','POST',staffToken,{})).status,204);
    assert.equal((await request(b,'/staff/me','GET',staffToken)).status,401);
    assert.equal((await request(b,'/bookings/logout','POST',learnerToken,{})).status,204);
    assert.equal((await request(a,'/customers/1','GET',learnerToken)).status,401);
    staffToken=await login(a,'instructor');learnerToken=await learnerLogin(a);
  });
  await t.test('persisted idle and absolute session expiry are enforced across processes',async()=>{
    const idle=await login(a,'instructor');
    await pool.query('UPDATE auth_sessions SET last_seen=0 WHERE token_hash=?',[createHash('sha256').update(idle).digest('hex')]);
    assert.equal((await request(b,'/staff/me','GET',idle)).status,401);
    const expired=await learnerLogin(a);
    await pool.query('UPDATE auth_sessions SET expires_at=0 WHERE token_hash=?',[createHash('sha256').update(expired.slice('learner.'.length)).digest('hex')]);
    assert.equal((await request(b,'/customers/1','GET',expired)).status,401);
  });
  await t.test('shared login rate limit is atomic across concurrent processes and survives restart',async()=>{
    await pool.query('DELETE FROM auth_rate_limits');
    const attempts=await Promise.all(Array.from({length:16},(_,i)=>request(i%2?a:b,'/staff/login','POST',undefined,{username:'not-registered',password:'wrong'})));
    assert.equal(attempts.filter(r=>r.status===401).length,10);
    assert.equal(attempts.filter(r=>r.status===429).length,6);
    await stop(b.child);b=await start();
    assert.equal((await request(b,'/staff/login','POST',undefined,{username:'not-registered',password:'wrong'})).status,429);
    await pool.query('DELETE FROM auth_rate_limits');
  });
  await t.test('persistent OFF blocks new bookings; concurrent booking retries reserve only one lesson',async()=>{
    assert.equal((await request(a,'/staff/1/booking-availability','PUT',staffToken,{enabled:false})).status,200);
    const body={bookingDate:schoolDate(1),bookingTime:'08:00 AM',truckId:1};
    assert.equal((await request(b,'/bookings/create','POST',learnerToken,body)).status,409);
    await request(a,'/staff/1/booking-availability','PUT',staffToken,{enabled:true});
    const results=await Promise.all([request(a,'/bookings/create','POST',learnerToken,body),request(b,'/bookings/create','POST',learnerToken,body)]);
    assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
    const [[row]]=await pool.query('SELECT lessonsUsed FROM customers WHERE customerId=1');assert.equal(row.lessonsUsed,2);
  });
  await t.test('conflicting Accept/Reject requests commit one decision; cancellation/refund credits exactly one lesson',async()=>{
    const [[booking]]=await pool.query('SELECT bookingId FROM bookings WHERE lessonDate=?',[schoolDate(1)]);
    const results=await Promise.all([request(a,`/bookings/accept/${booking.bookingId}`,'PUT',staffToken,{}),request(b,`/bookings/reject/${booking.bookingId}`,'PUT',staffToken,{})]);
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    const [[state]]=await pool.query('SELECT status FROM bookings WHERE bookingId=?',[booking.bookingId]);
    if(state.status==='accepted') {
      const cancelled=await Promise.all([request(a,`/bookings/cancel/${booking.bookingId}`,'PUT',learnerToken,{}),request(b,`/bookings/cancel/${booking.bookingId}`,'PUT',learnerToken,{})]);
      assert.deepEqual(cancelled.map(r=>r.status).sort(),[200,409]);
    }
    assert.equal((await request(a,`/bookings/cancel/${booking.bookingId}`,'PUT',learnerToken,{})).status,409);
    const [[row]]=await pool.query('SELECT lessonsUsed FROM customers WHERE customerId=1');assert.equal(row.lessonsUsed,1);
    // Exercise cancellation deterministically, regardless of which decision won the race above.
    const accepted=await request(a,'/bookings/create','POST',learnerToken,{bookingDate:schoolDate(1),bookingTime:'09:00 AM',truckId:1});assert.equal(accepted.status,201);
    assert.equal((await request(a,`/bookings/accept/${accepted.body.bookingId}`,'PUT',staffToken,{})).status,200);
    const cancels=await Promise.all([request(a,`/bookings/cancel/${accepted.body.bookingId}`,'PUT',learnerToken,{}),request(b,`/bookings/cancel/${accepted.body.bookingId}`,'PUT',learnerToken,{})]);assert.deepEqual(cancels.map(r=>r.status).sort(),[200,409]);
    const [[cancelBalance]]=await pool.query('SELECT lessonsUsed FROM customers WHERE customerId=1');assert.equal(cancelBalance.lessonsUsed,1);
    const result=await request(a,'/bookings/create','POST',learnerToken,{bookingDate:schoolDate(1),bookingTime:'10:00 AM',truckId:1});assert.equal(result.status,201);
    const rejected=await Promise.all([request(a,`/bookings/reject/${result.body.bookingId}`,'PUT',staffToken,{}),request(b,`/bookings/reject/${result.body.bookingId}`,'PUT',staffToken,{})]);assert.deepEqual(rejected.map(r=>r.status).sort(),[200,409]);
    const [[after]]=await pool.query('SELECT lessonsUsed FROM customers WHERE customerId=1');assert.equal(after.lessonsUsed,1);
  });
  await t.test('concurrent duplicate paid registrations produce one learner and one payment; retry remains 409',async()=>{
    const body={fullName:'Synthetic Retry Learner',phoneNumber:'0123456789',package_type:'code8',paymentStatus:'paid',packagePrice:2000};
    const results=await Promise.all([request(a,'/customers/','POST',employerToken,body),request(b,'/customers/','POST',employerToken,body)]);assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
    assert.equal((await request(b,'/customers/','POST',employerToken,body)).status,409);
    const [rows]=await pool.query("SELECT c.customerId, c.packagePrice, c.pricePerLesson, COUNT(p.paymentId) payments FROM customers c LEFT JOIN payments p ON p.customerId=c.customerId WHERE c.registration_name_key='synthetic retry learner' GROUP BY c.customerId");assert.equal(rows.length,1);assert.equal(rows[0].payments,1);assert.equal(Number(rows[0].packagePrice),2000);assert.equal(Number(rows[0].pricePerLesson),100);
  });
  await t.test('durable queue retries delivery and reclaims an expired worker lease',async()=>{
    await stop(a.child); await stop(b.child);
    const setupQueue=createRecoveryQueue(pool);
    await setupQueue.enqueue('learner@example.test');
    await setupQueue.enqueue('unknown@example.test');
    failMail=true;
    // Exercise the same adapter and queue used by the worker, with a local sink only.
    const sendEmail=async(toEmail,fullName,bookingToken,idempotencyKey)=>{
      const response=await fetch(env.TEST_MAIL_SINK,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({toEmail,fullName,bookingToken,idempotencyKey})});if(!response.ok)throw Error('Sink failure');
    };
    const queue=createRecoveryQueue(pool,{retryMs:1});
    await queue.processOne(sendEmail);
    const [[pending]]=await pool.query("SELECT status,attempts FROM recovery_email_jobs WHERE email='learner@example.test'");assert.equal(pending.status,'pending');assert.equal(pending.attempts,1);
    // Queue state is independent of the API process.
    failMail=false;await pause(5);
    const restartedQueue=createRecoveryQueue(pool,{retryMs:1});
    await Promise.all([restartedQueue.processOne(sendEmail),queue.processOne(sendEmail)]);
    const [[sent]]=await pool.query("SELECT status,attempts FROM recovery_email_jobs WHERE email='learner@example.test'");assert.equal(sent.status,'sent');assert.equal(sent.attempts,2);
    assert.equal(deliveries.filter(m=>m.toEmail==='learner@example.test').length,1);assert.equal(deliveries[0].bookingToken,'CUST-ABCDEFGH');assert.ok(deliveries[0].idempotencyKey);
    // Reclaim a crashed worker's lease using a new queue instance.
    await restartedQueue.enqueue('learner@example.test');const claimed=await restartedQueue.claim();assert.ok(claimed);
    await pool.query('UPDATE recovery_email_jobs SET locked_until=0 WHERE id=?',[claimed.id]);
    await queue.processOne(sendEmail);const [[reclaimed]]=await pool.query('SELECT status,attempts FROM recovery_email_jobs WHERE id=?',[claimed.id]);assert.equal(reclaimed.status,'sent');assert.equal(reclaimed.attempts,2);
  });
  await t.test('real recovery worker and mail adapter retry a failed sink after worker process restart',async()=>{
    const queue=createRecoveryQueue(pool);
    await queue.enqueue('learner@example.test');
    const [[job]]=await pool.query('SELECT MAX(id) id FROM recovery_email_jobs');
    async function waitForState(status) {
      for(let i=0;i<100;i++) {
        const [[row]]=await pool.query('SELECT status,attempts FROM recovery_email_jobs WHERE id=?',[job.id]);
        if(row.status===status && row.attempts>0)return row;
        await pause(100);
      }
      throw Error(`Worker did not reach ${status}`);
    }
    function startWorker() {
      const child=spawn(process.execPath,['workers/recovery-email.js'],{cwd:backend,env,stdio:'ignore'});children.add(child);return child;
    }
    failMail=true;
    const worker=startWorker();
    const failed=await waitForState('pending');assert.equal(failed.attempts,1);
    await stop(worker);
    await pool.query('UPDATE recovery_email_jobs SET available_at=0 WHERE id=?',[job.id]);
    const before=deliveries.length;failMail=false;
    const restartedWorker=startWorker();
    const delivered=await waitForState('sent');assert.equal(delivered.attempts,2);
    assert.equal(deliveries.length,before+1);assert.equal(deliveries.at(-1).toEmail,'learner@example.test');
    await stop(restartedWorker);
  });

  await t.test('server alone sends recovery, resumes persisted retries, and shuts down cleanly', async()=>{
    await pool.query('DELETE FROM recovery_email_jobs');
    await pool.query('DELETE FROM auth_rate_limits');
    failMail=true;
    a=await start(); // No standalone worker or second API is running.
    const known=await request(a,'/customers/recover-token','POST',undefined,{email:'learner@example.test'});
    const unknown=await request(a,'/customers/recover-token','POST',undefined,{email:'unknown@example.test'});
    assert.equal(known.status,202);assert.deepEqual(known,unknown);
    async function waitJob(status, attempts) {
      for(let i=0;i<400;i++) {
        const [[job]]=await pool.query("SELECT * FROM recovery_email_jobs WHERE email='learner@example.test'");
        if(job?.status===status && job.attempts===attempts)return job;
        await pause(100);
      }
      assert.fail(`API worker did not reach ${status}/${attempts}`);
    }
    const failed=await waitJob('pending',1);
    assert.ok(Number(failed.available_at)>Date.now(), 'retry uses existing backoff');
    await stop(a.child);
    await pool.query('UPDATE recovery_email_jobs SET available_at=0 WHERE id=?',[failed.id]);
    const before=deliveries.length;failMail=false;
    a=await start();
    await waitJob('sent',2);
    assert.equal(deliveries.length,before+1);
    assert.equal(deliveries.at(-1).bookingToken,'CUST-ABCDEFGH');
    // A fresh HTTP request is picked up by the already-awake API.
    await pool.query('DELETE FROM recovery_email_jobs');
    await pool.query('DELETE FROM auth_rate_limits');
    assert.equal((await request(a,'/customers/recover-token','POST',undefined,{email:'learner@example.test'})).status,202);
    await waitJob('sent',1);
    assert.equal(deliveries.length,before+2);
    // Exercise the real 30-second retry delay while the API remains awake.
    await pool.query('DELETE FROM recovery_email_jobs');
    await pool.query('DELETE FROM auth_rate_limits');
    failMail=true;
    await request(a,'/customers/recover-token','POST',undefined,{email:'learner@example.test'});
    await waitJob('pending',1);
    failMail=false;
    await waitJob('sent',2);
    assert.equal(deliveries.length,before+3);
    const exited=once(a.child,'exit');a.child.kill('SIGTERM');
    const timeout=setTimeout(()=>a.child.kill('SIGKILL'),5000);
    const [code,signal]=await exited;clearTimeout(timeout);children.delete(a.child);
    assert.equal(code,0);assert.equal(signal,null);
  });

});
