/**
 * Quantgent desktop: runs the trading engine inside the app and shows the website in a window.
 * - One copy at a time (two engines must never trade the same account).
 * - Closing the window while a bot runs keeps it trading from the tray; Quit stops everything cleanly.
 * - The window is connected with the admin token automatically; it only talks to 127.0.0.1.
 */
import { app, BrowserWindow, Tray, Menu, shell, nativeImage, dialog, Notification } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let win = null, tray = null, sup = null, server = null, base = '', quitting = false, toldTray = false;

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });

function icon(size) {
  const file = [path.join(HERE, '..', 'build', 'icon.png'), path.join(process.resourcesPath || '', 'icon.png')].find((f) => f && fs.existsSync(f));
  const img = file ? nativeImage.createFromPath(file) : nativeImage.createEmpty();
  return size && !img.isEmpty() ? img.resize({ width: size, height: size }) : img;
}

async function startEngine() {
  process.env.QUANTGENT_HOME ||= path.join(app.getPath('home'), '.quantgent');
  const { loadEnv } = await import('../src/home.js');
  loadEnv();
  const { loadAreas } = await import('../src/areas.js');
  const { Supervisor } = await import('../src/engine/supervisor.js');
  const { createServer, loadToken } = await import('../src/http.js');
  const areas = loadAreas();
  sup = new Supervisor({ areas });
  server = createServer(sup);
  const port = await new Promise((resolve, reject) => {
    const tryPort = (p) => { server.once('error', (e) => (e.code === 'EADDRINUSE' && p ? tryPort(0) : reject(e))); server.listen(p, '127.0.0.1', () => resolve(server.address().port)); };
    tryPort(Number(process.env.QUANTGENT_PORT || 8799));
  });
  base = `http://127.0.0.1:${port}`;
  for (const cfg of Object.values(areas)) if (cfg.enabled && cfg.autostart) await sup.start(cfg.id).catch((e) => { sup.rt[cfg.id].error = e.message; });
  return loadToken('admin');
}

const running = () => (sup ? sup.status().some((a) => a.running) : false);
async function quit() {
  quitting = true;
  try { await sup?.stopAll(); } catch { /* closing */ }
  try { server?.closeAllConnections?.(); server?.close(); } catch { /* closing */ }
  app.exit(0);
}

function createWindow(token) {
  win = new BrowserWindow({
    width: 1320, height: 920, minWidth: 380, minHeight: 500, title: 'Quantgent', icon: icon(), autoHideMenuBar: true,
    backgroundColor: '#faf9f7', show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(base)) { e.preventDefault(); shell.openExternal(url); } });
  win.on('close', (e) => {
    if (quitting || !running()) return;
    e.preventDefault(); win.hide(); // keep trading in the background
    if (!toldTray && Notification.isSupported()) { new Notification({ title: 'Quantgent is still trading', body: 'The bot keeps running in the background. Quit from the tray icon to stop it.' }).show(); toldTray = true; }
  });
  win.loadURL(`${base}/#token=${token}`);
}

function createTray() {
  tray = new Tray(icon(process.platform === 'darwin' ? 18 : 24));
  tray.setToolTip('Quantgent');
  const menu = () => Menu.buildFromTemplate([
    { label: 'Open Quantgent', click: () => { win.show(); win.focus(); } },
    { label: 'Stop all new trades', click: () => { sup.kill(null, 'desktop tray'); dialog.showMessageBox({ message: 'New trades are stopped in every mode. Open positions keep their stops.' }); } },
    { type: 'separator' },
    { label: 'Quit (stops the bots)', click: quit },
  ]);
  tray.setContextMenu(menu());
  tray.on('click', () => { win.isVisible() ? win.focus() : win.show(); });
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null);
  let token;
  try { token = await startEngine(); }
  catch (e) { dialog.showErrorBox('Quantgent could not start', e.stack || e.message); app.exit(1); return; }
  createWindow(token);
  try { createTray(); } catch { /* some Linux desktops have no tray */ }
  if (process.env.QUANTGENT_DESKTOP_SMOKE) { // used by the build check: prove the engine and page came up, then exit
    win.webContents.once('did-finish-load', async () => {
      const ok = await win.webContents.executeJavaScript('new Promise((r) => { const t = Date.now(); const k = () => (window.__qg && window.__qg.areas.length ? r(window.__qg.areas.map((a) => a.id).join(",")) : Date.now() - t > 20000 ? r("timeout") : setTimeout(k, 200)); k(); })');
      console.log('DESKTOP_SMOKE', base, ok);
      await quit();
    });
  }
});
app.on('activate', () => { if (win) win.show(); });
app.on('before-quit', (e) => { if (!quitting) { e.preventDefault(); quit(); } });
