const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');

const router = express.Router();
router.use(authenticate);

router.get('/dashboard', async (req, res) => {
  try {
    const userId = req.user.user_id;
    const month = /^\d{4}-\d{2}$/.test(req.query.month || '')
      ? req.query.month
      : new Date().toISOString().slice(0, 7);

    // 1. Total Personal Spend & Transaction Count for selected month
    const spendSummary = await db.getOne(
      `SELECT
          COALESCE(SUM(amount), 0) AS total_personal_spend,
          COUNT(expense_id) AS expense_count
       FROM expenses
       WHERE user_id = ? AND ${db.monthSql('expense_date')} = ?`,
      [userId, month]
    );

    // 2. Total Monthly Budget set for selected month
    const budgetSummary = await db.getOne(
      `SELECT
          COALESCE(SUM(monthly_limit), 0) AS total_monthly_budget,
          COUNT(budget_id) AS budget_categories_count
       FROM budgets
       WHERE user_id = ? AND budget_month = ?`,
      [userId, month]
    );

    // 3. Group Balances Summary from group_balances_view
    const groupBalanceTotals = await db.getOne(
      `SELECT
          COALESCE(SUM(CASE WHEN net_balance < 0 THEN ABS(net_balance) ELSE 0 END), 0) AS total_you_owe,
          COALESCE(SUM(CASE WHEN net_balance > 0 THEN net_balance ELSE 0 END), 0) AS total_owed_to_you
       FROM group_balances_view
       WHERE user_id = ?`,
      [userId]
    );

    // 4. Category-wise spending (JOIN + GROUP BY + SUM + COUNT)
    const categoryBreakdown = await db.query(
      `SELECT
          c.category_id,
          c.category_name,
          c.color,
          COUNT(e.expense_id) AS tx_count,
          ROUND(COALESCE(SUM(e.amount), 0), 2) AS total_spent,
          COALESCE(b.monthly_limit, 0) AS monthly_limit
       FROM categories c
       LEFT JOIN expenses e
           ON e.category_id = c.category_id
           AND e.user_id = ?
           AND ${db.monthSql('e.expense_date')} = ?
       LEFT JOIN budgets b
           ON b.category_id = c.category_id
           AND b.user_id = ?
           AND b.budget_month = ?
       GROUP BY c.category_id, c.category_name, c.color, b.monthly_limit
       ORDER BY total_spent DESC, c.category_id ASC`,
      [userId, month, userId, month]
    );

    // 5. Payment Mode distribution (GROUP BY + SUM + COUNT)
    const paymentModes = await db.query(
      `SELECT
          payment_mode,
          COUNT(expense_id) AS tx_count,
          ROUND(SUM(amount), 2) AS total_amount
       FROM expenses
       WHERE user_id = ? AND ${db.monthSql('expense_date')} = ?
       GROUP BY payment_mode
       ORDER BY total_amount DESC`,
      [userId, month]
    );

    // 6. High-utilization categories >= 75% (JOIN + GROUP BY + HAVING)
    const highUtilization = await db.query(
      `SELECT
          c.category_name,
          c.color,
          COUNT(e.expense_id) AS tx_count,
          ROUND(SUM(e.amount), 2) AS total_spent,
          b.monthly_limit,
          ROUND((SUM(e.amount) / b.monthly_limit) * 100, 2) AS utilization_percent
       FROM expenses e
       INNER JOIN categories c ON e.category_id = c.category_id
       INNER JOIN budgets b
           ON b.user_id = e.user_id
           AND b.category_id = e.category_id
           AND b.budget_month = ${db.monthSql('e.expense_date')}
       WHERE e.user_id = ? AND ${db.monthSql('e.expense_date')} = ?
       GROUP BY c.category_id, c.category_name, c.color, b.monthly_limit
       HAVING SUM(e.amount) >= 0.75 * b.monthly_limit
       ORDER BY utilization_percent DESC`,
      [userId, month]
    );

    // 7. Monthly trend (last 6 months with activity)
    const monthlyTrend = await db.query(
      `SELECT
          ${db.monthSql('expense_date')} AS month,
          COUNT(expense_id) AS tx_count,
          ROUND(SUM(amount), 2) AS total_spent
       FROM expenses
       WHERE user_id = ?
       GROUP BY ${db.monthSql('expense_date')}
       ORDER BY month ASC
       LIMIT 12`,
      [userId]
    );

    // 8. Recent trigger-generated budget alerts
    const alerts = await db.query(
      `SELECT ba.*, c.category_name, c.color
       FROM budget_alerts ba
       INNER JOIN categories c ON ba.category_id = c.category_id
       WHERE ba.user_id = ?
       ORDER BY ba.alert_id DESC
       LIMIT 5`,
      [userId]
    );

    const totalPersonalSpend = Math.round(Number(spendSummary?.total_personal_spend || 0) * 100) / 100;
    const totalMonthlyBudget = Math.round(Number(budgetSummary?.total_monthly_budget || 0) * 100) / 100;
    const remainingBudget = Math.round((totalMonthlyBudget - totalPersonalSpend) * 100) / 100;

    return res.json({
      month,
      cards: {
        total_personal_spend: totalPersonalSpend,
        expense_count: spendSummary?.expense_count || 0,
        total_monthly_budget: totalMonthlyBudget,
        remaining_budget: remainingBudget,
        budget_categories_count: budgetSummary?.budget_categories_count || 0,
        total_you_owe: Math.round(Number(groupBalanceTotals?.total_you_owe || 0) * 100) / 100,
        total_owed_to_you: Math.round(Number(groupBalanceTotals?.total_owed_to_you || 0) * 100) / 100,
      },
      category_breakdown: categoryBreakdown,
      payment_modes: paymentModes,
      high_utilization: highUtilization,
      monthly_trend: monthlyTrend,
      alerts,
    });
  } catch (err) {
    console.error('[DASHBOARD ANALYTICS]', err);
    return res.status(500).json({ error: 'Failed to load dashboard analytics.' });
  }
});

