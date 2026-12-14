const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const {
  getPageCount,
  extractPages,
  sanitizeFileName,
  buildOutputBaseName,
  uniqueOutputPath
} = require('./lib/qpdf');
const { validateSegments } = require('./lib/segment-rules');
const { createOpenPathGuard, friendlyQpdfError } = require('./lib/main-helpers');

const INDEX_HTML_PATH = path.join(__dirname, 'renderer', 'index.html');
const INDEX_HTML_URL = pathToFileURL(INDEX_HTML_PATH).href;

const openGuard = createOpenPathGuard();
let mainWindow = null;
let isSplitting = false;

function getQpdfOptions() {
  return {
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath
  };
}

function sendSplitProgress(sender, payload) {
  if (sender && !sender.isDestroyed()) {
    sender.send('pdf:split-progress', payload);
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 900,
    height: 680,
    minWidth: 760,
    minHeight: 560,
    frame: false,
    show: false,
    backgroundColor: '#FFF5F9',
    title: 'PDF分页器',
    icon: path.join(__dirname, 'assets', 'icon-256.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  // 禁止外部页面导航与新窗口，防止误将文件拖到非拖拽区导致界面被替换
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== INDEX_HTML_URL) {
      event.preventDefault();
    }
  });
  win.webContents.on('will-redirect', (event) => {
    event.preventDefault();
  });

  win.on('maximize', () => {
    if (!win.isDestroyed()) {
      win.webContents.send('window:maximized-change', true);
    }
  });
  win.on('unmaximize', () => {
    if (!win.isDestroyed()) {
      win.webContents.send('window:maximized-change', false);
    }
  });
  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  win.once('ready-to-show', () => win.show());
  win.loadFile(INDEX_HTML_PATH);
  mainWindow = win;
  return win;
}

