const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { signToken, authenticate } = require('../middleware/auth');

const router = express.Router();

router.post('/register', async (req, res) => {
  try {
    const fullName = String(req.body.full_name || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');

    if (!fullName || !email || password.length < 6) {
      return res.status(400).json({
        error: 'Full name, valid email, and password (min 6 characters) are required.',
      });
    }

    const existing = await db.getOne('SELECT user_id FROM users WHERE email = ?', [email]);
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const result = await db.execute(
      'INSERT INTO users (full_name, email, password_hash) VALUES (?, ?, ?)',
      [fullName, email, passwordHash]
    );

    const user = await db.getOne(
      'SELECT user_id, full_name, email, created_at FROM users WHERE user_id = ?',
      [result.insertId]
    );

    const token = signToken(user);
    res.cookie('auth_token', token, { httpOnly: true, sameSite: 'lax', maxAge: 7 * 86400 * 1000 });
    return res.status(201).json({ token, user });
  } catch (err) {
    console.error('[AUTH REGISTER]', err);
    return res.status(500).json({ error: 'Failed to register user.' });
  }
});

router.post('/login', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }

    const user = await db.getOne(
      'SELECT user_id, full_name, email, password_hash, created_at FROM users WHERE email = ?',
      [email]
    );

    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const safeUser = {
      user_id: user.user_id,
      full_name: user.full_name,
      email: user.email,
      created_at: user.created_at,
    };
    const token = signToken(safeUser);
    res.cookie('auth_token', token, { httpOnly: true, sameSite: 'lax', maxAge: 7 * 86400 * 1000 });
    return res.json({ token, user: safeUser });
  } catch (err) {
    console.error('[AUTH LOGIN]', err);
    return res.status(500).json({ error: 'Failed to log in.' });
  }
});

router.post('/logout', (_req, res) => {
  res.clearCookie('auth_token');
  return res.json({ message: 'Logged out successfully.' });
});

router.get('/me', authenticate, async (req, res) => {
  try {
    const user = await db.getOne(
      'SELECT user_id, full_name, email, created_at FROM users WHERE user_id = ?',
      [req.user.user_id]
    );
    if (!user) {
      return res.status(404).json({ error: 'User not found.' });
    }
    return res.json({ user });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load profile.' });
  }
});

router.get('/users', authenticate, async (_req, res) => {
  try {
    const users = await db.query(
      'SELECT user_id, full_name, email FROM users ORDER BY full_name ASC'
    );
    return res.json({ users });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load users.' });
  }
});

module.exports = router;
