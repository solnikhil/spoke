const { app, BrowserWindow, dialog, globalShortcut, Menu, shell, systemPreferences } = require('electron');
const { fork } = require('node:child_process');
const { join, extname } = require('node:path');
const { existsSync, mkdirSync } = require('node:fs');
const diagnostics = require('./diagnostics.cjs');

const smoke = process.argv.includes('--spoke-smoke');
const port = smoke ? 15185 : 5185;
const origin = `http://127.0.0.1:${port}`;
const socketOrigin = `ws://127.0.0.1:${port}`;
const shortcut = 'CommandOrControl+Shift+Space';
let win;
let server;
let serverKey = '';
let quitting = false;
let recoveringRenderer = false;
let restartingService = false;
let unresponsive = false;

function diagnosticsDir() {
  return join(app.getPath('userData'), 'diagnostics');
}

function report(event, fields) {
  try {
    return diagnostics.recordEvent(diagnosticsDir(), event, fields, {
      version: app.getVersion(),
      electron: process.versions.electron,
      platform: process.platform,
      arch: process.arch,
      packaged: app.isPackaged,
      port,
    });
  } catch {
    return null;
  }
}

function fail(message, event, fields) {
  if (quitting) return;
  quitting = true;
  if (event) report(event, fields);
  if (!smoke) dialog.showErrorBox('Spoke', message);
  app.exit(1);
}

function startupMessage(error) {
  switch (error?.code) {
    case 'PORT_IN_USE': return `Port ${port} is already in use. Close the other Spoke app or server and reopen Spoke.`;
    case 'SERVICE_TIMEOUT': return 'The local Spoke service did not start in time. Reopen Spoke; if it repeats, open the diagnostics folder from the Spoke menu.';
    case 'SERVICE_BAD_KEY': return 'The local Spoke service did not start correctly. Reopen Spoke.';
    case 'SPAWN_FAILED': return 'Could not launch the bundled Spoke runtime. Reinstall Spoke.';
    case 'SERVICE_EXITED': return 'The local Spoke service stopped before it was ready. Reopen Spoke and check that the port is available.';
    case 'LOAD_FAILED': return 'Spoke could not load its window. Reopen Spoke; if it repeats, open the diagnostics folder from the Spoke menu.';
    default: return 'Could not start Spoke. Check the installed runtime and reopen the app.';
  }
}

function startServer() {
  const cwd = app.isPackaged ? join(process.resourcesPath, 'runtime') : join(__dirname, 'dist', 'runtime');
  const env = { ...process.env, SPOKE_PORT: String(port) };
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  const child = fork(join(cwd, 'production.mjs'), [], {
    cwd, env, execPath: join(cwd, 'node.exe'), execArgv: [], windowsHide: true,
    stdio: ['ignore', 'ignore', app.isPackaged ? 'ignore' : 'inherit', 'ipc'],
  });
  server = child;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, key) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener('message', onMessage);
      child.removeListener('error', onError);
      child.removeListener('exit', onExit);
      if (error) reject(error);
      else resolve(key);
    };
    const onMessage = message => {
      const key = message?.key;
      if (typeof key === 'string' && /^[a-f0-9]{64}$/.test(key)) finish(null, key);
      else finish(Object.assign(new Error('Invalid service response'), { code: 'SERVICE_BAD_KEY' }));
    };
    const onError = () => finish(Object.assign(new Error('Service spawn failed'), { code: 'SPAWN_FAILED' }));
    const onExit = code => finish(Object.assign(new Error('Service exited'), {
      code: code === 2 ? 'PORT_IN_USE' : 'SERVICE_EXITED',
      exitCode: Number.isInteger(code) ? code : null,
    }));
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(Object.assign(new Error('Service timed out'), { code: 'SERVICE_TIMEOUT' }));
    }, 15000);
    child.on('message', onMessage);
    child.once('error', onError);
    child.once('exit', onExit);
  });
}

