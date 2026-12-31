'use strict';

(() => {
  const API = 'https://ambassador-auto-care.onrender.com';

  const $ = id => document.getElementById(id);

  const money = value =>
    'KSh ' + Number(value || 0).toLocaleString('en-KE', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });

  const escapeHTML = value =>
    String(value ?? '').replace(/[&<>"']/g, char => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[char]));

  function today() {
    const date = new Date();

    return [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0')
    ].join('-');
  }

    let transfers = [];
  let transferProducts = [];

  function getSession() {
    const auth = window.POS_AUTH;

    if (
      !auth?.authenticated ||
      !auth.token ||
      !auth.shopId
    ) {
      return null;
    }

    return auth;
  }
  function getProducts() {
    return transferProducts;
  }
  
  // --------------------------------------------------
  // PRODUCT DROPDOWN
  // --------------------------------------------------

  function productOptions() {
    const products = getProducts();

    if (!products.length) {
      return `
        <option value="">
          No products loaded yet
        </option>
      `;
    }

    return `
      <option value="">Choose product</option>
      ${products.map(product => `
        <option value="${escapeHTML(product.id)}">
          ${escapeHTML(product.name)}
          · ${escapeHTML(product.sku || 'No SKU')}
          · Stock ${Number(product.stock || 0)}
        </option>
      `).join('')}
    `;
  }

  function refreshProductOptions() {
    const options = productOptions();

    document.querySelectorAll('.tr-product').forEach(select => {
      const previousValue = select.value;

      select.innerHTML = options;

      const stillExists = [...select.options].some(
        option => option.value === previousValue
      );

      if (stillExists) {
        select.value = previousValue;
      }
    });
  }

  
  async function syncProductsAndRefresh() {
    const auth = getSession();

    if (!auth || !navigator.onLine) {
      refreshProductOptions();
      return false;
    }

    try {
      const response = await fetch(
        `${API}/api/shops/${auth.shopId}/products`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${auth.token}`,
            Accept: 'application/json'
          },
          cache: 'no-store'
        }
      );

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(
          data.error || 'Could not load transfer products.'
        );
      }

      if (!Array.isArray(data.products)) {
        throw new Error('Invalid product response from server.');
      }

      transferProducts = data.products.map(product => ({
        id: String(product.id),
        name: product.name,
        sku: product.sku || '',
        stock: Number(product.quantity || 0),
        cost: Number(product.cost_price || 0),
        price: Number(product.selling_price || 0)
      }));

      // Keep the main Products catalogue in sync with the same authoritative
      // cloud stock response after transfers, returns, and cancellations.
      // The transfer dropdown has its own data cache; refreshing only that
      // cache leaves the main catalogue showing the pre-transfer quantity.
      const mainCatalogueSynced =
        typeof window.loadCloudProducts === 'function'
          ? await window.loadCloudProducts(true)
          : false;

      refreshProductOptions();

      $('transferStatus').textContent =
        `${transferProducts.length} cloud products available for transfer.` +
        (mainCatalogueSynced
          ? ' Main Products catalogue refreshed.'
          : ' Main Products catalogue refresh failed; reload the Products page.');

      return true;

    } catch (error) {
      console.error('Transfer product loading failed:', error);

      $('transferStatus').textContent =
        error.message || 'Could not load transfer products.';

      refreshProductOptions();

      return false;
    }
  }
  // --------------------------------------------------
  // ADD PRODUCT ROW
  // --------------------------------------------------

  function addProductRow() {
    const container = $('transferItemRows');

    if (!container) return;

    const row = document.createElement('div');

    row.className = 'transfer-item-row';

    row.innerHTML = `
      <label class="transfer-product-field">
        Product
        <select class="field tr-product" required>
          ${productOptions()}
        </select>
      </label>

      <label>
        Quantity
        <input class="field tr-qty"
          type="number"
          min="1"
          step="1"
          value="1"
          required>
      </label>

      <label>
        Buying price / unit (KSh)
        <input class="field tr-cost"
          type="number"
          min="0"
          step="0.01"
          value="0"
          required>
      </label>

      <label>
        Selling price / unit (KSh)
        <input class="field tr-price"
          type="number"
          min="0.01"
          step="0.01"
          value="0.01"
          required>
      </label>

      <button class="mini tr-remove" type="button">
        Remove
      </button>
    `;

    container.appendChild(row);

    row.querySelector('.tr-product')
      .addEventListener('change', event => {
        const product = getProducts().find(
          item => String(item.id) === event.target.value
        );

        if (!product) return;

        row.querySelector('.tr-cost').value =
          Number(product.cost || 0).toFixed(2);

        row.querySelector('.tr-price').value =
          Number(product.price || 0).toFixed(2);

        updateTotals();
      });

    row.querySelectorAll('input').forEach(input => {
      input.addEventListener('input', updateTotals);
    });

    row.querySelector('.tr-remove')
      .addEventListener('click', () => {
        row.remove();
        updateTotals();
      });

    updateTotals();
  }

  // --------------------------------------------------
  // TOTALS
  // --------------------------------------------------

  function updateTotals() {
    let quantity = 0;
    let buyingValue = 0;

    document.querySelectorAll('.transfer-item-row')
      .forEach(row => {
        const qty = Number(
          row.querySelector('.tr-qty')?.value || 0
        );

        const cost = Number(
          row.querySelector('.tr-cost')?.value || 0
        );

        quantity += qty;
        buyingValue += qty * cost;
      });

    if ($('transferUnitCount')) {
      $('transferUnitCount').textContent = quantity;
    }

    if ($('transferBuyingTotal')) {
      $('transferBuyingTotal').textContent = money(buyingValue);
    }
  }

  // --------------------------------------------------
  // TRANSFER HISTORY
  // --------------------------------------------------


  function renderHistory() {
    const rows = $('transferRows');

    if (!rows) return;

    rows.innerHTML = transfers.map(transfer => {
      const items = transfer.items || [];
      const returns = transfer.returns || [];

      const details = items.map(item => {
        const quantity = Number(item.quantity || 0);
        const returned = Number(item.returnedQuantity || 0);
        const remaining = Math.max(0, quantity - returned);

        return `
          <div class="transfer-history-item">
            <b>${escapeHTML(item.productName)}</b>
            <span>
              Sent: ${quantity}
              · Returned: ${returned}
              · Remaining: ${remaining}
            </span>
            <small>
              ${money(item.unitCost)} buying per unit
            </small>
          </div>
        `;
      }).join('');

      const total = items.reduce((sum, item) => {
        return sum +
          Number(item.quantity || 0) *
          Number(item.unitCost || 0);
      }, 0);

      const canceled = Boolean(transfer.canceled_at);

      const returnHistory = returns.map(entry => `
        <div class="transfer-history-item">
          <b>Return · ${escapeHTML(
            String(entry.returnDate || '').slice(0, 10)
          )}</b>
          <span>
            Returned by: ${escapeHTML(entry.returnedBy)}
          </span>
          <span>
            ${escapeHTML(entry.reason)}
          </span>
          ${(entry.items || []).map(item => `
            <small>
              ${escapeHTML(item.productName)}:
              ${Number(item.quantity)} returned
            </small>
          `).join('')}
        </div>
      `).join('');

      const canReturn = !canceled && items.some(item =>
        Number(item.quantity || 0) >
        Number(item.returnedQuantity || 0)
      );

      return `
        <tr>
          <td>
            ${escapeHTML(
              String(transfer.transfer_date || '').slice(0, 10)
            )}
          </td>

          <td>${escapeHTML(transfer.transferred_by)}</td>

          <td>Balozi Auto Care</td>

          <td>
            <div class="transfer-history-items">
              ${details}
            </div>
          </td>

          <td>${money(total)}</td>

          <td>
            ${escapeHTML(transfer.notes || '—')}

            ${canceled ? `
              <p class="notice">CANCELLED · Stock restored</p>
              <small>
                Reason: ${escapeHTML(
                  transfer.cancellation_reason || '—'
                )}
              </small>
            ` : ''}

            ${returnHistory ? `
              <hr>
              <b>Return history</b>
              ${returnHistory}
            ` : ''}
          </td>

          <td>
            ${canceled
              ? '<span>Cancelled</span>'
              : `
                ${canReturn ? `
                  <button
                    class="btn secondary tr-return"
                    type="button"
                    data-transfer-id="${escapeHTML(transfer.id)}">
                    Record return
                  </button>
                ` : '<span>Fully returned</span>'}

                <button
                  class="btn danger tr-cancel"
                  type="button"
                  data-transfer-id="${escapeHTML(transfer.id)}">
                  Cancel transfer
                </button>
              `
            }
          </td>
        </tr>
      `;
    }).join('') ||
      '<tr><td colspan="7">No transfers recorded yet.</td></tr>';

    if ($('transferHistoryCount')) {
      $('transferHistoryCount').textContent =
        transfers.length + ' transfer(s)';
    }
  }

  // --------------------------------------------------
  // LOAD TRANSFER REGISTER
  // --------------------------------------------------

  async function loadTransfers() {
    const auth = getSession();

    if (!auth) {
      if ($('transferStatus')) {
        $('transferStatus').textContent =
          'Sign in to view the transfer register.';
      }
      return;
    }

    if (!navigator.onLine) {
      $('transferStatus').textContent =
        'Offline. Internet is required to load transfers.';
      return;
    }

    $('transferStatus').textContent =
      'Loading transfer register...';

    try {
      const response = await fetch(
        `${API}/api/shops/${auth.shopId}/transfers`,
        {
          headers: {
            Authorization: `Bearer ${auth.token}`,
            Accept: 'application/json'
          },
          cache: 'no-store'
        }
      );

      const data = await response.json().catch(() => ({}));

      if (!response.ok || !Array.isArray(data.transfers)) {
        throw new Error(
          data.error || 'Could not load transfers.'
        );
      }

      transfers = data.transfers;

      renderHistory();

      $('transferStatus').textContent =
        'Cloud transfer register loaded.';

    } catch (error) {
      $('transferStatus').textContent = error.message;
      console.error('Transfer history error:', error);
    }
  }
// --------------------------------------------------
// CANCEL TRANSFER
// --------------------------------------------------

async function recordTransferReturn(transferId) {
  const auth = getSession();

  if (!auth) {
    return window.toast?.('Please sign in first.');
  }

  const transfer = transfers.find(
    item => String(item.id) === String(transferId)
  );

  if (!transfer) {
    return window.toast?.('Transfer not found. Refresh the register.');
  }

  if (transfer.canceled_at) {
    return window.toast?.('Canceled transfers cannot receive returns.');
  }

  const returnedBy = window.prompt(
    'Who brought the products back from Balozi Auto Care?'
  );

  if (returnedBy === null) return;

  if (!returnedBy.trim()) {
    return window.toast?.('Enter the name of the person returning the items.');
  }

  const returnDate = window.prompt(
    'Return date (YYYY-MM-DD):',
    today()
  );

  if (returnDate === null) return;

  const reason = window.prompt(
    'Reason for returning the products:'
  );

  if (reason === null) return;

  if (!reason.trim()) {
    return window.toast?.('A return reason is required.');
  }

  const items = [];

  for (const item of transfer.items || []) {
    const original = Number(item.quantity || 0);
    const alreadyReturned = Number(item.returnedQuantity || 0);
    const remaining = Math.max(0, original - alreadyReturned);

    if (remaining <= 0) continue;

    const answer = window.prompt(
      `How many ${item.productName} are being returned?\n` +
      `Originally sent: ${original}\n` +
      `Already returned: ${alreadyReturned}\n` +
      `Still returnable: ${remaining}\n\n` +
      'Enter 0 if none.'
    );

    if (answer === null) return;

    if (!/^\d+$/.test(answer.trim())) {
      return window.toast?.('Enter a whole number.');
    }

    const quantity = Number(answer);

    if (quantity > remaining) {
      return window.toast?.(
        `Only ${remaining} ${item.productName} can be returned.`
      );
    }

    if (quantity > 0) {
      items.push({
        productId: item.productId,
        quantity
      });
    }
  }

  if (!items.length) {
    return window.toast?.('No return quantities were entered.');
  }

  if (!window.confirm(
    'Record this return and restore the returned quantities to Ambassadors stock?'
  )) {
    return;
  }

  try {
    const response = await fetch(
      `${API}/api/shops/${auth.shopId}/transfers/${encodeURIComponent(transferId)}/returns`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          returnedBy: returnedBy.trim(),
          returnDate,
          reason: reason.trim(),
          items
        })
      }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(
        data.error || 'Could not record the return.'
      );
    }

    window.toast?.(
      'Return recorded. Ambassadors stock has been restored.'
    );

    await loadTransfers();
    await syncProductsAndRefresh();

  } catch (error) {
    window.toast?.(error.message);
    console.error('Transfer return error:', error);
  }
}

async function cancelTransfer(transferId) {
  const auth = getSession();

  if (!auth) {
    return window.toast?.('Please sign in first.');
  }

  const reason = window.prompt(
    'Why are you canceling this transfer?'
  );

  if (reason === null) return;

  if (!reason.trim()) {
    return window.toast?.('A cancellation reason is required.');
  }

  if (!window.confirm(
    'Cancel this transfer and restore its quantities to source stock?'
  )) {
    return;
  }

  try {
    const response = await fetch(
      `${API}/api/shops/${auth.shopId}/transfers/${encodeURIComponent(transferId)}/cancel`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          reason: reason.trim()
        })
      }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(
        data.error || 'Transfer could not be canceled.'
      );
    }

    window.toast?.(
      'Transfer canceled. Source stock has been restored.'
    );

    await loadTransfers();
    await syncProductsAndRefresh();

  } catch (error) {
    window.toast?.(error.message);
    console.error('Transfer cancellation error:', error);
  }
}
  // --------------------------------------------------
  // RECORD TRANSFER
  // --------------------------------------------------

  async function saveTransfer(event) {
    event.preventDefault();

    const auth = getSession();

    if (!auth) {
      return window.toast?.('Please sign in first.');
    }

    if (!navigator.onLine) {
      return window.toast?.('Connect to the internet first.');
    }

    const products = getProducts();

    if (!products.length) {
      return window.toast?.(
        'Products have not loaded. Refresh the product list first.'
      );
    }

    const items = [];
    const seen = new Set();

    for (
      const row of document.querySelectorAll('.transfer-item-row')
    ) {
      const productId =
        row.querySelector('.tr-product').value;

      const product = products.find(
        item => String(item.id) === productId
      );

      const quantity =
        Number(row.querySelector('.tr-qty').value);

      const unitCost =
        Number(row.querySelector('.tr-cost').value);

      const unitSellingPrice =
        Number(row.querySelector('.tr-price').value);

      if (!product) {
        return window.toast?.(
          'Choose a product in every row.'
        );
      }

      if (seen.has(productId)) {
        return window.toast?.(
          'Each product should appear only once. Combine its quantity.'
        );
      }

      if (!Number.isSafeInteger(quantity) || quantity <= 0) {
        return window.toast?.(
          'Enter a valid whole-number quantity.'
        );
      }

      if (quantity > Number(product.stock || 0)) {
        return window.toast?.(
          `${product.name} has only ${product.stock} in stock.`
        );
      }

      if (
        !Number.isFinite(unitCost) ||
        unitCost < 0 ||
        Math.round(unitCost * 100) !== unitCost * 100
      ) {
        return window.toast?.('Check the buying price.');
      }

      if (
        !Number.isFinite(unitSellingPrice) ||
        unitSellingPrice <= 0 ||
        Math.round(unitSellingPrice * 100) !== unitSellingPrice * 100
      ) {
        return window.toast?.('Check the selling price.');
      }

      seen.add(productId);

      items.push({
        productId,
        quantity,
        unitCost,
        unitSellingPrice
      });
    }

    if (!items.length) {
      return window.toast?.('Add at least one product.');
    }

    const button = $('saveTransfer');

    button.disabled = true;
    button.textContent = 'Recording...';

    try {
      const response = await fetch(
        `${API}/api/shops/${auth.shopId}/transfers`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${auth.token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json'
          },
          body: JSON.stringify({
            requestId: crypto.randomUUID(),
            transferDate: $('transferDate').value,
            transferredBy: $('transferredBy').value.trim(),
            items,
            notes: $('transferNotes').value.trim()
          })
        }
      );

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(
          data.error || 'Transfer could not be recorded.'
        );
      }

      window.toast?.(
        'Transfer recorded. Source stock deducted.'
      );

      $('transferForm').reset();
      $('transferDate').value = today();
      $('transferItemRows').innerHTML = '';

      addProductRow();

      await loadTransfers();
      await syncProductsAndRefresh();

    } catch (error) {
      window.toast?.(error.message);
      console.error('Transfer save error:', error);

    } finally {
      button.disabled = false;
      button.textContent =
        'Record transfer & deduct stock';
    }
  }

  // --------------------------------------------------
  // INITIALIZE
  // --------------------------------------------------

  function init() {
    if (!$('transferForm')) return;

    $('transferDate').value = today();

    $('addTransferItem')
      .addEventListener('click', addProductRow);

    $('transferForm')
      .addEventListener('submit', saveTransfer);

    $('refreshTransfers')
      .addEventListener('click', loadTransfers);
    

    $('transferRows').addEventListener('click', event => {
      const returnButton = event.target.closest('.tr-return');

      if (returnButton) {
        recordTransferReturn(returnButton.dataset.transferId);
        return;
      }

      const cancelButton = event.target.closest('.tr-cancel');

      if (cancelButton) {
        cancelTransfer(cancelButton.dataset.transferId);
      }
    });
      
    // Refresh dropdown whenever cloud products finish loading.
    document.addEventListener(
      'pos:products-loaded',
      refreshProductOptions
    );

    // When a user signs in, load products before refreshing dropdown.
    document.addEventListener(
      'pos:authenticated',
      async () => {
        await syncProductsAndRefresh();
        await loadTransfers();
      }
    );

    // Also handle an already-authenticated session.
    if (getSession()) {
      syncProductsAndRefresh();
      loadTransfers();
    }

    // Refresh the register when the user opens its page.
    document.addEventListener('click', event => {
      if (event.target.closest('[data-page="transfers"]')) {
        loadTransfers();
        syncProductsAndRefresh();
      }
    });

    window.addEventListener('online', () => {
      if ($('page-transfers')?.classList.contains('active')) {
        syncProductsAndRefresh();
        loadTransfers();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
