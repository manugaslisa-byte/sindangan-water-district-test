const CLOUD_SESSION_KEY = 'swd-cloud-session-v1';
const CLOUD_DRAFT_KEY = 'swd-cloud-conflict-draft-v1';
const CLOUD_OFFLINE_AUTH_KEY = 'swd-cloud-offline-auth-v1';
const CLOUD_DATA_KEY_PREFIX = 'swd-cloud-data-v1:';
const CLOUD_PENDING_KEY_PREFIX = 'swd-cloud-pending-v1:';
const CLOUD_DRAFT_USERNAME_KEY = 'swd-cloud-conflict-user-v1';
const CLOUD_OFFLINE_BLOCK_PREFIX = 'swd-cloud-offline-block-v1:';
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
let cloudCurrentUsername = '';
let cloudReconnectPassword = '';
let cloudSyncInProgress = false;
let cloudActiveController = null;
let cloudRetryTimer = null;

function cloudClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function cloudBase64(bytes) {
  return btoa(String.fromCharCode.apply(null, Array.from(bytes)));
}

function cloudFromBase64(text) {
  return Uint8Array.from(atob(text), character => character.charCodeAt(0));
}

async function cloudPasswordHash(password, salt) {
  if (!window.crypto || !window.crypto.subtle) throw new Error('Offline login requires a secure browser connection (HTTPS).');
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
    throw new Error('Could not read the offline login cache on this device.');
  }
}

function cloudPendingKey(username) {
  return CLOUD_PENDING_KEY_PREFIX + username;
}

function cloudReadPending(username) {
  try {
    return JSON.parse(localStorage.getItem(cloudPendingKey(username)) || 'null');
  } catch (e) {
    throw new Error('Could not read unsynchronized changes on this device.');
  }
}

function cloudStoreLocalData(username, payload) {
  localStorage.setItem(CLOUD_DATA_KEY_PREFIX + username, JSON.stringify(payload));
}

function cloudStorePending(username, payload, baseRevision, basePayload) {
  localStorage.setItem(cloudPendingKey(username), JSON.stringify({
    payload,
    baseRevision,
    basePayload: cloudClone(basePayload)
  }));
  cloudStoreLocalData(username, payload);
}

function cloudClearPending(username) {
  localStorage.removeItem(cloudPendingKey(username));
}

function cloudBlockOffline(username) {
  if (username) localStorage.setItem(CLOUD_OFFLINE_BLOCK_PREFIX + username, '1');
}

async function cloudRememberOfflineLogin(profile, password, payload, revision) {
  const accounts = cloudOfflineAccounts();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await cloudPasswordHash(password, salt);
  accounts[profile.username] = {
    username: profile.username,
    fullName: profile.full_name,
    role: profile.role,
    salt: cloudBase64(salt),
    passwordHash: cloudBase64(hash),
    revision
  };
  localStorage.setItem(CLOUD_OFFLINE_AUTH_KEY, JSON.stringify(accounts));
  localStorage.removeItem(CLOUD_OFFLINE_BLOCK_PREFIX + profile.username);
  if (localStorage.getItem(CLOUD_DRAFT_USERNAME_KEY) === profile.username) {
    localStorage.removeItem(CLOUD_DRAFT_KEY);
    localStorage.removeItem(CLOUD_DRAFT_USERNAME_KEY);
  }
  cloudStoreLocalData(profile.username, payload);
  cloudClearPending(profile.username);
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
  if (localStorage.getItem(CLOUD_DRAFT_KEY)) {
    throw new Error('A cloud conflict needs review. Download the saved draft and reconnect before using offline mode again.');
  }
  if (localStorage.getItem(CLOUD_OFFLINE_BLOCK_PREFIX + username)) {
    throw new Error('This account needs an online login before offline access can be used again.');
  }
  const cached = cloudOfflineAccounts()[username];
  if (!cached) {
    throw new Error('Offline login is not set up on this device. Connect to the internet and log in first.');
  }
  const salt = cloudFromBase64(cached.salt);
  const expected = cloudFromBase64(cached.passwordHash);
  const actual = await cloudPasswordHash(password, salt);
  let difference = actual.length ^ expected.length;
  for (let i = 0; i < Math.min(actual.length, expected.length); i++) difference |= actual[i] ^ expected[i];
  if (difference !== 0) throw new Error('Wrong username or password for offline login.');

  const pending = cloudReadPending(username);
  let payload;
  if (pending) {
    payload = pending.payload;
  } else {
    try {
      payload = JSON.parse(localStorage.getItem(CLOUD_DATA_KEY_PREFIX + username) || 'null');
    } catch (e) {
      throw new Error('Could not read the saved billing data on this device.');
    }
  }
  if (!payload || !Array.isArray(payload.customers) || !payload.config) {
    throw new Error('No saved cloud data is available offline on this device. Connect to the internet first.');
  }
  return {
    profile: { username: cached.username, full_name: cached.fullName, role: cached.role },
    payload,
    basePayload: pending && pending.basePayload ? pending.basePayload : payload,
    revision: pending ? Number(pending.baseRevision) : Number(cached.revision),
    dirty: !!pending
  };
}

