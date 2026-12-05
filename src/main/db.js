'use strict';
const sql = require('mssql');
const { ENTITIES, SCHEMA_VERSION } = require('./entities');
const { buildSchemaStatements, q } = require('./schema');

// ───────────────────────── Configuration de connexion ─────────────────────────

/**
 * cfg = { server, port, instance, database, authType: 'sql'|'windows', user, password, domain,
 *         encrypt, trustServerCertificate }
 * 'windows' = authentification NTLM avec un compte de domaine (user/password/domain).
 */
function buildSqlConfig(cfg, databaseOverride) {
  if (!cfg || !cfg.server) throw new Error('Serveur SQL non renseigné.');
  const conf = {
    server: cfg.server,
    database: databaseOverride || cfg.database || 'ImmoGestion',
    user: cfg.user,
    password: cfg.password,
    connectionTimeout: 15000,
    requestTimeout: 120000,
    pool: { max: 5, min: 0, idleTimeoutMillis: 600000 }, // connexions gardées 10 min : moins de reconnexions
    options: {
      encrypt: cfg.encrypt !== false,
      trustServerCertificate: cfg.trustServerCertificate !== false,
      enableArithAbort: true,
    },
  };
  // SQL Server 2022 (version d'origine) coupe parfois les connexions chiffrées en TLS 1.3 avec le moteur d'Electron :
  // on plafonne à TLS 1.2 (toujours sûr) pour une connexion stable.
  if (conf.options.encrypt) conf.options.cryptoCredentialsDetails = { maxVersion: 'TLSv1.2' };
  if (cfg.instance) conf.options.instanceName = cfg.instance;
  else conf.port = Number(cfg.port) || 1433;
  if (cfg.authType === 'windows') conf.domain = cfg.domain || undefined;
  return conf;
}

/** Coupure de connexion (réseau, TLS, serveur) : on peut raisonnablement réessayer. */
function isTransient(err) {
  const txt = String((err && err.message) || '') + ' ' + String((err && (err.code || (err.originalError && err.originalError.code))) || '');
  return /ECONNRESET|ECONNCLOSED|ECONNABORTED|EPIPE|socket hang up|Connection lost|connection is closed/i.test(txt);
}
/** SQL Server sur ce même ordinateur : le chiffrement du trafic n'apporte rien (il ne sort pas de la machine). */
function isLocalHost(host) {
  return /^(localhost|127\.0\.0\.1|::1|\.|\(local\))$/i.test(String(host || '').trim());
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Traduit les erreurs techniques du driver en messages compréhensibles (français). */
function friendlyError(err) {
  const msg = String((err && err.message) || err || 'Erreur inconnue');
  const code = err && (err.code || (err.originalError && err.originalError.code));
  if (/ECONNRESET|Connection lost|socket hang up/i.test(msg)) {
    return `La connexion avec SQL Server a été coupée (${msg}). Si SQL Server est sur cet ordinateur, décochez « Chiffrer la connexion (TLS) » dans la configuration. Sinon, vérifiez le réseau, le pare-feu ou l'antivirus.`;
  }
  if (code === 'ESOCKET' || /ECONNREFUSED|getaddrinfo|ENOTFOUND/i.test(msg)) {
    return `Serveur injoignable (${msg}). Vérifiez le nom/l'adresse, le port, que le service SQL Server est démarré et que le protocole TCP/IP est activé.`;
  }
  if (code === 'ETIMEOUT' || /timeout/i.test(msg)) {
    return `Délai dépassé (${msg}). Le serveur ne répond pas : vérifiez le réseau, le pare-feu (port 1433) ou le nom d'instance.`;
  }
  if (/Cannot open database/i.test(msg)) return `La base de données n'existe pas ou ce compte n'y a pas accès. (${msg})`;
  if (/Login failed/i.test(msg) || code === 'ELOGIN') {
    return `Connexion refusée : identifiant ou mot de passe incorrect, ou authentification SQL non activée sur le serveur. (${msg})`;
  }
  if (/self.signed|certificate/i.test(msg)) {
    return `Certificat du serveur non approuvé. Cochez « Faire confiance au certificat du serveur » ou installez un certificat valide. (${msg})`;
  }
  return msg;
}

// ───────────────────────── Types SQL ─────────────────────────

function sqlType(decl) {
  const m = /^(\w+)(?:\(([^)]*)\))?$/.exec(decl.trim());
  const name = m[1].toUpperCase();
  const args = m[2] ? m[2].split(',').map((x) => x.trim()) : [];
  switch (name) {
    case 'NVARCHAR': return sql.NVarChar(args[0] && args[0].toUpperCase() !== 'MAX' ? Number(args[0]) : sql.MAX);
    case 'DECIMAL': return sql.Decimal(Number(args[0]), Number(args[1]));
    case 'DATE': return sql.Date;
    case 'DATETIME2': return sql.DateTime2(Number(args[0] || 7));
    case 'INT': return sql.Int;
    case 'BIGINT': return sql.BigInt;
    default: throw new Error('Type SQL non géré : ' + decl);
  }
}

