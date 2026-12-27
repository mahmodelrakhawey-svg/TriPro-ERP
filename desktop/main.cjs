/**
 * ==============================================================================
 * TriPro ERP - Desktop Standalone Runner (Electron Native Window)
 * ==============================================================================
 */

const { app, BrowserWindow, Menu, session, shell, ipcMain, screen } = require('electron');
const path = require('path');
const http = require('http');
const fs = require('fs');
const os = require('os');

// ✅ تحديد مجلد userData مخصص وقابل للكتابة أولاً قبل طلب القفل الأحادي
const userDataPath = path.join(os.homedir(), 'AppData', 'Roaming', 'TriProERP');
try { fs.mkdirSync(userDataPath, { recursive: true }); } catch (_) {}
app.setPath('userData', userDataPath);

// ✅ التأكد من تشغيل نسخة واحدة فقط من التطبيق لمنع تعارض الكاش والملفات
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  console.log('[TriPro] نسخة أخرى من التطبيق تعمل بالفعل في الخلفية.');
  app.quit();
  process.exit(0);
}

// ✅ تعطيل GPU disk cache لمنع أخطاء Chromium
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');

// تعطيل تحذيرات بيئة التطوير
process.env['ELECTRON_DISABLE_SECURITY_WARNINGS'] = 'true';

let mainWindow = null;
let localServer = null;
const { execSync } = require('child_process');

// ✅ يقتل أي عملية سابقة عالقة على المنفذ مع حماية العملية الحالية
function killPort(port) {
  try {
    const out = execSync(`netstat -ano | findstr :${port}`, { encoding: 'utf8', timeout: 3000, stdio: ['pipe', 'pipe', 'ignore'] });
    out.trim().split('\n').forEach(line => {
      const parts = line.trim().split(/\s+/);
      const pid = parts[parts.length - 1];
      if (pid && /^\d+$/.test(pid)) {
        const numPid = parseInt(pid, 10);
        // حماية العملية الحالية وعملية cmd الأب والنظام
        if (numPid > 4 && numPid !== process.pid && numPid !== process.ppid) {
          try { execSync(`taskkill /F /PID ${numPid}`, { stdio: 'ignore', timeout: 2000 }); } catch (_) {}
        }
      }
    });
  } catch (_) {}
}

function getDistPath() {
  const candidates = [
    path.join(__dirname, '../dist'),
    path.join(app.getAppPath(), 'dist'),
    path.join(process.resourcesPath || '', 'app.asar', 'dist'),
    path.join(process.resourcesPath || '', 'dist')
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return path.join(__dirname, '../dist');
}

function createHttpHandler() {
  const distPath = getDistPath();
  const normalizedDist = path.resolve(distPath);
  const mimeTypes = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2'
  };

  return (req, res) => {
    let rawPath = req.url.split('?')[0];
    let decodedPath = '';
    try {
      decodedPath = decodeURIComponent(rawPath);
    } catch (_) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    if (decodedPath === '/' || !decodedPath) decodedPath = '/index.html';

    // حماية ضد Path Traversal: التأكد الصارم من أن المسار داخل مجلد dist حصراً
    const safePath = path.normalize(decodedPath).replace(/^(\.\.[\/\\])+/, '');
    let filePath = path.resolve(normalizedDist, '.' + (safePath.startsWith('/') || safePath.startsWith('\\') ? safePath : '/' + safePath));

    if (!filePath.startsWith(normalizedDist)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden: Access Denied');
      return;
    }

    // تقييد CORS للبيئة المحلية فقط ومنع استغلاله عبر صفحات ويب خارجية
    const origin = req.headers.origin || '';
    const isLocalOrigin = !origin || origin.includes('127.0.0.1') || origin.includes('localhost');
    const corsHeaders = isLocalOrigin && origin ? { 'Access-Control-Allow-Origin': origin } : {};

    // إذا لم يكن الملف موجوداً:
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      // إذا كان الطلب لملف استاتيكي مفقود (ملف JS أو CSS أو صورة)، نرجع 404 لمنع إعادة توجيهه لـ index.html وانهيار الجافاسكربت
      const ext = path.extname(decodedPath);
      if (decodedPath.startsWith('/assets/') || ext) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...corsHeaders });
        res.end('Asset not found');
        return;
      }
      // للمسارات التوجيهية لـ SPA فقط، يتم توجيهها لـ index.html
      filePath = path.join(normalizedDist, 'index.html');
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = mimeTypes[ext] || 'application/octet-stream';
    fs.readFile(filePath, (err, content) => {
      if (err) { res.writeHead(404, corsHeaders); res.end('Not found'); return; }
      res.writeHead(200, { 'Content-Type': contentType, ...corsHeaders });
      res.end(content);
    });
  };
}

