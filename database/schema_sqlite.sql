-- ============================================================================
-- SQLite Mirror of schema.sql for Zero-Config Local Execution (node:sqlite)
-- Exact same 3NF tables, constraints, views, triggers, and seed data.
-- ============================================================================

PRAGMA foreign_keys = ON;

DROP TRIGGER IF EXISTS trg_budget_threshold_alert;
DROP TRIGGER IF EXISTS trg_after_settlement_insert;
DROP VIEW IF EXISTS group_balances_view;
DROP VIEW IF EXISTS user_monthly_summary;

DROP TABLE IF EXISTS settlements;
DROP TABLE IF EXISTS expense_splits;
DROP TABLE IF EXISTS shared_expenses;
DROP TABLE IF EXISTS group_members;
DROP TABLE IF EXISTS `groups`;
DROP TABLE IF EXISTS budget_alerts;
DROP TABLE IF EXISTS expenses;
DROP TABLE IF EXISTS budgets;
DROP TABLE IF EXISTS categories;
DROP TABLE IF EXISTS users;

CREATE TABLE users (
    user_id       INTEGER PRIMARY KEY AUTOINCREMENT,
    full_name     TEXT NOT NULL,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE categories (
    category_id   INTEGER PRIMARY KEY AUTOINCREMENT,
    category_name TEXT NOT NULL UNIQUE,
    icon          TEXT NOT NULL DEFAULT 'tag',
    color         TEXT NOT NULL DEFAULT '#6366f1'
);

CREATE TABLE budgets (
    budget_id     INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id       INTEGER NOT NULL,
    category_id   INTEGER NOT NULL,
    budget_month  TEXT NOT NULL,
    monthly_limit REAL NOT NULL CHECK (monthly_limit > 0),
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (user_id, category_id, budget_month),
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
    FOREIGN KEY (category_id) REFERENCES categories(category_id) ON DELETE CASCADE
);

CREATE TABLE expenses (
    expense_id    INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id       INTEGER NOT NULL,
    category_id   INTEGER NOT NULL,
    amount        REAL NOT NULL CHECK (amount > 0),
    payment_mode  TEXT NOT NULL CHECK (payment_mode IN ('UPI', 'Cash', 'Card')),
    expense_date  TEXT NOT NULL,
    description   TEXT NOT NULL DEFAULT '',
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
    FOREIGN KEY (category_id) REFERENCES categories(category_id) ON DELETE CASCADE
);

CREATE TABLE budget_alerts (
    alert_id      INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id       INTEGER NOT NULL,
    category_id   INTEGER NOT NULL,
    budget_month  TEXT NOT NULL,
    total_spent   REAL NOT NULL,
    monthly_limit REAL NOT NULL,
    usage_percent REAL NOT NULL,
    message       TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
    FOREIGN KEY (category_id) REFERENCES categories(category_id) ON DELETE CASCADE
);

CREATE TABLE `groups` (
    group_id      INTEGER PRIMARY KEY AUTOINCREMENT,
    group_name    TEXT NOT NULL,
    description   TEXT NOT NULL DEFAULT '',
    created_by    INTEGER NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (created_by) REFERENCES users(user_id) ON DELETE CASCADE
);

CREATE TABLE group_members (
    group_id      INTEGER NOT NULL,
    user_id       INTEGER NOT NULL,
    joined_at     TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (group_id, user_id),
    FOREIGN KEY (group_id) REFERENCES `groups`(group_id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
);

CREATE TABLE shared_expenses (
    shared_expense_id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id          INTEGER NOT NULL,
    paid_by           INTEGER NOT NULL,
    category_id       INTEGER NOT NULL,
    title             TEXT NOT NULL,
    total_amount      REAL NOT NULL CHECK (total_amount > 0),
    split_type        TEXT NOT NULL DEFAULT 'EQUAL' CHECK (split_type IN ('EQUAL', 'EXACT')),
    expense_date      TEXT NOT NULL,
    created_at        TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (group_id) REFERENCES `groups`(group_id) ON DELETE CASCADE,
    FOREIGN KEY (paid_by) REFERENCES users(user_id) ON DELETE CASCADE,
    FOREIGN KEY (category_id) REFERENCES categories(category_id) ON DELETE CASCADE
);

CREATE TABLE expense_splits (
    split_id          INTEGER PRIMARY KEY AUTOINCREMENT,
    shared_expense_id INTEGER NOT NULL,
    user_id           INTEGER NOT NULL,
    share_amount      REAL NOT NULL CHECK (share_amount > 0),
    is_settled        INTEGER NOT NULL DEFAULT 0,
    UNIQUE (shared_expense_id, user_id),
    FOREIGN KEY (shared_expense_id) REFERENCES shared_expenses(shared_expense_id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
);

CREATE TABLE settlements (
    settlement_id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id      INTEGER NOT NULL,
    payer_id      INTEGER NOT NULL,
    receiver_id   INTEGER NOT NULL,
    amount        REAL NOT NULL CHECK (amount > 0),
    note          TEXT NOT NULL DEFAULT 'Settlement payment',
    settled_at    TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK (payer_id <> receiver_id),
    FOREIGN KEY (group_id) REFERENCES `groups`(group_id) ON DELETE CASCADE,
    FOREIGN KEY (payer_id) REFERENCES users(user_id) ON DELETE CASCADE,
    FOREIGN KEY (receiver_id) REFERENCES users(user_id) ON DELETE CASCADE
);

CREATE INDEX idx_expenses_user_date ON expenses(user_id, expense_date);
CREATE INDEX idx_expenses_cat ON expenses(category_id);
CREATE INDEX idx_shared_group ON shared_expenses(group_id);
CREATE INDEX idx_settlements_group ON settlements(group_id);

-- ============================================================================
-- VIEWS
-- ============================================================================

CREATE VIEW user_monthly_summary AS
SELECT
    e.user_id,
    c.category_id,
    c.category_name,
    c.color,
    strftime('%Y-%m', e.expense_date) AS expense_month,
    COUNT(e.expense_id) AS transaction_count,
    ROUND(SUM(e.amount), 2) AS total_spent,
    ROUND(AVG(e.amount), 2) AS avg_expense,
    COALESCE(b.monthly_limit, 0.00) AS monthly_limit,
    CASE
        WHEN b.monthly_limit IS NOT NULL AND b.monthly_limit > 0
        THEN ROUND((SUM(e.amount) / b.monthly_limit) * 100.0, 2)
        ELSE 0.00
    END AS utilization_percent
FROM expenses e
INNER JOIN categories c ON e.category_id = c.category_id
LEFT JOIN budgets b
    ON b.user_id = e.user_id
    AND b.category_id = e.category_id
    AND b.budget_month = strftime('%Y-%m', e.expense_date)
GROUP BY
    e.user_id,
    c.category_id,
    c.category_name,
    c.color,
    strftime('%Y-%m', e.expense_date),
    b.monthly_limit;

CREATE VIEW group_balances_view AS
SELECT
    gm.group_id,
    g.group_name,
    u.user_id,
    u.full_name,
    u.email,
    COALESCE(paid_tbl.total_paid, 0.00) AS total_paid,
    COALESCE(share_tbl.total_share, 0.00) AS total_share,
    COALESCE(sent_tbl.settlements_paid, 0.00) AS settlements_paid,
    COALESCE(recv_tbl.settlements_received, 0.00) AS settlements_received,
    ROUND(
        COALESCE(paid_tbl.total_paid, 0.00)
        - COALESCE(share_tbl.total_share, 0.00)
        + COALESCE(sent_tbl.settlements_paid, 0.00)
        - COALESCE(recv_tbl.settlements_received, 0.00),
        2
    ) AS net_balance
FROM group_members gm
INNER JOIN `groups` g ON gm.group_id = g.group_id
INNER JOIN users u ON gm.user_id = u.user_id
LEFT JOIN (
    SELECT group_id, paid_by AS user_id, SUM(total_amount) AS total_paid
    FROM shared_expenses
    GROUP BY group_id, paid_by
) paid_tbl ON paid_tbl.group_id = gm.group_id AND paid_tbl.user_id = gm.user_id
LEFT JOIN (
    SELECT se.group_id, es.user_id, SUM(es.share_amount) AS total_share
    FROM expense_splits es
    INNER JOIN shared_expenses se ON es.shared_expense_id = se.shared_expense_id
    GROUP BY se.group_id, es.user_id
) share_tbl ON share_tbl.group_id = gm.group_id AND share_tbl.user_id = gm.user_id
LEFT JOIN (
    SELECT group_id, payer_id AS user_id, SUM(amount) AS settlements_paid
    FROM settlements
    GROUP BY group_id, payer_id
) sent_tbl ON sent_tbl.group_id = gm.group_id AND sent_tbl.user_id = gm.user_id
LEFT JOIN (
    SELECT group_id, receiver_id AS user_id, SUM(amount) AS settlements_received
    FROM settlements
    GROUP BY group_id, receiver_id
) recv_tbl ON recv_tbl.group_id = gm.group_id AND recv_tbl.user_id = gm.user_id;

-- ============================================================================
-- TRIGGERS
-- ============================================================================

CREATE TRIGGER trg_after_settlement_insert
AFTER INSERT ON settlements
FOR EACH ROW
BEGIN
    UPDATE expense_splits
    SET is_settled = 1
    WHERE split_id IN (
        SELECT es.split_id
        FROM expense_splits es
        INNER JOIN shared_expenses se ON es.shared_expense_id = se.shared_expense_id
        WHERE se.group_id = NEW.group_id
          AND se.paid_by = NEW.receiver_id
          AND es.user_id = NEW.payer_id
          AND es.is_settled = 0
          AND (
              (
                  SELECT COALESCE(SUM(st.amount), 0)
                  FROM settlements st
                  WHERE st.group_id = NEW.group_id
                    AND st.payer_id = NEW.payer_id
                    AND st.receiver_id = NEW.receiver_id
              ) >= (
                  SELECT COALESCE(SUM(es2.share_amount), 0)
                  FROM expense_splits es2
                  INNER JOIN shared_expenses se2 ON es2.shared_expense_id = se2.shared_expense_id
                  WHERE se2.group_id = NEW.group_id
                    AND se2.paid_by = NEW.receiver_id
                    AND es2.user_id = NEW.payer_id
                    AND es2.is_settled = 0
              )
              OR es.share_amount <= NEW.amount
          )
    );
END;

CREATE TRIGGER trg_budget_threshold_alert
AFTER INSERT ON expenses
FOR EACH ROW
WHEN EXISTS (
    SELECT 1 FROM budgets
    WHERE user_id = NEW.user_id
      AND category_id = NEW.category_id
      AND budget_month = strftime('%Y-%m', NEW.expense_date)
      AND monthly_limit > 0
)
AND (
    SELECT COALESCE(SUM(amount), 0)
    FROM expenses
    WHERE user_id = NEW.user_id
      AND category_id = NEW.category_id
      AND strftime('%Y-%m', expense_date) = strftime('%Y-%m', NEW.expense_date)
) * 100.0 / (
    SELECT monthly_limit FROM budgets
    WHERE user_id = NEW.user_id
      AND category_id = NEW.category_id
      AND budget_month = strftime('%Y-%m', NEW.expense_date)
) >= 90.0
BEGIN
    INSERT INTO budget_alerts (
        user_id, category_id, budget_month,
        total_spent, monthly_limit, usage_percent, message
    )
    SELECT
        NEW.user_id,
        NEW.category_id,
        strftime('%Y-%m', NEW.expense_date),
        ROUND(SUM(e.amount), 2),
        b.monthly_limit,
        ROUND((SUM(e.amount) / b.monthly_limit) * 100.0, 2),
        CASE
            WHEN (SUM(e.amount) / b.monthly_limit) * 100.0 > 100.0
            THEN 'EXCEEDED: ' || c.category_name || ' spending reached ' || printf('%.2f', (SUM(e.amount) / b.monthly_limit) * 100.0) || '% of your budget (' || printf('%.2f', SUM(e.amount)) || ' / ' || printf('%.2f', b.monthly_limit) || ') in ' || strftime('%Y-%m', NEW.expense_date)
            ELSE 'WARNING: ' || c.category_name || ' spending reached ' || printf('%.2f', (SUM(e.amount) / b.monthly_limit) * 100.0) || '% of your budget (' || printf('%.2f', SUM(e.amount)) || ' / ' || printf('%.2f', b.monthly_limit) || ') in ' || strftime('%Y-%m', NEW.expense_date)
        END
    FROM expenses e
    INNER JOIN categories c ON c.category_id = NEW.category_id
    INNER JOIN budgets b ON b.user_id = NEW.user_id
        AND b.category_id = NEW.category_id
        AND b.budget_month = strftime('%Y-%m', NEW.expense_date)
    WHERE e.user_id = NEW.user_id
      AND e.category_id = NEW.category_id
      AND strftime('%Y-%m', e.expense_date) = strftime('%Y-%m', NEW.expense_date);
END;

-- ============================================================================
-- SEED DATA (Demo password for all seeded users: password123)
-- ============================================================================

INSERT INTO users (full_name, email, password_hash) VALUES
('Aarav Sharma',  'aarav@college.edu',  '$2a$10$eZT9ofHMMc1cRm8qaLqIDeFgPlgq2iUye91ZL39FvPrJPmbAYIZGW'),
('Priya Nair',    'priya@college.edu',  '$2a$10$eZT9ofHMMc1cRm8qaLqIDeFgPlgq2iUye91ZL39FvPrJPmbAYIZGW'),
('Rohan Verma',   'rohan@college.edu',  '$2a$10$eZT9ofHMMc1cRm8qaLqIDeFgPlgq2iUye91ZL39FvPrJPmbAYIZGW'),
('Sneha Kulkarni','sneha@college.edu',  '$2a$10$eZT9ofHMMc1cRm8qaLqIDeFgPlgq2iUye91ZL39FvPrJPmbAYIZGW');

INSERT INTO categories (category_name, icon, color) VALUES
('Food',          'utensils',     '#f97316'),
('Travel',        'car',          '#3b82f6'),
('Bills',         'receipt',      '#8b5cf6'),
('Entertainment', 'film',         '#ec4899'),
('Shopping',      'shopping-bag', '#10b981'),
('Other',         'layers',       '#64748b');

INSERT INTO budgets (user_id, category_id, budget_month, monthly_limit) VALUES
(1, 1, '2026-12', 5000.00),
(1, 2, '2026-12', 3000.00),
(1, 3, '2026-12', 4500.00),
(1, 4, '2026-12', 2000.00),
(1, 5, '2026-12', 3500.00),
(1, 6, '2026-12', 1500.00),
(2, 1, '2026-12', 4000.00),
(2, 2, '2026-12', 2500.00);

INSERT INTO expenses (user_id, category_id, amount, payment_mode, expense_date, description) VALUES
(1, 1, 1250.00, 'UPI',  '2026-12-01', 'Campus mess & tiffin renewal'),
(1, 3, 2800.00, 'UPI',  '2026-12-01', 'Hostel electricity & Wi-Fi bill'),
(1, 2,  650.00, 'Card', '2026-12-01', 'Metro smart card recharge'),
(1, 1, 1850.00, 'UPI',  '2026-12-02', 'Grocery & snacks stock-up'),
(1, 4,  780.00, 'Card', '2026-12-02', 'Weekend movie & popcorn'),
(1, 5, 1950.00, 'Card', '2026-12-02', 'Winter hoodie & stationery'),
(1, 1, 1550.00, 'Cash', '2026-12-02', 'Team lunch at canteen'),
(1, 6,  420.00, 'Cash', '2026-12-02', 'Project report binding & prints'),
(1, 1, 3800.00, 'UPI',  '2026-11-18', 'November food & dining'),
(1, 2, 2100.00, 'Card', '2026-11-22', 'Train ticket home'),
(2, 1, 1400.00, 'UPI',  '2026-12-01', 'Weekly groceries'),
(2, 2,  950.00, 'Cash', '2026-12-02', 'Auto & cab rides');

INSERT INTO `groups` (group_name, description, created_by) VALUES
('Roommates', 'Flat 302 shared rent, groceries, and utilities', 1),
('Goa Trip',  'End-semester college trip expenses', 2);

INSERT INTO group_members (group_id, user_id) VALUES
(1, 1), (1, 2), (1, 3),
(2, 1), (2, 2), (2, 3), (2, 4);

INSERT INTO shared_expenses (group_id, paid_by, category_id, title, total_amount, split_type, expense_date) VALUES
(1, 1, 3, 'Flat Electricity & Fiber Wi-Fi', 3000.00, 'EQUAL', '2026-12-01'),
(1, 2, 1, 'Monthly Kitchen Groceries',      1800.00, 'EQUAL', '2026-12-02'),
(2, 3, 2, 'Baga Beach Villa Booking',       8000.00, 'EQUAL', '2026-12-01'),
(2, 1, 2, 'Scooter Rentals (2 Days)',       2400.00, 'EQUAL', '2026-12-02'),
(2, 4, 1, 'Shack Seafood Dinner',           1500.00, 'EXACT', '2026-12-02');

INSERT INTO expense_splits (shared_expense_id, user_id, share_amount, is_settled) VALUES
(1, 1, 1000.00, 1),
(1, 2, 1000.00, 0),
(1, 3, 1000.00, 0),
(2, 1,  600.00, 0),
(2, 2,  600.00, 1),
(2, 3,  600.00, 0),
(3, 1, 2000.00, 0),
(3, 2, 2000.00, 0),
(3, 3, 2000.00, 1),
(3, 4, 2000.00, 0),
(4, 1,  600.00, 1),
(4, 2,  600.00, 0),
(4, 3,  600.00, 0),
(4, 4,  600.00, 0),
(5, 1,  500.00, 0),
(5, 2,  400.00, 0),
(5, 3,  300.00, 0),
(5, 4,  300.00, 1);

INSERT INTO settlements (group_id, payer_id, receiver_id, amount, note) VALUES
(1, 3, 1, 1000.00, 'Settling Flat Electricity share via UPI');
