require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');
const db = require('./src/db');

const authRoutes = require('./src/routes/auth');
const expenseRoutes = require('./src/routes/expenses');
const groupRoutes = require('./src/routes/groups');
const analyticsRoutes = require('./src/routes/analytics');

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', db_client: db.getClientType() });
});

app.use('/api/auth', authRoutes);
app.use('/api/expenses', expenseRoutes);
app.use('/api/groups', groupRoutes);
app.use('/api/analytics', analyticsRoutes);

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

db.initDb();

app.listen(PORT, () => {
  console.log(`Expense & Budget Splitter running at http://localhost:${PORT} (DB: ${db.getClientType()})`);
});
