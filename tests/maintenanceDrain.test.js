import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createMaintenanceControl, trackCallbackQueries } from '../services/maintenance.js';

test('off by default; invalid settings fail closed at startup', () => {
  assert.equal(createMaintenanceControl().status().maintenance, false);
  for (const mode of ['', 'TRUE', '1', 'no']) assert.throws(() => createMaintenanceControl({MAINTENANCE_MODE:mode}));
});

test('gate blocks every API method without running route callbacks', () => {
  const control = createMaintenanceControl({MAINTENANCE_MODE:'true'});
  for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']) {
    const res = { set() { return this; }, status(code) { assert.equal(code, 503); return this; }, json() {} };
    control.middleware({ method }, res, () => assert.fail('route must not run'));
  }
  assert.equal(control.status().pending, 0);
});

test('pause waits for admitted requests and detached tasks, including client disconnect', async () => {
  const control = createMaintenanceControl();
  const res = new EventEmitter();
  control.middleware({}, res, () => {});
  const release = control.hold();
  control.pause();
  let drained = false;
  const done = control.drained().then(() => { drained = true; });
  res.emit('close');
  await Promise.resolve();
  assert.equal(drained, false);
  res.emit('finish');
  await Promise.resolve();
  assert.equal(drained, false);
  release();
  release();
  await done;
  assert.equal(control.status().pending, 0);
});

test('chained detached SQL stays tracked through callbacks and errors', async () => {
  const control = createMaintenanceControl();
  const callbacks = [];
  const pool = trackCallbackQueries({ query(...args) { callbacks.push(args.at(-1)); } }, control);
  pool.query('one', () => pool.query('two', () => {}));
  control.pause();
  callbacks.shift()(null);
  assert.equal(control.status().pending, 1);
  callbacks.shift()(new Error('synthetic failure'));
  await control.drained();
  const failing = trackCallbackQueries({ query() { throw Error('synthetic'); } }, control);
  assert.throws(() => failing.query('sql', () => {}));
  await assert.rejects(control.track(async () => { throw Error('synthetic'); }));
  assert.equal(control.status().pending, 0);
});
