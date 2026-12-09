const CLOUD_SESSION_KEY = 'swd-cloud-session-v1';
const CLOUD_DRAFT_KEY = 'swd-cloud-conflict-draft-v1';
const CLOUD_OFFLINE_AUTH_KEY = 'swd-cloud-offline-auth-v1';
const CLOUD_REVIEW_DRAFT_KEY = 'swd-cloud-review-draft-v1';
const CLOUD_DATA_KEY_PREFIX = 'swd-cloud-data-v1:';
const CLOUD_PENDING_KEY_PREFIX = 'swd-cloud-pending-v1:';
const CLOUD_DRAFT_USERNAME_KEY = 'swd-cloud-conflict-user-v1';
const CLOUD_OFFLINE_BLOCK_PREFIX = 'swd-cloud-offline-block-v1:';
const CLOUD_NUMBER_RANGES_KEY = 'swd-cloud-number-ranges-v1:';
const CLOUD_DEVICE_ID_KEY = 'swd-cloud-number-device-v1';
const CLOUD_PASSWORD_HASH_ITERATIONS = 310000;
let cloudSession = null;
let cloudRevision = 0;
let cloudBasePayload = null;
let cloudWritesEnabled = false;
let cloudSaveQueue = Promise.resolve();
let cloudPendingWrites = 0;
let cloudLatestPendingPayload = null;
let cloudOfflineMode = false;
let cloudDirty = false;
let cloudSyncConflict = false;
let cloudCurrentUsername = '';
let cloudReconnectPassword = '';
let cloudSyncInProgress = false;
let cloudActiveController = null;
let cloudRetryTimer = null;
const cloudNumberReservationQueues = {
  bill: Promise.resolve(),
  receipt: Promise.resolve()
};

function cloudClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function cloudHasCustomerAccounts(expectedPayload, savedPayload) {
  if (!expectedPayload || !Array.isArray(expectedPayload.customers)
    || !savedPayload || !Array.isArray(savedPayload.customers)) return false;
  const savedAccounts = new Set(savedPayload.customers
    .filter(customer => customer && typeof customer.account === 'string')
    .map(customer => customer.account));
  return expectedPayload.customers.every(customer =>
    customer && typeof customer.account === 'string' && savedAccounts.has(customer.account));
}

function cloudHasMeterReadings(expectedPayload, savedPayload) {
  if (!expectedPayload || !Array.isArray(expectedPayload.bills)
    || !savedPayload || !Array.isArray(savedPayload.bills)
    || !Array.isArray(expectedPayload.customers) || !Array.isArray(savedPayload.customers)) return false;
  const savedBills = new Map(savedPayload.bills
    .filter(bill => bill && typeof bill.no === 'string')
    .map(bill => [bill.no, bill]));
  if (!expectedPayload.bills.every(bill => {
    if (!bill || typeof bill.no !== 'string') return false;
    const saved = savedBills.get(bill.no);
    return !!saved && saved.account === bill.account
      && saved.readingDate === bill.readingDate
      && Number(saved.present) === Number(bill.present)
      && Number(saved.previous) === Number(bill.previous);
  })) return false;

  const savedCustomers = new Map(savedPayload.customers
    .filter(customer => customer && typeof customer.account === 'string')
    .map(customer => [customer.account, customer]));
  if (!expectedPayload.customers.every(customer => {
    if (!customer || typeof customer.account !== 'string') return false;
    const saved = savedCustomers.get(customer.account);
    return !!saved && Number(saved.lastReading) >= Number(customer.lastReading);
  })) return false;

  if (!Array.isArray(expectedPayload.readingEntries)) return true;
  if (!Array.isArray(savedPayload.readingEntries)) return false;
  const savedEntries = new Map(savedPayload.readingEntries
    .filter(entry => entry && typeof entry.id === 'string')
    .map(entry => [entry.id, entry]));
  return expectedPayload.readingEntries.every(entry => {
    if (!entry || typeof entry.id !== 'string') return false;
    const saved = savedEntries.get(entry.id);
    return !!saved && saved.account === entry.account
      && saved.reading === entry.reading
      && saved.status === entry.status
      && saved.billNo === entry.billNo;
  });
}

function cloudHasRoleRecords(expectedPayload, savedPayload, role = user && user.role) {
  const recordKeys = {
    bills: 'no',
    readingEntries: 'id',
    payments: 'or',
    remittances: 'id',
    deposits: 'id'
  };
  const writableArrays = {
    admin: Object.keys(recordKeys),
    reader: ['bills', 'readingEntries'],
    teller: ['bills', 'payments', 'remittances'],
    cashier: ['remittances', 'deposits']
  };
  const keys = writableArrays[role];
  if (!keys) return false;
  return keys.every(key => {
    if (!Array.isArray(expectedPayload[key]) || !Array.isArray(savedPayload[key])) return false;
    const recordKey = recordKeys[key];
    const savedIds = new Set(savedPayload[key]
      .filter(record => record && record[recordKey] != null)
      .map(record => String(record[recordKey])));
    return expectedPayload[key].every(record =>
      record && record[recordKey] != null && savedIds.has(String(record[recordKey])));
  });
}

function cloudHasSyncedData(expectedPayload, savedPayload, role) {
  return cloudHasCustomerAccounts(expectedPayload, savedPayload)
    && cloudHasMeterReadings(expectedPayload, savedPayload)
    && cloudHasRoleRecords(expectedPayload, savedPayload, role);
}

function cloudPreserveUnconfirmedLocalRecords(remotePayload) {
  if (cloudHasSyncedData(DATA, remotePayload)) return false;
  cloudScheduleSave(DATA);
  return true;
}

function cloudBase64(bytes) {
  return btoa(String.fromCharCode.apply(null, Array.from(bytes)));
}

function cloudFromBase64(text) {
  return Uint8Array.from(atob(text), character => character.charCodeAt(0));
}

async function cloudPasswordHash(password, salt) {
  if (!window.crypto || !window.crypto.subtle) throw new Error('Offline sign-in is unavailable in this browser. Connect to the internet and try again.');
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2',
    salt,
    iterations: CLOUD_PASSWORD_HASH_ITERATIONS,
    hash: 'SHA-256'
  }, key, 256);
  return new Uint8Array(bits);
}

function cloudOfflineAccounts() {
  try {
    const accounts = JSON.parse(localStorage.getItem(CLOUD_OFFLINE_AUTH_KEY) || '{}');
    return accounts && typeof accounts === 'object' && !Array.isArray(accounts) ? accounts : {};
  } catch (e) {
    throw new Error('Could not read the saved sign-in details on this device.');
  }
}

