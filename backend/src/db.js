// Couche base de données PostgreSQL
// API simple type prepare/get/all/run (async) : ? → $1,$2…
// Production : pg + DATABASE_URL
// Tests : PGlite (Postgres en mémoire)

import fs from "fs";
import pg from "pg";
import { runMigrations } from "./migrate.js";

const { Pool } = pg;

// convertit les ? en $1, $2, …
export function toPgParams(sql) {
  let n = 0;
  return sql.replace(/\?/g, function () {
    n = n + 1;
    return "$" + n;
  });
}

// enveloppe un client qui a .query(sql, params)
export function wrapQueryClient(client, options) {
  const opts = options || {};
  const isPool = opts.isPool === true;

  const db = {
    _client: client,
    _isPool: isPool,

    prepare: function (sql) {
      const pgSql = toPgParams(sql);
      return {
        get: async function () {
          const params = Array.prototype.slice.call(arguments);
          const res = await client.query(pgSql, params);
          if (!res.rows || res.rows.length === 0) {
            return undefined;
          }
          return res.rows[0];
        },
        all: async function () {
          const params = Array.prototype.slice.call(arguments);
          const res = await client.query(pgSql, params);
          return res.rows || [];
        },
        run: async function () {
          const params = Array.prototype.slice.call(arguments);
          const res = await client.query(pgSql, params);
          // pg : rowCount ; PGlite : affectedRows
          let n = 0;
          if (res.rowCount != null) {
            n = res.rowCount;
          } else if (res.affectedRows != null) {
            n = res.affectedRows;
          }
          return {
            changes: n,
            rowCount: n,
          };
        },
      };
    },

    exec: async function (sql) {
      await client.query(sql);
    },

    query: async function (sql, params) {
      return client.query(sql, params || []);
    },

    // transaction async
    transaction: async function (fn) {
      if (isPool) {
        const conn = await client.connect();
        try {
          await conn.query("BEGIN");
          const tx = wrapQueryClient(conn, { isPool: false });
          await fn(tx);
          await conn.query("COMMIT");
        } catch (err) {
          try {
            await conn.query("ROLLBACK");
          } catch (e2) {
            // ignore
          }
          throw err;
        } finally {
          conn.release();
        }
        return;
      }

      await client.query("BEGIN");
      try {
        const tx = wrapQueryClient(client, { isPool: false });
        await fn(tx);
        await client.query("COMMIT");
      } catch (err) {
        try {
          await client.query("ROLLBACK");
        } catch (e2) {
          // ignore
        }
        throw err;
      }
    },

    close: async function () {
      if (client.end) {
        await client.end();
      } else if (client.close) {
        await client.close();
      }
    },
  };
  return db;
}

export function positiveInt(value, fallback) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    return fallback;
  }
  return n;
}

export function pgPoolOptions(connectionString) {
  return {
    connectionString: connectionString,
    max: positiveInt(process.env.PG_POOL_MAX, 10),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    statement_timeout: positiveInt(process.env.PG_STATEMENT_TIMEOUT_MS, 30000),
  };
}

// Sans écouteur, une connexion inactive coupée par le serveur (redémarrage,
// pg_terminate_backend, DROP DATABASE ... WITH (FORCE)) remonte en exception
// non gérée et arrête le processus. Le pool a déjà retiré la connexion fautive,
// il suffit de le signaler.
export function watchPoolErrors(pool, log) {
  const write = log || console.error;
  pool.on("error", function (err) {
    write("PostgreSQL : connexion inactive perdue (" + err.message + ")");
  });
  return pool;
}

export function getDatabaseUrl() {
  return (
    process.env.DATABASE_URL ||
    "postgresql://taskora:taskora@127.0.0.1:5432/taskora"
  );
}

export function getUploadDir() {
  const base = process.env.UPLOAD_DIR || "./data/uploads";
  if (!fs.existsSync(base)) {
    fs.mkdirSync(base, { recursive: true });
  }
  return base;
}

