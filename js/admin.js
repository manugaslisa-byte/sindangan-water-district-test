/* ======================================================================
   admin.js - the Settings hub and the screens added on top of the original
   Settings (admin) tabs: Rates & Rules | Staff Accounts | Audit Log | Reports | Backup | My Profile
   Reports   : also a menu item for the Teller and the Cashier
   My Profile: for every role (own details, activity, and password changes)
   Also here : login protection (lock-out, idle time-out) and CSV download.
   ====================================================================== */

const IDLE_MINUTES = 15;       // logged out after this much inactivity
const MAX_ATTEMPTS = 5;        // wrong passwords before the login is locked
const LOCK_MINUTES = 5;
let settingsTab = 'rates';
let reportDate = today();
let reportMonth = today().slice(0, 7);
let cloudStaffAccounts = [];
let cloudStaffAccountsLoading = false;
let cloudStaffAccountsError = '';

/* ---------- small helpers ---------- */
const adminFilt = id => { const e = document.getElementById(id); return e ? e.value : ''; };
const payDay = p => toIso(new Date(p.date));
const fmtDateTime = iso => iso ? new Date(iso).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' }) : '';
const staffInfo = role => (DATA.staff[role] = DATA.staff[role] || { lastLogin: null, previousLogin: null, passwordChangedAt: null });

// CSV: cells that start with = + - @ are neutralised so Excel cannot run them as formulas
function csvCell(v) {
  let t = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
  return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
}
const toCsv = rows => rows.map(r => r.map(csvCell).join(',')).join('\r\n');
function downloadText(filename, text) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob(['\uFEFF' + text], { type: 'text/csv;charset=utf-8' }));
  link.download = filename;
  link.click();
}

/* ---------- login protection ---------- */
function loginLockMinutes(username) {
  const f = DATA.loginFails[username];
  return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 60000) : 0;
}
function recordLoginFailure(username, known) {
  const f = DATA.loginFails[username] || { n: 0, until: 0 };
  f.n += 1;
  if (f.n >= MAX_ATTEMPTS) { f.n = 0; f.until = Date.now() + LOCK_MINUTES * 60000; }
  if (DATA.loginFails[username] || Object.keys(DATA.loginFails).length < 100) DATA.loginFails[username] = f;
  audit('LOGIN FAILED', username, known ? 'wrong password' : 'unknown username', false, username);
  return f.until > Date.now();
}
function recordLoginSuccess(account) {
  delete DATA.loginFails[account.username];
  const info = staffInfo(account.role);
  info.previousLogin = info.lastLogin;
  info.lastLogin = new Date().toISOString();
  audit('LOGIN', account.username, '', true, account.username, account.role);
}
function unlockAccount(username) {
  if (!user || user.role !== 'admin') return;
  const account = USERS[username];
  if (account) { delete DATA.loginFails[account.username]; audit('LOGIN UNLOCKED', account.username); }
  render();
}

// idle time-out: after IDLE_MINUTES without a click or key, the user is logged out
let lastActivity = Date.now();
function touchActivity() {
  lastActivity = Date.now();
  try { if (user) sessionStorage.setItem('swd-active', String(lastActivity)); } catch (e) { /* storage blocked */ }
}
['click', 'keydown', 'touchstart'].forEach(ev => document.addEventListener(ev, touchActivity, { passive: true }));
setInterval(() => {
  if (user && Date.now() - lastActivity > IDLE_MINUTES * 60000) {
    audit('SESSION TIMEOUT', user.username);
    logout();
    loginError = `You were logged out after ${IDLE_MINUTES} minutes without activity.`;
    render();
  }
}, 15000);

/* ======================================================================
   Settings hub (administrator)
   ====================================================================== */
const SETTINGS_TABS = [['rates', 'Rates & Rules'], ['accounts', 'Staff Accounts'], ['readings', 'Reading Inputs'], ['audit', 'Audit Log'], ['reports', 'Reports'], ['backup', 'Backup'], ['profile', 'My Profile']];

VIEWS.settings = () => {
  if (!user || user.role !== 'admin') return '<div class="card"><p class="form-error">Only the administrator can open Settings.</p></div>';
  const cards = settingsCards();
  const body = settingsTab === 'accounts' ? staffAccountsCards()
    : settingsTab === 'readings' ? readingEntriesCard()
    : settingsTab === 'audit' ? auditCard()
    : settingsTab === 'reports' ? reportsBody()
    : settingsTab === 'backup' ? cards.backupHtml
    : settingsTab === 'profile' ? VIEWS.profile()
    : cards.ratesHtml;
  return `<div class="card"><h3>Settings</h3>
      ${SETTINGS_TABS.map(([id, label]) => `<button class="${settingsTab === id ? 'p' : 's'}" onclick="setSettingsTab('${id}')">${label}</button>`).join('')}</div>
    ${body}`;
};
function setSettingsTab(id) {
  if (!user || user.role !== 'admin') return;
  settingsTab = id;
  if (id === 'accounts' && cloudWritesEnabled) {
    loadCloudStaffAccounts();
    return;
  }
  render();
}

