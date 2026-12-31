
'use strict';

const LEGACY_KEY = 'ambassadors_auto_care_pos_v2';
let KEY = LEGACY_KEY;
const LEGACY_SHOP_ID = 'fe94ff4e-e3a8-4fb4-88a1-3a1fc0eef824';
const API_BASE = window.POS_API_BASE || 'https://ambassador-auto-care.onrender.com';

const seed = {
  products: [
    {id:'p1',name:'Engine Oil 5W-30',sku:'OIL-530',barcode:'',category:'Lubricants',cost:750,price:1200,stock:12,reorder:4,supplierLinks:[]},
    {id:'p2',name:'Brake Pads — Front',sku:'BRK-102',barcode:'',category:'Brakes',cost:2200,price:3500,stock:3,reorder:5,supplierLinks:[]},
    {id:'p3',name:'Car Battery 45Ah',sku:'BAT-045',barcode:'',category:'Batteries',cost:7200,price:9800,stock:8,reorder:2,supplierLinks:[]},
    {id:'p4',name:'Tyre 195/65 R15',sku:'TYR-195',barcode:'',category:'Tyres',cost:6500,price:8500,stock:14,reorder:4,supplierLinks:[]},
    {id:'p5',name:'Oil Filter',sku:'FLT-008',barcode:'',category:'Filters',cost:500,price:850,stock:26,reorder:6,supplierLinks:[]}
  ],
  suppliers: [
    {id:'s1',name:'Nakuru Auto Supplies',phone:'0712 000 000',email:'sales@example.com'}
  ],
  customers: [],
  sales: [],
  expenses: [],
  purchases: [],
  supplierPayments: [],
  creditPayments: [],
  cash: {open:false,opening:0,openedAt:null,movements:[]},
  settings: {
    shopName:'Ambassadors Auto Care',
    phone:'',
    address:'Nakuru, Kenya',
    receiptFooter:'Thank you for shopping with us.'
  }
};

function clone(x) {
  return JSON.parse(JSON.stringify(x));
}

function load() {
  const base = KEY === LEGACY_KEY ? seed : {
    ...seed,
    products: [], suppliers: [], customers: [], sales: [], expenses: [],
    purchases: [], supplierPayments: [], creditPayments: [],
    cash: {open:false,opening:0,openedAt:null,movements:[]},
    settings: {shopName:'Auto Care Shop',phone:'',address:'',receiptFooter:'Thank you for shopping with us.'}
  };

  try {
    const x = JSON.parse(localStorage.getItem(KEY));

    if (x && Array.isArray(x.products) && Array.isArray(x.sales)) {
      return {
        ...clone(base),
        ...x,
        customers: x.customers || [],
        purchases: x.purchases || [],
        supplierPayments: x.supplierPayments || [],
        creditPayments: x.creditPayments || [],
        expenses: x.expenses || [],
        cash: x.cash || clone(seed.cash),
        settings: {...seed.settings, ...(x.settings || {})}
      };
    }
  } catch (e) {}

  return clone(base);
}



const OFFLINE_DB_NAME = 'ambassadors_auto_care_queue_v1';
const OFFLINE_STORE_NAME = 'transactions';

let offlineQueueDatabase = null;

function openOfflineQueueDB() {
  if (offlineQueueDatabase) return Promise.resolve(offlineQueueDatabase);

  return new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error('This browser does not support offline storage.'));
      return;
    }

    const request = indexedDB.open(OFFLINE_DB_NAME, 1);

    request.onupgradeneeded = () => {
      const database = request.result;

      if (!database.objectStoreNames.contains(OFFLINE_STORE_NAME)) {
        database.createObjectStore(OFFLINE_STORE_NAME, {
          keyPath: 'requestId'
        });
      }
    };

    request.onsuccess = () => {
      offlineQueueDatabase = request.result;

      offlineQueueDatabase.onversionchange = () => {
        offlineQueueDatabase.close();
        offlineQueueDatabase = null;
      };

      resolve(offlineQueueDatabase);
    };

    request.onerror = () => reject(request.error);
  });
}

