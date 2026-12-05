'use strict';
const { ENTITIES, SCHEMA_VERSION } = require('./entities');

const q = (name) => `[${String(name).replace(/]/g, ']]')}]`;
const META = `
  CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_{T}_CreatedAt DEFAULT SYSUTCDATETIME(),
  UpdatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_{T}_UpdatedAt DEFAULT SYSUTCDATETIME(),
  UpdatedBy NVARCHAR(200) NULL`;

function createTableSql(ent) {
  const t = ent.table;
  const meta = META.replace(/\{T\}/g, t);
  if (ent.mode === 'replaceAll') {
    return `IF OBJECT_ID(N'dbo.${t}', N'U') IS NULL
CREATE TABLE dbo.${q(t)} (
  Position INT NOT NULL CONSTRAINT PK_${t} PRIMARY KEY,
  Data NVARCHAR(MAX) NOT NULL,${meta}
);`;
  }
  const cols = ent.cols.map(([n, type]) => `  ${q(n)} ${type} NULL,`).join('\n');
  return `IF OBJECT_ID(N'dbo.${t}', N'U') IS NULL
CREATE TABLE dbo.${q(t)} (
  Id NVARCHAR(64) NOT NULL CONSTRAINT PK_${t} PRIMARY KEY,
  Seq BIGINT IDENTITY(1,1) NOT NULL,
${cols}
  Data NVARCHAR(MAX) NOT NULL CONSTRAINT CK_${t}_Json CHECK (ISJSON(Data) = 1),${meta}
);`;
}

function indexSql(ent) {
  return (ent.indexes || []).map((c) => {
    const ix = `IX_${ent.table}_${c}`;
    return `IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'${ix}' AND object_id = OBJECT_ID(N'dbo.${ent.table}'))
CREATE INDEX ${ix} ON dbo.${q(ent.table)} (${q(c)});`;
  });
}

/** Retourne la liste des lots T-SQL à exécuter (un lot = un appel). */
function buildSchemaStatements() {
  const out = [];
  out.push(`IF OBJECT_ID(N'dbo.SchemaInfo', N'U') IS NULL
CREATE TABLE dbo.SchemaInfo (
  Version INT NOT NULL CONSTRAINT PK_SchemaInfo PRIMARY KEY,
  AppliedAt DATETIME2(3) NOT NULL CONSTRAINT DF_SchemaInfo_AppliedAt DEFAULT SYSUTCDATETIME()
);`);
  out.push(`IF OBJECT_ID(N'dbo.Parametres', N'U') IS NULL
CREATE TABLE dbo.Parametres (
  Cle NVARCHAR(150) NOT NULL CONSTRAINT PK_Parametres PRIMARY KEY,
  Valeur NVARCHAR(MAX) NULL,
  UpdatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_Parametres_UpdatedAt DEFAULT SYSUTCDATETIME(),
  UpdatedBy NVARCHAR(200) NULL
);`);
  for (const ent of Object.values(ENTITIES)) {
    out.push(createTableSql(ent));
    out.push(...indexSql(ent));
  }
  out.push(`IF NOT EXISTS (SELECT 1 FROM dbo.SchemaInfo WHERE Version = ${SCHEMA_VERSION})
INSERT INTO dbo.SchemaInfo (Version) VALUES (${SCHEMA_VERSION});`);
  return out;
}

module.exports = { buildSchemaStatements, q };
