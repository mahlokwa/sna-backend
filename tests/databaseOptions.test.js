import test from 'node:test';
import assert from 'node:assert/strict';
import { databaseOptions, integerOption } from '../db/options.js';
import { createHealthRouter } from '../routes/health.js';
import express from 'express';
import { once } from 'node:events';

test('database TLS verifies certificate and host identity; bounded pool defaults',()=>{
  const options=databaseOptions({DB_TLS:'true',DB_HOST:'db.example.test',DB_SSL_CA:'test\\nca'});
  assert.equal(options.ssl.rejectUnauthorized,true);assert.equal(options.ssl.verifyIdentity,true);
  assert.equal(options.ssl.ca,'test\nca');assert.equal(options.connectionLimit,10);assert.equal(options.queueLimit,50);
  assert.equal(databaseOptions({DB_SOCKET:'/tmp/local.sock'}).ssl,undefined);
});
test('invalid TLS, pool and proxy settings fail configuration rather than silently weakening it',()=>{
  for(const env of [{DB_TLS:'no'},{DB_TLS:'false',DB_SSL_CA:'ca'},{DB_TLS:'true',DB_SOCKET:'/tmp/socket'},{DB_POOL_LIMIT:'0'},{DB_QUEUE_LIMIT:'-1'},{DB_PORT:'not-a-port'}]) assert.throws(()=>databaseOptions(env));
  assert.throws(()=>integerOption('true',0,'TRUST_PROXY_HOPS',0,10));
  assert.throws(()=>integerOption('100',0,'TRUST_PROXY_HOPS',0,10));
});
test('readiness returns generic 503 on database/migration failure without leaking details',async t=>{
  const app=express();app.use('/health',createHealthRouter({query:async()=>{throw Error('private database error');}}));
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base=`http://127.0.0.1:${server.address().port}/health`;
  const live=await fetch(base+'/live');assert.equal(live.status,200);
  const ready=await fetch(base+'/ready');assert.equal(ready.status,503);assert.deepEqual(await ready.json(),{status:'not_ready'});assert.equal(ready.headers.get('cache-control'),'no-store');
});

test('separate TLS identity preserves strict verification and the TCP destination',()=>{
  const options=databaseOptions({DB_HOST:'proxy.example.test',DB_PORT:'22066',DB_TLS:'true',DB_TLS_SERVERNAME:'mysql_certificate_identity',DB_SSL_CA:'test-ca'});
  assert.equal(options.host,'mysql_certificate_identity');
  assert.equal(options.port,22066);assert.equal(typeof options.stream,'function');
  assert.equal(options.ssl.rejectUnauthorized,true);assert.equal(options.ssl.verifyIdentity,true);
  for(const env of [{DB_TLS:'true',DB_HOST:'127.0.0.1'}, {DB_TLS:'true',DB_HOST:'proxy',DB_TLS_SERVERNAME:'127.0.0.1'}, {DB_TLS_SERVERNAME:'identity'},{DB_TLS:'true',DB_TLS_SERVERNAME:'identity'}, {DB_TLS:'true',DB_HOST:'proxy',DB_TLS_SERVERNAME:'bad/name'},{DB_TLS:'true',DB_HOST:'proxy',DB_TLS_SERVERNAME:'name',DB_SOCKET:'/tmp/x'}])assert.throws(()=>databaseOptions(env));
});
