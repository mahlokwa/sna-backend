import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import http from 'node:http';
import mysql from 'mysql2/promise';

async function until(fn, label) {
  for (let i = 0; i < 200; i++) {
    const value = await fn();
    if (value) return value;
    await delay(25);
  }
  throw Error(`Timed out: ${label}`);
}

test('live-schema maintenance integration on isolated MySQL 9.7.4', { timeout: 90000 }, async t => {
  const binary = process.env.SNA_TEST_MYSQLD;
  assert.ok(binary, 'Set SNA_TEST_MYSQLD to a local MySQL 9.7.4 mysqld binary');
  const dir = await mkdtemp(join(tmpdir(), 'sna-maintenance-'));
  const data = join(dir, 'data');
  const socketPath = join(dir, 'mysql.sock');
  await mkdir(data);
  execFileSync(binary, ['--no-defaults', '--initialize-insecure', `--datadir=${data}`], { stdio: 'pipe' });
  const database = spawn(binary, ['--no-defaults', `--datadir=${data}`, `--socket=${socketPath}`, '--skip-networking', '--mysqlx=OFF', '--event-scheduler=OFF', `--log-error=${join(dir, 'mysql.log')}`], { stdio: 'ignore' });
  const databaseExit = new Promise(resolve => database.once('exit', resolve));
  let db;
  let app;
  const children = [];
  let heldMail;
  let mailCount = 0;
  const sink = http.createServer((req, res) => { mailCount++; req.resume(); heldMail = res; });
  await new Promise(resolve => sink.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    if (heldMail && !heldMail.writableEnded) heldMail.end('{"id":"synthetic"}');
    for (const child of children) if (child.process.exitCode === null) child.process.kill('SIGKILL');
    if (db) await db.end();
    database.kill('SIGTERM');
    await databaseExit;
    await new Promise(resolve => sink.close(resolve));
  });
  db = await until(async () => { try { return await mysql.createConnection({ socketPath, user: 'root', multipleStatements: true }); } catch { return null; } }, 'isolated MySQL startup');
  assert.equal((await db.query('SELECT VERSION() AS v'))[0][0].v, '9.7.4');
  await db.query('CREATE DATABASE sna_maintenance_test; USE sna_maintenance_test');
  await db.query(await readFile(new URL('./fixtures/sna-live-schema.sql', import.meta.url), 'utf8'));
  await db.query("INSERT INTO staff (staffId,fullName,username,passwordHash,role) VALUES (1,'Synthetic Instructor','synthetic','unused','instructor'); INSERT INTO trucks (id,number_plate,instructor_id) VALUES (1,'FAKE-TEST',1); INSERT INTO customers (customerId,fullName,phoneNumber,booking_token) VALUES (1,'Synthetic Learner','0000000000','FAKE-TOKEN'); INSERT INTO payments (customerId,amountPaid,amountTowardLessons,paymentDate) VALUES (1,3000,3000,CURDATE())");
  const schema = async () => {
    const [tables] = await db.query('SHOW TABLES');
    return Promise.all(tables.map(async row => {
      const name = Object.values(row)[0];
      const [[ddl]] = await db.query(`SHOW CREATE TABLE \`${name}\``);
      return ddl['Create Table'].replace(/AUTO_INCREMENT=\d+/g, 'AUTO_INCREMENT=N');
    }));
  };
  const originalSchema = await schema();
  async function start(mode) {
    const probe = http.createServer();
    await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
    const port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    const env = { PATH: process.env.PATH, HOME: dir, NODE_ENV: 'test', PORT: String(port), DB_SOCKET: socketPath, DB_HOST: '127.0.0.1', DB_USER: 'root', DB_PASSWORD: '', DB_NAME: 'sna_maintenance_test', RESEND_API_KEY: 're_synthetic_not_real', DOTENV_CONFIG_PATH: join(dir, 'absent.env'), SNA_TEST_MAIL_SINK: `http://127.0.0.1:${sink.address().port}` };
    if (mode !== undefined) env.MAINTENANCE_MODE = mode;
    const processChild = spawn(process.execPath, ['--import', './tests/mail-sink-preload.js', 'server.js'], { cwd: resolve('.'), env, stdio: ['ignore', 'pipe', 'pipe'] });
    const state = { process: processChild, logs: '', url: `http://127.0.0.1:${port}` };
    state.exit = new Promise(resolve => processChild.once('exit', (code, signal) => resolve({ code, signal })));
    processChild.stdout.on('data', data => { state.logs += data; });
    processChild.stderr.on('data', data => { state.logs += data; });
    children.push(state);
    await until(async () => { try { return (await fetch(state.url + '/healthz')).ok; } catch { return false; } }, 'API startup');
    return state;
  }
  const request = (state, path, body, method = 'POST') => fetch(state.url + path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  async function stop(state) {
    state.process.kill('SIGTERM');
    const exit = await state.exit;
    assert.equal(exit.code, 0);
    assert.match(state.logs, /Maintenance drain complete; database pool closed/);
  }
  const registration = { fullName: 'Synthetic Registration', phoneNumber: '0000000000', email: null, address: '', package_type: 'Code 8', packagePrice: 3000, drivingLessonsPrice: 3000, learnersFee: 0, totalLessons: 20, pricePerLesson: 150, emergency_contact_name: '', emergency_contact_phone: '', paymentStatus: 'paid' };
  const payment = { customerId: 1, packageDescription: 'Synthetic', amountPaid: 100, amountTowardLessons: 100, recordedBy: 'Synthetic' };

  await t.test('default mode preserves registration, payments, booking and cancellation on unchanged schema', async () => {
    app = await start();
    assert.equal((await (await fetch(app.url + '/healthz')).json()).maintenance, false);
    assert.equal((await request(app, '/api/customers', registration)).status, 201);
    assert.equal((await request(app, '/api/payments/record', payment)).status, 201);
    const booking = await request(app, '/api/bookings/create', { customerId: 1, bookingDate: '2030-01-02', bookingTime: '09:00 AM', truckId: 1 });
    assert.equal(booking.status, 201);
    const { bookingId } = await booking.json();
    assert.equal((await request(app, `/api/bookings/cancel/${bookingId}`, { customerId: 1 }, 'PUT')).status, 200);
    await stop(app);
    assert.equal((await db.query('SELECT lessonsUsed FROM customers WHERE customerId=1'))[0][0].lessonsUsed, 0);
  });

  await t.test('maintenance startup blocks all route families and leaves rows unchanged', async () => {
    const counts = async () => (await db.query('SELECT (SELECT COUNT(*) FROM customers) c,(SELECT COUNT(*) FROM payments) p,(SELECT COUNT(*) FROM bookings) b,(SELECT COUNT(*) FROM staff) s'))[0];
    const before = await counts();
    app = await start('true');
    for (const [path, method] of [['/api/customers','POST'],['/api/payments/record','POST'],['/api/bookings/create','POST'],['/api/staff/register','POST'],['/api/bookings/cancel/1','PUT'],['/api/customers/delete/1','DELETE'],['/api/customers','GET']]) {
      const response = await request(app, path, method === 'GET' ? undefined : registration, method);
      assert.equal(response.status, 503);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('access-control-allow-origin'), '*');
    }
    assert.deepEqual(await counts(), before);
    assert.equal(mailCount, 0);
    await stop(app);
  });

  await t.test('SIGTERM blocks new writes while a genuinely locked payment completes', async () => {
    app = await start('false');
    await db.query('LOCK TABLES payments WRITE');
    const pending = request(app, '/api/payments/record', payment);
    await until(async () => (await db.query('SHOW PROCESSLIST'))[0].some(row => /INSERT INTO payments/.test(row.Info || '')), 'blocked payment');
    app.process.kill('SIGTERM');
    await until(() => app.logs.includes('Maintenance drain started'), 'drain started');
    assert.equal((await request(app, '/api/customers', registration)).status, 503);
    assert.equal(app.process.exitCode, null);
    await db.query('UNLOCK TABLES');
    assert.equal((await pending).status, 201);
    assert.equal((await app.exit).code, 0);
    assert.match(app.logs, /Maintenance drain complete/);
  });

  await t.test('detached full-payment insert finishes even after registration responds', async () => {
    app = await start();
    await db.query('START TRANSACTION');
    await db.query('SELECT paymentId FROM payments WHERE customerId >= 2 FOR UPDATE');
    const response = await request(app, '/api/customers', registration);
    assert.equal(response.status, 201);
    const { customerId } = await response.json();
    app.process.kill('SIGTERM');
    await until(() => app.logs.includes('Maintenance drain started'), 'detached drain');
    assert.equal(app.process.exitCode, null);
    await db.query('COMMIT');
    assert.equal((await app.exit).code, 0);
    assert.equal((await db.query('SELECT COUNT(*) AS n FROM payments WHERE customerId=?', [customerId]))[0][0].n, 1);
  });

  await t.test('detached email finishes through local sink; no new mail is admitted during drain', async () => {
    app = await start();
    assert.equal((await request(app, '/api/customers', { ...registration, email: 'synthetic@example.invalid' })).status, 201);
    await until(() => heldMail, 'local email received');
    app.process.kill('SIGTERM');
    await until(() => app.logs.includes('Maintenance drain started'), 'mail drain');
    assert.equal(app.process.exitCode, null);
    assert.equal((await request(app, '/api/customers', registration)).status, 503);
    heldMail.setHeader('Content-Type', 'application/json');
    heldMail.end('{"id":"synthetic"}');
    assert.equal((await app.exit).code, 0);
    assert.equal(mailCount, 1);
  });

  await t.test('restart with false reopens API; table definitions remain unchanged', async () => {
    app = await start('false');
    assert.equal((await request(app, '/api/payments/record', payment)).status, 201);
    await stop(app);
    assert.deepEqual(await schema(), originalSchema);
  });
});
