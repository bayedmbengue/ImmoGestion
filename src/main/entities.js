'use strict';
/**
 * Description des tables SQL Server et du mappage avec l'objet JS `DB` de l'application.
 *
 * Principe : chaque élément de `DB.<collection>` est stocké dans une ligne ; la colonne
 * `Data` contient l'objet JSON COMPLET (source de vérité, aucune perte de champ) et les
 * colonnes typées sont dérivées de cet objet pour permettre les requêtes SQL / Power BI.
 *
 * mode 'byId'       : chaque objet possède un `id` -> une ligne par objet (upsert / delete ciblés)
 * mode 'replaceAll' : collection sans identifiant fiable (ex. liste d'années) -> table réécrite
 *                     en entier quand elle change (collections petites et rarement modifiées)
 */

// ── Convertisseurs tolérants : les valeurs de l'appli sont parfois des chaînes ("273300") ──
const str = (max) => (v) => (v === undefined || v === null || v === '' ? null : String(v).slice(0, max));
const num = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && Math.abs(n) < 1e15 ? n : null;
};
const int = (v) => {
  const n = num(v);
  return n === null ? null : Math.trunc(n);
};
const date = (v) => {
  if (!v) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
};
const datetime = (v) => {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

// cols : [nomColonne, typeSQL, extracteur(objet)]
const ENTITIES = {
  immobilisations: {
    table: 'Immobilisations', mode: 'byId',
    cols: [
      ['Code', 'NVARCHAR(200)', (o) => str(200)(o.code)],
      ['Designation', 'NVARCHAR(500)', (o) => str(500)(o.designation)],
      ['Categorie', 'NVARCHAR(200)', (o) => str(200)(o.categorie)],
      ['Nature', 'NVARCHAR(200)', (o) => str(200)(o.nature)],
      ['Financement', 'NVARCHAR(200)', (o) => str(200)(o.financement)],
      ['ValeurOrigine', 'DECIMAL(19,2)', (o) => num(o.vo)],
      ['Fournisseur', 'NVARCHAR(300)', (o) => str(300)(o.fournisseur)],
      ['Affectation', 'NVARCHAR(300)', (o) => str(300)(o.affectation)],
      ['Methode', 'NVARCHAR(20)', (o) => str(20)(o.methode)],
      ['DureeAns', 'DECIMAL(9,2)', (o) => num(o.duree)],
      ['Taux', 'DECIMAL(18,8)', (o) => num(o.taux)],
      ['DateAcquisition', 'DATE', (o) => date(o.dateAcq)],
      ['Calendrier', 'INT', (o) => int(o.cal)],
      ['Statut', 'NVARCHAR(30)', (o) => str(30)(o.statut)],
      ['CompteImmo', 'NVARCHAR(30)', (o) => str(30)(o.ci)],
      ['CompteAmort', 'NVARCHAR(30)', (o) => str(30)(o.ca)],
    ],
    indexes: ['Code', 'Statut', 'Categorie'],
  },
  sorties: {
    table: 'Sorties', mode: 'byId',
    cols: [
      ['ImmoId', 'NVARCHAR(64)', (o) => str(64)(o.immoId)],
      ['Code', 'NVARCHAR(200)', (o) => str(200)(o.code)],
      ['Motif', 'NVARCHAR(50)', (o) => str(50)(o.motif)],
      ['DateSortie', 'DATE', (o) => date(o.date)],
      ['Statut', 'NVARCHAR(30)', (o) => str(30)(o.statut)],
      ['ValeurOrigine', 'DECIMAL(19,2)', (o) => num(o.vo)],
      ['Vnc', 'DECIMAL(19,2)', (o) => num(o.vnc)],
      ['PrixCession', 'DECIMAL(19,2)', (o) => num(o.prix)],
      ['PlusMoinsValue', 'DECIMAL(19,2)', (o) => num(o.pm)],
    ],
    indexes: ['ImmoId'],
  },
  affectations: {
    table: 'Affectations', mode: 'byId',
    cols: [
      ['ImmoId', 'NVARCHAR(64)', (o) => str(64)(o.immoId)],
      ['Code', 'NVARCHAR(200)', (o) => str(200)(o.code)],
      ['DateAffectation', 'DATE', (o) => date(o.date)],
      ['Ancien', 'NVARCHAR(300)', (o) => str(300)(o.ancien)],
      ['Nouveau', 'NVARCHAR(300)', (o) => str(300)(o.nouveau)],
      ['Responsable', 'NVARCHAR(300)', (o) => str(300)(o.resp)],
    ],
    indexes: ['ImmoId'],
  },
  journal: {
    table: 'JournalAudit', mode: 'byId',
    cols: [
      ['Horodatage', 'DATETIME2(3)', (o) => datetime(o.ts)],
      ['Utilisateur', 'NVARCHAR(200)', (o) => str(200)(o.user)],
      ['Role', 'NVARCHAR(50)', (o) => str(50)(o.role)],
      ['Action', 'NVARCHAR(50)', (o) => str(50)(o.action)],
      ['Entite', 'NVARCHAR(100)', (o) => str(100)(o.entity)],
    ],
    indexes: ['Horodatage'],
    orderBy: 'Horodatage DESC, Seq DESC', // le journal est tenu « plus récent en premier »
    // Piste d'audit : l'application n'en garde que 1000 en mémoire, mais SQL Server conserve TOUT.
    // Une suppression en mémoire (rognage à 1000) n'efface donc rien ; seule une purge explicite
    // (journal vidé par l'administrateur) vide la table.
    appendOnly: true, loadLimit: 1000,
  },
  categories: {
    table: 'Categories', mode: 'byId',
    cols: [
      ['Libelle', 'NVARCHAR(200)', (o) => str(200)(o.libelle)],
      ['DureeAns', 'DECIMAL(9,2)', (o) => num(o.duree)],
      ['Methode', 'NVARCHAR(20)', (o) => str(20)(o.methode)],
      ['CompteImmo', 'NVARCHAR(30)', (o) => str(30)(o.cptImmo)],
      ['CompteAmort', 'NVARCHAR(30)', (o) => str(30)(o.cptAmort)],
      ['CompteDotation', 'NVARCHAR(30)', (o) => str(30)(o.cptDot)],
    ],
  },
  utilisateurs: {
    table: 'Utilisateurs', mode: 'byId',
    cols: [
      ['Nom', 'NVARCHAR(200)', (o) => str(200)(o.nom)],
      ['Email', 'NVARCHAR(320)', (o) => str(320)(o.email && String(o.email).toLowerCase())],
      ['Role', 'NVARCHAR(50)', (o) => str(50)(o.role)],
      ['Statut', 'NVARCHAR(20)', (o) => str(20)(o.statut)],
    ],
    indexes: ['Email'],
  },
  roles: {
    table: 'Roles', mode: 'byId',
    cols: [['Libelle', 'NVARCHAR(200)', (o) => str(200)(o.libelle)]],
  },
  ecritures_log: {
    table: 'EcrituresLog', mode: 'byId',
    cols: [
      ['DateEcriture', 'DATE', (o) => date(o.date)],
      ['Libelle', 'NVARCHAR(500)', (o) => str(500)(o.label)],
      ['GenerePar', 'NVARCHAR(200)', (o) => str(200)(o.genBy)],
      ['Mode', 'NVARCHAR(50)', (o) => str(50)(o.mode)],
      ['Exercice', 'NVARCHAR(10)', (o) => str(10)(o.yr)],
    ],
  },
  budgetLines: {
    table: 'LignesBudget', mode: 'byId',
    cols: [
      ['Exercice', 'INT', (o) => int(o.yr)],
      ['Designation', 'NVARCHAR(500)', (o) => str(500)(o.des)],
      ['Categorie', 'NVARCHAR(200)', (o) => str(200)(o.cat)],
      ['ValeurOrigine', 'DECIMAL(19,2)', (o) => num(o.vo)],
      ['Statut', 'NVARCHAR(30)', (o) => str(30)(o.statut)],
    ],
  },
  // Collections sans identifiant : réécrites en bloc
  inventairesContradictoires: { table: 'InventairesContradictoires', mode: 'replaceAll' },
  inventaires: { table: 'InventairesSituations', mode: 'replaceAll' },
  exercicesClos: { table: 'ExercicesClos', mode: 'replaceAll' },
  axes: { table: 'AxesAnalytiques', mode: 'replaceAll' },
  lieux: { table: 'Lieux', mode: 'replaceAll' },
};

/** Clé de la table Parametres contenant DB.params */
const PARAMS_KEY = 'params';
/** Préfixe des clés de DB inconnues (évolutions futures de l'application) : aucune donnée perdue */
const EXTRA_PREFIX = 'db:';
/** Préfixe des réglages applicatifs (licence, date de début de démo, dernière sauvegarde…) */
const APP_PREFIX = 'app:';

const SCHEMA_VERSION = 1;

module.exports = { ENTITIES, PARAMS_KEY, EXTRA_PREFIX, APP_PREFIX, SCHEMA_VERSION };
