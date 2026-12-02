const fs = require('fs');
const path = require('path');

const DB_CLIENT = (process.env.DB_CLIENT || 'sqlite').toLowerCase();

let sqliteDb = null;
let mysqlPool = null;

function initDb() {
  if (DB_CLIENT === 'mysql') {
    if (!mysqlPool) {
      const mysql = require('mysql2/promise');
      mysqlPool = mysql.createPool({
        host: process.env.DB_HOST || '127.0.0.1',
        port: Number(process.env.DB_PORT || 3306),
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || '',
        database: process.env.DB_NAME || 'expense_budget_db',
        waitForConnections: true,
        connectionLimit: 10,
        namedPlaceholders: false,
      });
    }
    return;
  }

  if (!sqliteDb) {
    const { DatabaseSync } = require('node:sqlite');
    const dbPath = path.resolve(
      process.cwd(),
      process.env.SQLITE_PATH || './database/expense_tracker.db'
    );
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    sqliteDb = new DatabaseSync(dbPath);
    sqliteDb.exec('PRAGMA foreign_keys = ON;');
    sqliteDb.exec('PRAGMA journal_mode = WAL;');

    const exists = sqliteDb
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'")
      .get();

    if (!exists) {
      const schemaPath = path.resolve(process.cwd(), 'database/schema_sqlite.sql');
      const schemaSql = fs.readFileSync(schemaPath, 'utf8');
      sqliteDb.exec(schemaSql);
      console.log('[DB] Initialized SQLite database with 3NF schema, views, triggers, and seed data.');
    }
  }
}

function resetSqliteDatabase() {
  if (DB_CLIENT !== 'sqlite') {
    throw new Error('resetSqliteDatabase is only supported in sqlite mode.');
  }
  initDb();
  const schemaPath = path.resolve(process.cwd(), 'database/schema_sqlite.sql');
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  sqliteDb.exec(schemaSql);
}

function normalizeRows(rows) {
  return rows.map((row) => ({ ...row }));
}

async function query(sql, params = [], conn = null) {
  initDb();
  if (DB_CLIENT === 'mysql') {
    const runner = conn || mysqlPool;
    const [rows] = await runner.execute(sql, params);
    return rows;
  }
  const stmt = sqliteDb.prepare(sql);
  return normalizeRows(stmt.all(...params));
}

async function getOne(sql, params = [], conn = null) {
  const rows = await query(sql, params, conn);
  return rows.length > 0 ? rows[0] : null;
}

async function execute(sql, params = [], conn = null) {
  initDb();
  if (DB_CLIENT === 'mysql') {
    const runner = conn || mysqlPool;
    const [result] = await runner.execute(sql, params);
    return {
      insertId: result.insertId,
      changes: result.affectedRows,
    };
  }
  const stmt = sqliteDb.prepare(sql);
  const info = stmt.run(...params);
  return {
    insertId: Number(info.lastInsertRowid || 0),
    changes: Number(info.changes || 0),
  };
}

async function transaction(fn) {
  initDb();
  if (DB_CLIENT === 'mysql') {
    const conn = await mysqlPool.getConnection();
    await conn.beginTransaction();
    try {
      const tx = {
        query: (sql, params = []) => query(sql, params, conn),
        getOne: (sql, params = []) => getOne(sql, params, conn),
        execute: (sql, params = []) => execute(sql, params, conn),
      };
      const result = await fn(tx);
      await conn.commit();
      return result;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  sqliteDb.exec('BEGIN IMMEDIATE;');
  try {
    const tx = {
      query: (sql, params = []) => query(sql, params),
      getOne: (sql, params = []) => getOne(sql, params),
      execute: (sql, params = []) => execute(sql, params),
    };
    const result = await fn(tx);
    sqliteDb.exec('COMMIT;');
    return result;
  } catch (err) {
    sqliteDb.exec('ROLLBACK;');
    throw err;
  }
}

function monthSql(column) {
  return DB_CLIENT === 'mysql'
    ? `DATE_FORMAT(${column}, '%Y-%m')`
    : `strftime('%Y-%m', ${column})`;
}

function getClientType() {
  return DB_CLIENT;
}

module.exports = {
  initDb,
  resetSqliteDatabase,
  query,
  getOne,
  execute,
  transaction,
  monthSql,
  getClientType,
};
