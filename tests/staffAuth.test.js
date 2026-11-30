import { schoolDate } from '../utils/bookingRules.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createStaffAuth } from '../auth/staffAuth.js';
import { createStaffRouter } from '../routes/staff.js';
import { createBookingsRouter } from '../routes/bookings.js';
import { createCustomersRouter } from '../routes/customers.js';
import { applyBookingTransition } from '../services/bookingTransition.js';

test('staff authentication, roles and ownership through actual API routes', async t => {
  let time = 1000;
  const people = new Map([
    [1, { staffId: 1, role: 'instructor', is_active: 1 }],
    [2, { staffId: 2, role: 'instructor', is_active: 1 }],
    [3, { staffId: 3, role: 'employer', is_active: 1 }],
  ]);
  const auth = createStaffAuth({ findStaff: async id => people.get(id), now: () => time });
  let writes = 0;
  let booking = { bookingId: 10, instructorId: 2, customerId: 8, status: 'booked' };
  const db = {
    query(sql, args, callback) { callback(null, [{ ...people.get(1), passwordHash: 'hashed', fullName: 'Test Instructor' }]); },
    promise: () => ({ getConnection: async () => ({ beginTransaction: async()=>{}, commit: async()=>{}, rollback: async()=>{}, release: ()=>{}, query: async()=> { writes++; return [{affectedRows:1}]; } }), query: async sql => {
      if (sql.startsWith('UPDATE')) { writes++; return [{ affectedRows: 1 }]; }
      return [[{ booking_enabled: 1 }]];
    } }),
  };
  const connection = { query: async (sql, args) => {
    if (sql.startsWith('SELECT')) return [[{ ...booking }]];
    writes++;
    if (sql.startsWith('UPDATE bookings')) booking.status = args[0];
    return [{ affectedRows: 1 }];
  } };
  const app = express();
  app.use(express.json());
  app.use('/api/staff', createStaffRouter({ db, auth, bcrypt: { compare: async password => password === 'valid-password' } }));
  app.use('/api/bookings', createBookingsRouter({ auth, changeBooking: (id, status, actor) => applyBookingTransition(connection, id, status, actor) }));
  app.use('/api/customers', createCustomersRouter());
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (path, method = 'GET', token, body) => fetch(base + path, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const instructor = auth.issue(1), owner = auth.issue(2), employer = auth.issue(3);
  const protectedRoutes = [
    ['/api/staff/all','GET'], ['/api/staff/register','POST'], ['/api/staff/update-role/2','PUT'], ['/api/staff/delete/2','DELETE'],
    ['/api/staff/2/booking-availability','GET'], ['/api/staff/2/booking-availability','PUT'],
    ['/api/bookings/accept/10','PUT'], ['/api/bookings/reject/10','PUT'], ['/api/bookings/instructor-cancel/10','PUT'],
    ['/api/bookings/update-status/10','PUT'], ['/api/bookings/all','GET'], ['/api/bookings/instructors','GET'],
    ['/api/bookings/available?instructorId=2','GET'], ['/api/bookings/instructor/2','GET'], ['/api/bookings/instructor-payments/2','GET'],
  ];
  for (const [path, method] of protectedRoutes) await t.test(`unauthenticated ${method} ${path}`, async () => {
    assert.equal((await request(path, method, undefined, method === 'GET' ? undefined : {})).status, 401);
  });
  await t.test('invalid passwords and inactive staff cannot log in; valid login issues a usable session', async () => {
    assert.equal((await request('/api/staff/login','POST',undefined,{ username:'test', password:'wrong' })).status,401);
    people.get(1).is_active = 0;
    assert.equal((await request('/api/staff/login','POST',undefined,{ username:'test', password:'valid-password' })).status,401);
    people.get(1).is_active = 1;
    const login = await request('/api/staff/login','POST',undefined,{ username:'test', password:'valid-password' });
    assert.equal(login.status,200);
    assert.equal((await request('/api/staff/me','GET',(await login.json()).token)).status,200);
  });
  await t.test('instructor cannot use employer administration or status override', async () => {
    for (const [path, method] of protectedRoutes.slice(0,4).concat([['/api/bookings/update-status/10','PUT']])) {
      assert.equal((await request(path,method,instructor, method === 'GET' ? undefined : { role:'employer', status:'accepted' })).status,403);
    }
  });
  await t.test('employer cannot use instructor decision or personal availability endpoints', async () => {
    for (const path of ['/api/staff/2/booking-availability','/api/bookings/accept/10','/api/bookings/reject/10']) {
      assert.equal((await request(path,'PUT',employer,{ enabled:false, instructorId:2 })).status,403);
    }
  });
  await t.test('instructor cannot update another availability or spoof the booking actor', async () => {
    const before = writes;
    assert.equal((await request('/api/staff/2/booking-availability','PUT',instructor,{ enabled:false })).status,403);
    for (const action of ['accept','reject']) {
      assert.equal((await request(`/api/bookings/${action}/10`,'PUT',instructor,{ instructorId:2 })).status,403);
      assert.equal((await request(`/api/bookings/${action}/10`,'PUT',instructor,{})).status,403);
    }
    assert.equal(writes,before);
  });
  await t.test('instructor cannot read another instructor schedule or availability', async () => {
    for (const path of ['/api/staff/2/booking-availability','/api/bookings/available?instructorId=2','/api/bookings/instructor/2','/api/bookings/instructor-payments/2']) assert.equal((await request(path,'GET',instructor)).status,403);
  });
  await t.test('owner can save availability and decide own bookings without supplying an actor ID', async () => {
    assert.equal((await request('/api/staff/2/booking-availability','PUT',owner,{ enabled:false, date:schoolDate(1), time:'08:00' })).status,200);
    assert.equal((await request('/api/bookings/accept/10','PUT',owner,{})).status,200);
    assert.equal(booking.status,'accepted');
    assert.equal((await request('/api/bookings/reject/10','PUT',owner,{})).status,409);
    booking.status='booked';
    assert.equal((await request('/api/bookings/reject/10','PUT',owner,{})).status,200);
    assert.equal(booking.status,'rejected');
  });
  await t.test('current DB role is enforced even for an already-issued token', async () => {
    people.get(3).role='instructor';
    assert.equal((await request('/api/staff/all','GET',employer)).status,403);
    people.get(3).role='employer';
  });
  await t.test('logout, invalid tokens, deactivation, idle and absolute expiry deny access', async () => {
    const token = auth.issue(1);
    assert.equal((await request('/api/staff/logout','POST',token,{})).status,204);
    assert.equal((await request('/api/staff/me','GET',token)).status,401);
    assert.equal((await request('/api/staff/me','GET','x'.repeat(43))).status,401);
    people.get(1).is_active=0;
    assert.equal((await request('/api/staff/me','GET',instructor)).status,401);
    people.get(1).is_active=1;
    const expires = auth.issue(1);
    time += 20*60*1000;
    assert.equal((await request('/api/staff/me','GET',expires)).status,401);
    const absolute = auth.issue(1);
    for(let i=0;i<48;i++) { time += 10*60*1000; const response=await request('/api/staff/me','GET',absolute); assert.equal(response.status,i===47?401:200); }
  });
  await t.test('learner registration and token recovery remain public validation endpoints', async () => {
    assert.equal((await request('/api/customers/','POST',undefined,{})).status,400);
    assert.equal((await request('/api/customers/recover-token','POST',undefined,{ email:'invalid' })).status,400);
  });
});