function startLocalDistServer() {
  const FIXED_PORT = 13731;

  // تنظيف أي عملية سابقة عالقة
  killPort(FIXED_PORT);

  return new Promise((resolve) => {
    let resolved = false;
    const safeResolve = (port) => {
      if (!resolved) {
        resolved = true;
        resolve(port);
      }
    };

    const handler = createHttpHandler();
    localServer = http.createServer(handler);

    localServer.on('error', (err) => {
      console.log(`[TriPro] Server notification (${err.code}), using available port...`);
      try { localServer.close(); } catch (_) {}
      const fallback = http.createServer(handler);
      fallback.listen(0, '127.0.0.1', () => {
        localServer = fallback;
        safeResolve(fallback.address().port);
      });
    });

    localServer.listen(FIXED_PORT, '127.0.0.1', () => {
      safeResolve(FIXED_PORT);
    });

    // صمام أمان زمني لضمان عدم تعليق التحميل
    setTimeout(() => {
      if (!resolved && localServer && localServer.address()) {
        safeResolve(localServer.address().port || FIXED_PORT);
      }
    }, 2500);
  });
}


async function createWindow() {
  const args = process.argv.slice(1);
  const exeName = path.basename(process.execPath).toLowerCase();
  
  // هل يعمل التطبيق في وضع الكاشير المستقل؟
  // يُفعل تلقائياً إذا كان اسم الملف التنفيذي يحتوي على pos (مثل TriPro-POS.exe)
  // أو تم تمرير المعامل --pos أو --retail-pos أو --restaurant-pos
  const isRestaurantPos = args.some(arg => arg.toLowerCase().includes('restaurant'));
  const isRetailPos = args.some(arg => arg.toLowerCase().includes('retail'));
  const isPos = args.some(arg => arg.toLowerCase().includes('pos')) || 
                exeName.includes('pos');

  const primaryDisplay = screen.getPrimaryDisplay();
  const workArea = primaryDisplay?.workAreaSize || { width: 1366, height: 768 };
  const initialWidth = isPos ? workArea.width : Math.min(1400, workArea.width);
  const initialHeight = isPos ? workArea.height : Math.min(900, workArea.height);

  mainWindow = new BrowserWindow({
    width: initialWidth,
    height: initialHeight,
    minWidth: Math.min(800, workArea.width),
    minHeight: Math.min(540, workArea.height),
    show: true,
    backgroundColor: '#0f172a',
    title: isPos ? 'TriPro POS - نقطة بيع التجزئة السريعة والكاشير' : 'TriPro ERP - نظام إدارة وتخطيط المؤسسات المتكامل',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      preload: path.join(__dirname, 'preload.cjs')
    }
  });

  if (isPos) {
    mainWindow.maximize();
  }

  Menu.setApplicationMenu(null);

  // زر F12 لفتح أدوات المطور عند الحاجة (معطل في وضع الكاشير لحماية أجهزة الفروع إلا إذا فُعّل صراحةً)
  const allowDevTools = !isPos || process.env.TRIPRO_ENABLE_DEVTOOLS === '1';
  mainWindow.webContents.on('before-input-event', (event, input) => {
    const isDevToolsShortcut =
      input.key === 'F12' ||
      ((input.control || input.meta) && input.shift && input.key.toUpperCase() === 'I');

    if (isDevToolsShortcut && input.type === 'keyDown') {
      if (allowDevTools) {
        mainWindow.webContents.toggleDevTools();
      }
      event.preventDefault();
    }
  });

  const port = await startLocalDistServer();

  // 🛡️ صمام أمان Electron: السماح بنوافذ الطباعة والنوافذ المحلية الداخلية، وتوجيه الروابط الخارجية فقط للمتصفح الافتراضي
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const isBlankOrPrintPopup = !url || url === 'about:blank' || url.startsWith('blob:');
    const isLocalAppUrl =
      url.startsWith(`http://127.0.0.1:${port}`) ||
      url.startsWith(`http://localhost:${port}`);

    if (isBlankOrPrintPopup || isLocalAppUrl) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            webSecurity: true
          }
        }
      };
    }

    if (url.startsWith('https:') || url.startsWith('http:')) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });

  // 🛡️ حماية التنقل الداخلي (Navigation Guard): منع توجيه النافذة الرئيسية لأي نطاق خارجي
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`http://127.0.0.1:${port}`) && !url.startsWith(`http://localhost:${port}`)) {
      event.preventDefault();
      shell.openExternal(url).catch(() => {});
    }
  });

  const initialUrl = isRestaurantPos 
    ? `http://127.0.0.1:${port}/index.html#/pos`
    : (isPos || isRetailPos)
    ? `http://127.0.0.1:${port}/index.html#/retail-pos` 
    : `http://127.0.0.1:${port}/index.html`;

  // معالجة أخطاء فشل التحميل وإعادة المحاولة تلقائياً
  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
    console.warn(`[TriPro] فشل تحميل الصفحة (${errorCode}: ${errorDescription}) على ${validatedURL}، جاري إعادة المحاولة...`);
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.loadURL(initialUrl).catch(() => {});
      }
    }, 1500);
  });

  mainWindow.webContents.on('render-process-gone', (event, details) => {
    console.error('[TriPro] توقفت عملية العرض:', details.reason);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.reload();
    }
  });

  mainWindow.loadURL(initialUrl);

  mainWindow.on('closed', () => {
    mainWindow = null;
    if (localServer) {
      try { localServer.close(); } catch (_) {}
    }
  });
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  // 🛡️ السماح فقط بالأذونات الضرورية لـ TriPro ERP (إشعارات، وسائط، نسخ ولصق، شاشة كاملة، ومنافذ الميزان التسلسلي) ورفض أي أذونات غير مصرح بها
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    const allowedPermissions = ['notifications', 'media', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'serial'];
    callback(allowedPermissions.includes(permission));
  });

  // ⚖️ دعم ربط الميزان الإلكتروني (Web Serial API) داخل تطبيق سطح المكتب للكاشير فقط من النطاق المحلي
  session.defaultSession.setDevicePermissionHandler((details) => {
    if (details.deviceType === 'serial') {
      const origin = details.origin || '';
      return origin.startsWith('http://127.0.0.1') || origin.startsWith('http://localhost');
    }
    return false;
  });

  session.defaultSession.on('select-serial-port', (event, portList, _webContents, callback) => {
    event.preventDefault();
    if (portList && portList.length > 0) {
      callback(portList[0].portId);
    } else {
      callback('');
    }
  });

  // 🖨️ جلب قائمة الطابعات المعرّفة في نظام التشغيل
  ipcMain.handle('get-printers', async (event) => {
    try {
      const printers = await event.sender.getPrintersAsync();
      return { success: true, printers };
    } catch (err) {
      return { success: false, printers: [], error: err?.message || 'Failed to get printers' };
    }
  });

  // 🖨️ الطباعة الصامتة المباشرة بدون نافذة اختيار الطابعة (للكاشير POS)
  ipcMain.handle('silent-print', async (event, options = {}) => {
    let printWin = null;
    try {
      const sender = event.sender;
      if (!sender || sender.isDestroyed()) {
        return { success: false, error: 'Window is not available' };
      }

      const printers = await sender.getPrintersAsync();
      if (!printers || printers.length === 0) {
        return { success: false, error: 'No printers installed' };
      }

      const rawOpts = options && typeof options === 'object' ? { ...options } : {};
      const receiptHtml = typeof rawOpts.html === 'string' && rawOpts.html.trim().length > 0 ? rawOpts.html : null;
      delete rawOpts.html;

      const hasCustomPageSize = Boolean(rawOpts.pageSize);
      const printOptions = {
        silent: true,
        printBackground: true,
        ...(hasCustomPageSize ? {} : { usePrinterDefaultPageSize: true }),
        margins: { marginType: 'none' },
        ...rawOpts
      };

      let targetContents = sender;
      if (receiptHtml) {
        printWin = new BrowserWindow({
          show: false,
          width: 420,
          height: 900,
          backgroundColor: '#ffffff',
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true
          }
        });
        await printWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(receiptHtml));
        await new Promise((resolve) => setTimeout(resolve, 80));
        targetContents = printWin.webContents;
      }

      return await new Promise((resolve) => {
        targetContents.print(printOptions, (success, failureReason) => {
          if (success) {
            resolve({ success: true });
          } else {
            resolve({ success: false, error: failureReason || 'Silent print failed' });
          }
        });
      });
    } catch (err) {
      return { success: false, error: err?.message || 'Silent print exception' };
    } finally {
      if (printWin && !printWin.isDestroyed()) {
        try { printWin.destroy(); } catch (_) {}
      }
    }
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (localServer) {
    try { localServer.close(); } catch (_) {}
  }
  if (process.platform !== 'darwin') app.quit();
});