async function saveQueuedTransaction(record) {
  const database = await openOfflineQueueDB();

  return new Promise((resolve, reject) => {
    const transaction = database.transaction(
      OFFLINE_STORE_NAME,
      'readwrite'
    );

    transaction.objectStore(OFFLINE_STORE_NAME).put(record);

    transaction.oncomplete = () => resolve(record);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

async function getQueuedTransactions(shopId) {
  const database = await openOfflineQueueDB();

  return new Promise((resolve, reject) => {
    const transaction = database.transaction(
      OFFLINE_STORE_NAME,
      'readonly'
    );

    const request = transaction
      .objectStore(OFFLINE_STORE_NAME)
      .getAll();

    request.onsuccess = () => {
      resolve(
        request.result.filter(item => item.shopId === shopId)
      );
    };

    request.onerror = () => reject(request.error);
  });
}

async function updateQueuedTransaction(requestId, changes) {
  const database = await openOfflineQueueDB();

  return new Promise((resolve, reject) => {
    const transaction = database.transaction(
      OFFLINE_STORE_NAME,
      'readwrite'
    );

    const store = transaction.objectStore(OFFLINE_STORE_NAME);
    const request = store.get(requestId);

    request.onsuccess = () => {
      if (!request.result) {
        transaction.abort();
        return;
      }

      store.put({
        ...request.result,
        ...changes,
        requestId
      });
    };

    transaction.oncomplete = () => resolve(true);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

async function deleteQueuedTransaction(requestId) {
  const database = await openOfflineQueueDB();

  return new Promise((resolve, reject) => {
    const transaction = database.transaction(
      OFFLINE_STORE_NAME,
      'readwrite'
    );

    transaction.objectStore(OFFLINE_STORE_NAME).delete(requestId);

    transaction.oncomplete = () => resolve(true);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}


let saleQueueSyncRunning = false;

async function sendQueuedSale(record) {
  const auth = getAuth();

  if (!auth || auth.shopId !== record.shopId ||
      (record.businessId && auth.businessId !== record.businessId) ||
      !navigator.onLine) {
    return false;
  }

  try {
    const attempts = Number(record.attempts || 0) + 1;

    await updateQueuedTransaction(record.requestId, {
      status: 'syncing',
      attempts,
      lastAttemptAt: new Date().toISOString()
    });

    const response = await fetch(
      `${API_BASE}/api/shops/${record.shopId}/sales`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify(record.payload)
      }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok || !data.sale?.id) {
      const status =
        response.status === 401 || response.status === 403
          ? 'blocked'
          : response.status >= 400 && response.status < 500
            ? 'failed'
            : 'pending';

      await updateQueuedTransaction(record.requestId, {
        status,
        lastError: data.error || 'The server could not confirm this sale.'
      });

      return false;
    }

    await updateQueuedTransaction(record.requestId, {
      status: 'synced',
      serverSaleId: data.sale.id,
      syncedAt: new Date().toISOString(),
      lastError: null
    });

    return true;

  } catch (error) {
    try {
      await updateQueuedTransaction(record.requestId, {
        status: 'pending',
        lastError: error.message || 'Network connection failed.'
      });
    } catch (queueError) {
      console.error('Could not update queued sale:', queueError);
    }

    return false;
  }
}

async function syncPendingSales() {
  if (
    saleQueueSyncRunning ||
    !navigator.onLine ||
    !getAuth()
  ) {
    return;
  }

  saleQueueSyncRunning = true;

  try {
    const auth = getAuth();
    const records = await getQueuedTransactions(auth.shopId);

    const pendingSales = records
      .filter(record =>
        record.type === 'sale' &&
        (record.status === 'pending' || record.status === 'syncing')
      )
      .sort((a, b) =>
        new Date(a.createdAt) - new Date(b.createdAt)
      );

    for (const record of pendingSales) {
      if (!navigator.onLine) break;

      const currentAuth = getAuth();

      if (!currentAuth || currentAuth.shopId !== record.shopId ||
          (record.businessId && currentAuth.businessId !== record.businessId)) {
        break;
      }

      await sendQueuedSale(record);
    }

    await updateConnectionStatus();

  } catch (error) {
    console.error('Sale queue sync failed:', error);
  } finally {
    saleQueueSyncRunning = false;
  }
}



let db = load();

function activateShopDatabase() {
  const shopId = window.POS_AUTH?.shopId;
  if (!shopId) return;
  const nextKey = shopId === LEGACY_SHOP_ID ? LEGACY_KEY : LEGACY_KEY + '_shop_' + shopId;
  if (nextKey === KEY) return;
  KEY = nextKey;
  db = load();
  loadSettings();
  renderSaleCustomerOptions();
}

let cart = [];
let activeSaleRequestId = null;

// Keep a separate cart for each signed-in account.
const accountCarts = new Map();
let activeCartOwnerKey = null;

function getAccountCartKey(auth) {
  if (!auth) return null;

  const userId =
    auth.user?.id ||
    auth.user?.userId ||
    auth.user?.email;

  if (!userId) return null;

  return `${auth.shopId}:${String(userId).toLowerCase()}`;
}

function activateAccountCart() {
  const auth = getAuth();
  const nextKey = getAccountCartKey(auth);

  if (!nextKey || nextKey === activeCartOwnerKey) {
    return;
  }

  // Save the previous account's cart.
  if (activeCartOwnerKey) {
    accountCarts.set(
      activeCartOwnerKey,
      clone(cart)
    );
  }

  // Load only the new account's cart.
  activeCartOwnerKey = nextKey;

  cart = clone(
    accountCarts.get(nextKey) || []
  );

  // Never carry checkout details between accounts.
  activeSaleRequestId = null;

  selectedSaleCustomerId = '';
  selectedSaleCustomer = null;

  if ($('discount')) $('discount').value = '0';
  if ($('amountPaid')) $('amountPaid').value = '';
  if ($('saleCustomer')) $('saleCustomer').value = '';

  renderCart();
}

// Preserve the selected customer during cloud refreshes.
let selectedSaleCustomerId = '';
let selectedSaleCustomer = null;

const titles = {
  home:'Dashboard',
  products:'Products',
  sales:'Sales & Checkout',
  inventory:'Inventory',
  suppliers:'Suppliers',
  purchases:'Purchases',
  transfers:'Stock Transfers',
  customers:'Customers & Credit',
  expenses:'Expenses & Charges',
  cash:'Cash Register',
  reports:'Reports',
  staff:'Staff Management',
  settings:'Settings'
};

const $ = id => document.getElementById(id);

const money = n =>
  'KSh ' + Number(n || 0).toLocaleString('en-KE', {
    minimumFractionDigits:2,
    maximumFractionDigits:2
  });

const esc = s =>
  String(s ?? '').replace(/[&<>"']/g, c => ({
    '&':'&amp;',
    '<':'&lt;',
    '>':'&gt;',
    '"':'&quot;',
    "'":'&#39;'
  }[c]));

const uid = () =>
  'x' + Date.now().toString(36) + Math.random().toString(36).slice(2,8);

const toast = s => {
  const t = $('toast');
  if (!t) return;

  t.textContent = s;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2300);
};

function save() {
  localStorage.setItem(KEY, JSON.stringify(db));
  render();
}

function emptyRow(n, msg) {
  return `<tr><td colspan="${n}" class="empty">${esc(msg)}</td></tr>`;
}

// --------------------------------------------------
// CLOUD AUTHENTICATION
// --------------------------------------------------

function getAuth() {
  const auth = window.POS_AUTH;

  if (!auth?.authenticated || !auth.token || !auth.shopId) {
    return null;
  }

  return auth;
}

// Keep the staff menu in sync with the active branch's verified role.
// Run this before other authentication work so an unrelated startup error
// cannot leave an authorized Owner or Manager without the navigation item.
function updateStaffNavigation() {
  const role = String(getAuth()?.role || '').trim().toLowerCase();
  const canManageStaff = ['owner', 'manager'].includes(role);

  ['staffNavItem', 'staffMobileNavItem'].forEach(id => {
    const item = $(id);
    if (item) item.hidden = !canManageStaff;
  });

  return canManageStaff;
}

// --------------------------------------------------
// LOAD CLOUD PRODUCTS
// --------------------------------------------------

async function loadCloudProducts(silent = false) {
  const auth = getAuth();
  if (!auth) return false;

  try {
    const response = await fetch(
      `${API_BASE}/api/shops/${auth.shopId}/products`,
      {
        headers: {
          Authorization: `Bearer ${auth.token}`,
          Accept: 'application/json'
        },
        cache: 'no-store'
      }
    );

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || 'Could not load products.');
    }

    if (!Array.isArray(data.products)) {
      throw new Error('Invalid products response.');
    }

    const localProducts = db.products;

    const updatedProducts = data.products.map(product => {
      const existing = localProducts.find(
        item => item.sku === product.sku
      );

      return {
        ...existing,
        id: product.id,
        name: product.name,
        sku: product.sku,
        price: Number(product.selling_price),
        stock: Number(product.quantity),
        category: existing?.category || 'Other',
                cost: Number(product.cost_price) > 0
          ? Number(product.cost_price)
          : Number(existing?.cost || 0),
        reorder: existing?.reorder || 5,
        barcode: existing?.barcode || '',
        supplierLinks: existing?.supplierLinks || []
      };
    });

    const changed =
      JSON.stringify(db.products) !== JSON.stringify(updatedProducts);

    db.products = updatedProducts;
    document.dispatchEvent(
  new CustomEvent('pos:products-loaded')
);

    if (changed) save();

    if (!silent) toast('Cloud products loaded.');

    return true;

  } catch (error) {
    console.error('Cloud product loading failed:', error);

    if (!silent) {
      toast('Could not load cloud products.');
    }

    return false;
  }
}

async function loadCloudExpenses(silent = false) {
  const auth = getAuth();
  if (!auth) return false;

  try {
    const response = await fetch(
      `${API_BASE}/api/shops/${auth.shopId}/expenses`,
      {
        headers: {
          Authorization: `Bearer ${auth.token}`,
          Accept: 'application/json'
        }
      }
    );

    const data = await response.json();

    if (!response.ok || !Array.isArray(data.expenses)) {
      throw new Error(data.error || 'Could not load expenses.');
    }

    const localOnly = db.expenses.filter(
      x => x.localOnly === true || String(x.id || '').startsWith('x')
    );

    const cloudExpenses = data.expenses.map(x => ({
      id: x.id,
      type: x.type,
      category: x.category,
      description: x.description || '',
      amount: Number(x.amount),
      method: x.method,
      date: String(x.date).slice(0, 10),
      status: x.status,
      localOnly: false
    }));

    db.expenses = [...cloudExpenses, ...localOnly];
    save();

    return true;

  } catch (error) {
    console.error('Cloud expense loading failed:', error);

    if (!silent) toast('Could not load cloud expenses.');

    return false;
  }
}

// --------------------------------------------------
// MIGRATE OLD LOCAL EXPENSES
// --------------------------------------------------

async function migrateLocalExpenses() {
  const auth = getAuth();
  if (!auth || !navigator.onLine) return;

  const pending = db.expenses.filter(
    x => x.localOnly !== false &&
      String(x.id || '').startsWith('x')
  );

  for (const expense of pending) {
    try {
      // Save the request ID before sending so retries are safe.
      if (!expense.cloudRequestId) {
        expense.cloudRequestId = crypto.randomUUID();
        save();
      }

      const response = await fetch(
        `${API_BASE}/api/shops/${auth.shopId}/expenses`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${auth.token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            requestId: expense.cloudRequestId,
            type: expense.type,
            category: expense.category,
            description: expense.description || '',
            amount: Number(expense.amount),
            method: expense.method,
            date: expense.date
          })
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Expense migration failed.');
      }

      expense.id = data.expense.id;
      expense.localOnly = false;

      if (expense.status === 'voided') {
        const voidResponse = await fetch(
          `${API_BASE}/api/shops/${auth.shopId}/expenses/${expense.id}/void`,
          {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${auth.token}`,
              Accept: 'application/json'
            }
          }
        );

        if (!voidResponse.ok) {
          throw new Error('Expense migrated, but its void status needs syncing.');
        }
      }

      save();

    } catch (error) {
      console.error('Expense migration failed:', error);
      toast('Some old expenses still need syncing.');
      return;
    }
  }

  await loadCloudExpenses(true);
}

async function loadCloudSales(silent = false) {
  const auth = getAuth();
  if (!auth) return false;

  try {
    const response = await fetch(
      `${API_BASE}/api/shops/${auth.shopId}/sales`,
      {
        headers: {
          Authorization: `Bearer ${auth.token}`,
          Accept: 'application/json'
        }
      }
    );

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || 'Could not load sales.');
    }

    if (!Array.isArray(data.sales)) {
      throw new Error('Invalid sales response.');
    }

    const localOnlySales = db.sales
      .filter(s =>
        s.localOnly === true ||
        String(s.id || '').startsWith('x')
      )
      .map(s => ({
        ...s,
        localOnly: true
      }));

    const cloudSales = data.sales.map(s => ({
      id: s.id,
      receipt: s.receipt,
      date: s.created_at,
      customerId: s.customer_id || null,
      customerName: s.customer_name || 'Walk-in',
      payment: s.payment_method,
      subtotal: Number(s.subtotal),
      discount: Number(s.discount),
      total: Number(s.total),
      paid: Number(s.paid),
      balance: Number(s.balance),
      status: s.status,
      localOnly: false,
      items: (s.items || []).map(i => ({
  id: i.id,
  saleItemId: i.saleItemId,
  name: i.name,
  sku: i.sku,
  qty: Number(i.qty),
  price: Number(i.price),
  cost: Number(i.cost || 0)
      }))
}));

    const updatedSales = [...cloudSales, ...localOnlySales];

    const changed =
      JSON.stringify(db.sales) !== JSON.stringify(updatedSales);

    db.sales = updatedSales;

    if (changed) save();

    return true;

  } catch (error) {
    console.error('Cloud sales loading failed:', error);

    if (!silent) {
      toast('Could not load cloud sales.');
    }

    return false;
  }
}

async function loadCloudPurchases(silent = false) {
  const auth = getAuth();
  if (!auth) return false;

  try {
    const response = await fetch(
      `${API_BASE}/api/shops/${auth.shopId}/purchases`,
      {
        headers: {
          Authorization: `Bearer ${auth.token}`,
          Accept: 'application/json'
        }
      }
    );

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || 'Could not load purchases.');
    }

    if (!Array.isArray(data.purchases)) {
      throw new Error('Invalid purchases response.');
    }

    const localOnly = db.purchases
      .filter(p =>
        p.localOnly === true ||
        String(p.id || '').startsWith('x')
      )
      .map(p => ({ ...p, localOnly: true }));

    const cloudPurchases = data.purchases.map(p => ({
      id: p.id,
      supplierId: p.supplier_id,
      supplierName: p.supplier_name || '',
      invoice: p.invoice_number || '',
      date: p.purchase_date,
      items: (p.items || []).map(i => ({
        productId: i.productId,
        name: i.name,
        qty: Number(i.quantity),
        unitCost: Number(i.unitCost)
      })),
      total: Number(p.total),
      paid: Number(p.paid),
      balance: Number(p.balance),
      method: p.payment_method,
      localOnly: false
    }));

    db.purchases = [...cloudPurchases, ...localOnly];
    save();

    if (!silent) toast('Cloud purchases loaded.');

    return true;
  } catch (error) {
    console.error('Cloud purchase loading failed:', error);

    if (!silent) toast('Could not load cloud purchases.');

    return false;
  }      
}

async function loadCloudSupplierPayments(silent = false) {
  const auth = getAuth();
  if (!auth) return false;

  try {
    const response = await fetch(
      `${API_BASE}/api/shops/${auth.shopId}/supplier-payments`,
      {
        headers: {
          Authorization: `Bearer ${auth.token}`,
          Accept: 'application/json'
        }
      }
    );

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || 'Could not load supplier payments.');
    }

    if (!Array.isArray(data.payments)) {
      throw new Error('Invalid supplier payments response.');
    }

    const localOnly = db.supplierPayments
      .filter(p =>
        p.localOnly === true ||
        String(p.id || '').startsWith('x')
      )
      .map(p => ({ ...p, localOnly: true }));

    const cloudPayments = data.payments.map(p => ({
      id: p.id,
      supplierId: p.supplier_id,
      supplierName: p.supplier_name || '',
      amount: Number(p.amount),
      method: p.method,
      reference: p.reference || '',
      notes: p.notes || '',
      date: p.created_at,
      allocations: p.allocations || [],
      localOnly: false
    }));

    db.supplierPayments = [...cloudPayments, ...localOnly];
    save();

    if (!silent) toast('Cloud supplier payments loaded.');

    return true;
  } catch (error) {
    console.error('Cloud supplier payment loading failed:', error);

    if (!silent) toast('Could not load cloud supplier payments.');

    return false;
  }
}

async function loadCloudCustomerPayments(silent = false) {
  const auth = getAuth();
  if (!auth) return false;

  try {
    const response = await fetch(
      `${API_BASE}/api/shops/${auth.shopId}/customer-payments`,
      {
        headers: {
          Authorization: `Bearer ${auth.token}`,
          Accept: 'application/json'
        }
      }
    );

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || 'Could not load customer payments.');
    }

    if (!Array.isArray(data.payments)) {
      throw new Error('Invalid customer payments response.');
    }

    db.creditPayments = data.payments.map(p => ({
      id: p.id,
      customerId: p.customer_id,
      amount: Number(p.amount),
      method: p.method,
      reference: p.reference || '',
      notes: p.notes || '',
      date: p.created_at
    }));

    save();
    return true;

  } catch (error) {
    console.error('Cloud customer payments loading failed:', error);

    if (!silent) {
      toast('Could not load cloud customer payments.');
    }

    return false;
  }
}

let cloudSyncTimer = null;
let cloudSyncRunning = false;


function startCloudSync() {
  if (cloudSyncTimer) clearInterval(cloudSyncTimer);

  const runSync = async () => {
    if (
      !getAuth() ||
      !navigator.onLine ||
      document.hidden ||
      cloudSyncRunning
    ) return;

    cloudSyncRunning = true;

    try {
      // Send saved offline sales first.
      await syncPendingSales();

      // Migrate saved local expenses to the cloud.
await migrateLocalExpenses();
      // Then refresh shared cloud records.
      await Promise.all([
        loadCloudPurchases(true),
        loadCloudSupplierPayments(true),
        loadCloudProducts(true),
        loadCloudSales(true),
        loadCloudCustomerPayments(true),
        loadCloudParties(true),
        loadCloudExpenses(true)
      ]);

      if (document.querySelector('#page-sales')?.classList.contains('active')) {
        renderSaleProducts();
      }

    } catch (error) {
      console.error('Automatic cloud sync failed:', error);
    } finally {
      cloudSyncRunning = false;
    }
  };

  // Try immediately after login, then every five seconds.
  runSync();
  cloudSyncTimer = setInterval(runSync, 5000);
}

document.addEventListener('pos:logout', () => {
  if (activeCartOwnerKey) {
    accountCarts.set(
      activeCartOwnerKey,
      clone(cart)
    );
  }

  activeCartOwnerKey = null;
  cart = [];

  activeSaleRequestId = null;
  selectedSaleCustomerId = '';
  selectedSaleCustomer = null;

  if ($('discount')) $('discount').value = '0';
  if ($('amountPaid')) $('amountPaid').value = '';
  if ($('saleCustomer')) $('saleCustomer').value = '';

  renderCart();
});

document.addEventListener('pos:shop-changed', async () => {
  updateStaffNavigation();
  // A branch switch is a full workspace switch, not just a header update.
  // Load that branch's isolated local data before refreshing its cloud records.
  activateShopDatabase();
  activateAccountCart();
  applyBusinessAccountSettings();
  render();
  loadBusinessProfile();

  const auth = getAuth();
  if (auth && ['owner', 'manager'].includes(String(auth.role || '').toLowerCase())) {
    loadStaff().catch(error => {
      if ($('staffMessage')) $('staffMessage').textContent = error.message;
    });
  }

  updateConnectionStatus();
  await Promise.all([
    loadCloudPurchases(),
    loadCloudSupplierPayments(),
    loadCloudProducts(),
    loadCloudSales(),
    loadCloudParties(),
    loadCloudCustomerPayments(),
    loadCloudExpenses()
  ]);
  startCloudSync();
});

document.addEventListener('pos:authenticated', async () => {
  // Reveal/hide role-based navigation before running any other startup work.
  const canManageStaff = updateStaffNavigation();

  if (canManageStaff) {
    loadStaff().catch(error => {
      const message = $('staffMessage');
      if (message) message.textContent = error.message;
    });
  }

  activateShopDatabase();
  applyBusinessAccountSettings();
  loadBusinessProfile();
  activateAccountCart();
  render();
  updateConnectionStatus();

    await Promise.all([
    loadCloudPurchases(),
    loadCloudSupplierPayments(),
    loadCloudProducts(),
    loadCloudSales(),
    loadCloudParties(),
    loadCloudCustomerPayments(),
    loadCloudExpenses()
  ]);

  startCloudSync();
});



// --------------------------------------------------
// NAVIGATION
// --------------------------------------------------
// --------------------------------------------------
// STAFF MANAGEMENT
// --------------------------------------------------

const BUSINESS_FEATURE_PAGES = {
  suppliers: 'suppliers',
  purchases: 'purchases',
  transfers: 'transfers',
  customers: 'customers',
  expenses: 'expenses',
  cash: 'cash',
  reports: 'reports'
};

function isBusinessFeatureEnabled(feature) {
  const auth = getAuth();
  if (window.POS_BUSINESS_FEATURES && window.POS_BUSINESS_FEATURES_BUSINESS_ID === auth?.businessId) {
    return window.POS_BUSINESS_FEATURES[feature] !== false;
  }
  const business = auth?.businesses?.find(item => item.id === auth.businessId);
  return !business?.featureSettings || business.featureSettings[feature] !== false;
}

function applyBusinessAccountSettings(profile = null) {
  const auth = getAuth();
  if (!auth) return;
  const business = profile || auth.businesses?.find(item => item.id === auth.businessId) || null;
  const brand = business?.brand_settings || business?.brandSettings || {};
  const logoUrl = business?.logo_url || business?.logoUrl || '';
  const colour = /^#[0-9a-f]{6}$/i.test(brand.primaryColor || '') ? brand.primaryColor : '';
  const featureSettings = business?.feature_settings || business?.featureSettings || {};
  window.POS_BUSINESS_FEATURES = featureSettings;
  window.POS_BUSINESS_FEATURES_BUSINESS_ID = auth.businessId;
  window.POS_BUSINESS_BRAND = {
    name: business?.name || auth.businessName || 'Auto Care Business',
    logoUrl,
    primaryColor: colour,
    receiptFooter: typeof brand.receiptFooter === 'string' ? brand.receiptFooter : '',
    contactDetails: business?.contact_details || business?.contactDetails || {},
    locationDetails: business?.location_details || business?.locationDetails || {}
  };

  const activeColour = colour || '#16a34a';
  document.documentElement.style.setProperty('--g', activeColour);
  document.documentElement.style.setProperty('--gd', activeColour);
  document.documentElement.style.setProperty('--gs', `color-mix(in srgb, ${activeColour} 12%, white)`);

  const mark = document.querySelector('.brand .mark');
  if (mark) {
    mark.replaceChildren();
    if (logoUrl && /^https:\/\//i.test(logoUrl)) {
      const image = document.createElement('img');
      image.src = logoUrl;
      image.alt = '';
      image.style.cssText = 'width:100%;height:100%;object-fit:contain;border-radius:inherit';
      image.onerror = () => {
        mark.replaceChildren(document.createTextNode((business?.name || 'A').charAt(0).toUpperCase()));
        mark.style.background = 'var(--g)';
      };
      mark.appendChild(image);
      mark.style.background = 'transparent';
    } else {
      mark.textContent = (business?.name || 'A').charAt(0).toUpperCase();
      mark.style.background = 'var(--g)';
    }
  }

  Object.entries(BUSINESS_FEATURE_PAGES).forEach(([feature, page]) => {
    const enabled = featureSettings[feature] !== false;
    document.querySelectorAll(`[data-page="${page}"]`).forEach(item => { item.hidden = !enabled; });
    const pageElement = document.getElementById(`page-${page}`);
    if (pageElement) pageElement.hidden = !enabled;
  });

  const actionFeatures = {
    'add-supplier': 'suppliers',
    'add-purchase': 'purchases',
    'add-customer': 'customers',
    'add-expense': 'expenses'
  };
  document.querySelectorAll('[data-action]').forEach(item => {
    const feature = actionFeatures[item.dataset.action];
    if (feature) item.hidden = featureSettings[feature] === false;
  });
  document.querySelectorAll('[data-go]').forEach(item => {
    const feature = Object.keys(BUSINESS_FEATURE_PAGES).find(key => BUSINESS_FEATURE_PAGES[key] === item.dataset.go);
    if (feature) item.hidden = featureSettings[feature] === false;
  });
  const activePage = document.querySelector('.page.active');
  const activeName = activePage?.id?.replace('page-', '');
  if (activeName && BUSINESS_FEATURE_PAGES[activeName] && featureSettings[activeName] === false) {
    go('home');
  }
}

async function loadBusinessProfile() {
  const auth = getAuth();
  const card = $('businessProfileCard');
  if (!card) return;
  const canEdit = auth && auth.businessId && ['owner', 'manager'].includes(auth.role);
  card.hidden = !canEdit;
  if (!canEdit) return;
  const message = $('businessProfileMessage');
  message.textContent = 'Loading business profile...';
  try {
    const response = await fetch(`${API_BASE}/api/auth/businesses/${auth.businessId}/profile`, {
      headers: { Authorization: `Bearer ${auth.token}`, Accept: 'application/json' }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not load business profile.');
    const business = data.business || {};
    const contact = business.contact_details || {};
    const location = business.location_details || {};
    const brand = business.brand_settings || {};
    $('businessProfileName').value = business.name || '';
    $('businessProfileLogo').value = business.logo_url || '';
    $('businessProfilePhone').value = contact.phone || '';
    $('businessProfileEmail').value = contact.email || '';
    $('businessProfileLocation').value = location.address || location.city || '';
    $('businessProfileColour').value = /^#[0-9a-f]{6}$/i.test(brand.primaryColor || '') ? brand.primaryColor : '#16a34a';
    $('businessProfileReceipt').value = brand.receiptFooter || '';
    const features = business.feature_settings || {};
    document.querySelectorAll('[data-business-feature]').forEach(input => {
      const key = input.dataset.businessFeature;
      input.checked = features[key] !== false;
    });
    applyBusinessAccountSettings(business);
    const billingInfo = $('businessBillingInfo');
    if (billingInfo) {
      if (business.billing_exempt) {
        billingInfo.textContent = 'Access: permanently free (founding Ambassadors business account).';
      } else {
        const sessionBusiness = (auth.businesses || []).find(item => item.id === auth.businessId);
        const pricing = sessionBusiness?.branchPricing;
        const monthlyEstimate = Number.isFinite(Number(pricing?.estimatedMonthlyTotalKes))
          ? ` · estimated after-trial total: KSh ${Number(pricing.estimatedMonthlyTotalKes).toLocaleString()}/month for ${pricing.activeBranchCount} active branch(es)`
          : ' · KSh 50 per branch/month; branches after the third are KSh 40 each';
        const trialEnd = business.trial_ends_at
          ? ` · trial ends ${new Date(business.trial_ends_at).toLocaleDateString()}`
          : '';
        billingInfo.textContent = `Access: ${business.billing_status || 'trial'}${trialEnd}${monthlyEstimate}.`;
      }
    }
    message.textContent = `Business ID: ${business.id}. This ID stays the same if the business name changes.`;
    await loadBusinessBilling();
  } catch (error) {
    message.textContent = error.message || 'Could not load business profile.';
  }
}


async function loadBusinessBilling() {
  const auth = getAuth();
  const info = $('businessBillingInfo');
  const invoiceList = $('subscriptionInvoices');
  const createButton = $('createSubscriptionInvoice');
  if (!auth?.businessId || !info || !invoiceList) return;
  info.textContent = 'Loading subscription details...';
  if (createButton) createButton.hidden = auth.role !== 'owner';
  try {
    const response = await fetch(`${API_BASE}/api/auth/businesses/${encodeURIComponent(auth.businessId)}/billing`, {
      headers: { Authorization: `Bearer ${auth.token}`, Accept: 'application/json' }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not load subscription details.');
    const billing = data.billing || {};
    const pricing = billing.pricing || {};
    if (billing.exempt) {
      info.textContent = 'Subscription: permanently exempt. This founding business account has no monthly branch charge.';
      if (createButton) createButton.hidden = true;
    } else {
      const trial = billing.trialEndsAt ? ` · trial ends ${new Date(billing.trialEndsAt).toLocaleDateString()}` : '';
      const paid = billing.paidThroughAt ? ` · paid through ${new Date(billing.paidThroughAt).toLocaleDateString()}` : '';
      info.textContent = `Subscription: ${billing.status || 'trial'} · ${pricing.activeBranchCount || 0} active branch(es) · estimated KSh ${Number(pricing.estimatedMonthlyTotalKes || 0).toLocaleString('en-KE')}/month${trial}${paid}. Pricing: first 3 branches KSh 50 each; additional branches KSh 40 each.`;
    }
    invoiceList.replaceChildren();
    const invoices = Array.isArray(billing.invoices) ? billing.invoices : [];
    if (!invoices.length) {
      invoiceList.textContent = 'No subscription invoices yet.';
    } else {
      invoices.forEach(invoice => {
        const row = document.createElement('p');
        row.style.cssText = 'margin:7px 0;padding:7px 0;border-top:1px solid var(--line)';
        const amount = Number(invoice.amount_kes || 0).toLocaleString('en-KE');
        row.textContent = `${invoice.invoice_reference} · KSh ${amount} · ${invoice.status} · ${new Date(invoice.period_start).toLocaleDateString()}–${new Date(invoice.period_end).toLocaleDateString()}`;
        invoiceList.appendChild(row);
      });
    }
  } catch (error) {
    info.textContent = error.message || 'Could not load subscription details.';
    invoiceList.textContent = 'Invoice history is unavailable.';
  }
}

$('createSubscriptionInvoice')?.addEventListener('click', async () => {
  const auth = getAuth();
  const button = $('createSubscriptionInvoice');
  if (!auth?.businessId || auth.role !== 'owner') {
    toast('Only the business owner can create a subscription invoice.');
    return;
  }
  button.disabled = true;
  button.textContent = 'Creating invoice...';
  try {
    const response = await fetch(`${API_BASE}/api/auth/businesses/${encodeURIComponent(auth.businessId)}/billing/invoices`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${auth.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({})
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not create subscription invoice.');
    toast(data.paymentStatus || data.message || 'Subscription invoice created.');
    await loadBusinessBilling();
  } catch (error) {
    toast(error.message || 'Could not create subscription invoice.');
  } finally {
    button.disabled = false;
    button.textContent = 'Create subscription invoice';
  }
});

async function saveBusinessProfile() {
  const auth = getAuth();
  if (!auth?.businessId || !['owner', 'manager'].includes(auth.role)) {
    toast('Only a business owner or manager can edit this profile.');
    return;
  }
  const message = $('businessProfileMessage');
  message.textContent = 'Saving business profile...';
  const payload = {
    name: $('businessProfileName').value.trim(),
    logoUrl: $('businessProfileLogo').value.trim() || null,
    contactDetails: {
      phone: $('businessProfilePhone').value.trim(),
      email: $('businessProfileEmail').value.trim()
    },
    locationDetails: { address: $('businessProfileLocation').value.trim() },
    brandSettings: {
      primaryColor: $('businessProfileColour').value,
      receiptFooter: $('businessProfileReceipt').value.trim()
    },
    featureSettings: Object.fromEntries(
      Array.from(document.querySelectorAll('[data-business-feature]')).map(input =>
        [input.dataset.businessFeature, input.checked]
      )
    )
  };
  try {
    const response = await fetch(`${API_BASE}/api/auth/businesses/${auth.businessId}/profile`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${auth.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify(payload)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not save business profile.');
    message.textContent = 'Business profile saved. Branch names and branch records were not changed.';
    applyBusinessAccountSettings(data.business);
    document.dispatchEvent(new CustomEvent('pos:business-profile-updated', { detail: data.business }));
  } catch (error) {
    message.textContent = error.message || 'Could not save business profile.';
  }
}

$('saveBusinessProfile')?.addEventListener('click', saveBusinessProfile);

async function loadStaff() {
  const auth = getAuth();
  if (!auth || !['owner', 'manager'].includes(auth.role)) {
    throw new Error('You are not authorized to manage accounts.');
  }

  const message = $('staffMessage');
  const rows = $('staffRows');
  const ownerTools = $('staffOwnerTools');
  message.textContent = 'Loading branch accounts...';

  const businessShops = auth.role === 'owner'
    ? (auth.shops || []).filter(shop => shop.business_id === auth.businessId)
    : (auth.shops || []).filter(shop => shop.shop_id === auth.shopId);
  const branches = businessShops.length ? businessShops : [{
    shop_id: auth.shopId, shop_name: auth.shopName, business_id: auth.businessId
  }];

  const branchStaff = await Promise.all(branches.map(async shop => {
    const response = await fetch(`${API_BASE}/api/shops/${encodeURIComponent(shop.shop_id)}/staff`, {
      headers: { Authorization: `Bearer ${auth.token}`, Accept: 'application/json' }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Could not load ${shop.shop_name} accounts.`);
    return { shop, staff: data.staff || [] };
  }));

  const entries = branchStaff.flatMap(({ shop, staff }) => staff.map(user => ({
    ...user, branchId: shop.shop_id, branchName: shop.shop_name
  })));
  const uniqueEntries = entries.filter((item, index) =>
    entries.findIndex(other => other.id === item.id && other.branchId === item.branchId) === index
  );
  const assignmentsByUser = new Map();
  uniqueEntries.filter(item => item.role === 'staff').forEach(item => {
    if (!assignmentsByUser.has(item.id)) assignmentsByUser.set(item.id, new Set());
    assignmentsByUser.get(item.id).add(item.branchId);
  });

  if (ownerTools) ownerTools.hidden = auth.role !== 'owner';
  rows.innerHTML = uniqueEntries.map(user => {
    const status = String(user.approval_status || 'approved').toLowerCase();
    const statusLabel = status === 'pending' ? 'Awaiting owner approval'
      : status === 'rejected' ? 'Rejected' : 'Active';
    const actionParts = [];
    if (status === 'pending' && auth.role === 'owner' && user.role === 'staff') {
      actionParts.push(`<button class="mini" data-approve-staff="${esc(user.id)}" data-approve-shop="${esc(user.branchId)}">Approve</button>`);
    }
    if (auth.role === 'owner' && user.role === 'staff') {
      const existing = assignmentsByUser.get(user.id) || new Set();
      const destinations = branches.filter(shop =>
        shop.shop_id !== user.branchId && !existing.has(shop.shop_id)
      );
      if (destinations.length) {
        const options = destinations.map(shop =>
          `<option value="${esc(shop.shop_id)}">${esc(shop.shop_name)}</option>`
        ).join('');
        actionParts.push(`
          <select aria-label="Move ${esc(user.email)} to branch" data-move-destination="${esc(user.id)}" data-from-shop="${esc(user.branchId)}">
            <option value="">Move to branch…</option>${options}
          </select>
          <label class="muted" style="display:inline-flex;align-items:center;gap:4px">
            <input type="checkbox" data-keep-source="${esc(user.id)}" data-from-shop="${esc(user.branchId)}">
            Keep source access
          </label>
          <button class="mini" data-move-staff="${esc(user.id)}" data-from-shop="${esc(user.branchId)}">Move</button>
        `);
      }
    }
    const swapChoice = auth.role === 'owner' && user.role === 'staff'
      ? `<label><input type="checkbox" data-swap-staff data-user-id="${esc(user.id)}" data-shop-id="${esc(user.branchId)}" aria-label="Select ${esc(user.email)} for branch swap"></label>`
      : '';
    return `
      <tr>
        <td>${esc(user.branchName)}</td>
        <td>${esc(user.email)}</td>
        <td>${esc(String(user.role).toUpperCase())}</td>
        <td><span class="pill ${status === 'pending' ? 'low' : status === 'rejected' ? 'red' : ''}">${statusLabel}</span></td>
        <td>${swapChoice} ${actionParts.join(' ')}</td>
      </tr>
    `;
  }).join('') || emptyRow(5, 'No accounts found.');

  message.textContent = auth.role === 'owner'
    ? `${uniqueEntries.length} account assignment(s) across ${branches.length} active branch(es).`
    : `${uniqueEntries.length} account(s) in this branch.`;
  if (auth.role === 'owner') await loadStaffAssignmentHistory();
}

async function loadStaffAssignmentHistory() {
  const auth = getAuth();
  const panel = $('staffAssignmentHistoryPanel');
  const target = $('staffAssignmentHistory');
  if (!panel || !target || auth?.role !== 'owner' || !auth.businessId) return;
  panel.hidden = false;
  target.textContent = 'Loading assignment history...';
  try {
    const response = await fetch(
      `${API_BASE}/api/businesses/${encodeURIComponent(auth.businessId)}/staff/assignment-history`,
      { headers: { Authorization: `Bearer ${auth.token}`, Accept: 'application/json' } }
    );
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not load assignment history.');
    const history = data.history || [];
    target.innerHTML = history.length ? `
      <div class="tablewrap"><table>
        <thead><tr><th>STAFF</th><th>FROM</th><th>TO</th><th>APPROVAL</th><th>SOURCE ACCESS</th><th>WHEN</th></tr></thead>
        <tbody>${history.map(item => `
          <tr>
            <td>${esc(item.email)}</td>
            <td>${esc(item.from_branch)}</td>
            <td>${esc(item.to_branch)}</td>
            <td>${esc(item.previous_approval_status)}</td>
            <td>${item.keep_source_access ? 'Retained' : 'Revoked'}</td>
            <td>${esc(new Date(item.moved_at).toLocaleString())}</td>
          </tr>`).join('')}</tbody>
      </table></div>` : 'No staff branch changes recorded yet.';
  } catch (error) {
    target.textContent = error.message || 'Could not load assignment history.';
  }
}


async function submitStaffReassignment(assignments, confirmMessage) {
  const auth = getAuth();
  if (!auth || auth.role !== 'owner' || !auth.businessId) {
    throw new Error('Only the business owner can move or swap staff.');
  }
  if (!confirm(confirmMessage)) return;

  const response = await fetch(
    `${API_BASE}/api/businesses/${encodeURIComponent(auth.businessId)}/staff/reassign`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${auth.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({ assignments })
    }
  );
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Staff reassignment failed.');
  toast(data.message || 'Staff assignments updated.');
  await loadStaff();
}

async function approveStaffAccount(userId, shopId) {
  const auth = getAuth();
  if (!auth || auth.role !== 'owner') {
    toast('Only the business owner can approve staff access.');
    return;
  }
  const response = await fetch(
    `${API_BASE}/api/shops/${encodeURIComponent(shopId)}/staff/${encodeURIComponent(userId)}/approve`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${auth.token}`,
        Accept: 'application/json'
      }
    }
  );
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Staff approval failed.');
  toast('Staff access approved.');
  await loadStaff();
}

$('staffRows').addEventListener('click', async event => {
  const approve = event.target.closest('[data-approve-staff]');
  const move = event.target.closest('[data-move-staff]');
  if (approve) {
    approve.disabled = true;
    try {
      await approveStaffAccount(approve.dataset.approveStaff, approve.dataset.approveShop);
    } catch (error) {
      toast(error.message || 'Could not approve staff account.');
      approve.disabled = false;
    }
    return;
  }
  if (move) {
    const selector = $('staffRows').querySelector(
      `[data-move-destination="${CSS.escape(move.dataset.moveStaff)}"][data-from-shop="${CSS.escape(move.dataset.fromShop)}"]`
    );
    const destination = selector?.value;
    const keepSource = $('staffRows').querySelector(
      `[data-keep-source="${CSS.escape(move.dataset.moveStaff)}"][data-from-shop="${CSS.escape(move.dataset.fromShop)}"]`
    )?.checked || false;
    if (!destination) {
      toast('Choose a destination branch first.');
      return;
    }
    move.disabled = true;
    try {
      await submitStaffReassignment([{
        userId: move.dataset.moveStaff,
        fromShopId: move.dataset.fromShop,
        toShopId: destination,
        keepSourceAccess: keepSource
      }], keepSource
        ? 'Assign this staff member to the destination branch and retain their source-branch access?'
        : 'Move this staff member to the selected branch and revoke source-branch access?');
    } catch (error) {
      toast(error.message || 'Could not move staff member.');
      move.disabled = false;
    }
  }
});

$('swapStaffBtn')?.addEventListener('click', async () => {
  const selected = [...$('staffRows').querySelectorAll('[data-swap-staff]:checked')];
  if (selected.length !== 2) {
    toast('Select exactly two staff members to swap.');
    return;
  }
  const [first, second] = selected;
  if (first.dataset.userId === second.dataset.userId ||
      first.dataset.shopId === second.dataset.shopId) {
    toast('Choose two different staff members from two different branches.');
    return;
  }
  try {
    await submitStaffReassignment([
      { userId: first.dataset.userId, fromShopId: first.dataset.shopId, toShopId: second.dataset.shopId, keepSourceAccess: false },
      { userId: second.dataset.userId, fromShopId: second.dataset.shopId, toShopId: first.dataset.shopId, keepSourceAccess: false }
    ], 'Swap these two staff members between their branches? Both changes will happen together.');
  } catch (error) {
    toast(error.message || 'Could not swap staff assignments.');
  }
});

async function createStaffAccount() {
  const auth = getAuth();

  if (!auth || !['owner', 'manager'].includes(auth.role)) {
    toast('You are not authorized.');
    return;
  }

  const roleOptions = [
    {value: 'staff', label: 'Staff'},
    {value: 'manager', label: 'Manager'}
  ];

  openModal('Create shop account', [
    {
      name: 'email',
      label: 'Email address',
      type: 'email',
      required: true
    },
    {
      name: 'password',
      label: 'Temporary password (minimum 12 characters)',
      type: 'password',
      required: true
    },
    {
      name: 'role',
      label: 'Account role',
      type: 'select',
      options: roleOptions,
      value: 'staff',
      required: true
    }
  ], async d => {
    if (d.password.length < 12) {
      throw new Error('Password must contain at least 12 characters.');
    }

    const response = await fetch(
      `${API_BASE}/api/shops/${auth.shopId}/staff`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          email: d.email.trim(),
          password: d.password,
          role: d.role
        })
      }
    );

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || 'Account creation failed.');
    }

    toast(data.status === 'pending'
      ? 'Account created. Waiting for owner approval.'
      : 'Account created successfully.');
    await loadStaff();
  });
}

$('addStaffBtn').addEventListener('click', createStaffAccount);


function go(p) {
  const role = String(getAuth()?.role || '').toLowerCase();

  const feature = Object.keys(BUSINESS_FEATURE_PAGES).find(key => BUSINESS_FEATURE_PAGES[key] === p);
  if (feature && !isBusinessFeatureEnabled(feature)) {
    toast('This feature is currently disabled for this business.');
    return;
  }

  if (
    ['staff', 'reports'].includes(p) &&
    !['owner', 'manager'].includes(role)
  ) {
    toast('You are not authorized to access this section.');
    return;
  }

  if (p !== 'sales') stopCameraScanner();

  document.querySelectorAll('.page').forEach(x =>
    x.classList.toggle('active', x.id === 'page-' + p)
  );

  document.querySelectorAll('[data-page]').forEach(x =>
    x.classList.toggle('active', x.dataset.page === p)
  );

  $('crumb').textContent = titles[p] || p;

  window.scrollTo(0, 0);

  if (p === 'sales') renderSaleProducts();

  if (p === 'reports') {
    if (typeof window.loadAnalyticsDashboard === 'function') {
      window.loadAnalyticsDashboard();
    }
  }
}
document.querySelectorAll('[data-page]').forEach(b =>
  b.addEventListener('click', () => go(b.dataset.page))
);

document.querySelectorAll('[data-go]').forEach(b =>
  b.addEventListener('click', () => go(b.dataset.go))
);

document.addEventListener('click', e => {
  const b = e.target.closest('[data-action]');
  if (!b) return;

  const a = b.dataset.action;

  ({
    'add-product': () => productForm(),
    'add-supplier': () => supplierForm(),
    'add-expense': () => expenseForm(),
    'add-customer': () => customerForm(),
    'add-purchase': () => purchaseForm()
  }[a] || (() => {}))();
});

// --------------------------------------------------
// MODALS
// --------------------------------------------------
function closeModal() {
  $('modalBack').classList.remove('open');
}
$('modalClose').onclick = closeModal;
$('modalCancel').onclick = closeModal;

$('modalBack').onclick = e => {
  if (e.target === $('modalBack')) {
    closeModal();
  }
};
function openModal(title, fields, onSave) {
  $('modalTitle').textContent = title;

  $('modalFields').innerHTML = fields.map(f => {
    let control;

    if (f.type === 'select') {
      control = `
        <select name="${f.name}" ${f.required ? 'required' : ''}>
          ${(f.options || []).map(o => {
            const value = typeof o === 'object' ? o.value : o;
            const label = typeof o === 'object' ? o.label : o;

            return `
              <option
                value="${esc(value)}"
                ${String(value) === String(f.value ?? '') ? 'selected' : ''}
              >
                ${esc(label)}
              </option>
            `;
          }).join('')}
        </select>
      `;
    } else if (f.type === 'textarea') {
      control = `
        <textarea
          name="${f.name}"
          rows="3"
          placeholder="${esc(f.placeholder || '')}"
          ${f.required ? 'required' : ''}
        >${esc(f.value ?? '')}</textarea>
      `;
    } else {
      control = `
        <input
          name="${f.name}"
          type="${f.type || 'text'}"
          ${f.min !== undefined ? `min="${f.min}"` : ''}
          ${f.step ? `step="${f.step}"` : ''}
          value="${esc(f.value ?? '')}"
          placeholder="${esc(f.placeholder || '')}"
          ${f.required ? 'required' : ''}
        >
      `;
    }

    return `
      <label class="${f.wide ? 'wide' : ''}">
        ${esc(f.label)}
        ${control}
      </label>
    `;
  }).join('');

  $('modalBack').classList.add('open');

  $('modalForm').onsubmit = async e => {
    e.preventDefault();

    const form = e.target;
    const submit = form.querySelector('[type="submit"]');

    if (submit) submit.disabled = true;

    try {
      const d = Object.fromEntries(new FormData(form));
      const result = await onSave(d);

      if (result !== false) {
        closeModal();
      }
    } catch (err) {
      console.error(err);
      toast(err.message || 'Could not save.');
    } finally {
      if (submit) submit.disabled = false;
    }
  };
}

// --------------------------------------------------
// PRODUCTS
// --------------------------------------------------

async function productForm(id) {
  const p = db.products.find(x => x.id === id) || {};

  openModal(id ? 'Edit product' : 'Add product', [
    {name:'name',label:'Product name',value:p.name,required:true},
    {name:'sku',label:'SKU',value:p.sku},
    {name:'barcode',label:'Barcode (optional)',value:p.barcode},
    {name:'category',label:'Category',value:p.category || 'Other',required:true},
    {name:'cost',label:'Buying price (KSh)',type:'number',min:0,step:'.01',value:p.cost ?? 0,required:true},
    {name:'price',label:'Selling price (KSh)',type:'number',min:0,step:'.01',value:p.price ?? 0,required:true},
    {name:'stock',label:'Stock quantity',type:'number',min:0,step:'1',value:p.stock ?? 0,required:true},
    {name:'reorder',label:'Reorder level',type:'number',min:0,step:'1',value:p.reorder ?? 5,required:true}
  ], async d => {
    const auth = getAuth();
    if (!auth) throw new Error('Please sign in first.');

    const name = d.name.trim();
    const sku = d.sku.trim() || makeSku(name);
    const barcode = d.barcode.trim();
    const category = d.category.trim();
    const cost = Number(d.cost);
    const price = Number(d.price);
    const stock = Number(d.stock);
    const reorder = Number(d.reorder);

    if (!name || !sku || !Number.isFinite(price) || price <= 0) {
      throw new Error('Enter a valid name, SKU and selling price.');
    }

    if (
      !Number.isFinite(cost) || cost < 0 ||
      !Number.isFinite(reorder) || reorder < 0
    ) {
      throw new Error('Buying price and reorder level must be valid.');
    }

    if (!Number.isSafeInteger(stock) || stock < 0) {
      throw new Error('Stock must be a whole number.');
    }

    if (db.products.some(x =>
      (x.sku || '').toLowerCase() === sku.toLowerCase() && x.id !== id
    )) {
      throw new Error('SKU already exists.');
    }

    const url = `${API_BASE}/api/shops/${auth.shopId}/products`;
    const headers = {
      Authorization: `Bearer ${auth.token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    };

    let productId = id;

    if (id) {
      // Send ONLY fields that actually changed.
      const changes = {};

      if (name !== p.name) changes.name = name;
      if (sku !== p.sku) changes.sku = sku;
            if (price !== Number(p.price)) changes.sellingPrice = price;

      if (cost !== Number(p.cost) || cost > 0) {
        changes.costPrice = cost;
      }

      if (Object.keys(changes).length > 0) {
        const response = await fetch(`${url}/${id}`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify(changes)
        });

        const data = await response.json();
        if (!response.ok) {
          throw new Error(data.error || 'Product update failed.');
        }
      }

      // Stock is handled separately so changing other details
      // cannot accidentally overwrite inventory quantity.
      if (stock !== Number(p.stock)) {
        const stockResponse = await fetch(`${url}/${id}/stock-count`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            physicalQuantity: stock,
            reason: 'Physical count'
          })
        });

        const stockData = await stockResponse.json();

        if (!stockResponse.ok) {
          throw new Error(
            stockData.error ||
            'Product details were updated, but stock update failed. Refresh before retrying.'
          );
        }
      }

    } else {
      const response = await fetch(url, {
        method: 'POST',
        headers,
                body: JSON.stringify({
          name,
          sku,
          sellingPrice: price,
          costPrice: cost,
          quantity: stock
        })
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Product creation failed.');
      }

      productId = data.product.id;
    }

    // Preserve every existing field unless the user changed it.
    const local = {
      ...p,
      id: productId,
      name,
      sku,
      barcode,
      category,
      cost,
      price,
      stock,
      reorder,
      supplierLinks: p.supplierLinks || []
    };

    const index = db.products.findIndex(x => x.id === productId);

    if (index < 0) {
      db.products.push(local);
    } else {
      db.products[index] = local;
    }

    save();

    await loadCloudProducts(true);
    render();

    toast(id ? 'Product updated successfully.' : 'Product saved successfully.');
  });
}