async function launchServer() {
  const key = await startServer();
  serverKey = key;
  server.once('exit', code => serviceExited(code));
  return key;
}

async function serviceExited(code) {
  if (quitting || smoke || !serverKey) return;
  serverKey = '';
  report('service-exit', { reason: 'exited', exitCode: Number.isInteger(code) ? code : null, stage: 'running' });
  if (restartingService || !win || win.isDestroyed()) return;
  const target = win;
  restartingService = true;
  try {
    const { response } = await dialog.showMessageBox(target, {
      message: 'The local Spoke service stopped',
      detail: 'Restart the service to keep working? Unsaved changes may be lost. Diagnostics were saved on this computer.',
      buttons: ['Restart service', 'Quit'], defaultId: 0, cancelId: 1,
    });
    if (response !== 0) return app.quit();
    await launchServer();
    if (!target.isDestroyed()) target.webContents.reload();
  } catch (error) {
    restartingService = false;
    fail(startupMessage(error), 'service-start-failed', { reason: 'restart-failed', code: error?.code ?? null, stage: 'running' });
  } finally {
    restartingService = false;
  }
}

function configureSession(contents, key) {
  const session = contents.session;
  const trusted = (sender, url) => sender === contents && !contents.isDestroyed() &&
    contents.getURL().startsWith(`${origin}/`) && (url === origin || url?.startsWith(`${origin}/`));
  const writable = permission => permission === 'clipboard-sanitized-write';
  let micPermission;

  session.setPermissionCheckHandler((sender, permission, url, details) =>
    trusted(sender, url) && (writable(permission) ||
      (permission === 'media' && details.mediaType === 'audio' && !smoke)));
  session.setPermissionRequestHandler((sender, permission, respond, details) => {
    if (!trusted(sender, details.requestingUrl) || !details.isMainFrame || !win.isFocused()) return respond(false);
    if (writable(permission)) return respond(true);
    if (smoke || permission !== 'media' || details.mediaTypes?.join() !== 'audio') return respond(false);
    const status = systemPreferences.getMediaAccessStatus('microphone');
    if (status === 'restricted' || status === 'denied') {
      dialog.showMessageBox(win, {
        message: 'Microphone access is blocked',
        detail: 'Enable microphone access for desktop apps under Windows Settings → Privacy & security → Microphone.',
      });
      return respond(false);
    }
    micPermission ??= dialog.showMessageBox(win, {
      message: 'Allow Spoke to use the microphone this session?',
      detail: 'Audio will use the voice provider selected in Spoke.',
      buttons: ['Allow', 'Cancel'], defaultId: 1, cancelId: 1,
    }).then(({ response }) => response === 0).catch(() => false);
    micPermission.then(allowed => {
      if (!allowed) micPermission = undefined;
      respond(allowed && trusted(sender, details.requestingUrl));
    });
  });
  session.webRequest.onBeforeSendHeaders((details, done) => {
    const target = new URL(details.url).origin;
    if (target !== origin && target !== socketOrigin) return done({ cancel: true });
    details.requestHeaders['X-Spoke-Desktop'] = serverKey || key;
    done({ requestHeaders: details.requestHeaders });
  });
  session.webRequest.onHeadersReceived((details, done) => {
    const policy = `default-src 'self'; connect-src 'self' ${socketOrigin}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;
    done({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [policy] } });
  });
  session.on('will-download', (event, item, sender) => {
    const url = item.getURL();
    const extension = extname(item.getFilename()).toLowerCase();
    if (!trusted(sender, origin) || !win.isFocused() ||
        !(url.startsWith(`blob:${origin}/`) || url.startsWith('data:image/png;')) ||
        !['.png', '.jpg', '.jpeg', '.json', '.md', '.txt', '.pdf'].includes(extension)) {
      event.preventDefault();
      return;
    }
    item.setSaveDialogOptions({ title: 'Export from Spoke', filters: [{ name: 'Spoke export', extensions: [extension.slice(1)] }] });
  });
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('will-redirect', event => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    const target = URL.parse(url);
    if (!smoke && trusted(contents, origin) && win.isFocused() &&
        target?.protocol === 'https:' && !target.username && !target.password) {
      dialog.showMessageBox(win, {
        message: `Open ${target.origin} in your default browser?`,
        buttons: ['Open', 'Cancel'], defaultId: 1, cancelId: 1,
      }).then(({ response }) => {
        if (response === 0) return shell.openExternal(target.href);
      }).catch(() => {});
    }
    return { action: 'deny' };
  });
}

async function openDiagnostics() {
  const directory = diagnosticsDir();
  try {
    if (!existsSync(directory)) mkdirSync(directory, { recursive: true, mode: 0o700 });
    await shell.openPath(directory);
  } catch {}
}

function focus() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function capture() {
  focus();
  if (win && !win.isDestroyed()) win.webContents.send('spoke:capture');
}

function installMenu() {
  const registered = globalShortcut.register(shortcut, capture);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Spoke', submenu: [
      { label: registered ? 'Capture   Ctrl+Shift+Space' : 'Capture (global shortcut unavailable)', click: capture },
      { label: 'Always on top', type: 'checkbox', accelerator: 'Ctrl+Shift+T', click: item => win.setAlwaysOnTop(item.checked) },
      { label: 'Diagnostics folder', click: () => openDiagnostics() },
      { type: 'separator' },
      { role: 'quit' },
    ] },
    { label: 'Edit', submenu: [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] },
  ]));
}

async function recoverRenderer(details) {
  if (smoke || quitting || !win || win.isDestroyed()) return;
  if (details.reason === 'clean-exit') return;
  const target = win;
  const now = Date.now();
  // Count only crashes recorded before this one, so the first crash offers a plain reopen.
  const recent = diagnostics.recentEvents(diagnosticsDir(), 'renderer-crash', now);
  report('renderer-crash', {
    reason: details.reason,
    exitCode: Number.isInteger(details.exitCode) ? details.exitCode : null,
    stage: 'running',
  });
  if (recoveringRenderer) return;
  recoveringRenderer = true;
  try {
    const plan = diagnostics.planRecovery(recent, { now });
    const summary = `Renderer: ${details.reason} (${details.exitCode}).`;
    if (plan.action === 'reload') {
      const { response } = await dialog.showMessageBox(win, {
        message: 'The board window stopped responding',
        detail: `${summary} Reopen the last saved workspace? Unsaved changes may be lost. Diagnostics were saved on this computer.`,
        buttons: ['Reopen', 'Quit'], defaultId: 0, cancelId: 1,
      });
      if (response === 0 && !target.isDestroyed()) target.reload();
      else if (response !== 0) app.quit();
    } else if (plan.action === 'reset') {
      const { response } = await dialog.showMessageBox(win, {
        message: 'The board window stopped responding again',
        detail: `${summary} Reopen without the local cache? Unsaved changes may be lost. Diagnostics were saved on this computer.`,
        buttons: ['Reopen without cache', 'Quit'], defaultId: 0, cancelId: 1,
      });
      if (response === 0) {
        await target.webContents.session.clearCache();
        if (!target.isDestroyed()) target.reload();
      } else app.quit();
    } else {
      const { response } = await dialog.showMessageBox(win, {
        message: 'Spoke has stopped responding repeatedly',
        detail: `${summary} Diagnostics were saved on this computer. Clear the local cache and reopen, open the diagnostics folder, or quit and start Spoke again.`,
        buttons: ['Clear cache and reopen', 'Open diagnostics folder', 'Quit'], defaultId: 2, cancelId: 2,
      });
      if (response === 0) {
        await target.webContents.session.clearCache();
        if (!target.isDestroyed()) target.reload();
      } else if (response === 1) await openDiagnostics();
      else app.quit();
    }
  } catch {
    if (target && !target.isDestroyed()) app.quit();
  } finally {
    recoveringRenderer = false;
  }
}

async function loadWithRetry() {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await win.loadURL(`${origin}/`);
      return;
    } catch (error) {
      if (quitting || win.isDestroyed()) throw error;
      report('renderer-load-failed', { reason: 'load-failed', code: 'LOAD_FAILED', stage: 'load', attempt });
      if (attempt >= 2) throw Object.assign(new Error('Window failed to load'), { code: 'LOAD_FAILED' });
      await new Promise(resolve => setTimeout(resolve, 400));
    }
  }
}

async function open() {
  await launchServer();
  win = new BrowserWindow({
    width: 1360, height: 900, minWidth: 760, minHeight: 560, show: false,
    backgroundColor: '#f7f9fc', autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      webSecurity: true, webviewTag: false, devTools: !app.isPackaged,
    },
  });
  configureSession(win.webContents, serverKey);
  win.webContents.on('render-process-gone', (_, details) => recoverRenderer(details));
  win.webContents.on('unresponsive', () => {
    if (unresponsive || smoke || quitting) return;
    unresponsive = true;
    report('renderer-unresponsive', { reason: 'unresponsive', stage: 'running' });
  });
  win.webContents.on('responsive', () => { unresponsive = false; });
  win.on('closed', () => { win = undefined; });
  await loadWithRetry();
  if (smoke) {
    await win.webContents.executeJavaScript(`window.addEventListener('spoke:capture', event => {
      event.stopImmediatePropagation();
      document.body.dataset.capture = 'ok';
    }, { capture: true, once: true })`);
    win.webContents.send('spoke:capture');
    const ok = await win.webContents.executeJavaScript(`(async () => {
      const response = await fetch('/__spoke/handoffs');
      for (let attempt = 0; attempt < 20 && !document.querySelector('#root > *'); attempt++)
        await new Promise(resolve => setTimeout(resolve, 100));
      return response.ok && (await response.json()).ok && !!document.querySelector('#root > *')
        && document.body.dataset.capture === 'ok' && typeof require === 'undefined' && typeof process === 'undefined';
    })()`);
    const denied = await fetch(`${origin}/`);
    app.exit(ok && denied.status === 403 ? 0 : 1);
    return;
  }
  installMenu();
  focus();
  if (app.isPackaged && existsSync(join(__dirname, 'updates.cjs'))) {
    require('./updates.cjs')(win, {
      onError: error => report('update-error', { reason: 'update-failed', code: typeof error?.code === 'string' ? error.code : null, stage: 'update' }),
    });
  }
}

process.on('uncaughtException', error => {
  report('uncaught-exception', { reason: 'uncaught', code: typeof error?.code === 'string' ? error.code : null, stage: 'main' });
  fail('Spoke encountered an unexpected error. Reopen Spoke; if it repeats, open the diagnostics folder from the Spoke menu.');
});

process.on('unhandledRejection', () => {
  report('uncaught-exception', { reason: 'unhandled-rejection', stage: 'main' });
});

app.on('child-process-gone', (_, details) => {
  if (smoke || quitting || details.type === 'Renderer') return;
  const types = { GPU: 'gpu', Utility: 'utility', Zygote: 'zygote', 'Sandbox helper': 'sandbox-helper' };
  report('child-process-gone', {
    reason: details.reason,
    exitCode: Number.isInteger(details.exitCode) ? details.exitCode : null,
    processType: types[details.type] ?? 'other',
    stage: 'running',
  });
});

app.enableSandbox();
if (!app.requestSingleInstanceLock()) app.exit(smoke ? 1 : 0);
else {
  app.on('second-instance', focus);
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    quitting = true;
    globalShortcut.unregisterAll();
    if (server?.connected) server.disconnect();
  });
  app.whenReady().then(open).catch(error => fail(startupMessage(error), 'app-start-failed', {
    reason: 'startup-failed',
    code: typeof error?.code === 'string' ? error.code : null,
    stage: 'start',
  }));
}