function cloudPendingKey(username) {
  return CLOUD_PENDING_KEY_PREFIX + username;
}

function cloudReadPending(username) {
  try {
    return JSON.parse(localStorage.getItem(cloudPendingKey(username)) || 'null');
  } catch (e) {
    throw new Error('Could not open changes waiting to be sent.');
  }
}

function cloudStoreLocalData(username, payload) {
  localStorage.setItem(CLOUD_DATA_KEY_PREFIX + username, JSON.stringify(payload));
}

function cloudStorePending(username, payload, baseRevision, basePayload, conflict = cloudSyncConflict) {
  localStorage.setItem(cloudPendingKey(username), JSON.stringify({
    payload,
    baseRevision,
    basePayload: cloudClone(basePayload),
    conflict
  }));
  cloudStoreLocalData(username, payload);
}

function cloudClearPending(username) {
  localStorage.removeItem(cloudPendingKey(username));
  if (username === cloudCurrentUsername) cloudSyncConflict = false;
}

function cloudClearResolvedDraft(username, payload) {
  if (localStorage.getItem(CLOUD_DRAFT_USERNAME_KEY) !== username) return;
  try {
    if (JSON.stringify(JSON.parse(localStorage.getItem(CLOUD_DRAFT_KEY))) !== JSON.stringify(payload)) return;
  } catch (error) {
    return;
  }
  localStorage.removeItem(CLOUD_DRAFT_KEY);
  localStorage.removeItem(CLOUD_DRAFT_USERNAME_KEY);
  localStorage.removeItem(CLOUD_REVIEW_DRAFT_KEY);
}

function cloudStableValue(value) {
  if (Array.isArray(value)) return value.map(cloudStableValue);
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((result, key) => {
      result[key] = cloudStableValue(value[key]);
      return result;
    }, {});
  }
  return value;
}

function cloudSameValue(left, right) {
  return JSON.stringify(cloudStableValue(left)) === JSON.stringify(cloudStableValue(right));
}

function cloudDraftIsContained(draft, online) {
  if (!draft || !online || !Array.isArray(draft.customers) || !Array.isArray(online.customers)) return false;
  const keyedArrays = {
    customers: 'account',
    bills: 'no',
    readingEntries: 'id',
    payments: 'or',
    remittances: 'id',
    deposits: 'id',
    audit: 'id'
  };
  for (const key of Object.keys(keyedArrays)) {
    if (!Array.isArray(draft[key]) || !Array.isArray(online[key])) return false;
    const recordKey = keyedArrays[key];
    const onlineRecords = new Map(online[key]
      .filter(record => record && typeof record === 'object' && record[recordKey] != null)
      .map(record => [String(record[recordKey]), record]));
    if (!draft[key].every(record => {
      if (!record || typeof record !== 'object' || record[recordKey] == null) return false;
      const saved = onlineRecords.get(String(record[recordKey]));
      return !!saved && cloudSameValue(record, saved);
    })) return false;
  }
  return cloudSameValue(draft.config, online.config)
    && cloudSameValue(draft.staff || {}, online.staff || {})
    && cloudSameValue(draft.loginFails || {}, online.loginFails || {});
}

async function cloudSyncSavedConsumerAdds(username, result) {
  if (!user || user.role !== 'admin' || !result.state
    || localStorage.getItem(CLOUD_DRAFT_USERNAME_KEY) !== username) return;
  let draft;
  try {
    draft = JSON.parse(localStorage.getItem(CLOUD_DRAFT_KEY) || 'null');
  } catch (error) {
    return;
  }
  if (!draft || !Array.isArray(draft.customers) || !Array.isArray(draft.audit)) return;

  const onlinePayload = result.state.payload;
  if (!onlinePayload || !Array.isArray(onlinePayload.customers) || !Array.isArray(onlinePayload.audit)) return;
  const onlineCustomers = new Map(onlinePayload.customers
    .filter(customer => customer && typeof customer.account === 'string')
    .map(customer => [customer.account, customer]));
  const addedAccounts = new Set(draft.audit
    .filter(entry => entry && entry.user === username && entry.action === 'CONSUMER ADDED')
    .map(entry => String(entry.target || '')));
  const newCustomers = [];
  const conflictingAccounts = new Set();
  const seenAccounts = new Set();
  for (const customer of draft.customers) {
    if (!customer || typeof customer.account !== 'string' || seenAccounts.has(customer.account)) return;
    seenAccounts.add(customer.account);
    const onlineCustomer = onlineCustomers.get(customer.account);
    if (!onlineCustomer && addedAccounts.has(customer.account)) newCustomers.push(customer);
    else if (onlineCustomer && !cloudSameValue(customer, onlineCustomer)
      && addedAccounts.has(customer.account)) conflictingAccounts.add(customer.account);
  }

  const merged = cloudClone(onlinePayload);
  merged.customers.push(...newCustomers);
  const onlineAuditIds = new Set(merged.audit
    .filter(entry => entry && entry.id != null)
    .map(entry => String(entry.id)));
  const newAudit = draft.audit.filter(entry =>
    entry && typeof entry === 'object' && entry.id != null
      && !onlineAuditIds.has(String(entry.id))
      && !(entry.action === 'CONSUMER ADDED' && conflictingAccounts.has(String(entry.target || '')))
  );
  if (!newCustomers.length && !newAudit.length) {
    if (cloudDraftIsContained(draft, onlinePayload)) {
      cloudClearResolvedDraft(username, draft);
      const pending = cloudReadPending(username);
      if (pending && cloudDraftIsContained(pending.payload, onlinePayload)) cloudClearPending(username);
      localStorage.removeItem(CLOUD_OFFLINE_BLOCK_PREFIX + username);
      cloudUpdateOfflineRevision(username, onlinePayload, Number(result.state.revision));
    }
    return;
  }
  merged.audit.push(...newAudit);
  if (merged.audit.length > 5000) merged.audit.splice(0, merged.audit.length - 5000);
  const saved = await cloudSaveState(merged, Number(result.state.revision), onlinePayload);
  if (!saved.state || !cloudHasCustomerAccounts(merged, saved.state.payload)) {
    throw new Error('The online system has not confirmed the saved consumers yet.');
  }
  result.state = saved.state;
  if (cloudDraftIsContained(draft, saved.state.payload)) {
    cloudClearResolvedDraft(username, draft);
    const pending = cloudReadPending(username);
    if (pending && cloudDraftIsContained(pending.payload, saved.state.payload)) cloudClearPending(username);
    localStorage.removeItem(CLOUD_OFFLINE_BLOCK_PREFIX + username);
  }
  cloudUpdateOfflineRevision(username, saved.state.payload, Number(saved.state.revision));
}

