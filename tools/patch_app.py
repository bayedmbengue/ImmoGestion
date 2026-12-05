#!/usr/bin/env python3
"""Adapte l'app web d'origine (localStorage + Supabase) à la version Desktop + SQL Server.
Chaque remplacement est vérifié (ancre présente exactement une fois) : le script échoue plutôt
que de patcher de travers. Usage : python3 tools/patch_app.py <app.js source> <app.js destination>"""
import re, sys

src, dst = sys.argv[1], sys.argv[2]
s = open(src, encoding='utf-8').read()
log = []

def sub_once(old, new, label):
    global s
    n = s.count(old)
    if n != 1:
        sys.exit(f"[ÉCHEC] {label} : ancre trouvée {n} fois (attendu : 1)")
    s = s.replace(old, new)
    log.append(label)

def sub_regex(pattern, new, label, flags=re.S):
    global s
    m = list(re.finditer(pattern, s, flags))
    if len(m) != 1:
        sys.exit(f"[ÉCHEC] {label} : motif trouvé {len(m)} fois (attendu : 1)")
    s = s[:m[0].start()] + new + s[m[0].end():]
    log.append(label)

# 1 ── Ancienne migration de clés localStorage : sans objet
sub_regex(r"// Migrate from older keys\n\(function migrateOldData\(\)\{.*?\n\}\)\(\);\n",
          "// (Desktop) Les données vivent dans SQL Server : plus de migration de clés localStorage.\n",
          "Suppression de la migration localStorage")

# 2 ── Écriture : localStorage -> SQL Server (différentiel)
sub_regex(r"let _dbSaveTimer = null;\nfunction dbSave\(\)\{.*?\n\}\n",
          "// (Desktop) Enregistrement différentiel dans SQL Server (voir desktop/storage.js)\n"
          "function dbSave(){\n"
          "  if(window.__DB_LOAD_FAILED__) return; // chargement en échec : on n'écrase JAMAIS la base\n"
          "  Desktop.save();\n"
          "}\n",
          "dbSave -> SQL Server")

# 3 ── Lecture : localStorage -> données préchargées depuis SQL Server
sub_once("""    const jsonStr = localStorage.getItem(SK);
    if(jsonStr){
      let saved = JSON.parse(jsonStr);""",
"""    const preloaded = window.__PRELOADED_DB__; // (Desktop) chargé depuis SQL Server par bootstrap.js
    if(preloaded){
      let saved = preloaded;
      const def = JSON.parse(JSON.stringify(DB.params)); // paramètres par défaut (variable jamais définie dans l'original : provoquait une exception à chaque chargement)
      if(saved.params) delete saved.params.cloud; // ancienne config Supabase : plus utilisée""",
"dbLoad lit SQL Server")

# 4 ── Base vide / erreur : jamais de données de démonstration, jamais d'écrasement
sub_once("    } else { seed(); }\n  } catch(e){ console.warn('dbLoad error', e); seed(); }\n}",
"""    } else { dbSave(); } // nouvelle base SQL Server : on démarre VIDE (rôles, catégories et paramètres par défaut)
  } catch(e){
    console.error('dbLoad error', e);
    window.__DB_LOAD_FAILED__ = true; // protège la base : plus aucune écriture tant que le chargement est en échec
    setTimeout(()=>toast('Erreur de lecture des données : enregistrement désactivé. Redémarrez l\\'application.','e'),500);
  }
}""", "dbLoad : base vide sans démo + protection")

# 5 ── Sel de mot de passe : aléatoire cryptographique (et non Math.random)
sub_once("function generateSalt() { return Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15); }",
         "function generateSalt() { const b=new Uint8Array(16); crypto.getRandomValues(b); return Array.from(b).map(x=>x.toString(16).padStart(2,'0')).join(''); }",
         "generateSalt cryptographique")

