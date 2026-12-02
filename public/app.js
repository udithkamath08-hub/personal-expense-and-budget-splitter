const state = {
  token: localStorage.getItem('splitledger_token') || null,
  user: null,
  categories: [],
  allUsers: [],
  month: new Date().toISOString().slice(0, 7),
  activeView: 'dashboard',
  selectedGroupId: null,
  currentGroupDetail: null,
  expensesCache: [],
};

const $ = (id) => document.getElementById(id);

function formatINR(value) {
  const num = Number(value || 0);
  return '₹' + num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function showToast(message, type = 'info') {
  const container = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (state.token) {
    headers.Authorization = `Bearer ${state.token}`;
  }
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && state.token) {
      logoutUser(false);
    }
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function openModal(id) {
  $(id).classList.remove('hidden');
}

function closeModal(id) {
  $(id).classList.add('hidden');
}

/* ==================== AUTHENTICATION ==================== */

async function bootstrapAuth() {
  if (!state.token) {
    showAuthScreen();
    return;
  }
  try {
    const res = await api('/api/auth/me');
    state.user = res.user;
    await enterApp();
  } catch {
    showAuthScreen();
  }
}

function showAuthScreen() {
  $('auth-screen').classList.remove('hidden');
  $('app-shell').classList.add('hidden');
}

async function enterApp() {
  $('auth-screen').classList.add('hidden');
  $('app-shell').classList.remove('hidden');
  $('user-name-display').textContent = state.user.full_name;
  $('user-email-display').textContent = state.user.email;
  $('user-avatar').textContent = state.user.full_name.charAt(0).toUpperCase();
  $('global-month-picker').value = state.month;
  updateMonthLabels();

  const [catRes, usersRes] = await Promise.all([
    api('/api/expenses/categories'),
    api('/api/auth/users'),
  ]);
  state.categories = catRes.categories;
  state.allUsers = usersRes.users;
  populateCategorySelects();

  await switchView(state.activeView || 'dashboard');
}

async function logoutUser(callApi = true) {
  if (callApi && state.token) {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
  }
  state.token = null;
  state.user = null;
  state.selectedGroupId = null;
  localStorage.removeItem('splitledger_token');
  showAuthScreen();
}

function populateCategorySelects() {
  const optionsHtml = state.categories
    .map((c) => `<option value="${c.category_id}">${escapeHtml(c.category_name)}</option>`)
    .join('');

  $('exp-category').innerHTML = optionsHtml;
  $('budget-category').innerHTML = optionsHtml;
  $('se-category').innerHTML = optionsHtml;
  $('filter-category').innerHTML = `<option value="">All Categories</option>${optionsHtml}`;
}

function updateMonthLabels() {
  document.querySelectorAll('.month-label').forEach((el) => {
    el.textContent = state.month;
  });
}

/* ==================== NAVIGATION ==================== */

const VIEW_TITLES = {
  dashboard: 'Analytics Dashboard',
  expenses: 'Personal Expense Tracker',
  budgets: 'Monthly Budget Goals',
  groups: 'Group Expense Splitter',
};

async function switchView(view) {
  state.activeView = view;
  document.querySelectorAll('.view-section').forEach((s) => s.classList.add('hidden'));
  $(`view-${view}`).classList.remove('hidden');

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === view);
  });
  $('page-title').textContent = VIEW_TITLES[view] || 'SplitLedger';
  $('sidebar').classList.remove('open');

  if (view === 'dashboard') await loadDashboard();
  else if (view === 'expenses') await loadExpenses();
  else if (view === 'budgets') await loadBudgets();
  else if (view === 'groups') await loadGroups();
}

/* ==================== DASHBOARD ==================== */