function cloudBlockOffline(username) {
  if (username) localStorage.setItem(CLOUD_OFFLINE_BLOCK_PREFIX + username, '1');
}

async function cloudRememberOfflineLogin(profile, password, payload, revision, preservePending = false) {
  const accounts = cloudOfflineAccounts();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await cloudPasswordHash(password, salt);
  accounts[profile.username] = {
    username: profile.username,
    fullName: profile.full_name,
    role: profile.role,
    assignedZones: Array.isArray(profile.assigned_zones) ? profile.assigned_zones : [],
    salt: cloudBase64(salt),
    passwordHash: cloudBase64(hash),
    revision
  };
  localStorage.setItem(CLOUD_OFFLINE_AUTH_KEY, JSON.stringify(accounts));
  let draftMatchesCloud = false;
  const savedDraftUsername = localStorage.getItem(CLOUD_DRAFT_USERNAME_KEY);
  if (localStorage.getItem(CLOUD_DRAFT_USERNAME_KEY) === profile.username) {
    try {
      draftMatchesCloud = JSON.stringify(JSON.parse(localStorage.getItem(CLOUD_DRAFT_KEY)))
        === JSON.stringify(payload);
    } catch (error) {
      draftMatchesCloud = false;
    }
    if (draftMatchesCloud) {
      localStorage.removeItem(CLOUD_DRAFT_KEY);
      localStorage.removeItem(CLOUD_DRAFT_USERNAME_KEY);
      localStorage.removeItem(CLOUD_REVIEW_DRAFT_KEY);
    }
  }
  const unresolvedDraftForUser = !!localStorage.getItem(CLOUD_DRAFT_KEY)
    && (!savedDraftUsername || savedDraftUsername === profile.username);
  if (!unresolvedDraftForUser) {
    localStorage.removeItem(CLOUD_OFFLINE_BLOCK_PREFIX + profile.username);
  }
  cloudStoreLocalData(profile.username, payload);
  if ((!unresolvedDraftForUser || draftMatchesCloud) && !preservePending) {
    cloudClearPending(profile.username);
  }
}

function cloudUpdateOfflineRevision(username, payload, revision) {
  const accounts = cloudOfflineAccounts();
  if (accounts[username]) {
    accounts[username].revision = revision;
    localStorage.setItem(CLOUD_OFFLINE_AUTH_KEY, JSON.stringify(accounts));
  }
  cloudStoreLocalData(username, payload);
}

async function cloudOfflineSignIn(username, password) {
  const draftUsername = localStorage.getItem(CLOUD_DRAFT_USERNAME_KEY);
  if (localStorage.getItem(CLOUD_DRAFT_KEY) && (!draftUsername || draftUsername === username)) {
    throw new Error('Saved changes are protected on this device. Connect to the internet and sign in as an administrator to open Settings > Backup.');
  }
  if (localStorage.getItem(CLOUD_OFFLINE_BLOCK_PREFIX + username)) {
    throw new Error('Sign in while connected to the internet before using this account without internet again.');
  }
  const cached = cloudOfflineAccounts()[username];
  if (!cached) {
    throw new Error('This device has no saved sign-in yet. Connect to the internet and sign in first.');
  }
  const salt = cloudFromBase64(cached.salt);
  const expected = cloudFromBase64(cached.passwordHash);
  const actual = await cloudPasswordHash(password, salt);
  let difference = actual.length ^ expected.length;
  for (let i = 0; i < Math.min(actual.length, expected.length); i++) difference |= actual[i] ^ expected[i];
  if (difference !== 0) throw new Error('Username or password is incorrect.');

  const pending = cloudReadPending(username);
  let payload;
  if (pending) {
    payload = pending.payload;
  } else {
    try {
      payload = JSON.parse(localStorage.getItem(CLOUD_DATA_KEY_PREFIX + username) || 'null');
    } catch (e) {
      throw new Error('Could not open the saved billing records on this device.');
    }
  }
  if (!payload || !Array.isArray(payload.customers) || !payload.config) {
    throw new Error('No billing records are saved on this device yet. Connect to the internet and sign in first.');
  }
  return {
    profile: {
      username: cached.username,
      full_name: cached.fullName,
      role: cached.role,
      assigned_zones: Array.isArray(cached.assignedZones) ? cached.assignedZones : []
    },
    payload,
    basePayload: pending && pending.basePayload ? pending.basePayload : payload,
    revision: pending ? Number(pending.baseRevision) : Number(cached.revision),
    dirty: !!pending,
    conflict: !!(pending && pending.conflict)
  };
}

function cloudRestoreOfflineSession(username) {
  const draftUsername = localStorage.getItem(CLOUD_DRAFT_USERNAME_KEY);
  if (localStorage.getItem(CLOUD_DRAFT_KEY) && (!draftUsername || draftUsername === username)) {
    throw new Error('Saved changes are protected on this device. Connect to the internet and sign in as an administrator to open Settings > Backup.');
  }
  if (localStorage.getItem(CLOUD_OFFLINE_BLOCK_PREFIX + username)) {
    throw new Error('Sign in while connected to the internet before using this account without internet again.');
  }
  const cached = cloudOfflineAccounts()[username];
  if (!cached) {
    throw new Error('This device has no saved sign-in yet. Connect to the internet and sign in first.');
  }
  const pending = cloudReadPending(username);
  let payload;
  if (pending) {
    payload = pending.payload;
  } else {
    try {
      payload = JSON.parse(localStorage.getItem(CLOUD_DATA_KEY_PREFIX + username) || 'null');
    } catch (e) {
      throw new Error('Could not open the saved billing records on this device.');
    }
  }
  if (!payload || !Array.isArray(payload.customers) || !payload.config) {
    throw new Error('No billing records are saved on this device yet. Connect to the internet and sign in first.');
  }
  return {
    profile: {
      username: cached.username,
      full_name: cached.fullName,
      role: cached.role,
      assigned_zones: Array.isArray(cached.assignedZones) ? cached.assignedZones : []
    },
    payload,
    basePayload: pending && pending.basePayload ? pending.basePayload : payload,
    revision: pending ? Number(pending.baseRevision) : Number(cached.revision),
    dirty: !!pending,
    conflict: !!(pending && pending.conflict)
  };
}

