import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const check = require('./desktop/updates.cjs');

function harness(options = {}) {
  const updater = new EventEmitter();
  updater.checks = 0;
  updater.installs = 0;
  updater.checkForUpdates = options.checkForUpdates ?? (() => { updater.checks += 1; return Promise.resolve(); });
  updater.quitAndInstall = () => { updater.installs += 1; };
  if (options.isUpdaterActive !== undefined) updater.isUpdaterActive = () => options.isUpdaterActive;
  const dialogs = [];
  const dialog = {
    showMessageBox: async (window, message) => {
      dialogs.push(message);
      return { response: options.response ?? 1 };
    },
  };
  const timers = { intervals: [], timeouts: [], clearedIntervals: [], clearedTimeouts: [] };
  const setIntervalFn = (fn, ms) => {
    const handle = { fn, ms, unrefCalled: false, unref() { this.unrefCalled = true; return this; } };
    timers.intervals.push(handle);
    return handle;
  };
  const clearIntervalFn = handle => timers.clearedIntervals.push(handle);
  const setTimeoutFn = (fn, ms) => {
    const handle = { fn, ms, unrefCalled: false, unref() { this.unrefCalled = true; return this; } };
    timers.timeouts.push(handle);
    if (options.fireTimeout) fn();
    return handle;
  };
  const clearTimeoutFn = handle => timers.clearedTimeouts.push(handle);
  const errors = [];
  const window = { isDestroyed: () => options.destroyed ?? false };
  const stop = check(window, {
    autoUpdater: updater, dialog, setInterval: setIntervalFn, clearInterval: clearIntervalFn,
    setTimeout: setTimeoutFn, clearTimeout: clearTimeoutFn, onError: error => errors.push(error),
  });
  return { updater, dialog, dialogs, timers, errors, window, stop };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('updater is configured conservatively and polls on a 12 hour timer', async () => {
  const { updater, timers, stop } = harness();
  await tick();
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(updater.allowDowngrade, false);
  assert.equal(updater.allowPrerelease, false);
  assert.equal(updater.checks, 1);
  assert.equal(timers.intervals.length, 1);
  assert.equal(timers.intervals[0].ms, 12 * 60 * 60 * 1000);
  assert.equal(timers.intervals[0].unrefCalled, true);
  await timers.intervals[0].fn();
  assert.equal(updater.checks, 2);
  stop();
  assert.equal(timers.clearedIntervals.length, 1);
  await timers.intervals[0].fn();
  assert.equal(updater.checks, 2);
});

test('updater errors are reported without throwing and allow later polls', async () => {
  let fail = true;
  const { updater, timers, errors, stop } = harness({
    checkForUpdates: () => {
      updater.checks += 1;
      return fail ? Promise.reject(Object.assign(new Error('offline'), { code: 'ENOTFOUND' })) : Promise.resolve();
    },
  });
  await tick();
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, 'ENOTFOUND');
  fail = false;
  await timers.intervals[0].fn();
  assert.equal(updater.checks, 2);
  assert.equal(errors.length, 1);
  updater.emit('error', new Error('late'));
  assert.equal(errors.length, 2);
  stop();
  updater.emit('error', new Error('ignored'));
  assert.equal(errors.length, 3);
  assert.equal(errors[2].message, 'ignored');
});

test('a hanging update check times out and does not block the next poll', async () => {
  const { updater, timers, errors, stop } = harness({
    checkForUpdates: () => { updater.checks += 1; return new Promise(() => {}); },
    fireTimeout: true,
  });
  await tick();
  assert.equal(updater.checks, 1);
  assert.equal(timers.timeouts.length, 1);
  assert.equal(timers.timeouts[0].ms, 60000);
  await tick();
  assert.equal(timers.clearedTimeouts.length, 1);
  await timers.intervals[0].fn();
  assert.equal(updater.checks, 2);
  assert.equal(errors.length, 0);
  stop();
});

test('downloaded updates prompt once and only install when chosen', async () => {
  const accepted = harness({ response: 0 });
  await tick();
  accepted.updater.emit('update-downloaded', { version: '0.2.0' });
  await tick();
  assert.equal(accepted.dialogs.length, 1);
  assert.match(accepted.dialogs[0].message, /Spoke 0\.2\.0 is ready/);
  assert.equal(accepted.updater.installs, 1);
  accepted.updater.emit('update-downloaded', { version: '0.2.0' });
  await tick();
  assert.equal(accepted.dialogs.length, 1);
  assert.equal(accepted.updater.installs, 1);
  accepted.stop();

  const deferred = harness({ response: 1 });
  await tick();
  deferred.updater.emit('update-downloaded', { version: '0.2.0' });
  await tick();
  assert.equal(deferred.dialogs.length, 1);
  assert.equal(deferred.updater.installs, 0);
  deferred.stop();

  const destroyed = harness({ destroyed: true });
  await tick();
  destroyed.updater.emit('update-downloaded', { version: '0.2.0' });
  await tick();
  assert.equal(destroyed.dialogs.length, 0);
  assert.equal(destroyed.updater.installs, 0);
  destroyed.stop();

  const invalid = harness({ response: 0 });
  await tick();
  invalid.updater.emit('update-downloaded', { version: null });
  invalid.updater.emit('update-downloaded');
  await tick();
  assert.equal(invalid.dialogs.length, 0);
  assert.equal(invalid.updater.installs, 0);
  invalid.stop();
});

test('inactive updater skips polling', async () => {
  const { updater, stop } = harness({ isUpdaterActive: false });
  await tick();
  assert.equal(updater.checks, 0);
  stop();
});