async function loadDashboard() {
  try {
    const data = await api(`/api/analytics/dashboard?month=${encodeURIComponent(state.month)}`);
    const { cards, category_breakdown, payment_modes, high_utilization, monthly_trend, alerts } = data;

    $('kpi-spend').textContent = formatINR(cards.total_personal_spend);
    $('kpi-spend-sub').textContent = `${cards.expense_count} transaction(s) in ${data.month}`;

    $('kpi-remaining').textContent = formatINR(cards.remaining_budget);
    $('kpi-remaining').className = `kpi-value ${cards.remaining_budget < 0 ? 'text-danger' : 'text-success'}`;
    $('kpi-remaining-sub').textContent = `Total Budget: ${formatINR(cards.total_monthly_budget)}`;

    $('kpi-owe').textContent = formatINR(cards.total_you_owe);
    $('kpi-owed').textContent = formatINR(cards.total_owed_to_you);

    $('alert-count-badge').textContent = alerts.length;
    const banner = $('dashboard-alert-banner');
    if (alerts.length > 0 && alerts[0].budget_month === state.month) {
      banner.textContent = `⚠️ SQL Trigger Alert: ${alerts[0].message}`;
      banner.classList.remove('hidden');
    } else {
      banner.classList.add('hidden');
    }

    renderDonutChart(category_breakdown);
    renderSpendVsBudget(category_breakdown);
    renderPaymentModes(payment_modes);
    renderMonthlyTrend(monthly_trend);
    renderHighUtilization(high_utilization);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function renderDonutChart(categories) {
  const active = categories.filter((c) => Number(c.total_spent) > 0);
  const total = active.reduce((acc, c) => acc + Number(c.total_spent), 0);

  if (total <= 0) {
    $('category-donut-wrap').innerHTML = `<div class="empty-state">No spend</div>`;
    $('category-legend').innerHTML = `<p class="muted-text">Add expenses for ${state.month} to see breakdown.</p>`;
    return;
  }

  const size = 170;
  const cx = 85;
  const cy = 85;
  const r = 62;
  const circ = 2 * Math.PI * r;
  let offset = 0;

  const circles = active
    .map((c) => {
      const pct = Number(c.total_spent) / total;
      const dash = pct * circ;
      const seg = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="transparent"
        stroke="${c.color}" stroke-width="24"
        stroke-dasharray="${dash} ${circ - dash}"
        stroke-dashoffset="${-offset}"
        transform="rotate(-90 ${cx} ${cy})" />`;
      offset += dash;
      return seg;
    })
    .join('');

  $('category-donut-wrap').innerHTML = `
    <svg viewBox="0 0 ${size} ${size}" width="170" height="170">
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="transparent" stroke="#e2e8f0" stroke-width="24" />
      ${circles}
      <text x="${cx}" y="${cy - 4}" text-anchor="middle" font-size="11" fill="#64748b" font-weight="600">Total</text>
      <text x="${cx}" y="${cy + 14}" text-anchor="middle" font-size="13" fill="#0f172a" font-weight="800">${formatINR(total)}</text>
    </svg>`;

  $('category-legend').innerHTML = active
    .map((c) => {
      const pct = Math.round((Number(c.total_spent) / total) * 100);
      return `
        <div class="legend-row">
          <div class="legend-left">
            <span class="dot" style="background:${c.color}"></span>
            <span>${escapeHtml(c.category_name)} (${c.tx_count})</span>
          </div>
          <strong>${formatINR(c.total_spent)} <span class="muted-text">(${pct}%)</span></strong>
        </div>`;
    })
    .join('');
}

function renderSpendVsBudget(categories) {
  const rows = categories.filter((c) => Number(c.total_spent) > 0 || Number(c.monthly_limit) > 0);
  if (!rows.length) {
    $('spend-vs-budget-bars').innerHTML = `<p class="muted-text">No budgets or spending recorded for ${state.month}.</p>`;
    return;
  }

  $('spend-vs-budget-bars').innerHTML = rows
    .map((c) => {
      const spent = Number(c.total_spent);
      const limit = Number(c.monthly_limit);
      const pct = limit > 0 ? Math.min(100, Math.round((spent / limit) * 100)) : 100;
      const rawPct = limit > 0 ? Math.round((spent / limit) * 100) : 0;
      const barColor = limit === 0 ? c.color : rawPct >= 90 ? '#ef4444' : rawPct >= 75 ? '#f59e0b' : '#10b981';

      return `
        <div>
          <div class="bar-item-head">
            <span>${escapeHtml(c.category_name)}</span>
            <span>${formatINR(spent)}${limit > 0 ? ` / ${formatINR(limit)} (${rawPct}%)` : ' (No limit)'}</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width:${pct}%; background:${barColor}"></div>
          </div>
        </div>`;
    })
    .join('');
}

function renderPaymentModes(modes) {
  if (!modes.length) {
    $('payment-mode-pills').innerHTML = `<p class="muted-text">No transactions this month.</p>`;
    return;
  }
  $('payment-mode-pills').innerHTML = modes
    .map(
      (m) => `
      <div class="pay-pill">
        <span>${escapeHtml(m.payment_mode)} (${m.tx_count} tx)</span>
        <strong>${formatINR(m.total_amount)}</strong>
      </div>`
    )
    .join('');
}

function renderMonthlyTrend(trend) {
  if (!trend.length) {
    $('monthly-trend-chart').innerHTML = `<p class="muted-text">No expense history yet.</p>`;
    return;
  }
  const maxVal = Math.max(...trend.map((t) => Number(t.total_spent)), 1);
  $('monthly-trend-chart').innerHTML = trend
    .map((t) => {
      const h = Math.max(10, Math.round((Number(t.total_spent) / maxVal) * 115));
      return `
        <div class="trend-col">
          <div class="trend-val">${formatINR(t.total_spent)}</div>
          <div class="trend-bar" style="height:${h}px" title="${t.month}: ${t.tx_count} tx"></div>
          <div class="trend-lbl">${escapeHtml(t.month)}</div>
        </div>`;
    })
    .join('');
}

function renderHighUtilization(items) {
  if (!items.length) {
    $('high-util-list').innerHTML = `<p class="muted-text">All budgeted categories are under 75% utilization.</p>`;
    return;
  }
  $('high-util-list').innerHTML = items
    .map((item) => {
      const cls = item.utilization_percent >= 90 ? 'badge-danger' : 'badge-warn';
      return `
        <div class="util-row">
          <div>
            <strong>${escapeHtml(item.category_name)}</strong>
            <div class="muted-text">${formatINR(item.total_spent)} of ${formatINR(item.monthly_limit)} (${item.tx_count} tx)</div>
          </div>
          <span class="badge ${cls}">${item.utilization_percent}%</span>
        </div>`;
    })
    .join('');
}

/* ==================== PERSONAL EXPENSES ==================== */

async function loadExpenses() {
  try {
    const params = new URLSearchParams();
    const q = $('filter-search').value.trim();
    const cat = $('filter-category').value;
    const mode = $('filter-mode').value;
    const sort = $('filter-sort').value;
    const allMonths = $('filter-all-months').checked;

    if (q) params.set('q', q);
    if (cat) params.set('category_id', cat);
    if (mode) params.set('payment_mode', mode);
    if (sort) params.set('sort', sort);
    if (!allMonths) params.set('month', state.month);

    const data = await api(`/api/expenses?${params.toString()}`);
    state.expensesCache = data.expenses;
    $('expenses-count-label').textContent = `${data.expenses.length} entries`;

    const tbody = $('expenses-table-body');
    if (!data.expenses.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="empty-state">No matching personal expenses found.</td></tr>`;
      return;
    }

    tbody.innerHTML = data.expenses
      .map(
        (e) => `
        <tr>
          <td>${escapeHtml(String(e.expense_date).slice(0, 10))}</td>
          <td>
            <span class="cat-pill">
              <span class="dot" style="background:${e.category_color}"></span>
              ${escapeHtml(e.category_name)}
            </span>
          </td>
          <td>${escapeHtml(e.description || '—')}</td>
          <td><span class="mode-tag">${escapeHtml(e.payment_mode)}</span></td>
          <td class="text-right"><strong>${formatINR(e.amount)}</strong></td>
          <td class="text-right">
            <button class="btn btn-sm btn-light" onclick="openEditExpense(${e.expense_id})">Edit</button>
            <button class="btn btn-sm btn-danger" onclick="deleteExpense(${e.expense_id})">Delete</button>
          </td>
        </tr>`
      )
      .join('');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function openAddExpenseModal() {
  $('expense-modal-title').textContent = 'Add Personal Expense';
  $('exp-id').value = '';
  $('exp-amount').value = '';
  $('exp-date').value = `${state.month}-${String(new Date().getDate()).padStart(2, '0')}`;
  $('exp-mode').value = 'UPI';
  $('exp-desc').value = '';
  if (state.categories.length) $('exp-category').value = state.categories[0].category_id;
  openModal('expense-modal');
}

window.openEditExpense = function (id) {
  const exp = state.expensesCache.find((e) => e.expense_id === id);
  if (!exp) return;
  $('expense-modal-title').textContent = 'Edit Personal Expense';
  $('exp-id').value = exp.expense_id;
  $('exp-amount').value = exp.amount;
  $('exp-date').value = String(exp.expense_date).slice(0, 10);
  $('exp-category').value = exp.category_id;
  $('exp-mode').value = exp.payment_mode;
  $('exp-desc').value = exp.description || '';
  openModal('expense-modal');
};

window.deleteExpense = async function (id) {
  if (!confirm('Delete this expense?')) return;
  try {
    await api(`/api/expenses/${id}`, { method: 'DELETE' });
    showToast('Expense deleted.', 'success');
    await refreshCurrentData();
  } catch (err) {
    showToast(err.message, 'error');
  }
};

/* ==================== MONTHLY BUDGETS ==================== */

async function loadBudgets() {
  try {
    const [bRes, aRes] = await Promise.all([
      api(`/api/expenses/budgets?month=${encodeURIComponent(state.month)}`),
      api('/api/expenses/alerts'),
    ]);

    $('budget-cards-grid').innerHTML = bRes.budgets
      .map((b) => {
        const spent = Number(b.total_spent);
        const limit = Number(b.monthly_limit);
        const pct = limit > 0 ? Math.round((spent / limit) * 100) : 0;
        const width = limit > 0 ? Math.min(100, pct) : 0;
        const barColor = pct >= 90 ? '#ef4444' : pct >= 75 ? '#f59e0b' : '#10b981';
        const statusBadge =
          limit === 0
            ? '<span class="badge">Not Set</span>'
            : pct >= 90
            ? `<span class="badge badge-danger">${pct}% (Alert!)</span>`
            : `<span class="badge badge-success">${pct}%</span>`;

        return `
          <div class="budget-item-card">
            <div class="budget-item-head">
              <span class="cat-pill">
                <span class="dot" style="background:${b.color}"></span>
                ${escapeHtml(b.category_name)}
              </span>
              ${statusBadge}
            </div>
            <div style="margin-bottom:8px; font-size:13px;">
              Spent: <strong>${formatINR(spent)}</strong> / Limit: <strong>${limit > 0 ? formatINR(limit) : '—'}</strong>
            </div>
            <div class="progress-track">
              <div class="progress-fill" style="width:${width}%; background:${barColor}"></div>
            </div>
            <div class="muted-text" style="margin-top:6px;">${b.transaction_count} transaction(s)</div>
          </div>`;
      })
      .join('');

    const logEl = $('budget-alerts-log');
    if (!aRes.alerts.length) {
      logEl.innerHTML = `<p class="muted-text">No alerts triggered yet. Alerts fire automatically when category spend reaches &ge; 90%.</p>`;
    } else {
      logEl.innerHTML = aRes.alerts
        .map(
          (a) => `
          <div class="alert-log-row">
            <strong>[${escapeHtml(a.budget_month)} · ${escapeHtml(a.category_name)}]</strong>
            ${escapeHtml(a.message)}
          </div>`
        )
        .join('');
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

/* ==================== GROUP SPLITTER ==================== */

async function loadGroups() {
  try {
    const data = await api('/api/groups');
    const listEl = $('groups-list');

    if (!data.groups.length) {
      listEl.innerHTML = `<p class="muted-text">No groups yet. Create one to start splitting!</p>`;
      $('group-detail-panel').innerHTML = `<div class="card empty-state"><p>Create a group to split expenses with friends or roommates.</p></div>`;
      return;
    }

    if (!state.selectedGroupId || !data.groups.some((g) => g.group_id === state.selectedGroupId)) {
      state.selectedGroupId = data.groups[0].group_id;
    }

    listEl.innerHTML = data.groups
      .map((g) => {
        const net = Number(g.my_net_balance);
        const netText = net > 0 ? `+${formatINR(net)}` : net < 0 ? `-${formatINR(Math.abs(net))}` : 'Settled';
        const netCls = net > 0 ? 'text-success' : net < 0 ? 'text-danger' : 'muted-text';
        return `
          <div class="group-list-item ${g.group_id === state.selectedGroupId ? 'active' : ''}"
               onclick="selectGroup(${g.group_id})">
            <div class="group-list-top">
              <span>${escapeHtml(g.group_name)}</span>
              <span class="${netCls}">${netText}</span>
            </div>
            <div class="group-list-sub">
              <span>${g.member_count} members</span>
              <span>Total: ${formatINR(g.total_group_spend)}</span>
            </div>
          </div>`;
      })
      .join('');

    await loadGroupDetail(state.selectedGroupId);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

window.selectGroup = async function (groupId) {
  state.selectedGroupId = groupId;
  await loadGroups();
};

async function loadGroupDetail(groupId) {
  try {
    const detail = await api(`/api/groups/${groupId}`);
    state.currentGroupDetail = detail;
    const { group, members, balances, simplified_debts, shared_expenses, settlements } = detail;

    const existingIds = new Set(members.map((m) => m.user_id));
    const addableUsers = state.allUsers.filter((u) => !existingIds.has(u.user_id));

    const addMemberControls = addableUsers.length
      ? `<div style="display:flex; gap:8px; align-items:center;">
           <select id="add-member-select" style="padding:7px 10px; border:1px solid var(--border); border-radius:8px;">
             ${addableUsers.map((u) => `<option value="${u.user_id}">${escapeHtml(u.full_name)} (${escapeHtml(u.email)})</option>`).join('')}
           </select>
           <button class="btn btn-sm btn-light" onclick="addMemberToGroup(${group.group_id})">+ Add Member</button>
         </div>`
      : `<span class="badge">All registered users in group</span>`;

    const simplifiedHtml = simplified_debts.length
      ? simplified_debts
          .map(
            (d) => `
            <div class="debt-row">
              <div>
                <strong>${escapeHtml(d.from_name)}</strong> owes <strong>${escapeHtml(d.to_name)}</strong>
                <span class="text-danger" style="font-weight:800; margin-left:6px;">${formatINR(d.amount)}</span>
              </div>
              <button class="btn btn-sm btn-success"
                onclick="openSettleModal(${group.group_id}, ${d.from_user_id}, '${escapeHtml(d.from_name)}', ${d.to_user_id}, '${escapeHtml(d.to_name)}', ${d.amount})">
                Settle Up
              </button>
            </div>`
          )
          .join('')
      : `<p class="muted-text">All balances in this group are settled!</p>`;

    const balancesHtml = balances
      .map((b) => {
        const net = Number(b.net_balance);
        const cls = net > 0 ? 'text-success' : net < 0 ? 'text-danger' : '';
        return `
          <tr>
            <td><strong>${escapeHtml(b.full_name)}</strong></td>
            <td class="text-right">${formatINR(b.total_paid)}</td>
            <td class="text-right">${formatINR(b.total_share)}</td>
            <td class="text-right">${formatINR(b.settlements_paid)}</td>
            <td class="text-right">${formatINR(b.settlements_received)}</td>
            <td class="text-right ${cls}"><strong>${net >= 0 ? '+' : '-'}${formatINR(Math.abs(net))}</strong></td>
          </tr>`;
      })
      .join('');

    const expensesHtml = shared_expenses.length
      ? shared_expenses
          .map((se) => {
            const chips = se.splits
              .map(
                (sp) => `
                <span class="split-chip ${sp.is_settled ? 'settled' : 'unsettled'}">
                  ${escapeHtml(sp.full_name)}: ${formatINR(sp.share_amount)} ${sp.is_settled ? '✓ Settled' : '• Pending'}
                </span>`
              )
              .join('');
            return `
              <div class="shared-exp-card">
                <div class="shared-exp-head">
                  <div>
                    <strong>${escapeHtml(se.title)}</strong>
                    <div class="muted-text">
                      Paid by <strong>${escapeHtml(se.paid_by_name)}</strong> on ${escapeHtml(String(se.expense_date).slice(0, 10))}
                      · <span class="badge">${se.split_type}</span>
                    </div>
                  </div>
                  <div style="text-align:right;">
                    <div style="font-size:15px; font-weight:800;">${formatINR(se.total_amount)}</div>
                    <button class="btn btn-sm btn-danger" style="margin-top:4px;" onclick="deleteSharedExpense(${group.group_id}, ${se.shared_expense_id})">Delete</button>
                  </div>
                </div>
                <div class="split-chips">${chips}</div>
              </div>`;
          })
          .join('')
      : `<p class="muted-text">No shared expenses in this group yet.</p>`;

    const settlementsHtml = settlements.length
      ? settlements
          .map(
            (st) => `
            <tr>
              <td>${escapeHtml(String(st.settled_at).slice(0, 10))}</td>
              <td>${escapeHtml(st.payer_name)} → ${escapeHtml(st.receiver_name)}</td>
              <td>${escapeHtml(st.note)}</td>
              <td class="text-right text-success"><strong>${formatINR(st.amount)}</strong></td>
            </tr>`
          )
          .join('')
      : `<tr><td colspan="4" class="empty-state">No settlements recorded yet.</td></tr>`;

    $('group-detail-panel').innerHTML = `
      <div class="card">
        <div class="card-header" style="flex-wrap:wrap;">
          <div>
            <h3>${escapeHtml(group.group_name)}</h3>
            <p class="muted-text">${escapeHtml(group.description || 'Shared expense group')} · ${members.length} members</p>
          </div>
          <div style="display:flex; gap:10px; flex-wrap:wrap; align-items:center;">
            ${addMemberControls}
            <button class="btn btn-primary" onclick="openSharedExpenseModal()">+ Add Shared Expense</button>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3>Who Owes Whom (Automated Debt Simplification)</h3>
          <span class="badge">Greedy Min-Cash-Flow</span>
        </div>
        ${simplifiedHtml}
      </div>

      <div class="card">
        <div class="card-header">
          <h3>Member Balances — via <code>group_balances_view</code></h3>
        </div>
        <div class="table-responsive">
          <table class="data-table">
            <thead>
              <tr>
                <th>Member</th>
                <th class="text-right">Paid</th>
                <th class="text-right">Share</th>
                <th class="text-right">Settled Out</th>
                <th class="text-right">Settled In</th>
                <th class="text-right">Net Balance</th>
              </tr>
            </thead>
            <tbody>${balancesHtml}</tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3>Shared Expenses &amp; Split Status</h3>
          <span class="badge">ON DELETE CASCADE + Trigger</span>
        </div>
        ${expensesHtml}
      </div>

      <div class="card">
        <div class="card-header">
          <h3>Settlements History</h3>
        </div>
        <div class="table-responsive">
          <table class="data-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Repayment</th>
                <th>Note</th>
                <th class="text-right">Amount</th>
              </tr>
            </thead>
            <tbody>${settlementsHtml}</tbody>
          </table>
        </div>
      </div>
    `;
  } catch (err) {
    showToast(err.message, 'error');
  }
}

window.addMemberToGroup = async function (groupId) {
  const select = $('add-member-select');
  if (!select || !select.value) return;
  try {
    await api(`/api/groups/${groupId}/members`, {
      method: 'POST',
      body: JSON.stringify({ user_id: Number(select.value) }),
    });
    showToast('Member added to group.', 'success');
    await loadGroups();
  } catch (err) {
    showToast(err.message, 'error');
  }
};

window.deleteSharedExpense = async function (groupId, expenseId) {
  if (!confirm('Delete this shared expense and cascade-remove its splits?')) return;
  try {
    await api(`/api/groups/${groupId}/expenses/${expenseId}`, { method: 'DELETE' });
    showToast('Shared expense deleted.', 'success');
    await loadGroups();
  } catch (err) {
    showToast(err.message, 'error');
  }
};

window.openSharedExpenseModal = function () {
  if (!state.currentGroupDetail) return;
  const { members } = state.currentGroupDetail;
  $('se-title').value = '';
  $('se-amount').value = '';
  $('se-date').value = `${state.month}-${String(new Date().getDate()).padStart(2, '0')}`;
  $('se-paid-by').innerHTML = members
    .map((m) => `<option value="${m.user_id}" ${m.user_id === state.user.user_id ? 'selected' : ''}>${escapeHtml(m.full_name)}</option>`)
    .join('');

  document.querySelector('input[name="se-split-type"][value="EQUAL"]').checked = true;
  renderSharedSplitInputs();
  openModal('shared-expense-modal');
};

function renderSharedSplitInputs() {
  if (!state.currentGroupDetail) return;
  const { members } = state.currentGroupDetail;
  const splitType = document.querySelector('input[name="se-split-type"]:checked').value;
  const container = $('se-splits-container');

  if (splitType === 'EQUAL') {
    $('se-splits-label').textContent = 'Select Members to Split Equally';
    container.innerHTML = members
      .map(
        (m) => `
        <label class="split-editor-row" style="justify-content:flex-start; cursor:pointer;">
          <input type="checkbox" class="se-member-check" value="${m.user_id}" checked />
          <span>${escapeHtml(m.full_name)}</span>
        </label>`
      )
      .join('');
  } else {
    $('se-splits-label').textContent = 'Enter Exact Share Amount (₹) per Member';
    const total = Number($('se-amount').value || 0);
    const defaultEach = total > 0 ? (total / members.length).toFixed(2) : '';
    container.innerHTML = members
      .map(
        (m) => `
        <div class="split-editor-row">
          <label style="display:flex; align-items:center; gap:8px; margin:0;">
            <input type="checkbox" class="se-exact-check" value="${m.user_id}" checked />
            <span>${escapeHtml(m.full_name)}</span>
          </label>
          <input type="number" class="se-exact-amount" data-uid="${m.user_id}" step="0.01" min="0.01" placeholder="0.00" value="${defaultEach}" />
        </div>`
      )
      .join('');
  }
}

window.openSettleModal = function (groupId, payerId, payerName, receiverId, receiverName, amount) {
  $('settle-group-id').value = groupId;
  $('settle-payer-id').value = payerId;
  $('settle-receiver-id').value = receiverId;
  $('settle-amount').value = Number(amount).toFixed(2);
  $('settle-note').value = 'Settled via UPI';
  $('settle-summary-text').textContent = `${payerName} pays ${receiverName}`;
  openModal('settle-modal');
};

/* ==================== SQL VIVA MODAL ==================== */

async function loadLiveDbInspector() {
  const el = $('live-db-inspector');
  el.innerHTML = '<p class="muted-text">Querying database views and tables...</p>';
  try {
    const info = await api('/api/analytics/dbms-info');
    el.innerHTML = `
      <p style="margin-bottom:10px;">Active SQL Engine: <span class="badge">${escapeHtml(info.db_client.toUpperCase())}</span></p>
      <h4 class="sub-heading">3NF Table Row Counts</h4>
      <div class="payment-pills" style="margin-bottom:16px;">
        ${info.table_counts
          .map((t) => `<div class="pay-pill"><span>${escapeHtml(t.table)}</span><strong>${t.count} rows</strong></div>`)
          .join('')}
      </div>
      <h4 class="sub-heading">Live View: <code>user_monthly_summary</code></h4>
      <div class="table-responsive" style="margin-bottom:16px;">
        <table class="data-table">
          <thead><tr><th>Month</th><th>Category</th><th>Tx Count</th><th class="text-right">Total Spent</th><th class="text-right">Limit</th><th class="text-right">Util %</th></tr></thead>
          <tbody>
            ${info.views.user_monthly_summary
              .map(
                (r) => `<tr><td>${escapeHtml(r.expense_month)}</td><td>${escapeHtml(r.category_name)}</td><td>${r.transaction_count}</td><td class="text-right">${formatINR(r.total_spent)}</td><td class="text-right">${formatINR(r.monthly_limit)}</td><td class="text-right">${r.utilization_percent}%</td></tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
      <h4 class="sub-heading">Live View: <code>group_balances_view</code></h4>
      <div class="table-responsive">
        <table class="data-table">
          <thead><tr><th>Group</th><th>Member</th><th class="text-right">Paid</th><th class="text-right">Share</th><th class="text-right">Net Balance</th></tr></thead>
          <tbody>
            ${info.views.group_balances_view
              .map(
                (r) => `<tr><td>${escapeHtml(r.group_name)}</td><td>${escapeHtml(r.full_name)}</td><td class="text-right">${formatINR(r.total_paid)}</td><td class="text-right">${formatINR(r.total_share)}</td><td class="text-right"><strong>${formatINR(r.net_balance)}</strong></td></tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;
  } catch (err) {
    el.innerHTML = `<p class="text-danger">${escapeHtml(err.message)}</p>`;
  }
}

async function refreshCurrentData() {
  if (state.activeView === 'dashboard') await loadDashboard();
  else if (state.activeView === 'expenses') await loadExpenses();
  else if (state.activeView === 'budgets') await loadBudgets();
  else if (state.activeView === 'groups') await loadGroups();
}

/* ==================== EVENT LISTENERS ==================== */

document.addEventListener('DOMContentLoaded', () => {
  // Auth tabs
  document.querySelectorAll('.auth-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.auth-tab').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const isLogin = btn.dataset.authTab === 'login';
      $('login-form').classList.toggle('hidden', !isLogin);
      $('register-form').classList.toggle('hidden', isLogin);
    });
  });

  // Demo quick login
  document.querySelectorAll('[data-demo-email]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('login-email').value = btn.dataset.demoEmail;
      $('login-password').value = 'password123';
      $('login-form').dispatchEvent(new Event('submit'));
    });
  });

  // Login submit
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email: $('login-email').value,
          password: $('login-password').value,
        }),
      });
      state.token = res.token;
      state.user = res.user;
      localStorage.setItem('splitledger_token', res.token);
      showToast(`Welcome back, ${res.user.full_name}!`, 'success');
      await enterApp();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Register submit
  $('register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          full_name: $('reg-name').value,
          email: $('reg-email').value,
          password: $('reg-password').value,
        }),
      });
      state.token = res.token;
      state.user = res.user;
      localStorage.setItem('splitledger_token', res.token);
      showToast('Account created successfully!', 'success');
      await enterApp();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('logout-btn').addEventListener('click', () => logoutUser(true));

  // Sidebar navigation
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  document.querySelectorAll('[data-jump-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.jumpView));
  });
  $('alerts-badge-btn').addEventListener('click', () => switchView('budgets'));

  $('open-sidebar-btn').addEventListener('click', () => $('sidebar').classList.add('open'));
  $('close-sidebar-btn').addEventListener('click', () => $('sidebar').classList.remove('open'));

  // Global month picker
  $('global-month-picker').addEventListener('change', async (e) => {
    if (/^\d{4}-\d{2}$/.test(e.target.value)) {
      state.month = e.target.value;
      updateMonthLabels();
      await refreshCurrentData();
    }
  });

  // Close modals
  document.querySelectorAll('.close-modal').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });

  // Open add expense modal
  $('quick-add-expense-btn').addEventListener('click', openAddExpenseModal);
  $('add-expense-btn-2').addEventListener('click', openAddExpenseModal);

  // Expense form submit
  $('expense-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('exp-id').value;
    const payload = {
      amount: Number($('exp-amount').value),
      expense_date: $('exp-date').value,
      category_id: Number($('exp-category').value),
      payment_mode: $('exp-mode').value,
      description: $('exp-desc').value,
    };

    try {
      if (id) {
        await api(`/api/expenses/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
        showToast('Expense updated.', 'success');
      } else {
        const res = await api('/api/expenses', { method: 'POST', body: JSON.stringify(payload) });
        showToast('Expense recorded!', 'success');
        if (res.triggered_alert) {
          showToast(`SQL Trigger Alert: ${res.triggered_alert.message}`, 'warn');
        }
      }
      closeModal('expense-modal');
      await refreshCurrentData();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Expense filters
  ['filter-search', 'filter-category', 'filter-mode', 'filter-sort', 'filter-all-months'].forEach((id) => {
    $(id).addEventListener(id === 'filter-search' ? 'input' : 'change', loadExpenses);
  });

  // Budget form submit
  $('budget-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/expenses/budgets', {
        method: 'POST',
        body: JSON.stringify({
          category_id: Number($('budget-category').value),
          budget_month: state.month,
          monthly_limit: Number($('budget-limit').value),
        }),
      });
      $('budget-limit').value = '';
      showToast('Monthly budget limit saved.', 'success');
      await loadBudgets();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Create group modal
  $('open-create-group-btn').addEventListener('click', () => {
    $('grp-name').value = '';
    $('grp-desc').value = '';
    const others = state.allUsers.filter((u) => u.user_id !== state.user.user_id);
    $('grp-members-checkboxes').innerHTML = others
      .map(
        (u) => `
        <label>
          <input type="checkbox" class="new-grp-member" value="${u.user_id}" />
          <span>${escapeHtml(u.full_name)}</span>
        </label>`
      )
      .join('');
    openModal('create-group-modal');
  });

  $('create-group-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const memberIds = Array.from(document.querySelectorAll('.new-grp-member:checked')).map((c) => Number(c.value));
    try {
      const res = await api('/api/groups', {
        method: 'POST',
        body: JSON.stringify({
          group_name: $('grp-name').value,
          description: $('grp-desc').value,
          member_ids: memberIds,
        }),
      });
      state.selectedGroupId = res.group.group_id;
      closeModal('create-group-modal');
      showToast('Group created!', 'success');
      await loadGroups();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Shared expense split toggle
  document.querySelectorAll('input[name="se-split-type"]').forEach((r) => {
    r.addEventListener('change', renderSharedSplitInputs);
  });

  $('shared-expense-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const groupId = state.selectedGroupId;
    const splitType = document.querySelector('input[name="se-split-type"]:checked').value;

    const payload = {
      title: $('se-title').value,
      total_amount: Number($('se-amount').value),
      expense_date: $('se-date').value,
      paid_by: Number($('se-paid-by').value),
      category_id: Number($('se-category').value),
      split_type: splitType,
    };

    if (splitType === 'EQUAL') {
      payload.participant_ids = Array.from(document.querySelectorAll('.se-member-check:checked')).map((c) =>
        Number(c.value)
      );
    } else {
      const checkedIds = new Set(
        Array.from(document.querySelectorAll('.se-exact-check:checked')).map((c) => Number(c.value))
      );
      payload.splits = Array.from(document.querySelectorAll('.se-exact-amount'))
        .filter((inp) => checkedIds.has(Number(inp.dataset.uid)))
        .map((inp) => ({
          user_id: Number(inp.dataset.uid),
          share_amount: Number(inp.value),
        }));
    }

    try {
      await api(`/api/groups/${groupId}/expenses`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      closeModal('shared-expense-modal');
      showToast('Shared expense added!', 'success');
      await loadGroups();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Settle up submit
  $('settle-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const groupId = Number($('settle-group-id').value);
    try {
      const res = await api(`/api/groups/${groupId}/settlements`, {
        method: 'POST',
        body: JSON.stringify({
          payer_id: Number($('settle-payer-id').value),
          receiver_id: Number($('settle-receiver-id').value),
          amount: Number($('settle-amount').value),
          note: $('settle-note').value,
        }),
      });
      closeModal('settle-modal');
      showToast(res.message, 'success');
      await loadGroups();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // SQL Viva Modal
  $('open-sql-modal-btn').addEventListener('click', () => {
    openModal('sql-modal');
    loadLiveDbInspector();
  });

  document.querySelectorAll('[data-sql-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-sql-tab]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      document.querySelectorAll('.sql-tab-pane').forEach((p) => p.classList.add('hidden'));
      $(`sql-tab-${btn.dataset.sqlTab}`).classList.remove('hidden');
      if (btn.dataset.sqlTab === 'live') loadLiveDbInspector();
    });
  });

  bootstrapAuth();
});