function cloudRestoreOfflineSession(username) {
  if (localStorage.getItem(CLOUD_DRAFT_KEY)) {
    throw new Error('A cloud conflict needs review. Download the saved draft and reconnect before using offline mode again.');
  }
  if (localStorage.getItem(CLOUD_OFFLINE_BLOCK_PREFIX + username)) {
    throw new Error('This account needs an online login before offline access can be used again.');
  }
  const cached = cloudOfflineAccounts()[username];
  if (!cached) {
    throw new Error('No saved offline session is available on this device. Connect to the internet and log in first.');
  }
  const pending = cloudReadPending(username);
  let payload;
  if (pending) {
    payload = pending.payload;
  } else {
    try {
      payload = JSON.parse(localStorage.getItem(CLOUD_DATA_KEY_PREFIX + username) || 'null');
    } catch (e) {
      throw new Error('Could not read the saved billing data on this device.');
    }
  }
  if (!payload || !Array.isArray(payload.customers) || !payload.config) {
    throw new Error('No saved cloud data is available offline on this device. Connect to the internet first.');
  }
  return {
    profile: { username: cached.username, full_name: cached.fullName, role: cached.role },
    payload,
    basePayload: pending && pending.basePayload ? pending.basePayload : payload,
    revision: pending ? Number(pending.baseRevision) : Number(cached.revision),
    dirty: !!pending
  };
}

async function cloudResolvePendingState(username, result) {
  const pending = cloudReadPending(username);
  if (!pending) return result;
  if (!result.state) {
    localStorage.setItem(CLOUD_DRAFT_KEY, JSON.stringify(pending.payload));
    localStorage.setItem(CLOUD_DRAFT_USERNAME_KEY, username);
    cloudBlockOffline(username);
    throw new Error('Cloud data is missing while this device has unsynchronized edits. Download the saved draft before continuing.');
  }
  const remoteRevision = Number(result.state.revision);
  const baseRevision = Number(pending.baseRevision);
  if (JSON.stringify(result.state.payload) === JSON.stringify(pending.payload)) {
    cloudRevision = remoteRevision;
    cloudBasePayload = cloudClone(result.state.payload);
    cloudUpdateOfflineRevision(username, result.state.payload, remoteRevision);
    cloudClearPending(username);
    return result;
  }
  const basePayload = pending.basePayload
    || (remoteRevision === baseRevision ? result.state.payload : null);
  if (!basePayload) {
    localStorage.setItem(CLOUD_DRAFT_KEY, JSON.stringify(pending.payload));
    localStorage.setItem(CLOUD_DRAFT_USERNAME_KEY, username);
    cloudBlockOffline(username);
    throw new Error('This device has unsynchronized edits from an older app version. Download the draft to keep a copy, then log in again to load the cloud version.');
  }
  try {
    const saved = await cloudSaveState(pending.payload, baseRevision, basePayload);
    result.state = {
      payload: saved.state.payload,
      revision: Number(saved.state.revision)
    };
  } catch (error) {
    if (error.status === 409) {
      localStorage.setItem(CLOUD_DRAFT_KEY, JSON.stringify(pending.payload));
      localStorage.setItem(CLOUD_DRAFT_USERNAME_KEY, username);
      cloudBlockOffline(username);
      throw new Error(error.message || 'The same records were changed on another device. Download the local draft to review it, then log in again.');
    }
    throw error;
  }
  cloudRevision = Number(result.state.revision);
  cloudBasePayload = cloudClone(result.state.payload);
  cloudUpdateOfflineRevision(username, result.state.payload, cloudRevision);
  cloudClearPending(username);
  return result;
}