async function cloudResolvePendingState(username, result) {
  const pending = cloudReadPending(username);
  if (!pending) return result;
  if (!result.state) {
    result.localPending = {
      payload: pending.payload,
      basePayload: pending.basePayload || pending.payload,
      revision: Number(pending.baseRevision) || 0,
      conflict: !!pending.conflict
    };
    result.state = {
      payload: pending.payload,
      revision: result.localPending.revision
    };
    return result;
  }
  const remoteRevision = Number(result.state.revision);
  const baseRevision = Number(pending.baseRevision);
  if (JSON.stringify(result.state.payload) === JSON.stringify(pending.payload)) {
    cloudRevision = remoteRevision;
    cloudBasePayload = cloudClone(result.state.payload);
    cloudUpdateOfflineRevision(username, result.state.payload, remoteRevision);
    cloudClearPending(username);
    cloudClearResolvedDraft(username, pending.payload);
    return result;
  }
  const keepPendingLocally = (basePayload, revision, conflict = false) => {
    if (conflict) {
      cloudStorePending(username, pending.payload, pending.baseRevision, pending.basePayload, true);
    }
    result.localPending = {
      payload: pending.payload,
      basePayload: cloudClone(basePayload),
      revision,
      conflict
    };
    result.state = { payload: pending.payload, revision };
    return result;
  };
  if (pending.conflict) {
    if (cloudHasSyncedData(pending.payload, result.state.payload, result.profile && result.profile.role)) {
      cloudRevision = remoteRevision;
      cloudBasePayload = cloudClone(result.state.payload);
      cloudUpdateOfflineRevision(username, result.state.payload, remoteRevision);
      cloudClearPending(username);
      cloudClearResolvedDraft(username, pending.payload);
      return result;
    }
    return keepPendingLocally(pending.basePayload || result.state.payload, remoteRevision, true);
  }
  const basePayload = pending.basePayload
    || (remoteRevision === baseRevision ? result.state.payload : null);
  if (!basePayload) {
    return keepPendingLocally(result.state.payload, remoteRevision, true);
  }
  const onlineBasePayload = cloudClone(result.state.payload);
  try {
    const saved = await cloudSaveState(pending.payload, baseRevision, basePayload);
    if (!saved.state || !cloudHasSyncedData(
      pending.payload,
      saved.state.payload,
      result.profile && result.profile.role
    )) {
      const currentPayload = saved.state && saved.state.payload || onlineBasePayload;
      const currentRevision = saved.state ? Number(saved.state.revision) : remoteRevision;
      return keepPendingLocally(currentPayload, currentRevision);
    }
    result.state = {
      payload: saved.state.payload,
      revision: Number(saved.state.revision)
    };
  } catch (error) {
    if (error.status === 409) {
      const latest = error.latest;
      if (latest && latest.payload && Array.isArray(latest.payload.customers)
        && Number.isFinite(Number(latest.revision))) {
        return keepPendingLocally(latest.payload, Number(latest.revision), true);
      }
      return keepPendingLocally(onlineBasePayload, remoteRevision, true);
    }
    throw error;
  }
  cloudRevision = Number(result.state.revision);
  cloudBasePayload = cloudClone(result.state.payload);
  cloudUpdateOfflineRevision(username, result.state.payload, cloudRevision);
  cloudClearPending(username);
  cloudClearResolvedDraft(username, pending.payload);
  return result;
}

function cloudUpdateSavingState() {
  const app = document.getElementById('app');
  if (app) app.classList.toggle('cloud-saving',
    cloudPendingWrites > 0 || (cloudSyncInProgress && cloudDirty && !cloudOfflineMode));
  const status = document.getElementById('cloudStatus');
  if (!status) return;
  if (cloudSyncConflict) {
    status.textContent = 'Some changes are saved on this device but conflict with online records. Ask an administrator to review them.';
    return;
  }
  if (localStorage.getItem(CLOUD_DRAFT_KEY)) {
    status.textContent = 'Some saved changes need attention. Open Settings > Backup.';
    return;
  }
  status.textContent = !navigator.onLine
    ? (cloudDirty ? 'Saved on this device. Waiting for internet.' : 'No internet. Showing saved records.')
    : cloudOfflineMode
      ? 'Saved on this device. Trying again online.'
      : cloudDirty ? 'Sending changes online…' : 'All changes saved online.';
}

async function cloudHandleChangedStaffAccount(profile, state, basePayload) {
  const username = cloudCurrentUsername;
  const pending = cloudDirty ? cloudClone(cloudLatestPendingPayload || DATA) : null;
  if (pending && !state) {
    cloudEndSessionWithDraft(
      pending,
      'Your staff account changed, and no billing records are available online to update. Your changes are saved on this device. Sign in as an administrator to open Settings > Backup.',
      true
    );
    return;
  }
  if (pending) {
    try {
      const saved = await cloudSaveState(pending, cloudRevision, basePayload);
      const revision = Number(saved.state.revision);
      const payload = saved.state.payload;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      cloudUpdateOfflineRevision(username, payload, revision);
      cloudClearPending(username);
      cloudEndSessionWithDraft(
        pending,
        `Your staff account changed${profile && profile.role ? ` to ${profile.role}` : ''}. Changes allowed for your updated account were sent. The original copy remains on this device; an administrator can create an encrypted copy in Settings > Backup.`,
        true
      );
    } catch (error) {
      cloudEndSessionWithDraft(
        pending,
        `${error.message || 'Your staff account changed.'} Your changes are saved on this device; an administrator can create an encrypted copy in Settings > Backup.`,
        true
      );
    }
    return;
  }
  cloudBlockOffline(username);
  cloudClearSession();
  user = null;
  saveSession();
  loginError = 'Account updated. Please log in again.';
  render();
}

function cloudConfig() {
  const config = window.SWD_CLOUD_CONFIG;
  if (!config || !config.supabaseUrl || !config.publishableKey) {
    throw new Error('The app is not set up to connect. Please contact the administrator.');
  }
  return config;
}

function cloudMessage(body, fallback) {
  if (body && typeof body.message === 'string') return body.message;
  if (body && typeof body.error_description === 'string') return body.error_description;
  if (body && typeof body.error === 'string') return body.error;
  return fallback;
}

