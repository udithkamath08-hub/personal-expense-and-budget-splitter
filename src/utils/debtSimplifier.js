/**
 * Greedy minimum-cash-flow debt simplification over group member net balances.
 * @param {Array<{user_id: number, full_name: string, email: string, net_balance: number}>} balances
 * @returns {Array<{from_user_id: number, from_name: string, to_user_id: number, to_name: string, amount: number}>}
 */
function simplifyDebts(balances) {
  const creditors = [];
  const debtors = [];

  for (const row of balances) {
    const net = Math.round(Number(row.net_balance) * 100) / 100;
    if (net > 0.009) {
      creditors.push({
        user_id: row.user_id,
        full_name: row.full_name,
        amount: net,
      });
    } else if (net < -0.009) {
      debtors.push({
        user_id: row.user_id,
        full_name: row.full_name,
        amount: Math.abs(net),
      });
    }
  }

  creditors.sort((a, b) => b.amount - a.amount);
  debtors.sort((a, b) => b.amount - a.amount);

  const transfers = [];
  let i = 0;
  let j = 0;

  while (i < debtors.length && j < creditors.length) {
    const debtor = debtors[i];
    const creditor = creditors[j];
    const settled = Math.round(Math.min(debtor.amount, creditor.amount) * 100) / 100;

    if (settled > 0) {
      transfers.push({
        from_user_id: debtor.user_id,
        from_name: debtor.full_name,
        to_user_id: creditor.user_id,
        to_name: creditor.full_name,
        amount: settled,
      });
    }

    debtor.amount = Math.round((debtor.amount - settled) * 100) / 100;
    creditor.amount = Math.round((creditor.amount - settled) * 100) / 100;

    if (debtor.amount <= 0.009) i++;
    if (creditor.amount <= 0.009) j++;
  }

  return transfers;
}

module.exports = { simplifyDebts };
