const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');

const router = express.Router();
router.use(authenticate);

const VALID_MODES = new Set(['UPI', 'Cash', 'Card']);

router.get('/categories', async (_req, res) => {
  try {
    const categories = await db.query(
      'SELECT category_id, category_name, icon, color FROM categories ORDER BY category_id ASC'
    );
    return res.json({ categories });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load categories.' });
  }
});

router.get('/', async (req, res) => {
  try {
    const userId = req.user.user_id;
    const { q, category_id, payment_mode, month, start_date, end_date, sort } = req.query;

    const where = ['e.user_id = ?'];
    const params = [userId];

    if (category_id) {
      where.push('e.category_id = ?');
      params.push(Number(category_id));
    }
    if (payment_mode && VALID_MODES.has(payment_mode)) {
      where.push('e.payment_mode = ?');
      params.push(payment_mode);
    }
    if (month && /^\d{4}-\d{2}$/.test(month)) {
      where.push(`${db.monthSql('e.expense_date')} = ?`);
      params.push(month);
    }
    if (start_date) {
      where.push('e.expense_date >= ?');
      params.push(start_date);
    }
    if (end_date) {
      where.push('e.expense_date <= ?');
      params.push(end_date);
    }
    if (q && String(q).trim()) {
      where.push('(LOWER(e.description) LIKE ? OR LOWER(c.category_name) LIKE ?)');
      const term = `%${String(q).trim().toLowerCase()}%`;
      params.push(term, term);
    }

    let orderBy = 'e.expense_date DESC, e.expense_id DESC';
    if (sort === 'amount_desc') orderBy = 'e.amount DESC, e.expense_id DESC';
    else if (sort === 'amount_asc') orderBy = 'e.amount ASC, e.expense_id DESC';
    else if (sort === 'date_asc') orderBy = 'e.expense_date ASC, e.expense_id ASC';

    const expenses = await db.query(
      `SELECT
          e.expense_id,
          e.user_id,
          e.category_id,
          c.category_name,
          c.color AS category_color,
          e.amount,
          e.payment_mode,
          e.expense_date,
          e.description,
          e.created_at
       FROM expenses e
       INNER JOIN categories c ON e.category_id = c.category_id
       WHERE ${where.join(' AND ')}
       ORDER BY ${orderBy}`,
      params
    );

    return res.json({ expenses });
  } catch (err) {
    console.error('[GET EXPENSES]', err);
    return res.status(500).json({ error: 'Failed to load expenses.' });
  }
});

