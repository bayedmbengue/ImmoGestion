'use strict';
const { app, BrowserWindow, Menu, ipcMain, shell, session, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const config = require('./src/main/config');
const { Database, friendlyError } = require('./src/main/db');

let win = null;
let db = null;
let appLoaded = false;      // true quand index.html (l'application) est affichée
let allowClose = false;
let setupState = { cfg: null, error: null };

app.setAppUserModelId('sn.immogestion.desktop');

// Une seule instance : évite deux fenêtres qui écrivent en même temps depuis le même poste
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
}

// ── Zoom : automatique par défaut ; si l'utilisateur agrandit/réduit, son choix est mémorisé ──
const statePath = () => path.join(app.getPath('userData'), 'window-state.json');
const loadState = () => { try { return JSON.parse(fs.readFileSync(statePath(), 'utf8')); } catch { return {}; } };
const saveState = (patch) => { try { fs.writeFileSync(statePath(), JSON.stringify({ ...loadState(), ...patch })); } catch { /* sans gravité */ } };
let manualZoom = null; // null = automatique

/** Zoom automatique : l'interface est dessinée pour ~820 px de hauteur utile. */
function fitZoom() {
  if (!win || win.isDestroyed()) return;
  const h = win.getContentSize()[1];
  const z = Math.min(1, Math.max(0.8, h / 820));
  win.webContents.setZoomFactor(Math.round(z * 100) / 100);
}
function applyZoom() {
  if (!win || win.isDestroyed()) return;
  if (manualZoom) win.webContents.setZoomFactor(manualZoom); else fitZoom();
}
function setManualZoom(z) {
  manualZoom = z === null ? null : Math.min(1.6, Math.max(0.5, Math.round(z * 100) / 100));
  saveState({ zoom: manualZoom });
  applyZoom();
}
const stepZoom = (delta) => { if (win && !win.isDestroyed()) setManualZoom(win.webContents.getZoomFactor() + delta); };

const isAppFrame = (e) => win && !win.isDestroyed() && e.sender === win.webContents;

// ───────────────────────── Fenêtre ─────────────────────────

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1100, minHeight: 700,
    title: 'ImmoGestion', backgroundColor: '#F0F5FA', show: false,
    icon: path.join(__dirname, 'renderer', 'LOGO.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.once('ready-to-show', () => win.show());
  manualZoom = loadState().zoom || null;
  win.webContents.on('did-finish-load', applyZoom);
  win.on('resize', applyZoom);
  win.webContents.on('zoom-changed', (_e, dir) => stepZoom(dir === 'in' ? 0.1 : -0.1)); // Ctrl + molette

  // Fenêtres d'impression / aperçus (window.open('') + document.write) : autorisées, sans accès Node.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!url || url === 'about:blank') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1100, height: 820, autoHideMenuBar: true, title: 'ImmoGestion',
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
        },
      };
    }
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // L'application ne doit jamais naviguer hors de ses propres fichiers
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) e.preventDefault();
  });

  win.on('close', async (e) => {
    if (allowClose || !appLoaded) return;
    e.preventDefault();
    await flushRenderer();
    allowClose = true;
    win.close();
  });
  win.on('closed', () => { win = null; });
}

function showSetup(cfg, error) {
  setupState = { cfg, error: error || null };
  appLoaded = false;
  win.loadFile(path.join(__dirname, 'renderer', 'setup.html'));
}

function showApp() {
  appLoaded = true;
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

/** Demande au renderer d'enregistrer ce qui est en attente, puis attend sa confirmation (6 s max). */
function flushRenderer(timeoutMs = 6000) {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed() || !appLoaded) return resolve();
    const done = () => { clearTimeout(timer); ipcMain.removeListener('app:flushDone', onDone); resolve(); };
    const onDone = (e) => { if (isAppFrame(e)) done(); };
    const timer = setTimeout(done, timeoutMs);
    ipcMain.on('app:flushDone', onDone);
    win.webContents.send('app:flush');
  });
}

// ───────────────────────── Démarrage ─────────────────────────

async function start() {
  const loaded = config.loadConfig();
  if (!loaded) return showSetup(null, null);
  const d = new Database(loaded.cfg);
  try {
    await d.initialize();
    db = d;
    showApp();
  } catch (err) {
    await d.close();
    showSetup(loaded.cfg, err.message);
  }
}

// ───────────────────────── IPC : données ─────────────────────────

ipcMain.handle('db:loadAll', async (e) => {
  if (!isAppFrame(e) || !db) throw new Error('Base de données non connectée.');
  return db.loadAll();
});

ipcMain.handle('db:apply', async (e, changes, by) => {
  if (!isAppFrame(e) || !db) return { ok: false, error: 'Base de données non connectée.' };
  try {
    await db.applyChanges(changes, by);
    return { ok: true };
  } catch (err) {
    console.error('[db:apply]', err);
    return { ok: false, error: friendlyError(err) };
  }
});

