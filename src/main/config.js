'use strict';
const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

const FILE = 'db-config.json';
const userPath = () => path.join(app.getPath('userData'), FILE);
/** Fichier machine (déploiement par le service informatique) : %PROGRAMDATA%\ImmoGestion\db-config.json */
const sharedPath = () => (process.env.PROGRAMDATA ? path.join(process.env.PROGRAMDATA, 'ImmoGestion', FILE) : null);

const DEFAULTS = {
  server: 'localhost', port: 1433, instance: '', database: 'ImmoGestion',
  authType: 'sql', user: '', password: '', domain: '',
  encrypt: true, trustServerCertificate: true,
};

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

/** Charge la configuration (utilisateur d'abord, puis fichier machine). null si aucune. */
function loadConfig() {
  let raw = readJson(userPath());
  let source = 'user';
  if (!raw) {
    const sp = sharedPath();
    raw = sp ? readJson(sp) : null;
    source = 'shared';
  }
  if (!raw) return null;
  const cfg = { ...DEFAULTS, ...raw };
  if (raw.passwordEnc) {
    try {
      cfg.password = safeStorage.decryptString(Buffer.from(raw.passwordEnc, 'base64'));
    } catch {
      cfg.password = ''; // coffre indisponible / autre utilisateur Windows : l'utilisateur ressaisira
    }
  }
  if (raw.passwordPlain) cfg.password = raw.passwordPlain;
  delete cfg.passwordEnc;
  delete cfg.passwordPlain;
  return { cfg, source };
}

/** Enregistre la configuration ; le mot de passe est chiffré par le coffre du système si possible. */
function saveConfig(cfg) {
  const out = { ...DEFAULTS, ...cfg };
  const password = out.password || '';
  delete out.password;
  let encrypted = false;
  if (password && safeStorage.isEncryptionAvailable()) {
    out.passwordEnc = safeStorage.encryptString(password).toString('base64');
    encrypted = true;
  } else if (password) {
    out.passwordPlain = password; // dernier recours (poste sans coffre) — signalé dans l'interface
  }
  fs.mkdirSync(path.dirname(userPath()), { recursive: true });
  fs.writeFileSync(userPath(), JSON.stringify(out, null, 2), { mode: 0o600 });
  return { encrypted };
}

function clearConfig() {
  try { fs.unlinkSync(userPath()); } catch { /* rien */ }
}

/** Version sans mot de passe, destinée à l'affichage dans le formulaire. */
function publicView(cfg) {
  const c = { ...DEFAULTS, ...(cfg || {}) };
  c.hasPassword = !!c.password;
  delete c.password;
  return c;
}

module.exports = { loadConfig, saveConfig, clearConfig, publicView, DEFAULTS, userPath };