// ───────────────────────── Requêtes générées (une fois par entité) ─────────────────────────

const upsertCache = new Map();
function upsertSql(name) {
  if (upsertCache.has(name)) return upsertCache.get(name);
  const ent = ENTITIES[name];
  const t = `dbo.${q(ent.table)}`;
  const sets = ent.cols.map(([c], i) => `${q(c)} = @c${i}`).concat(['Data = @Data', 'UpdatedAt = SYSUTCDATETIME()', 'UpdatedBy = @By']);
  const cols = ['Id'].concat(ent.cols.map(([c]) => q(c)), ['Data', 'UpdatedBy']);
  const vals = ['@Id'].concat(ent.cols.map((_, i) => `@c${i}`), ['@Data', '@By']);
  // Upsert sûr en concurrence (verrous UPDLOCK + SERIALIZABLE)
  const text = `UPDATE ${t} WITH (UPDLOCK, SERIALIZABLE) SET ${sets.join(', ')} WHERE Id = @Id;
IF @@ROWCOUNT = 0 INSERT INTO ${t} (${cols.join(', ')}) VALUES (${vals.join(', ')});`;
  upsertCache.set(name, text);
  return text;
}

// ───────────────────────── Classe Database ─────────────────────────

class Database {
  constructor(cfg) {
    this.cfg = cfg;
    this.pool = null;
    this._queue = Promise.resolve();
  }

  /** Ouvre une connexion (le gestionnaire d'erreur est branché AVANT, sinon une coupure ferait planter l'application). */
  static async _open(cfg, databaseOverride) {
    const pool = new sql.ConnectionPool(buildSqlConfig(cfg, databaseOverride));
    pool.on('error', (e) => console.error('[sql] erreur de pool :', e.message));
    try {
      await pool.connect();
    } catch (err) {
      await pool.close().catch(() => {});
      throw err;
    }
    return pool;
  }

  /** Connexion avec repli : si le chiffrement échoue sur un serveur LOCAL, nouvel essai sans chiffrement. */
  async _connect() {
    try {
      return await Database._open(this.cfg);
    } catch (err) {
      if (isTransient(err) && isLocalHost(this.cfg.server) && this.cfg.encrypt !== false) {
        console.warn('[sql] connexion chiffrée impossible en local : nouvel essai sans chiffrement');
        this.cfg = { ...this.cfg, encrypt: false };
        return await Database._open(this.cfg);
      }
      throw err;
    }
  }

  async _reconnect() {
    try { if (this.pool) await this.pool.close(); } catch (_) { /* déjà fermée */ }
    this.pool = await this._connect();
  }

  /** Rejoue l'opération (jusqu'à 3 fois) si la connexion est coupée en cours de route. */
  async _withRetry(fn) {
    let last;
    for (let i = 1; i <= 3; i++) {
      try {
        return await fn();
      } catch (err) {
        last = err;
        if (!isTransient(err)) throw err;
        console.warn(`[sql] connexion coupée, nouvelle tentative ${i}/3`);
        if (i === 3) break;
        await sleep(400 * i);
        await this._reconnect();
      }
    }
    throw last;
  }

