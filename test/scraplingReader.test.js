const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const childProcess = require('node:child_process');
let child, launches, writes;
mock.method(childProcess, 'spawn', () => {
  launches++;
  child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdin.write = value => { writes.push(JSON.parse(value)); };
  child.stdin.destroy = () => {};
  child.kill = () => { child.killed = true; };
  return child;
});
const { ScraplingReader } = require('../src/scraplingReader');

test('preparing the reader and reading concurrently waits for one ready process', async () => {
  launches = 0; writes = [];
  const reader = new ScraplingReader('fixture-only');
  try {
    const warmup = reader.start();
    const input = { kind: 'attendance', url: 'https://portal.invalid/detail' };
    const read = reader.read(input);
    await Promise.resolve();
    assert.equal(launches, 1);
    assert.deepEqual(writes, []);
    child.stdout.emit('data', Buffer.from('{"ready":true}\n'));
    await warmup;
    await Promise.resolve();
    assert.deepEqual(writes, [input]);
    child.stdout.emit('data', Buffer.from('{"recognized":true,"data":{}}\n'));
    assert.equal((await read).recognized, true);
  } finally { reader.close(); }
});

test('closing during preparation rejects waiters and kills the process', { timeout: 1000 }, async () => {
  launches = 0; writes = [];
  const reader = new ScraplingReader('fixture-only');
  const warmup = reader.start();
  const rejected = assert.rejects(warmup, /Scrapling unavailable/);
  reader.close();
  assert.equal(child.killed, true);
  await rejected;
});

test('an overlapping read is rejected before it can write to the private pipe', async () => {
  launches = 0; writes = [];
  const reader = new ScraplingReader('fixture-only');
  try {
    const ready = reader.start();
    child.stdout.emit('data', Buffer.from('{"ready":true}\n'));
    await ready;
    const first = reader.read({ kind: 'attendance' });
    await Promise.resolve();
    await assert.rejects(reader.read({ kind: 'cie' }), /Overlapping/);
    assert.deepEqual(writes, [{ kind: 'attendance' }]);
    child.stdout.emit('data', Buffer.from('{"recognized":true,"data":{}}\n'));
    assert.equal((await first).recognized, true);
  } finally { reader.close(); }
});