function makeSku(name) {
  const prefix = name.toUpperCase()
    .replace(/[^A-Z0-9 ]/g, '')
    .split(/\s+/)
    .filter(Boolean)
    .map(w => w[0])
    .join('')
    .slice(0,3) || 'PRD';

  return prefix + '-' + Math.random().toString(36).slice(2,7).toUpperCase();
}
async function deleteProduct(id) {
  const p = db.products.find(x => x.id === id);
  if (!p) return;

  if (!confirm(`Remove "${p.name}" from the product catalogue?`)) return;

  // Older local-only products have non-UUID IDs.
  const isCloudId =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

  if (!isCloudId) {
    db.products = db.products.filter(x => x.id !== id);
    save();
    render();
    toast('Local product removed.');
    return;
  }

  try {
    const auth = getAuth();
    if (!auth) throw new Error('Please sign in first.');

    const response = await fetch(
      `${API_BASE}/api/shops/${auth.shopId}/products/${id}`,
      {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          Accept: 'application/json'
        }
      }
    );

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || 'Product deletion failed.');
    }

    db.products = db.products.filter(x => x.id !== id);
    save();

    await loadCloudProducts(true);
    render();
    toast('Product deleted from cloud.');
  } catch (error) {
    toast(error.message || 'Could not delete product.');
  }
}



