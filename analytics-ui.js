'use strict';

(() => {
  const API_BASE = window.POS_API_BASE || 'https://ambassador-auto-care.onrender.com';

  const $ = id => document.getElementById(id);

  const money = value =>
    'KSh ' + Number(value || 0).toLocaleString('en-KE', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2
    });

  const escapeHTML = value =>
    String(value ?? '').replace(/[&<>"']/g, char => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    })[char]);

  function localDate() {
    const date = new Date();
    const offset = date.getTimezoneOffset();
    return new Date(date.getTime() - offset * 60000)
      .toISOString().slice(0, 10);
  }

  function showMessage(message, error = false) {
    const status = $('analyticsStatus');
    if (!status) return;

    status.textContent = message;
    status.style.color = error ? '#dc2626' : '';
  }

  function card(label, value, note = '') {
    return `
      <div class="card analytics-metric">
        <div class="statlabel">${escapeHTML(label)}</div>
        <div class="statvalue">${escapeHTML(value)}</div>
        <div class="statfoot">${escapeHTML(note)}</div>
      </div>
    `;
  }

  function renderTrend(rows) {
    const target = $('analyticsTrend');

    if (!rows || !rows.length) {
      target.innerHTML = '<div class="empty">No sales recorded in this period.</div>';
      return;
    }

    const values = rows.map(row => Number(row.revenue || 0));
    const max = Math.max(...values, 1);
    const width = 700;
    const height = 230;
    const left = 42;
    const right = 15;
    const top = 15;
    const bottom = 35;
    const chartWidth = width - left - right;
    const chartHeight = height - top - bottom;

    const points = values.map((value, index) => {
      const x = left + (
        values.length === 1
          ? chartWidth / 2
          : index * chartWidth / (values.length - 1)
      );

      const y = top + chartHeight - (value / max) * chartHeight;

      return `${x},${y}`;
    }).join(' ');

    const labels = rows.map((row, index) => {
      if (
        index !== 0 &&
        index !== rows.length - 1 &&
        index % Math.ceil(rows.length / 6) !== 0
      ) return '';

      const x = left + (
        values.length === 1
          ? chartWidth / 2
          : index * chartWidth / (values.length - 1)
      );

      return `
        <text x="${x}" y="${height - 8}"
          text-anchor="middle" font-size="11"
          fill="currentColor">
          ${escapeHTML(row.date.slice(5))}
        </text>
      `;
    }).join('');

    target.innerHTML = `
      <div class="analytics-chart-scroll">
        <svg viewBox="0 0 ${width} ${height}"
             role="img"
             aria-label="Daily sales revenue trend">
          <line x1="${left}" y1="${top}"
                x2="${left}" y2="${height - bottom}"
                stroke="currentColor" opacity=".15"/>
          <line x1="${left}" y1="${height - bottom}"
                x2="${width - right}" y2="${height - bottom}"
                stroke="currentColor" opacity=".15"/>
          <polyline points="${points}"
            fill="none" stroke="#16a34a"
            stroke-width="4"
            stroke-linecap="round"
            stroke-linejoin="round"/>
          ${values.map((value, index) => {
            const x = left + (
              values.length === 1
                ? chartWidth / 2
                : index * chartWidth / (values.length - 1)
            );

            const y = top + chartHeight - (value / max) * chartHeight;

            return `<circle cx="${x}" cy="${y}" r="4" fill="#16a34a">
              <title>${escapeHTML(rows[index].date)}: ${money(value)}</title>
            </circle>`;
          }).join('')}
          ${labels}
        </svg>
      </div>
      <div class="analytics-chart-legend">
        Total revenue: <b>${money(values.reduce((a, b) => a + b, 0))}</b>
      </div>
    `;
  }

  function renderBars(targetId, rows, labelKey, valueKey) {
    const target = $(targetId);

    if (!rows || !rows.length) {
      target.innerHTML = '<div class="empty">No records for this period.</div>';
      return;
    }

    const max = Math.max(
      ...rows.map(row => Number(row[valueKey] || 0)),
      1
    );

    target.innerHTML = rows.map(row => {
      const value = Number(row[valueKey] || 0);
      const percent = Math.max(0, Math.min(100, value / max * 100));

      return `
        <div class="analytics-bar-row">
          <div class="analytics-bar-label">
            <span>${escapeHTML(row[labelKey])}</span>
            <b>${money(value)}</b>
          </div>
          <div class="analytics-bar-track">
            <div class="analytics-bar-fill"
                 style="width:${percent}%"></div>
          </div>
        </div>
      `;
    }).join('');
  }

  function renderList(targetId, rows, nameKey, valueKey, suffix = '') {
    const target = $(targetId);

    if (!rows || !rows.length) {
      target.innerHTML = '<div class="empty">No records for this period.</div>';
      return;
    }

    target.innerHTML = rows.map(row => `
      <div class="productpick">
        <b>${escapeHTML(row[nameKey])}</b>
        <span>${escapeHTML(Number(row[valueKey] || 0).toLocaleString())} ${escapeHTML(suffix)}</span>
      </div>
    `).join('');
  }

  async function loadAnalyticsDashboard() {
    const auth = window.POS_AUTH;

    if (
      !auth?.authenticated ||
      !auth.token ||
      !auth.shopId ||
      !['owner', 'manager'].includes(
        String(auth.role || '').toLowerCase()
      )
    ) {
      showMessage('Analytics is available to the owner and manager only.', true);
      return;
    }

    const from = $('analyticsFrom')?.value;
    const to = $('analyticsTo')?.value;

    if (!from || !to || from > to) {
      showMessage('Choose a valid date range.', true);
      return;
    }

    showMessage('Loading live business figures...');

    const refresh = $('analyticsRefresh');
    if (refresh) refresh.disabled = true;

    try {
      const query = new URLSearchParams({ from, to });

      const response = await fetch(
        `${API_BASE}/api/shops/${encodeURIComponent(auth.shopId)}/analytics/summary?${query}`,
        {
          headers: {
            Authorization: `Bearer ${auth.token}`,
            Accept: 'application/json'
          }
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Could not load analytics.');
      }

      const sales = data.sales || {};
      const profit = data.profit || {};
      const inventory = data.inventory || {};
      const stockValue = data.stockValue || {};
      const credit = data.customerCredit || {};
      const suppliers = data.supplierBalances || {};

      $('analyticsCards').innerHTML = [
        card('Sales revenue', money(sales.revenue)),
        card('Money collected', money(sales.collected)),
        card('Known item costs', money(profit.knownCost)),
        card('Gross profit', money(profit.knownGrossProfit)),
        card(
          'Estimated net profit',
          profit.estimatedNetProfit === null
            ? 'Unavailable'
            : money(profit.estimatedNetProfit),
          profit.itemsWithoutCost
            ? `${profit.itemsWithoutCost} sold items have unknown costs`
            : 'After recorded active expenses'
        ),
        card('Expenses', money(profit.expenses)),
        card('Current stock value', money(stockValue.stock_cost_value)),
        card('Outstanding customer credit', money(credit.outstanding_credit)),
        card('Supplier balances due', money(suppliers.outstanding_balance))
      ].join('');

      $('analyticsSalesCount').textContent =
        Number(sales.sale_count || 0).toLocaleString();

      $('analyticsInventoryCount').textContent =
        Number(inventory.product_count || 0).toLocaleString();

      $('analyticsStockUnits').textContent =
        Number(inventory.units_in_stock || 0).toLocaleString();

      $('analyticsProfitNote').textContent = profit.note || '';

      renderTrend(data.dailyTrend);
      renderBars(
        'analyticsPayments',
        data.paymentBreakdown,
        'method',
        'collected'
      );

      renderBars(
        'analyticsExpenses',
        data.expenseBreakdown,
        'category',
        'amount'
      );

      renderList(
        'analyticsBestSellers',
        data.bestSellers,
        'name',
        'units_sold',
        'units sold'
      );

      renderList(
        'analyticsStaff',
        data.staff,
        'email',
        'revenue',
        'revenue'
      );

      showMessage(`Live database figures · ${from} to ${to}`);

    } catch (error) {
      showMessage(error.message, true);
    } finally {
      if (refresh) refresh.disabled = false;
    }
  }

  window.loadAnalyticsDashboard = loadAnalyticsDashboard;

  document.addEventListener('DOMContentLoaded', () => {
    if (!$('analyticsFrom')) return;

    $('analyticsFrom').value = localDate();
    $('analyticsTo').value = localDate();

    $('analyticsRefresh').addEventListener(
      'click',
      loadAnalyticsDashboard
    );
  });
})();
