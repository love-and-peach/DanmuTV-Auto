const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const http = require('http');
let standalone = false;
if (app.isPackaged) {
  process.env.NODE_ENV = 'production';
  process.env.NEXT_TELEMETRY_DISABLED = '1';
  const manifest = require('../.next/required-server-files.json');
  if (manifest.config.output === 'standalone') {
    standalone = true;
    process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(manifest.config);
  }
}
const next = require('next');
const fs = require('fs');
const os = require('os');

const isDev = !app.isPackaged;
let mainWindow;
let nextApp;
let server;

// 设置应用名称和用户数据路径
app.setName('DanmuTV');
// Installed builds may live in a read-only directory. Electron Builder's
// portable launcher extracts its executable to a temporary directory.
const portableDir = process.env.PORTABLE_EXECUTABLE_DIR ||
  (standalone ? path.dirname(process.execPath) : '');
let userDataPath = path.join(app.getPath('appData'), 'DanmuTV-Auto');
if (app.isPackaged && portableDir) {
  const local = path.join(portableDir, 'UserData');
  try {
    fs.mkdirSync(local, { recursive: true });
    fs.accessSync(local, fs.constants.W_OK);
    userDataPath = local;
  } catch {
    console.warn('[DanmuTV] 便携目录不可写，改用应用数据目录');
  }
}
fs.mkdirSync(userDataPath, { recursive: true });
app.setPath('userData', userDataPath);

console.log('[DanmuTV] App name:', app.getName());
console.log('[DanmuTV] User data path:', app.getPath('userData'));

async function startNextServer() {
  nextApp = next({ dev: false, dir: path.join(__dirname, '..') });
  const handle = nextApp.getRequestHandler();
  await nextApp.prepare();
  server = http.createServer((req, res) => {
    const host = 'localhost:' + server.address().port;
    if (req.headers.host !== host ||
        (req.headers.origin && req.headers.origin !== 'http://' + host)) {
      res.writeHead(403).end();
      return;
    }
    return handle(req, res);
  });
  
  // 使用固定端口 39527,确保 localStorage 域名一致
  const FIXED_PORT = 39527;
  
  return new Promise((resolve, reject) => {
    // Register exactly one listening handler. The callback passed to a failed
    // listen() would otherwise also run on the retry and return the busy port.
    server.once('listening', () => resolve(server.address().port));
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.log(`[DanmuTV] Port ${FIXED_PORT} is in use, trying random port...`);
        // 如果固定端口被占用,使用随机端口
        server.once('error', reject);
        server.listen(0, 'localhost');
      } else {
        reject(err);
      }
    });
    
    server.listen(FIXED_PORT, 'localhost');
  });
}