function registerIpcHandlers() {
  // 窗口控制：最小化 / 最大化切换 / 关闭
  ipcMain.on('window:minimize', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
  });

  ipcMain.on('window:toggle-maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    if (win.isMaximized()) {
      win.unmaximize();
    } else {
      win.maximize();
    }
  });

  ipcMain.handle('window:is-maximized', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return Boolean(win && win.isMaximized());
  });

  ipcMain.on('window:close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });

  // 选择 PDF 文件
  ipcMain.handle('dialog:select-pdf', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(win, {
      title: '选择 PDF 文件',
      filters: [{ name: 'PDF 文件', extensions: ['pdf'] }],
      properties: ['openFile']
    });

    if (result.canceled || result.filePaths.length === 0) {
      return { ok: false, canceled: true };
    }
    return {
      ok: true,
      filePath: result.filePaths[0],
      fileName: path.basename(result.filePaths[0])
    };
  });

  // 读取 PDF 信息（总页数），支持带密码重试
  ipcMain.handle('pdf:inspect', async (_event, payload) => {
    const filePath = payload && payload.filePath;
    const password = payload && payload.password;
    if (!filePath || typeof filePath !== 'string') {
      return { ok: false, error: friendlyQpdfError({ error: 'invalid-path' }) };
    }

    const result = await getPageCount(filePath, password, getQpdfOptions());
    if (result.ok) {
      return {
        ok: true,
        fileName: path.basename(filePath),
        pageCount: result.pageCount
      };
    }
    return {
      ok: false,
      needPassword: Boolean(result.needPassword),
      error: friendlyQpdfError(result)
    };
  });

  // 按分段切分 PDF，带并发锁、真实总页数校验与逐段进度事件
  ipcMain.handle('pdf:split', async (event, payload) => {
    if (isSplitting) {
      return { ok: false, error: '正在切分中，请等待当前任务完成' };
    }

    const { filePath, password, outputDir, segments } = payload || {};
    if (!filePath || typeof filePath !== 'string') {
      return { ok: false, error: '参数不正确，请重新导入 PDF' };
    }

    isSplitting = true;
    try {
      const sender = event.sender;
      const qpdfOptions = getQpdfOptions();

      // 切分前校验原文件可读性与真实总页数，避免越界或失效文件产生半成品
      const inspectResult = await getPageCount(filePath, password, qpdfOptions);
      if (!inspectResult.ok) {
        return {
          ok: false,
          needPassword: Boolean(inspectResult.needPassword),
          error: inspectResult.needPassword
            ? '密码不正确，无法切分'
            : friendlyQpdfError(inspectResult)
        };
      }

      const check = validateSegments(segments, inspectResult.pageCount);
      if (!check.valid) {
        if (check.index >= 0) {
          sendSplitProgress(sender, {
            index: check.index,
            total: Array.isArray(segments) ? segments.length : 0,
            status: 'error',
            label: `第 ${check.index + 1} 段`
          });
        }
        return { ok: false, error: check.message, index: check.index };
      }

      const ext = path.extname(filePath);
      const baseName = sanitizeFileName(path.basename(filePath, ext), 60) || '未命名';
      const dir = typeof outputDir === 'string' && outputDir.trim()
        ? path.resolve(outputDir.trim())
        : path.join(path.dirname(filePath), `${baseName}_分页结果`);

      try {
        fs.mkdirSync(dir, { recursive: true });
      } catch (err) {
        return { ok: false, error: `无法创建输出文件夹：${err.message}` };
      }

      const files = [];
      const total = check.segments.length;
      for (let i = 0; i < total; i += 1) {
        const seg = check.segments[i];
        const defaultOutBase = `${baseName}_第${i + 1}段_第${seg.start}-${seg.end}页`;
        const outBase = buildOutputBaseName(seg.name, defaultOutBase);
        const outPath = uniqueOutputPath(dir, outBase, '.pdf');

        sendSplitProgress(sender, {
          index: i,
          total,
          status: 'processing',
          label: path.basename(outPath)
        });

        const result = await extractPages({
          inputPath: filePath,
          outputPath: outPath,
          startPage: seg.start,
          endPage: seg.end,
          password,
          qpdfOptions
        });

        if (!result.ok) {
          sendSplitProgress(sender, {
            index: i,
            total,
            status: 'error',
            label: path.basename(outPath)
          });
          return {
            ok: false,
            error: result.needPassword
              ? '密码不正确，无法切分'
              : `第 ${i + 1} 段切分失败：${friendlyQpdfError(result)}`,
            index: i,
            needPassword: Boolean(result.needPassword)
          };
        }

        sendSplitProgress(sender, {
          index: i,
          total,
          status: 'done',
          label: path.basename(outPath)
        });
        files.push({ path: outPath, label: path.basename(outPath) });
      }

      openGuard.recordSplitResult(dir, files.map((file) => file.path));
      return { ok: true, files, outputDir: dir };
    } finally {
      isSplitting = false;
    }
  });

  // 选择输出文件夹
  ipcMain.handle('dialog:choose-output', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(win, {
      title: '选择输出文件夹',
      properties: ['openDirectory', 'createDirectory']
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { ok: false, canceled: true };
    }
    return { ok: true, dir: result.filePaths[0] };
  });

  // 在资源管理器中打开本次切分的输出文件夹 / 输出文件（仅放行白名单路径）
  ipcMain.handle('shell:open-folder', async (_event, dir) => {
    if (!openGuard.isAllowedFolder(dir)) {
      return { ok: false, error: '仅允许打开本次切分的输出文件夹' };
    }
    const error = await shell.openPath(path.resolve(dir));
    return { ok: !error, error: error || undefined };
  });

  ipcMain.handle('shell:open-path', async (_event, target) => {
    if (!openGuard.isAllowedFile(target)) {
      return { ok: false, error: '仅允许打开本次切分生成的文件' };
    }
    const error = await shell.openPath(path.resolve(target));
    return { ok: !error, error: error || undefined };
  });
}

// 单实例锁：重复双击启动时聚焦已有窗口
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    registerIpcHandlers();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