function cloudSaveSession(session) {
  cloudSession = {
    accessToken: session.access_token,
    refreshToken: session.refresh_token,
    expiresAt: Date.now() + Number(session.expires_in || 3600) * 1000
  };
  sessionStorage.setItem(CLOUD_SESSION_KEY, JSON.stringify(cloudSession));
}

function cloudReadSession() {
  if (cloudSession) return cloudSession;
  try {
    cloudSession = JSON.parse(sessionStorage.getItem(CLOUD_SESSION_KEY) || 'null');
  } catch (e) {
    cloudSession = null;
  }
  return cloudSession;
}

function cloudClearSession() {
  cloudSession = null;
  cloudWritesEnabled = false;
  cloudBasePayload = null;
  cloudRevision = 0;
  cloudOfflineMode = false;
  cloudDirty = false;
  cloudSyncConflict = false;
  cloudCurrentUsername = '';
  cloudReconnectPassword = '';
  cloudLatestPendingPayload = null;
  cloudSyncInProgress = false;
  if (cloudRetryTimer) window.clearTimeout(cloudRetryTimer);
  cloudRetryTimer = null;
  sessionStorage.removeItem(CLOUD_SESSION_KEY);
  cloudUpdateSavingState();
}

async function cloudAuthRequest(path, body) {
  const config = cloudConfig();
  let response;
  try {
    response = await fetch(config.supabaseUrl + '/auth/v1/' + path, {
      method: 'POST',
      headers: {
        apikey: config.publishableKey,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });
  } catch (error) {
    error.code = 'NETWORK_ERROR';
    throw error;
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(cloudMessage(result, 'Unable to log in. Please check your details and try again.'));
    error.status = response.status;
    throw error;
  }
  return result;
}

async function cloudSignIn(username, password) {
  const email = username + '@swd-billing.invalid';
  const session = await cloudAuthRequest('token?grant_type=password', { email, password });
  cloudSaveSession(session);
  return session;
}

async function cloudAccessToken() {
  let session = cloudReadSession();
  if (!session) throw new Error('Your sign-in has expired. Please sign in again.');
  if (session.expiresAt - Date.now() < 60000) {
    const refreshed = await cloudAuthRequest('token?grant_type=refresh_token', {
      refresh_token: session.refreshToken
    });
    cloudSaveSession(refreshed);
    session = cloudSession;
  }
  return session.accessToken;
}

async function cloudInvoke(body) {
  const config = cloudConfig();
  const token = await cloudAccessToken();
  const controller = new AbortController();
  cloudActiveController = controller;
  const timeout = window.setTimeout(() => controller.abort(), 20000);
  try {
    let response;
    try {
      response = await fetch(config.supabaseUrl + '/functions/v1/billing-state', {
        method: 'POST',
        headers: {
          apikey: config.publishableKey,
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body),
        signal: controller.signal
      });
    } catch (error) {
      error.code = 'NETWORK_ERROR';
      throw error;
    }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(cloudMessage(result, 'Could not load billing records. Check your internet connection and try again.'));
      error.status = response.status;
      error.latest = result.latest || null;
      throw error;
    }
    return result;
  } finally {
    window.clearTimeout(timeout);
    if (cloudActiveController === controller) cloudActiveController = null;
  }
}

async function cloudLoadState() {
  const result = await cloudInvoke({ action: 'load' });
  cloudRevision = result.state ? Number(result.state.revision) : 0;
  cloudBasePayload = result.state ? result.state.payload : null;
  return result;
}

async function cloudLoadAdminBackup() {
  if (!user || user.role !== 'admin') {
    throw new Error('Only an administrator can create a billing backup.');
  }
  if (!navigator.onLine || !cloudWritesEnabled) {
    throw new Error('Connect to the internet and sign in as an administrator before creating a cloud backup.');
  }
  await cloudFlush();
  if (cloudDirty || cloudPendingWrites) {
    throw new Error('Wait until all changes are saved online before creating a backup.');
  }
  const result = await cloudInvoke({ action: 'load' });
  if (!result.profile || result.profile.username !== user.username || result.profile.role !== 'admin') {
    throw new Error('Administrator access could not be confirmed. Sign in again and try once more.');
  }
  if (!result.state || !result.state.payload) {
    throw new Error('There are no online billing records to back up.');
  }
  return result.state.payload;
}

async function cloudGetRevision() {
  return cloudInvoke({ action: 'revision' });
}

async function cloudSaveState(payload, expectedRevision, basePayload) {
  return cloudInvoke({ action: 'save', payload, expectedRevision, basePayload });
}

async function cloudCreateStaffAccount(staff) {
  return cloudInvoke({ action: 'create-staff', ...staff });
}

async function cloudListStaffAccounts() {
  return cloudInvoke({ action: 'list-staff' });
}

async function cloudUpdateStaffAccount(currentUsername, newUsername, fullName, role, assignedZones) {
  return cloudInvoke({ action: 'update-staff', currentUsername, newUsername, fullName, role, assignedZones });
}

function cloudNumberDeviceId() {
  let deviceId;
  try {
    deviceId = localStorage.getItem(CLOUD_DEVICE_ID_KEY);
    if (!deviceId || !/^[a-zA-Z0-9._-]{8,100}$/.test(deviceId)) {
      deviceId = crypto.randomUUID
        ? crypto.randomUUID()
        : Array.from(crypto.getRandomValues(new Uint8Array(16)))
          .map(value => value.toString(16).padStart(2, '0')).join('');
      localStorage.setItem(CLOUD_DEVICE_ID_KEY, deviceId);
    }
  } catch (error) {
    throw new Error('Could not save this device identity. Allow site storage before preparing offline numbers.');
  }
  return deviceId;
}

function cloudReadNumberRanges(deviceId = cloudNumberDeviceId()) {
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(CLOUD_NUMBER_RANGES_KEY + deviceId) || '{"bill":[],"receipt":[]}');
  } catch (error) {
    throw new Error('Could not read the reserved number range saved on this device.');
  }
  if (!saved || !Array.isArray(saved.bill) || !Array.isArray(saved.receipt)) {
    throw new Error('The saved number range on this device is incomplete. Connect to Wi-Fi and sign in again.');
  }
  for (const kind of ['bill', 'receipt']) {
    for (const range of saved[kind]) {
      if (!range || !Number.isSafeInteger(range.next) || !Number.isSafeInteger(range.end)
        || range.next < 1 || range.end < range.next) {
        throw new Error('The saved number range on this device is invalid. Contact the administrator.');
      }
    }
  }
  return saved;
}