  /** Teste uniquement la connexion (sans rien créer). */
  static async test(cfg) {
    // 1) la base cible est-elle accessible ?
    let pool;
    try {
      try {
        pool = await Database._open(cfg);
      } catch (e) {
        if (!(isTransient(e) && isLocalHost(cfg.server) && cfg.encrypt !== false)) throw e;
        pool = await Database._open({ ...cfg, encrypt: false }); // local : repli sans chiffrement
      }
      const r = await pool.request().query('SELECT @@VERSION AS v');
      const initialized = await pool.request().query("SELECT OBJECT_ID(N'dbo.SchemaInfo', N'U') AS id");
      return {
        ok: true,
        state: initialized.recordset[0].id ? 'ready' : 'empty-db',
        version: String(r.recordset[0].v).split('\n')[0],
      };
    } catch (err) {
      if (!/Cannot open database/i.test(String(err && err.message))) return { ok: false, error: friendlyError(err) };
    } finally {
      if (pool) await pool.close().catch(() => {});
    }
    // 2) la base n'existe pas : le serveur est-il joignable via master ?
    let master;
    try {
      master = await new sql.ConnectionPool(buildSqlConfig(cfg, 'master')).connect();
      const r = await master.request().query('SELECT @@VERSION AS v');
      return { ok: true, state: 'will-create', version: String(r.recordset[0].v).split('\n')[0] };
    } catch (err) {
      return { ok: false, error: friendlyError(err) };
    } finally {
      if (master) await master.close().catch(() => {});
    }
  }

  /** Connecte, crée la base si besoin, applique le schéma. */
  async initialize() {
    try {
      this.pool = await this._connect();
    } catch (err) {
      if (!/Cannot open database/i.test(String(err && err.message))) throw new Error(friendlyError(err));
      await this._createDatabase();
      try {
        this.pool = await this._connect();
      } catch (err2) {
        throw new Error(friendlyError(err2));
      }
    }
    await this._withRetry(() => this.ensureSchema());
  }

  async _createDatabase() {
    let master;
    try {
      master = await new sql.ConnectionPool(buildSqlConfig(this.cfg, 'master')).connect();
      const name = this.cfg.database || 'ImmoGestion';
      await master.request().query(`IF DB_ID(N'${name.replace(/'/g, "''")}') IS NULL CREATE DATABASE ${q(name)};`);
    } catch (err) {
      const hint = /permission|denied/i.test(String(err && err.message))
        ? ` Ce compte n'a pas le droit de créer une base : demandez à l'administrateur SQL de créer la base « ${this.cfg.database} » puis réessayez.`
        : '';
      throw new Error(friendlyError(err) + hint);
    } finally {
      if (master) await master.close().catch(() => {});
    }
  }

  async ensureSchema() {
    for (const stmt of buildSchemaStatements()) await this.pool.request().batch(stmt);
    const r = await this.pool.request().query('SELECT MAX(Version) AS v FROM dbo.SchemaInfo');
    if ((r.recordset[0].v || 0) > SCHEMA_VERSION) {
      throw new Error('Cette base a été créée par une version plus récente de ImmoGestion. Mettez l\'application à jour.');
    }
  }

  /**
   * Lit toutes les données. Les objets restent sous forme de chaînes JSON : le renderer les parse
   * et les garde comme référence pour ne renvoyer plus tard que ce qui a changé.
   * @returns {{collections:Object, kv:Object, meta:Object}}
   */
  async loadAll() {
    try {
      return await this._withRetry(() => this._loadAll());
    } catch (err) {
      throw new Error(friendlyError(err)); // message lisible dans la fenêtre de l'application
    }
  }

  async _loadAll() {
    const collections = {};
    for (const [name, ent] of Object.entries(ENTITIES)) {
      if (ent.mode === 'replaceAll') {
        const r = await this.pool.request().query(`SELECT Data FROM dbo.${q(ent.table)} ORDER BY Position`);
        collections[name] = r.recordset.map((row) => ({ json: row.Data }));
      } else {
        const order = ent.orderBy || 'Seq ASC';
        const top = ent.loadLimit ? `TOP (${Number(ent.loadLimit)}) ` : '';
        const r = await this.pool.request().query(`SELECT ${top}Id, Data FROM dbo.${q(ent.table)} ORDER BY ${order}`);
        collections[name] = r.recordset.map((row) => ({ id: row.Id, json: row.Data }));
      }
    }
    const kv = {};
    const p = await this.pool.request().query('SELECT Cle, Valeur FROM dbo.Parametres');
    for (const row of p.recordset) kv[row.Cle] = row.Valeur;
    const meta = {
      byId: Object.keys(ENTITIES).filter((n) => ENTITIES[n].mode === 'byId'),
      appendOnly: Object.keys(ENTITIES).filter((n) => ENTITIES[n].appendOnly),
      replaceAll: Object.keys(ENTITIES).filter((n) => ENTITIES[n].mode === 'replaceAll'),
    };
    return { collections, kv, meta };
  }

