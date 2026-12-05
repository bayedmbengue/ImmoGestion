'use strict';
/** Convertit une sauvegarde JSON d'ImmoGestion (format {version,db} ou DB directe) en lot de modifications SQL. */
const DesktopStorage = require('../renderer/desktop/storage.js');
const { ENTITIES } = require('./main/entities');

const META = {
  byId: Object.keys(ENTITIES).filter((n) => ENTITIES[n].mode === 'byId'),
  replaceAll: Object.keys(ENTITIES).filter((n) => ENTITIES[n].mode === 'replaceAll'),
  appendOnly: Object.keys(ENTITIES).filter((n) => ENTITIES[n].appendOnly),
};

function extractDb(payload) {
  const db = payload && payload.db ? payload.db : payload;
  if (!db || typeof db !== 'object' || !Array.isArray(db.immobilisations)) {
    throw new Error('Fichier non reconnu : une sauvegarde ImmoGestion doit contenir « immobilisations ».');
  }
  return db;
}

function buildChanges(payload) {
  const db = extractDb(payload);
  delete (db.params || {}).cloud; // ancienne config Supabase
  const st = DesktopStorage.create({}, { getDB: () => db });
  st.hydrate({ meta: META, collections: {}, kv: {} });
  const job = st.computeChanges();
  const counts = {};
  for (const [n, c] of Object.entries(job ? job.changes.collections : {})) counts[n] = (c.upsert || c.replace || []).length;
  return { changes: job ? job.changes : { collections: {}, kv: {} }, counts, db };
}

module.exports = { buildChanges, extractDb, META };
