/* ======================================================================
   storage.js - data model, rates, saving and loading
   The browser keeps a local working copy; cloud changes queue locally while
   offline and sync after the connection returns.
   ====================================================================== */

const STORAGE_KEY = 'swd-billing-data-v4';

/* ---------- small helpers used by every file ---------- */
const $ = selector => document.querySelector(selector);

// Escape text before putting it inside HTML (prevents broken pages)
const esc = text => String(text).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const displayAddress = address => String(address || '').trim();

const round2 = n => Math.round(n * 100) / 100;     // keep money to 2 decimals
const formatNumber = n => {
  const value = Number(n);
  return Number.isFinite(value)
    ? value.toLocaleString('en-PH', { maximumFractionDigits: 0 })
    : '0';
};
const formatDecimal = (n, digits = 1) => {
  const value = Number(n);
  return Number.isFinite(value)
    ? value.toLocaleString('en-PH', { minimumFractionDigits: digits, maximumFractionDigits: digits })
    : (0).toFixed(digits);
};
const money = n => round2(n).toLocaleString('en-PH', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});                                                 // 154 -> "154.00", 1000 -> "1,000.00"
const sumOf = (list, pick) => round2(list.reduce((total, item) => total + pick(item), 0));

// Dates are stored as "YYYY-MM-DD" text. Local time is used on purpose:
// toISOString() uses UTC and would give the wrong day in the Philippines.
function toIso(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
const today = () => toIso(new Date());
function addDays(iso, days) {
  const d = new Date(iso + 'T00:00:00');
  d.setDate(d.getDate() + days);
  return toIso(d);
}
function fmtDate(iso) {                              // "2026-02-05" -> "02/05/26"
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${m}/${d}/${y.slice(2)}`;
}

/* ---------- role-based accounts (stored on this device, not server-secured) ---------- */
const ROLE_DEFINITIONS = [
  { id: 1, key: 'admin', name: 'Administrator' },
  { id: 2, key: 'cashier', name: 'Cashier' },
  { id: 3, key: 'reader', name: 'Meter Reader' },
  { id: 4, key: 'teller', name: 'Teller' }
];
const ROLE_PERMISSION_TABS = ['customers', 'read', 'pay', 'turnover', 'deposit', 'archive', 'records', 'reports'];
const DEFAULT_ROLE_PERMISSIONS = {
  admin: ROLE_PERMISSION_TABS.slice(),
  cashier: ['deposit', 'reports'],
  reader: ['customers', 'read'],
  teller: ['customers', 'pay', 'turnover', 'reports']
};
const DEFAULT_USERS = [
  { id: 1, username: 'admin', password: 'admin123', name: 'Administrator', role: 'admin', active: true },
  { id: 2, username: 'reader', password: 'reader123', name: 'Meter Reader', role: 'reader', active: true },
  { id: 3, username: 'teller', password: 'teller123', name: 'Teller', role: 'teller', active: true },
  { id: 4, username: 'cashier', password: 'cashier123', name: 'Cashier', role: 'cashier', active: true }
];
const LEGACY_USERS = {
  admin: { username: 'admin', password: 'admin123' },
  reader: { username: 'reader', password: 'reader123' },
  teller: { username: 'teller', password: 'teller123' },
  cashier: { username: 'cashier', password: 'cashier123' }
};
const USER_STORAGE_KEY = 'swd-billing-users-v1';
const USERS = Object.create(null);
let ROLE_PERMISSIONS = JSON.parse(JSON.stringify(DEFAULT_ROLE_PERMISSIONS));

function loadUsers() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(USER_STORAGE_KEY) || '{}');
  } catch (e) {
    throw new Error('Could not load user accounts from this device.');
  }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) saved = {};
  Object.keys(USERS).forEach(username => delete USERS[username]);
  const isNewFormat = Array.isArray(saved.accounts);
  const accounts = isNewFormat
    ? saved.accounts
    : DEFAULT_USERS.map(defaultUser => {
      const current = saved[defaultUser.role] || {};
      const legacy = LEGACY_USERS[defaultUser.role];
      const isUnchangedLegacy = current.username === legacy.username && current.password === legacy.password;
      const username = typeof current.username === 'string'
        && current.username.trim().length >= 4
        && current.username.trim().length <= 30
        && /^[a-z0-9._-]+$/.test(current.username.trim().toLowerCase())
        ? current.username.trim().toLowerCase()
        : defaultUser.username;
      const password = isUnchangedLegacy || typeof current.password !== 'string'
        || current.password.length < 8 || current.password.length > 64
        ? defaultUser.password : current.password;
      return { ...defaultUser, username, password };
    });
  const userIds = new Set();
  let nextUserId = 1;
  accounts.forEach(account => {
    if (!account || typeof account.username !== 'string' || typeof account.password !== 'string'
      || !ROLE_DEFINITIONS.some(role => role.key === account.role)) return;
    const username = account.username.trim().toLowerCase();
    if (username.length < 4 || username.length > 30 || !/^[a-z0-9._-]+$/.test(username) || USERS[username]) return;
    let id = Number.isInteger(account.id) && account.id > 0 && !userIds.has(account.id) ? account.id : nextUserId;
    while (userIds.has(id)) id += 1;
    userIds.add(id);
    nextUserId = Math.max(nextUserId, id + 1);
    USERS[username] = {
      id,
      username,
      password: account.password,
      name: String(account.name || username).trim(),
      role: account.role,
      active: account.active !== false
    };
  });
  ROLE_PERMISSIONS = JSON.parse(JSON.stringify(DEFAULT_ROLE_PERMISSIONS));
  if (saved.rolePermissions && typeof saved.rolePermissions === 'object') {
    ROLE_DEFINITIONS.forEach(role => {
      if (role.key === 'admin' || !Array.isArray(saved.rolePermissions[role.key])) return;
      ROLE_PERMISSIONS[role.key] = [...new Set(saved.rolePermissions[role.key]
        .filter(tab => ROLE_PERMISSION_TABS.includes(tab)))];
    });
  }
  if (!Object.values(USERS).some(account => account.role === 'admin' && account.active)) {
    const defaultAdmin = DEFAULT_USERS[0];
    const admin = Object.values(USERS).find(account => account.role === 'admin');
    if (admin) admin.active = true;
    else USERS[defaultAdmin.username] = { ...defaultAdmin };
  }
  if (!isNewFormat) saveUsers(Object.values(USERS), ROLE_PERMISSIONS);
}

function saveUsers(accounts, rolePermissions = ROLE_PERMISSIONS) {
  try {
    localStorage.setItem(USER_STORAGE_KEY, JSON.stringify({ version: 2, accounts, rolePermissions }));
    loadUsers();
    return true;
  } catch (e) {
    appAlert(e.message || 'Could not save user accounts on this device.', 'Unable to save accounts');
    return false;
  }
}
loadUsers();

const roleDefinition = role => ROLE_DEFINITIONS.find(item => item.key === role);
const roleLabel = role => (roleDefinition(role) || { name: String(role || '') }).name;
const roleId = role => (roleDefinition(role) || {}).id || '';

/* ---------- the water rate table of the Sindangan Water District ----------
   The minimum charge covers the first 10 cu.m. Every cu.m after that is
   priced by block: 11-20, 21-30, 31-40, 41-50, 51-60, and 61 and above.
   Blank rates (null) were not given by the district yet: the system refuses to
   bill a customer whose consumption reaches a block with no rate. */
const BLOCKS = [
  { label: '11-20',      size: 10 },
  { label: '21-30',      size: 10 },
  { label: '31-40',      size: 10 },
  { label: '41-50',      size: 10 },
  { label: '51-60',      size: 10 },
  { label: '61 & above', size: Infinity }
];
const DEFAULT_CLASS = 'Domestic/Government';

/* The district has 9 zones (one per barangay). The meter reader picks one on the
   Meter Reading screen. To show barangay names instead of numbers, change the
   names in this list, e.g. ['Datu Tangkilan', 'Poblacion', ...]. */
const ZONES = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
const NO_ZONE = 'none';                                  // customers that have no zone yet
const zoneOf = customer => customer.zone || NO_ZONE;
const zoneLabel = z => z === NO_ZONE ? 'No zone' : 'Zone ' + z;
/* "1", "Zone 1", "zone 1" -> "1". Blank -> ''. Not in the list -> null. */
function normalizeZone(text) {
  const t = String(text || '').trim().toLowerCase().replace(/^(zone|brgy\.?|barangay)\s*/, '');
  if (!t) return '';
  return ZONES.find(z => z.toLowerCase() === t) || null;
}

/* ---------- starting data (fictional customers) ---------- */
const DEFAULT_DATA = {
  customers: [
    { account: '081-102-003', name: 'DELA CRUZ, JUAN', address: 'DATU TANGKILAN, SINDANGAN', meter: '14120293', size: '1/2', classification: 'Domestic/Government', lastReading: 2760, zone: '1' },
    { account: '061-102-347', name: 'SANTOS, MARIA', address: 'SINDANGAN, ZN', meter: '14060207', size: '1/2', classification: 'Domestic/Government', lastReading: 436, zone: '2' },
    { account: '061-102-500', name: 'LIM TRADING', address: 'PUROK 3, SINDANGAN', meter: '14070011', size: '1/2', classification: 'Commercial/Industrial', lastReading: 120, zone: '3' },
    { account: '011-200-100', name: 'REYES, PEDRO', address: 'PUROK 1, ZONE 1', meter: '14200000', size: '1/2', classification: 'Domestic/Government', lastReading: 50, zone: '1' },
    { account: '011-200-101', name: 'GARCIA, ANA', address: 'PUROK 2, ZONE 1', meter: '14200037', size: '1/2', classification: 'Domestic/Government', lastReading: 73, zone: '1' },
    { account: '021-200-102', name: 'MENDOZA, LITO', address: 'PUROK 3, ZONE 2', meter: '14200074', size: '1/2', classification: 'Domestic/Government', lastReading: 96, zone: '2' },
    { account: '031-200-104', name: 'RAMOS, ELENA', address: 'PUROK 5, ZONE 3', meter: '14200148', size: '1/2', classification: 'Domestic/Government', lastReading: 142, zone: '3' },
    { account: '041-200-105', name: 'TAN, WILSON', address: 'PUROK 1, ZONE 4', meter: '14200185', size: '1/2', classification: 'Domestic/Government', lastReading: 165, zone: '4' },
    { account: '041-200-106', name: 'VILLANUEVA, ROSA', address: 'PUROK 2, ZONE 4', meter: '14200222', size: '1/2', classification: 'Domestic/Government', lastReading: 188, zone: '4' },
    { account: '051-200-107', name: 'PACQUIAO, JOEL', address: 'PUROK 3, ZONE 5', meter: '14200259', size: '1/2', classification: 'Domestic/Government', lastReading: 211, zone: '5' },
    { account: '051-200-108', name: 'AQUINO, LINDA', address: 'PUROK 4, ZONE 5', meter: '14200296', size: '1/2', classification: 'Commercial B', lastReading: 234, zone: '5' },
    { account: '061-200-109', name: 'BAUTISTA, CARLO', address: 'PUROK 5, ZONE 6', meter: '14200333', size: '1/2', classification: 'Domestic/Government', lastReading: 257, zone: '6' },
    { account: '061-200-110', name: 'FLORES, NENA', address: 'PUROK 1, ZONE 6', meter: '14200370', size: '1/2', classification: 'Domestic/Government', lastReading: 280, zone: '6' },
    { account: '071-200-111', name: 'NAVARRO, ELMER', address: 'PUROK 2, ZONE 7', meter: '14200407', size: '1/2', classification: 'Domestic/Government', lastReading: 303, zone: '7' },
    { account: '071-200-112', name: 'CASTILLO BAKERY', address: 'PUROK 3, ZONE 7', meter: '14200444', size: '1/2', classification: 'Commercial/Industrial', lastReading: 326, zone: '7' },
    { account: '081-200-113', name: 'DOMINGO, ROMY', address: 'PUROK 4, ZONE 8', meter: '14200481', size: '1/2', classification: 'Domestic/Government', lastReading: 349, zone: '8' },
    { account: '081-200-114', name: 'SALAZAR, GINA', address: 'PUROK 5, ZONE 8', meter: '14200518', size: '1/2', classification: 'Domestic/Government', lastReading: 372, zone: '8' },
    { account: '091-200-115', name: 'OCAMPO, DANTE', address: 'PUROK 1, ZONE 9', meter: '14200555', size: '1/2', classification: 'Domestic/Government', lastReading: 395, zone: '9' },
    { account: '091-200-116', name: 'PEREZ, LUZ', address: 'PUROK 2, ZONE 9', meter: '14200592', size: '1/2', classification: 'Domestic/Government', lastReading: 418, zone: '9' }
  ],
  audit: [],         // who did what, when (append-only, see admin.js)
  staff: {},         // per username: last login, password changed
  loginFails: {},    // wrong-password counter per username
  bills: [],         // generated bills             (billing.js generateBill)
  readingEntries: [], // meter-reading inputs, including invalid attempts
  payments: [],      // payments taken by the teller (billing.js recordPayment)
  remittances: [],   // teller turns collections over to the cashier
  deposits: [],      // cashier deposits the collections in the bank
  config: {
    minimumCubicMeters: 10,      // cu.m covered by the minimum charge
    dueDays: 20,                 // days from reading date to due date
    disconnectionDays: 28,       // days from reading date to disconnection date
    nextBill: 112, nextReceipt: 1, nextRemittance: 1, nextDeposit: 1,
    rates: [
      { classification: 'Domestic/Government',  minimum: 154,    blocks: [16.5, 17.9, 19.5, null, null, null],    latePercent: 10 },
      { classification: 'Commercial/Industrial', minimum: 308,    blocks: [33, 35.8, 39, null, null, null],        latePercent: 10 },
      { classification: 'Commercial A',          minimum: 269.5,  blocks: [28.85, 31.3, 34.1, null, null, null],   latePercent: 10 },
      { classification: 'Commercial B',          minimum: 231,    blocks: [24.75, 26.85, 29.25, null, null, null], latePercent: 10 },
      { classification: 'Commercial C',          minimum: 192.5,  blocks: [20.63, 22.38, 25.3, null, null, null],  latePercent: 10 },
      { classification: 'Commercial D',          minimum: null,   blocks: [null, null, null, null, null, null],    latePercent: 10 },
      { classification: 'Bulk Sales',            minimum: null,   blocks: [null, null, null, null, null, null],    latePercent: 10 }
    ]
  }
};

/* Data saved before zones existed: every customer without a zone goes to Zone 1,
   and the old bills take the zone of their customer. */
function fixOldData(data) {
  if (!Array.isArray(data.audit)) data.audit = [];
  if (!Array.isArray(data.readingEntries)) data.readingEntries = [];
  if (!data.staff || typeof data.staff !== 'object') data.staff = {};
  if (!data.loginFails || typeof data.loginFails !== 'object') data.loginFails = {};
  data.customers = (data.customers || []).filter(c => c.account !== '021-200-103');
  (data.customers || []).forEach(c => { if (!c.zone) c.zone = '1'; });
  (data.bills || []).forEach(b => {
    if (!b.zone) { const c = data.customers.find(x => x.account === b.account); b.zone = c ? c.zone : ''; }
  });
  return data;
}

/* ---------- load / save ---------- */
let DATA = loadData();

function loadData() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return fixOldData(JSON.parse(raw));
  } catch (e) { /* storage blocked or corrupted: start fresh */ }
  return JSON.parse(JSON.stringify(DEFAULT_DATA));
}

function saveData() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(DATA));
    if (typeof cloudScheduleSave === 'function') cloudScheduleSave(DATA);
  } catch (e) {
    appAlert('Could not save the data on this device.', 'Unable to save data');
  }
}

/* ---------- audit log: one line for every important action ----------
   Append-only: no screen can edit or delete it. Kept to the latest 5,000 lines
   (export it as CSV from Settings > Audit Log to keep older ones). */
function audit(action, target = '', detail = '', ok = true, actor, role) {
  if (!DATA) return;
  DATA.audit.push({
    id: Date.now().toString(36) + DATA.audit.length + Math.random().toString(36).slice(2),
    ts: new Date().toISOString(),
    user: actor || (typeof user !== 'undefined' && user ? (user.username || user.role) : 'anonymous'),
    role: role || (typeof user !== 'undefined' && user ? user.role : '-'),
    action, target: String(target), detail: String(detail), ok
  });
  if (DATA.audit.length > 5000) DATA.audit.splice(0, DATA.audit.length - 5000);
  saveData();
}

/* ---------- administrator-only encrypted backup and restore ---------- */
const BACKUP_FORMAT = 'swd-billing-backup';
const BACKUP_KDF_ITERATIONS = 310000;

function backupBase64(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(offset, offset + 32768)));
  }
  return btoa(binary);
}

function backupFromBase64(text) {
  const binary = atob(text);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

async function backupEncryptionKey(password, salt, usages) {
  if (!window.crypto || !window.crypto.subtle) {
    throw new Error('Secure backup encryption is unavailable in this browser.');
  }
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey({
    name: 'PBKDF2',
    salt,
    iterations: BACKUP_KDF_ITERATIONS,
    hash: 'SHA-256'
  }, material, { name: 'AES-GCM', length: 256 }, false, usages);
}

async function encryptBillingBackup(payload, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await backupEncryptionKey(password, salt, ['encrypt']);
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(JSON.stringify(payload))
  );
  return JSON.stringify({
    format: BACKUP_FORMAT,
    version: 1,
    kdf: { name: 'PBKDF2-SHA-256', iterations: BACKUP_KDF_ITERATIONS, salt: backupBase64(salt) },
    cipher: { name: 'AES-GCM', iv: backupBase64(iv) },
    data: backupBase64(new Uint8Array(encrypted))
  }, null, 2);
}

async function decryptBillingBackup(envelope, password) {
  if (!envelope || envelope.format !== BACKUP_FORMAT || envelope.version !== 1
    || !envelope.kdf || envelope.kdf.name !== 'PBKDF2-SHA-256'
    || envelope.kdf.iterations !== BACKUP_KDF_ITERATIONS
    || !envelope.cipher || envelope.cipher.name !== 'AES-GCM'
    || typeof envelope.kdf.salt !== 'string' || typeof envelope.cipher.iv !== 'string'
    || typeof envelope.data !== 'string') {
    throw new Error('This encrypted backup format is not supported.');
  }
  const key = await backupEncryptionKey(password, backupFromBase64(envelope.kdf.salt), ['decrypt']);
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: backupFromBase64(envelope.cipher.iv) },
    key,
    backupFromBase64(envelope.data)
  );
  return JSON.parse(new TextDecoder().decode(decrypted));
}

async function downloadBackup() {
  if (!user || user.role !== 'admin') return appAlert('Only an administrator can create a billing backup.');
  let payload;
  try {
    await cloudFlush();
    payload = await cloudLoadAdminBackup();
  } catch (error) {
    return appAlert(error.message || 'Could not load the latest online billing records.');
  }
  const password = await requestBackupPassword();
  if (password === null) return;
  try {
    const encrypted = await encryptBillingBackup(payload, password);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([encrypted], { type: 'application/json' }));
    link.download = 'swd-cloud-backup-' + today() + '.swdbackup';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    audit('BACKUP DOWNLOADED', 'Online records backup (password protected)');
  } catch (error) {
    appAlert(error.message || 'Could not encrypt the billing backup.');
  }
}

let backupPreviewPayload = null;

function readBackupFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read the backup file.'));
    reader.readAsText(file);
  });
}

async function previewBackup(file) {
  if (!file) return;
  if (!user || user.role !== 'admin') return appAlert('Only an administrator can preview a backup.');
  if (file.size > 10 * 1024 * 1024) return appAlert('This backup file is too large to preview.');
  try {
    let payload = JSON.parse(await readBackupFile(file));
    if (payload && payload.format === BACKUP_FORMAT) {
      const password = await requestBackupPassword('open');
      if (password === null) return;
      try {
        payload = await decryptBillingBackup(payload, password);
      } catch (error) {
        if (error.message === 'This encrypted backup format is not supported.') throw error;
        throw new Error('Could not open the backup. Check the password and try again.');
      }
    }
    if (!payload || !Array.isArray(payload.customers)) {
      throw new Error('The selected file is not a valid billing backup.');
    }
    backupPreviewPayload = payload;
    $('#backupPreviewSearch').value = '';
    renderBackupPreview();
    $('#backupPreviewDialog').showModal();
  } catch (error) {
    appAlert(error.message || 'Could not open the backup file.', 'Unable to preview backup');
  }
}

function renderBackupPreview() {
  if (!backupPreviewPayload) return;
  const customers = backupPreviewPayload.customers.filter(customer =>
    customer && typeof customer === 'object' && customer.account != null
  );
  const customersByAccount = new Map(customers.map(customer => [String(customer.account), customer]));
  const addedEntries = (Array.isArray(backupPreviewPayload.audit) ? backupPreviewPayload.audit : [])
    .filter(entry => entry && typeof entry === 'object' && entry.action === 'CONSUMER ADDED');
  const foundCount = addedEntries.filter(entry => customersByAccount.has(String(entry.target || ''))).length;
  const query = $('#backupPreviewSearch').value.trim().toLowerCase();
  const matches = addedEntries
    .filter(entry => {
      const account = String(entry.target || '');
      const customer = customersByAccount.get(account);
      return `${account} ${entry.detail || ''} ${customer ? customer.name || '' : ''}`.toLowerCase().includes(query);
    })
    .sort((a, b) => String(b.ts || '').localeCompare(String(a.ts || '')));
  const visible = matches.slice(0, 300);
  $('#backupPreviewSummary').textContent =
    `Current consumers in backup: ${customers.length}. Past add events: ${addedEntries.length}. `
    + `Events linked to a current consumer: ${foundCount}; not linked: ${addedEntries.length - foundCount}.`;
  $('#backupPreviewContent').innerHTML = visible.length
    ? `<p class="mut">This is a history of past add actions, not a list of current consumers. An account may appear more than once. Open Consumers to see the current record.</p>
      <div class="tw backup-preview-table"><table><tr><th>Added at</th><th>Account number</th><th>Name in log</th><th>Current consumer name</th></tr>
        ${visible.map(entry => {
          const account = String(entry.target || '');
          const customer = customersByAccount.get(account);
          const date = entry.ts && !Number.isNaN(new Date(entry.ts).getTime())
            ? new Date(entry.ts).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' })
            : '';
          return `<tr><td>${esc(date)}</td><td>${esc(account)}</td><td>${esc(entry.detail || '')}</td>
            <td>${customer ? esc(customer.name || 'Found') : 'Not found in backup'}</td></tr>`;
        }).join('')}
      </table></div>${matches.length > visible.length ? `<p class="mut">Showing the first ${visible.length} matches. Search to narrow the results.</p>` : ''}`
    : '<p class="mut">No matching Consumer Added entries in this backup.</p>';
}

function closeBackupPreview() {
  const dialog = $('#backupPreviewDialog');
  if (dialog && dialog.open) dialog.close();
  clearBackupPreview();
}

function clearBackupPreview() {
  backupPreviewPayload = null;
  const search = $('#backupPreviewSearch');
  const content = $('#backupPreviewContent');
  const summary = $('#backupPreviewSummary');
  if (search) search.value = '';
  if (content) content.textContent = '';
  if (summary) summary.textContent = '';
}

async function restoreBackup(file) {
  if (!file) return;
  if (!user || user.role !== 'admin') return appAlert('Only an administrator can restore a billing backup.');
  try {
    await cloudLoadAdminBackup();
  } catch (error) {
    return appAlert(error.message || 'Connect as an administrator before restoring a backup.');
  }
  if (file.size > 10 * 1024 * 1024) return appAlert('This backup file is too large to restore.');
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      let data = JSON.parse(reader.result);
      let legacyUnencrypted = false;
      if (data && data.format === BACKUP_FORMAT) {
        const password = await requestBackupPassword('open');
        if (password === null) return;
        data = await decryptBillingBackup(data, password);
      } else {
        legacyUnencrypted = true;
      }
      const ok = data && ['customers', 'bills', 'payments', 'remittances', 'deposits', 'config']
        .every(key => data[key])
        && data.config.rates;
      if (!ok) throw new Error('The selected file is not a valid billing backup.');
      showAppConfirmation(
        'Restore backup?',
        `Replace the current online billing records with this backup? This affects all authorized users.${legacyUnencrypted ? ' This older file is not encrypted and may contain private consumer information.' : ''}`,
        () => {
          DATA = fixOldData(data);
          saveData();
          audit('BACKUP RESTORED', 'Records restored from a backup file');
          render();
        }
      );
    } catch (error) {
      appAlert(error.message || 'That is not a valid backup or the password is incorrect.', 'Unable to restore backup');
    }
  };
  reader.onerror = () => appAlert('Could not read the selected backup file.', 'Unable to restore backup');
  reader.readAsText(file);
}
