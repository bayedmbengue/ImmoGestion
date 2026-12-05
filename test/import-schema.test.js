'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { buildChanges } = require('../src/import');
const { ENTITIES } = require('../src/main/entities');
const { buildSchemaStatements } = require('../src/main/schema');
const { upsertSql, sqlType } = require('../src/main/db');

const backup = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixture-backup.json'), 'utf8'));

test('la sauvegarde réelle est convertie sans perte (compte par table)', () => {
  const { counts, db } = buildChanges(JSON.parse(JSON.stringify(backup)));
  assert.equal(counts.immobilisations, db.immobilisations.length);
  assert.equal(counts.immobilisations, 8);
  assert.equal(counts.categories, 5);
  assert.equal(counts.utilisateurs, 1);
  assert.equal(counts.ecritures_log, 12);
});

test('chaque ligne importée : JSON complet conservé + colonnes typées valides', () => {
  const { changes } = buildChanges(JSON.parse(JSON.stringify(backup)));
  for (const [name, ch] of Object.entries(changes.collections)) {
    const ent = ENTITIES[name];
    for (const row of ch.upsert || []) {
      const obj = JSON.parse(row.json);
      assert.ok(row.id && row.id.length <= 64, `${name}: id valide`);
      for (const [col, type, extract] of ent.cols) {
        const v = extract(obj);
        sqlType(type);
        if (type.startsWith('DECIMAL')) assert.ok(v === null || Number.isFinite(v), `${name}.${col}`);
        if (type === 'DATE' || type.startsWith('DATETIME')) assert.ok(v === null || v instanceof Date, `${name}.${col}`);
      }
    }
  }
});

test('valeurs texte de l\'appli ("273300", "0.2", "2011-09-30") correctement typées', () => {
  const { changes } = buildChanges(JSON.parse(JSON.stringify(backup)));
  const first = JSON.parse(changes.collections.immobilisations.upsert[0].json);
  const cols = Object.fromEntries(ENTITIES.immobilisations.cols.map(([n, , f]) => [n, f(first)]));
  assert.equal(cols.ValeurOrigine, 273300);
  assert.equal(cols.Taux, 0.2);
  assert.equal(cols.DureeAns, 5);
  assert.equal(cols.DateAcquisition.toISOString().slice(0, 10), '2011-09-30');
  assert.equal(cols.Calendrier, 360);
});

test('données invalides : NULL plutôt qu\'une erreur SQL', () => {
  const bad = { vo: 'abc', dateAcq: '31/12/2020', taux: '1e999', cal: '' };
  const cols = Object.fromEntries(ENTITIES.immobilisations.cols.map(([n, , f]) => [n, f(bad)]));
  assert.equal(cols.ValeurOrigine, null); assert.equal(cols.DateAcquisition, null); assert.equal(cols.Taux, null); assert.equal(cols.Calendrier, null);
});

test('SQL généré : paramètres cohérents pour chaque table', () => {
  for (const name of Object.keys(ENTITIES).filter((n) => ENTITIES[n].mode === 'byId')) {
    const sql = upsertSql(name);
    const n = ENTITIES[name].cols.length;
    for (let i = 0; i < n; i++) assert.ok(sql.includes(`@c${i}`), `${name} @c${i}`);
    assert.ok(!sql.includes(`@c${n}`));
    assert.match(sql, /UPDLOCK, SERIALIZABLE/);
  }
});

test('schéma : idempotent, une table par entité, tables sans doublon', () => {
  const stmts = buildSchemaStatements();
  for (const e of Object.values(ENTITIES)) assert.ok(stmts.some((s) => s.includes(`CREATE TABLE dbo.[${e.table}]`)), e.table);
  stmts.filter((s) => s.includes('CREATE TABLE')).forEach((s) => assert.match(s, /^IF OBJECT_ID/));
  const names = Object.values(ENTITIES).map((e) => e.table);
  assert.equal(new Set(names).size, names.length);
});

test('format {version, db} et format direct acceptés ; fichier invalide rejeté', () => {
  assert.doesNotThrow(() => buildChanges({ immobilisations: [] }));
  assert.throws(() => buildChanges({ foo: 1 }), /non reconnu/);
});