# 6 ── Connexion : suppression des accès « portes dérobées » codés en dur + de Supabase
NEW_LOGIN = r"""let _loginFails = 0, _loginLockUntil = 0;
function _showLoginErr(msg){ const e=document.getElementById('login-err'); if(e){ e.textContent=msg; e.style.display='block'; } }
function _enterApp(){
  document.getElementById('login-page').style.display='none';
  document.getElementById('app').style.display='flex';
  document.getElementById('unom').textContent=currentUser.nom;
  const currRoleObj = (DB.roles||[]).find(r=>r.id===currentUser.role);
  document.getElementById('urole').textContent=currRoleObj ? currRoleObj.libelle : currentUser.role;
  document.getElementById('uav').textContent=currentUser.nom.split(' ').map(x=>x[0]).join('').toUpperCase().slice(0,2);
  applyRoleUI();
  rdDash();
  nav('dashboard');
}
async function doLogin(){
  try{
    const email=(document.getElementById('login-email').value||'').trim().toLowerCase();
    const pwd=document.getElementById('login-pwd').value.trim();
    if(!email||!pwd){ _showLoginErr('Email et mot de passe requis'); return; }
    if(Date.now() < _loginLockUntil){
      _showLoginErr('Trop de tentatives. Patientez '+Math.ceil((_loginLockUntil-Date.now())/1000)+' s.'); return;
    }
    // (Desktop) Seuls les comptes de la table Utilisateurs de SQL Server sont acceptés.
    const localUser = (DB.utilisateurs||[]).find(u => u.email && u.email.toLowerCase() === email && u.statut !== 'inactif');
    let ok = false;
    if (localUser && localUser.pwdHash) {
      const hash = localUser.salt ? await sha256(localUser.salt + pwd) : await sha256(pwd); // sans sel = anciennes sauvegardes
      ok = (hash === localUser.pwdHash);
    }
    if (!ok) {
      _loginFails++;
      if (_loginFails >= 5) { _loginLockUntil = Date.now() + 30000; _loginFails = 0; }
      try{ logAction('LOGIN_FAIL','Session','Échec de connexion pour '+email); }catch(_){}
      _showLoginErr('Email ou mot de passe incorrect');
      return;
    }
    _loginFails = 0;
    currentUser = { id: localUser.id, nom: localUser.nom, email: localUser.email, role: localUser.role, statut: localUser.statut };
    localUser.connexion = new Date().toLocaleString('fr-FR');
    dbSave();
    _enterApp();
  } catch(err) {
    console.error('Login error:',err);
    _showLoginErr('Erreur technique: '+err.message);
  }
}
"""
sub_regex(r"async function doLogin\(\)\{.*?\n\}\nasync function changePwdSelf\(\)\{",
          NEW_LOGIN + "async function changePwdSelf(){",
          "doLogin sans accès codés en dur ni Supabase")

# 7 ── Changement de mot de passe : window.prompt() n'existe pas dans Electron
sub_once("const old=prompt('Mot de passe actuel :');", "const old=await askText('Mot de passe actuel',{password:true});", "prompt #1")
sub_once("const n1=prompt('Nouveau mot de passe (min 6 caractères) :');", "const n1=await askText('Nouveau mot de passe (min 6 caractères)',{password:true});", "prompt #2")
sub_once("const n2=prompt('Confirmer le nouveau mot de passe :');", "const n2=await askText('Confirmer le nouveau mot de passe',{password:true});", "prompt #3")

# 8 ── Restauration : vider la file d'écriture avant de recharger la fenêtre
sub_once("""        dbSave();
        toast('Sauvegarde importée — rechargement...');
        setTimeout(()=>location.reload(),800);""",
"""        toast('Sauvegarde importée — enregistrement dans SQL Server…');
        Desktop.flush().then(ok=>{ if(ok) location.reload(); else toast('Échec de l\\'enregistrement dans SQL Server','e'); });""",
"Import JSON : flush avant rechargement")

# 9 ── Synchronisation Supabase : supprimée (remplacée par SQL Server)
sub_regex(r"// ═+\n// SYNCHRONISATION CLOUD SUPABASE\n// ═+\n.*?(?=// ═+\n// TVA SUR IMMOBILISATIONS)", "", "Suppression de la synchro Supabase")
sub_once("  rdAxes();\n  initCloud();\n", "  rdAxes();\n", "Appel initCloud supprimé")

# 10 ── Licence : stockage dans SQL Server (le code d'origine appelait xorEncrypt/xorDecrypt supprimés)
sub_regex(r"function loadLicense\(\) \{.*?\n\}\n\nfunction saveLicense\(key\) \{.*?\n\}\n",
"""function loadLicense() {
  try {
    const raw = Desktop.getSetting('license'); // (Desktop) stockée dans SQL Server (table Parametres)
    if (raw) {
      _license = validateKey(raw.trim());
      if (_license && _license.valid) return;
    }
  } catch(e) {}
  _license = null;
}

function saveLicense(key) {
  Desktop.setSetting('license', key.trim().toUpperCase());
}
""", "Licence stockée dans SQL Server")
sub_once("""  let start = localStorage.getItem(KEY);
  if(!start){ start = new Date().toISOString(); localStorage.setItem(KEY, start); }""",
"""  let start = Desktop.getSetting('demo_start');
  if(!start){ start = new Date().toISOString(); Desktop.setSetting('demo_start', start); }""",
"Début de démo dans SQL Server")
sub_once("localStorage.removeItem(LIC_SK); _license = null;", "Desktop.setSetting('license', null); _license = null;", "Retrait licence")