function cloudUpdateSavingState() {
  const app = document.getElementById('app');
  if (app) app.classList.toggle('cloud-saving', cloudSyncInProgress || (cloudPendingWrites > 0 && !cloudOfflineMode));
  const status = document.getElementById('cloudStatus');
  if (!status) return;
  status.textContent = !navigator.onLine
    ? (cloudDirty ? 'Offline — changes saved on this device' : 'Offline — viewing saved data')
    : cloudOfflineMode
      ? 'Cloud unavailable — changes queued'
      : cloudDirty ? 'Changes waiting to sync' : 'Cloud synced';
}

function cloudConfig() {
  const config = window.SWD_CLOUD_CONFIG;
  if (!config || !config.supabaseUrl || !config.publishableKey) {
    throw new Error('Cloud settings are missing. Check the Supabase project URL and publishable key.');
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
  const response = await fetch(config.supabaseUrl + '/auth/v1/' + path, {
    method: 'POST',
    headers: {
      apikey: config.publishableKey,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(cloudMessage(result, 'Supabase authentication failed.'));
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
  if (!session) throw new Error('Your cloud session has expired. Please log in again.');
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
    const response = await fetch(config.supabaseUrl + '/functions/v1/billing-state', {
      method: 'POST',
      headers: {
        apikey: config.publishableKey,
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(cloudMessage(result, 'Could not connect to cloud storage.'));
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

async function cloudUpdateStaffAccount(currentUsername, newUsername, fullName, role) {
  return cloudInvoke({ action: 'update-staff', currentUsername, newUsername, fullName, role });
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
  const session = cloudReadSession();
  if (!session) throw new Error('Your cloud session has expired. Please log in again.');
  const username = user && user.username;
  if (!username) throw new Error('Your cloud account could not be identified.');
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
  if (!response.ok) throw new Error(cloudMessage(result, 'Could not change the cloud password.'));
}

function cloudEnableWrites(payload, revision, username, offline = false, dirty = false, password = '', basePayload = payload) {
  cloudBasePayload = cloudClone(basePayload);
  cloudRevision = revision;
  cloudCurrentUsername = username;
  cloudOfflineMode = offline;
  cloudDirty = dirty;
  cloudReconnectPassword = password;
  cloudLatestPendingPayload = dirty ? cloudClone(payload) : null;
  cloudWritesEnabled = true;
  cloudUpdateSavingState();
}

function cloudDownloadPendingDraft() {
  const draft = localStorage.getItem(CLOUD_DRAFT_KEY);
  if (!draft) return;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([draft], { type: 'application/json' }));
  link.download = 'swd-cloud-conflict-draft-' + new Date().toISOString().slice(0, 10) + '.json';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  const username = localStorage.getItem(CLOUD_DRAFT_USERNAME_KEY);
  if (username) cloudClearPending(username);
  localStorage.removeItem(CLOUD_DRAFT_KEY);
  localStorage.removeItem(CLOUD_DRAFT_USERNAME_KEY);
  render();
}

function cloudFlush() {
  return cloudSaveQueue;
}

function cloudEndSessionWithDraft(payload, message) {
  let draftSaved = false;
  try {
    localStorage.setItem(CLOUD_DRAFT_KEY, JSON.stringify(payload));
    localStorage.setItem(CLOUD_DRAFT_USERNAME_KEY, cloudCurrentUsername);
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
    : message + ' The local draft could not be saved; do not close this page until you have copied or backed up the unsaved work.';
  if (typeof render === 'function') render();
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
    appAlert('The offline changes could not be cached for later sync. Free device storage before continuing.', 'Unable to cache changes');
    cloudUpdateSavingState();
    return;
  }
  cloudUpdateSavingState();
  if (!navigator.onLine || cloudOfflineMode) return;
  cloudPendingWrites += 1;
  cloudUpdateSavingState();
  cloudSaveQueue = cloudSaveQueue.then(async () => {
    if (!cloudWritesEnabled || cloudOfflineMode || !navigator.onLine) return;
    try {
      const basePayload = cloudClone(cloudBasePayload || snapshot);
      const result = await cloudSaveState(snapshot, cloudRevision, basePayload);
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
        cloudEndSessionWithDraft(
          cloudLatestPendingPayload || snapshot,
          error.message || 'The same record was changed on another device. Your local draft is preserved for review.'
        );
      } else if (error.status === 401 || error.status === 403) {
        cloudEndSessionWithDraft(
          cloudLatestPendingPayload || snapshot,
          'The cloud account is no longer authorized to sync. Your local draft is preserved; contact the administrator.'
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
  if (cloudRetryTimer || !cloudWritesEnabled) return;
  cloudRetryTimer = window.setTimeout(() => {
    cloudRetryTimer = null;
    cloudReconnect();
  }, 15000);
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
    if (!check.profile || check.profile.username !== user.username || check.profile.role !== user.role) {
      cloudEndSessionWithDraft(DATA, 'Your cloud staff profile changed. Log in again to continue with the updated role.');
      return;
    }
    if (Number(check.revision) <= knownRevision) return;
    const result = await cloudLoadState();
    if (!result.state) throw new Error('The cloud database has no billing state.');
    if (cloudDirty) {
      cloudEndSessionWithDraft(
        cloudLatestPendingPayload || DATA,
        'Another device updated the cloud while you were editing. Your local draft is preserved for review.'
      );
      return;
    }
    if (result.profile.username !== user.username || result.profile.role !== user.role) {
      cloudEndSessionWithDraft(DATA, 'Your cloud staff profile changed. Log in again to continue with the updated role.');
      return;
    }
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
        'The cloud account is no longer authorized. Any local draft is preserved; contact the administrator.'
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
  if (!cloudWritesEnabled || !navigator.onLine || cloudSyncInProgress) return;
  cloudSyncInProgress = true;
  cloudOfflineMode = false;
  cloudUpdateSavingState();
  let authenticatedWithPassword = false;
  try {
    await cloudSaveQueue;
    if (!cloudReadSession()) {
      if (!cloudReconnectPassword) throw new Error('Log in again online to reconnect this device.');
      await cloudSignIn(cloudCurrentUsername, cloudReconnectPassword);
      authenticatedWithPassword = true;
    }
    const expectedRevision = cloudRevision;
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
    if (!result.state) throw new Error('The cloud database has no billing state.');
    if (!user || result.profile.username !== user.username || result.profile.role !== user.role) {
      cloudEndSessionWithDraft(
        cloudLatestPendingPayload || DATA,
        'Your cloud staff profile changed. Your local draft is preserved; log in again to continue with the updated role.'
      );
      return;
    }
    const latest = cloudLatestPendingPayload || DATA;
    if (cloudDirty) {
      const saved = await cloudSaveState(latest, expectedRevision, cloudBasePayload);
      cloudRevision = Number(saved.state.revision);
      DATA = fixOldData(saved.state.payload || latest);
      cloudBasePayload = cloudClone(DATA);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(DATA));
      cloudUpdateOfflineRevision(cloudCurrentUsername, DATA, cloudRevision);
      cloudDirty = false;
      cloudLatestPendingPayload = null;
      cloudClearPending(cloudCurrentUsername);
    } else {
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
      cloudEndSessionWithDraft(
        cloudLatestPendingPayload || DATA,
        error.message || 'The same record was changed on another device. Your local draft is preserved for review.'
      );
    } else if (error.status === 403 || (error.status === 401 && cloudReconnectPassword)
      || (error.status === 400 && cloudReconnectPassword)) {
      cloudEndSessionWithDraft(
        cloudLatestPendingPayload || DATA,
        'The cloud account is no longer authorized to sync. Your local draft is preserved; contact the administrator.'
      );
    } else if ((error.status === 400 || error.status === 401 || error.message === 'Log in again online to reconnect this device.') && !cloudReconnectPassword) {
      cloudSession = null;
      sessionStorage.removeItem(CLOUD_SESSION_KEY);
      cloudWritesEnabled = false;
      user = null;
      saveSession();
      loginError = 'Your online session expired. Connect to the internet and log in again.';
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
    if (!response.ok) throw new Error('Remote sign-out could not be confirmed.');
  } catch (error) {
    loginError = 'Signed out on this device, but remote sign-out could not be confirmed. The cloud session will expire automatically.';
  } finally {
    cloudClearSession();
    if (!user && loginError && typeof render === 'function') render();
  }
}

window.addEventListener('offline', cloudHandleOffline);
window.addEventListener('online', () => {
  if (cloudWritesEnabled) cloudReconnect();
});
window.setInterval(cloudPollForChanges, 20000);
