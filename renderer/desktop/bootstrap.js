/* ImmoGestion Desktop — démarrage : charge SQL Server AVANT d'exécuter l'application.
 *
 * app.js lit `window.__PRELOADED_DB__` (rempli ici) au lieu de localStorage ; il est donc injecté
 * dynamiquement une fois les données arrivées. */
(function () {
  'use strict';

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = false;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Chargement impossible : ' + src));
      document.body.appendChild(s);
    });
  }

  function fatal(message) {
    const login = document.getElementById('login-page');
    if (login) login.style.display = 'none';
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;inset:0;z-index:30000;background:#F0F5FA;display:flex;align-items:center;justify-content:center;padding:1.5rem;font-family:Inter,sans-serif';
    box.innerHTML = '<div style="background:#fff;border-radius:14px;padding:2rem;max-width:520px;box-shadow:0 10px 40px rgba(0,0,0,.15)">' +
      '<h2 style="margin:0 0 .6rem;color:#B71C1C;font-size:18px">Impossible de charger les données</h2>' +
      '<p id="fatal-msg" style="color:#2D4A63;font-size:14px;line-height:1.5;margin:0 0 1.2rem;white-space:pre-wrap"></p>' +
      '<div style="display:flex;gap:.6rem;flex-wrap:wrap">' +
      '<button id="fatal-retry" style="padding:9px 16px;border:0;border-radius:8px;background:#0D47A1;color:#fff;font-size:14px;cursor:pointer">Réessayer</button>' +
      '<button id="fatal-setup" style="padding:9px 16px;border:1px solid #A0BDD6;border-radius:8px;background:#fff;color:#1A2B3C;font-size:14px;cursor:pointer">Configuration SQL Server…</button>' +
      '</div></div>';
    document.body.appendChild(box);
    box.querySelector('#fatal-msg').textContent = message;
    box.querySelector('#fatal-retry').onclick = () => location.reload();
    box.querySelector('#fatal-setup').onclick = () => window.immoDB.openSetup();
  }

  async function boot() {
    try {
      // Les sélecteurs de fichiers natifs passent par le téléchargement Electron (boîte « Enregistrer sous »)
      try { window.showSaveFilePicker = undefined; } catch (_) { /* rien */ }

      const res = await window.immoDB.loadAll();

      window.Desktop = window.DesktopStorage.create(window.immoDB, {
        getDB: () => DB,                                    // objet global défini par app.js
        getUser: () => { try { return currentUser ? currentUser.nom : null; } catch (_) { return null; } },
        onStatus: window.showDbStatus,
      });
      window.__PRELOADED_DB__ = window.Desktop.hydrate(res).db;   // null si base vide

      await loadScript('app.js');

      // Avant fermeture de la fenêtre / rechargement : tout enregistrer d'abord
      window.immoDB.onFlushRequest(() => window.Desktop.flush());
    } catch (err) {
      console.error(err);
      fatal(err && err.message ? err.message : String(err));
    }
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