router.post('/', async (req, res) => {
  try {
    const userId = req.user.user_id;
    const categoryId = Number(req.body.category_id);
    const amount = Number(req.body.amount);
    const paymentMode = String(req.body.payment_mode || '').trim();
    const expenseDate = String(req.body.expense_date || '').trim();
    const description = String(req.body.description || '').trim();

    if (!categoryId || !Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ error: 'Valid category and amount > 0 are required.' });
    }
    if (!VALID_MODES.has(paymentMode)) {
      return res.status(400).json({ error: 'Payment mode must be UPI, Cash, or Card.' });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseDate)) {
      return res.status(400).json({ error: 'Expense date must be YYYY-MM-DD.' });
    }

    const beforeMaxAlert = await db.getOne(
      'SELECT COALESCE(MAX(alert_id), 0) AS max_id FROM budget_alerts WHERE user_id = ?',
      [userId]
    );

    const result = await db.execute(
      `INSERT INTO expenses (user_id, category_id, amount, payment_mode, expense_date, description)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [userId, categoryId, Math.round(amount * 100) / 100, paymentMode, expenseDate, description]
    );

    const created = await db.getOne(
      `SELECT e.*, c.category_name, c.color AS category_color
       FROM expenses e
       INNER JOIN categories c ON e.category_id = c.category_id
       WHERE e.expense_id = ?`,
      [result.insertId]
    );

    // Check if the SQL AFTER INSERT trigger (trg_budget_threshold_alert) logged a new alert
    const triggeredAlert = await db.getOne(
      `SELECT ba.*, c.category_name
       FROM budget_alerts ba
       INNER JOIN categories c ON ba.category_id = c.category_id
       WHERE ba.user_id = ? AND ba.alert_id > ?
       ORDER BY ba.alert_id DESC
       LIMIT 1`,
      [userId, beforeMaxAlert ? beforeMaxAlert.max_id : 0]
    );

    return res.status(201).json({
      expense: created,
      triggered_alert: triggeredAlert || null,
    });
  } catch (err) {
    console.error('[CREATE EXPENSE]', err);
    return res.status(500).json({ error: 'Failed to record expense.' });
  }
});

router.put('/:id', async (req, res) => {
  try {
    const userId = req.user.user_id;
    const expenseId = Number(req.params.id);
    const existing = await db.getOne(
      'SELECT * FROM expenses WHERE expense_id = ? AND user_id = ?',
      [expenseId, userId]
    );
    if (!existing) {
      return res.status(404).json({ error: 'Expense not found.' });
    }

    const categoryId = Number(req.body.category_id ?? existing.category_id);
    const amount = Number(req.body.amount ?? existing.amount);
    const paymentMode = String(req.body.payment_mode ?? existing.payment_mode).trim();
    const expenseDate = String(req.body.expense_date ?? existing.expense_date).slice(0, 10);
    const description = String(req.body.description ?? existing.description).trim();

    if (!categoryId || !Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ error: 'Valid category and amount > 0 are required.' });
    }
    if (!VALID_MODES.has(paymentMode)) {
      return res.status(400).json({ error: 'Payment mode must be UPI, Cash, or Card.' });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseDate)) {
      return res.status(400).json({ error: 'Expense date must be YYYY-MM-DD.' });
    }

    await db.execute(
      `UPDATE expenses
       SET category_id = ?, amount = ?, payment_mode = ?, expense_date = ?, description = ?
       WHERE expense_id = ? AND user_id = ?`,
      [categoryId, Math.round(amount * 100) / 100, paymentMode, expenseDate, description, expenseId, userId]
    );

    const updated = await db.getOne(
      `SELECT e.*, c.category_name, c.color AS category_color
       FROM expenses e
       INNER JOIN categories c ON e.category_id = c.category_id
       WHERE e.expense_id = ?`,
      [expenseId]
    );
    return res.json({ expense: updated });
  } catch (err) {
    console.error('[UPDATE EXPENSE]', err);
    return res.status(500).json({ error: 'Failed to update expense.' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const userId = req.user.user_id;
    const expenseId = Number(req.params.id);
    const result = await db.execute(
      'DELETE FROM expenses WHERE expense_id = ? AND user_id = ?',
      [expenseId, userId]
    );
    if (result.changes === 0) {
      return res.status(404).json({ error: 'Expense not found.' });
    }
    return res.json({ message: 'Expense deleted.' });
  } catch (err) {
    console.error('[DELETE EXPENSE]', err);
    return res.status(500).json({ error: 'Failed to delete expense.' });
  }
});

// Monthly budgets compared with user_monthly_summary SQL View
router.get('/budgets', async (req, res) => {
  try {
    const userId = req.user.user_id;
    const month = /^\d{4}-\d{2}$/.test(req.query.month || '')
      ? req.query.month
      : new Date().toISOString().slice(0, 7);

    const rows = await db.query(
      `SELECT
          c.category_id,
          c.category_name,
          c.icon,
          c.color,
          b.budget_id,
          COALESCE(b.budget_month, ?) AS budget_month,
          COALESCE(b.monthly_limit, 0) AS monthly_limit,
          COALESCE(ums.total_spent, 0) AS total_spent,
          COALESCE(ums.transaction_count, 0) AS transaction_count,
          CASE
              WHEN COALESCE(b.monthly_limit, 0) > 0
              THEN ROUND((COALESCE(ums.total_spent, 0) / b.monthly_limit) * 100, 2)
              ELSE 0
          END AS utilization_percent
       FROM categories c
       LEFT JOIN budgets b
           ON b.category_id = c.category_id
           AND b.user_id = ?
           AND b.budget_month = ?
       LEFT JOIN user_monthly_summary ums
           ON ums.category_id = c.category_id
           AND ums.user_id = ?
           AND ums.expense_month = ?
       ORDER BY c.category_id ASC`,
      [month, userId, month, userId, month]
    );

    return res.json({ month, budgets: rows });
  } catch (err) {
    console.error('[GET BUDGETS]', err);
    return res.status(500).json({ error: 'Failed to load budgets.' });
  }
});

router.post('/budgets', async (req, res) => {
  try {
    const userId = req.user.user_id;
    const categoryId = Number(req.body.category_id);
    const budgetMonth = String(req.body.budget_month || '').trim();
    const monthlyLimit = Number(req.body.monthly_limit);

    if (!categoryId || !/^\d{4}-\d{2}$/.test(budgetMonth) || !Number.isFinite(monthlyLimit) || monthlyLimit <= 0) {
      return res.status(400).json({
        error: 'Category, valid month (YYYY-MM), and monthly limit > 0 are required.',
      });
    }

    const existing = await db.getOne(
      'SELECT budget_id FROM budgets WHERE user_id = ? AND category_id = ? AND budget_month = ?',
      [userId, categoryId, budgetMonth]
    );

    const rounded = Math.round(monthlyLimit * 100) / 100;
    if (existing) {
      await db.execute('UPDATE budgets SET monthly_limit = ? WHERE budget_id = ?', [
        rounded,
        existing.budget_id,
      ]);
    } else {
      await db.execute(
        'INSERT INTO budgets (user_id, category_id, budget_month, monthly_limit) VALUES (?, ?, ?, ?)',
        [userId, categoryId, budgetMonth, rounded]
      );
    }

    return res.status(201).json({ message: 'Monthly budget saved.' });
  } catch (err) {
    console.error('[SAVE BUDGET]', err);
    return res.status(500).json({ error: 'Failed to save budget.' });
  }
});

router.delete('/budgets/:id', async (req, res) => {
  try {
    const userId = req.user.user_id;
    const budgetId = Number(req.params.id);
    const result = await db.execute(
      'DELETE FROM budgets WHERE budget_id = ? AND user_id = ?',
      [budgetId, userId]
    );
    if (result.changes === 0) {
      return res.status(404).json({ error: 'Budget not found.' });
    }
    return res.json({ message: 'Budget removed.' });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to remove budget.' });
  }
});

router.get('/alerts', async (req, res) => {
  try {
    const userId = req.user.user_id;
    const alerts = await db.query(
      `SELECT ba.*, c.category_name, c.color
       FROM budget_alerts ba
       INNER JOIN categories c ON ba.category_id = c.category_id
       WHERE ba.user_id = ?
       ORDER BY ba.alert_id DESC
       LIMIT 20`,
      [userId]
    );
    return res.json({ alerts });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load budget alerts.' });
  }
});

module.exports = router;
