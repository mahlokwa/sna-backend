import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createStaffAuth } from '../auth/staffAuth.js';
import { createLearnerAuth } from '../auth/index.js';
import { createCustomersRouter } from '../routes/customers.js';
import { createPaymentsRouter } from '../routes/payments.js';
import { createBookingsRouter } from '../routes/bookings.js';
import { createStaffRouter } from '../routes/staff.js';
import { applyBookingTransition } from '../services/bookingTransition.js';
import { schoolDate } from '../utils/bookingRules.js';

async function serverFor(t, app) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve,reject) => { server.once('listening',resolve); server.once('error',reject); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  return async (path, method='GET', token, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method, headers: { 'Content-Type':'application/json', ...(token ? {Authorization:`Bearer ${token}`} : {}) }, ...(body ? {body:JSON.stringify(body)} : {}) });
    return { status:response.status, headers:response.headers, body:response.status===204 ? null : await response.json() };
  };
}

test('learner access through real routes with isolated fake database', async t => {
  const customers = new Map([1,2].map(id => [id,{customerId:id, archived:0, fullName:`Learner ${id}`, booking_token:'CUST-ABCDEFGH', registration_name_key:'private', pricePerLesson:150,totalLessons:20,lessonsUsed:1,totalPaid:300,totalTowardLessons:300,packagePrice:3000}]));
  const auth = createStaffAuth({findStaff:async id => ({staffId:id,fullName:'Office Staff',is_active:1,role:id===9?'employer':'instructor'})});
  const learners = createLearnerAuth(async id => customers.get(id));
  const a=learners.issue(1), b=learners.issue(2), instructor=auth.issue(8), employer=auth.issue(9);
  let booking={bookingId:10,customerId:2,instructorId:8,status:'booked'};
  let writes=0, refunds=0, registration, payment, createdBooking;
  const jobs=[];
  let requestHash;
  const connection={query:async (sql,args) => {
    if(sql.startsWith('SELECT ENGINE')) return [[{ENGINE:'InnoDB'}]];
    if(sql.startsWith('SELECT COLUMN_NAME')) return [[{COLUMN_NAME:'normalized_name',COLUMN_TYPE:'varchar(255)',IS_NULLABLE:'NO',COLLATION_NAME:'utf8mb4_bin'}]];
    if(sql.startsWith('SHOW INDEX')) return [[{Non_unique:0,Column_name:'normalized_name',Sub_part:null}]];
    if(sql.startsWith('SELECT 1 FROM customers')) return [[]];
    if(sql.startsWith('INSERT INTO registration_requests')) {requestHash=args[1]; return [{}];}
    if(sql.startsWith('SELECT payload_hash')) return [[{payload_hash:requestHash,response_json:null}]];
    if(sql.startsWith('SELECT instructor_id FROM trucks')) return [[{instructor_id:8}]];
    if(sql.startsWith('SELECT enabled FROM instructor_slot_availability')) return [[]];
    if(sql.startsWith('SELECT is_active')) return [[{is_active:1,booking_enabled:1}]];
    if(sql.startsWith('SELECT * FROM trucks')) return [[{is_active:1,instructor_id:8}]];
    if(sql.startsWith('SELECT * FROM customers')) return [[{...customers.get(Number(args[0]))}]];
    if(sql.includes('SUM(amountTowardLessons)')) return [[{total:450}]];
    if(sql.startsWith('SELECT bookingId')) return [[]];
    if(sql.startsWith('INSERT INTO bookings')) { createdBooking=args; return [{insertId:11}]; }
    if(sql.includes('lessonsUsed = lessonsUsed + 1')) customers.get(Number(args[0])).lessonsUsed++;
    if(sql.startsWith('SELECT * FROM bookings')) return [[{...booking}]];
    if(sql.startsWith('UPDATE bookings')) { writes++; booking.status=args[0]; }
    if(sql.includes('lessonsUsed = GREATEST')) { refunds++; customers.get(booking.customerId).lessonsUsed--; }
    if(sql.startsWith('INSERT INTO customers')) { registration=args; return [{insertId:3}]; }
    if(sql.startsWith('INSERT INTO payments')) { payment=args; }
    return [{affectedRows:1}];
  }};
  const db={query(sql,args,callback) {
    if(typeof args==='function') {callback=args;args=[];}
    if(sql.includes('INSERT INTO payments')) {payment=args;return callback(null,{insertId:5});}
    if(sql.includes('c.booking_token =')) return callback(null,args[0]==='CUST-ABCDEFGH' ? [customers.get(1)] : []);
    if(sql.includes('FROM payments')) return callback(null,[{paymentId:5,customerId:2,amountPaid:150,notes:'internal',recordedBy:'Office Staff'}]);
    if(sql.includes('FROM bookings')) return callback(null,[{...booking}]);
    callback(null,[customers.get(Number(args[0])) || customers.get(1)]);
  },promise:()=>({query:async (sql,args) => {
    if(sql.includes('LOWER(email)')) return [args[0]==='known@example.test' ? [{fullName:'Test',email:args[0],booking_token:'SECRET'}] : []];
    return [[customers.get(Number(args?.[0])) || customers.get(1)]];
  }})};
  const app=express();app.use(express.json());
  app.use('/api/customers',createCustomersRouter({db,auth,learners,transaction:work=>work(connection),enqueueRecovery:async email=>jobs.push(async()=>{}),sendTokenEmail:async()=>{throw Error('simulated delivery failure');}}));
  app.use('/api/payments',createPaymentsRouter({db,auth,learners}));
  app.use('/api/bookings',createBookingsRouter({db,auth,learners,transaction:work=>work(connection),changeBooking:(id,status,actor)=>applyBookingTransition(connection,id,status,actor)}));
  const req=await serverFor(t,app);
  const reads=['/api/customers/','/api/customers/search?name=test','/api/customers/all','/api/customers/2','/api/payments/recent','/api/payments/all','/api/payments/customer/2','/api/payments/5','/api/bookings/customer/2','/api/bookings/balance/2','/api/bookings/day-availability?customerId=2'];
  await t.test('all personal reads and writes reject missing authentication',async()=>{
    for(const path of reads) assert.equal((await req(path)).status,401,path);
    for(const [path,method] of [['/api/customers/archive/2','PUT'],['/api/customers/delete/2','DELETE'],['/api/payments/record','POST'],['/api/bookings/create','POST'],['/api/bookings/cancel/10','PUT']]) assert.equal((await req(path,method,undefined,{})).status,401,path);
  });
  await t.test('instructors cannot list all customers/payments or archive/delete learners',async()=>{
    for(const path of ['/api/customers/','/api/customers/all','/api/payments/all']) assert.equal((await req(path,'GET',instructor)).status,403);
    assert.equal((await req('/api/customers/archive/2','PUT',instructor,{})).status,403);
    assert.equal((await req('/api/customers/delete/2','DELETE',instructor)).status,403);
    assert.equal((await req('/api/customers/all','GET',employer)).status,200);
  });
  await t.test('cross-learner reads and requests are denied',async()=>{
    for(const path of ['/api/customers/2','/api/payments/customer/2','/api/payments/5','/api/bookings/customer/2','/api/bookings/balance/2','/api/bookings/day-availability?customerId=2']) assert.equal((await req(path,'GET',a)).status,403,path);
    assert.equal((await req('/api/bookings/create','POST',a,{customerId:2})).status,403);
    assert.equal((await req('/api/bookings/cancel/10','PUT',a,{customerId:2})).status,403);
    assert.equal((await req('/api/bookings/cancel/10','PUT',a,{})).status,403);
    assert.equal(writes,0);
  });
  await t.test('learners can read own records but no credential/internal note is disclosed',async()=>{
    const profile=await req('/api/customers/2','GET',b); assert.equal(profile.status,200);assert.equal(profile.body.booking_token,undefined);assert.equal(profile.body.registration_name_key,undefined);
    const receipt=await req('/api/payments/5','GET',b);assert.equal(receipt.status,200);assert.equal(receipt.body.notes,undefined);assert.equal(receipt.body.recordedBy,undefined);
    assert.equal((await req('/api/bookings/customer/2','GET',b)).status,200);
    assert.equal((await req('/api/bookings/balance/2','GET',b)).status,200);
    assert.equal((await req('/api/payments/record','POST',b,{})).status,401);
    assert.equal((await req('/api/bookings/create','POST',instructor,{customerId:2})).status,403);
  });
  await t.test('own booking creation uses session identity and enforces tomorrow',async()=>{
    const data={requestId:'12345678-1234-4123-8123-123456789abc',bookingDate:schoolDate(1),bookingTime:'07:00 AM',truckId:1};
    assert.equal((await req('/api/bookings/create','POST',a,{...data,bookingDate:schoolDate()})).status,400);
    const result=await req('/api/bookings/create','POST',a,data);
    assert.equal(result.status,201);assert.equal(createdBooking[0],1);assert.equal(customers.get(1).lessonsUsed,2);
  });
  await t.test('own cancellation refunds once, retries do not refund again',async()=>{
    assert.equal((await req('/api/bookings/cancel/10','PUT',b,{})).status,200);
    assert.equal((await req('/api/bookings/cancel/10','PUT',b,{})).status,409);
    assert.equal(refunds,1);assert.equal(booking.status,'cancelled');
  });
  await t.test('booking-token login creates a scoped session; archived and logged-out users lose access',async()=>{
    const login=await req('/api/bookings/verify-token','POST',undefined,{token:'CUST-ABCDEFGH'});assert.equal(login.status,200);
    assert.equal((await req('/api/customers/1','GET',login.body.token)).status,200);
    assert.equal((await req('/api/bookings/logout','POST',login.body.token,{})).status,204);
    assert.equal((await req('/api/customers/1','GET',login.body.token)).status,401);
    customers.get(1).archived=1;assert.equal((await req('/api/customers/1','GET',a)).status,401);customers.get(1).archived=0;
  });
  await t.test('registration remains public but cannot mint payment credits or arbitrary prices',async()=>{
    const data={requestId:'12345678-1234-4123-8123-123456789abc',fullName:'New Learner',phoneNumber:'0123456789',package_type:'code8',packagePrice:1,totalLessons:999,pricePerLesson:0.01};
    assert.equal((await req('/api/customers/','POST',undefined,{...data,paymentStatus:'paid'})).status,403);
    assert.equal((await req('/api/customers/','POST',undefined,data)).status,201);
    assert.equal(registration[6],3000);assert.equal(registration[9],20);assert.equal(registration[10],150);assert.equal(payment,undefined);
  });
  await t.test('payment recorder comes from session; invalid allocations rejected',async()=>{
    const data={customerId:2,packageDescription:'Lesson',amountPaid:150,amountTowardLessons:150,amountTowardLearners:0,recordedBy:'Impersonated'};
    assert.equal((await req('/api/payments/record','POST',instructor,data)).status,201);assert.equal(payment[7],'Office Staff');
    assert.equal((await req('/api/payments/record','POST',instructor,{...data,amountPaid:-1})).status,400);
  });
  await t.test('recovery has identical status/body for known, unknown, and failed delivery; limits normalize email',async()=>{
    const known=await req('/api/customers/recover-token','POST',undefined,{email:'known@example.test'});
    const unknown=await req('/api/customers/recover-token','POST',undefined,{email:'unknown@example.test'});
    assert.equal(known.status,202);assert.equal(unknown.status,202);assert.deepEqual(known.body,unknown.body);
    for(const job of jobs.splice(0)) await job(); // known-address delivery fails, without changing the HTTP response
    assert.equal((await req('/api/customers/recover-token','POST',undefined,{email:' KNOWN@example.test '})).status,429);
    for(let i=0;i<2;i++) assert.equal((await req('/api/customers/recover-token','POST',undefined,{email:`other${i}@example.test`})).status,202);
    assert.equal((await req('/api/customers/recover-token','POST',undefined,{email:'final@example.test'})).status,429);
  });
});

test('staff login limits and isolated memory-store fallback behavior (production persistence tested separately)',async t=>{
  const person={staffId:1,role:'instructor',is_active:1,passwordHash:'hash'};
  const findStaff=async()=>person;
  const first=createStaffAuth({findStaff}), restarted=createStaffAuth({findStaff});
  const db={query:(sql,args,cb)=>cb(null,[person])};
  const app=express();app.use(express.json());
  app.use('/first',createStaffRouter({db,auth:first,bcrypt:{compare:async()=>false}}));
  app.use('/second',createStaffRouter({db,auth:restarted,bcrypt:{compare:async()=>false}}));
  const req=await serverFor(t,app);
  const token=first.issue(1);
  assert.equal((await req('/first/me','GET',token)).status,200);
  assert.equal((await req('/second/me','GET',token)).status,401);
  for(let i=0;i<10;i++) assert.equal((await req('/first/login','POST',undefined,{username:'staff',password:'wrong'})).status,401);
  const limited=await req('/first/login','POST',undefined,{username:' STAFF ',password:'wrong'});
  assert.equal(limited.status,429);assert.ok(Number(limited.headers.get('retry-after'))>0);
});