function cloudWriteNumberRanges(deviceId, ranges) {
  try {
    localStorage.setItem(CLOUD_NUMBER_RANGES_KEY + deviceId, JSON.stringify(ranges));
  } catch (error) {
    throw new Error('Could not save reserved numbers on this device. Free up some space before creating bills or receipts.');
  }
}

function cloudAvailableNumberCount(ranges) {
  return ranges.reduce((total, range) => total + range.end - range.next + 1, 0);
}

function cloudWithNumberLock(kind, deviceId, operation) {
  if (!navigator.locks || typeof navigator.locks.request !== 'function') {
    throw new Error('This browser cannot safely share reserved numbers between open tabs. Use an up-to-date Chrome or Edge browser.');
  }
  return navigator.locks.request(`${CLOUD_NUMBER_RANGES_KEY}${deviceId}:${kind}`, { mode: 'exclusive' }, operation);
}

async function cloudEnsureNumberRange(kind, required = 1) {
  if (!cloudWritesEnabled || !required) return;
  if (!['bill', 'receipt'].includes(kind) || !Number.isSafeInteger(required) || required < 1) {
    throw new Error('Could not prepare the required numbers.');
  }
  const deviceId = cloudNumberDeviceId();
  const run = async () => {
    const ranges = cloudReadNumberRanges(deviceId);
    while (cloudAvailableNumberCount(ranges[kind]) < required) {
      if (!navigator.onLine) {
        throw new Error(`No prepared ${kind === 'bill' ? 'bill' : 'receipt'} numbers remain on this device. Connect to Wi-Fi while signed in to prepare more.`);
      }
      const result = await cloudInvoke({ action: 'reserve-number-range', kind, deviceId });
      if (result.kind !== kind || !Number.isSafeInteger(result.start) || !Number.isSafeInteger(result.end)
        || result.start < 1 || result.end - result.start !== 999) {
        throw new Error('The online service did not confirm a valid number range. Try again.');
      }
      ranges[kind].push({ next: result.start, end: result.end });
      cloudWriteNumberRanges(deviceId, ranges);
    }
  };
  const previous = cloudNumberReservationQueues[kind];
  const current = previous.then(
    () => cloudWithNumberLock(kind, deviceId, run),
    () => cloudWithNumberLock(kind, deviceId, run)
  );
  cloudNumberReservationQueues[kind] = current.catch(() => {});
  return current;
}

async function cloudWarmNumberRanges() {
  if (!cloudWritesEnabled || !user || !navigator.onLine) return;
  const kinds = user.role === 'admin'
    ? ['bill', 'receipt']
    : user.role === 'reader'
      ? ['bill']
      : user.role === 'teller'
        ? ['receipt']
        : [];
  await Promise.all(kinds.map(kind => cloudEnsureNumberRange(kind, 100)));
}

function cloudWarmNumberRangesWithNotice() {
  cloudWarmNumberRanges().catch(error => {
    if (user && cloudWritesEnabled) {
      appAlert(error.message || 'Could not prepare numbers for offline use.', 'Number preparation');
    }
  });
}

async function cloudTakeReservedNumber(kind) {
  if (!cloudWritesEnabled) return null;
  const deviceId = cloudNumberDeviceId();
  return cloudWithNumberLock(kind, deviceId, () => {
    const ranges = cloudReadNumberRanges(deviceId);
    while (ranges[kind].length && ranges[kind][0].next > ranges[kind][0].end) ranges[kind].shift();
    if (!ranges[kind].length) {
      throw new Error(`No prepared ${kind === 'bill' ? 'bill' : 'receipt'} numbers remain on this device. Connect to Wi-Fi while signed in to prepare more.`);
    }
    const number = ranges[kind][0].next;
    ranges[kind][0].next += 1;
    if (ranges[kind][0].next > ranges[kind][0].end) ranges[kind].shift();
    cloudWriteNumberRanges(deviceId, ranges);
    return number;
  });
}

async function cloudSetStaffActive(username, active) {
  return cloudInvoke({ action: 'set-staff-active', username, active });
}

async function cloudDeleteStaffAccount(username) {
  return cloudInvoke({ action: 'delete-staff', username });
}

async function cloudMarkOwnPasswordChanged() {
  return cloudInvoke({ action: 'mark-password-changed' });
}

