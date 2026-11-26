import test from 'node:test';
import assert from 'node:assert/strict';
import { startRecoveryWorker } from '../services/recoveryWorker.js';

test('shutdown waits for active delivery and never claims another job', async () => {
  let finish;
  let claims=0;
  const worker=startRecoveryWorker({processOne:()=>{
    claims++;
    return new Promise(resolve=>{finish=resolve;});
  }},()=>{});
  let stopped=false;
  const stopping=worker.stop().then(()=>{stopped=true;});
  await Promise.resolve();
  assert.equal(stopped,false);
  finish(true);
  await stopping;
  assert.equal(claims,1);
  await worker.stop();
});

test('shutdown interrupts idle polling without waiting for the timer', async () => {
  const worker=startRecoveryWorker({processOne:async()=>false},()=>{},{pollMs:60000});
  await new Promise(resolve=>setImmediate(resolve));
  await worker.stop();
});