// --------------------------------------------------
// PRODUCT SUPPLIERS
// --------------------------------------------------

function manageProductSuppliers(pid) {
  const p = db.products.find(x => x.id === pid);
  if (!p) return;

  const rows = (p.supplierLinks || []).map(l => {
    const s = db.suppliers.find(x => x.id === l.supplierId);

    return s ? `
      <tr>
        <td>${esc(s.name)}</td>
        <td>${money(l.price)}</td>
        <td>
          <select class="field" onchange="setSupplierPreference('${pid}','${s.id}',this.value)">
            <option value="preferred" ${l.status === 'preferred' ? 'selected' : ''}>Preferred</option>
            <option value="alternative" ${l.status === 'alternative' ? 'selected' : ''}>Alternative</option>
            <option value="rarely_used" ${l.status === 'rarely_used' ? 'selected' : ''}>Rarely used</option>
          </select>
        </td>
        <td><button type="button" class="mini danger" onclick="unlinkSupplier('${pid}','${s.id}')">Remove</button></td>
      </tr>
    ` : '';
  }).join('');

  const opts = db.suppliers.filter(s =>
    !(p.supplierLinks || []).some(l => l.supplierId === s.id)
  );

  $('modalTitle').textContent = 'Product suppliers — ' + p.name;

  $('modalFields').innerHTML = `
    <div class="wide">
      <p class="notice">A product can have several suppliers but only one preferred supplier.</p>
      <div class="tablewrap">
        <table>
          <thead><tr><th>SUPPLIER</th><th>BUYING PRICE</th><th>PREFERENCE</th><th></th></tr></thead>
          <tbody>${rows || emptyRow(4,'No supplier linked yet.')}</tbody>
        </table>
      </div>
    </div>
    <label>
      Supplier
      <select class="field" id="linkSupplier">
        ${opts.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}
      </select>
    </label>
    <label>Buying price<input class="field" id="linkPrice" type="number" min="0" step=".01"></label>
    <label>
      Preference
      <select class="field" id="linkStatus">
        <option value="alternative">Alternative</option>
        <option value="preferred">Preferred</option>
        <option value="rarely_used">Rarely used</option>
      </select>
    </label>
    <p class="notice wide">${opts.length ? 'Add a supplier link below.' : 'All suppliers already linked.'}</p>
  `;

  $('modalBack').classList.add('open');

  $('modalForm').onsubmit = e => {
    e.preventDefault();

    const sid = $('linkSupplier')?.value;
    const price = Number($('linkPrice')?.value);
    const status = $('linkStatus')?.value;

    if (!sid || !Number.isFinite(price) || price < 0) {
      toast('Choose a supplier and enter a valid price.');
      return;
    }

    if (status === 'preferred') {
      p.supplierLinks.forEach(x => x.status = 'alternative');
    }

    p.supplierLinks.push({supplierId:sid,price,status});

    save();
    manageProductSuppliers(pid);
  };
}

function setSupplierPreference(pid,sid,status) {
  const p = db.products.find(x => x.id === pid);
  if (!p) return;

  if (status === 'preferred') {
    p.supplierLinks.forEach(l => l.status = 'alternative');
  }

  const l = p.supplierLinks.find(x => x.supplierId === sid);

  if (l) l.status = status;

  save();
  manageProductSuppliers(pid);
}

function unlinkSupplier(pid,sid) {
  const p = db.products.find(x => x.id === pid);
  if (!p) return;

  p.supplierLinks = p.supplierLinks.filter(l => l.supplierId !== sid);

  save();
  manageProductSuppliers(pid);
}
// --------------------------------------------------
// CLOUD CUSTOMERS AND SUPPLIERS
// --------------------------------------------------

async function cloudRequest(path, options = {}) {
  const auth = getAuth();

  if (!auth) {
    throw new Error('Please sign in first.');
  }

  const response = await fetch(
    `${API_BASE}/api/shops/${auth.shopId}/${path}`,
    {
      ...options,
      headers: {
        Authorization: `Bearer ${auth.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(options.headers || {})
      }
    }
  );

  const data = await response.json();

  if (!response.ok) {
    throw new Error(data.error || 'Cloud request failed.');
  }

  return data;
}

async function loadCloudParties(silent = false) {
  if (!getAuth()) return false;

  try {
    const [customerData, supplierData] = await Promise.all([
      cloudRequest('customers'),
      cloudRequest('suppliers')
    ]);


    
const selectedCustomerId =
  selectedSaleCustomerId || $('saleCustomer')?.value || '';

const selectedCustomer =
  selectedSaleCustomer ||
  db.customers.find(
    c => String(c.id) === String(selectedCustomerId)
  ) ||
  null;
const localCustomers = db.customers.filter(
  c => c.localOnly === true || String(c.id).startsWith('x')
);

const localSuppliers = db.suppliers.filter(
  s => s.localOnly === true || String(s.id).startsWith('x')
);
    const cloudCustomers = (customerData.customers || []).map(c => ({
      id: c.id,
      name: c.name,
      phone: c.phone || '',
      email: c.email || '',
      address: c.address || '',
      notes: c.notes || '',
      localOnly: false
    }));
    if (
  selectedCustomer &&
  !cloudCustomers.some(
    c => String(c.id) === String(selectedCustomerId)
  )
) {
  cloudCustomers.push(selectedCustomer);
    }
  const cloudSuppliers = (supplierData.suppliers || []).map(s => ({
      id: s.id,
      
      name: s.name,
      phone: s.phone || '',
      email: s.email || '',
      address: s.address || '',
      notes: s.notes || '',
      localOnly: false
    }));

    db.customers = [...cloudCustomers, ...localCustomers];
    renderSaleCustomerOptions();
    db.suppliers = [...cloudSuppliers, ...localSuppliers];
    
    save();
    return true;

  } catch (error) {
    console.error('Cloud parties loading failed:', error);

    if (!silent) {
      toast('Could not load shared customers and suppliers.');
    }

    return false;
  }
}
// ADD SUPPLIER
function supplierForm() {
  openModal('Add supplier', [
    {name:'name',label:'Supplier / business name',required:true},
    {name:'phone',label:'Phone number'},
    {name:'email',label:'Email'},
    {name:'address',label:'Address'}
  ], async d => {
    const name = d.name.trim();

    if (!name) {
      toast('Supplier name is required.');
      return false;
    }

    try {
      const result = await cloudRequest('suppliers', {
        method: 'POST',
        body: JSON.stringify({
          name,
          phone: d.phone,
          email: d.email,
          address: d.address
        })
      });

      const s = result.supplier;

      db.suppliers.push({
        id: s.id,
        name: s.name,
        phone: s.phone || '',
        email: s.email || '',
        address: s.address || '',
        notes: s.notes || '',
        localOnly: false
      });

      save();
      toast('Supplier saved to shared cloud.');

    } catch (error) {
      console.error(error);
      toast(error.message || 'Could not save supplier.');
      return false;
    }
  });
}

// DELETE SUPPLIER
async function deleteSupplier(id) {
  const supplier = db.suppliers.find(s => s.id === id);

  if (!supplier) return;

  if (!confirm('Delete this supplier from the shared shop records?')) {
    return;
  }

  try {
    await cloudRequest(`suppliers/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    });

    db.suppliers = db.suppliers.filter(s => s.id !== id);

    db.products.forEach(p => {
      p.supplierLinks = (p.supplierLinks || [])
        .filter(l => l.supplierId !== id);
    });

    save();
    toast('Supplier deleted from shared records.');

  } catch (error) {
    console.error(error);
    toast(error.message || 'Could not delete supplier.');
  }
}

// ADD CUSTOMER
function customerForm() {
  openModal('Add customer', [
    {name:'name',label:'Full name',required:true},
    {name:'phone',label:'Phone number',required:true},
    {name:'email',label:'Email'},
    {name:'notes',label:'Notes',type:'textarea',wide:true}
  ], async d => {
    const name = d.name.trim();
    const phone = d.phone.trim();

    if (!name || !phone) {
      toast('Customer name and phone are required.');
      return false;
    }

    try {
      const result = await cloudRequest('customers', {
        method: 'POST',
        body: JSON.stringify({
          name,
          phone,
          email: d.email,
          notes: d.notes
        })
      });

      const c = result.customer;

      db.customers.push({
        id: c.id,
        name: c.name,
        phone: c.phone || '',
        email: c.email || '',
        address: c.address || '',
        notes: c.notes || '',
        localOnly: false
        
      });
      renderSaleCustomerOptions();
      save();
      toast('Customer saved to shared cloud.');

    } catch (error) {
      console.error(error);
      toast(error.message || 'Could not save customer.');
      return false;
    }
  });
}

// CUSTOMER BALANCE

    
function customerBalance(id) {
  return db.sales
    .filter(s => s.customerId === id && !s.localOnly)
    .reduce(
      (total, sale) => total + Number(sale.balance || 0),
      0
    );
}

async function payCustomer(id) {
  const auth = getAuth();

  if (!auth) {
    return toast("Please log in first.");
  }

  if (!navigator.onLine) {
    return toast(
      "Internet connection required to record customer payments."
    );
  }

  if (
    typeof crypto === "undefined" ||
    typeof crypto.randomUUID !== "function"
  ) {
    return toast(
      "This browser cannot create a secure payment ID."
    );
  }

  // Refresh shared balances before opening the payment form.
  const salesLoaded = await loadCloudSales(true);

  if (!salesLoaded) {
    return toast(
      "Could not refresh customer balances. Try again."
    );
  }

  const customer = db.customers.find(c => c.id === id);

  if (!customer) {
    return toast("Customer not found.");
  }

  const due = customerBalance(id);

  if (due <= 0) {
    return toast("No outstanding customer balance.");
  }

  const requestId = crypto.randomUUID();

  openModal("Receive payment — " + customer.name, [
    {
      name: "amount",
      label: "Payment amount (KSh)",
      type: "number",
      min: 0.01,
      max: due,
      step: "0.01",
      required: true
    },
    {
      name: "method",
      label: "Payment method",
      type: "select",
      options: ["Cash", "M-Pesa", "Bank", "Card", "Other"],
      value: "Cash"
    },
    {
      name: "reference",
      label: "Reference"
    },
    {
      name: "notes",
      label: "Notes",
      type: "textarea"
    }
  ], async d => {
    const amount = Number(d.amount);

    if (
      !Number.isFinite(amount) ||
      amount <= 0 ||
      amount > due ||
      Math.round(amount * 100) !== amount * 100
    ) {
      toast(
        "Enter a valid amount not exceeding the outstanding balance."
      );
      return false;
    }

    const payload = {
      customerId: id,
      requestId,
      amount,
      method: d.method,
      reference: d.reference || "",
      notes: d.notes || ""
    };

    // The same requestId remains in this modal if the request
    // fails and the user retries without closing the modal.
    const response = await fetch(
      `${API_BASE}/api/shops/${auth.shopId}/customer-payments`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${auth.token}`,
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify(payload)
      }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(
        data.error || "Customer payment failed."
      );
    }

    const [salesRefreshed, paymentsRefreshed] =
      await Promise.all([
        loadCloudSales(true),
        loadCloudCustomerPayments(true)
      ]);

    render();

    if (!salesRefreshed || !paymentsRefreshed) {
      toast(
        "Payment recorded, but some information could not refresh."
      );
    } else {
      toast(
        data.alreadyProcessed
          ? "Payment was already recorded. No duplicate was created."
          : "Customer payment recorded successfully."
      );
    }
  });
}


// --------------------------------------------------
// SUPPLIER PAYMENTS
// --------------------------------------------------

function supplierBalance(id) {
  return db.purchases
    .filter(p => p.supplierId === id)
    .reduce((a,p) => a + p.balance, 0);
}


function paySupplier(id) {
  const s = db.suppliers.find(x => x.id === id);
  const due = supplierBalance(id);
  const auth = getAuth();

  if (!s || due <= 0) {
    return toast('No outstanding supplier balance.');
  }

  if (!auth || !navigator.onLine) {
    return toast('Connect to the internet to record this payment.');
  }

  if (!crypto.randomUUID) {
    return toast('This browser cannot create a secure payment ID.');
  }

  const requestId = crypto.randomUUID();

  openModal('Pay supplier — ' + s.name, [
    {
      name:'amount',
      label:'Payment amount (KSh)',
      type:'number',
      min:.01,
      step:'.01',
      required:true
    },
    {
      name:'method',
      label:'Payment method',
      type:'select',
      options:['Cash','M-Pesa','Bank','Card','Other']
    },
    {name:'reference',label:'Reference'},
    {name:'notes',label:'Notes'}
  ], async d => {
    const amount = Number(d.amount);

    if (
      !Number.isFinite(amount) ||
      amount <= 0 ||
      amount > due ||
      Math.round(amount * 100) !== amount * 100
    ) {
      toast('Enter a valid payment not exceeding the balance.');
      return false;
    }

    const response = await fetch(
      `${API_BASE}/api/shops/${auth.shopId}/supplier-payments`,
      {
        method:'POST',
        headers:{
          Authorization:`Bearer ${auth.token}`,
          'Content-Type':'application/json',
          Accept:'application/json'
        },
        body:JSON.stringify({
          requestId,
          supplierId:id,
          amount,
          method:d.method,
          reference:d.reference || '',
          notes:d.notes || ''
        })
      }
    );

    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || 'Could not record supplier payment.');
    }

    await Promise.all([
      loadCloudPurchases(true),
      loadCloudSupplierPayments(true)
    ]);

    toast('Supplier payment recorded in the cloud.');
  });
}


// --------------------------------------------------
// EXPENSES
// --------------------------------------------------

    
async function expenseForm() {
  openModal('Record expense or charge', [
    {name:'type',label:'Entry type',type:'select',options:['Expense','Charge']},
    {name:'category',label:'Category',type:'select',options:['WiFi','Airtime','Rent','E-Bill','Parcel','Bike','Stock purchase','Transport','Utilities','Repairs','Wages','Other']},
    {name:'description',label:'Description',wide:true},
    {name:'amount',label:'Amount (KSh)',type:'number',min:.01,step:'.01',required:true},
    {name:'method',label:'Payment method',type:'select',options:['Cash','M-Pesa','Bank','Card','Other']},
    {name:'date',label:'Date',type:'date',value:new Date().toISOString().slice(0,10)}
  ], async d => {
    const auth = getAuth();
    const amount = Number(d.amount);

    if (!auth) {
      toast('Log in before recording an expense.');
      return false;
    }

    if (!Number.isFinite(amount) || amount <= 0) {
      toast('Enter a positive amount.');
      return false;
    }

    if (!crypto.randomUUID) {
      toast('This browser cannot create secure request IDs.');
      return false;
    }

    const expense = {
      id: uid(),
      cloudRequestId: crypto.randomUUID(),
      type: d.type,
      category: d.category,
      description: d.description || '',
      amount,
      method: d.method,
      date: d.date,
      status: 'active',
      localOnly: true
    };

    // Save locally first so the record survives connection loss.
    db.expenses.unshift(expense);
    save();

    if (navigator.onLine) {
      await migrateLocalExpenses();
    }

    if (expense.localOnly) {
      toast('Expense saved on this device. Cloud sync is pending.');
    } else {
      toast('Expense saved and synced to the cloud.');
    }
  });
}

async function deleteExpense(id) {
  const auth = getAuth();

  if (!auth) {
    toast('Log in before voiding an expense.');
    return;
  }

  if (!confirm('Void this expense? It will remain in the records as voided.')) {
    return;
  }

  const response = await fetch(
    `${API_BASE}/api/shops/${auth.shopId}/expenses/${id}/void`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${auth.token}`,
        Accept: 'application/json'
      }
    }
  );

  const data = await response.json();

  if (!response.ok) {
    throw new Error(data.error || 'Could not void expense.');
  }

  await loadCloudExpenses(true);
  toast('Expense voided.');
}