async function createWindow() {
  let url = isDev ? 'http://localhost:3000' : `http://localhost:${await startNextServer()}`;
  
  // 确定 preload 脚本的正确路径
  const preloadPath = isDev 
    ? path.join(__dirname, 'preload.js')  // 开发模式：直接使用 electron 目录下的文件
    : path.join(__dirname, 'preload.js'); // 生产模式：打包后也在 electron 目录
  
  console.log('[DanmuTV] Preload script path:', preloadPath);
  console.log('[DanmuTV] Preload script exists:', fs.existsSync(preloadPath));
  
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: 'DanmuTV',
    backgroundColor: '#1a1a1a',
    autoHideMenuBar: true, // 自动隐藏菜单栏（按 Alt 键可显示）
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      preload: preloadPath, // 使用正确的 preload 路径
      // 使用默认 session (自动持久化到 userData)
      // partition 不设置,使用默认的持久化 session
    },
    icon: path.join(__dirname, '../public/logo.png'),
  });
  
  // 完全移除菜单栏（生产环境）
  if (!isDev) {
    mainWindow.setMenu(null);
  }
  
  // 获取默认 session
  const session = mainWindow.webContents.session;
  const storagePath = session.getStoragePath();
  
  console.log('[DanmuTV] Session persist:', session.isPersistent());
  console.log('[DanmuTV] Storage path:', storagePath);
  
  // 确保存储路径存在
  if (storagePath && !fs.existsSync(storagePath)) {
    fs.mkdirSync(storagePath, { recursive: true });
    console.log('[DanmuTV] Created storage directory');
  }
  
  // 保留浏览器的 Origin，让支持跨域的站点直接返回匹配的响应头。
  session.webRequest.onBeforeSendHeaders((details, callback) => {
    const { requestHeaders } = details;
    delete requestHeaders['Referer'];
    // 设置更通用的 User-Agent
    requestHeaders['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
    callback({ requestHeaders });
  });

  session.webRequest.onHeadersReceived((details, callback) => {
    const { responseHeaders } = details;
    // Electron 保留响应头原始大小写。已有授权时追加同名头会使 Chromium 拒绝 HLS。
    if (responseHeaders && /^https?:\/\//i.test(details.url) &&
        ['xhr', 'media'].includes(details.resourceType) &&
        ['GET', 'HEAD', 'OPTIONS'].includes(details.method) &&
        new URL(details.url).origin !== new URL(url).origin &&
        !Object.keys(responseHeaders).some(key => key.toLowerCase() === 'access-control-allow-origin')) {
      responseHeaders['Access-Control-Allow-Origin'] = ['*'];
      responseHeaders['Access-Control-Allow-Methods'] = ['GET, HEAD, OPTIONS'];
      responseHeaders['Access-Control-Allow-Headers'] = ['*'];
    }
    callback({ responseHeaders });
  });
  
  mainWindow.webContents.on('will-navigate', (event, target) => {
    if (new URL(target).origin !== new URL(url).origin) event.preventDefault();
  });
  mainWindow.loadURL(url);
  
  // 监听全屏状态变化
  mainWindow.on('enter-full-screen', () => {
    mainWindow.webContents.send('fullscreen-changed', true);
  });
  
  mainWindow.on('leave-full-screen', () => {
    mainWindow.webContents.send('fullscreen-changed', false);
  });
  
  // 仅在开发模式下打开开发者工具
  if (isDev) {
    mainWindow.webContents.openDevTools();
  }
  
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) require('electron').shell.openExternal(url);
    return { action: 'deny' };
  });
}

// IPC 处理程序 - 选择保存目录
ipcMain.handle('select-directory', async (event, defaultPath) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory'],
    defaultPath: defaultPath || path.join(os.homedir(), 'Desktop', 'danmu'),
  });
  
  if (result.canceled) {
    return null;
  }
  return result.filePaths[0];
});

// IPC 处理程序 - 保存文件
ipcMain.handle('save-file', async (event, { filePath, data }) => {
  try {
    // 确保目录存在
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    
    // 写入文件
    fs.writeFileSync(filePath, data);
    return { success: true, filePath };
  } catch (error) {
    console.error('Save file error:', error);
    return { success: false, error: error.message };
  }
});

// IPC 处理程序 - 获取桌面路径（兼容 OneDrive）
ipcMain.handle('get-desktop-path', async () => {
  // 优先检查 OneDrive 桌面路径
  const oneDriveDesktop = path.join(os.homedir(), 'OneDrive', '桌面');
  if (fs.existsSync(oneDriveDesktop)) {
    return oneDriveDesktop;
  }
  
  // 检查英文 OneDrive Desktop
  const oneDriveDesktopEn = path.join(os.homedir(), 'OneDrive', 'Desktop');
  if (fs.existsSync(oneDriveDesktopEn)) {
    return oneDriveDesktopEn;
  }
  
  // 检查中文桌面
  const desktopCn = path.join(os.homedir(), '桌面');
  if (fs.existsSync(desktopCn)) {
    return desktopCn;
  }
  
  // 默认英文 Desktop
  return path.join(os.homedir(), 'Desktop');
});

// IPC 处理程序 - 设置全屏
ipcMain.handle('set-fullscreen', async (event, flag) => {
  if (mainWindow) {
    mainWindow.setFullScreen(flag);
    return mainWindow.isFullScreen();
  }
  return false;
});

// IPC 处理程序 - 获取全屏状态
ipcMain.handle('is-fullscreen', async () => {
  if (mainWindow) {
    return mainWindow.isFullScreen();
  }
  return false;
});

// Acquire the lock after choosing the profile, before opening a second port.
// Changing the port would give this window a different localStorage origin.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.whenReady().then(createWindow);
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('before-quit', () => { if (server) server.close(); });
}
