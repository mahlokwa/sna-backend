import { randomUUID, createHash } from 'node:crypto';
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
import { schoolDate, normalizeName } from '../../utils/bookingRules.js';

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
  let holdMail=false, heldMail;
  const sink = createServer(async (req,res) => {
    let body=''; for await(const chunk of req) body+=chunk;
    const mail=JSON.parse(body);
    if(failMail) {res.writeHead(503);res.end();return;}
    deliveries.push(mail);
    if(holdMail) { heldMail=res; return; }
    res.writeHead(200);res.end('{}');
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
  async function command(file, overrides = {}) {
    const child=spawn(process.execPath,[file],{cwd:backend,env:{...env,...overrides}});
    let output='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);
    const [code]=await once(child,'exit');return {code,output};
  }
  async function start(overrides = {}) {
    const child=fork('server.js',[],{cwd:backend,env:{...env,MAINTENANCE_MODE:'false',MAINTENANCE_OPERATOR_KEY:'',...overrides},silent:true});children.add(child);
    let output='';child.stderr.on('data',d=>output+=d);child.stdout.on('data',d=>output+=d);
    const port=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('API startup timeout: '+output)),10000);
      child.once('message',m=>{clearTimeout(timer);resolve(m.port);});
      child.once('exit',()=>{clearTimeout(timer);reject(Error('API startup failed: '+output));});
    });
    return {child,port,logs:()=>output};
  }
  async function request(server,path,method='GET',token,body) {
    const response=await fetch(`http://127.0.0.1:${server.port}/api${path}`,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},...(body?{body:JSON.stringify(body)}:{})});
    return {status:response.status,body:response.status===204?null:await response.json()};
  }
  const schema=await readFile(new URL('../fixtures/sna-live-schema.sql',import.meta.url),'utf8');
  for(const sql of schema.split(';').filter(s=>s.trim())) await pool.query(sql);
  const password='Synthetic-test-password-123!';
  await pool.query("INSERT INTO staff (staffId,fullName,role,email,username,passwordHash) VALUES (1,'Synthetic Instructor','instructor','instructor@example.test','instructor',?),(2,'Synthetic Employer','employer','employer@example.test','employer',?)",[await bcrypt.hash(password,10),await bcrypt.hash(password,10)]);
  await pool.query("INSERT INTO customers (customerId,fullName,phoneNumber,email,package_type,packagePrice,drivingLessonsPrice,learnersFee,totalLessons,pricePerLesson,lessonsUsed,booking_token) VALUES (1,'Synthetic Learner','0123456789','learner@example.test','code8',3000,3000,0,20,150,1,'CUST-ABCDEFGH')");
  await pool.query("INSERT INTO payments (customerId,amountPaid,amountTowardLessons,paymentDate) VALUES (1,3000,3000,CURDATE())");
  await pool.query("INSERT INTO trucks (id,number_plate,instructor_id) VALUES (1,'SYNTHETIC-1',1)");
  await pool.query("INSERT INTO bookings (bookingId,customerId,lessonDate,startTime,endTime,status,truck_id,instructorId) VALUES (1,1,?,'07:00','07:30','confirmed',1,1)",[schoolDate(-1)]);

  await t.test('existing same-name records survive all four migrations applied twice',async()=>{
    await pool.query("INSERT INTO customers (phoneNumber,fullName,packagePrice,drivingLessonsPrice,learnersFee,totalLessons,pricePerLesson,booking_token) VALUES ('0000000000','  SYNTHETIC   LEARNER ',3000,3000,0,20,150,'CUST-BCDEFGHJ')");

    for(const file of Array(2).fill(['scripts/migrate-booking-updates.js','scripts/migrate-security.js','scripts/migrate-slot-availability.js','scripts/migrate-active-booking-slots.js']).flat()) {
      const result=await command(file);assert.equal(result.code,0,result.output);
    }
    const [[duplicates]]=await pool.query("SELECT COUNT(*) total FROM customers WHERE registration_name_key='synthetic learner'"); assert.equal(duplicates.total,2);
    const [[row]]=await pool.query('SELECT status FROM bookings WHERE bookingId=1');assert.equal(row.status,'accepted');
    const [engines]=await pool.query('SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=?',[database]);assert.ok(engines.every(row=>row.ENGINE==='InnoDB'));
    const [[version]]=await pool.query('SELECT VERSION() version');t.diagnostic(`Actual database: MySQL ${version.version}; synthetic schema only.`);
  });
  await t.test('upgrading the older unique-name migration preserves learners and permits matching names', async () => {
    const legacyName = `${database}_legacy`;
    await admin.query(`CREATE DATABASE \`${legacyName}\``);
    const legacy = await mysql.createConnection({socketPath:socket,user:'root',database:legacyName});
    try {
      for (const sql of schema.split(';').filter(s=>s.trim())) await legacy.query(sql);
      await legacy.query('ALTER TABLE customers ADD COLUMN registration_name_key VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL, ADD UNIQUE KEY unique_registration_name (registration_name_key)');
      await legacy.query("INSERT INTO customers (customerId,fullName,phoneNumber,registration_name_key,booking_token) VALUES (1,'Shared Name','0123456789','shared name','CUST-LEGACYAA')");
      for (let i=0;i<2;i++) {const result=await command('scripts/migrate-booking-updates.js',{DB_NAME:legacyName}); assert.equal(result.code,0,result.output);}
      await legacy.query("INSERT INTO customers (fullName,phoneNumber,registration_name_key,booking_token) VALUES ('Shared Name','0123456789','shared name','CUST-LEGACYBB')");
      const [rows]=await legacy.query('SELECT customerId,booking_token FROM customers ORDER BY customerId');
      assert.equal(rows.length,2);assert.equal(rows[0].customerId,1);assert.equal(rows[0].booking_token,'CUST-LEGACYAA');
    } finally { await legacy.end(); await admin.query(`DROP DATABASE \`${legacyName}\``); }
  });
  await t.test('registry initialization preserves 505 historical customers including 33 duplicate groups and 74 matching records', async () => {
    // Existing two fixtures form the first group. Add 8 triples, 24 pairs, 431 singles.
    const names=[];
    for(let group=0;group<32;group++) for(let member=0;member<(group<8?3:2);member++) {
      const base=`Historical Group ${group}`;
      names.push(member===0 ? base : `  ${base.toUpperCase().replaceAll(' ','   ')}  `);
    }
    for(let i=0;i<431;i++) names.push(`Historical Unique ${i}`);
    for(const [i,name] of names.entries()) await pool.query("INSERT INTO customers (fullName,registration_name_key,phoneNumber,booking_token) VALUES (?,?,'0000000000',?)",[name,normalizeName(name),`FIXTURE-${i}`]);
    const snapshot=async()=>Object.fromEntries(await Promise.all(['customers','payments','bookings'].map(async table=>[table,(await pool.query(`SELECT * FROM ${table} ORDER BY 1`))[0]])));
    const before=await snapshot(); assert.equal(before.customers.length,505);
    const [[duplicates]]=await pool.query('SELECT COUNT(*) groups_count,SUM(n) records_count FROM (SELECT COUNT(*) n FROM customers GROUP BY registration_name_key HAVING COUNT(*)>1) d');
    assert.equal(duplicates.groups_count,33);assert.equal(Number(duplicates.records_count),74);
    for(let i=0;i<2;i++){const result=await command('scripts/migrate-registration-name-registry.js');assert.equal(result.code,0,result.output);}
    assert.deepEqual(await snapshot(),before);
    assert.equal((await pool.query('SELECT COUNT(*) total FROM registration_name_registry'))[0][0].total,464);
    assert.equal((await pool.query("SHOW INDEX FROM customers WHERE Key_name='unique_registration_name'"))[0].length,0);
    const [keys]=await pool.query('SELECT normalized_name FROM registration_name_registry');
    assert.deepEqual(new Set(keys.map(r=>r.normalized_name)),new Set(before.customers.map(c=>normalizeName(c.fullName))));
  });
  await t.test('registry migration rejects inconsistent keys and incompatible schema without changing historical records', async () => {
    const name=`${database}_registry_guard`;
    await admin.query(`CREATE DATABASE \`${name}\``);
    const guard=await mysql.createConnection({socketPath:socket,user:'root',database:name});
    try {
      await guard.query('CREATE TABLE customers (fullName VARCHAR(100),registration_name_key VARCHAR(255))');
      await guard.query("INSERT INTO customers VALUES ('Historical Name','wrong key')");
      let result=await command('scripts/migrate-registration-name-registry.js',{DB_NAME:name});assert.notEqual(result.code,0);
      assert.equal((await guard.query("SHOW TABLES LIKE 'registration_name_registry'"))[0].length,0);
      assert.equal((await guard.query('SELECT registration_name_key FROM customers'))[0][0].registration_name_key,'wrong key');
      await guard.query("UPDATE customers SET registration_name_key='historical name'");
      await guard.query('CREATE TABLE registration_name_registry (normalized_name VARCHAR(255)) ENGINE=InnoDB');
      result=await command('scripts/migrate-registration-name-registry.js',{DB_NAME:name});assert.notEqual(result.code,0);
      assert.equal((await guard.query('SELECT COUNT(*) total FROM registration_name_registry'))[0][0].total,0);
      await guard.query('DROP TABLE registration_name_registry');
      await guard.query('CREATE TABLE registration_name_registry (normalized_name VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL PRIMARY KEY) ENGINE=InnoDB');
      await guard.query("INSERT INTO customers VALUES ('Second Name','second name')");
      await guard.query("CREATE TRIGGER fail_seed BEFORE INSERT ON registration_name_registry FOR EACH ROW BEGIN IF NEW.normalized_name='second name' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Synthetic seed failure'; END IF; END");
      result=await command('scripts/migrate-registration-name-registry.js',{DB_NAME:name});assert.notEqual(result.code,0);
      assert.equal((await guard.query('SELECT COUNT(*) total FROM registration_name_registry'))[0][0].total,0);
      assert.equal((await guard.query('SELECT COUNT(*) total FROM customers'))[0][0].total,2);
      await guard.query('DROP TRIGGER fail_seed');
      result=await command('scripts/migrate-registration-name-registry.js',{DB_NAME:name});assert.equal(result.code,0,result.output);
    } finally {await guard.end();await admin.query(`DROP DATABASE \`${name}\``);}
  });
  await t.test('database constraint preserves released history and rejects a second active booking', async () => {
    const insert = status => pool.query("INSERT INTO bookings (customerId,lessonDate,startTime,endTime,status,truck_id,instructorId) VALUES (1,'2035-01-01','15:00','15:30',?,1,1)", [status]);
    for (const status of ['cancelled','rejected','cancelled','rejected']) await insert(status);
    const [active] = await insert('booked');
    for (const status of ['booked','accepted','completed']) await assert.rejects(insert(status), { code: 'ER_DUP_ENTRY' });
    await pool.query("UPDATE bookings SET status='cancelled' WHERE bookingId=?", [active.insertId]);
    await insert('accepted');
    const [[row]] = await pool.query("SELECT COUNT(*) total, SUM(active_slot = 1) active FROM bookings WHERE lessonDate='2035-01-01'");
    assert.equal(row.total, 6); assert.equal(Number(row.active), 1);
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
  await t.test('a closed slot blocks new bookings; concurrent booking retries reserve only one lesson',async()=>{
    assert.equal((await request(a,'/staff/1/booking-availability','PUT',staffToken,{enabled:false,date:schoolDate(1),time:'08:00'})).status,200);
    const body={bookingDate:schoolDate(1),bookingTime:'08:00 AM',truckId:1};
    assert.equal((await request(b,'/bookings/create','POST',learnerToken,body)).status,409);
    await request(a,'/staff/1/booking-availability','PUT',staffToken,{enabled:true,date:schoolDate(1),time:'08:00'});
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
  await t.test('released slots can be rebooked without deleting history; competing learners cannot double-book', async () => {
    const learners = [];
    for (const suffix of ['AA', 'BB']) {
      const name = `Synthetic Rebooking ${suffix}`;
      const token = `CUST-REBOOK${suffix}`;
      const [insert] = await pool.query(`INSERT INTO customers
        (fullName, registration_name_key, phoneNumber, package_type, packagePrice, drivingLessonsPrice, learnersFee, totalLessons, pricePerLesson, lessonsUsed, booking_token)
        VALUES (?, ?, '0000000000', 'code8', 3000, 3000, 0, 20, 150, 0, ?)`, [name, name.toLowerCase(), token]);
      await pool.query('INSERT INTO registration_name_registry (normalized_name) VALUES (?)',[normalizeName(name)]);
      await pool.query('INSERT INTO payments (customerId, amountPaid, amountTowardLessons, paymentDate) VALUES (?, 3000, 3000, CURDATE())', [insert.insertId]);
      const login = await request(a, '/bookings/verify-token', 'POST', undefined, { token });
      assert.equal(login.status, 200);
      learners.push({ id: insert.insertId, token: login.body.token });
    }
    const body = { bookingDate: schoolDate(1), bookingTime: '01:00 PM', truckId: 1 };
    const history = new Map();
    for (const action of ['reject', 'cancel']) {
      const first = await request(a, '/bookings/create', 'POST', learners[0].token, body);
      assert.equal(first.status, 201);
      const id = first.body.bookingId;
      // Cover rejection of pending and cancellation of an accepted booking.
      if (action === 'cancel') assert.equal((await request(a, `/bookings/accept/${id}`, 'PUT', staffToken, {})).status, 200);
      const actor = action === 'reject' ? staffToken : learners[0].token;
      assert.equal((await request(a, `/bookings/${action}/${id}`, 'PUT', actor, {})).status, 200);
      history.set(id, action === 'reject' ? 'rejected' : 'cancelled');
      assert.equal((await request(b, `/bookings/${action}/${id}`, 'PUT', actor, {})).status, 409);
      const [[balance]] = await pool.query('SELECT lessonsUsed FROM customers WHERE customerId = ?', [learners[0].id]);
      assert.equal(balance.lessonsUsed, 0);
      const calendar = await request(a, `/bookings/day-availability?lessonDate=${body.bookingDate}`, 'GET', learners[0].token);
      assert.equal(calendar.body.slotAvailability['13:00'], true);
      assert.equal(calendar.body.customerHasBooking, false);
      const vehicles = await request(a, `/bookings/available-trucks?lessonDate=${body.bookingDate}&startTime=13:00`);
      assert.equal(Number(vehicles.body.find(row => row.truckId === 1).isAvailable), 1);
      // Same learner may rebook the exact date, vehicle and time using a NEW row.
      const again = await request(b, '/bookings/create', 'POST', learners[0].token, body);
      assert.equal(again.status, 201); assert.notEqual(again.body.bookingId, id);
      assert.equal((await request(a, '/bookings/create', 'POST', learners[1].token, body)).status, 409);
      assert.equal((await request(a, `/bookings/accept/${again.body.bookingId}`, 'PUT', staffToken, {})).status, 200);
      assert.equal((await request(b, '/bookings/create', 'POST', learners[1].token, body)).status, 409);
      assert.equal((await request(a, `/bookings/cancel/${again.body.bookingId}`, 'PUT', learners[0].token, {})).status, 200);
      history.set(again.body.bookingId, 'cancelled');
      // Both learners race for the released slot through independent API processes.
      const raced = await Promise.all(learners.map((learner, index) => request(index ? b : a, '/bookings/create', 'POST', learner.token, body)));
      assert.deepEqual(raced.map(row => row.status).sort(), [201, 409]);
      const winner = raced.findIndex(row => row.status === 201);
      const [active] = await pool.query("SELECT bookingId FROM bookings WHERE lessonDate = ? AND truck_id = 1 AND startTime = '13:00:00' AND status NOT IN ('rejected', 'cancelled')", [body.bookingDate]);
      assert.equal(active.length, 1);
      assert.equal(active[0].bookingId, raced[winner].body.bookingId);
      const [historical] = await pool.query('SELECT bookingId, status FROM bookings WHERE bookingId IN (?)', [[...history.keys()]]);
      assert.equal(historical.length, history.size);
      for (const row of historical) assert.equal(row.status, history.get(row.bookingId));
      assert.equal((await request(a, `/bookings/cancel/${raced[winner].body.bookingId}`, 'PUT', learners[winner].token, {})).status, 200);
      history.set(raced[winner].body.bookingId, 'cancelled');
      const [balances] = await pool.query('SELECT lessonsUsed FROM customers WHERE customerId IN (?)', [learners.map(l => l.id)]);
      assert.ok(balances.every(row => row.lessonsUsed === 0));
    }
    for (const learner of learners) {
      const result = await request(a, `/bookings/customer/${learner.id}`, 'GET', learner.token);
      assert.equal(result.status, 200);
      const [saved] = await pool.query('SELECT bookingId, status FROM bookings WHERE customerId = ?', [learner.id]);
      assert.equal(result.body.length, saved.length);
      for (const row of saved) assert.equal(result.body.find(b => b.bookingId === row.bookingId).status, history.get(row.bookingId));
    }
  });
  await t.test('slot settings persist, isolate instructor/date/time and enforce the seven-day window',async()=>{
    const setting={date:schoolDate(1),time:'11:00',enabled:false};
    const path='/staff/1/booking-availability';
    assert.equal((await request(a,path,'PUT',undefined,setting)).status,401);
    assert.equal((await request(a,path,'PUT',learnerToken,setting)).status,401);
    assert.equal((await request(a,path,'PUT',employerToken,setting)).status,403);
    assert.equal((await request(a,'/staff/2/booking-availability','PUT',staffToken,setting)).status,403);
    for(const offset of [0,8,-1]) assert.equal((await request(a,path,'PUT',staffToken,{...setting,date:schoolDate(offset)})).status,400);
    assert.equal((await request(a,path,'PUT',staffToken,{...setting,time:'11:15'})).status,400);
    assert.equal((await request(a,path,'PUT',staffToken,setting)).status,200);
    assert.equal((await request(a,path,'PUT',staffToken,{...setting,date:schoolDate(7)})).status,200);
    await stop(a.child);a=await start();
    const settings=await request(a,path+'?date='+schoolDate(1),'GET',staffToken);
    assert.equal(settings.body.dates.length,7);
    assert.equal(settings.body.slots.find(s=>s.time==='11:00').enabled,false);
    assert.equal(settings.body.slots.find(s=>s.time==='10:30').enabled,true);
    assert.equal(settings.body.slots.find(s=>s.time==='11:30').enabled,true);
    const next=await request(a,path+'?date='+schoolDate(2),'GET',staffToken);
    assert.equal(next.body.slots.find(s=>s.time==='11:00').enabled,true);
    assert.equal((await request(a,'/bookings/create','POST',learnerToken,{bookingDate:schoolDate(1),bookingTime:'11:00 AM',truckId:1})).status,409);
    assert.equal((await request(a,'/bookings/create','POST',learnerToken,{bookingDate:schoolDate(2),bookingTime:'11:00 AM',truckId:1})).status,400);
    const calendar=await request(a,'/bookings/day-availability?lessonDate='+schoolDate(1),'GET',learnerToken);
    assert.equal(calendar.body.slotAvailability['11:00'],false);
    assert.equal(calendar.body.slotAvailability['11:30'],true);
    const vehicles=await request(a,'/bookings/available-trucks?lessonDate='+schoolDate(1)+'&startTime=11:00');
    assert.equal(Number(vehicles.body[0].isAvailable),0);
    const booked=await request(a,'/bookings/create','POST',learnerToken,{bookingDate:schoolDate(1),bookingTime:'11:30 AM',truckId:1});assert.equal(booked.status,201);
    assert.equal((await request(a,path,'PUT',staffToken,{...setting,time:'11:30'})).status,200);
    const [[preserved]]=await pool.query('SELECT status FROM bookings WHERE bookingId=?',[booked.body.bookingId]);assert.equal(preserved.status,'booked');
    // Other instructor's same slot stays ON, and the shared calendar can offer that vehicle.
    const [insert]=await pool.query("INSERT INTO staff (fullName,role,email,username,passwordHash) VALUES ('Other Instructor','instructor','other@example.test','other',?)",[await bcrypt.hash(password,10)]);
    const otherToken=await login(a,'other');
    assert.equal((await request(a,`/staff/${insert.insertId}/booking-availability?date=${schoolDate(1)}`,'GET',otherToken)).body.slots.find(s=>s.time==='11:00').enabled,true);
    assert.equal((await request(a,path,'PUT',otherToken,setting)).status,403);
    const [truck]=await pool.query("INSERT INTO trucks (number_plate,instructor_id) VALUES ('SYNTHETIC-2',?)",[insert.insertId]);
    assert.equal((await request(a,'/bookings/day-availability?lessonDate='+schoolDate(1),'GET',learnerToken)).body.slotAvailability['11:00'],true);
    const [otherVehicles]=await pool.query('SELECT id FROM trucks WHERE id=?',[truck.insertId]);assert.equal(otherVehicles.length,1);
    await request(a,`/bookings/cancel/${booked.body.bookingId}`,'PUT',learnerToken,{});
  });
  await t.test('closing and booking concurrently serialize; a completed closure blocks subsequent requests',async()=>{
    const results=await Promise.all([
      request(a,'/staff/1/booking-availability','PUT',staffToken,{date:schoolDate(1),time:'12:00',enabled:false}),
      request(b,'/bookings/create','POST',learnerToken,{bookingDate:schoolDate(1),bookingTime:'12:00 PM',truckId:1})
    ]);
    assert.equal(results[0].status,200);assert.ok([201,409].includes(results[1].status));
    assert.equal((await request(a,'/bookings/create','POST',learnerToken,{bookingDate:schoolDate(1),bookingTime:'12:00 PM',truckId:1})).status,409);
    if(results[1].status===201) {
      const [[row]]=await pool.query('SELECT status FROM bookings WHERE bookingId=?',[results[1].body.bookingId]);assert.equal(row.status,'booked');
      await request(a,`/bookings/cancel/${results[1].body.bookingId}`,'PUT',learnerToken,{});
    }
  });
  await t.test('global availability overrides slots, persists across restart, preserves history and serializes with booking', async () => {
    const path='/staff/1/booking-enabled';
    for (const [token,expected] of [[undefined,401],[learnerToken,401],[employerToken,403]]) assert.equal((await request(a,path,'PUT',token,{enabled:false})).status,expected);
    assert.equal((await request(a,'/staff/2/booking-enabled','PUT',staffToken,{enabled:false})).status,403);
    assert.equal((await request(a,path,'PUT',staffToken,{enabled:'false'})).status,400);
    const [slots]=await pool.query('SELECT * FROM instructor_slot_availability WHERE instructor_id=1 ORDER BY lesson_date,start_time');
    const [history]=await pool.query('SELECT * FROM bookings ORDER BY bookingId');
    assert.equal((await request(a,path,'PUT',staffToken,{enabled:false})).status,200);
    await stop(a.child); a=await start();
    assert.equal((await request(a,'/staff/1/booking-availability','GET',staffToken)).body.bookingEnabled,false);
    assert.equal((await request(b,'/bookings/create','POST',learnerToken,{bookingDate:schoolDate(1),bookingTime:'01:00 PM',truckId:1})).status,409);
    assert.ok(!(await request(a,`/bookings/available-trucks?lessonDate=${schoolDate(1)}&startTime=13:00`)).body.some(v=>v.truckId===1));
    assert.deepEqual((await pool.query('SELECT * FROM bookings ORDER BY bookingId'))[0],history);
    assert.equal((await request(a,path,'PUT',staffToken,{enabled:true})).status,200);
    assert.deepEqual((await pool.query('SELECT * FROM instructor_slot_availability WHERE instructor_id=1 ORDER BY lesson_date,start_time'))[0],slots);
    assert.equal((await request(a,'/bookings/create','POST',learnerToken,{bookingDate:schoolDate(1),bookingTime:'11:00 AM',truckId:1})).status,409);
    const booked=await request(a,'/bookings/create','POST',learnerToken,{bookingDate:schoolDate(1),bookingTime:'01:00 PM',truckId:1}); assert.equal(booked.status,201);
    await request(a,path,'PUT',staffToken,{enabled:false});
    assert.equal((await pool.query('SELECT status FROM bookings WHERE bookingId=?',[booked.body.bookingId]))[0][0].status,'booked');
    assert.equal((await request(a,`/bookings/cancel/${booked.body.bookingId}`,'PUT',learnerToken,{})).status,200);
    await request(a,path,'PUT',staffToken,{enabled:true});
    const results=await Promise.all([request(a,path,'PUT',staffToken,{enabled:false}),request(b,'/bookings/create','POST',learnerToken,{bookingDate:schoolDate(1),bookingTime:'01:30 PM',truckId:1})]);
    assert.equal(results[0].status,200);assert.ok([201,409].includes(results[1].status));
    assert.equal((await request(b,'/bookings/create','POST',learnerToken,{bookingDate:schoolDate(1),bookingTime:'02:00 PM',truckId:1})).status,409);
    if(results[1].status===201) await request(a,`/bookings/cancel/${results[1].body.bookingId}`,'PUT',learnerToken,{});
    await request(a,path,'PUT',staffToken,{enabled:true});
  });
  await t.test('Today Upcoming Past Archive partition dates and retain every status',async()=>{
    const today=schoolDate(), month=today.slice(0,7)+'-01';
    const archiveDate=new Date(Date.parse(month+'T12:00:00Z')-86400000).toISOString().slice(0,10);
    const fixtures=[[today,'booked','today'],[schoolDate(2),'accepted','upcoming'],[archiveDate,'rejected','archive']];
    if(today!==month)fixtures.push([schoolDate(-1),'cancelled','past']);
    const ids=[];
    for(const [date,status,view] of fixtures){
      const [row]=await pool.query("INSERT INTO bookings (customerId,lessonDate,startTime,endTime,status,truck_id,instructorId) VALUES (1,?,'16:00','16:30',?,1,1)",[date,status]);ids.push([row.insertId,status,view]);
    }
    for(const view of ['today','upcoming','past','archive']){
      const result=await request(a,'/bookings/instructor/1?view='+view,'GET',staffToken);assert.equal(result.status,200);
      for(const [id,status,expected] of ids){const row=result.body.find(b=>b.bookingId===id);assert.equal(Boolean(row),expected===view);if(row)assert.equal(row.status,status);}
    }
    assert.equal((await request(a,'/bookings/instructor/2?view=archive','GET',staffToken)).status,403);
    assert.equal((await request(a,'/bookings/instructor/1?view=invalid','GET',staffToken)).status,400);
    const [rows]=await pool.query('SELECT bookingId FROM bookings WHERE bookingId IN (?)',[ids.map(x=>x[0])]);assert.equal(rows.length,ids.length);
  });
  await t.test('registration retries are atomic, survive lost responses/restarts, reject changed details and duplicate normalized names',async()=>{
    const body={requestId:randomUUID(),fullName:'Synthetic Retry Learner',phoneNumber:'0123456789',email:'shared@example.test',package_type:'code8',paymentStatus:'paid',packagePrice:2000};
    const results=await Promise.all([request(a,'/customers/','POST',employerToken,body),request(b,'/customers/','POST',employerToken,body)]);
    assert.deepEqual(results.map(r=>r.status),[201,201]); assert.deepEqual(results[0].body,results[1].body);
    // Discard the response as a client would after a lost connection, then restart.
    const lost={...body,fullName:'Synthetic Lost Response Learner',requestId:randomUUID()};
    const dropResponse = createServer(async (req, res) => {
      for await (const chunk of req) { /* consume the synthetic request */ }
      await request(a,'/customers/','POST',employerToken,lost);
      res.destroy(); // Commit succeeded, but the browser receives a network error.
    });
    dropResponse.listen(0,'127.0.0.1'); await once(dropResponse,'listening');
    try { await assert.rejects(fetch(`http://127.0.0.1:${dropResponse.address().port}`, { method:'POST', body:'synthetic' })); }
    finally { await new Promise(resolve=>dropResponse.close(resolve)); }
    await stop(a.child); a=await start();
    const recovered=await request(a,'/customers/','POST',employerToken,lost); assert.equal(recovered.status,201);
    const [[stored]]=await pool.query('SELECT customer_id FROM registration_requests WHERE request_id=?',[lost.requestId]);
    assert.equal(recovered.body.customerId,stored.customer_id);
    assert.equal((await request(b,'/customers/','POST',employerToken,{...body,phoneNumber:'0999999999'})).status,409);
    assert.equal((await request(b,'/customers/','POST',staffToken,body)).status,409);
    const separate=await request(b,'/customers/','POST',employerToken,{...body,requestId:randomUUID()});
    assert.equal(separate.status,409); assert.match(separate.body.message,/token recovery/); assert.equal(separate.body.bookingToken,undefined);
    const [rows]=await pool.query("SELECT c.customerId,c.packagePrice,c.pricePerLesson,COUNT(p.paymentId) payments FROM customers c LEFT JOIN payments p ON p.customerId=c.customerId WHERE c.registration_name_key='synthetic retry learner' GROUP BY c.customerId");
    assert.equal(rows.length,1); for(const row of rows) {assert.equal(row.payments,1);assert.equal(Number(row.packagePrice),2000);assert.equal(Number(row.pricePerLesson),100);}
    const review=await request(a,'/customers/all','GET',employerToken); assert.equal(review.status,200);
    assert.equal(Number(review.body.find(row=>row.customerId===results[0].body.customerId).matchingNameReview),0);
    assert.equal((await request(a,'/customers/all')).status,401);
    assert.equal((await request(a,'/customers/all','GET',learnerToken)).status,401);
    assert.equal((await request(a,'/customers/all','GET',staffToken)).status,403);
    const profile=await request(a,'/customers/1','GET',learnerToken);assert.equal(profile.body.matchingNameReview,undefined);
  });
  await t.test('historical names including normalized variants reject without exposing or changing any historical records', async () => {
    await pool.query('DELETE FROM auth_rate_limits');
    const tables=['customers','payments','bookings'];
    const before=await Promise.all(tables.map(async table=>(await pool.query(`SELECT * FROM ${table} ORDER BY 1`))[0]));
    for(const fullName of ['Synthetic Learner','  SYNTHETIC   LEARNER ','Historical Group 0','Ｈｉｓｔｏｒｉｃａｌ Ｇｒｏｕｐ ０','Historical Unique 430']) {
      const result=await request(a,'/customers','POST',employerToken,{requestId:randomUUID(),fullName,phoneNumber:'0000000000',package_type:'code8',paymentStatus:'paid'});
      assert.equal(result.status,409);assert.deepEqual(Object.keys(result.body),['message']);assert.match(result.body.message,/token recovery/);
    }
    assert.deepEqual(await Promise.all(tables.map(async table=>(await pool.query(`SELECT * FROM ${table} ORDER BY 1`))[0])),before);
  });
  await t.test('different request IDs racing across instances create exactly one normalized learner and payment', async () => {
    // Reset only synthetic rate-limit counters so this concurrency assertion reaches registration.
    await pool.query('DELETE FROM auth_rate_limits');
    const base={phoneNumber:'0123456789',package_type:'code8',paymentStatus:'paid'};
    const results=await Promise.all(['Concurrent Learner','  CONCURRENT   LEARNER  '].map((fullName,i)=>request(i?a:b,'/customers','POST',employerToken,{...base,fullName,requestId:randomUUID()})));
    assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
    const [[counts]]=await pool.query("SELECT COUNT(DISTINCT c.customerId) learners, COUNT(p.paymentId) payments FROM customers c LEFT JOIN payments p ON p.customerId=c.customerId WHERE registration_name_key='concurrent learner'");
    assert.equal(counts.learners,1); assert.equal(counts.payments,1);
    for (const fullName of ['Concurrent Learner','concurrent learner',' Concurrent  Learner ']) {
      const result=await request(a,'/customers','POST',undefined,{...base,paymentStatus:'owing',fullName,requestId:randomUUID()});
      assert.equal(result.status,409); assert.match(result.body.message,/token recovery/);
      assert.deepEqual(Object.keys(result.body),['message']);
    }
  });
  await t.test('registration fails closed without its registry and archived names remain reserved', async () => {
    const body={requestId:randomUUID(),fullName:'Unmigrated Registration',phoneNumber:'0123456789',package_type:'code8'};
    await pool.query('DELETE FROM auth_rate_limits');
    await pool.query('RENAME TABLE registration_name_registry TO registry_temporarily_missing');
    try {
      assert.equal((await fetch(`http://127.0.0.1:${a.port}/health/ready`)).status,503);
      assert.equal((await request(a,'/customers','POST',undefined,body)).status,503);
      assert.equal((await pool.query('SELECT COUNT(*) total FROM registration_requests WHERE request_id=?',[body.requestId]))[0][0].total,0);
    } finally { await pool.query('RENAME TABLE registry_temporarily_missing TO registration_name_registry'); }
    await pool.query("UPDATE customers SET archived=1 WHERE registration_name_key='concurrent learner'");
    const duplicate=await request(a,'/customers','POST',undefined,{...body,requestId:randomUUID(),fullName:'CONCURRENT LEARNER'});
    assert.equal(duplicate.status,409);assert.deepEqual(Object.keys(duplicate.body),['message']);
  });
  await t.test('incomplete registry coverage fails readiness and registration; additive rerun repairs only the registry', async () => {
    const [[before]]=await pool.query("SELECT COUNT(*) total FROM customers WHERE registration_name_key='historical group 0'");
    await pool.query("DELETE FROM registration_name_registry WHERE normalized_name='historical group 0'");
    assert.equal((await fetch(`http://127.0.0.1:${a.port}/health/ready`)).status,503);
    const result=await request(a,'/customers','POST',undefined,{requestId:randomUUID(),fullName:'Historical Group 0',phoneNumber:'0000000000',package_type:'code8'});
    assert.equal(result.status,503);
    const seeded=await command('scripts/migrate-registration-name-registry.js');assert.equal(seeded.code,0,seeded.output);
    assert.equal((await fetch(`http://127.0.0.1:${a.port}/health/ready`)).status,200);
    assert.equal((await pool.query("SELECT COUNT(*) total FROM customers WHERE registration_name_key='historical group 0'"))[0][0].total,before.total);
  });
  await t.test('owner archive and deletion preserve reservations permanently and migration never frees deleted names', async () => {
    await pool.query('DELETE FROM auth_rate_limits');
    const body={requestId:randomUUID(),fullName:'Synthetic Deletion Policy',phoneNumber:'0000000000',package_type:'code8'};
    const created=await request(a,'/customers','POST',employerToken,body);assert.equal(created.status,201);
    assert.equal((await request(a,`/customers/archive/${created.body.customerId}`,'PUT',employerToken,{})).status,200);
    assert.equal((await request(b,'/customers','POST',undefined,{...body,requestId:randomUUID()})).status,409);
    assert.equal((await request(a,`/customers/delete/${created.body.customerId}`,'DELETE',employerToken)).status,200);
    assert.equal((await pool.query('SELECT COUNT(*) total FROM customers WHERE customerId=?',[created.body.customerId]))[0][0].total,0);
    assert.equal((await pool.query('SELECT COUNT(*) total FROM registration_name_registry WHERE normalized_name=?',[normalizeName(body.fullName)]))[0][0].total,1);
    const seeded=await command('scripts/migrate-registration-name-registry.js');assert.equal(seeded.code,0,seeded.output);
    assert.equal((await request(b,'/customers','POST',undefined,{...body,requestId:randomUUID()})).status,409);
    const replay=await request(b,'/customers','POST',employerToken,body);assert.equal(replay.status,201);assert.deepEqual(replay.body,created.body);
    assert.equal((await pool.query('SELECT COUNT(*) total FROM customers WHERE customerId=?',[created.body.customerId]))[0][0].total,0);
  });
  await t.test('failed customer creation rolls back name reservation and request receipt', async () => {
    const body={requestId:randomUUID(),fullName:'Synthetic Customer Failure',phoneNumber:'0000000000',package_type:'code8'};
    await pool.query("CREATE TRIGGER fail_customer BEFORE INSERT ON customers FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Synthetic customer failure'");
    try{assert.equal((await request(a,'/customers','POST',employerToken,body)).status,500);}
    finally{await pool.query('DROP TRIGGER fail_customer');}
    assert.equal((await pool.query('SELECT COUNT(*) total FROM registration_name_registry WHERE normalized_name=?',[normalizeName(body.fullName)]))[0][0].total,0);
    assert.equal((await pool.query('SELECT COUNT(*) total FROM registration_requests WHERE request_id=?',[body.requestId]))[0][0].total,0);
    assert.equal((await request(b,'/customers','POST',employerToken,{...body,requestId:randomUUID()})).status,201);
  });
  await t.test('a failed payment rolls back the registration request and learner together',async()=>{
    const body={requestId:randomUUID(),fullName:'Synthetic Rollback',phoneNumber:'0123456789',package_type:'code8',paymentStatus:'paid'};
    await pool.query("CREATE TRIGGER synthetic_payment_failure BEFORE INSERT ON payments FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Synthetic failure'");
    try {assert.equal((await request(a,'/customers/','POST',employerToken,body)).status,500);}
    finally {await pool.query('DROP TRIGGER synthetic_payment_failure');}
    const [[saved]]=await pool.query('SELECT COUNT(*) total FROM registration_requests WHERE request_id=?',[body.requestId]);assert.equal(saved.total,0);
    const [[learners]]=await pool.query("SELECT COUNT(*) total FROM customers WHERE fullName='Synthetic Rollback'");assert.equal(learners.total,0);
    assert.equal((await pool.query('SELECT COUNT(*) total FROM registration_name_registry WHERE normalized_name=?',[normalizeName(body.fullName)]))[0][0].total,0);
    assert.equal((await request(b,'/customers/','POST',employerToken,{...body,requestId:randomUUID()})).status,201);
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
    assert.equal(deliveries.filter(m=>m.toEmail==='learner@example.test').length,1);const delivered=deliveries.find(m=>m.toEmail==='learner@example.test');assert.equal(delivered.bookingToken,'CUST-ABCDEFGH');assert.ok(delivered.idempotencyKey);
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

  await t.test('merged release stays closed with worker disabled; operator still needs authentication', async()=>{
    const key='cd'.repeat(32);
    const closed=await start({MAINTENANCE_MODE:'true',MAINTENANCE_OPERATOR_KEY:key});
    try {
      assert.deepEqual(await (await fetch(`http://127.0.0.1:${closed.port}/healthz`)).json(),{ok:true,maintenance:true});
      for(const [path,method] of [['/customers','POST'],['/payments/record','POST'],['/bookings/create','POST'],['/staff/login','POST'],['/customers/recover-token','POST'],['/staff/1/booking-availability','PUT']]) {
        assert.equal((await request(closed,path,method,undefined,{})).status,503);
      }
      const me=headers=>fetch(`http://127.0.0.1:${closed.port}/api/staff/me`,{headers});
      assert.equal((await me({'X-SNA-Maintenance-Key':key})).status,401);
      assert.equal((await me({'X-SNA-Maintenance-Key':key,Authorization:`Bearer ${employerToken}`})).status,200);
      await pool.query('DELETE FROM recovery_email_jobs');
      await createRecoveryQueue(pool).enqueue('learner@example.test');
      const before=deliveries.length;
      await pause(1200);
      assert.equal(deliveries.length,before);
      const [[job]]=await pool.query('SELECT status,attempts FROM recovery_email_jobs LIMIT 1');
      assert.equal(job.status,'pending');assert.equal(job.attempts,0);
      const standalone=spawn(process.execPath,['workers/recovery-email.js'],{cwd:backend,env:{...env,MAINTENANCE_MODE:'true'},stdio:'ignore'});children.add(standalone);const standaloneExit=once(standalone,'exit');
      await pause(1200);assert.equal(deliveries.length,before);
      if(standalone.exitCode===null) standalone.kill('SIGTERM');assert.equal((await standaloneExit)[0],0);children.delete(standalone);
    } finally {await stop(closed.child);await pool.query('DELETE FROM recovery_email_jobs');}
  });

  await t.test('merged release drains a locked payment while refusing new requests', async()=>{
    const running=await start();
    const lock=await pool.getConnection();
    try {
      await lock.query('LOCK TABLES payments WRITE');
      const pending=request(running,'/payments/record','POST',employerToken,{customerId:1,packageDescription:'Synthetic drain',amountPaid:100,amountTowardLessons:100,recordedBy:'Synthetic Employer'});
      let blocked=false;
      for(let i=0;i<100;i++) {
        const [rows]=await pool.query('SHOW PROCESSLIST');
        if(rows.some(row=>/INSERT INTO payments/i.test(row.Info||''))) {blocked=true;break;}
        await pause(20);
      }
      assert.equal(blocked,true,'actual payment SQL must be in flight');
      const exited=once(running.child,'exit');running.child.kill('SIGTERM');
      for(let i=0;i<100&&!running.logs().includes('Maintenance drain started');i++) await pause(10);
      assert.equal((await request(running,'/customers','POST',employerToken,{})).status,503);
      assert.equal(running.child.exitCode,null);
      await lock.query('UNLOCK TABLES');
      assert.equal((await pending).status,201);
      assert.equal((await exited)[0],0);
      assert.match(running.logs(),/Maintenance drain complete; database pool closed/);
      children.delete(running.child);
    } finally {await lock.query('UNLOCK TABLES');lock.release();await stop(running.child);}
  });

  await t.test('merged release finishes active email, leaves next job queued, and exits cleanly', async()=>{
    await pool.query('DELETE FROM recovery_email_jobs');
    const queue=createRecoveryQueue(pool);
    await queue.enqueue('learner@example.test');
    holdMail=true;heldMail=undefined;
    const running=await start();
    try {
      for(let i=0;i<200&&!heldMail;i++) await pause(20);
      assert.ok(heldMail);
      const exited=once(running.child,'exit');running.child.kill('SIGTERM');
      for(let i=0;i<100&&!running.logs().includes('Maintenance drain started');i++) await pause(10);
      await queue.enqueue('learner@example.test');
      assert.equal(running.child.exitCode,null);
      assert.equal((await request(running,'/customers/recover-token','POST',undefined,{email:'learner@example.test'})).status,503);
      heldMail.writeHead(200);heldMail.end('{}');holdMail=false;
      assert.equal((await exited)[0],0);children.delete(running.child);
      assert.match(running.logs(),/Maintenance drain complete; database pool closed/);
      const [jobs]=await pool.query('SELECT status FROM recovery_email_jobs ORDER BY id');
      assert.deepEqual(jobs.map(job=>job.status),['sent','pending']);
    } finally {holdMail=false;heldMail?.end();await stop(running.child);}
  });

});
