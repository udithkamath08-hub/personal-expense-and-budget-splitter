-- ============================================================================
-- Personal Expense & Budget Splitter — College DBMS Micro-Project
-- Target RDBMS : MySQL 8.0+
-- Normalization: 3NF (Third Normal Form)
-- Features     : 3NF Tables, Constraints (PK, FK ON DELETE CASCADE, CHECK,
--                UNIQUE, NOT NULL), Views, Triggers, Seed Data, Analytics SQL
-- ============================================================================

CREATE DATABASE IF NOT EXISTS expense_budget_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE expense_budget_db;

-- Drop existing objects in reverse dependency order for clean re-runs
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

-- ============================================================================
-- 1. NORMALIZED TABLES (3NF)
-- ============================================================================

-- 1.1 Users
CREATE TABLE users (
    user_id       INT AUTO_INCREMENT PRIMARY KEY,
    full_name     VARCHAR(100) NOT NULL,
    email         VARCHAR(150) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- 1.2 Categories (Lookup table eliminates transitive dependency in expenses/budgets)
CREATE TABLE categories (
    category_id   INT AUTO_INCREMENT PRIMARY KEY,
    category_name VARCHAR(50) NOT NULL UNIQUE,
    icon          VARCHAR(30) NOT NULL DEFAULT 'tag',
    color         VARCHAR(20) NOT NULL DEFAULT '#6366f1'
) ENGINE=InnoDB;

-- 1.3 Monthly Budgets per User & Category
CREATE TABLE budgets (
    budget_id     INT AUTO_INCREMENT PRIMARY KEY,
    user_id       INT NOT NULL,
    category_id   INT NOT NULL,
    budget_month  CHAR(7) NOT NULL, -- Format: 'YYYY-MM'
    monthly_limit DECIMAL(10, 2) NOT NULL,
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_budget_limit CHECK (monthly_limit > 0),
    CONSTRAINT chk_budget_month CHECK (budget_month REGEXP '^[0-9]{4}-[0-9]{2}$'),
    CONSTRAINT uq_user_cat_month UNIQUE (user_id, category_id, budget_month),
    CONSTRAINT fk_budgets_user FOREIGN KEY (user_id)
        REFERENCES users(user_id) ON DELETE CASCADE,
    CONSTRAINT fk_budgets_category FOREIGN KEY (category_id)
        REFERENCES categories(category_id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 1.4 Personal Daily Expenses
CREATE TABLE expenses (
    expense_id    INT AUTO_INCREMENT PRIMARY KEY,
    user_id       INT NOT NULL,
    category_id   INT NOT NULL,
    amount        DECIMAL(10, 2) NOT NULL,
    payment_mode  VARCHAR(20) NOT NULL,
    expense_date  DATE NOT NULL,
    description   VARCHAR(255) NOT NULL DEFAULT '',
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_expense_amount CHECK (amount > 0),
    CONSTRAINT chk_payment_mode CHECK (payment_mode IN ('UPI', 'Cash', 'Card')),
    CONSTRAINT fk_expenses_user FOREIGN KEY (user_id)
        REFERENCES users(user_id) ON DELETE CASCADE,
    CONSTRAINT fk_expenses_category FOREIGN KEY (category_id)
        REFERENCES categories(category_id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 1.5 Budget Alerts Log (Populated automatically by trg_budget_threshold_alert)
CREATE TABLE budget_alerts (
    alert_id      INT AUTO_INCREMENT PRIMARY KEY,
    user_id       INT NOT NULL,
    category_id   INT NOT NULL,
    budget_month  CHAR(7) NOT NULL,
    total_spent   DECIMAL(10, 2) NOT NULL,
    monthly_limit DECIMAL(10, 2) NOT NULL,
    usage_percent DECIMAL(6, 2) NOT NULL,
    message       VARCHAR(255) NOT NULL,
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_alerts_user FOREIGN KEY (user_id)
        REFERENCES users(user_id) ON DELETE CASCADE,
    CONSTRAINT fk_alerts_category FOREIGN KEY (category_id)
        REFERENCES categories(category_id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 1.6 Expense Sharing Groups
CREATE TABLE `groups` (
    group_id      INT AUTO_INCREMENT PRIMARY KEY,
    group_name    VARCHAR(100) NOT NULL,
    description   VARCHAR(255) NOT NULL DEFAULT '',
    created_by    INT NOT NULL,
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_groups_creator FOREIGN KEY (created_by)
        REFERENCES users(user_id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 1.7 Group Members (Junction table resolving M:N relationship between users & groups)
CREATE TABLE group_members (
    group_id      INT NOT NULL,
    user_id       INT NOT NULL,
    joined_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (group_id, user_id),
    CONSTRAINT fk_gm_group FOREIGN KEY (group_id)
        REFERENCES `groups`(group_id) ON DELETE CASCADE,
    CONSTRAINT fk_gm_user FOREIGN KEY (user_id)
        REFERENCES users(user_id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 1.8 Shared Group Expenses
CREATE TABLE shared_expenses (
    shared_expense_id INT AUTO_INCREMENT PRIMARY KEY,
    group_id          INT NOT NULL,
    paid_by           INT NOT NULL,
    category_id       INT NOT NULL,
    title             VARCHAR(150) NOT NULL,
    total_amount      DECIMAL(10, 2) NOT NULL,
    split_type        VARCHAR(10) NOT NULL DEFAULT 'EQUAL',
    expense_date      DATE NOT NULL,
    created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_shared_amount CHECK (total_amount > 0),
    CONSTRAINT chk_split_type CHECK (split_type IN ('EQUAL', 'EXACT')),
    CONSTRAINT fk_se_group FOREIGN KEY (group_id)
        REFERENCES `groups`(group_id) ON DELETE CASCADE,
    CONSTRAINT fk_se_payer FOREIGN KEY (paid_by)
        REFERENCES users(user_id) ON DELETE CASCADE,
    CONSTRAINT fk_se_category FOREIGN KEY (category_id)
        REFERENCES categories(category_id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 1.9 Expense Splits (Individual member shares for each shared expense)
CREATE TABLE expense_splits (
    split_id          INT AUTO_INCREMENT PRIMARY KEY,
    shared_expense_id INT NOT NULL,
    user_id           INT NOT NULL,
    share_amount      DECIMAL(10, 2) NOT NULL,
    is_settled        BOOLEAN NOT NULL DEFAULT FALSE,
    CONSTRAINT chk_share_amount CHECK (share_amount > 0),
    CONSTRAINT uq_split_expense_user UNIQUE (shared_expense_id, user_id),
    CONSTRAINT fk_splits_expense FOREIGN KEY (shared_expense_id)
        REFERENCES shared_expenses(shared_expense_id) ON DELETE CASCADE,
    CONSTRAINT fk_splits_user FOREIGN KEY (user_id)
        REFERENCES users(user_id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 1.10 Settlements (Repayments recorded between group members)
CREATE TABLE settlements (
    settlement_id INT AUTO_INCREMENT PRIMARY KEY,
    group_id      INT NOT NULL,
    payer_id      INT NOT NULL,
    receiver_id   INT NOT NULL,
    amount        DECIMAL(10, 2) NOT NULL,
    note          VARCHAR(255) NOT NULL DEFAULT 'Settlement payment',
    settled_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_settlement_amount CHECK (amount > 0),
    CONSTRAINT chk_distinct_parties CHECK (payer_id <> receiver_id),
    CONSTRAINT fk_settle_group FOREIGN KEY (group_id)
        REFERENCES `groups`(group_id) ON DELETE CASCADE,
    CONSTRAINT fk_settle_payer FOREIGN KEY (payer_id)
        REFERENCES users(user_id) ON DELETE CASCADE,
    CONSTRAINT fk_settle_receiver FOREIGN KEY (receiver_id)
        REFERENCES users(user_id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Helpful indexes for analytics and lookups
CREATE INDEX idx_expenses_user_date ON expenses(user_id, expense_date);
CREATE INDEX idx_expenses_cat ON expenses(category_id);
CREATE INDEX idx_shared_group ON shared_expenses(group_id);
CREATE INDEX idx_settlements_group ON settlements(group_id);

-- ============================================================================
-- 2. SQL VIEWS
-- ============================================================================

-- 2.1 View: user_monthly_summary
-- Aggregates personal spending per user, category, and month with budget usage.
CREATE OR REPLACE VIEW user_monthly_summary AS
SELECT
    e.user_id,
    c.category_id,
    c.category_name,
    c.color,
    DATE_FORMAT(e.expense_date, '%Y-%m') AS expense_month,
    COUNT(e.expense_id) AS transaction_count,
    ROUND(SUM(e.amount), 2) AS total_spent,
    ROUND(AVG(e.amount), 2) AS avg_expense,
    COALESCE(b.monthly_limit, 0.00) AS monthly_limit,
    CASE
        WHEN b.monthly_limit IS NOT NULL AND b.monthly_limit > 0
        THEN ROUND((SUM(e.amount) / b.monthly_limit) * 100, 2)
        ELSE 0.00
    END AS utilization_percent
FROM expenses e
INNER JOIN categories c ON e.category_id = c.category_id
LEFT JOIN budgets b
    ON b.user_id = e.user_id
    AND b.category_id = e.category_id
    AND b.budget_month = DATE_FORMAT(e.expense_date, '%Y-%m')
GROUP BY
    e.user_id,
    c.category_id,
    c.category_name,
    c.color,
    DATE_FORMAT(e.expense_date, '%Y-%m'),
    b.monthly_limit;

-- 2.2 View: group_balances_view
-- Calculates each member's net balance in every group:
-- net_balance > 0 => others owe this user; net_balance < 0 => this user owes.
CREATE OR REPLACE VIEW group_balances_view AS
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
-- 3. SQL TRIGGERS
-- ============================================================================

DELIMITER $$

-- 3.1 Trigger: Automatically mark expense_splits as settled on settlement insert
CREATE TRIGGER trg_after_settlement_insert
AFTER INSERT ON settlements
FOR EACH ROW
BEGIN
    DECLARE v_total_settled DECIMAL(10, 2) DEFAULT 0.00;
    DECLARE v_total_owed    DECIMAL(10, 2) DEFAULT 0.00;

    SELECT COALESCE(SUM(amount), 0.00)
    INTO v_total_settled
    FROM settlements
    WHERE group_id = NEW.group_id
      AND payer_id = NEW.payer_id
      AND receiver_id = NEW.receiver_id;

    SELECT COALESCE(SUM(es.share_amount), 0.00)
    INTO v_total_owed
    FROM expense_splits es
    INNER JOIN shared_expenses se ON es.shared_expense_id = se.shared_expense_id
    WHERE se.group_id = NEW.group_id
      AND se.paid_by = NEW.receiver_id
      AND es.user_id = NEW.payer_id
      AND es.is_settled = FALSE;

    -- Mark unsettled splits from payer to receiver in this group as settled
    -- when cumulative settlement covers the owed splits (or individual splits).
    UPDATE expense_splits es
    INNER JOIN shared_expenses se ON es.shared_expense_id = se.shared_expense_id
    SET es.is_settled = TRUE
    WHERE se.group_id = NEW.group_id
      AND se.paid_by = NEW.receiver_id
      AND es.user_id = NEW.payer_id
      AND es.is_settled = FALSE
      AND (v_total_settled >= v_total_owed OR es.share_amount <= NEW.amount);
END$$

-- 3.2 Trigger: Log budget alert when an expense pushes category spend >= 90%
CREATE TRIGGER trg_budget_threshold_alert
AFTER INSERT ON expenses
FOR EACH ROW
BEGIN
    DECLARE v_month         CHAR(7);
    DECLARE v_total_spent   DECIMAL(10, 2) DEFAULT 0.00;
    DECLARE v_monthly_limit DECIMAL(10, 2) DEFAULT 0.00;
    DECLARE v_usage_pct     DECIMAL(6, 2)  DEFAULT 0.00;
    DECLARE v_cat_name      VARCHAR(50)    DEFAULT '';

    SET v_month = DATE_FORMAT(NEW.expense_date, '%Y-%m');

    SELECT COALESCE(monthly_limit, 0.00)
    INTO v_monthly_limit
    FROM budgets
    WHERE user_id = NEW.user_id
      AND category_id = NEW.category_id
      AND budget_month = v_month
    LIMIT 1;

    IF v_monthly_limit > 0 THEN
        SELECT COALESCE(SUM(amount), 0.00)
        INTO v_total_spent
        FROM expenses
        WHERE user_id = NEW.user_id
          AND category_id = NEW.category_id
          AND DATE_FORMAT(expense_date, '%Y-%m') = v_month;

        SET v_usage_pct = ROUND((v_total_spent / v_monthly_limit) * 100, 2);

        IF v_usage_pct >= 90.00 THEN
            SELECT category_name INTO v_cat_name
            FROM categories
            WHERE category_id = NEW.category_id;

            INSERT INTO budget_alerts (
                user_id, category_id, budget_month,
                total_spent, monthly_limit, usage_percent, message
            )
            VALUES (
                NEW.user_id,
                NEW.category_id,
                v_month,
                v_total_spent,
                v_monthly_limit,
                v_usage_pct,
                CONCAT(
                    IF(v_usage_pct > 100, 'EXCEEDED: ', 'WARNING: '),
                    v_cat_name, ' spending reached ', v_usage_pct,
                    '% of your budget (', v_total_spent, ' / ', v_monthly_limit, ') in ', v_month
                )
            );
        END IF;
    END IF;
END$$

DELIMITER ;

-- ============================================================================
-- 4. SAMPLE SEED DATA (Demo password for all seeded users: password123)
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

-- Monthly Budgets for Aarav (user_id = 1) and Priya (user_id = 2) for 2026-12
INSERT INTO budgets (user_id, category_id, budget_month, monthly_limit) VALUES
(1, 1, '2026-12', 5000.00),
(1, 2, '2026-12', 3000.00),
(1, 3, '2026-12', 4500.00),
(1, 4, '2026-12', 2000.00),
(1, 5, '2026-12', 3500.00),
(1, 6, '2026-12', 1500.00),
(2, 1, '2026-12', 4000.00),
(2, 2, '2026-12', 2500.00);

-- Personal Expenses for 2026-12 & 2026-11
-- Note: Food expenses for Aarav total 4650 / 5000 (93%), firing trg_budget_threshold_alert!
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

-- Groups
INSERT INTO `groups` (group_name, description, created_by) VALUES
('Roommates', 'Flat 302 shared rent, groceries, and utilities', 1),
('Goa Trip',  'End-semester college trip expenses', 2);

-- Group Members
INSERT INTO group_members (group_id, user_id) VALUES
(1, 1), (1, 2), (1, 3),
(2, 1), (2, 2), (2, 3), (2, 4);

-- Shared Expenses
-- Group 1 (Roommates):
--   #1 Aarav paid 3000 (Electricity & Wi-Fi) split equally among Aarav, Priya, Rohan (1000 each)
--   #2 Priya paid 1800 (Groceries) split equally among Aarav, Priya, Rohan (600 each)
-- Group 2 (Goa Trip):
--   #3 Rohan paid 8000 (Beach Villa Stay) split equally among 4 members (2000 each)
--   #4 Aarav paid 2400 (Scooter Rentals) split equally among 4 members (600 each)
--   #5 Sneha paid 1500 (Dinner) split by EXACT amounts: Aarav 500, Priya 400, Rohan 300, Sneha 300
INSERT INTO shared_expenses (group_id, paid_by, category_id, title, total_amount, split_type, expense_date) VALUES
(1, 1, 3, 'Flat Electricity & Fiber Wi-Fi', 3000.00, 'EQUAL', '2026-12-01'),
(1, 2, 1, 'Monthly Kitchen Groceries',      1800.00, 'EQUAL', '2026-12-02'),
(2, 3, 2, 'Baga Beach Villa Booking',       8000.00, 'EQUAL', '2026-12-01'),
(2, 1, 2, 'Scooter Rentals (2 Days)',       2400.00, 'EQUAL', '2026-12-02'),
(2, 4, 1, 'Shack Seafood Dinner',           1500.00, 'EXACT', '2026-12-02');

-- Expense Splits
INSERT INTO expense_splits (shared_expense_id, user_id, share_amount, is_settled) VALUES
-- Expense #1 (Paid by Aarav = 3000)
(1, 1, 1000.00, TRUE),
(1, 2, 1000.00, FALSE),
(1, 3, 1000.00, FALSE),
-- Expense #2 (Paid by Priya = 1800)
(2, 1,  600.00, FALSE),
(2, 2,  600.00, TRUE),
(2, 3,  600.00, FALSE),
-- Expense #3 (Paid by Rohan = 8000)
(3, 1, 2000.00, FALSE),
(3, 2, 2000.00, FALSE),
(3, 3, 2000.00, TRUE),
(3, 4, 2000.00, FALSE),
-- Expense #4 (Paid by Aarav = 2400)
(4, 1,  600.00, TRUE),
(4, 2,  600.00, FALSE),
(4, 3,  600.00, FALSE),
(4, 4,  600.00, FALSE),
-- Expense #5 (Paid by Sneha = 1500, EXACT)
(5, 1,  500.00, FALSE),
(5, 2,  400.00, FALSE),
(5, 3,  300.00, FALSE),
(5, 4,  300.00, TRUE);

-- Sample Settlement: Rohan pays Aarav 1000 in Roommates (fires trg_after_settlement_insert)
INSERT INTO settlements (group_id, payer_id, receiver_id, amount, note) VALUES
(1, 3, 1, 1000.00, 'Settling Flat Electricity share via UPI');

-- ============================================================================
-- 5. SAMPLE ANALYTICAL QUERIES (JOIN, GROUP BY, HAVING, SUM, COUNT)
-- ============================================================================

-- Q1: Category-wise spending vs budget with transaction count (JOIN + GROUP BY + SUM + COUNT)
-- SELECT
--     c.category_name,
--     COUNT(e.expense_id) AS tx_count,
--     SUM(e.amount) AS total_spent,
--     COALESCE(b.monthly_limit, 0) AS monthly_limit
-- FROM expenses e
-- INNER JOIN categories c ON e.category_id = c.category_id
-- LEFT JOIN budgets b
--     ON b.user_id = e.user_id
--     AND b.category_id = e.category_id
--     AND b.budget_month = '2026-12'
-- WHERE e.user_id = 1 AND DATE_FORMAT(e.expense_date, '%Y-%m') = '2026-12'
-- GROUP BY c.category_id, c.category_name, b.monthly_limit
-- ORDER BY total_spent DESC;

-- Q2: High-utilization categories >= 75% of budget (JOIN + GROUP BY + HAVING)
-- SELECT
--     c.category_name,
--     SUM(e.amount) AS total_spent,
--     b.monthly_limit,
--     ROUND((SUM(e.amount) / b.monthly_limit) * 100, 2) AS utilization_pct
-- FROM expenses e
-- INNER JOIN categories c ON e.category_id = c.category_id
-- INNER JOIN budgets b ON b.user_id = e.user_id
--     AND b.category_id = e.category_id
--     AND b.budget_month = DATE_FORMAT(e.expense_date, '%Y-%m')
-- WHERE e.user_id = 1 AND DATE_FORMAT(e.expense_date, '%Y-%m') = '2026-12'
-- GROUP BY c.category_id, c.category_name, b.monthly_limit
-- HAVING SUM(e.amount) >= 0.75 * b.monthly_limit;

-- Q3: Group net balances from group_balances_view
-- SELECT group_name, full_name, total_paid, total_share, settlements_paid, settlements_received, net_balance
-- FROM group_balances_view
-- ORDER BY group_id, net_balance DESC;
