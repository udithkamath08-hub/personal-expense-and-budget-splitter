require('dotenv').config();
const db = require('../src/db');

if (db.getClientType() === 'sqlite') {
  db.resetSqliteDatabase();
  console.log('SQLite database reset and seeded successfully.');
} else {
  console.log('In MySQL mode, please run: mysql -u root -p < schema.sql');
}
