const express = require('express');
const db = require('../db');
const { authenticate } = require('../middleware/auth');
const { simplifyDebts } = require('../utils/debtSimplifier');

const router = express.Router();
router.use(authenticate);

async function ensureMembership(groupId, userId) {
  return db.getOne(
    'SELECT group_id, user_id FROM group_members WHERE group_id = ? AND user_id = ?',
    [groupId, userId]
  );
}

router.get('/', async (req, res) => {
  try {
    const userId = req.user.user_id;
    const groups = await db.query(
      `SELECT
          g.group_id,
          g.group_name,
          g.description,
          g.created_by,
          g.created_at,
          COUNT(DISTINCT gm_all.user_id) AS member_count,
          COALESCE(gbv.net_balance, 0) AS my_net_balance,
          COALESCE((SELECT SUM(se.total_amount) FROM shared_expenses se WHERE se.group_id = g.group_id), 0) AS total_group_spend
       FROM \`groups\` g
       INNER JOIN group_members gm_me ON gm_me.group_id = g.group_id AND gm_me.user_id = ?
       INNER JOIN group_members gm_all ON gm_all.group_id = g.group_id
       LEFT JOIN group_balances_view gbv ON gbv.group_id = g.group_id AND gbv.user_id = ?
       GROUP BY g.group_id, g.group_name, g.description, g.created_by, g.created_at, gbv.net_balance
       ORDER BY g.group_id DESC`,
      [userId, userId]
    );
    return res.json({ groups });
  } catch (err) {
    console.error('[GET GROUPS]', err);
    return res.status(500).json({ error: 'Failed to load groups.' });
  }
});

router.post('/', async (req, res) => {
  try {
    const userId = req.user.user_id;
    const groupName = String(req.body.group_name || '').trim();
    const description = String(req.body.description || '').trim();
    const memberIds = Array.isArray(req.body.member_ids)
      ? req.body.member_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
      : [];

    if (!groupName) {
      return res.status(400).json({ error: 'Group name is required.' });
    }

    const uniqueMembers = Array.from(new Set([userId, ...memberIds]));

    const groupId = await db.transaction(async (tx) => {
      const resGroup = await tx.execute(
        'INSERT INTO `groups` (group_name, description, created_by) VALUES (?, ?, ?)',
        [groupName, description, userId]
      );
      const newGroupId = resGroup.insertId;
      for (const memberId of uniqueMembers) {
        const userExists = await tx.getOne('SELECT user_id FROM users WHERE user_id = ?', [memberId]);
        if (userExists) {
          await tx.execute(
            'INSERT INTO group_members (group_id, user_id) VALUES (?, ?)',
            [newGroupId, memberId]
          );
        }
      }
      return newGroupId;
    });

    const created = await db.getOne('SELECT * FROM `groups` WHERE group_id = ?', [groupId]);
    return res.status(201).json({ group: created });
  } catch (err) {
    console.error('[CREATE GROUP]', err);
    return res.status(500).json({ error: 'Failed to create group.' });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const userId = req.user.user_id;
    const groupId = Number(req.params.id);

    const isMember = await ensureMembership(groupId, userId);
    if (!isMember) {
      return res.status(403).json({ error: 'You are not a member of this group.' });
    }

    const group = await db.getOne(
      `SELECT g.*, u.full_name AS creator_name
       FROM \`groups\` g
       INNER JOIN users u ON g.created_by = u.user_id
       WHERE g.group_id = ?`,
      [groupId]
    );
    if (!group) {
      return res.status(404).json({ error: 'Group not found.' });
    }

    const members = await db.query(
      `SELECT u.user_id, u.full_name, u.email, gm.joined_at
       FROM group_members gm
       INNER JOIN users u ON gm.user_id = u.user_id
       WHERE gm.group_id = ?
       ORDER BY u.full_name ASC`,
      [groupId]
    );

    const balances = await db.query(
      `SELECT * FROM group_balances_view
       WHERE group_id = ?
       ORDER BY net_balance DESC`,
      [groupId]
    );

    const simplifiedDebts = simplifyDebts(balances);

    const sharedExpenses = await db.query(
      `SELECT
          se.shared_expense_id,
          se.group_id,
          se.paid_by,
          u.full_name AS paid_by_name,
          se.category_id,
          c.category_name,
          c.color AS category_color,
          se.title,
          se.total_amount,
          se.split_type,
          se.expense_date,
          se.created_at
       FROM shared_expenses se
       INNER JOIN users u ON se.paid_by = u.user_id
       INNER JOIN categories c ON se.category_id = c.category_id
       WHERE se.group_id = ?
       ORDER BY se.expense_date DESC, se.shared_expense_id DESC`,
      [groupId]
    );

    const splits = await db.query(
      `SELECT
          es.split_id,
          es.shared_expense_id,
          es.user_id,
          u.full_name,
          es.share_amount,
          es.is_settled
       FROM expense_splits es
       INNER JOIN shared_expenses se ON es.shared_expense_id = se.shared_expense_id
       INNER JOIN users u ON es.user_id = u.user_id
       WHERE se.group_id = ?
       ORDER BY es.split_id ASC`,
      [groupId]
    );

    const splitsByExpense = {};
    for (const s of splits) {
      if (!splitsByExpense[s.shared_expense_id]) splitsByExpense[s.shared_expense_id] = [];
      splitsByExpense[s.shared_expense_id].push(s);
    }

    const expensesWithSplits = sharedExpenses.map((exp) => ({
      ...exp,
      splits: splitsByExpense[exp.shared_expense_id] || [],
    }));

    const settlements = await db.query(
      `SELECT
          st.*,
          p.full_name AS payer_name,
          r.full_name AS receiver_name
       FROM settlements st
       INNER JOIN users p ON st.payer_id = p.user_id
       INNER JOIN users r ON st.receiver_id = r.user_id
       WHERE st.group_id = ?
       ORDER BY st.settled_at DESC, st.settlement_id DESC`,
      [groupId]
    );

    return res.json({
      group,
      members,
      balances,
      simplified_debts: simplifiedDebts,
      shared_expenses: expensesWithSplits,
      settlements,
    });
  } catch (err) {
    console.error('[GET GROUP DETAIL]', err);
    return res.status(500).json({ error: 'Failed to load group details.' });
  }
});