// schéma complet Postgres (1 instruction à la fois : PGlite n'accepte pas le multi-statement)
export async function initSchema(db) {
  const statements = [
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      oauth_provider TEXT,
      oauth_id TEXT,
      is_admin BOOLEAN NOT NULL DEFAULT FALSE
    )`,
    `CREATE TABLE IF NOT EXISTS boards (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      owner_id TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS board_members (
      board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('owner', 'member')),
      PRIMARY KEY (board_id, user_id)
    )`,
    `CREATE TABLE IF NOT EXISTS columns (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      position INTEGER NOT NULL,
      archived_at TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS cards (
      id TEXT PRIMARY KEY,
      column_id TEXT NOT NULL REFERENCES columns(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      position INTEGER NOT NULL,
      due_date TEXT,
      archived_at TEXT,
      cover_color TEXT,
      assignee_id TEXT REFERENCES users(id)
    )`,
    `CREATE TABLE IF NOT EXISTS labels (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      color TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS card_labels (
      card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      label_id TEXT NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
      PRIMARY KEY (card_id, label_id)
    )`,
    `CREATE TABLE IF NOT EXISTS checklists (
      id TEXT PRIMARY KEY,
      card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      position INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS checklist_items (
      id TEXT PRIMARY KEY,
      checklist_id TEXT NOT NULL REFERENCES checklists(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      is_done INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS card_comments (
      id TEXT PRIMARY KEY,
      card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id),
      body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS board_invites (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
      token TEXT NOT NULL UNIQUE,
      email TEXT,
      role TEXT NOT NULL DEFAULT 'member',
      expires_at TEXT NOT NULL,
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL,
      accepted_at TEXT,
      accepted_by TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS activity_events (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
      actor_id TEXT REFERENCES users(id),
      type TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS card_attachments (
      id TEXT PRIMARY KEY,
      card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      storage_name TEXT NOT NULL,
      uploaded_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_cards_assignee ON cards(assignee_id)`,
    `CREATE INDEX IF NOT EXISTS idx_cards_column_pos ON cards(column_id, position)`,
    `CREATE INDEX IF NOT EXISTS idx_cards_archived ON cards(column_id, archived_at) WHERE archived_at IS NOT NULL`,
    `CREATE INDEX IF NOT EXISTS idx_columns_board_pos ON columns(board_id, position)`,
    `CREATE INDEX IF NOT EXISTS idx_board_members_user ON board_members(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_labels_board ON labels(board_id, name)`,
    `CREATE INDEX IF NOT EXISTS idx_checklists_card ON checklists(card_id, position)`,
    `CREATE INDEX IF NOT EXISTS idx_checklist_items_list ON checklist_items(checklist_id, position)`,
    `CREATE INDEX IF NOT EXISTS idx_comments_card ON card_comments(card_id, created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_attachments_card ON card_attachments(card_id, created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_activity_board ON activity_events(board_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_invites_board ON board_invites(board_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_users_oauth ON users(oauth_provider, oauth_id) WHERE oauth_id IS NOT NULL`,
    `DROP INDEX IF EXISTS idx_cards_column`,
    `DROP INDEX IF EXISTS idx_columns_board`,
  ];

  for (let i = 0; i < statements.length; i++) {
    await db.exec(statements[i]);
  }
}

export async function getDb(options) {
  const opts = options || {};
  let db;

  if (opts.pglite || process.env.DB_DRIVER === "pglite") {
    const { PGlite } = await import("@electric-sql/pglite");
    const lite = new PGlite();
    const client = {
      query: async function (sql, params) {
        return lite.query(sql, params || []);
      },
      end: async function () {
        await lite.close();
      },
    };
    db = wrapQueryClient(client, { isPool: false });
  } else {
    const url = opts.connectionString || getDatabaseUrl();
    const pool = watchPoolErrors(new Pool(pgPoolOptions(url)));
    try {
      await pool.query("SELECT 1");
    } catch (err) {
      await pool.end().catch(function () {});
      throw new Error(
        "Impossible de se connecter à PostgreSQL. " +
          "Définis DATABASE_URL ou lance : docker compose up -d postgres. " +
          "Détail : " +
          err.message
      );
    }
    db = wrapQueryClient(pool, { isPool: true });
  }

  await initSchema(db);
  await runMigrations(db);
  return db;
}

// Colonnes exportées par la sauvegarde d'instance, table par table.
// Liste blanche : une colonne ajoutée plus tard ne sort pas tant qu'on ne l'a
// pas classée ici ou dans BACKUP_EXCLUDED_COLUMNS (un test le vérifie).
export const BACKUP_COLUMNS = {
  users: ["id", "email", "name", "created_at", "is_admin"],
  boards: ["id", "title", "description", "owner_id", "created_at"],
  board_members: ["board_id", "user_id", "role"],
  columns: ["id", "board_id", "title", "position", "archived_at"],
  cards: [
    "id",
    "column_id",
    "title",
    "description",
    "position",
    "due_date",
    "archived_at",
    "cover_color",
    "assignee_id",
    "imported_assignee_name",
  ],
  labels: ["id", "board_id", "name", "color"],
  card_labels: ["card_id", "label_id"],
  checklists: ["id", "card_id", "title", "position"],
  checklist_items: ["id", "checklist_id", "text", "is_done", "position"],
  card_comments: ["id", "card_id", "user_id", "body", "created_at", "updated_at", "imported_author_name"],
  board_invites: [
    "id",
    "board_id",
    "email",
    "role",
    "expires_at",
    "created_by",
    "created_at",
    "accepted_at",
    "accepted_by",
  ],
  activity_events: ["id", "board_id", "actor_id", "type", "payload", "created_at"],
  card_attachments: [
    "id",
    "card_id",
    "filename",
    "mime",
    "size",
    "storage_name",
    "uploaded_by",
    "created_at",
  ],
  schema_migrations: ["id", "applied_at"],
};

// Jamais exportées : empreintes de mot de passe, identifiants OAuth,
// jetons d'invitation (ils suffisent à rejoindre un board).
export const BACKUP_EXCLUDED_COLUMNS = {
  users: ["password_hash", "oauth_provider", "oauth_id"],
  board_invites: ["token"],
};

export async function dumpTablesForBackup(db) {
  const out = {};
  const tables = Object.keys(BACKUP_COLUMNS);
  for (let i = 0; i < tables.length; i++) {
    const name = tables[i];
    // noms de tables et de colonnes fixes, jamais issus de la requête
    const cols = BACKUP_COLUMNS[name]
      .map(function (c) {
        return '"' + c + '"';
      })
      .join(", ");
    out[name] = await db.prepare("SELECT " + cols + " FROM " + name).all();
  }
  return out;
}
