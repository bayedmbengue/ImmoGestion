# ImmoGestion Desktop — application Windows + SQL Server

Version bureau de votre application ImmoGestion (immobilisations, SYSCOHADA). **L'interface et tous les calculs
d'amortissement sont ceux de votre application d'origine** ; seul le stockage change : les données sont
enregistrées dans **SQL Server** au lieu de `localStorage` / Supabase.

## 1. Prérequis

| Poste | Ce qu'il faut |
|---|---|
| Serveur | SQL Server 2016 ou plus récent (Express, Developer, Standard…). **TCP/IP activé** (Gestionnaire de configuration SQL Server → Protocoles). Authentification SQL (mode mixte) ou compte de domaine. |
| Poste de développement | Node.js 20+ |
| Postes utilisateurs | Windows 10/11 (installeur fourni par `npm run dist`) |

> LocalDB n'est pas supporté (pas de TCP). Utilisez SQL Server Express.

## 2. Démarrer

```bash
npm install
npm start
```
Au premier lancement, un écran demande le serveur, la base et l'identifiant. Si la base n'existe pas elle est **créée
automatiquement** (le compte doit avoir le droit `CREATE DATABASE`, sinon faites créer une base vide par votre DBA),
ainsi que toutes les tables. Le mot de passe SQL est chiffré avec le coffre Windows de l'utilisateur.
Ensuite l'écran de connexion propose de **créer le compte administrateur**.

Créer un compte SQL dédié (recommandé, droits minimaux une fois la base créée) :
```sql
CREATE LOGIN immo_app WITH PASSWORD = 'Mot-de-passe-solide-1!';
USE ImmoGestion; CREATE USER immo_app FOR LOGIN immo_app;
ALTER ROLE db_datareader ADD MEMBER immo_app; ALTER ROLE db_datawriter ADD MEMBER immo_app;
GRANT CREATE TABLE, ALTER ON SCHEMA::dbo TO immo_app;   -- seulement pour la 1re ouverture (création des tables)
```

## 3. Reprendre vos données existantes

Depuis l'ancienne application : **Sauvegarder** (fichier JSON), puis :
```bash
node scripts/import-backup.js "ImmoGestion_backup.json" --server localhost --instance SQLEXPRESS \
     --database ImmoGestion --user immo_app --password "..."
```
(ou, dans l'application : Paramètres → Sauvegarde → Restaurer). Les comptes utilisateurs importés gardent leur mot de passe.

## 4. Construire l'installeur Windows

```bash
npm run dist      # → dist/ImmoGestion Setup 2.0.0.exe
```
Déploiement en parc : placez un fichier `%PROGRAMDATA%\ImmoGestion\db-config.json` (même format que
`%APPDATA%\ImmoGestion\db-config.json`, champs `server, port, instance, database, authType, user, password, encrypt,
trustServerCertificate`) pour préconfigurer les postes. Attention : le mot de passe y est en clair, protégez le dossier.

## 5. Ce qui est stocké dans SQL Server

Une table par type d'objet (`Immobilisations`, `Sorties`, `Affectations`, `JournalAudit`, `Categories`, `Utilisateurs`,
`Roles`, `EcrituresLog`, `LignesBudget`, …) avec des **colonnes typées** (valeur d'origine, date d'acquisition, statut…)
utilisables en SQL / Power BI, et une colonne `Data` (JSON) qui conserve l'objet complet : aucune donnée n'est perdue.
`Parametres` contient les paramètres, la licence, etc. Le **journal d'audit est conservé intégralement** en base
(l'écran n'affiche que les 1000 dernières entrées, comme avant).

Exemple :
```sql
SELECT Code, Designation, ValeurOrigine, DateAcquisition FROM dbo.Immobilisations WHERE Statut = 'actif';
```

## 6. Ce qui a été modifié par rapport à l'application d'origine

Le script `tools/patch_app.py` applique, de façon vérifiée, chaque modification à votre `app.js` :

* Stockage : `localStorage` / Supabase → SQL Server (enregistrement différentiel : seules les lignes modifiées sont écrites, en transaction).
* **Sécurité** : suppression des accès codés en dur (`admin/admin123`, `compta123`, `gest123`) et du compte caché `admin@org.sn` recréé automatiquement ; création du 1er administrateur à la première utilisation ; sel de mot de passe cryptographique ; blocage 30 s après 5 échecs ; échecs de connexion tracés dans le journal.
* Électron : `prompt()` (inexistant) remplacé par une boîte de saisie ; CSP stricte ; Chart.js, police Inter et générateur de QR code **embarqués** (l'application fonctionne hors ligne).
* QR codes : générés localement (l'original envoyait les codes d'actifs à `api.qrserver.com`).
* Corrections de bugs : `def` jamais défini dans `dbLoad` (exception à chaque chargement, qui retombait sur les données de démonstration) ; licence inutilisable (`xorEncrypt` supprimé mais encore appelé).
* Démarrage sans données de démonstration.

## 7. Limites connues

* **Multi-postes** : plusieurs postes peuvent partager la base ; chaque poste n'écrit que les lignes qu'il modifie. Mais les données sont lues au démarrage : un poste ne voit pas en direct les modifications des autres (menu Fichier → *Recharger les données*, F5). Si deux postes modifient la **même** fiche, la dernière écriture gagne. Les petites listes sans identifiant (`axes`, `exercicesClos`, `lieux`, inventaires) sont réécrites en bloc.
* Les pièces jointes (base64) restent dans la fiche de l'immobilisation : prévoir une base de taille raisonnable.
* Le hachage des mots de passe reste SHA-256 + sel (comme l'original). Pour des données sensibles, prévoir PBKDF2/bcrypt.
* La licence/démo est vérifiée côté client : elle ne résiste pas à un utilisateur déterminé.
* Voir `docs/DEFAUTS_SOURCE.md` : défauts hérités de l'application d'origine non corrigés.

## 8. Tests

```bash
npm test                                                        # logique de persistance, schéma, import (18 tests)
xvfb-run -a npx electron test/smoke/run.js --no-sandbox          # interface complète avec base simulée (Linux)
```
Le test de connexion réelle à SQL Server n'a pas pu être exécuté dans l'environnement de développement : validez-le sur votre serveur (écran de configuration → *Tester la connexion*).