async function cloudChangePassword(currentPassword, newPassword) {
  if (newPassword.length < 8 || newPassword.length > 64) {
    throw new Error('Password must be 8–64 characters.');
  }
  const session = cloudReadSession();
  if (!session) throw new Error('Your sign-in has expired. Please sign in again.');
  const username = user && user.username;
  if (!username) throw new Error('Could not find your account. Please sign in again.');
  const verifiedSession = await cloudAuthRequest('token?grant_type=password', {
    email: username + '@swd-billing.invalid',
    password: currentPassword
  });
  cloudSaveSession(verifiedSession);
  const config = cloudConfig();
  const token = await cloudAccessToken();
  const response = await fetch(config.supabaseUrl + '/auth/v1/user', {
    method: 'PUT',
    headers: {
      apikey: config.publishableKey,
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ password: newPassword })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(cloudMessage(result, 'Could not change your password. Please try again.'));
}

function cloudEnableWrites(payload, revision, username, offline = false, dirty = false, password = '', basePayload = payload, conflict = false) {
  cloudBasePayload = cloudClone(basePayload);
  cloudRevision = revision;
  cloudCurrentUsername = username;
  cloudOfflineMode = offline;
  cloudDirty = dirty;
  cloudSyncConflict = conflict;
  cloudReconnectPassword = password;
  cloudLatestPendingPayload = dirty ? cloudClone(payload) : null;
  cloudWritesEnabled = true;
  cloudUpdateSavingState();
  if (navigator.onLine && localStorage.getItem(CLOUD_DRAFT_KEY)) cloudScheduleRetry();
}

async function cloudDownloadPendingDraft() {
  const draft = localStorage.getItem(CLOUD_DRAFT_KEY);
  if (!draft) return;
  try {
    await cloudLoadAdminBackup();
  } catch (error) {
    if (typeof appAlert === 'function') appAlert(error.message || 'Could not open the saved changes.');
    return;
  }
  const password = await requestBackupPassword();
  if (password === null) return;
  let encrypted;
  try {
    encrypted = await encryptBillingBackup(JSON.parse(draft), password);
  } catch (error) {
    appAlert(error.message || 'Could not encrypt the saved changes.');
    return;
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([encrypted], { type: 'application/json' }));
  link.download = 'swd-saved-changes-' + new Date().toISOString().slice(0, 10) + '.swdbackup';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  audit('SAVED CHANGES BACKED UP', localStorage.getItem(CLOUD_DRAFT_USERNAME_KEY) || 'unknown');
}

function cloudFlush() {
  return cloudSaveQueue;
}

function cloudEndSessionWithDraft(payload, message, keepDraftForReview = false) {
  let draftSaved = false;
  try {
    localStorage.setItem(CLOUD_DRAFT_KEY, JSON.stringify(payload));
    localStorage.setItem(CLOUD_DRAFT_USERNAME_KEY, cloudCurrentUsername);
    if (keepDraftForReview) localStorage.setItem(CLOUD_REVIEW_DRAFT_KEY, '1');
    cloudBlockOffline(cloudCurrentUsername);
    draftSaved = true;
  } catch (e) {
    draftSaved = false;
  }
  cloudClearSession();
  if (typeof user !== 'undefined') {
    user = null;
    if (typeof saveSession === 'function') saveSession();
  }
  loginError = draftSaved
    ? message
    : message + ' The app could not keep a copy of your changes. Do not close this page until you save them somewhere safe.';
  if (typeof render === 'function') render();
}

function cloudKeepChangesForReview(payload) {
  cloudSyncConflict = true;
  cloudOfflineMode = true;
  cloudDirty = true;
  cloudLatestPendingPayload = cloudClone(payload);
  try {
    cloudStorePending(
      cloudCurrentUsername,
      cloudLatestPendingPayload,
      cloudRevision,
      cloudBasePayload || cloudLatestPendingPayload,
      true
    );
  } catch (storageError) {
    appAlert('Your changes could not be saved for later. Do not close this app until you have copied them somewhere safe.', 'Unable to save changes');
  }
  cloudUpdateSavingState();
}

function cloudHandleOffline() {
  if (!cloudWritesEnabled || typeof DATA === 'undefined') return;
  cloudOfflineMode = true;
  if (cloudActiveController) cloudActiveController.abort();
  cloudUpdateSavingState();
}

function cloudScheduleSave(payload) {
  if (!cloudWritesEnabled) return;
  const snapshot = cloudClone(payload);
  cloudLatestPendingPayload = snapshot;
  cloudDirty = true;
  try {
    cloudStorePending(cloudCurrentUsername, snapshot, cloudRevision, cloudBasePayload || snapshot);
  } catch (error) {
    cloudOfflineMode = true;
    appAlert('Could not save your changes on this device for later. Free up some space before continuing.', 'Unable to save changes');
    cloudUpdateSavingState();
    return;
  }
  cloudUpdateSavingState();
  if (cloudSyncConflict) return;
  if (!navigator.onLine || cloudOfflineMode) return;
  cloudPendingWrites += 1;
  cloudUpdateSavingState();
  cloudSaveQueue = cloudSaveQueue.then(async () => {
    if (!cloudWritesEnabled || cloudOfflineMode || !navigator.onLine) return;
    try {
      const basePayload = cloudClone(cloudBasePayload || snapshot);
      const result = await cloudSaveState(snapshot, cloudRevision, basePayload);
      if (!result.state || !cloudHasSyncedData(snapshot, result.state.payload)) {
        const error = new Error('The online system has not confirmed all your changes. They are saved on this device and will be retried.');
        error.code = 'RECORDS_NOT_CONFIRMED';
        throw error;
      }
      cloudRevision = Number(result.state.revision);
      cloudBasePayload = cloudClone(result.state.payload || snapshot);
      if (JSON.stringify(cloudLatestPendingPayload) === JSON.stringify(snapshot)) {
        DATA = fixOldData(cloudBasePayload);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(DATA));
        cloudUpdateOfflineRevision(cloudCurrentUsername, DATA, cloudRevision);
        cloudDirty = false;
        cloudLatestPendingPayload = null;
        cloudClearPending(cloudCurrentUsername);
      } else {
        cloudStorePending(cloudCurrentUsername, cloudLatestPendingPayload, cloudRevision, cloudBasePayload);
        cloudUpdateOfflineRevision(cloudCurrentUsername, cloudLatestPendingPayload, cloudRevision);
      }
    } catch (error) {
      if (error.status === 409) {
        cloudKeepChangesForReview(cloudLatestPendingPayload || snapshot);
      } else if (error.status === 401 || error.status === 403) {
        cloudEndSessionWithDraft(
          cloudLatestPendingPayload || snapshot,
          'This account can no longer send changes. Your saved copy is kept; contact the administrator.'
        );
      } else {
        cloudOfflineMode = true;
        cloudUpdateSavingState();
        cloudScheduleRetry();
      }
    }
  }).finally(() => {
    cloudPendingWrites = Math.max(0, cloudPendingWrites - 1);
    cloudUpdateSavingState();
  });
}

function cloudScheduleRetry() {
  if (cloudRetryTimer || !cloudWritesEnabled || cloudSyncConflict) return;
  cloudRetryTimer = window.setTimeout(() => {
    cloudRetryTimer = null;
    cloudReconnect();
  }, 15000);
}

function cloudProfileChanged(profile) {
  return !profile || profile.username !== user.username || profile.role !== user.role
    || JSON.stringify(profile.assigned_zones || []) !== JSON.stringify(user.assignedZones || []);
}

async function cloudPollForChanges() {
  if (!user || !cloudWritesEnabled || !navigator.onLine || cloudOfflineMode
    || cloudDirty || cloudPendingWrites || cloudSyncInProgress) return;
  const active = document.activeElement;
  if ((active && /^(INPUT|SELECT|TEXTAREA)$/.test(active.tagName))
    || document.querySelector('#app dialog[open]')) return;
  cloudSyncInProgress = true;
  cloudUpdateSavingState();
  try {
    const knownRevision = cloudRevision;
    const check = await cloudGetRevision();
    if (cloudProfileChanged(check.profile)) {
      const basePayload = cloudBasePayload && cloudClone(cloudBasePayload);
      const latest = await cloudLoadState();
      await cloudHandleChangedStaffAccount(latest.profile, latest.state, basePayload);
      return;
    }
    if (Number(check.revision) <= knownRevision) return;
    const basePayload = cloudBasePayload && cloudClone(cloudBasePayload);
    const result = await cloudLoadState();
    if (!result.state) throw new Error('No billing records are available online yet.');
    if (cloudDirty) {
      cloudEndSessionWithDraft(
        cloudLatestPendingPayload || DATA,
        'Some records changed on another device while you were working. Your changes are saved on this device; sign in as an administrator to open Settings > Backup.'
      );
      return;
    }
    if (cloudProfileChanged(result.profile)) {
      await cloudHandleChangedStaffAccount(result.profile, result.state, basePayload);
      return;
    }
    if (cloudPreserveUnconfirmedLocalRecords(result.state.payload)) return;
    DATA = fixOldData(result.state.payload);
    cloudRevision = Number(result.state.revision);
    cloudBasePayload = cloudClone(DATA);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(DATA));
    cloudUpdateOfflineRevision(cloudCurrentUsername, DATA, cloudRevision);
    render();
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      cloudEndSessionWithDraft(
        cloudLatestPendingPayload || DATA,
        'This account can no longer access the online records. Your saved copy is kept; contact the administrator.'
      );
    } else {
      cloudOfflineMode = true;
      cloudUpdateSavingState();
      cloudScheduleRetry();
    }
  } finally {
    cloudSyncInProgress = false;
    cloudUpdateSavingState();
  }
}

