# SplitLedger — Personal Expense & Budget Splitter (DBMS Micro-Project)

A full-stack **Personal Expense Tracker, Monthly Budget Planner, and Splitwise-style Group Expense Splitter** built with Node.js, Express, and a normalized **3NF Relational SQL Database** (`schema.sql` for MySQL 8.0+ with zero-config SQLite mirror for instant local execution).

---

## 1. Tech Stack & Architecture

- **Frontend:** Responsive HTML5, CSS3, and modular Vanilla JS dashboard with custom SVG/CSS charts, searchable/filterable transaction tables, Splitwise-style group settlement UI, and an interactive **"View SQL Schema & Queries"** viva modal.
- **Backend:** Node.js + Express (`server.js`, `src/routes/*`, `src/middleware/auth.js`), JWT authentication, `bcryptjs` password hashing, and transactional SQL execution.
- **Database:**
  - **MySQL 8.0+ (Primary Report Schema):** Standalone [`schema.sql`](schema.sql) containing all `CREATE TABLE` statements, `CHECK`/`UNIQUE`/`FK ON DELETE CASCADE` constraints, SQL views, `AFTER INSERT` triggers, seed data, and sample analytics queries.
  - **Zero-Config Local Mode:** Uses Node's built-in `node:sqlite` (`database/schema_sqlite.sql`) with identical 3NF tables, views, triggers, and seed data so the project runs immediately out of the box.

---

## 2. Quick Start

### Option A: Zero-Config Local Run (Default)
```bash
cp .env.example .env
# Set JWT_SECRET in .env to a long, random value before starting.
npm install
npm start
```
Open `http://localhost:3000` in your browser.

### Option B: Run Against MySQL 8.0+
1. Import the standalone schema into MySQL:
   ```bash
   mysql -u root -p < schema.sql
   ```
2. Update `.env`:
   ```env
   DB_CLIENT=mysql
   DB_HOST=127.0.0.1
   DB_PORT=3306
   DB_USER=root
   DB_PASSWORD=your_password
   DB_NAME=expense_budget_db
   ```
3. Start the server:
   ```bash
   npm start
   ```

### Demo Credentials (Seeded Users)
All seeded accounts use password **`password123`**:
- `aarav@college.edu` (Aarav Sharma)
- `priya@college.edu` (Priya Nair)
- `rohan@college.edu` (Rohan Verma)
- `sneha@college.edu` (Sneha Kulkarni)

---

## 3. Database Design & 3NF Normalization

### Entity-Relationship Diagram

```mermaid
erDiagram
    users ||--o{ budgets : sets
    users ||--o{ expenses : logs
    users ||--o{ budget_alerts : receives
    users ||--o{ groups : creates
    users ||--o{ group_members : joins
    users ||--o{ shared_expenses : pays
    users ||--o{ expense_splits : owes
    users ||--o{ settlements : "pays/receives"

    categories ||--o{ budgets : classifies
    categories ||--o{ expenses : classifies
    categories ||--o{ shared_expenses : classifies
    categories ||--o{ budget_alerts : triggers

    groups ||--o{ group_members : contains
    groups ||--o{ shared_expenses : tracks
    groups ||--o{ settlements : records

    shared_expenses ||--o{ expense_splits : divides
```

### Normalization Proof (Up to 3NF)
1. **1NF (Atomic Columns, No Repeating Groups):**
   - Multi-valued group memberships are decomposed into `group_members(group_id, user_id)`.
   - Multi-user expense shares are decomposed into `expense_splits(split_id, shared_expense_id, user_id, share_amount, is_settled)`.
2. **2NF (No Partial Dependencies):**
   - Every non-key attribute depends on the entire primary key. Composite keys such as `group_members(group_id, user_id)` contain no attributes dependent on only one part of the key.
3. **3NF (No Transitive Dependencies):**
   - Category properties (`category_name`, `icon`, `color`) reside in `categories` rather than repeating in `expenses` or `budgets`.
   - User profile fields (`full_name`, `email`) reside solely in `users`.
   - Derived monthly summaries and group net balances are computed dynamically via SQL Views (`user_monthly_summary`, `group_balances_view`) instead of storing redundant derived columns.

---

## 4. Mandatory DBMS Concepts Implemented

| Concept | Implementation in [`schema.sql`](schema.sql) |
| :--- | :--- |
| **3NF Tables** | `users`, `categories`, `budgets`, `expenses`, `budget_alerts`, `groups`, `group_members`, `shared_expenses`, `expense_splits`, `settlements` |
| **Constraints** | `PRIMARY KEY`, `FOREIGN KEY ... ON DELETE CASCADE`, `NOT NULL`, `UNIQUE (email)`, `UNIQUE (user_id, category_id, budget_month)`, `CHECK (amount > 0)`, `CHECK (payment_mode IN ('UPI','Cash','Card'))`, `CHECK (payer_id <> receiver_id)` |
| **SQL Views** | `user_monthly_summary` (monthly category aggregation + budget utilization) and `group_balances_view` (net paid/owed/settled per member per group) |
| **SQL Triggers** | `trg_after_settlement_insert` (`AFTER INSERT` on `settlements` marks corresponding `expense_splits.is_settled = TRUE`) and `trg_budget_threshold_alert` (`AFTER INSERT` on `expenses` logs alerts to `budget_alerts` when spending reaches >= 90% of monthly budget) |
| **Complex Queries** | Dashboard & analytics endpoints use `INNER JOIN`, `LEFT JOIN`, `GROUP BY`, `HAVING SUM(e.amount) >= 0.75 * b.monthly_limit`, `SUM`, `COUNT`, and `AVG` |

---

## 5. Sample Analytical Queries for Viva Demonstration

```sql
-- 1. Category-wise spending vs. monthly budget (JOIN + GROUP BY + SUM + COUNT)
SELECT
    c.category_name,
    COUNT(e.expense_id) AS tx_count,
    SUM(e.amount) AS total_spent,
    COALESCE(b.monthly_limit, 0) AS monthly_limit
FROM expenses e
INNER JOIN categories c ON e.category_id = c.category_id
LEFT JOIN budgets b
    ON b.user_id = e.user_id
    AND b.category_id = e.category_id
    AND b.budget_month = '2026-12'
WHERE e.user_id = 1 AND DATE_FORMAT(e.expense_date, '%Y-%m') = '2026-12'
GROUP BY c.category_id, c.category_name, b.monthly_limit
ORDER BY total_spent DESC;

-- 2. High-utilization categories >= 75% (JOIN + GROUP BY + HAVING)
SELECT
    c.category_name,
    SUM(e.amount) AS total_spent,
    b.monthly_limit,
    ROUND((SUM(e.amount) / b.monthly_limit) * 100, 2) AS utilization_pct
FROM expenses e
INNER JOIN categories c ON e.category_id = c.category_id
INNER JOIN budgets b
    ON b.user_id = e.user_id
    AND b.category_id = e.category_id
    AND b.budget_month = DATE_FORMAT(e.expense_date, '%Y-%m')
WHERE e.user_id = 1
GROUP BY c.category_id, c.category_name, b.monthly_limit
HAVING SUM(e.amount) >= 0.75 * b.monthly_limit;
```