// --------------------------------------------------
// PURCHASES
// --------------------------------------------------



function purchaseForm() {
  if (!db.suppliers.length) {
    toast('Add a supplier first.');
    return;
  }

  if (!db.products.length) {
    toast('Add a product first.');
    return;
  }

  const auth = getAuth();

  if (!auth || !navigator.onLine) {
    toast('Connect to the internet to record a cloud purchase.');
    return;
  }

  if (!crypto.randomUUID) {
    toast('This browser cannot create a secure purchase ID.');
    return;
  }

  const requestId = crypto.randomUUID();

  const supplierOpts = db.suppliers
    .filter(s => !s.localOnly)
    .map(s => ({
      value:s.id,
      label:s.name
    }));

  const productOpts = db.products
    .filter(p => !p.localOnly)
    .map(p => ({
      value:p.id,
      label:p.name + ' (' + p.sku + ')'
    }));

  if (!supplierOpts.length || !productOpts.length) {
    toast('Cloud suppliers and products must be loaded first.');
    return;
  }

  openModal('Record supplier purchase', [
    {
      name:'supplierId',
      label:'Supplier',
      type:'select',
      options:supplierOpts,
      required:true
    },
    {name:'invoice',label:'Supplier invoice number'},
    {
      name:'productId',
      label:'Product received',
      type:'select',
      options:productOpts,
      required:true
    },
    {
      name:'qty',
      label:'Quantity received',
      type:'number',
      min:.001,
      step:'.001',
      required:true
    },
    {
      name:'unitCost',
      label:'Buying price per unit',
      type:'number',
      min:0,
      step:'.01',
      required:true
    },
    {
      name:'paidNow',
      label:'Amount paid now',
      type:'number',
      min:0,
      step:'.01',
      value:0,
      required:true
    },
    {
      name:'method',
      label:'Payment method',
      type:'select',
      options:['Cash','M-Pesa','Bank','Card','Other']
    },
    {
      name:'date',
      label:'Purchase date',
      type:'date',
      value:new Date().toISOString().slice(0,10)
    }
  ], async d => {
    const p = db.products.find(x => x.id === d.productId);
    const supplier = db.suppliers.find(x => x.id === d.supplierId);

    const qty = Number(d.qty);
    const cost = Number(d.unitCost);
    const paid = Number(d.paidNow);
    const total = Math.round(qty * cost * 100) / 100;

    if (
      !p ||
      !supplier ||
      qty <= 0 ||
      cost < 0 ||
      paid < 0 ||
      paid > total ||
      ![qty,cost,paid].every(Number.isFinite) ||
      Math.round(qty * 1000) !== qty * 1000 ||
      Math.round(cost * 100) !== cost * 100 ||
      Math.round(paid * 100) !== paid * 100 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(d.date || '')
    ) {
      toast('Check supplier, product, date, quantity and payment.');
      return false;
    }

    const response = await fetch(
      `${API_BASE}/api/shops/${auth.shopId}/purchases`,
      {
        method:'POST',
        headers:{
          Authorization:`Bearer ${auth.token}`,
          'Content-Type':'application/json',
          Accept:'application/json'
        },
        body:JSON.stringify({
          requestId,
          supplierId:d.supplierId,
          invoiceNumber:d.invoice || '',
          productId:d.productId,
          quantity:qty,
          unitCost:cost,
          paid,
          paymentMethod:d.method,
          purchaseDate:d.date,
          notes:''
        })
      }
    );

    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || 'Could not record purchase.');
    }

    p.cost = cost;

    p.supplierLinks = p.supplierLinks || [];

    const link = p.supplierLinks.find(
      item => item.supplierId === supplier.id
    );

    if (link) {
      link.price = cost;
    } else {
      p.supplierLinks.push({
        supplierId:supplier.id,
        price:cost,
        status:p.supplierLinks.some(
          item => item.status === 'preferred'
        ) ? 'alternative' : 'preferred'
      });
    }

    save();

    await Promise.all([
      loadCloudProducts(true),
      loadCloudPurchases(true),
      loadCloudSupplierPayments(true)
    ]);

    toast('Purchase recorded in the cloud.');
  });
}

// --------------------------------------------------
// CAMERA BARCODE SCANNER
// --------------------------------------------------

let cameraStream = null;
let cameraTimer = null;
let cameraDetector = null;
let cameraBusy = false;

async function startCameraScanner() {
  const panel = $('cameraPanel');
  const video = $('cameraVideo');
  const status = $('cameraStatus');

  panel.style.display = 'block';

  if (!navigator.mediaDevices?.getUserMedia) {
    status.textContent = 'Camera access is unavailable in this browser or page context. Use the barcode / SKU field instead.';
    return;
  }

  if (!('BarcodeDetector' in window)) {
    status.textContent = 'This browser does not provide the built-in barcode scanner. Try a current Chrome browser on HTTPS, or enter the barcode manually.';
    return;
  }

  try {
    const supported = await BarcodeDetector.getSupportedFormats();

    const wanted = [
      'code_128','ean_13','ean_8','upc_a','upc_e',
      'qr_code','code_39','itf','codabar'
    ];

    const formats = wanted.filter(x => supported.includes(x));

    cameraDetector = new BarcodeDetector({
      formats:formats.length ? formats : undefined
    });

    cameraStream = await navigator.mediaDevices.getUserMedia({
      audio:false,
      video:{
        facingMode:{ideal:'environment'},
        width:{ideal:1280},
        height:{ideal:720}
      }
    });

    video.srcObject = cameraStream;
    await video.play();

    status.textContent = 'Camera active. Point it at a product barcode; scanning will add a match to your cart.';

    scanCameraFrame();

  } catch (err) {
    stopCameraScanner();

    status.textContent =
      err?.name === 'NotAllowedError'
        ? 'Camera permission was denied. Allow camera access in browser settings, or enter the barcode manually.'
        : err?.name === 'NotFoundError'
          ? 'No camera was found on this device. Use manual barcode entry.'
          : 'Could not start the camera. Check browser permissions and use HTTPS or localhost.';
  }
}

async function scanCameraFrame() {
  if (!cameraStream || !cameraDetector || cameraBusy) return;

  const video = $('cameraVideo');

  if (video.readyState >= 2) {
    cameraBusy = true;

    try {
      const codes = await cameraDetector.detect(video);

      if (codes.length) {
        const code = String(codes[0].rawValue || '').trim();

        if (code) {
          handleScannedCode(code);
          return;
        }
      }
    } catch (e) {}

    cameraBusy = false;
  }

  cameraTimer = requestAnimationFrame(scanCameraFrame);
}

function handleScannedCode(code) {
  stopCameraScanner();

  const p = db.products.find(x =>
    (x.barcode || '').trim().toLowerCase() === code.toLowerCase() ||
    (x.sku || '').trim().toLowerCase() === code.toLowerCase()
  );

  if (p) {
    addToCart(p.id);
    $('saleSearch').value = '';
    renderSaleProducts();
    toast('Scanned ' + p.name + ' and added to cart.');
  } else {
    $('saleSearch').value = code;
    renderSaleProducts();
    toast('Barcode not found. Add/assign it to a product first.');
  }
}

function stopCameraScanner() {
  if (cameraTimer) cancelAnimationFrame(cameraTimer);

  cameraTimer = null;
  cameraBusy = false;

  if (cameraStream) {
    cameraStream.getTracks().forEach(t => t.stop());
    cameraStream = null;
  }

  const video = $('cameraVideo');

  if (video) {
    video.pause();
    video.srcObject = null;
  }
}

$('openCamera').onclick = startCameraScanner;

$('closeCamera').onclick = () => {
  stopCameraScanner();
  $('cameraPanel').style.display = 'none';
};

window.addEventListener('pagehide', stopCameraScanner);

// --------------------------------------------------
// CLOUD CHECKOUT
// --------------------------------------------------
async function completeSale() {
  if (!cart.length) {
    return toast('Add products to the cart first.');
  }

  const auth = getAuth();

  if (!auth) {
    return toast('Please log in before recording a sale.');
  }

  if (!crypto.randomUUID) {
    return toast('This browser cannot create a secure sale ID.');
  }

  
const subtotal = cart.reduce((sum, item) => {
  const product = db.products.find(p => p.id === item.id);
  const price = item.actualPrice ?? Number(product?.price || 0);

  return sum + price * item.qty;
}, 0);
  const discount = Math.max(0, Number($('discount').value) || 0);
  const total = +(subtotal - discount).toFixed(2);

  const raw = $('amountPaid').value;
  const paid = raw === '' ? total : Number(raw);

  const customerId = $('saleCustomer').value || null;
  const customer = db.customers.find(c => c.id === customerId);

  if (discount > subtotal) {
    return toast('Discount cannot exceed subtotal.');
  }

  if (
    !Number.isFinite(paid) ||
    paid < 0 ||
    paid > total ||
    Math.round(paid * 100) !== paid * 100
  ) {
    return toast('Enter a valid payment amount.');
  }

  if (paid < total && !customerId) {
    return toast('Select a customer before recording a credit sale.');
  }

  for (const item of cart) {
    const product = db.products.find(p => p.id === item.id);

    if (!product || product.stock < item.qty) {
      return toast('Stock changed; review your cart.');
    }
  }

  const requestId = crypto.randomUUID();

  const receipt =
    'AA-' +
    Date.now().toString() +
    '-' +
    Math.random().toString(36).slice(2, 6).toUpperCase();

  const payload = {
    requestId,
    receipt,
    customerId,
    customerName: customer?.name || 'Walk-in',
    paymentMethod: paid === 0 ? 'Credit' : $('paymentMethod').value,
    discount,
    paid,
    
items: cart.map(item => ({
  productId: item.id,
  qty: item.qty,
  ...(item.actualPrice !== undefined
    ? { actualPrice: item.actualPrice }
    : {})
}))
};
  const record = {
    requestId,
    shopId: auth.shopId,
    businessId: auth.businessId || null,
    type: 'sale',
    payload,
    status: 'pending',
    attempts: 0,
    createdAt: new Date().toISOString(),
    lastError: null
  };

  const button = $('completeSale');
  button.disabled = true;

  try {
    // Save the complete transaction before attempting cloud delivery.
    await saveQueuedTransaction(record);

    // The saved transaction can now survive a page reload.
    cart = [];
    activeSaleRequestId = null;

    $('discount').value = 0;
    $('amountPaid').value = '';
    $('saleCustomer').value = '';
selectedSaleCustomerId = '';
selectedSaleCustomer = null;
    renderCart();

    if (!navigator.onLine) {
      toast('Sale saved on this device. Waiting for internet sync.');
      return;
    }

    const synced = await sendQueuedSale(record);

    if (synced) {
      await Promise.all([
        loadCloudProducts(true),
        loadCloudSales(true)
      ]);

      toast('Sale saved to the cloud!');
      return;
    }

    toast('Sale saved locally. Cloud sync is still pending.');

  } catch (error) {
    console.error('Sale queue error:', error);
    toast('Sale was not queued. Your cart has been kept.');
  } finally {
    button.disabled = false;
  }
}

// --------------------------------------------------
// SALE RETURNS
// --------------------------------------------------

async function deleteSale(id) {
  const auth = getAuth();

  if (!auth || !["owner", "manager"].includes(
    String(auth.role || "").toLowerCase()
  )) {
    return toast("Only the owner or manager can delete sales.");
  }

  if (!navigator.onLine) {
    return toast("Connect to the internet before deleting a sale.");
  }

  const sale = db.sales.find(
    item => item.id === id && item.localOnly !== true
  );

  if (!sale) {
    return toast("Cloud sale not found.");
  }

  const confirmed = confirm(
    `DELETE INCORRECT SALE?\n\n` +
    `Receipt: ${sale.receipt}\n` +
    `Total: ${money(sale.total)}\n` +
    `Recorded paid: ${money(sale.paid)}\n` +
    `Balance: ${money(sale.balance)}\n\n` +
    `This permanently deletes this sale and its recorded amounts. ` +
    `The stock deducted by this sale will be restored.\n\n` +
    `This cannot be undone. Continue?`
  );

  if (!confirmed) return;

  try {
    const result = await cloudRequest(
      `sales/${encodeURIComponent(id)}`,
      {
        method: "DELETE"
      }
    );

    await Promise.all([
      loadCloudSales(true),
      loadCloudProducts(true)
    ]);

    render();

    toast(result.message || "Sale deleted successfully.");

  } catch (error) {
    console.error("Sale deletion failed:", error);
    toast(error.message || "Could not delete sale.");
  }
}


async function returnSale(id) {
  const auth = getAuth();

  if (!auth || !["owner", "manager"].includes(
    String(auth.role || "").toLowerCase()
  )) {
    return toast("Only the owner or manager can process returns.");
  }

  if (!navigator.onLine) {
    return toast("Connect to the internet before processing a return.");
  }

  const sale = db.sales.find(
    item => item.id === id && item.localOnly !== true
  );

  if (!sale) {
    return toast("Cloud sale not found.");
  }

  if (!Array.isArray(sale.items) || !sale.items.length) {
    return toast("This sale has no item details.");
  }

  const selectedItems = [];
  const alreadySelected = new Set();

  const itemOptions = sale.items.map((item, index) => ({
    value: String(index + 1),
    label: `${index + 1}. ${item.name} — sold: ${item.qty}`
  }));

  // Select multiple products for this single return.
  while (true) {
    const availableItems = sale.items
      .map((item, index) => ({
        item,
        index
      }))
      .filter(({item}) =>
        !alreadySelected.has(String(item.saleItemId))
      );

    if (!availableItems.length) {
      break;
    }

    const optionsText = availableItems.map(({item, index}) =>
      `${index + 1}. ${item.name} — sold: ${item.qty}`
    ).join("\n");

    const choice = prompt(
      "SELECT PRODUCT TO RETURN\n\n" +
      optionsText +
      "\n\nEnter the product number.\n" +
      "Enter 0 when you have finished selecting products."
    );

    if (choice === null) return;

    const choiceNumber = Number(choice);

    if (choiceNumber === 0) {
      if (!selectedItems.length) {
        return toast("Select at least one product.");
      }
      break;
    }

    if (
      !Number.isInteger(choiceNumber) ||
      choiceNumber < 1 ||
      choiceNumber > sale.items.length
    ) {
      toast("Invalid product number.");
      continue;
    }

    const item = sale.items[choiceNumber - 1];
    const itemId = String(item.saleItemId);

    if (alreadySelected.has(itemId)) {
      toast("That product has already been selected.");
      continue;
    }

    const quantityInput = prompt(
      `Quantity being returned for ${item.name}:\n` +
      `Originally sold: ${item.qty}`
    );

    if (quantityInput === null) return;

    const quantity = Number(quantityInput);

    if (
      !Number.isFinite(quantity) ||
      quantity <= 0 ||
      quantity > Number(item.qty)
    ) {
      toast("Enter a valid return quantity.");
      continue;
    }

    const conditionInput = prompt(
      `CONDITION OF ${item.name}\n\n` +
      "1. Resalable — restore stock\n" +
      "2. Damaged — do not restore stock\n" +
      "3. Non-resalable — do not restore stock"
    );

    if (conditionInput === null) return;

    const conditions = {
      "1": "resalable",
      "2": "damaged",
      "3": "non_resalable"
    };

    const condition = conditions[conditionInput.trim()];

    if (!condition) {
      toast("Invalid condition selection.");
      continue;
    }

    selectedItems.push({
      saleItemId: item.saleItemId,
      quantity,
      condition,
      productName: item.name
    });

    alreadySelected.add(itemId);

    if (availableItems.length === 1) {
      break;
    }

    const addAnother = confirm(
      `${item.name} added.\n\nAdd another product to this return?`
    );

    if (!addAnother) break;
  }

  if (!selectedItems.length) {
    return toast("No products selected for return.");
  }

  const refundMethodInput = prompt(
    "REFUND METHOD\n\n" +
    "1. Cash\n" +
    "2. M-Pesa\n" +
    "3. Card\n" +
    "4. Bank\n" +
    "5. Other"
  );

  if (refundMethodInput === null) return;

  const refundMethods = {
    "1": "cash",
    "2": "mpesa",
    "3": "card",
    "4": "bank",
    "5": "other"
  };

  const refundMethod = refundMethods[refundMethodInput.trim()];

  if (!refundMethod) {
    return toast("Invalid refund method.");
  }

  const reason = prompt(
    "Reason for returning these products:"
  );

  if (reason === null) return;

  if (!reason.trim()) {
    return toast("A return reason is required.");
  }

  const summary = selectedItems.map(item =>
    `${item.productName} × ${item.quantity} — ${item.condition}`
  ).join("\n");

  const confirmation = confirm(
    "CONFIRM SALE RETURN\n\n" +
    `Receipt: ${sale.receipt}\n\n` +
    "Products:\n" +
    summary +
    "\n\nRefund method: " + refundMethod.toUpperCase() +
    "\nReason: " + reason.trim() +
    "\n\nProcess all selected products together?"
  );

  if (!confirmation) return;

  try {
    const result = await cloudRequest(
      `sales/${encodeURIComponent(id)}/returns`,
      {
        method: "POST",
        body: JSON.stringify({
          requestId: crypto.randomUUID(),
          reason: reason.trim(),
          refundMethod,
          items: selectedItems.map(item => ({
            saleItemId: item.saleItemId,
            quantity: item.quantity,
            condition: item.condition
          }))
        })
      }
    );

    await Promise.all([
      loadCloudSales(true),
      loadCloudProducts(true)
    ]);

    render();

    toast(
      `Return processed successfully. Receipt: ${
        result.return?.receipt || "Created"
      }`
    );

  } catch (error) {
    console.error("Sale return failed:", error);
    toast(error.message || "Could not process sale return.");
  }
}