router.post('/:id/members', async (req, res) => {
  try {
    const groupId = Number(req.params.id);
    const isMember = await ensureMembership(groupId, req.user.user_id);
    if (!isMember) {
      return res.status(403).json({ error: 'You are not a member of this group.' });
    }

    let targetUser = null;
    if (req.body.user_id) {
      targetUser = await db.getOne('SELECT user_id, full_name, email FROM users WHERE user_id = ?', [
        Number(req.body.user_id),
      ]);
    } else if (req.body.email) {
      targetUser = await db.getOne('SELECT user_id, full_name, email FROM users WHERE email = ?', [
        String(req.body.email).trim().toLowerCase(),
      ]);
    }

    if (!targetUser) {
      return res.status(404).json({ error: 'Registered user not found.' });
    }

    const already = await ensureMembership(groupId, targetUser.user_id);
    if (already) {
      return res.status(409).json({ error: 'User is already a member of this group.' });
    }

    await db.execute('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)', [
      groupId,
      targetUser.user_id,
    ]);

    return res.status(201).json({ member: targetUser });
  } catch (err) {
    console.error('[ADD GROUP MEMBER]', err);
    return res.status(500).json({ error: 'Failed to add member.' });
  }
});

router.post('/:id/expenses', async (req, res) => {
  try {
    const groupId = Number(req.params.id);
    const isMember = await ensureMembership(groupId, req.user.user_id);
    if (!isMember) {
      return res.status(403).json({ error: 'You are not a member of this group.' });
    }

    const title = String(req.body.title || '').trim();
    const paidBy = Number(req.body.paid_by);
    const categoryId = Number(req.body.category_id || 1);
    const totalAmount = Math.round(Number(req.body.total_amount) * 100) / 100;
    const splitType = String(req.body.split_type || 'EQUAL').toUpperCase();
    const expenseDate = String(req.body.expense_date || new Date().toISOString().slice(0, 10)).trim();

    if (!title || !paidBy || !Number.isFinite(totalAmount) || totalAmount <= 0) {
      return res.status(400).json({ error: 'Title, payer, and total amount > 0 are required.' });
    }
    if (!['EQUAL', 'EXACT'].includes(splitType)) {
      return res.status(400).json({ error: 'Split type must be EQUAL or EXACT.' });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseDate)) {
      return res.status(400).json({ error: 'Expense date must be YYYY-MM-DD.' });
    }

    const groupMembers = await db.query('SELECT user_id FROM group_members WHERE group_id = ?', [
      groupId,
    ]);
    const validMemberIds = new Set(groupMembers.map((m) => m.user_id));
    if (!validMemberIds.has(paidBy)) {
      return res.status(400).json({ error: 'Payer must be a member of the group.' });
    }

    let computedSplits = [];

    if (splitType === 'EQUAL') {
      const participantIds = Array.isArray(req.body.participant_ids)
        ? Array.from(new Set(req.body.participant_ids.map(Number)))
        : [];

      if (participantIds.length === 0 || participantIds.some((id) => !validMemberIds.has(id))) {
        return res.status(400).json({ error: 'Select valid group members to split among.' });
      }

      const totalPaise = Math.round(totalAmount * 100);
      const count = participantIds.length;
      const basePaise = Math.floor(totalPaise / count);
      let remainder = totalPaise - basePaise * count;

      if (basePaise <= 0) {
        return res.status(400).json({ error: 'Total amount is too small to split among members.' });
      }

      computedSplits = participantIds.map((uid) => {
        const extra = remainder > 0 ? 1 : 0;
        if (remainder > 0) remainder--;
        return {
          user_id: uid,
          share_amount: (basePaise + extra) / 100,
        };
      });
    } else {
      const exactSplits = Array.isArray(req.body.splits) ? req.body.splits : [];
      if (exactSplits.length === 0) {
        return res.status(400).json({ error: 'Provide exact split amounts for selected members.' });
      }

      let sum = 0;
      const seen = new Set();
      for (const item of exactSplits) {
        const uid = Number(item.user_id);
        const share = Math.round(Number(item.share_amount) * 100) / 100;
        if (!validMemberIds.has(uid) || seen.has(uid) || !Number.isFinite(share) || share <= 0) {
          return res.status(400).json({
            error: 'Each split must reference a unique group member with share_amount > 0.',
          });
        }
        seen.add(uid);
        sum += share;
        computedSplits.push({ user_id: uid, share_amount: share });
      }

      if (Math.abs(sum - totalAmount) > 0.02) {
        return res.status(400).json({
          error: `Exact split shares (${sum.toFixed(2)}) must sum to total amount (${totalAmount.toFixed(2)}).`,
        });
      }
    }

    const sharedExpenseId = await db.transaction(async (tx) => {
      const expRes = await tx.execute(
        `INSERT INTO shared_expenses (group_id, paid_by, category_id, title, total_amount, split_type, expense_date)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [groupId, paidBy, categoryId, title, totalAmount, splitType, expenseDate]
      );
      const newId = expRes.insertId;

      for (const s of computedSplits) {
        const isSettled = s.user_id === paidBy ? 1 : 0;
        await tx.execute(
          `INSERT INTO expense_splits (shared_expense_id, user_id, share_amount, is_settled)
           VALUES (?, ?, ?, ?)`,
          [newId, s.user_id, s.share_amount, isSettled]
        );
      }
      return newId;
    });

    return res.status(201).json({ shared_expense_id: sharedExpenseId, message: 'Shared expense added.' });
  } catch (err) {
    console.error('[CREATE SHARED EXPENSE]', err);
    return res.status(500).json({ error: 'Failed to create shared expense.' });
  }
});

router.delete('/:id/expenses/:expenseId', async (req, res) => {
  try {
    const groupId = Number(req.params.id);
    const expenseId = Number(req.params.expenseId);
    const isMember = await ensureMembership(groupId, req.user.user_id);
    if (!isMember) {
      return res.status(403).json({ error: 'You are not a member of this group.' });
    }

    const result = await db.execute(
      'DELETE FROM shared_expenses WHERE shared_expense_id = ? AND group_id = ?',
      [expenseId, groupId]
    );
    if (result.changes === 0) {
      return res.status(404).json({ error: 'Shared expense not found.' });
    }
    return res.json({ message: 'Shared expense deleted (splits cascaded).' });
  } catch (err) {
    console.error('[DELETE SHARED EXPENSE]', err);
    return res.status(500).json({ error: 'Failed to delete shared expense.' });
  }
});

router.post('/:id/settlements', async (req, res) => {
  try {
    const groupId = Number(req.params.id);
    const isMember = await ensureMembership(groupId, req.user.user_id);
    if (!isMember) {
      return res.status(403).json({ error: 'You are not a member of this group.' });
    }

    const payerId = Number(req.body.payer_id);
    const receiverId = Number(req.body.receiver_id);
    const amount = Math.round(Number(req.body.amount) * 100) / 100;
    const note = String(req.body.note || 'Settlement payment').trim();

    if (!payerId || !receiverId || payerId === receiverId || !Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({
        error: 'Distinct payer and receiver and settlement amount > 0 are required.',
      });
    }

    const [pMem, rMem] = await Promise.all([
      ensureMembership(groupId, payerId),
      ensureMembership(groupId, receiverId),
    ]);
    if (!pMem || !rMem) {
      return res.status(400).json({ error: 'Both parties must belong to this group.' });
    }

    const beforeSettled = await db.getOne(
      `SELECT COUNT(*) AS cnt
       FROM expense_splits es
       INNER JOIN shared_expenses se ON es.shared_expense_id = se.shared_expense_id
       WHERE se.group_id = ? AND es.is_settled = 1`,
      [groupId]
    );

    const resSettle = await db.execute(
      `INSERT INTO settlements (group_id, payer_id, receiver_id, amount, note)
       VALUES (?, ?, ?, ?, ?)`,
      [groupId, payerId, receiverId, amount, note]
    );

    const afterSettled = await db.getOne(
      `SELECT COUNT(*) AS cnt
       FROM expense_splits es
       INNER JOIN shared_expenses se ON es.shared_expense_id = se.shared_expense_id
       WHERE se.group_id = ? AND es.is_settled = 1`,
      [groupId]
    );

    const newlyMarked = Math.max(0, (afterSettled?.cnt || 0) - (beforeSettled?.cnt || 0));

    return res.status(201).json({
      settlement_id: resSettle.insertId,
      splits_auto_settled_by_trigger: newlyMarked,
      message: `Settlement recorded! SQL trigger auto-marked ${newlyMarked} split(s) as settled.`,
    });
  } catch (err) {
    console.error('[RECORD SETTLEMENT]', err);
    return res.status(500).json({ error: 'Failed to record settlement.' });
  }
});

module.exports = router;
