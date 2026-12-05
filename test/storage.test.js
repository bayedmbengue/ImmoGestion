'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const DesktopStorage = require('../renderer/desktop/storage.js');

const META = {
  byId: ['immobilisations', 'sorties', 'journal', 'utilisateurs'],
  replaceAll: ['exercicesClos', 'axes'],
  appendOnly: ['journal'],
};

/** Fausse base : applique les changements comme le ferait SQL Server et garde un journal des appels. */
function fakeApi() {
  const calls = [];
  const api = {
    calls, fail: false,
    async apply(changes, by) {
      calls.push({ changes, by });
      if (api.fail) return { ok: false, error: 'serveur indisponible' };
      return { ok: true };
    },
  };
  return api;
}

function boot(api, loaded) {
  const holder = { DB: null };
  const st = DesktopStorage.create(api, { getDB: () => holder.DB, getUser: () => 'Admin' });
  const res = st.hydrate({ meta: META, collections: loaded.collections || {}, kv: loaded.kv || {} });
  holder.DB = res.db || { immobilisations: [], sorties: [], journal: [], utilisateurs: [], exercicesClos: [], axes: [], params: { nxt: 1 } };
  return { st, holder, res };
}
const row = (o) => ({ id: o.id, json: JSON.stringify(o) });

test('base vide : hydrate renvoie null (l\'application garde ses valeurs par défaut)', () => {
  const { res } = boot(fakeApi(), {});
  assert.equal(res.db, null);
});

test('hydrate reconstruit DB dans le bon ordre, y compris params et clés inconnues', () => {
  const { res } = boot(fakeApi(), {
    collections: { immobilisations: [row({ id: 'a', code: 'X1' }), row({ id: 'b', code: 'X2' })] },
    kv: { params: JSON.stringify({ nxt: 7 }), 'db:futur': JSON.stringify({ k: 1 }), 'app:license': 'IMMO-KEY' },
  });
  assert.deepEqual(res.db.immobilisations.map((x) => x.code), ['X1', 'X2']);
  assert.equal(res.db.params.nxt, 7);
  assert.deepEqual(res.db.futur, { k: 1 });
});

test('aucune modification => aucun appel à la base', async () => {
  const api = fakeApi();
  const { st } = boot(api, { collections: { immobilisations: [row({ id: 'a', code: 'X1' })] }, kv: { params: '{"nxt":1}' } });
  assert.equal(st.computeChanges(), null);
  await st.flush();
  assert.equal(api.calls.length, 0);
});

test('modifier une fiche n\'envoie QUE cette fiche', async () => {
  const api = fakeApi();
  const { st, holder } = boot(api, {
    collections: { immobilisations: [row({ id: 'a', vo: 100 }), row({ id: 'b', vo: 200 }), row({ id: 'c', vo: 300 })] },
    kv: { params: '{"nxt":1}' },
  });
  holder.DB.immobilisations[1].vo = 250;
  await st.flush();
  assert.equal(api.calls.length, 1);
  const ch = api.calls[0].changes.collections.immobilisations;
  assert.deepEqual(ch.upsert.map((r) => r.id), ['b']);
  assert.deepEqual(ch.remove, []);
  assert.equal(api.calls[0].by, 'Admin');
  // une 2e sauvegarde sans changement n'envoie plus rien
  await st.flush();
  assert.equal(api.calls.length, 1);
});

test('ajout et suppression de fiches', async () => {
  const api = fakeApi();
  const { st, holder } = boot(api, { collections: { immobilisations: [row({ id: 'a' }), row({ id: 'b' })] }, kv: { params: '{}' } });
  holder.DB.immobilisations.splice(0, 1);          // supprime a
  holder.DB.immobilisations.push({ id: 'c', n: 1 }); // ajoute c
  await st.flush();
  const ch = api.calls[0].changes.collections.immobilisations;
  assert.deepEqual(ch.remove, ['a']);
  assert.deepEqual(ch.upsert.map((r) => r.id), ['c']);
});

