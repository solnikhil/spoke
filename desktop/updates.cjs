const CHECK_INTERVAL = 12 * 60 * 60 * 1000;
const CHECK_TIMEOUT = 60 * 1000;

module.exports = function check(window, options = {}) {
  const updater = options.autoUpdater ?? require('electron-updater').autoUpdater;
  const dialog = options.dialog ?? require('electron').dialog;
  const setIntervalFn = options.setInterval ?? setInterval;
  const clearIntervalFn = options.clearInterval ?? clearInterval;
  const setTimeoutFn = options.setTimeout ?? setTimeout;
  const clearTimeoutFn = options.clearTimeout ?? clearTimeout;
  const onError = options.onError ?? (() => {});
  updater.autoInstallOnAppQuit = false;
  updater.allowDowngrade = false;
  updater.allowPrerelease = false;
  let checking = false;
  let prompted = false;
  let stopped = false;
  const fail = error => {
    checking = false;
    try { onError(error); } catch {}
  };
  const onDownloaded = async ({ version } = {}) => {
    if (stopped || prompted || typeof version !== 'string' || window.isDestroyed()) return;
    prompted = true;
    let response = 1;
    try {
      ({ response } = await dialog.showMessageBox(window, {
        message: `Spoke ${version} is ready`,
        detail: 'Finish your recording and save your work before restarting.',
        buttons: ['Restart and install', 'Later'], defaultId: 1, cancelId: 1,
      }));
    } catch {
      response = 1;
    }
    if (stopped || window.isDestroyed()) return;
    if (response === 0) updater.quitAndInstall();
  };
  const poll = async () => {
    if (stopped || checking) return;
    if (typeof updater.isUpdaterActive === 'function' && !updater.isUpdaterActive()) return;
    checking = true;
    let timer;
    try {
      const timeout = new Promise(resolve => {
        timer = setTimeoutFn(resolve, CHECK_TIMEOUT);
        if (timer && typeof timer.unref === 'function') timer.unref();
      });
      await Promise.race([
        Promise.resolve().then(() => updater.checkForUpdates()).catch(fail),
        timeout,
      ]);
    } catch (error) {
      fail(error);
    } finally {
      clearTimeoutFn(timer);
      checking = false;
    }
  };
  updater.on('error', fail);
  updater.once('update-downloaded', onDownloaded);
  void poll();
  const interval = setIntervalFn(poll, CHECK_INTERVAL);
  if (interval && typeof interval.unref === 'function') interval.unref();
  return () => {
    stopped = true;
    clearIntervalFn(interval);
    updater.removeListener('update-downloaded', onDownloaded);
  };
};