# 11 ── Date de dernière sauvegarde : SQL Server
s = s.replace("localStorage.setItem('immogestion_last_backup', new Date().toISOString());", "Desktop.setSetting('last_backup', new Date().toISOString());")
s = s.replace("localStorage.getItem('immogestion_last_backup')", "Desktop.getSetting('last_backup')")
if "immogestion_last_backup" in s: sys.exit("[ÉCHEC] clé last_backup résiduelle")
log.append("Date de dernière sauvegarde dans SQL Server")

# 12 ── Journal d'audit : désormais dans la table JournalAudit (via DB.journal)
sub_regex(r"function loadJournalFromStorage\(\)\{.*?\n\}\n\nfunction saveJournalToStorage\(\)\{.*?\n\}\n",
"""function loadJournalFromStorage(){
  // (Desktop) Le journal est chargé avec DB depuis la table JournalAudit : rien à relire.
  if(!DB.journal) DB.journal = [];
}

function saveJournalToStorage(){
  if(!DB.journal) DB.journal = [];
  dbSave(); // écrit les nouvelles entrées dans SQL Server (le journal n'y est jamais rogné)
}
""", "Journal d'audit dans SQL Server")

# 12a ── Compte administrateur caché « admin@org.sn / admin123 » recréé automatiquement : supprimé
sub_regex(r"  if\(!Array\.isArray\(DB\.utilisateurs\)\|\|DB\.utilisateurs\.length===0\)\{\n    // Compte administrateur par défaut.*?\n    \];\n  \}\n",
          "  if(!Array.isArray(DB.utilisateurs)) DB.utilisateurs=[]; // (Desktop) aucun compte par défaut : voir « Première utilisation »\n",
          "Suppression du compte admin@org.sn / admin123 caché")

# 12b ── QR codes : générés localement (le service web externe recevait vos codes d'actifs et exigeait Internet)
sub_once('<img src="https://api.qrserver.com/v1/create-qr-code/?size=50x50&data=${encodeURIComponent(im.code)}"',
         '<img src="${qrDataUrl(im.code)}"', "QR code local (fiche imprimée)")
sub_once("function genQR(text, container){",
"""function qrDataUrl(text){
  try{ const qr=qrcode(0,'M'); qr.addData(String(text||'')); qr.make(); return qr.createDataURL(4,0); }
  catch(e){ console.warn('QR', e); return ''; }
}
function genQR(text, container){""", "Fonction qrDataUrl")

# 13 ── Code propre au Desktop (première utilisation, aide) — ajouté en fin de fichier
s += r"""

// ═══════════════════════════════════════════════════════
// DESKTOP — Première utilisation (aucun utilisateur en base)
// ═══════════════════════════════════════════════════════
function desktopAfterBoot(){
  const none = !(DB.utilisateurs||[]).length;
  const fr = document.getElementById('first-run');
  const lg = document.getElementById('login-form');
  if(fr) fr.style.display = none ? 'block' : 'none';
  if(lg) lg.style.display = none ? 'none' : 'flex';
}
async function createFirstAdmin(){
  const nom=(document.getElementById('fr-nom').value||'').trim();
  const email=(document.getElementById('fr-email').value||'').trim().toLowerCase();
  const p1=document.getElementById('fr-pwd').value;
  const p2=document.getElementById('fr-pwd2').value;
  if(!nom||!email){ _showLoginErr('Nom et email obligatoires'); return; }
  if(!/^\S+@\S+$/.test(email)){ _showLoginErr('Adresse email invalide'); return; }
  if(p1.length<8){ _showLoginErr('Mot de passe : 8 caractères minimum'); return; }
  if(p1!==p2){ _showLoginErr('Les mots de passe ne correspondent pas'); return; }
  if((DB.utilisateurs||[]).length){ _showLoginErr('Un compte existe déjà'); desktopAfterBoot(); return; }
  const salt=generateSalt();
  const pwdHash=await sha256(salt+p1);
  DB.utilisateurs.push({id:Date.now(),nom,email,role:'admin',statut:'actif',connexion:'Jamais',pwdHash,salt});
  logAction('CREATE','Utilisateur','Création du compte administrateur initial : '+nom);
  const ok=await Desktop.flush();
  if(!ok){ DB.utilisateurs.pop(); _showLoginErr('Échec de l\'enregistrement dans SQL Server : '+(Desktop.getLastError()||'')); return; }
  document.getElementById('login-err').style.display='none';
  document.getElementById('login-email').value=email;
  desktopAfterBoot();
  document.getElementById('login-pwd').focus();
  toast('Compte administrateur créé — connectez-vous');
}
desktopAfterBoot();
"""
log.append("Écran de première utilisation")

open(dst, 'w', encoding='utf-8').write(s)
print("OK —", len(log), "modifications appliquées :")
for l in log: print("  ✓", l)
