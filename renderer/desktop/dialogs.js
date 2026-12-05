/* ImmoGestion Desktop — remplacements des boîtes de dialogue absentes d'Electron (window.prompt). */
(function () {
  'use strict';

  /** Boîte de saisie modale. Retourne une Promise : le texte saisi, ou null si annulé. */
  window.askText = function askText(label, options) {
    const opts = Object.assign({ password: false, title: 'ImmoGestion', okLabel: 'Valider' }, options);
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.style.cssText = 'position:fixed;inset:0;background:rgba(10,30,60,.45);z-index:20000;display:flex;align-items:center;justify-content:center;padding:1rem';
      const box = document.createElement('div');
      box.style.cssText = 'background:#fff;border-radius:12px;padding:1.4rem 1.5rem;width:100%;max-width:400px;box-shadow:0 20px 60px rgba(0,0,0,.3);font-family:inherit';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');

      const h = document.createElement('div');
      h.style.cssText = 'font-weight:600;font-size:15px;margin-bottom:.9rem;color:var(--text,#1A2B3C)';
      h.textContent = label;
      const input = document.createElement('input');
      input.type = opts.password ? 'password' : 'text';
      input.autocomplete = 'off';
      input.style.cssText = 'width:100%;padding:10px 12px;border:1px solid var(--border2,#A0BDD6);border-radius:8px;font-size:15px;box-sizing:border-box';
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;gap:.6rem;justify-content:flex-end;margin-top:1.1rem';
      const cancel = document.createElement('button');
      cancel.className = 'btn';
      cancel.textContent = 'Annuler';
      const ok = document.createElement('button');
      ok.className = 'btn p';
      ok.textContent = opts.okLabel;

      const done = (value) => { document.removeEventListener('keydown', onKey, true); overlay.remove(); resolve(value); };
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); done(null); }
        else if (e.key === 'Enter') { e.preventDefault(); done(input.value); }
      };
      cancel.onclick = () => done(null);
      ok.onclick = () => done(input.value);
      document.addEventListener('keydown', onKey, true);

      row.append(cancel, ok);
      box.append(h, input, row);
      overlay.appendChild(box);
      document.body.appendChild(overlay);
      input.focus();
    });
  };

  /** Pastille d'état de l'enregistrement en base (en bas à gauche). */
  let pill = null;
  window.showDbStatus = function showDbStatus(state, error) {
    if (!pill) {
      pill = document.createElement('div');
      pill.id = 'db-status';
      pill.style.cssText = 'position:fixed;left:12px;bottom:10px;z-index:9990;font-size:12px;padding:5px 11px;border-radius:999px;box-shadow:0 2px 8px rgba(0,0,0,.18);transition:opacity .4s;cursor:default;font-weight:500';
      document.body.appendChild(pill);
    }
    clearTimeout(pill._t);
    pill.onclick = null;
    pill.style.opacity = '1';
    if (state === 'saving') {
      pill.style.background = '#FEF3E2'; pill.style.color = '#BF6000';
      pill.textContent = '⏳ Enregistrement…'; pill.title = '';
    } else if (state === 'error') {
      pill.style.background = '#FDECEA'; pill.style.color = '#B71C1C'; pill.style.cursor = 'pointer';
      pill.textContent = '⚠ Non enregistré — cliquez pour réessayer';
      pill.title = error || '';
      pill.onclick = () => window.Desktop && window.Desktop.flush();
    } else {
      pill.style.background = '#E3F5EB'; pill.style.color = '#1B6E3C';
      pill.textContent = '✓ Enregistré'; pill.title = 'Données enregistrées dans SQL Server';
      pill._t = setTimeout(() => { pill.style.opacity = '0'; }, 2500);
    }
  };
})();
