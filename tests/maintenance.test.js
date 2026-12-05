import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createMaintenanceControl } from '../services/maintenance.js';

test('maintenance blocks all public API methods before side effects, permits health, and preserves operator authentication', async t => {
  const key='ab'.repeat(32), control=createMaintenanceControl({MAINTENANCE_MODE:'true',MAINTENANCE_OPERATOR_KEY:key});
  const app=express(); let touched=0;
  app.get('/health/live',(req,res)=>res.json({status:'alive'}));
  app.use('/api',control.middleware);
  app.use('/api',(req,res)=>{touched++;res.status(req.get('Authorization')==='Bearer synthetic-staff-session'?200:401).end();});
  const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  for(const method of ['GET','POST','PUT','PATCH','DELETE']) {
    for(const headers of [{},{'X-SNA-Maintenance-Key':'wrong'},{Authorization:'Bearer synthetic-staff-session'}]) {
      const response=await fetch(base+'/api/customers',{method,headers});assert.equal(response.status,503);assert.equal(response.headers.get('cache-control'),'no-store');
    }
  }
  assert.equal(touched,0);
  assert.equal((await fetch(base+'/health/live')).status,200);assert.equal(touched,0);
  assert.equal((await fetch(base+'/api/customers',{headers:{'X-SNA-Maintenance-Key':key}})).status,401);
  assert.equal((await fetch(base+'/api/customers',{headers:{'X-SNA-Maintenance-Key':key,Authorization:'Bearer synthetic-staff-session'}})).status,200);
});
test('maintenance with no operator key stays closed; workers cannot start', async () => {
  const c=createMaintenanceControl({MAINTENANCE_MODE:'true'});let started=0;
  await c.startWorker(()=>{started++;}).stop();assert.equal(started,0);
  let status;
  c.middleware({get:()=>''},{set(){return this;},status(value){status=value;return this;},json(){}},()=>assert.fail('must remain closed'));
  assert.equal(status,503);
});
test('normal mode retains API and worker behavior; invalid settings fail closed', () => {
  const c=createMaintenanceControl({});let next=0;const worker={stop(){}};
  c.middleware({}, { once() {} },()=>next++);assert.equal(next,1);assert.equal(c.startWorker(()=>worker),worker);
  assert.throws(()=>createMaintenanceControl({MAINTENANCE_MODE:'typo'}));
  assert.throws(()=>createMaintenanceControl({MAINTENANCE_MODE:'true',MAINTENANCE_OPERATOR_KEY:'weak'}));
});

test('shutdown closes the operator bypass and prevents new worker starts', async () => {
  const key='ef'.repeat(32);
  const c=createMaintenanceControl({MAINTENANCE_MODE:'true',MAINTENANCE_OPERATOR_KEY:key});
  c.pause();
  let status;
  c.middleware({get:()=>key},{set(){return this;},status(value){status=value;return this;},json(){}},()=>assert.fail('shutdown must deny operator writes'));
  assert.equal(status,503);
  await c.startWorker(()=>assert.fail('must not start a worker during drain')).stop();
});
