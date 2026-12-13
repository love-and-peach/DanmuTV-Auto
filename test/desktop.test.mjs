import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import path from 'node:path';

// Run the real entry point with a window and profile isolated from the desktop.
function launch(primary) {
  const calls = [];
  const app = Object.assign(new EventEmitter(), {
    isPackaged: false,
    setName() {},
    getName: () => 'DanmuTV',
    getPath: () => 'test-profile',
    setPath: (name) => calls.push(name),
    requestSingleInstanceLock() { calls.push('lock'); return primary; },
    quit: () => calls.push('quit'),
    whenReady: () => Promise.resolve(),
  });
  const win = Object.assign(new EventEmitter(), {
    webContents: Object.assign(new EventEmitter(), {
      session: {
        getStoragePath() {}, isPersistent() { return true; },
        webRequest: { onBeforeSendHeaders() {}, onHeadersReceived() {} },
      },
      openDevTools() {}, setWindowOpenHandler() {},
    }),
    loadURL: () => calls.push('load'),
    isDestroyed: () => false, isMinimized: () => true,
    restore: () => calls.push('restore'), focus: () => calls.push('focus'),
  });
  const modules = {
    electron: { app, BrowserWindow: class { constructor() { return win; } }, ipcMain: { handle() {} } },
    fs: { mkdirSync() {}, existsSync() { return true; } }, path,
  };
  const entry = readFileSync(new URL('../electron/main.js', import.meta.url), 'utf8');
  runInNewContext('(function(){' + entry + '\n})()', {
    process: { env: {} }, require: name => modules[name], __dirname: 'test',
  });
  return { calls, app };
}

test('second launch quits before loading another window or creating another origin', async () => {
  const { calls } = launch(false);
  await Promise.resolve();
  assert.deepEqual(calls, ['userData', 'lock', 'quit']);
});

test('second launch restores and focuses the original minimized window', async () => {
  const { app, calls } = launch(true);
  await Promise.resolve();
  app.emit('second-instance');
  assert.deepEqual(calls, ['userData', 'lock', 'load', 'restore', 'focus']);
});