router.get('/dbms-info', async (req, res) => {
  try {
    const userId = req.user.user_id;

    const tableNames = [
      'users',
      'categories',
      'budgets',
      'expenses',
      'budget_alerts',
      'groups',
      'group_members',
      'shared_expenses',
      'expense_splits',
      'settlements',
    ];

    const tableCounts = [];
    for (const tbl of tableNames) {
      const quoted = tbl === 'groups' ? '`groups`' : tbl;
      const row = await db.getOne(`SELECT COUNT(*) AS cnt FROM ${quoted}`);
      tableCounts.push({ table: tbl, count: row ? row.cnt : 0 });
    }

    const monthlySummarySample = await db.query(
      'SELECT * FROM user_monthly_summary WHERE user_id = ? ORDER BY expense_month DESC, total_spent DESC LIMIT 10',
      [userId]
    );

    const groupBalancesSample = await db.query(
      'SELECT * FROM group_balances_view ORDER BY group_id ASC, net_balance DESC LIMIT 15'
    );

    const recentAlerts = await db.query(
      `SELECT ba.*, c.category_name
       FROM budget_alerts ba
       INNER JOIN categories c ON ba.category_id = c.category_id
       ORDER BY ba.alert_id DESC LIMIT 10`
    );

    return res.json({
      db_client: db.getClientType(),
      table_counts: tableCounts,
      views: {
        user_monthly_summary: monthlySummarySample,
        group_balances_view: groupBalancesSample,
      },
      trigger_logs: {
        budget_alerts: recentAlerts,
      },
    });
  } catch (err) {
    console.error('[DBMS INFO]', err);
    return res.status(500).json({ error: 'Failed to load DBMS inspection data.' });
  }
});

module.exports = router;