test('journal : le rognage en mémoire n\'efface rien en base, la purge totale vide la table', async () => {
  const api = fakeApi();
  const { st, holder } = boot(api, { collections: { journal: [row({ id: 'j3' }), row({ id: 'j2' }), row({ id: 'j1' })] }, kv: { params: '{}' } });
  holder.DB.journal.unshift({ id: 'j4' });
  holder.DB.journal = holder.DB.journal.slice(0, 2); // rognage : j4, j3 restent en mémoire
  await st.flush();
  const ch = api.calls[0].changes.collections.journal;
  assert.deepEqual(ch.upsert.map((r) => r.id), ['j4']);
  assert.deepEqual(ch.remove, []);       // j2 et j1 NE sont PAS supprimés
  assert.equal(ch.clear, undefined);
  holder.DB.journal = [];                // purge explicite
  await st.flush();
  assert.equal(api.calls[1].changes.collections.journal.clear, true);
});

test('collections sans id (replaceAll) : réécrites seulement si elles changent', async () => {
  const api = fakeApi();
  const { st, holder } = boot(api, { collections: { exercicesClos: [{ json: '2023' }] }, kv: { params: '{}' } });
  assert.equal(st.computeChanges(), null);
  holder.DB.exercicesClos.push(2024);
  await st.flush();
  assert.deepEqual(api.calls[0].changes.collections.exercicesClos.replace, ['2023', '2024']);
});

test('params et clés inconnues de DB sont persistés (aucune perte)', async () => {
  const api = fakeApi();
  const { st, holder } = boot(api, { kv: { params: '{"nxt":1}' }, collections: { immobilisations: [row({ id: 'a' })] } });
  holder.DB.params.nxt = 2;
  holder.DB.nouvelleFonction = { x: 1 };
  await st.flush();
  assert.equal(api.calls[0].changes.kv.params, '{"nxt":2}');
  assert.equal(api.calls[0].changes.kv['db:nouvelleFonction'], '{"x":1}');
});

test('échec serveur : rien n\'est marqué comme enregistré, la sauvegarde suivante réessaie', async () => {
  const api = fakeApi();
  const { st, holder } = boot(api, { collections: { immobilisations: [row({ id: 'a', v: 1 })] }, kv: { params: '{}' } });
  holder.DB.immobilisations[0].v = 2;
  api.fail = true;
  assert.equal(await st.flush(), false);
  assert.match(st.getLastError(), /indisponible/);
  api.fail = false;
  assert.equal(await st.flush(), true);
  assert.equal(api.calls.length, 2);
  assert.deepEqual(api.calls[1].changes.collections.immobilisations.upsert.map((r) => r.id), ['a']);
});

test('réglages applicatifs (licence) : lecture synchrone puis écriture en base', async () => {
  const api = fakeApi();
  const { st } = boot(api, { kv: { params: '{}', 'app:demo_start': '2026-01-01' }, collections: { immobilisations: [row({ id: 'a' })] } });
  assert.equal(st.getSetting('demo_start'), '2026-01-01');
  assert.equal(st.getSetting('license'), null);
  st.setSetting('license', 'IMMO-X-20271231-0-ABCD');
  assert.equal(st.getSetting('license'), 'IMMO-X-20271231-0-ABCD');
  await st.flush();
  assert.equal(api.calls[0].changes.kv['app:license'], 'IMMO-X-20271231-0-ABCD');
});

test('ids manquants ou en double : aucune fiche n\'est écrasée', async () => {
  const api = fakeApi();
  const { st, holder } = boot(api, { collections: {}, kv: {} });
  holder.DB.immobilisations = [{ code: 'sans-id' }, { id: 'x', code: '1' }, { id: 'x', code: '2' }];
  await st.flush();
  const ids = api.calls[0].changes.collections.immobilisations.upsert.map((r) => r.id);
  assert.equal(new Set(ids).size, 3);
});