ipcMain.handle('app:info', (e) => {
  if (!isAppFrame(e)) return null;
  const c = db && db.cfg;
  return {
    version: app.getVersion(),
    server: c ? `${c.server}${c.instance ? '\\' + c.instance : ':' + (c.port || 1433)}` : '',
    database: c ? c.database : '',
  };
});

ipcMain.handle('app:openSetup', async (e) => {
  if (!isAppFrame(e)) return;
  await flushRenderer();
  const loaded = config.loadConfig();
  if (db) { await db.close(); db = null; }
  showSetup(loaded && loaded.cfg, null);
});

// ───────────────────────── IPC : écran de configuration ─────────────────────────

function cleanCfg(input) {
  const s = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
  const cfg = {
    server: s(input.server, 255), instance: s(input.instance, 128), database: s(input.database, 128) || 'ImmoGestion',
    port: Number(input.port) || 1433, authType: input.authType === 'windows' ? 'windows' : 'sql',
    user: s(input.user, 128), password: String(input.password || ''), domain: s(input.domain, 128),
    encrypt: input.encrypt !== false, trustServerCertificate: input.trustServerCertificate !== false,
  };
  // mot de passe non ressaisi : on conserve celui déjà enregistré
  if (!cfg.password && input.keepPassword && setupState.cfg) cfg.password = setupState.cfg.password || '';
  return cfg;
}

ipcMain.handle('setup:state', (e) => {
  if (!isAppFrame(e)) return null;
  return { config: config.publicView(setupState.cfg), error: setupState.error };
});

ipcMain.handle('setup:test', async (e, input) => {
  if (!isAppFrame(e)) return { ok: false, error: 'Appel non autorisé.' };
  return Database.test(cleanCfg(input || {}));
});

ipcMain.handle('setup:save', async (e, input) => {
  if (!isAppFrame(e)) return { ok: false, error: 'Appel non autorisé.' };
  const cfg = cleanCfg(input || {});
  const d = new Database(cfg);
  try {
    await d.initialize();           // crée la base et les tables si nécessaire
  } catch (err) {
    await d.close();
    return { ok: false, error: err.message };
  }
  if (db) await db.close();
  db = d;
  const { encrypted } = config.saveConfig(cfg);
  showApp();
  return { ok: true, encrypted };
});

// ───────────────────────── Menu ─────────────────────────

function buildMenu() {
  const reloadData = async () => {
    await flushRenderer();
    if (win && appLoaded) win.webContents.reload();
  };
  const template = [
    {
      label: 'Fichier',
      submenu: [
        { label: 'Recharger les données depuis la base', accelerator: 'F5', click: reloadData },
        { label: 'Configuration SQL Server…', click: () => ipcMain.emit('menu:setup') },
        { type: 'separator' },
        { role: 'quit', label: 'Quitter' },
      ],
    },
    { label: 'Édition', submenu: [
      { role: 'undo', label: 'Annuler' }, { role: 'redo', label: 'Rétablir' }, { type: 'separator' },
      { role: 'cut', label: 'Couper' }, { role: 'copy', label: 'Copier' }, { role: 'paste', label: 'Coller' },
      { role: 'selectAll', label: 'Tout sélectionner' },
    ] },
    { label: 'Affichage', submenu: [
      { id: 'zoom-in', label: 'Agrandir', accelerator: 'CmdOrCtrl+=', click: () => stepZoom(0.1) },
      { label: 'Agrandir (Ctrl +)', accelerator: 'CmdOrCtrl+Plus', visible: false, click: () => stepZoom(0.1) },
      { id: 'zoom-out', label: 'Réduire', accelerator: 'CmdOrCtrl+-', click: () => stepZoom(-0.1) },
      { id: 'zoom-100', label: 'Taille normale (100 %)', accelerator: 'CmdOrCtrl+0', click: () => setManualZoom(1) },
      { id: 'zoom-auto', label: 'Ajuster automatiquement à l\'écran', click: () => setManualZoom(null) },
      { type: 'separator' }, { role: 'togglefullscreen', label: 'Plein écran' },
      ...(app.isPackaged ? [] : [{ type: 'separator' }, { role: 'toggleDevTools', label: 'Outils de développement' }]),
    ] },
    { label: 'Aide', submenu: [
      { label: 'À propos de ImmoGestion', click: () => dialog.showMessageBox(win, {
        type: 'info', title: 'ImmoGestion', message: `ImmoGestion ${app.getVersion()}`,
        detail: db ? `Base : ${db.cfg.database} sur ${db.cfg.server}${db.cfg.instance ? '\\' + db.cfg.instance : ''}` : 'Non connecté',
      }) },
    ] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
ipcMain.on('menu:setup', async () => {
  await flushRenderer();
  const loaded = config.loadConfig();
  if (db) { await db.close(); db = null; }
  if (win) showSetup(loaded && loaded.cfg, null);
});

// ───────────────────────── Cycle de vie ─────────────────────────

app.whenReady().then(() => {
  // Aucune permission navigateur (caméra, géolocalisation…) n'est accordée
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  buildMenu();
  createWindow();
  start();
});

app.on('window-all-closed', async () => {
  if (db) await db.close();
  app.quit();
});