async function viewReturnHistory(id) {
  if (!getAuth()) {
    return toast("Please sign in first.");
  }

  if (!navigator.onLine) {
    return toast("Connect to the internet to view return history.");
  }

  try {
    const data = await cloudRequest(
      `sales/${encodeURIComponent(id)}/returns`
    );

    if (!Array.isArray(data.returns) || !data.returns.length) {
      return alert("No returns have been recorded for this sale.");
    }

    const history = data.returns.map(item => {
      const products = (item.items || []).map(product =>
        `  ${product.productName} × ${product.quantity} (${product.condition})`
      ).join("\n");

      return [
        `Receipt: ${item.receipt}`,
        `Date: ${new Date(item.created_at).toLocaleString()}`,
        `Reason: ${item.reason}`,
        `Refund method: ${item.refund_method}`,
        `Refund amount: ${money(item.refund_amount)}`,
        `Outstanding balance reduction: ${money(item.credit_reduction)}`,
        "Items:",
        products
      ].join("\n");
    }).join("\n\n--------------------\n\n");

    alert(history);

  } catch (error) {
    console.error("Return history error:", error);
    toast(error.message || "Could not load return history.");
  }
}

async function editSale(id) {
  const auth = getAuth();

  if (!auth || !["owner", "manager"].includes(
    String(auth.role || "").toLowerCase()
  )) {
    return toast("Only the owner or manager can edit sales.");
  }

  if (!navigator.onLine) {
    return toast("Connect to the internet before editing a sale.");
  }

  const sale = db.sales.find(
    item => item.id === id && item.localOnly !== true
  );

  if (!sale) {
    return toast("Cloud sale not found.");
  }

  const productsLoaded = await loadCloudProducts(true);

  if (!productsLoaded || !db.products.length) {
    return toast("Could not load cloud inventory.");
  }

  if (!Array.isArray(sale.items) || !sale.items.length) {
    return toast("This sale has no editable item details.");
  }

  const cancel = value => value === null;

  // CUSTOMER
  const customerOptions = [
    "0. Walk-in customer",
    ...db.customers.map(
      (customer, index) => `${index + 1}. ${customer.name}`
    )
  ].join("\n");

  const currentCustomerIndex = sale.customerId
    ? db.customers.findIndex(c => c.id === sale.customerId) + 1
    : 0;

  const customerInput = prompt(
    `Choose customer:\n${customerOptions}`,
    String(Math.max(0, currentCustomerIndex))
  );

  if (cancel(customerInput)) return;

  const customerIndex = Number(customerInput);

  if (
    !Number.isInteger(customerIndex) ||
    customerIndex < 0 ||
    customerIndex > db.customers.length
  ) {
    return toast("Invalid customer selection.");
  }

  const customerId = customerIndex === 0
    ? null
    : db.customers[customerIndex - 1].id;

  // RECEIPT
  const receipt = prompt(
    "Receipt / invoice number:",
    sale.receipt
  );

  if (cancel(receipt)) return;

  if (!receipt.trim()) {
    return toast("Receipt number cannot be empty.");
  }

  // PAYMENT METHOD
  const paymentMethods = ["Cash", "M-Pesa", "Card", "Bank", "Other"];

  const methodInput = prompt(
    `Payment method:\n${paymentMethods.map(
      (method, index) => `${index + 1}. ${method}`
    ).join("\n")}`,
    String(Math.max(1, paymentMethods.indexOf(sale.payment) + 1))
  );

  if (cancel(methodInput)) return;

  const methodIndex = Number(methodInput);

  if (
    !Number.isInteger(methodIndex) ||
    methodIndex < 1 ||
    methodIndex > paymentMethods.length
  ) {
    return toast("Invalid payment method.");
  }

  const paymentMethod = paymentMethods[methodIndex - 1];


  // REPLACEMENT PRODUCT
  const availableProducts = [...db.products];

  // Include products recorded on this sale if missing from inventory list.
  sale.items.forEach(item => {
    const existing = availableProducts.some(
      product => product.id === item.id
    );

    if (!existing && item.id) {
      availableProducts.push({
        id: item.id,
        name: item.name || "Unknown product",
        sku: item.sku || "",
        price: Number(item.price || 0),
        cost: Number(item.cost || 0),
        stock: 0
      });
    }
  });

    // PAGINATED PRODUCT SELECTION
  const pageSize = 12;
  let productPage = 0;
  let productIndex = 0;

  while (true) {
    const start = productPage * pageSize;
    const pageProducts = availableProducts.slice(
      start,
      start + pageSize
    );

    const totalPages = Math.ceil(
      availableProducts.length / pageSize
    );

    const productOptions = pageProducts
      .map((product, index) =>
        `${start + index + 1}. ${product.name} (${product.sku || "No SKU"})`
      )
      .join("\n");

    const input = prompt(
      `SELECT REPLACEMENT PRODUCT\n` +
      `Page ${productPage + 1} of ${totalPages}\n\n` +
      productOptions +
      `\n\nEnter product number.\nN = Next page\nP = Previous page\n0 = Cancel`
    );

    if (input === null) return;

    const choice = input.trim().toLowerCase();

    if (choice === "n") {
      if (productPage < totalPages - 1) productPage++;
      continue;
    }

    if (choice === "p") {
      if (productPage > 0) productPage--;
      continue;
    }

    if (choice === "0") return;

    const number = Number(choice);

    if (
      !Number.isInteger(number) ||
      number < start + 1 ||
      number > start + pageProducts.length
    ) {
      toast("Invalid product number.");
      continue;
    }

    productIndex = number;
    break;
  }

  const selectedProduct = availableProducts[productIndex - 1];
  // SELLING PRICE
  const priceInput = prompt(
    `Selling price for ${selectedProduct.name} (KSh):`,
    String(selectedProduct.price)
  );

  if (cancel(priceInput)) return;

  const price = Number(priceInput);

  if (!Number.isFinite(price) || price <= 0) {
    return toast("Enter a valid selling price.");
  }

  // BUYING PRICE
  const costInput = prompt(
    `Buying price / unit cost for ${selectedProduct.name} (KSh):`,
    String(selectedProduct.cost || 0)
  );

  if (cancel(costInput)) return;

  const cost = Number(costInput);

  if (!Number.isFinite(cost) || cost < 0) {
    return toast("Enter a valid buying price.");
  }

  // QUANTITY SOLD
  const oldQuantity = sale.items.reduce(
    (sum, item) => sum + Number(item.qty || 0),
    0
  );

  const quantityInput = prompt(
    `Quantity sold for ${selectedProduct.name}:`,
    String(oldQuantity)
  );

  if (cancel(quantityInput)) return;

  const quantity = Number(quantityInput);

  if (!Number.isFinite(quantity) || quantity <= 0) {
    return toast("Enter a valid quantity sold.");
  }

  // REQUIRED REASON
  const reason = prompt(
    "Reason for correcting this sale:"
  );

  if (cancel(reason)) return;

  if (!reason.trim()) {
    return toast("A reason is required for the sale correction.");
  }

  // DISCOUNT
  const correctedItems = [{
    productId: selectedProduct.id,
    qty: quantity,
    price,
    cost
  }];

  const discountInput = prompt(
    "Discount amount (KSh):",
    String(sale.discount || 0)
  );

  if (cancel(discountInput)) return;

  const discount = Number(discountInput);

  if (!Number.isFinite(discount) || discount < 0) {
    return toast("Invalid discount.");
  }

  const previewSubtotal = quantity * price;
  const previewTotal = previewSubtotal - discount;

  if (discount > previewSubtotal) {
    return toast("Discount cannot exceed subtotal.");
  }

  if (previewTotal < Number(sale.paid)) {
    return toast(
      "The corrected total cannot be lower than the amount already recorded as paid."
    );
  }

  const summary = [
    `Receipt: ${receipt.trim()}`,
    `Customer: ${customerIndex === 0 ? "Walk-in" : db.customers[customerIndex - 1].name}`,
    `Replacement product: ${selectedProduct.name}`,
    `Selling price: ${money(price)}`,
    `Buying price: ${money(cost)}`,
    `Quantity sold: ${quantity}`,
    `Subtotal: ${money(previewSubtotal)}`,
    `Discount: ${money(discount)}`,
    `New total: ${money(previewTotal)}`,
    `Recorded paid amount: ${money(sale.paid)}`,
    `New balance: ${money(previewTotal - Number(sale.paid))}`,
    `Reason: ${reason.trim()}`,
    "",
    "Save these corrections?"
  ].join("\n");

  if (!confirm(summary)) return;

  try {
    const response = await fetch(
      `${API_BASE}/api/shops/${auth.shopId}/sales/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${auth.token}`,
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify({
          receipt: receipt.trim(),
          customerId,
          paymentMethod,
          discount,
          items: correctedItems,
          reason: reason.trim()
        })
      }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(data.error || "Sale correction failed.");
    }

    await Promise.all([
      loadCloudSales(true),
      loadCloudProducts(true),
      loadCloudCustomerPayments(true)
    ]);

    render();
    toast("Sale corrected and stock updated.");

  } catch (error) {
    console.error("Sale edit failed:", error);
    toast(error.message || "Could not edit sale.");
  }
}
 function viewReceipt(id) {
  const s = db.sales.find(x => x.id === id);

  if (!s) {
    toast('Receipt not found in the loaded sales.');
    return;
  }

  const lines = s.items.map(i =>
    `${i.name} × ${i.qty}  ${money(i.price * i.qty)}`
  ).join('\n');

  const settings = db.settings;
  const businessBrand = window.POS_BUSINESS_BRAND || {};
  const businessContact = businessBrand.contactDetails || {};
  const businessLocation = businessBrand.locationDetails || {};
  const auth = getAuth();
  const receiptName = businessBrand.name || settings.shopName;
  const receiptBranch = auth?.shopName || '';
  const receiptAddress = businessLocation.address || businessLocation.city || settings.address || '';
  const receiptPhone = businessContact.phone || settings.phone || '';
  const receiptEmail = businessContact.email || '';

  const receipt = `
${receiptName}
${receiptBranch && receiptBranch !== receiptName ? receiptBranch : ''}
${receiptAddress}
${receiptPhone}
${receiptEmail}

--------------------------------
Receipt: ${s.receipt}
Date: ${new Date(s.date).toLocaleString()}
Customer: ${s.customerName}
--------------------------------
${lines}
--------------------------------
Subtotal: ${money(s.subtotal)}
Discount: ${money(s.discount)}
TOTAL: ${money(s.total)}
Paid (${s.payment}): ${money(s.paid)}
Balance: ${money(s.balance)}
${s.balance > 0 ? 'CREDIT SALE — PLEASE PAY BALANCE' : ''}
--------------------------------
${window.POS_BUSINESS_BRAND?.receiptFooter || settings.receiptFooter || 'Thank you.'}
DEMO RECEIPT — NOT A TAX INVOICE
`;

  const receiptLogo = businessBrand.logoUrl && /^https:\/\//i.test(businessBrand.logoUrl)
    ? `<img src="${esc(businessBrand.logoUrl)}" alt="" style="max-width:150px;max-height:80px;object-fit:contain;margin:0 auto 12px;display:block">`
    : '';

  const w = window.open('', '_blank', 'width=420,height=650');

  if (!w) {
    alert(receipt);
    return;
  }

  w.document.write(`
    <html>
      <head>
        <title>${esc(s.receipt)}</title>
        <style>
          body {
            font:13px monospace;
            padding:20px;
            white-space:pre-wrap;
          }
          button { padding:8px 15px; }
          @media print {
            button { display:none; }
          }
        </style>
      </head>
      <body>
        ${receiptLogo}
        <pre style="font:inherit;white-space:pre-wrap;margin:0">${esc(receipt)}</pre>
        <p><button onclick="window.print()">Print receipt</button></p>
      </body>
    </html>
  `);

  w.document.close();
}

// --------------------------------------------------
// CART AND SALE PRODUCTS
// --------------------------------------------------

function renderSaleProducts() {
  const search = $('saleSearch');
  const container = $('saleProducts');

  const q = (search?.value || '').toLowerCase().trim();

  if (!q) {
    container.innerHTML = `
      <div class="empty">
        <b>Find a product to sell</b>
        <p>Search by product name, SKU or barcode.</p>
      </div>
    `;
    return;
  }

  const list = db.products.filter(p =>
    (
      p.name + ' ' +
      p.sku + ' ' +
      p.barcode + ' ' +
      p.category
    ).toLowerCase().includes(q)
  );

  container.innerHTML = list.map(p => `
    <div class="productpick">
      <div>
        <b>${esc(p.name)}</b>
        <small>
          ${esc(p.sku)}
          ${p.barcode ? ' · ' + esc(p.barcode) : ''}
          · ${p.stock} available
          · ${money(p.price)}
        </small>
      </div>

      <button
        class="btn secondary"
        ${p.stock <= 0 ? 'disabled' : ''}
        onclick="addToCart('${p.id}')"
      >
        Add
      </button>
    </div>
  `).join('') || `
    <div class="empty">
      No matching products found.
    </div>
  `;
}
function addToCart(id) {
  const p = db.products.find(x => x.id === id);
  const line = cart.find(x => x.id === id);

  if (!p || p.stock <= 0) return toast('This product is out of stock.');

  if (line && line.qty + 1 > p.stock) {
    return toast('Not enough stock.');
  }

  line ? line.qty++ : cart.push({id,qty:1});

  renderCart();
}

function changeQty(id,n) {
  const i = cart.find(x => x.id === id);
  const p = db.products.find(x => x.id === id);

  if (!i || !p) return;

  if (i.qty + n <= 0) {
    cart = cart.filter(x => x.id !== id);
  } else if (i.qty + n > p.stock) {
    return toast('Not enough stock.');
  } else {
    i.qty += n;
  }

  renderCart();
}



function setActualSalePrice(id, value) {
  const item = cart.find(x => x.id === id);
  if (!item) return;

  if (value.trim() === '') {
    delete item.actualPrice;
  } else {
    const price = Number(value);

    if (
      !Number.isFinite(price) ||
      price <= 0 ||
      Math.round(price * 100) !== price * 100
    ) {
      toast('Enter a valid actual selling price.');
      renderCart();
      return;
    }

    item.actualPrice = price;
  }

  renderCart();
}

function renderCart() {
  if (!$('cartItems')) return;

  $('cartItems').innerHTML = cart.length
    ? cart.map(i => {
        const p = db.products.find(x => x.id === i.id);
        const defaultPrice = Number(p?.price || 0);
        const unitPrice = i.actualPrice ?? defaultPrice;

        return `
          <div class="cartline">
            <div>
              <b>${esc(p?.name || 'Removed product')}</b>
              <small>Catalogue price: ${money(defaultPrice)} each</small>

              <label>Actual price sold (KSh) — optional</label>
              <input
                type="number"
                min="0.01"
                step="0.01"
                placeholder="${defaultPrice}"
                value="${i.actualPrice ?? ''}"
                onchange="setActualSalePrice('${i.id}', this.value)"
              >

              <button class="mini" onclick="changeQty('${i.id}',-1)">−</button>
              <b>${i.qty}</b>
              <button class="mini" onclick="changeQty('${i.id}',1)">＋</button>
            </div>

            <b>${money(unitPrice * i.qty)}</b>
          </div>
        `;
      }).join('')
    : '<div class="empty">Your cart is empty. Add a product.</div>';

  const sub = cart.reduce((a, i) => {
    const p = db.products.find(x => x.id === i.id);
    const price = i.actualPrice ?? Number(p?.price || 0);
    return a + price * i.qty;
  }, 0);

  const disc = Math.max(0, Number($('discount').value) || 0);
  const total = Math.max(0, sub - disc);

  $('cartSubtotal').textContent = money(sub);
  $('cartDiscount').textContent = money(disc);
  $('cartTotal').textContent = money(total);
}

$('saleSearch').addEventListener('input', renderSaleProducts);

$('saleSearch').addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    const code = e.target.value.trim().toLowerCase();

    const p = db.products.find(x =>
      (x.barcode || '').toLowerCase() === code ||
      (x.sku || '').toLowerCase() === code
    );

    if (p) {
      addToCart(p.id);
      e.target.value = '';
      renderSaleProducts();
    } else {
      toast('No product found for that barcode / SKU.');
    }
  }
});

$('discount').oninput = renderCart;

$('clearCart').onclick = () => {
  cart = [];
  renderCart();
};