async function loadCloudStaffAccounts() {
  if (!user || user.role !== 'admin' || !cloudWritesEnabled || cloudStaffAccountsLoading) return;
  cloudStaffAccountsLoading = true;
  cloudStaffAccountsError = '';
  render();
  try {
    const result = await cloudListStaffAccounts();
    if (!Array.isArray(result.staff)) throw new Error('Could not load staff accounts.');
    cloudStaffAccounts = result.staff;
  } catch (error) {
    cloudStaffAccountsError = error.message || 'Could not load staff accounts.';
  } finally {
    cloudStaffAccountsLoading = false;
    if (user && user.role === 'admin' && settingsTab === 'accounts') render();
  }
}

/* ---------------------------------------------------------- Staff accounts */
function staffAccountsCards() {
  if (!user || user.role !== 'admin') {
    return '<div class="card"><p class="form-error">Only the administrator can manage user accounts.</p></div>';
  }
  if (cloudWritesEnabled) {
    const activeAdminCount = cloudStaffAccounts.filter(account => account.role === 'admin' && account.active).length;
    const staffRows = cloudStaffAccounts.map((account, index) => {
      const rowId = `cloudStaff-${index}`;
      const isCurrent = account.username === user.username;
      const isLastActiveAdmin = account.role === 'admin' && account.active && activeAdminCount <= 1;
      const lastLogin = account.last_sign_in_at
        ? esc(fmtDateTime(account.last_sign_in_at))
        : '<span class="mut">never</span>';
      const passwordChanged = account.password_changed_at
        ? esc(fmtDateTime(account.password_changed_at))
        : '<span class="mut">not recorded</span>';
      const assignedZones = Array.isArray(account.assigned_zones)
        ? account.assigned_zones.filter(zone => ZONES.includes(zone))
        : [];
      const zoneControls = account.role === 'reader'
        ? `<details class="cloud-zone-assignment"><summary>${assignedZones.length === ZONES.length ? 'All zones' : assignedZones.length ? assignedZones.map(zone => `Zone ${esc(zone)}`).join(', ') : 'Choose zones'}</summary>
            <label><input id="${rowId}-zones-all" type="checkbox" ${assignedZones.length === ZONES.length ? 'checked' : ''} onchange="toggleCloudReaderZones('${rowId}-zones',this.checked)">Select all</label>
            <div id="${rowId}-zones">${ZONES.map(zone => `<label><input type="checkbox" value="${esc(zone)}" ${assignedZones.includes(zone) ? 'checked' : ''} onchange="updateCloudReaderZoneSelectAll('${rowId}-zones')">${esc(zoneLabel(zone))}</label>`).join('')}</div></details>`
        : '<span class="mut">Not needed</span>';
      return `<tr><td><input id="${rowId}-name" maxlength="40" value="${esc(account.full_name)}"></td>
        <td><select id="${rowId}-role" ${isCurrent ? 'disabled' : ''}>${ROLE_DEFINITIONS.map(item => `<option value="${item.key}" ${item.key === account.role ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}</select></td>
        <td><input id="${rowId}-username" minlength="4" maxlength="30" autocomplete="off" value="${esc(account.username)}"></td>
        <td>${zoneControls}</td>
        <td>${lastLogin}</td>
        <td>${passwordChanged}</td>
        <td>${account.active ? '<span class="tag Paid">Active</span>' : '<span class="tag Unpaid">Inactive</span>'}</td>
        <td><button class="s compact-staff-button" id="${rowId}-save" onclick="saveCloudStaffAccount('${esc(account.username)}','${rowId}')" ${cloudStaffAccountsLoading ? 'disabled' : ''}>Save</button>
          ${isCurrent || isLastActiveAdmin ? '' : `<button class="s compact-staff-button" onclick="toggleCloudStaffActive('${esc(account.username)}')" ${cloudStaffAccountsLoading ? 'disabled' : ''}>${account.active ? 'Deactivate' : 'Activate'}</button> <button class="s compact-staff-button" onclick="deleteCloudStaffAccount('${esc(account.username)}')" ${cloudStaffAccountsLoading ? 'disabled' : ''}>Delete</button>`}</td></tr>`;
    }).join('');
    const staffTable = cloudStaffAccountsLoading
      ? '<p class="mut">Loading staff accounts…</p>'
      : cloudStaffAccountsError
        ? `<p class="form-error" role="alert">${esc(cloudStaffAccountsError)}</p>`
        : `<div class="tw cloud-staff-table"><table><tr><th>Name</th><th>Role</th><th>Username</th><th>Reader zones</th><th>Last login</th><th>Password changed</th><th>Status</th><th>Actions</th></tr>
            ${staffRows || '<tr><td colspan="8" class="mut">No staff accounts found.</td></tr>'}</table></div>`;
    return `<div class="card"><h3>Online staff accounts</h3>
      <p class="mut">Manage staff and assign reader zones. Readers only access assigned zones and must sign in online after zone changes. Usernames: 4–30 characters; letters, numbers, dot, underscore, and hyphen only. Staff can change passwords in My Profile.</p>
      <h4>Existing users</h4>
      <button class="s generate-password-button" onclick="loadCloudStaffAccounts()" ${cloudStaffAccountsLoading ? 'disabled' : ''}>Refresh users</button>
      ${staffTable}
      <h4>Add another user</h4>
      <div class="g">
        <label>Name<input id="cloudStaffName" maxlength="40" placeholder="Full name"></label>
        <label>Role<select id="cloudStaffRole">${ROLE_DEFINITIONS.map(r => `<option value="${r.key}" ${r.key === 'reader' ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select></label>
        <label>Username<input id="cloudStaffUsername" minlength="4" maxlength="30" autocomplete="off" placeholder="username"></label>
        <div class="staff-password"><label for="cloudStaffPassword">Temporary password</label>
          <div class="password-field settings-password"><input id="cloudStaffPassword" type="password" minlength="8" maxlength="64" autocomplete="off" placeholder="Password"><button type="button" class="password-toggle" aria-label="Show password" title="Show password" onclick="togglePasswordVisibility('cloudStaffPassword',this)">${passwordVisibilityIcon(false)}</button></div>
          <small class="mut">Password: 8–64 characters. Share privately.</small>
          <button type="button" class="s generate-password-button" onclick="generateCloudStaffPassword()">Generate password</button>
        </div>
      </div>
      <p id="cloudStaffMessage" class="form-error" role="status" aria-live="polite"></p>
      <button id="cloudStaffCreateButton" class="p" onclick="addCloudStaffAccount()" ${cloudStaffAccountsLoading ? 'disabled' : ''}>Add user</button></div>`;
  }
  const accounts = Object.values(USERS).sort((a, b) =>
    ROLE_DEFINITIONS.findIndex(r => r.key === a.role) - ROLE_DEFINITIONS.findIndex(r => r.key === b.role)
    || a.name.localeCompare(b.name) || a.username.localeCompare(b.username));
  const rows = accounts.map(account => {
    const info = staffInfo(account.role);
    const lock = loginLockMinutes(account.username);
    const isCurrent = account.username === user.username;
    const isLastAdmin = account.role === 'admin' && accounts.filter(a => a.role === 'admin' && a.active).length === 1;
    return `<tr>
      <td><input id="staff-name-${account.id}" maxlength="40" value="${esc(account.name)}"></td>
      <td><select id="staff-role-${account.id}" ${isCurrent ? 'disabled' : ''}>${ROLE_DEFINITIONS.map(r => `<option value="${r.key}" ${r.key === account.role ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select></td>
      <td><input id="staff-user-${account.id}" autocomplete="off" minlength="4" maxlength="30" value="${esc(account.username)}"></td>
      <td>${info.lastLogin ? esc(fmtDateTime(info.lastLogin)) : '<span class="mut">never</span>'}</td>
      <td>${info.passwordChangedAt ? esc(fmtDateTime(info.passwordChangedAt)) : '<span class="mut">not changed</span>'}</td>
      <td>${lock ? `<span class="tag Unpaid">Locked ${lock} min</span> ${miniButton('Unlock', `unlockAccount('${esc(account.username)}')`)}` : account.active ? '<span class="tag Paid">Active</span>' : '<span class="tag Unpaid">Inactive</span>'}</td>
      <td>${miniButton('Save', `saveStaffAccount(${account.id})`)} ${isCurrent || isLastAdmin ? '' : miniButton(account.active ? 'Deactivate' : 'Activate', `toggleStaffAccount(${account.id})`)} ${isCurrent || isLastAdmin ? '' : miniButton('Delete', `deleteStaffAccount(${account.id})`)}</td></tr>`;
  }).join('');
  return `<div class="card"><h3>Staff accounts</h3>
      <p class="mut">Add an account for each staff member. Usernames: 4–30 characters; letters, numbers, dot, underscore, or hyphen only. Users can change their password in My Profile.
      After ${MAX_ATTEMPTS} wrong passwords a login is locked for ${LOCK_MINUTES} minutes. Passwords are never written to the audit log.
      These accounts only work on this device; they cannot be used to sign in on other devices. Passwords are never saved in the activity history.</p>
      <h4>Existing users</h4>
      <div class="tw"><table><tr><th>Name</th><th>Role</th><th>Username</th><th>Last login</th><th>Password changed</th><th>Status</th><th>Actions</th></tr>${rows}</table></div>
      <h4>Add another user</h4>
      <div class="g">
        <label>Name<input id="newStaffName" maxlength="40" placeholder="Full name"></label>
        <label>Role<select id="newStaffRole">${ROLE_DEFINITIONS.map(r => `<option value="${r.key}">${esc(r.name)}</option>`).join('')}</select></label>
        <label>Username<input id="newStaffUsername" minlength="4" maxlength="30" autocomplete="off" placeholder="username"></label>
        <div class="staff-password"><label for="newStaffPassword">Password</label>
          <div class="password-field settings-password"><input id="newStaffPassword" type="password" minlength="8" maxlength="64" autocomplete="off" placeholder="Password"><button type="button" class="password-toggle" aria-label="Show password" title="Show password" onclick="togglePasswordVisibility('newStaffPassword',this)">${passwordVisibilityIcon(false)}</button></div>
        </div>
      </div>
      <button class="p" onclick="addStaffAccount()">Add user</button>
      <p id="userSettingsError" class="form-error" role="alert" aria-live="polite"></p>
      </div>`;
}

function updateCloudReaderZoneSelectAll(containerId) {
  const container = document.getElementById(containerId);
  const selectAll = document.getElementById(containerId + '-all');
  if (!container || !selectAll) return;
  const checkboxes = [...container.querySelectorAll('input[type="checkbox"]')];
  const checkedCount = checkboxes.filter(input => input.checked).length;
  selectAll.checked = checkboxes.length > 0 && checkedCount === checkboxes.length;
  selectAll.indeterminate = checkedCount > 0 && checkedCount < checkboxes.length;
}

function toggleCloudReaderZones(containerId, checked) {
  const container = document.getElementById(containerId);
  if (!container) return;
  container.querySelectorAll('input[type="checkbox"]').forEach(input => {
    input.checked = checked;
  });
  updateCloudReaderZoneSelectAll(containerId);
}

function secureRandomIndex(max) {
  const limit = Math.floor(0x100000000 / max) * max;
  const value = new Uint32Array(1);
  do {
    crypto.getRandomValues(value);
  } while (value[0] >= limit);
  return value[0] % max;
}

function generateCloudStaffPassword() {
  if (!window.crypto || typeof crypto.getRandomValues !== 'function') {
    return appAlert('Secure password generation is unavailable in this browser.');
  }
  const groups = [
    'ABCDEFGHJKLMNPQRSTUVWXYZ',
    'abcdefghijkmnopqrstuvwxyz',
    '23456789',
    '!@#$%&*+-=?'
  ];
  const alphabet = groups.join('');
  const password = groups.map(group => group[secureRandomIndex(group.length)]);
  while (password.length < 16) password.push(alphabet[secureRandomIndex(alphabet.length)]);
  for (let index = password.length - 1; index > 0; index--) {
    const other = secureRandomIndex(index + 1);
    [password[index], password[other]] = [password[other], password[index]];
  }
  const input = $('#cloudStaffPassword');
  input.value = password.join('');
  const toggle = input.parentElement.querySelector('.password-toggle');
  if (input.type === 'password' && toggle) togglePasswordVisibility(input.id, toggle);
  input.focus();
}

async function addCloudStaffAccount() {
  const message = $('#cloudStaffMessage');
  const button = $('#cloudStaffCreateButton');
  const setMessage = (text, isError) => {
    if (!message) return;
    message.className = isError ? 'form-error' : 'mut';
    message.textContent = text;
  };
  const fail = (text, fieldId) => {
    setMessage(text, true);
    if (fieldId) $('#' + fieldId).focus();
  };
  if (!user || user.role !== 'admin') return fail('Only the administrator can add staff accounts.');
  if (!cloudWritesEnabled || cloudOfflineMode || !navigator.onLine) {
    return fail('Connect to the internet to add a staff account.');
  }

  const fullName = $('#cloudStaffName').value.trim();
  const username = $('#cloudStaffUsername').value.trim().toLowerCase();
  const role = $('#cloudStaffRole').value;
  const password = $('#cloudStaffPassword').value;
  if (!fullName || fullName.length > 40) return fail('Enter a name up to 40 characters.', 'cloudStaffName');
  if (!ROLE_DEFINITIONS.some(item => item.key === role)) return fail('Select a valid role.', 'cloudStaffRole');
  if (username.length < 4 || username.length > 30) return fail('Username must be 4–30 characters.', 'cloudStaffUsername');
  if (!/^[a-z0-9._-]+$/.test(username)) return fail('Username can use letters, numbers, dot, underscore, or hyphen; spaces are not allowed.', 'cloudStaffUsername');
  if (password.length < 8 || password.length > 64) return fail('Password must be 8–64 characters.', 'cloudStaffPassword');

  button.disabled = true;
  setMessage('Creating staff account…', false);
  try {
    await cloudCreateStaffAccount({ fullName, username, role, password });
    audit('STAFF ACCOUNT ADDED', username, `role ${role}`);
    await loadCloudStaffAccounts();
    appAlert(
      `Added ${fullName} (${username}). Share the username and temporary password securely.${role === 'reader' ? " Then choose this reader's zones in the Reader zones column." : ''}`,
      'Staff account added'
    );
  } catch (error) {
    setMessage(error.message || 'Could not create the staff account.', true);
  } finally {
    button.disabled = false;
  }
}

async function saveCloudStaffAccount(currentUsername, rowId) {
  if (!user || user.role !== 'admin') return appAlert('Only the administrator can update staff accounts.');
  if (!cloudWritesEnabled || cloudOfflineMode || !navigator.onLine) {
    return appAlert('Connect to the internet to update a staff account.');
  }
  const nameInput = document.getElementById(rowId + '-name');
  const roleInput = document.getElementById(rowId + '-role');
  const usernameInput = document.getElementById(rowId + '-username');
  const zonesContainer = document.getElementById(rowId + '-zones');
  const button = document.getElementById(rowId + '-save');
  if (!nameInput || !roleInput || !usernameInput || !button) return;
  const fullName = nameInput.value.trim();
  const role = roleInput.value;
  const newUsername = usernameInput.value.trim().toLowerCase();
  const assignedZones = role === 'reader' && zonesContainer
    ? [...zonesContainer.querySelectorAll('input[type="checkbox"]:checked')].map(input => input.value)
    : [];
  if (!fullName || fullName.length > 40) {
    nameInput.focus();
    return appAlert('Enter a name up to 40 characters.');
  }
  if (!ROLE_DEFINITIONS.some(item => item.key === role)) {
    roleInput.focus();
    return appAlert('Select a valid role.');
  }
  if (newUsername.length < 4 || newUsername.length > 30 || !/^[a-z0-9._-]+$/.test(newUsername)) {
    usernameInput.focus();
    return appAlert('Username must be 4–30 letters, numbers, dots, underscores, or hyphens. Spaces are not allowed.');
  }
  const accountBefore = cloudStaffAccounts.find(item => item.username === currentUsername);
  if (!accountBefore) return appAlert('This staff account is no longer in the list. Refresh and try again.');
  const usernameChanged = newUsername !== currentUsername;
  const roleChanged = role !== accountBefore.role;
  const nameChanged = fullName !== accountBefore.full_name;
  const zonesChanged = JSON.stringify(accountBefore.assigned_zones || []) !== JSON.stringify(assignedZones);
  const isCurrentUser = user.username === currentUsername;
  button.disabled = true;
  try {
    const result = await cloudUpdateStaffAccount(currentUsername, newUsername, fullName, role, assignedZones);
    const account = cloudStaffAccounts.find(item => item.username === currentUsername);
    if (account) {
      account.username = result.username;
      account.full_name = result.fullName;
      account.role = result.role;
      account.assigned_zones = result.assignedZones || [];
      account.password_changed_at = result.passwordChangedAt;
    }
    cloudStaffAccounts.sort((left, right) => left.username.localeCompare(right.username));
    const changes = [];
    if (nameChanged) changes.push('name updated');
    if (usernameChanged) changes.push(`username changed to ${newUsername}`);
    if (roleChanged) changes.push(`role changed to ${role}`);
    if (zonesChanged) changes.push('reader zones updated');
    audit('STAFF ACCOUNT UPDATED', currentUsername, changes.join('; ') || 'account saved');
    if (isCurrentUser && usernameChanged) {
      cloudBlockOffline(currentUsername);
      await logout();
      appAlert('Your username changed. Sign in again while connected to the internet using your updated username and current password.');
      return;
    }
    if (isCurrentUser) user.name = result.fullName;
    render();
    const reLoginRequired = usernameChanged || roleChanged || zonesChanged;
    const needsReaderZones = result.role === 'reader' && !(result.assignedZones || []).length;
    appAlert(reLoginRequired
      ? `Account updated.${needsReaderZones ? " Assign this reader's zones before they start meter readings." : ''} Ask the staff member to sign in again while connected to the internet${usernameChanged ? ` with ${newUsername}` : ''}.`
      : 'Staff account updated.');
  } catch (error) {
    appAlert(error.message || 'Could not update the staff account.');
  } finally {
    button.disabled = false;
  }
}

function toggleCloudStaffActive(username) {
  if (!user || user.role !== 'admin') return appAlert('Only the administrator can change staff account status.');
  const account = cloudStaffAccounts.find(item => item.username === username);
  if (!account) return appAlert('This staff account is no longer in the list. Refresh and try again.');
  const active = !account.active;
  const action = active ? 'activate' : 'deactivate';
  const warning = active
    ? `Allow ${account.full_name} (${username}) to sign in again?`
    : `Prevent ${account.full_name} (${username}) from signing in? Billing records and activity history will remain.`;
  showAppConfirmation(`${active ? 'Activate' : 'Deactivate'} account?`, warning, async () => {
    try {
      const result = await cloudSetStaffActive(username, active);
      account.active = result.active;
      audit(active ? 'STAFF ACCOUNT ACTIVATED' : 'STAFF ACCOUNT DEACTIVATED', username);
      render();
      appAlert(`Staff account ${username} ${active ? 'activated' : 'deactivated'}.`);
    } catch (error) {
    appAlert(error.message || `Could not ${action} the staff account.`);
    }
  });
}

function deleteCloudStaffAccount(username) {
  if (!user || user.role !== 'admin') return appAlert('Only the administrator can delete staff accounts.');
  const account = cloudStaffAccounts.find(item => item.username === username);
  if (!account) return appAlert('This staff account is no longer in the list. Refresh and try again.');
  if (account.username === user.username) return appAlert('You cannot delete your own account.');
  showAppConfirmation(
    'Delete staff account?',
    `Permanently remove ${account.full_name} (${username}) from the sign-in list? Billing records and activity history will remain.`,
    async () => {
      try {
        await cloudDeleteStaffAccount(username);
        cloudStaffAccounts = cloudStaffAccounts.filter(item => item.username !== username);
        audit('STAFF ACCOUNT DELETED', username, `role ${account.role}`);
        render();
        appAlert(`Staff account ${username} was deleted.`);
      } catch (error) {
        appAlert(error.message || 'Could not delete the staff account.');
      }
    }
  );
}

/* ---------------------------------------------------------- Audit log */
function auditDetail(entry) {
  if (entry.action === 'BACKUP DOWNLOADED' && entry.detail === 'Encrypted online cloud backup') {
    return 'Online records backup (password protected)';
  }
  if (entry.action === 'BACKUP RESTORED' && entry.detail === 'Encrypted or legacy JSON file') {
    return 'Records restored from a backup file';
  }
  return entry.detail;
}

function auditRows() {
  const q = adminFilt('lq').toLowerCase(), u = adminFilt('lu'), r = adminFilt('lr'), from = adminFilt('lf'), to = adminFilt('lt');
  return [...DATA.audit].reverse()
    .filter(e => (!u || e.user === u) && (!r || (r === 'fail' ? !e.ok : e.ok))
      && (!from || toIso(new Date(e.ts)) >= from) && (!to || toIso(new Date(e.ts)) <= to)
      && (e.action + ' ' + e.target + ' ' + auditDetail(e) + ' ' + e.user).toLowerCase().includes(q))
    .slice(0, 300)
    .map(e => `<tr><td>${esc(fmtDateTime(e.ts))}</td><td>${esc(e.user)}</td><td>${esc(e.action)}</td><td>${esc(e.target)}</td><td class="wrap">${esc(auditDetail(e))}</td><td class="${e.ok ? 'Paid' : 'Unpaid'}">${e.ok ? 'OK' : 'Failed'}</td></tr>`).join('')
    || '<tr><td colspan="6" class="mut">No entries match.</td></tr>';
}
function auditCard() {
  const names = [...new Set(DATA.audit.map(e => e.user))].sort();
  const refresh = `oninput="$('#audRows').innerHTML = auditRows()" onchange="$('#audRows').innerHTML = auditRows()"`;
  return `<div class="card"><h3>Audit log (${DATA.audit.length} entries)</h3>
      <p class="mut">Every login, bill, payment, cash hand-over, deposit, change of rates or accounts, reprint and export is recorded here with who and when.
      Nobody can edit or delete entries. The latest 5,000 are kept; export the log as CSV regularly.</p>
      <div class="filters">
        <input id="lq" ${refresh} placeholder="Search action, account, detail">
        <select id="lu" ${refresh}><option value="">All users</option>${names.map(n => `<option>${esc(n)}</option>`).join('')}</select>
        <select id="lr" ${refresh}><option value="">All results</option><option value="ok">OK</option><option value="fail">Failed / blocked</option></select>
        <label class="inl">From <input id="lf" type="date" ${refresh}></label><label class="inl">To <input id="lt" type="date" ${refresh}></label>
      </div>
      <button class="s" onclick="exportAudit()">Export CSV</button>
      <div class="tw"><table><tr><th>When</th><th>User</th><th>Action</th><th>Target</th><th>Detail</th><th>Result</th></tr><tbody id="audRows">${auditRows()}</tbody></table></div></div>`;
}

function readingEntriesCard() {
  const rows = [...(DATA.readingEntries || [])]
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    .map(entry => {
      const customer = customerOf(entry.account);
      const invalid = entry.status === 'invalid';
      const billed = entry.status === 'billed';
      const status = invalid
        ? `Invalid${entry.issue ? ': ' + entry.issue : ''}`
        : billed ? `Bill generated: ${entry.billNo || ''}` : 'Valid, not billed';
      const entered = entry.reading == null ? '' : String(entry.reading);
      const reader = [entry.readBy, entry.submittedBy].filter(Boolean).join(' (')
        + (entry.readBy && entry.submittedBy ? ')' : '');
      return `<tr><td>${esc(fmtDateTime(entry.updatedAt))}</td><td>${esc(reader)}</td>
        <td>${esc(entry.account || '')}</td><td>${esc(customer ? customer.name : '')}</td>
        <td>${esc(entry.previous == null ? '' : String(entry.previous))}</td><td>${esc(entered)}</td>
        <td>${esc(entry.readingDate || '')}</td><td class="${invalid ? 'Unpaid' : billed ? 'Paid' : 'Partial'}">${esc(status)}</td>
        <td class="wrap">${esc(entry.remarks || '')}</td></tr>`;
    }).join('') || '<tr><td colspan="9" class="mut">No meter-reading inputs saved yet.</td></tr>';
  return `<div class="card"><h3>Meter reading inputs (${(DATA.readingEntries || []).length})</h3>
      <p class="mut">Inputs from staff appear here automatically, including invalid or unfinished readings. They are not official bills unless a bill was generated.</p>
      <div class="tw"><table><tr><th>Last updated</th><th>Read by</th><th>Account</th><th>Consumer</th><th>Previous</th><th>Entered</th><th>Reading date</th><th>Status</th><th>Remarks</th></tr>${rows}</table></div></div>`;
}

function exportAudit() {
  if (!user || user.role !== 'admin') return;
  audit('AUDIT LOG EXPORTED', 'CSV');
  downloadText('audit-log-' + today() + '.csv', toCsv([['time', 'user', 'role', 'action', 'target', 'detail', 'ok'],
    ...DATA.audit.map(e => [e.ts, e.user, e.role, e.action, e.target, auditDetail(e), e.ok])]));
}

/* ======================================================================
   Reports (Settings > Reports for the admin; menu item for teller and cashier)
   ====================================================================== */
const reportPayments = () => DATA.payments.filter(p => payDay(p) === reportDate && (user.role !== 'teller' || p.teller === user.name));

function zoneSummaryRows() {
  return ZONES.map(z => {
    const bills = DATA.bills.filter(b => (b.zone || (customerOf(b.account) || {}).zone) === z && (b.readingDate || '').slice(0, 7) === reportMonth);
    const unpaid = sumOf(bills.filter(isOpen), b => amountDueOn(b));
    return [zoneLabel(z), customersInZone(z).length, bills.length, sumOf(bills, b => Number(b.consumption) || 0), money(sumOf(bills, b => b.total)), money(sumOf(bills, b => b.paid || 0)), money(unpaid)];
  });
}

function reportsBody() {
  const pays = reportPayments();
  const nameOf = account => (customerOf(account) || { name: '' }).name;
  const rows = pays.map(p => `<tr><td>${esc(p.or)}</td><td>${esc(p.account)}</td><td>${esc(nameOf(p.account))}</td><td>${esc(billingMonthLabel(DATA.bills.find(b => b.no === p.billNo) || {}))}</td><td>${money(p.amountPaid)}</td><td>${esc(p.teller)}</td></tr>`).join('');
  const cash = DATA.remittances.filter(r => toIso(new Date(r.date)) === reportDate && (user.role !== 'teller' || r.teller === user.name));
  const deps = user.role === 'teller' ? [] : DATA.deposits.filter(d => toIso(new Date(d.date)) === reportDate);
  const month = new Date(reportMonth + '-01T00:00:00').toLocaleDateString('en', { month: 'long', year: 'numeric' });
  return `<div class="card"><h3>Daily collection report</h3>
      <label>Date${datePicker('rpd', reportDate, 'setReportDate()')}<span id="rpdHint" class="field-hint" aria-live="polite"></span></label>
      <div class="g"><div class="st"><b>${pays.length}</b><span>Receipts</span></div><div class="st"><b>${money(sumOf(pays, p => p.amountPaid))}</b><span>Total collected (PHP)</span></div></div>
      <div class="tw"><table><tr><th>OR no.</th><th>Account</th><th>Name</th><th>Billing month</th><th>Amount</th><th>Teller</th></tr>
        ${rows || '<tr><td colspan="6" class="mut">No payments on this date.</td></tr>'}</table></div>
      <button class="p" onclick="printCollectionReport()">Print / Save as PDF</button>
      <button class="s" onclick="exportCollectionCsv()">Export CSV</button></div>
    <div class="card"><h3>Cash hand-over and deposits on ${esc(fmtDate(reportDate))}</h3>
      <div class="tw"><table><tr><th>Hand-over no.</th><th>Teller</th><th>Receipts</th><th>Total</th><th>Counted</th><th>Status</th></tr>
        ${cash.map(r => `<tr><td>${r.id}</td><td>${esc(r.teller)}</td><td>${r.receipts.length}</td><td>${money(r.total)}</td><td>${r.counted == null ? '' : money(r.counted)}</td><td class="${r.status}">${r.status}</td></tr>`).join('') || '<tr><td colspan="6" class="mut">No hand-overs on this date.</td></tr>'}</table></div>
      ${user.role === 'teller' ? '' : `<div class="tw"><table><tr><th>Deposit no.</th><th>Bank</th><th>Slip no.</th><th>Amount</th></tr>
        ${deps.map(d => `<tr><td>${d.id}</td><td>${esc(d.bank)}</td><td>${esc(d.reference)}</td><td>${money(d.amount)}</td></tr>`).join('') || '<tr><td colspan="4" class="mut">No deposits on this date.</td></tr>'}</table></div>`}</div>
    <div class="card"><h3>Billing summary by zone</h3>
      <label>Reading month<input type="month" value="${esc(reportMonth)}" max="${today().slice(0, 7)}" onchange="setReportMonth(this.value)"></label>
      <div class="tw"><table><tr><th>Zone</th><th>Consumers</th><th>Bills</th><th>Usage (cu.m)</th><th>Billed (PHP)</th><th>Paid (PHP)</th><th>Unpaid (PHP)</th></tr>
        ${zoneSummaryRows().map(r => '<tr>' + r.map(x => `<td>${esc(x)}</td>`).join('') + '</tr>').join('')}</table></div>
      <button class="p" onclick="printZoneSummary()">Print / Save as PDF for ${esc(month)}</button></div>`;
}
VIEWS.reports = () => (user.role === 'teller' || user.role === 'cashier') ? reportsBody() : '<div class="card"><p class="mut">Reports for the administrator are in Settings.</p></div>';

function setReportDate() {
  const v = $('#rpd').value, hint = $('#rpdHint');
  if (!v) return;                                   // still typing
  if (v > today()) { if (hint) hint.textContent = 'The report date cannot be in the future.'; return; }
  reportDate = v;
  render();
}
function setReportMonth(v) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(v) || v > today().slice(0, 7)) return;
  reportMonth = v;
  render();
}
function printCollectionReport() {
  const pays = reportPayments();
  audit('REPORT PRINTED', 'collections ' + reportDate);
  printDoc('Daily collection report - ' + fmtDate(reportDate), printTable(['OR no.', 'Account', 'Name', 'Amount (PHP)', 'Teller'],
    pays.map(p => [p.or, p.account, (customerOf(p.account) || {}).name || '', money(p.amountPaid), p.teller]), ['Total', '', '', money(sumOf(pays, p => p.amountPaid)), '']));
}
function exportCollectionCsv() {
  const pays = reportPayments();
  audit('REPORT EXPORTED', 'collections ' + reportDate);
  downloadText(`collections-${reportDate}.csv`, toCsv([['OR no', 'account', 'name', 'billing month', 'amount', 'teller'],
    ...pays.map(p => [p.or, p.account, (customerOf(p.account) || {}).name || '', billingMonthLabel(DATA.bills.find(b => b.no === p.billNo) || {}), p.amountPaid, p.teller])]));
}
function printZoneSummary() {
  audit('REPORT PRINTED', 'zone summary ' + reportMonth);
  printDoc('Billing summary by zone - ' + reportMonth, printTable(['Zone', 'Consumers', 'Bills', 'Usage (cu.m)', 'Billed (PHP)', 'Paid (PHP)', 'Unpaid (PHP)'], zoneSummaryRows()));
}

/* ======================================================================
   My Profile (admin via Settings; other roles via menu)
   ====================================================================== */
VIEWS.profile = () => {
  const info = staffInfo(user.role);
  let accepted = null;
  try { accepted = JSON.parse(localStorage.getItem(TERMS_ACCEPTANCE_KEY) || '[]').filter(a => a.username === user.username).pop(); } catch (e) { /* ignore */ }
  const mine = DATA.audit.filter(e => e.user === user.username).slice(-15).reverse()
    .map(e => `<tr><td>${esc(fmtDateTime(e.ts))}</td><td>${esc(e.action)}</td><td>${esc(e.target)}</td><td class="${e.ok ? 'Paid' : 'Unpaid'}">${e.ok ? 'OK' : 'Failed'}</td></tr>`).join('');
  const passwordMaxLength = 64;
  const pw = (id, label, auto, placeholder) => `<label for="${id}">${label}</label><div class="password-field profile-password"><input id="${id}" type="password" autocomplete="${auto}" minlength="8" maxlength="${passwordMaxLength}" placeholder="${placeholder}" oninput="$('#profileMsg').textContent=''"><button type="button" class="password-toggle" aria-label="Show password" title="Show password" onclick="togglePasswordVisibility('${id}',this)">${passwordVisibilityIcon(false)}</button></div>`;
  return `<div class="card"><h3>My profile</h3><div class="tw"><table>
      <tr><th>Name</th><td>${esc(user.name)}</td></tr>
      <tr><th>Role</th><td>${esc(roleName(user.role))}</td></tr>
      <tr><th>Username</th><td>${esc(user.username)}</td></tr>
      <tr><th>Previous login</th><td>${info.previousLogin ? esc(fmtDateTime(info.previousLogin)) : '<span class="mut">first login on this device</span>'}</td></tr>
      <tr><th>Password last changed</th><td>${info.passwordChangedAt ? esc(fmtDateTime(info.passwordChangedAt)) : '<span class="mut">not changed</span>'}</td></tr>
      <tr><th>Terms &amp; Privacy Notice</th><td>${accepted ? `accepted ${esc(fmtDateTime(accepted.acceptedAt))} (version ${esc(accepted.version)})` : '<span class="mut">no record</span>'}</td></tr>
    </table></div></div>
    <div class="card"><h3>Change my password</h3>
      ${pw('pf0', 'Current password', 'current-password', 'Current password')}${pw('pf1', `New password (8–${passwordMaxLength} characters)`, 'new-password', 'New password')}${pw('pf2', 'Repeat new password', 'new-password', 'Repeat new password')}
      <p id="profileMsg" class="form-error" role="alert" aria-live="polite"></p>
      <button class="p" onclick="changeOwnPassword()">Save new password</button></div>
    <div class="card"><h3>My recent activity</h3><div class="tw"><table><tr><th>When</th><th>Action</th><th>Target</th><th>Result</th></tr>
      ${mine || '<tr><td colspan="4" class="mut">Nothing yet.</td></tr>'}</table></div></div>`;
};

async function changeOwnPassword() {
  if (!user) return;
  const msg = $('#profileMsg');
  const fail = text => { msg.className = 'form-error'; msg.textContent = text; };
  const isCloudAccount = cloudWritesEnabled;
  if (isCloudAccount && (!navigator.onLine || cloudOfflineMode || cloudDirty)) {
    return fail('Connect to the internet and send any saved changes before changing your password.');
  }
  const current = $('#pf0').value, next = $('#pf1').value, again = $('#pf2').value;
  if (!current || !next || !again) return fail('Fill in all three password fields.');
  const maxLength = 64;
  if (next.length < 8 || next.length > maxLength) return fail(`The new password must be 8–${maxLength} characters.`);
  if (next === current) return fail('The new password must be different from the current one.');
  if (next !== again) return fail('The two new passwords do not match.');
  try {
    if (isCloudAccount) {
      await cloudChangePassword(current, next);
      await cloudRememberOfflineLogin(
        { username: user.username, full_name: user.name, role: user.role, assigned_zones: user.assignedZones || [] },
        next,
        DATA,
        cloudRevision
      );
      let timestampWarning = '';
      try {
        const result = await cloudMarkOwnPasswordChanged();
        staffInfo(user.role).passwordChangedAt = result.passwordChangedAt || new Date().toISOString();
      } catch (error) {
        timestampWarning = `Password changed, but its date could not be saved: ${error.message || 'try again later.'}`;
        staffInfo(user.role).passwordChangedAt = new Date().toISOString();
      }
      msg.className = timestampWarning ? 'form-error' : 'form-success';
      msg.textContent = timestampWarning || 'Password changed.';
    } else {
      const account = USERS[user.username];
      if (!account || account.password !== current) return fail('The current password is incorrect.');
      const accounts = Object.values(USERS).map(item => item.username === user.username
        ? { ...item, password: next }
        : { ...item });
      if (!saveUsers(accounts)) return fail('Could not save your new password on this device.');
      staffInfo(user.role).passwordChangedAt = new Date().toISOString();
      msg.className = 'form-success';
      msg.textContent = 'Password changed on this device.';
    }
    audit('PASSWORD CHANGED', user.username);
    ['pf0', 'pf1', 'pf2'].forEach(id => { $('#' + id).value = ''; });
  } catch (error) {
    fail(error.message || 'Could not change your password. Please try again.');
  }
}
