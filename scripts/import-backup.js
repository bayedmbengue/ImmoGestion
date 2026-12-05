#!/usr/bin/env node
'use strict';
/**
 * Importe une sauvegarde JSON d'ImmoGestion dans SQL Server.
 *
 *   node scripts/import-backup.js <fichier.json> --server localhost --database ImmoGestion \
 *        --user sa --password "***" [--instance SQLEXPRESS] [--port 1433] [--encrypt] [--force]
 *
 * Sans --force, l'import est refusé si la base contient déjà des immobilisations.
 * Les mots de passe sont lus aussi depuis la variable d'environnement IMMO_SQL_PASSWORD.
 */
const fs = require('fs');
const { Database } = require('../src/main/db');
const { buildChanges } = require('../src/import');

function parseArgs(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t.startsWith('--')) {
      const k = t.slice(2);
      const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
      a[k] = v;
    } else a._.push(t);
  }
  return a;
}

(async () => {
  const a = parseArgs(process.argv.slice(2));
  const file = a._[0];
  if (!file || !a.server) {
    console.error('Usage : node scripts/import-backup.js <fichier.json> --server <hôte> [--database ImmoGestion] --user <login> --password <mdp> [--instance X] [--port 1433] [--encrypt] [--force]');
    process.exit(2);
  }
  const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
  const { changes, counts } = buildChanges(payload);
  console.log('Contenu de la sauvegarde :', counts);

  const db = new Database({
    server: a.server, database: a.database || 'ImmoGestion', instance: a.instance || '', port: a.port || 1433,
    authType: a.domain ? 'windows' : 'sql', user: a.user, password: a.password || process.env.IMMO_SQL_PASSWORD, domain: a.domain,
    encrypt: a.encrypt === true, trustServerCertificate: true,
  });
  await db.initialize();
  try {
    const cur = await db.loadAll();
    const existing = (cur.collections.immobilisations || []).length;
    if (existing && !a.force) {
      console.error(`Refusé : la base contient déjà ${existing} immobilisation(s). Utilisez --force pour FUSIONNER (les fiches de même identifiant sont remplacées).`);
      process.exit(3);
    }
    await db.applyChanges(changes, 'import-backup');
    const after = await db.loadAll();
    console.log('✓ Import terminé. Immobilisations en base :', after.collections.immobilisations.length);
    console.log('  Les comptes utilisateurs importés conservent leur mot de passe actuel.');
  } finally {
    await db.close();
  }
})().catch((e) => { console.error('Échec :', e.message); process.exit(1); });