$('completeSale').onclick = completeSale;
async function adjustStock(id) {
  const product = db.products.find(p => p.id === id);
  if (!product) return toast('Product not found.');

  const input = prompt(
    `Physical quantity counted for ${product.name}:`,
    String(product.stock)
  );

  if (input === null) return;

  const quantity = Number(input);

  if (!Number.isSafeInteger(quantity) || quantity < 0) {
    return toast('Enter a valid non-negative whole number.');
  }

  const auth = getAuth();
  if (!auth) return toast('Please log in first.');

  try {
    const response = await fetch(
      `${API_BASE}/api/shops/${auth.shopId}/products/${id}/stock-count`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          physicalQuantity: quantity,
          reason: 'Physical stock count'
        })
      }
    );

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || 'Stock count failed.');
    }

    await loadCloudProducts(true);
    render();
    toast('Physical stock count recorded.');
  } catch (error) {
    toast(error.message || 'Could not update stock.');
  }
}
// --------------------------------------------------
// MAIN RENDER
// --------------------------------------------------
let productPage = 1;
const PRODUCT_PAGE_SIZE = 20;

function renderProductsPage() {
  const searchTerm = ($('productSearch')?.value || '').trim().toLowerCase();

  const filteredProducts = db.products.filter(product => {
    const preferredLink = (product.supplierLinks || []).find(
      link => link.status === 'preferred'
    );
    const preferredSupplier = db.suppliers.find(
      supplier => supplier.id === preferredLink?.supplierId
    );

    const searchableText = [
      product.name,
      product.sku,
      product.barcode,
      product.category,
      preferredSupplier?.name
    ].filter(Boolean).join(' ').toLowerCase();

    return searchableText.includes(searchTerm);
  });

  const pageCount = Math.max(
    1,
    Math.ceil(filteredProducts.length / PRODUCT_PAGE_SIZE)
  );
  productPage = Math.min(Math.max(productPage, 1), pageCount);

  const startIndex = (productPage - 1) * PRODUCT_PAGE_SIZE;
  const visibleProducts = filteredProducts.slice(
    startIndex,
    startIndex + PRODUCT_PAGE_SIZE
  );

  $('productRows').innerHTML = visibleProducts.map(p => {
    const pref = (p.supplierLinks || []).find(
      l => l.status === 'preferred'
    );

    const s = db.suppliers.find(x => x.id === pref?.supplierId);

    return `
      <tr>
        <td><b>${esc(p.name)}</b><span class="sub">${esc(p.category)}</span></td>
        <td>${esc(p.sku)}</td>
        <td>${esc(p.barcode || '—')}</td>
        <td>${esc(p.category)}</td>
        <td>${money(p.cost)}</td>
        <td>${money(p.price)}</td>
        <td>${p.stock}</td>
        <td>
          ${s ? `<b>${esc(s.name)}</b><span class="sub">${money(pref.price)} buying</span>` : 'Not set'}
          <br>
          <button class="mini" style="margin-top:4px" onclick="manageProductSuppliers('${p.id}')">Manage</button>
        </td>
        <td>
          <div class="actions">
            <button class="mini" onclick="productForm('${p.id}')">Edit</button>
            <button class="mini" onclick="deleteProduct('${p.id}')">Delete</button>
          </div>
        </td>
      </tr>
    `;
  }).join('') || emptyRow(9, searchTerm ? 'No products match your search.' : 'No products yet.');

  const firstItem = filteredProducts.length ? startIndex + 1 : 0;
  const lastItem = Math.min(startIndex + PRODUCT_PAGE_SIZE, filteredProducts.length);
  $('productPageStatus').textContent =
    `Showing ${firstItem}–${lastItem} of ${filteredProducts.length} products · Page ${productPage} of ${pageCount}`;

  const previousButton = $('productPagination').querySelector('[data-product-page="prev"]');
  const nextButton = $('productPagination').querySelector('[data-product-page="next"]');
  previousButton.disabled = productPage <= 1;
  nextButton.disabled = productPage >= pageCount;
  $('productPagination').hidden = filteredProducts.length === 0;
}

function renderSaleCustomerOptions() {
  const select = $('saleCustomer');
  if (!select) return;

  const selectedId =
    selectedSaleCustomerId || select.value || '';

  if (selectedId) {
    const customer = db.customers.find(
      c => String(c.id) === String(selectedId)
    );

    if (customer) {
      selectedSaleCustomer = customer;
      selectedSaleCustomerId = String(customer.id);
    }
  }

  if (
    selectedSaleCustomer &&
    !db.customers.some(
      c => String(c.id) === String(selectedSaleCustomer.id)
    )
  ) {
    db.customers.push(selectedSaleCustomer);
  }

  select.innerHTML =
    '<option value="">Walk-in customer</option>' +
    db.customers.map(c =>
      `<option value="${c.id}">${esc(c.name)} — ${esc(c.phone)}</option>`
    ).join('');

  select.value = selectedSaleCustomerId || '';
}