async function cloudReconnect() {
  if (!cloudWritesEnabled || !navigator.onLine || cloudSyncInProgress || cloudSyncConflict) return;
  cloudSyncInProgress = true;
  cloudOfflineMode = false;
  cloudUpdateSavingState();
  let authenticatedWithPassword = false;
  try {
    await cloudSaveQueue;
    if (!cloudReadSession()) {
      if (!cloudReconnectPassword) throw new Error('Sign in again while connected to the internet to continue.');
      await cloudSignIn(cloudCurrentUsername, cloudReconnectPassword);
      authenticatedWithPassword = true;
    }
    const expectedRevision = cloudRevision;
    const basePayload = cloudBasePayload && cloudClone(cloudBasePayload);
    let result;
    try {
      result = await cloudLoadState();
    } catch (error) {
      if ((error.status === 400 || error.status === 401) && cloudReconnectPassword) {
        cloudSession = null;
        sessionStorage.removeItem(CLOUD_SESSION_KEY);
        await cloudSignIn(cloudCurrentUsername, cloudReconnectPassword);
        authenticatedWithPassword = true;
        result = await cloudLoadState();
      } else {
        throw error;
      }
    }
    if (!result.state) throw new Error('No billing records are available online yet.');
    if (!user || cloudProfileChanged(result.profile)) {
      await cloudHandleChangedStaffAccount(result.profile, result.state, basePayload);
      return;
    }
    const latest = cloudLatestPendingPayload || DATA;
    if (cloudDirty) {
      const saved = await cloudSaveState(latest, expectedRevision, basePayload);
      if (!saved.state || !cloudHasSyncedData(latest, saved.state.payload)) {
        const error = new Error('The online system has not confirmed all your changes. They remain saved on this device.');
        error.code = 'RECORDS_NOT_CONFIRMED';
        throw error;
      }
      result.state = saved.state;
      cloudRevision = Number(saved.state.revision);
      DATA = fixOldData(saved.state.payload || latest);
      cloudBasePayload = cloudClone(DATA);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(DATA));
      cloudUpdateOfflineRevision(cloudCurrentUsername, DATA, cloudRevision);
      cloudDirty = false;
      cloudLatestPendingPayload = null;
      cloudClearPending(cloudCurrentUsername);
    } else {
      if (cloudPreserveUnconfirmedLocalRecords(result.state.payload)) return;
      DATA = fixOldData(result.state.payload);
      cloudRevision = Number(result.state.revision);
      cloudBasePayload = cloudClone(DATA);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(DATA));
      cloudUpdateOfflineRevision(cloudCurrentUsername, DATA, cloudRevision);
    }
    if (localStorage.getItem(CLOUD_DRAFT_KEY)) {
      await cloudSyncSavedConsumerAdds(cloudCurrentUsername, result);
      DATA = fixOldData(result.state.payload);
      cloudRevision = Number(result.state.revision);
      cloudBasePayload = cloudClone(DATA);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(DATA));
      cloudUpdateOfflineRevision(cloudCurrentUsername, DATA, cloudRevision);
    }
    cloudOfflineMode = false;
    if (authenticatedWithPassword && cloudReconnectPassword) {
      await cloudRememberOfflineLogin(
        result.profile,
        cloudReconnectPassword,
        DATA,
        cloudRevision
      );
    }
    cloudUpdateSavingState();
    render();
  } catch (error) {
    if (error.status === 409) {
      cloudKeepChangesForReview(cloudLatestPendingPayload || DATA);
    } else if (error.status === 403 || (error.status === 401 && cloudReconnectPassword)
      || (error.status === 400 && cloudReconnectPassword)) {
      cloudEndSessionWithDraft(
        cloudLatestPendingPayload || DATA,
        'This account can no longer send changes. Your saved copy is kept; contact the administrator.'
      );
    } else if ((error.status === 400 || error.status === 401 || error.message === 'Sign in again while connected to the internet to continue.') && !cloudReconnectPassword) {
      cloudSession = null;
      sessionStorage.removeItem(CLOUD_SESSION_KEY);
      cloudWritesEnabled = false;
      user = null;
      saveSession();
      loginError = 'Your sign-in has expired. Connect to the internet and sign in again.';
      render();
    } else {
      cloudOfflineMode = true;
      cloudUpdateSavingState();
      cloudScheduleRetry();
    }
  } finally {
    cloudSyncInProgress = false;
    cloudUpdateSavingState();
  }
}

async function cloudSignOut() {
  const session = cloudReadSession();
  if (!session) {
    cloudClearSession();
    return;
  }
  try {
    const config = cloudConfig();
    const response = await fetch(config.supabaseUrl + '/auth/v1/logout?scope=local', {
      method: 'POST',
      headers: {
        apikey: config.publishableKey,
        Authorization: 'Bearer ' + session.accessToken
      }
    });
    if (!response.ok) throw new Error('Could not confirm that you were signed out.');
  } catch (error) {
    loginError = 'You are signed out here. The online system did not confirm it. Your account and records are safe.';
  } finally {
    cloudClearSession();
    if (!user && loginError && typeof render === 'function') render();
  }
}

window.addEventListener('offline', cloudHandleOffline);
window.addEventListener('online', () => {
  if (cloudWritesEnabled) {
    cloudReconnect();
    cloudWarmNumberRangesWithNotice();
  }
});
window.setInterval(cloudPollForChanges, 5000);