  /**
   * Applique un lot de modifications dans UNE transaction (tout ou rien).
   * changes = {
   *   collections: { <nom>: { upsert:[{id,json}], remove:[id], replace:[json,...] } },
   *   kv: { <cle>: <json|null> }
   * }
   */
  applyChanges(changes, by) {
    const run = () => this._withRetry(() => this._apply(changes, by)); // l'écriture est atomique : rejouable sans risque
    this._queue = this._queue.then(run, run); // sérialise les écritures
    return this._queue;
  }

  async _apply(changes, by) {
    const user = by ? String(by).slice(0, 200) : null;
    const tx = new sql.Transaction(this.pool);
    await tx.begin();
    try {
      for (const [name, ch] of Object.entries((changes && changes.collections) || {})) {
        const ent = ENTITIES[name];
        if (!ent) throw new Error('Collection inconnue : ' + name); // jamais de SQL construit depuis une entrée libre
        const t = `dbo.${q(ent.table)}`;

        if (ent.mode === 'replaceAll') {
          if (Array.isArray(ch.replace)) {
            await new sql.Request(tx).query(`DELETE FROM ${t}`);
            for (let i = 0; i < ch.replace.length; i++) {
              await new sql.Request(tx)
                .input('P', sql.Int, i)
                .input('Data', sql.NVarChar(sql.MAX), ch.replace[i])
                .input('By', sql.NVarChar(200), user)
                .query(`INSERT INTO ${t} (Position, Data, UpdatedBy) VALUES (@P, @Data, @By)`);
            }
          }
          continue;
        }

        if (ch.clear) await new sql.Request(tx).query(`DELETE FROM ${t}`);
        for (const id of ch.remove || []) {
          await new sql.Request(tx).input('Id', sql.NVarChar(64), String(id)).query(`DELETE FROM ${t} WHERE Id = @Id`);
        }
        for (const row of ch.upsert || []) {
          const obj = JSON.parse(row.json);
          const req = new sql.Request(tx)
            .input('Id', sql.NVarChar(64), String(row.id))
            .input('Data', sql.NVarChar(sql.MAX), row.json)
            .input('By', sql.NVarChar(200), user);
          ent.cols.forEach(([, type, extract], i) => req.input(`c${i}`, sqlType(type), extract(obj)));
          await req.query(upsertSql(name));
        }
      }

      for (const [key, value] of Object.entries((changes && changes.kv) || {})) {
        const req = new sql.Request(tx).input('K', sql.NVarChar(150), key);
        if (value === null || value === undefined) {
          await req.query('DELETE FROM dbo.Parametres WHERE Cle = @K');
        } else {
          await req
            .input('V', sql.NVarChar(sql.MAX), value)
            .input('By', sql.NVarChar(200), user)
            .query(`UPDATE dbo.Parametres WITH (UPDLOCK, SERIALIZABLE) SET Valeur = @V, UpdatedAt = SYSUTCDATETIME(), UpdatedBy = @By WHERE Cle = @K;
IF @@ROWCOUNT = 0 INSERT INTO dbo.Parametres (Cle, Valeur, UpdatedBy) VALUES (@K, @V, @By);`);
        }
      }
      await tx.commit();
    } catch (err) {
      await tx.rollback().catch(() => {});
      throw err;
    }
  }

  async close() {
    if (this.pool) await this.pool.close().catch(() => {});
    this.pool = null;
  }
}

module.exports = { Database, buildSqlConfig, friendlyError, sqlType, upsertSql, isTransient, isLocalHost };