// Track deliberate customer selection.
$('saleCustomer').addEventListener('change', () => {
  selectedSaleCustomerId = $('saleCustomer').value || '';

  selectedSaleCustomer = selectedSaleCustomerId
    ? db.customers.find(
        c => String(c.id) === String(selectedSaleCustomerId)
      ) || null
    : null;
});
async function loadInventoryFlow() {
  const auth = getAuth();
  const rows = $('inventoryMovementRows');
  if (!auth || !rows) return;
  rows.innerHTML = '<tr><td colspan="6">Loading stock movements…</td></tr>';
  try {
    const response = await fetch(`${API_BASE}/api/shops/${auth.shopId}/inventory/flow`, {
      headers: { Authorization: `Bearer ${auth.token}`, Accept: 'application/json' },
      cache: 'no-store'
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not load stock movements.');
    $('inventoryInlets').textContent = Number(data.inlets || 0).toLocaleString('en-KE');
    $('inventoryOutlets').textContent = Number(data.outlets || 0).toLocaleString('en-KE');
    $('inventoryNet').textContent = Number(data.netMovement || 0).toLocaleString('en-KE');
    const labels = {
      purchase: 'Purchase received', sale: 'Sale', sale_return: 'Customer return',
      sale_void: 'Voided sale reversal', transfer: 'Transfer to Balozi',
      transfer_return: 'Return from Balozi', transfer_cancel: 'Transfer cancellation',
      stock_adjustment_in: 'Stock count increase', stock_adjustment_out: 'Stock count decrease'
    };
    rows.innerHTML = (data.movements || []).map(item => `<tr>
      <td>${new Date(item.created_at).toLocaleString('en-KE')}</td>
      <td><b>${esc(item.product_name)}</b><span class="sub">${esc(item.sku || '')}</span></td>
      <td>${esc(labels[item.movement_type] || item.movement_type)}</td>
      <td><span class="pill">${item.flow_direction === 'in' ? 'INLET' : item.flow_direction === 'out' ? 'OUTLET' : 'OTHER'}</span></td>
      <td>${item.flow_direction === 'out' ? '−' : '+'}${Number(item.quantity || 0).toLocaleString('en-KE')}</td>
      <td>${esc(item.notes || item.supplier_name || '—')}</td>
    </tr>`).join('') || '<tr><td colspan="6">No stock movements recorded yet.</td></tr>';
  } catch (error) {
    rows.innerHTML = `<tr><td colspan="6">${esc(error.message)}</td></tr>`;
    console.error('Inventory flow load failed:', error);
  }
}

function render() {
  const today = new Date().toDateString();

  const todaySales = db.sales.filter(s =>
    new Date(s.date).toDateString() === today
  );

  const total = db.sales.reduce((a,s) => a + Number(s.total || 0), 0);

  const expenses = db.expenses
    .filter(x => x.status !== 'voided')
    .reduce((a,x) => a + Number(x.amount || 0), 0);

  $('today').textContent = new Date().toLocaleDateString('en-KE', {
    weekday:'long',
    day:'numeric',
    month:'long',
    year:'numeric'
  });

  $('dashSales').textContent = money(
    todaySales.reduce((a,s) => a + Number(s.total || 0), 0)
  );

  $('dashCount').textContent = todaySales.length;
  $('dashProducts').textContent = db.products.length;

  $('dashLow').textContent = db.products.filter(
    p => p.stock <= p.reorder
  ).length;

  renderProductsPage();

  if ($('inventoryMovementRows')) loadInventoryFlow();

  $('inventoryRows').innerHTML = db.products.map(p => `
    <tr>
      <td><b>${esc(p.name)}</b></td>
      <td>${esc(p.sku)}</td>
      <td>${p.stock}</td>
      <td>${p.reorder}</td>
      <td>
        <span class="pill ${p.stock <= p.reorder ? 'low' : ''}">
          ${p.stock <= p.reorder ? 'Low stock' : 'In stock'}
        </span>
      </td>
      <td><button class="mini" onclick="adjustStock('${p.id}')">Physical count</button></td>
    </tr>
  `).join('') || emptyRow(6,'No products.');

  $('supplierRows').innerHTML = db.suppliers.map(s => `
    <tr>
      <td><b>${esc(s.name)}</b></td>
      <td>${esc(s.phone)}</td>
      <td>${esc(s.email)}</td>
      <td>${money(supplierBalance(s.id))}</td>
      <td>
        <div class="actions">
          <button class="mini" onclick="paySupplier('${s.id}')">Pay</button>
          <button class="mini" onclick="deleteSupplier('${s.id}')">Delete</button>
        </div>
      </td>
    </tr>
  `).join('') || emptyRow(5,'No suppliers.');

  $('supplierPaymentRows').innerHTML = db.supplierPayments
    .slice().reverse().map(x => `
      <tr>
        <td>${new Date(x.date).toLocaleString()}</td>
        <td>${esc(db.suppliers.find(s => s.id === x.supplierId)?.name || 'Removed supplier')}</td>
        <td>${money(x.amount)}</td>
        <td>${esc(x.method)}</td>
        <td>${esc(x.reference || '—')}</td>
      </tr>
    `).join('') || emptyRow(5,'No supplier payments.');

  $('customerRows').innerHTML = db.customers.map(c => {
    const sales = db.sales.filter(s => s.customerId === c.id);

    const original = sales.reduce((a,s) => a + Number(s.total || 0), 0);
    const paid = sales.reduce((a,s) => a + Number(s.paid || 0), 0);
    const bal = customerBalance(c.id);

    return `
      <tr>
        <td><b>${esc(c.name)}</b><span class="sub">${esc(c.email || '')}</span></td>
        <td>${esc(c.phone)}</td>
        <td>${money(original)}</td>
        <td>${money(paid)}</td>
        <td><b>${money(bal)}</b></td>
        <td>
          <div class="actions">
            <button class="mini" onclick="payCustomer('${c.id}')">Receive payment</button>
            <button class="mini" onclick="customerStatement('${c.id}')">Statement</button>
          </div>
        </td>
      </tr>
    `;
  }).join('') || emptyRow(6,'No customers yet.');

  $('creditPaymentRows').innerHTML = db.creditPayments
    .slice().reverse().map(x => `
      <tr>
        <td>${new Date(x.date).toLocaleString()}</td>
        <td>${esc(db.customers.find(c => c.id === x.customerId)?.name || 'Removed customer')}</td>
        <td>${money(x.amount)}</td>
        <td>${esc(x.method)}</td>
        <td>${esc(x.reference || '—')}</td>
      </tr>
    `).join('') || emptyRow(5,'No credit payments recorded.');

  const credit = db.sales.reduce((a,s) => a + Number(s.balance || 0), 0);

  $('creditTotal').textContent = money(credit);

  $('creditCustomers').textContent = db.customers.filter(
    c => customerBalance(c.id) > 0
  ).length;

  $('purchaseRows').innerHTML = db.purchases
    .slice().reverse().map(p => `
      <tr>
        <td>${esc(p.date)}</td>
        <td>${esc(p.invoice)}</td>
        <td>${esc(db.suppliers.find(s => s.id === p.supplierId)?.name || 'Removed supplier')}</td>
        <td>${p.items.map(i => esc(i.name) + ' × ' + i.qty).join(', ')}</td>
        <td>${money(p.total)}</td>
        <td>${money(p.paid)}</td>
        <td>${money(p.balance)}</td>
        <td><button class="mini" onclick="purchaseDetails('${p.id}')">Details</button></td>
      </tr>
    `).join('') || emptyRow(8,'No purchases recorded.');

  $('purchaseTotal').textContent = money(
    db.purchases.reduce((a,p) => a + Number(p.total || 0), 0)
  );

  $('supplierDue').textContent = money(
    db.suppliers.reduce((a,s) => a + supplierBalance(s.id), 0)
  );

  $('expenseRows').innerHTML = db.expenses
    .slice().reverse().map(x => `
      <tr>
        <td>${esc(x.date)}</td>
        <td>${esc(x.type)}</td>
        <td>${esc(x.category)}</td>
        <td>${esc(x.description)}</td>
        <td>
          ${money(x.amount)}
          ${x.status === 'voided' ? '<span class="pill red">Voided</span>' : ''}
        </td>
        <td>
          ${x.status === 'voided' ? '—' : `<button class="mini" onclick="deleteExpense('${x.id}')">Void</button>`}
        </td>
      </tr>
    `).join('') || emptyRow(6,'No expenses.');

  $('expenseTotal').textContent = money(expenses);

  $('expenseCount').textContent = db.expenses.filter(
    x => x.status !== 'voided'
  ).length;

  const salesFilter = window.POS_SALES_HISTORY_FILTER || 'all';
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const tomorrowStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const yesterdayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const weekStart = new Date(todayStart);
  weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const filteredSales = db.sales.filter(sale => {
    const saleDate = new Date(sale.date);
    if (Number.isNaN(saleDate.getTime())) return false;
    if (salesFilter === 'today') return saleDate >= todayStart && saleDate < tomorrowStart;
    if (salesFilter === 'yesterday') return saleDate >= yesterdayStart && saleDate < todayStart;
    if (salesFilter === 'week') return saleDate >= weekStart && saleDate < tomorrowStart;
    if (salesFilter === 'month') return saleDate >= monthStart && saleDate < tomorrowStart;
    return true;
  });
  document.querySelectorAll('[data-sales-filter]').forEach(button => {
    const active = button.dataset.salesFilter === salesFilter;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });

  const canEditSales = ["owner", "manager"].includes(
  String(getAuth()?.role || "").toLowerCase()
);

$('salesRows').innerHTML = filteredSales
  .slice()
  .sort((a, b) => new Date(b.date) - new Date(a.date))
  .map(s => `
    <tr>
        <td>
        ${
          Array.isArray(s.items) && s.items.length
            ? s.items.map(i => {
                const qty = Number(i.qty || 0);
                const sellingPrice = Number(i.price || 0);
                const costPrice = Number(i.cost || 0);

                const saleSubtotal = s.items.reduce(
  (sum, item) =>
    sum + (Number(item.price || 0) * Number(item.qty || 0)),
  0
);

const allocatedDiscount = saleSubtotal > 0
  ? Number(s.discount || 0) *
    (sellingPrice * qty / saleSubtotal)
  : 0;

const discountPerUnit = qty > 0
  ? allocatedDiscount / qty
  : 0;

const profitPerUnit =
  sellingPrice - discountPerUnit - costPrice;

const totalProfit = profitPerUnit * qty;

                return `
                  <div style="padding:6px 0;border-bottom:1px solid var(--line)">
                    <b>${esc(i.name)} × ${qty}</b>

                    <small style="display:block">
                      Selling price: ${money(sellingPrice)}
                    </small>

                    <small style="display:block">
                      Cost price: ${money(costPrice)}
                    </small>

                    <small style="display:block;color:${profitPerUnit >= 0 ? '#16a34a' : '#dc2626'}">
                      Profit: ${money(profitPerUnit)} per unit
                      · ${money(totalProfit)} total
                    </small>
                  </div>
                `;
              }).join('')
            : '<span class="sub">Product details unavailable</span>'
        }
      </td>
      <td>${esc(s.payment)}</td>
      <td>
        <span class="pill ${s.balance > 0 ? 'low' : ''}">
          ${esc(s.status)}
        </span>
      </td>
      <td><b>${money(s.total)}</b></td>
      <td>
        <button class="mini"
          onclick="viewReceipt('${s.id}')">
          Receipt
        </button>
        
                ${
          canEditSales && !s.localOnly
            ? `
<button class="mini" onclick="editSale('${s.id}')">Edit</button>
<button class="mini" onclick="returnSale('${s.id}')">Return</button>
<button class="mini" onclick="viewReturnHistory('${s.id}')">Returns</button>
<button class="mini"
  onclick="deleteSale('${s.id}')"
  style="color:#dc2626">
  Delete
</button>

              
            `
            : ''
        }
      </td>
    </tr>
  `).join('') || emptyRow(8, 'No sales yet.');
    
$('recentSales').innerHTML = db.sales.length
  ? db.sales
      .slice()
      .sort((a, b) => new Date(b.date) - new Date(a.date))
      .slice(0, 4)
      .map(s => `
        <div class="productpick">
          <div>
            <b>${esc(s.receipt)}</b>
            <small>
              ${esc(s.customerName)} ·
              ${new Date(s.date).toLocaleString()}
            </small>
            <small>
              ${
                Array.isArray(s.items) && s.items.length
                  ? s.items.map(i =>
                      `${esc(i.name)} × ${Number(i.qty || 0)}`
                    ).join(', ')
                  : 'Product details unavailable'
              }
            </small>
          </div>
          <b>${money(s.total)}</b>
        </div>
      `).join('')
  : '<div class="empty">No transactions yet.</div>';
  const low = db.products.filter(p => p.stock <= p.reorder);

  $('lowList').innerHTML = low.length
    ? low.map(p => `
        <div class="productpick">
          <div>
            <b>${esc(p.name)}</b>
            <small>${esc(p.category)}</small>
          </div>
          <span class="pill low">${p.stock} left</span>
        </div>
      `).join('')
    : '<div class="empty">No low-stock products.</div>';

  
const reportSales = $('reportSales');
const reportExpenses = $('reportExpenses');
const reportProfit = $('reportProfit');

if (reportSales) {
  reportSales.textContent = money(total);
}

if (reportExpenses) {
  reportExpenses.textContent = money(expenses);
}



  if (reportProfit) {
  reportProfit.textContent = money(
    db.sales.reduce((total, sale) => {
      const grossProfit = sale.items.reduce(
        (sum, item) =>
          sum + (
            (Number(item.price || 0) - Number(item.cost || 0)) *
            Number(item.qty || 0)
          ),
        0
      );

      return total + grossProfit - Number(sale.discount || 0);
    }, 0) - expenses
  );
  }
  const best = {};

  db.sales.forEach(s =>
    s.items.forEach(i =>
      best[i.name] = (best[i.name] || 0) + i.qty
    )
  );

  const sorted = Object.entries(best).sort((a,b) => b[1] - a[1]);

  $('bestSellers').innerHTML = sorted.length
    ? sorted.map(([n,q]) => `
        <div class="productpick">
          <b>${esc(n)}</b>
          <span>${q} units</span>
        </div>
      `).join('')
    : '<div class="empty">Complete sales to see best sellers.</div>';


  renderSaleProducts();
  renderCart();
  renderCash();
}

// --------------------------------------------------
// CUSTOMER STATEMENT AND PURCHASE DETAILS
// --------------------------------------------------

function customerStatement(id) {
  const c = db.customers.find(x => x.id === id);
  if (!c) return;

  const sales = db.sales.filter(s => s.customerId === id);

  const txt =
    `CUSTOMER STATEMENT\n${c.name}\n${c.phone}\n\n` +
    sales.map(s =>
      `${s.receipt} | ${new Date(s.date).toLocaleDateString()} | Total ${money(s.total)} | Paid ${money(s.paid)} | Due ${money(s.balance)}`
    ).join('\n') +
    `\n\nOUTSTANDING: ${money(customerBalance(id))}`;

  alert(txt);
}

function purchaseDetails(id) {
  const p = db.purchases.find(x => x.id === id);

  if (p) {
    alert(
      `PURCHASE ${p.invoice}\nDate: ${p.date}\nItems: ${p.items.map(i => i.name + ' × ' + i.qty).join(', ')}\nTotal: ${money(p.total)}\nPaid: ${money(p.paid)}\nBalance: ${money(p.balance)}`
    );
  }
}



// --------------------------------------------------
// SEARCH
// --------------------------------------------------

$('productSearch').oninput = () => {
  productPage = 1;
  renderProductsPage();
};

$('productPagination').addEventListener('click', event => {
  const button = event.target.closest('[data-product-page]');
  if (!button || button.disabled) return;

  productPage += button.dataset.productPage === 'next' ? 1 : -1;
  renderProductsPage();
  document.querySelector('#page-products .tablewrap')?.scrollIntoView({
    behavior: 'smooth',
    block: 'start'
  });
});

// --------------------------------------------------
// CASH REGISTER
// --------------------------------------------------

function renderCash() {
  const c = db.cash;

    const cashSales = db.sales
    .filter(s => {
      const saleDate = new Date(s.date);

      return (
        s.payment === 'Cash' &&
        !Number.isNaN(saleDate.getTime()) &&
        (c.openedAt
          ? saleDate >= new Date(c.openedAt)
          : saleDate.toDateString() === new Date().toDateString())
      );
    })
    .reduce((a, s) => a + Number(s.paid || 0), 0);

  const cashExpenses = db.expenses
    .filter(e =>
      e.status !== 'voided' &&
      e.method === 'Cash' &&
      (!c.openedAt || new Date(e.date) >= new Date(c.openedAt))
    )
    .reduce((a,e) => a + e.amount, 0);

  const inflow = c.movements
    .filter(m => m.type === 'Cash in')
    .reduce((a,m) => a + m.amount, 0);

  const outflow = c.movements
    .filter(m => m.type === 'Cash out')
    .reduce((a,m) => a + m.amount, 0);

  const expected = c.opening + cashSales + inflow - outflow - cashExpenses;

  $('cashStatus').textContent = c.open ? 'Open' : 'Closed';
  $('cashOpening').textContent = money(c.opening);
  $('cashExpected').textContent = money(expected);

  $('openCash').disabled = c.open;
  $('closeCash').disabled = !c.open;
  $('cashIn').disabled = !c.open;
  $('cashOut').disabled = !c.open;

  $('cashRows').innerHTML = c.movements
    .slice().reverse().map(m => `
      <tr>
        <td>${new Date(m.date).toLocaleString()}</td>
        <td>${esc(m.type)}</td>
        <td>${money(m.amount)}</td>
        <td>${esc(m.note)}</td>
      </tr>
    `).join('') || emptyRow(4,'No cash movements.');

  return expected;
}

$('openCash').onclick = () => {
  if (db.cash.open) return;

  openModal('Open cash register', [
    {name:'opening',label:'Opening float (KSh)',type:'number',min:0,step:'.01',value:0,required:true},
    {name:'note',label:'Notes'}
  ], d => {
    db.cash.open = true;
    db.cash.opening = Number(d.opening);
    db.cash.openedAt = new Date().toISOString();

    db.cash.movements.push({
      id:uid(),
      type:'Opening float',
      amount:db.cash.opening,
      note:d.note,
      date:new Date().toISOString()
    });

    save();
    toast('Cash register opened locally.');
  });
};

function cashMovement(type) {
  if (!db.cash.open) return toast('Open the register first.');

  openModal(type, [
    {name:'amount',label:'Amount (KSh)',type:'number',min:.01,step:'.01',required:true},
    {name:'note',label:'Reason / note',required:true}
  ], d => {
    const amount = Number(d.amount);

    if (!Number.isFinite(amount) || amount <= 0) {
      toast('Enter a valid amount.');
      return false;
    }

    db.cash.movements.push({
      id:uid(),
      type,
      amount,
      note:d.note,
      date:new Date().toISOString()
    });

    save();
    toast(type + ' recorded locally.');
  });
}

$('cashIn').onclick = () => cashMovement('Cash in');
$('cashOut').onclick = () => cashMovement('Cash out');

$('closeCash').onclick = () => {
  if (!db.cash.open) return;

  const expected = renderCash();

  openModal('Close cash register', [
    {name:'actual',label:'Actual cash counted (KSh)',type:'number',min:0,step:'.01',value:expected,required:true},
    {name:'note',label:'Closing notes'}
  ], d => {
    const actual = Number(d.actual);

    if (!Number.isFinite(actual) || actual < 0) {
      toast('Enter a valid counted amount.');
      return false;
    }

    db.cash.movements.push({
      id:uid(),
      type:'Closing count',
      amount:actual,
      note:'Expected ' + money(expected) +
        '; difference ' + money(actual - expected) +
        '; ' + d.note,
      date:new Date().toISOString()
    });

    db.cash.open = false;

    db.cash.lastClosing = {
      actual,
      expected,
      difference:actual - expected,
      date:new Date().toISOString()
    };

    save();
    toast('Register closed locally.');
  });
};

// --------------------------------------------------
// EXPORT AND BACKUP
// --------------------------------------------------

function download(name,content,type) {
  const a = document.createElement('a');

  const url = URL.createObjectURL(
    new Blob([content],{type})
  );

  a.href = url;
  a.download = name;

  document.body.appendChild(a);
  a.click();
  a.remove();

  setTimeout(() => URL.revokeObjectURL(url),1000);
}

const exportCsvButton = $('exportCsv');
if (exportCsvButton) exportCsvButton.onclick = () => {
  const rows = [
    ['Receipt','Date','Customer','Payment','Status','Subtotal','Discount','Total','Paid','Balance'],
    ...db.sales.map(s => [
      s.receipt,s.date,s.customerName,s.payment,s.status,
      s.subtotal,s.discount,s.total,s.paid,s.balance
    ])
  ];

  download(
    'ambassadors-sales.csv',
    '\ufeff' + rows.map(r =>
      r.map(v => '"' + String(v ?? '').replace(/"/g,'""') + '"').join(',')
    ).join('\n'),
    'text/csv'
  );

  toast('Sales CSV exported.');
};


const exportDataButton = $('exportSelectedCsv');
if (exportDataButton) exportDataButton.onclick = () => {
  const kind = $('exportDataType')?.value || 'products';
  const datasets = {
    products: { filename:'products', columns:['ID','Name','SKU','Barcode','Category','Cost','Price','Stock','Reorder level'], rows:db.products.map(x=>[x.id,x.name,x.sku,x.barcode,x.category,x.cost,x.price,x.stock,x.reorder]) },
    sales: { filename:'sales', columns:['Receipt','Date','Customer','Payment','Status','Subtotal','Discount','Total','Paid','Balance','Items'], rows:db.sales.map(x=>[x.receipt,x.date,x.customerName,x.payment,x.status,x.subtotal,x.discount,x.total,x.paid,x.balance,(x.items||[]).map(i=>i.name+' x'+i.qty).join('; ')]) },
    customers: { filename:'customers', columns:['ID','Name','Phone','Email','Balance'], rows:db.customers.map(x=>[x.id,x.name,x.phone,x.email,x.balance]) },
    suppliers: { filename:'suppliers', columns:['ID','Name','Phone','Email'], rows:db.suppliers.map(x=>[x.id,x.name,x.phone,x.email]) },
    purchases: { filename:'purchases', columns:['ID','Date','Supplier','Total','Status'], rows:db.purchases.map(x=>[x.id,x.date,x.supplierName||x.supplier||'',x.total,x.status]) },
    expenses: { filename:'expenses', columns:['ID','Date','Type','Category','Description','Amount','Method','Status'], rows:db.expenses.map(x=>[x.id,x.date,x.type,x.category,x.description,x.amount,x.method,x.status]) },
    customerPayments: { filename:'customer-payments', columns:['ID','Date','Customer ID','Amount','Method','Reference','Notes'], rows:db.creditPayments.map(x=>[x.id,x.date,x.customerId,x.amount,x.method,x.reference,x.notes]) },
    supplierPayments: { filename:'supplier-payments', columns:['ID','Date','Supplier','Amount','Method','Reference','Notes'], rows:db.supplierPayments.map(x=>[x.id,x.date,x.supplierName,x.amount,x.method,x.reference,x.notes]) }
  };
  const dataset = datasets[kind];
  if (!dataset) return toast('Choose a valid export type.');
  const csv = [dataset.columns, ...dataset.rows].map(row =>
    row.map(value => '"' + String(value ?? '').replace(/"/g, '""') + '"').join(',')
  ).join('\n');
  const branch = String(getAuth()?.branchName || getAuth()?.shopName || 'branch')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  download('pos-' + branch + '-' + dataset.filename + '.csv', '\ufeff' + csv, 'text/csv;charset=utf-8');
  toast(dataset.filename + ' CSV exported.');
};

$('exportBackup').onclick = () =>
  download(
    'ambassadors-auto-care-backup.json',
    JSON.stringify(db,null,2),
    'application/json'
  );

$('importBackup').onchange = async e => {
  const f = e.target.files[0];

  if (!f) return;

  try {
    const x = JSON.parse(await f.text());

    if (!x || !Array.isArray(x.products) ||
        !Array.isArray(x.sales) ||
        !Array.isArray(x.suppliers)) {
      throw Error('Invalid backup');
    }

    db = {...clone(seed),...x};

    save();
    toast('Backup imported.');
  } catch (err) {
    toast('Could not import this backup file.');
  }

  e.target.value = '';
};

// --------------------------------------------------
// LOCAL DATA RESET
// --------------------------------------------------

$('restoreSample').onclick = () => {
  if (!confirm('Restore sample products and clear transaction history?')) return;

  db = clone(seed);
  cart = [];

  save();
  toast('Sample data restored locally.');
};

$('clearAll').onclick = () => {
  if (!confirm('Permanently delete all local records from this browser? Export a backup first if needed.')) return;

  db = {
    ...clone(seed),
    products:[],
    suppliers:[],
    customers:[],
    sales:[],
    expenses:[],
    purchases:[],
    supplierPayments:[],
    creditPayments:[],
    cash:{
      open:false,
      opening:0,
      openedAt:null,
      movements:[]
    }
  };

  cart = [];

  save();
  toast('Local records cleared.');
};

// --------------------------------------------------
// SETTINGS
// --------------------------------------------------

function loadSettings() {
  const s = db.settings;

  $('settingsFields').innerHTML = [
    ['shopName','Shop name'],
    ['phone','Phone'],
    ['address','Address'],
    ['receiptFooter','Receipt footer']
  ].map(([k,l]) => `
    <label>
      ${l}
      <input class="field" data-setting="${k}" value="${esc(s[k] || '')}">
    </label>
  `).join('');
}

$('saveSettings').onclick = () => {
  document.querySelectorAll('[data-setting]').forEach(i =>
    db.settings[i.dataset.setting] = i.value
  );

  save();
  toast('Shop settings saved locally.');
};

// --------------------------------------------------
// THEME
// --------------------------------------------------

$('themeToggle').onclick = () => {
  document.documentElement.classList.toggle('dark');

  localStorage.setItem(
    'ambassadors_theme',
    document.documentElement.classList.contains('dark')
      ? 'dark'
      : 'light'
  );

  $('themeToggle').textContent =
    document.documentElement.classList.contains('dark') ? '☀️' : '🌙';
};

if (localStorage.getItem('ambassadors_theme') === 'dark') {
  document.documentElement.classList.add('dark');
  $('themeToggle').textContent = '☀️';
}

// --------------------------------------------------
// CONNECTION STATUS
// --------------------------------------------------




async function updateConnectionStatus() {
  const indicator = $('connection');
  if (!indicator) return;

  const auth = getAuth();

  let pendingCount = 0;
  let failedCount = 0;

  if (auth) {
    try {
      const records = await getQueuedTransactions(auth.shopId);

      pendingCount = records.filter(record =>
        record.type === 'sale' &&
        ['pending', 'syncing'].includes(record.status)
      ).length;

      failedCount = records.filter(record =>
        record.type === 'sale' &&
        ['failed', 'blocked'].includes(record.status)
      ).length;

    } catch (error) {
      console.error('Could not read offline queue status:', error);
    }
  }

  const queueLabel =
    `${pendingCount} PENDING` +
    (failedCount ? ` · ${failedCount} NEEDS ATTENTION` : '');

  if (!navigator.onLine) {
    indicator.textContent = auth
      ? `● OFFLINE · ${queueLabel}`
      : '● OFFLINE · CLOUD UNAVAILABLE';
    return;
  }

  if (!auth) {
    indicator.textContent = '● ONLINE · SIGN IN REQUIRED';
    return;
  }

  indicator.textContent = `● CHECKING CLOUD · ${queueLabel}`;

  try {
    const response = await fetch(
      `${API_BASE}/api/health`,
      { cache: 'no-store' }
    );

    const data = await response.json();

    const cloudStatus =
      response.ok && data.status === 'healthy'
        ? '● CLOUD CONNECTED'
        : '● CLOUD UNAVAILABLE';

    indicator.textContent = `${cloudStatus} · ${queueLabel}`;

  } catch {
    indicator.textContent = `● CLOUD UNAVAILABLE · ${queueLabel}`;
  }
}

// --------------------------------------------------
// VIEW PENDING SALE SYNC ERRORS
// --------------------------------------------------

const connectionIndicator = $('connection');

if (connectionIndicator) {
  connectionIndicator.style.cursor = 'pointer';

  connectionIndicator.addEventListener('click', async () => {
    const auth = getAuth();

    if (!auth) {
      window.alert('Please sign in first.');
      return;
    }

    try {
      const records = await getQueuedTransactions(auth.shopId);

      const problemSales = records.filter(record =>
        record.type === 'sale' &&
        ['pending', 'syncing', 'failed', 'blocked']
          .includes(record.status)
      );

      if (!problemSales.length) {
        window.alert('No pending sales found.');
        return;
      }

      const details = problemSales.map((record, index) => {
        const receipt = record.payload?.receipt || 'Unknown';
        const error = record.lastError ||
          'No error recorded yet.';

        return [
          `SALE ${index + 1}`,
          `Receipt: ${receipt}`,
          `Status: ${record.status}`,
          `Attempts: ${record.attempts || 0}`,
          `Error: ${error}`
        ].join('\n');
      }).join('\n\n------------------\n\n');

      window.alert('SALE SYNC DIAGNOSTICS\n\n' + details);

    } catch (error) {
      window.alert(
        'Could not inspect pending sales: ' + error.message
      );
    }
  });
}

window.addEventListener('online',updateConnectionStatus);
window.addEventListener('offline',updateConnectionStatus);

// Sales history date-range controls.
window.POS_SALES_HISTORY_FILTER = window.POS_SALES_HISTORY_FILTER || 'all';
document.addEventListener('click', event => {
  if (event.target?.id === 'refreshInventoryFlow') loadInventoryFlow();

  const button = event.target.closest('[data-sales-filter]');
  if (!button) return;
  window.POS_SALES_HISTORY_FILTER = button.dataset.salesFilter;
  render();
});

// --------------------------------------------------
// INITIALIZE
// --------------------------------------------------


loadSettings();
renderSaleCustomerOptions();
render();
updateConnectionStatus();
      
if (getAuth()) {
  updateStaffNavigation();
  startCloudSync();
}
window.addEventListener('pageshow', updateStaffNavigation);
    

// --------------------------------------------------
// STOCK TRANSFERS UI CONNECTION
// --------------------------------------------------

Object.defineProperty(window, 'db', {
  configurable: true,
  get: () => db
});

window.toast = toast;
window.loadCloudProducts = loadCloudProducts;

