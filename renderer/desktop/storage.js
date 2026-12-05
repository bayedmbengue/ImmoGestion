/* ImmoGestion Desktop — couche de persistance vers SQL Server.
 *
 * L'application travaille toujours sur l'objet global `DB` en mémoire (comme avant).
 * Ce module remplace localStorage : au démarrage il charge SQL Server dans `DB`, et à chaque
 * dbSave() il compare `DB` à ce qui est déjà en base et n'envoie QUE les lignes modifiées,
 * ajoutées ou supprimées (une seule transaction côté serveur : tout ou rien).
 *
 * Fichier universel : utilisable dans le navigateur (window.DesktopStorage) et sous Node (tests).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DesktopStorage = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const PARAMS_KEY = 'params';
  const EXTRA_PREFIX = 'db:';
  const APP_PREFIX = 'app:';
  const DEBOUNCE_MS = 300;

  function create(api, options) {
    const opts = Object.assign({ getDB: null, getUser: () => null, onStatus: () => {} }, options);

    let meta = { byId: [], replaceAll: [], appendOnly: [] };
    const sent = {};          // byId : { coll: Map(id -> json) } = état connu de la base
    const sentReplace = {};   // replaceAll : { coll: json du tableau entier }
    const sentKV = new Map(); // Parametres : cle -> json
    const settings = new Map(); // réglages applicatifs (licence, …) lisibles en synchrone
    let timer = null;
    let chain = Promise.resolve();
    let lastError = null;

    // ────────────── Chargement ──────────────

    /** Transforme le résultat brut de SQL Server en objet `DB` + réglages. */
    function hydrate(res) {
      meta = Object.assign({ byId: [], replaceAll: [], appendOnly: [] }, res.meta);
      const db = {};
      let hasData = false;

      for (const name of meta.byId) {
        const rows = (res.collections && res.collections[name]) || [];
        db[name] = rows.map((r) => JSON.parse(r.json));
        sent[name] = new Map(rows.map((r) => [String(r.id), r.json]));
        if (rows.length) hasData = true;
      }
      for (const name of meta.replaceAll) {
        const rows = (res.collections && res.collections[name]) || [];
        db[name] = rows.map((r) => JSON.parse(r.json));
        sentReplace[name] = JSON.stringify(db[name]);
        if (rows.length) hasData = true;
      }
      for (const [key, value] of Object.entries(res.kv || {})) {
        sentKV.set(key, value);
        if (key === PARAMS_KEY) { db.params = JSON.parse(value); hasData = true; }
        else if (key.startsWith(EXTRA_PREFIX)) { db[key.slice(EXTRA_PREFIX.length)] = JSON.parse(value); hasData = true; }
        else if (key.startsWith(APP_PREFIX)) settings.set(key.slice(APP_PREFIX.length), value);
      }
      // Base vide (première utilisation) : on renvoie null pour que l'application garde ses valeurs par défaut
      return { db: hasData ? db : null };
    }

    // ────────────── Calcul des modifications ──────────────

    function keyOf(item, index, taken) {
      let id = item && item.id !== undefined && item.id !== null && item.id !== '' ? String(item.id) : '__pos' + index;
      if (taken.has(id)) id = id + '__dup' + index; // identifiants en double : jamais d'écrasement silencieux
      return id.slice(0, 64);
    }

    /** Compare DB (mémoire) à l'état connu en base. Retourne { changes, commit } ou null s'il n'y a rien à écrire. */
    function computeChanges() {
      const DB = opts.getDB();
      const changes = { collections: {}, kv: {} };
      const commits = [];
      let count = 0;

      for (const name of meta.byId) {
        const arr = Array.isArray(DB[name]) ? DB[name] : [];
        const prev = sent[name] || new Map();
        const next = new Map();
        const upsert = [];
        arr.forEach((item, i) => {
          const id = keyOf(item, i, next);
          const json = JSON.stringify(item);
          next.set(id, json);
          if (prev.get(id) !== json) upsert.push({ id, json });
        });

        const appendOnly = meta.appendOnly.includes(name);
        const remove = [];
        let clear = false;
        if (appendOnly) {
          // Journal d'audit : le rognage en mémoire n'efface rien en base ; seule une purge totale vide la table.
          if (arr.length === 0 && prev.size > 0) clear = true;
          else for (const [id, json] of prev) if (!next.has(id)) next.set(id, json); // on les considère toujours présents
        } else {
          for (const id of prev.keys()) if (!next.has(id)) remove.push(id);
        }

        if (upsert.length || remove.length || clear) {
          changes.collections[name] = { upsert, remove };
          if (clear) changes.collections[name].clear = true;
          count += upsert.length + remove.length + (clear ? 1 : 0);
        }
        commits.push(() => { sent[name] = clear ? new Map() : next; });
      }

      for (const name of meta.replaceAll) {
        const arr = Array.isArray(DB[name]) ? DB[name] : [];
        const json = JSON.stringify(arr);
        if (json !== sentReplace[name]) {
          changes.collections[name] = { replace: arr.map((x) => JSON.stringify(x)) };
          count++;
          commits.push(() => { sentReplace[name] = json; });
        }
      }

      // Paramètres (DB.params) + toute clé de DB inconnue (évolutions futures) : jamais de perte
      const known = new Set([...meta.byId, ...meta.replaceAll, PARAMS_KEY]);
      const kvNext = new Map();
      if (DB.params !== undefined) kvNext.set(PARAMS_KEY, JSON.stringify(DB.params));
      for (const key of Object.keys(DB)) {
        if (known.has(key) || typeof DB[key] === 'function' || DB[key] === undefined) continue;
        kvNext.set(EXTRA_PREFIX + key, JSON.stringify(DB[key]));
      }
      for (const [k, v] of kvNext) {
        if (sentKV.get(k) !== v) { changes.kv[k] = v; count++; commits.push(() => sentKV.set(k, v)); }
      }
      for (const k of [...sentKV.keys()]) {
        if ((k === PARAMS_KEY || k.startsWith(EXTRA_PREFIX)) && !kvNext.has(k)) {
          changes.kv[k] = null; count++; commits.push(() => sentKV.delete(k));
        }
      }

      // Réglages applicatifs en attente (licence, …)
      for (const [name, value] of pendingSettings) {
        const k = APP_PREFIX + name;
        if (sentKV.get(k) !== value) {
          changes.kv[k] = value; count++;
          commits.push(() => (value === null ? sentKV.delete(k) : sentKV.set(k, value)));
        }
      }

      if (!count) return null;
      return { changes, commit: () => { commits.forEach((fn) => fn()); pendingSettings.clear(); }, count };
    }

    // ────────────── Sauvegarde ──────────────

    const pendingSettings = new Map();

    async function doSave() {
      const job = computeChanges();
      if (!job) { setStatus('ok'); return true; }
      setStatus('saving');
      let res;
      try {
        res = await api.apply(job.changes, opts.getUser());
      } catch (e) {
        res = { ok: false, error: e && e.message ? e.message : String(e) };
      }
      if (res && res.ok) {
        job.commit();
        setStatus('ok');
        return true;
      }
      setStatus('error', res && res.error);
      return false;
    }

    function setStatus(state, error) {
      lastError = state === 'error' ? error || 'Erreur inconnue' : null;
      try { opts.onStatus(state, lastError); } catch (_) { /* l'affichage ne doit jamais bloquer */ }
    }

    /** Planifie une sauvegarde (anti-rebond). Remplace l'ancien dbSave() basé sur localStorage. */
    function save() {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; chain = chain.then(doSave, doSave); }, DEBOUNCE_MS);
    }

    /** Sauvegarde immédiate (fermeture, rechargement, restauration). Retourne true si tout est écrit. */
    function flush() {
      if (timer) { clearTimeout(timer); timer = null; }
      chain = chain.then(doSave, doSave);
      return chain;
    }

    // ────────────── Réglages applicatifs (licence, démo, dernière sauvegarde) ──────────────

    function getSetting(name, fallback) {
      return settings.has(name) ? settings.get(name) : fallback === undefined ? null : fallback;
    }
    function setSetting(name, value) {
      if (value === null || value === undefined) { settings.delete(name); pendingSettings.set(name, null); }
      else { settings.set(name, String(value)); pendingSettings.set(name, String(value)); }
      save();
    }

    return { hydrate, save, flush, computeChanges, getSetting, setSetting, getLastError: () => lastError };
  }

  return { create };
});
