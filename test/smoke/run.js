// Test de bout en bout (Electron + vraie interface) avec une base SQL simulée en mémoire.
// Lancer :  xvfb-run -a npx electron test/smoke/run.js --no-sandbox
const path = require('path');
const Module = require('module');
const root = path.join(__dirname, '..', '..');

const store = { collections: {}, kv: {}, applied: [] };
class FakeDatabase {
  constructor(cfg) { this.cfg = cfg; }
  async initialize() {}
  async close() {}
  async loadAll() {
    const ids = ['immobilisations','sorties','affectations','journal','categories','utilisateurs','roles','ecritures_log','budgetLines'];
    return { collections: JSON.parse(JSON.stringify(store.collections)), kv: { ...store.kv },
      meta: { byId: ids, appendOnly: ['journal'], replaceAll: ['inventairesContradictoires','inventaires','exercicesClos','axes','lieux'] } };
  }
  async applyChanges(ch, by) {
    store.applied.push({ ch, by });
    for (const [n, c] of Object.entries(ch.collections || {})) {
      const arr = (store.collections[n] ||= []);
      for (const id of c.remove || []) { const i = arr.findIndex((r) => r.id === id); if (i >= 0) arr.splice(i, 1); }
      for (const u of c.upsert || []) { const i = arr.findIndex((r) => r.id === u.id); if (i >= 0) arr[i] = u; else arr.push(u); }
    }
    for (const [k, v] of Object.entries(ch.kv || {})) { if (v === null) delete store.kv[k]; else store.kv[k] = v; }
  }
  static async test() { return { ok: true, state: 'ready', version: 'fake' }; }
}
const dbPath = require.resolve(path.join(root, 'src/main/db.js'));
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { Database: FakeDatabase, friendlyError: (e) => e.message } };
const cfgPath = require.resolve(path.join(root, 'src/main/config.js'));
const realCfg = require(cfgPath);
realCfg.loadConfig = () => ({ cfg: { server: 'fake', database: 'ImmoGestion' }, source: 'test' });

const { app, BrowserWindow } = require('electron');
require(path.join(root, 'main.js'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra) => { results.push(ok); console.log((ok ? 'PASS' : 'FAIL') + ' - ' + name + (extra ? ' :: ' + extra : '')); };

app.whenReady().then(async () => {
  await sleep(300);
  const win = BrowserWindow.getAllWindows()[0];
  const js = (code) => win.webContents.executeJavaScript(code);
  const errors = [];
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 3) errors.push(message); });
  for (let i = 0; i < 50 && !(await js('typeof createFirstAdmin').catch(() => 'x') === 'function'); i++) await sleep(200);

  await js("window.$set=(i,v)=>{document.getElementById(i).value=v};0");
  console.log('DEBUG users:', await js('JSON.stringify(DB.utilisateurs)'), 'fr display:', await js("document.getElementById('first-run').style.display"));
  check('app.js chargé après SQL', (await js('typeof createFirstAdmin')) === 'function');
  check('contexte sécurisé + crypto.subtle (hash SHA-256 réel)', await js('isSecureContext && !!crypto.subtle'));
  check('écran « première utilisation » visible (base vide)', (await js("getComputedStyle(document.getElementById('first-run')).display")) === 'block');
  check('comptes de démo absents', !(await js("document.body.innerText.includes('admin123')")));
  check('aucune donnée de démonstration semée', (await js('DB.immobilisations.length')) === 0);
  check('rôles et catégories par défaut présents', (await js('DB.roles.length>=4 && DB.categories.length===5')));

  await js(`$set('fr-nom','Awa Ndiaye');$set('fr-email','Awa@Org.SN');$set('fr-pwd','MotDePasse1');$set('fr-pwd2','MotDePasse1');createFirstAdmin()`);
  await sleep(1200);
  const u = (store.collections.utilisateurs || []).map((r) => JSON.parse(r.json))[0];
  check('admin enregistré en base (email normalisé, sel + hash)', u && u.email === 'awa@org.sn' && u.role === 'admin' && u.salt && /^[0-9a-f]{64}$/.test(u.pwdHash));
  check('mot de passe jamais stocké en clair', !JSON.stringify(store).includes('MotDePasse1'));
  check('catégories et rôles persistés', store.collections.categories?.length === 5 && store.collections.roles?.length === 4);

  await js(`$set('login-pwd','mauvais');$set('login-email','awa@org.sn');doLogin()`);
  await sleep(500);
  check('mauvais mot de passe refusé', (await js("document.getElementById('app').style.display")) === 'none');
  check('ancienne porte dérobée admin/admin123 refusée', await (async () => {
    await js(`$set('login-email','admin');$set('login-pwd','admin123');doLogin()`); await sleep(400);
    return (await js("document.getElementById('app').style.display")) === 'none'; })());

  await js(`$set('login-email','awa@org.sn');$set('login-pwd','MotDePasse1');doLogin()`);
  await sleep(1200);
  check('connexion réussie', (await js("document.getElementById('app').style.display")) === 'flex');

  const before = store.applied.length;
  await js(`DB.immobilisations.push({id:'t1',code:'TEST-001',designation:'Bureau',categorie:'Mobilier de bureau',vo:'273300',duree:'5',taux:'0.2',dateAcq:'2011-09-30',cal:'360',statut:'actif',methode:'lin'});dbSave()`);
  await sleep(1000);
  const last = store.applied[store.applied.length - 1];
  check('ajout d\'une fiche → seule cette ligne part en base', store.applied.length > before && last.ch.collections.immobilisations.upsert.length === 1 && !last.ch.collections.categories);
  check('journal d\'audit alimenté (connexions)', (store.collections.journal || []).length > 0);
  check('plan d\'amortissement calculé (buildPlan)', (await js("buildPlan(DB.immobilisations[0]).length")) > 0);
  check('QR code local généré', (await js("qrDataUrl('IMM-1')")).startsWith('data:image'));
  check('Chart.js local disponible', (await js("typeof Chart")) === 'function');

  // Redémarrage : la fenêtre recharge et relit la « base »
  await js('Desktop.flush()'); win.webContents.reload(); await sleep(2500);
  check('après rechargement : fiche relue depuis la base', (await js("DB.immobilisations.map(i=>i.code).join()")) === 'TEST-001');
  check('première utilisation n\'est plus proposée', (await js("getComputedStyle(document.getElementById('first-run')).display")) === 'none');

  // Licence (cassée dans l'original) : clé invalide acceptée côté stockage mais rejetée à la validation
  check('licence : stockage SQL fonctionnel', await js(`saveLicense('IMMO-TEST-20991231-0-ZZZZ'); Desktop.getSetting('license')==='IMMO-TEST-20991231-0-ZZZZ'`));
  await js('Desktop.flush()'); await sleep(300);
  check('licence persistée dans Parametres', store.kv['app:license'] === 'IMMO-TEST-20991231-0-ZZZZ');

  await js("window.$set=(i,v)=>{document.getElementById(i).value=v};0");
  await js(`$set('login-email','awa@org.sn');$set('login-pwd','MotDePasse1');doLogin()`); await sleep(1000);
  const img = await win.webContents.capturePage(); require('fs').writeFileSync('/tmp/smoke-app.png', img.toPNG());
  console.log('Erreurs console :', errors.length ? errors.slice(0, 5) : 'aucune');
  const fails = results.filter((r) => !r).length;
  console.log(`\n${results.length - fails}/${results.length} vérifications réussies`);
  app.exit(fails ? 1 : 0);
});
