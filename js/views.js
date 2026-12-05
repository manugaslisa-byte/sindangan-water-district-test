/* ======================================================================
   views.js - the screens
   Each screen is a function that returns HTML text. app.js puts that HTML
   on the page. Buttons call the functions in this file (onclick="...").
   Screen state (user, selected, lastBill ...) lives in app.js.
   Screens: Dashboard, Customers, Meter Reading, Payments (teller),
            Turn Over (teller), Deposits (cashier), Archive, Records, Settings.
   ====================================================================== */

const VIEWS = {};
let consumerRecordAccount = null;
let editingConsumerAccount = null;
let editingBillReadingNo = null;
const BILL_READING_EDIT_WINDOW_MS = 20 * 60 * 1000;

function canEditBillReading(bill) {
  if (!bill || bill.status !== 'Unpaid' || Number(bill.paid || 0) !== 0
    || DATA.payments.some(p => p.account === bill.account && p.billNo === bill.no)) return false;
  const generatedAt = Date.parse(bill.createdAt || '');
  const elapsed = Date.now() - generatedAt;
  if (!Number.isFinite(generatedAt) || elapsed < 0 || elapsed >= BILL_READING_EDIT_WINDOW_MS) return false;
  const latestBill = DATA.bills.filter(b => b.account === bill.account).sort((a, b) =>
    b.readingDate.localeCompare(a.readingDate) || b.no.localeCompare(a.no))[0];
  return latestBill === bill;
}

/* A list of customers the user can pick from while typing */
const sortedCustomers = (list = DATA.customers) => [...list].sort((a, b) =>
  String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' })
  || String(a.account || '').localeCompare(String(b.account || ''), undefined, { numeric: true }));

const customerDatalist = (list = DATA.customers) =>
  `<datalist id="cl">${sortedCustomers(list).map(c => `<option value="${esc(c.account)}">${esc(c.name)}</option>`).join('')}</datalist>`;

const classOptions = chosen =>
  DATA.config.rates.map(r => `<option ${r.classification === chosen ? 'selected' : ''}>${esc(r.classification)}</option>`).join('');

const miniButton = (label, onclick) =>
  `<button class="s" style="margin:0;padding:4px 8px" onclick="${onclick}">${label}</button>`;

let usageMonth = today().slice(0, 7);

/* ---------------------------------------------------------------- Dashboard */
const roleName = role => role === 'admin' ? 'Administrator'
  : role === 'reader' ? 'Meter Reader' : role[0].toUpperCase() + role.slice(1);
const dashboardLink = (tab, label) => MENU[user.role].includes(tab)
  ? `<button type="button" class="s" onclick="go('${tab}')">${label}</button>` : '';

VIEWS.dash = () => {
  const role = user.role;
  const open = DATA.bills.filter(isOpen);
  const outstanding = sumOf(open, b => amountDueOn(b));
  const collected = sumOf(DATA.payments, p => p.amountPaid);
  const toTurnOver = sumOf(DATA.payments.filter(p => !p.remittanceId), p => p.amountPaid);
  const forDeposit = sumOf(DATA.remittances.filter(r => r.status !== 'Deposited'), r => r.status === 'Received' ? r.counted : r.total);
  const box = (value, label) => `<div class="st"><b>${value}</b><span>${label}</span></div>`;
  const usageBills = DATA.bills.filter(b => b.readingDate && b.readingDate.slice(0, 7) === usageMonth);
  const totalUsage = sumOf(usageBills, b => Number(b.consumption) || 0);
  const monthLabel = new Date(usageMonth + '-01T00:00:00').toLocaleDateString('en', { month: 'long', year: 'numeric' });
  const readAccounts = new Set(usageBills.map(b => b.account));
  const remainingReads = Math.max(0, DATA.customers.length - readAccounts.size);
  const quickLinks = links => `<div class="card"><h3>Quick actions</h3>${links.map(([tab, label]) => dashboardLink(tab, label)).join('')}</div>`;

  if (role === 'reader') {
    return `<div class="card"><h2>${roleName(role)} dashboard</h2><p>Read meters, generate bills, and check the remaining reading workload.</p></div>
      <div class="card"><h3>Reading progress</h3>
        <label>Reading month<input type="month" value="${esc(usageMonth)}" onchange="selectUsageMonth(this.value)"></label>
        <div class="g">
          ${box(usageBills.length, 'Bills generated in ' + monthLabel)}
          ${box(remainingReads, 'Consumers without a reading this month')}
          ${box(formatNumber(totalUsage) + ' cu.m', 'Usage recorded this month')}
          ${box(DATA.customers.length, 'Consumers available to read')}
        </div></div>
      ${quickLinks([['read', 'Start meter reading'], ['customers', 'View consumers'], ['records', 'View bills and records'], ['archive', 'Check unpaid archive']])}`;
  }

  if (role === 'teller') {
    const ownPayments = DATA.payments.filter(p => p.teller === user.name);
    const ownPending = ownPayments.filter(p => !p.remittanceId);
    const ownRemittances = DATA.remittances.filter(r => r.teller === user.name);
    return `<div class="card"><h2>${roleName(role)} dashboard</h2><p>Record consumer payments and turn over collected cash to the cashier.</p></div>
      <div class="g">
        ${box(ownPayments.length, 'Payments recorded by you')}
        ${box(money(sumOf(ownPending, p => p.amountPaid)), 'Cash waiting for turn-over')}
        ${box(ownRemittances.filter(r => r.status === 'Pending').length, 'Turn-overs awaiting cashier')}
        ${box(open.length, 'Outstanding bills')}
      </div>
      ${quickLinks([['pay', 'Record a payment'], ['turnover', 'Turn over collections'], ['customers', 'Find a consumer'], ['reports', 'Open reports'], ['records', 'View records'], ['archive', 'Check unpaid archive']])}`;
  }

  if (role === 'cashier') {
    const pendingRemittances = DATA.remittances.filter(r => r.status === 'Pending');
    const receivedRemittances = DATA.remittances.filter(r => r.status === 'Received');
    const depositedTotal = sumOf(DATA.deposits, d => d.amount);
    return `<div class="card"><h2>${roleName(role)} dashboard</h2><p>Receive cash hand-overs from tellers, reconcile amounts, and record bank deposits.</p></div>
      <div class="g">
        ${box(pendingRemittances.length, 'Teller hand-overs to receive')}
        ${box(money(sumOf(pendingRemittances, r => r.total)), 'Expected cash to receive')}
        ${box(receivedRemittances.length, 'Received hand-overs to deposit')}
        ${box(money(depositedTotal), 'Total recorded deposits')}
      </div>
      ${quickLinks([['deposit', 'Receive cash / record deposit'], ['reports', 'Open reports'], ['records', 'View records'], ['archive', 'Check unpaid archive']])}`;
  }

  const accountUsage = new Map();
  usageBills.forEach(b => {
    const current = accountUsage.get(b.account) || { account: b.account, name: (customerOf(b.account) || {}).name || '', consumption: 0 };
    current.consumption += Number(b.consumption) || 0;
    accountUsage.set(b.account, current);
  });
  const topConsumers = [...accountUsage.values()]
    .sort((a, b) => b.consumption - a.consumption || a.name.localeCompare(b.name))
    .slice(0, 10);
  const zoneUsage = new Map();
  usageBills.forEach(b => {
    const zone = b.zone || (customerOf(b.account) || {}).zone || 'No zone';
    zoneUsage.set(zone, (zoneUsage.get(zone) || 0) + (Number(b.consumption) || 0));
  });
  const topZones = [...zoneUsage.entries()].sort((a, b) => b[1] - a[1]);
  const usageLabel = monthLabel;
  const usageSummary = `<div class="card" style="margin-top:14px"><h3>Water usage summary</h3>
      <label>Reading month<input type="month" value="${esc(usageMonth)}" onchange="selectUsageMonth(this.value)"></label>
      <p class="mut">Usage is grouped by the bill reading date, not the exact calendar days water was consumed.</p>
      <div class="g">
        ${box(formatNumber(totalUsage) + ' cu.m', 'Total usage in ' + usageLabel)}
        ${box(usageBills.length, 'Bills generated')}
        ${box(usageBills.length ? formatDecimal(totalUsage / usageBills.length) + ' cu.m' : '0.0 cu.m', 'Average per bill')}
        ${box(topConsumers.length ? formatNumber(topConsumers[0].consumption) + ' cu.m' : '0 cu.m', 'Highest consumer usage')}
      </div>
      <div class="g" style="margin-top:14px;align-items:start">
        <div><h3>Highest usage consumers</h3><div class="tw"><table>
          <tr><th>Account</th><th>Name</th><th>Usage</th></tr>
          ${topConsumers.map(c => `<tr><td>${esc(c.account)}</td><td>${esc(c.name)}</td><td>${formatNumber(c.consumption)} cu.m</td></tr>`).join('') || '<tr><td colspan="3" class="mut">No readings for this month.</td></tr>'}
        </table></div></div>
        <div><h3>Usage by zone</h3><div class="tw"><table>
          <tr><th>Zone</th><th>Total usage</th></tr>
          ${topZones.map(([zone, consumption]) => `<tr><td>${esc(zone === 'No zone' ? zone : zoneLabel(zone))}</td><td>${formatNumber(consumption)} cu.m</td></tr>`).join('') || '<tr><td colspan="2" class="mut">No readings for this month.</td></tr>'}
        </table></div></div>
      </div></div>`;
  return `<div class="card"><h2>Administrator dashboard</h2><p>Manage billing operations, staff access, rates, reports, and device backups.</p></div>
    <div class="g">
        ${box(DATA.customers.length, 'Consumers')}
        ${box(DATA.bills.length, 'Bills generated')}
        ${box(open.length, 'Outstanding bills')}
      ${box(archivedAccounts().length, 'In archive (unpaid)')}
      ${box(money(outstanding), 'Outstanding (PHP)')}
      ${box(money(collected), 'Collected (PHP)')}
      ${box(money(toTurnOver), 'With teller, not turned over')}
      ${box(money(forDeposit), 'With cashier, not deposited')}
    </div>
    ${quickLinks([['settings', 'Settings and administration'], ['customers', 'Manage consumers'], ['read', 'Meter reading'], ['pay', 'Payments'], ['turnover', 'Turn over'], ['deposit', 'Deposits'], ['archive', 'Unpaid archive'], ['records', 'All records']])}
    ${usageSummary}
    <div class="card" style="margin-top:14px"><h3>Workflow</h3>
      <p><b>1.</b> The meter reader reads the meter, generates the bill, and prints it on site.<br>
      <b>2.</b> The consumer pays the <b>teller</b> at the district office.<br>
      <b>3.</b> The teller turns the collections over to the <b>cashier</b>.<br>
      <b>4.</b> The cashier counts the cash and deposits it in the bank.<br>
      <b>5.</b> A consumer who has not paid after the disconnection date goes to the <b>Archive</b> automatically, and leaves it when the bill is paid in full.<br>
      Meter readers and cashiers never take a consumer's payment.</p></div>`;
};

function selectUsageMonth(month) {
  if (!/^\d{4}-\d{2}$/.test(month) || Number(month.slice(5)) < 1 || Number(month.slice(5)) > 12) return;
  usageMonth = month;
  render();
}

/* ---------------------------------------------------------------- Consumers */
function customerRows(query = '') {
  const q = query.toLowerCase();
  return sortedCustomers(DATA.customers)
    .filter(c => (c.account + c.name).toLowerCase().includes(q))
    .slice(0, 300)                                     // keep the screen fast
    .map(c => `<tr><td>${esc(c.account)}</td><td>${esc(c.name)}</td><td>${esc(displayAddress(c.address))}</td><td>${esc(c.meter)}</td><td>${esc(c.classification)}</td><td>${c.connectionStartDate ? fmtDate(c.connectionStartDate) : 'Not set'}</td><td>${hasPreviousReading(c) ? formatNumber(c.lastReading) : 'Not set'}</td><td>${miniButton('View records', `viewConsumerRecords('${esc(c.account)}')`)}</td></tr>`)
    .join('');
}

function showCustomerInList(account) {
  tab = 'customers';
  consumerRecordAccount = null;
  editingConsumerAccount = null;
  saveSession();
  render();
  const search = $('#customerSearch');
  if (!search) return;
  search.value = account;
  $('#custRows').innerHTML = customerRows(account);
  search.closest('.card').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function addCustomerCard() {
  const onInput = 'oninput="clearConsumerValidation()"';
  const onNameInput = 'oninput="filterConsumerName(this);clearConsumerValidation()"';
  const accountInput = 'onkeydown="handleConsumerAccountKeydown(event,this)" oninput="formatConsumerAccountInput(this);clearConsumerValidation()"';
  const meterInput = 'oninput="filterConsumerNumber(this,false);clearConsumerValidation()"';
  const required = '<span class="required-mark" aria-hidden="true">*</span>';
  return `<div class="card"><h3>Add consumer</h3><div class="g">
      <label>Account no. ${required}<input id="a1" placeholder="061-108-000" inputmode="numeric" ${accountInput}><span id="a1Hint" class="field-hint" aria-live="polite"></span></label>
      <div id="consumerIndividualName" class="consumer-name-fields">
        <label>First name ${required}<input id="a9" placeholder="Juan" autocomplete="given-name" ${onNameInput}><span id="a9Hint" class="field-hint" aria-live="polite"></span></label>
        <label>Last name ${required}<input id="a2" placeholder="Dela-cruz" autocomplete="family-name" ${onNameInput}><span id="a2Hint" class="field-hint" aria-live="polite"></span></label>
        <label>Middle name (optional)<input id="a11" autocomplete="additional-name" ${onNameInput}><span id="a11Hint" class="field-hint" aria-live="polite"></span></label>
      </div>
      <div id="consumerBusinessName" class="consumer-name-fields" hidden>
        <label>Commercial/business name ${required}<input id="a10" autocomplete="organization" ${onInput}></label>
      </div>
      <label>Service address<input id="a3" ${onInput}></label>
      <label>Meter no. ${required}<input id="a4" inputmode="numeric" ${meterInput}><span id="a4Hint" class="field-hint" aria-live="polite"></span></label>
      <label>Meter size<input id="a5" value="1/2" ${onInput}></label>
      <label>Connection start date ${required}${datePicker('a12', '', 'clearConsumerValidation()')}</label>
      <label>Classification ${required}<select id="a7" onchange="toggleConsumerNameFields();clearConsumerValidation()">${classOptions(DEFAULT_CLASS)}</select></label>
      <label>Zone ${required}<select id="a8" onchange="clearConsumerValidation()"><option value="">Select zone</option>${ZONES.map(z => `<option value="${z}">Zone ${z}</option>`).join('')}</select></label>
      <label>Starting meter reading at connection ${required}<input id="a6" type="text" inputmode="numeric" value="0" ${onInput}></label>
      <p class="mut">This reading is the baseline for the consumer's first bill.</p>
    </div><p id="consumerError" class="form-error" role="alert" aria-live="polite"></p>
    <button class="p" onclick="addCustomer()">Save consumer</button></div>`;
}

function uploadCard() {
  const p = importPreview;
  const preview = p ? `
      <p>Ready: <b>${p.newCount}</b> new, <b>${p.existingCount}</b> already exist, <b>${p.invalid.length}</b> with problems.</p>
      ${p.invalid.slice(0, 5).map(b => `<p class="mut">Row ${b.rowNo}: ${esc(b.reason)}</p>`).join('')}
      <button class="p" onclick="applyImport()">Import now</button>
      <button class="s" onclick="importPreview=null;render()">Cancel</button>` : '';
  return `<div class="card"><h3>Upload many consumers (CSV)</h3>
      <p class="mut">CSV columns: account, name, address, meter no., size, last reading, classification (blank = Domestic/Government), zone (1–9). Blank reading can be added later but cannot be billed. Save as CSV; format columns as Text to keep 1/2 from becoming a date.</p>
      <button class="s" onclick="downloadTemplate()">Download template</button>
      <label>CSV file<input type="file" accept=".csv,text/csv" onchange="readCustomerFile(this.files[0])"></label>
      <label><input type="checkbox" ${importUpdateExisting ? 'checked' : ''} onchange="importUpdateExisting=this.checked">Update consumers that already exist</label>
      ${preview}</div>`;
}

VIEWS.customers = () => {
  if (consumerRecordAccount && customerOf(consumerRecordAccount)) return consumerRecordsCard();
  return `
    ${user.role === 'admin' ? addCustomerCard() + uploadCard() : ''}
    <div class="card"><h3>Consumers (${DATA.customers.length})</h3>
      ${DATA.customers.length > 300 ? '<p class="mut">Showing up to 300 consumers. Search by account or name to find others.</p>' : ''}
      <input id="customerSearch" placeholder="Search name or account" oninput="$('#custRows').innerHTML = customerRows(this.value)">
      <div class="tw"><table><tr><th>Account</th><th>Name</th><th>Address</th><th>Meter</th><th>Classification</th><th>Connection start date</th><th>Last reading</th><th></th></tr>
      <tbody id="custRows">${customerRows()}</tbody></table></div></div>`;
};

function consumerRecordsCard() {
  const c = consumerRecordAccount && customerOf(consumerRecordAccount);
  if (!c) return '';
  const bills = DATA.bills.filter(b => b.account === c.account)
    .sort((a, b) => a.readingDate.localeCompare(b.readingDate) || a.no.localeCompare(b.no));
  const payments = DATA.payments.filter(p => p.account === c.account)
    .sort((a, b) => new Date(a.date) - new Date(b.date));
  const canPay = MENU[user.role].includes('pay');
  const openBills = bills.filter(isOpen);
  const payAllAction = canPay && openBills.length
    ? `<button class="p" onclick="payConsumerAll('${esc(c.account)}')">Pay all (${money(sumOf(openBills, b => amountDueOn(b)))})</button>`
    : '';
  const billRows = bills.map(bill => {
    const balance = isOpen(bill) ? amountDueOn(bill)
      : bill.status === 'Rolled' ? 0
        : Math.max(0, bill.total - bill.paid);
    const action = isOpen(bill) && canPay
      ? miniButton('Pay this month', `payConsumerBill('${esc(c.account)}','${esc(bill.no)}')`)
      : '';
    return `<tr><td>${esc(billingMonthLabel(bill))}</td><td>${fmtDate(bill.readingDate)}</td><td>${formatNumber(bill.consumption)} cu.m</td><td>${money(bill.total)}</td><td>${money(bill.paid || 0)}</td><td>${money(balance)}</td><td class="${esc(bill.status)}">${esc(bill.status)}</td><td>${action}</td></tr>`;
  }).join('');
  const paymentRows = payments.map(payment => {
    const bill = DATA.bills.find(b => b.no === payment.billNo);
    return `<tr><td>${esc(payment.or)}</td><td>${esc(bill ? billingMonthLabel(bill) : 'Unknown month')}</td><td>${fmtDate(payment.date)}</td><td>${money(payment.amountPaid)}</td><td>${money(payment.balance)}</td><td>${esc(payment.teller)}</td></tr>`;
  }).join('');
  const editForm = user.role === 'admin' && editingConsumerAccount === c.account
    ? consumerEditForm(c)
    : '';
  return `<div class="card"><h3>Consumer history: ${esc(c.name)}</h3>
      <p class="mut">Account ${esc(c.account)} | ${esc(displayAddress(c.address))} | ${esc(c.classification)}</p>
      <button class="s" onclick="closeConsumerRecords()">Back</button>
      ${user.role === 'admin' ? `<button class="s" onclick="${editingConsumerAccount === c.account ? 'cancelConsumerEdit()' : `editConsumer('${esc(c.account)}')`}">${editingConsumerAccount === c.account ? 'Cancel edit' : 'Edit consumer info'}</button>` : ''}
      ${editForm}
      ${payAllAction}
      <h3>Monthly bills</h3><div class="tw"><table>
        <tr><th>Billing month</th><th>Reading date</th><th>Usage</th><th>Total</th><th>Paid</th><th>Balance</th><th>Status</th><th></th></tr>
        ${billRows || '<tr><td colspan="8" class="mut">No bills for this consumer yet.</td></tr>'}
      </table></div>
      <h3 style="margin-top:14px">Payments</h3><div class="tw"><table>
        <tr><th>OR no.</th><th>Billing month</th><th>Payment date</th><th>Amount paid</th><th>Balance after payment</th><th>Teller</th></tr>
        ${paymentRows || '<tr><td colspan="6" class="mut">No payments for this consumer yet.</td></tr>'}
      </table></div></div>`;
}

function consumerEditForm(c) {
  const zone = zoneOf(c);
  const zones = [...ZONES, ...(zone === NO_ZONE ? [NO_ZONE] : [])];
  return `<div class="card"><h3>Edit consumer information</h3>
      <p class="mut">Account number cannot be changed because it is linked to billing and payment history. The current meter reading is used for the next bill; it cannot be lower than an existing bill reading.</p>
      <div class="g">
        <label>Account number<input value="${esc(c.account)}" disabled></label>
        <label>Consumer name<input id="editConsumerName" maxlength="80" value="${esc(c.name)}"></label>
        <label>Service address<input id="editConsumerAddress" maxlength="200" value="${esc(c.address || '')}"></label>
        <label>Meter number<input id="editConsumerMeter" inputmode="numeric" value="${esc(c.meter)}"></label>
        <label>Meter size<input id="editConsumerSize" maxlength="20" value="${esc(c.size || '')}"></label>
        <label>Classification<select id="editConsumerClass">${classOptions(c.classification)}</select></label>
        <label>Connection start date<input id="editConsumerDate" type="date" value="${esc(c.connectionStartDate || '')}"></label>
        <label>Zone<select id="editConsumerZone">${zones.map(z => `<option value="${esc(z)}" ${z === zone ? 'selected' : ''}>${esc(zoneLabel(z))}</option>`).join('')}</select></label>
        <label>Current meter reading<input id="editConsumerReading" inputmode="numeric" value="${hasPreviousReading(c) ? esc(c.lastReading) : ''}"></label>
      </div>
      <p id="editConsumerError" class="form-error" role="alert" aria-live="polite"></p>
      <button class="p" onclick="saveConsumerInfo('${esc(c.account)}')">Save consumer info</button>
      <button class="s" onclick="cancelConsumerEdit()">Cancel</button></div>`;
}

function editConsumer(account) {
  if (!user || user.role !== 'admin') return appAlert('Only the administrator can edit consumer information.');
  if (!customerOf(account)) return appAlert('Consumer not found.');
  editingConsumerAccount = account;
  render();
}

function cancelConsumerEdit() {
  editingConsumerAccount = null;
  render();
}

function saveConsumerInfo(account) {
  if (!user || user.role !== 'admin') return appAlert('Only the administrator can edit consumer information.');
  const c = customerOf(account);
  if (!c || editingConsumerAccount !== account) return appAlert('Consumer not found.');
  const name = $('#editConsumerName').value.trim();
  const address = $('#editConsumerAddress').value.trim();
  const meter = $('#editConsumerMeter').value.trim();
  const size = $('#editConsumerSize').value.trim();
  const classification = $('#editConsumerClass').value;
  const connectionStartDate = $('#editConsumerDate').value;
  const zone = $('#editConsumerZone').value;
  const readingText = $('#editConsumerReading').value.trim();
  const error = $('#editConsumerError');
  const fail = message => { error.textContent = message; };

  if (!name) return fail('Enter the consumer name.');
  if (!meter || !/^\d+$/.test(meter)) return fail('Meter number must contain numbers only.');
  if (!size) return fail('Enter the meter size.');
  if (!DATA.config.rates.some(rate => rate.classification === classification)) return fail('Choose a valid classification.');
  if (connectionStartDate && Number.isNaN(new Date(connectionStartDate + 'T00:00:00').getTime())) return fail('Enter a valid connection start date.');
  if (![...ZONES, NO_ZONE].includes(zone)) return fail('Choose a valid zone.');
  if (readingText && !/^\d+$/.test(readingText)) return fail('Current meter reading must be a non-negative whole number, or blank if not set.');
  const billReadings = DATA.bills.filter(bill => bill.account === account).map(bill => Number(bill.present)).filter(Number.isFinite);
  if (billReadings.length && (!readingText || Number(readingText) < Math.max(...billReadings))) {
    return fail(`Current meter reading cannot be blank or lower than the latest billed reading (${formatNumber(Math.max(...billReadings))}).`);
  }

  c.name = name.toUpperCase();
  c.address = address.toUpperCase();
  c.meter = meter;
  c.size = size;
  c.classification = classification;
  c.connectionStartDate = connectionStartDate;
  c.zone = zone === NO_ZONE ? '' : zone;
  c.lastReading = readingText ? Number(readingText) : null;
  delete c.firstName;
  delete c.middleName;
  delete c.lastName;
  delete c.businessName;
  editingConsumerAccount = null;
  audit('CONSUMER UPDATED', account, 'consumer information updated');
  render();
  appAlert('Consumer information saved.');
}

function viewConsumerRecords(account) {
  if (!customerOf(account)) return appAlert('Consumer not found.');
  if (consumerRecordAccount !== account) editingConsumerAccount = null;
  consumerRecordAccount = account;
  saveSession();
  render();
}

function closeConsumerRecords() {
  consumerRecordAccount = null;
  editingConsumerAccount = null;
  saveSession();
  render();
}

function payConsumerBill(account, billNo) {
  const bill = DATA.bills.find(b => b.no === billNo && b.account === account && isOpen(b));
  if (!bill) return appAlert('That monthly bill is no longer unpaid.');
  if (!MENU[user.role].includes('pay')) return appAlert('You do not have permission to record payments.');
  const c = customerOf(account);
  if (!saveZonePreference('payZone', zoneOf(c))) return;
  rememberCurrentPage();
  selected = account;
  selectedBillNo = billNo;
  payAllOutstanding = false;
  lastBulkReceipts = [];
  consumerRecordAccount = null;
  lastBill = lastReceipt = null;
  reprintText = '';
  tab = 'pay';
  saveSession();
  render();
}

function payConsumerAll(account) {
  const c = customerOf(account);
  if (!c) return appAlert('Consumer not found.');
  if (!MENU[user.role].includes('pay')) return appAlert('You do not have permission to record payments.');
  if (!openBillsOf(account).length) return appAlert('This consumer has no unpaid monthly bills.');
  if (!saveZonePreference('payZone', zoneOf(c))) return;
  rememberCurrentPage();
  selected = account;
  selectedBillNo = null;
  payAllOutstanding = true;
  lastReceipt = null;
  lastBulkReceipts = [];
  reprintText = '';
  tab = 'pay';
  saveSession();
  render();
}

function addCustomer() {
  const account = $('#a1').value.trim().replace(/-+$/, '');
  const lastName = $('#a2').value.trim();
  const firstName = $('#a9').value.trim();
  const middleName = $('#a11').value.trim();
  const businessName = $('#a10').value.trim();
  const address = $('#a3').value.trim();
  const meter = $('#a4').value.trim();
  const size = $('#a5').value.trim();
  const connectionStartDate = $('#a12').value;
  const reading = $('#a6').value.trim();
  const classification = $('#a7').value;
  const zone = $('#a8').value;
  const invalid = [];
  let message = '';
  const isCommercial = classification.startsWith('Commercial');
  const name = isCommercial ? businessName : [firstName, middleName, lastName].filter(Boolean).join(' ');
  if (!account || !meter || (isCommercial ? !businessName : !lastName || !firstName)) {
    message = isCommercial
      ? 'Invalid consumer: account number, commercial/business name, and meter number are required.'
      : 'Invalid consumer: account number, first name, last name, and meter number are required.';
    if (!account) invalid.push('a1');
    if (!meter) invalid.push('a4');
    if (isCommercial && !businessName) invalid.push('a10');
    if (!isCommercial && !lastName) invalid.push('a2');
    if (!isCommercial && !firstName) invalid.push('a9');
  } else if (!/^\d+(?:-\d+)*$/.test(account)) {
    message = 'Invalid consumer: account number may contain numbers and hyphens only.';
    invalid.push('a1');
  } else if (!/^\d+$/.test(meter)) {
    message = 'Invalid consumer: meter number must contain numbers only.';
    invalid.push('a4');
  } else if (!isCommercial && (!isLetterName(lastName) || !isLetterName(firstName) || (middleName && !isLetterName(middleName)))) {
    message = 'Invalid consumer: first, middle, and last names may contain letters only.';
    if (!isLetterName(firstName)) invalid.push('a9');
    if (!isLetterName(lastName)) invalid.push('a2');
    if (middleName && !isLetterName(middleName)) invalid.push('a11');
  } else if (customerOf(account)) {
    message = 'Invalid consumer: that account number already exists.';
    invalid.push('a1');
  } else if (!connectionStartDate || Number.isNaN(new Date(connectionStartDate + 'T00:00:00').getTime())) {
    message = 'Invalid consumer: enter a valid connection start date.';
    invalid.push('a12');
  } else if (!/^\d+$/.test(reading)) {
    message = 'Invalid consumer: initial reading must be a non-negative whole number.';
    invalid.push('a6');
  } else if (!ZONES.includes(zone)) {
    message = 'Invalid consumer: choose a valid zone.';
    invalid.push('a8');
  } else if (!DATA.config.rates.some(rate => rate.classification === classification)) {
    message = 'Invalid consumer: choose a valid classification.';
    invalid.push('a7');
  }
  if (message) return showConsumerValidation(message, invalid);
  clearConsumerValidation();
  const newCustomer = {
    account,
    name: name.toUpperCase(),
    ...(isCommercial ? { businessName: name.toUpperCase() } : {
      firstName: firstName.toUpperCase(),
      middleName: middleName.toUpperCase(),
      lastName: lastName.toUpperCase()
    }),
    address: address.toUpperCase(), meter, size: size || '1/2', connectionStartDate,
    classification, lastReading: Number(reading), zone
  };
  DATA.customers.push(newCustomer);
  audit('CONSUMER ADDED', account, name.toUpperCase());
  showCustomerInList(account);
}

function toggleConsumerNameFields() {
  const isCommercial = $('#a7').value.startsWith('Commercial');
  $('#consumerIndividualName').hidden = isCommercial;
  $('#consumerBusinessName').hidden = !isCommercial;
}

function filterConsumerName(field) {
  const original = field.value;
  field.value = original.replace(/[^\p{L}\p{M} .'-]/gu, '');
  const hint = $('#' + field.id + 'Hint');
  if (hint) hint.textContent = original === field.value ? '' : 'Invalid';
}

function filterConsumerNumber(field, allowHyphen) {
  const original = field.value;
  const filtered = original.replace(allowHyphen ? /[^0-9-]/g : /[^0-9]/g, '');
  field.value = filtered;
  const hint = $('#' + field.id + 'Hint');
  if (hint) hint.textContent = original === filtered ? '' : 'Invalid';
}

function formatConsumerAccountInput(field) {
  const original = field.value;
  const cursor = Number.isInteger(field.selectionStart) ? field.selectionStart : original.length;
  const digitsBeforeCursor = original.slice(0, cursor).replace(/\D/g, '').length;
  const digits = original.replace(/\D/g, '');
  const groups = digits.match(/.{1,3}/g) || [];
  let formatted = groups.join('-');
  if (digits.length === 3 || digits.length === 6) formatted += '-';
  field.value = formatted;
  const nextCursor = digitsBeforeCursor + Math.floor(digitsBeforeCursor / 3);
  field.setSelectionRange(nextCursor, nextCursor);
  const hint = $('#' + field.id + 'Hint');
  if (hint) hint.textContent = original.replace(/[0-9-]/g, '') ? 'Invalid' : '';
}

function handleConsumerAccountKeydown(event, field) {
  if (event.key !== 'Backspace' && event.key !== 'Delete') return;
  const start = field.selectionStart;
  const end = field.selectionEnd;
  if (start !== end) return;

  const backspaceAtSeparator = event.key === 'Backspace' && start > 0 && field.value[start - 1] === '-';
  const deleteAtSeparator = event.key === 'Delete' && field.value[start] === '-';
  if (!backspaceAtSeparator && !deleteAtSeparator) return;

  const digits = field.value.replace(/\D/g, '');
  const digitsBeforeCursor = field.value.slice(0, start).replace(/\D/g, '').length;
  const removeIndex = event.key === 'Backspace' ? digitsBeforeCursor - 1 : digitsBeforeCursor;
  if (removeIndex < 0 || removeIndex >= digits.length) return;

  event.preventDefault();
  field.value = digits.slice(0, removeIndex) + digits.slice(removeIndex + 1);
  field.setSelectionRange(removeIndex, removeIndex);
  formatConsumerAccountInput(field);
  clearConsumerValidation();
}

function isLetterName(name) {
  return /[\p{L}\p{M}]/u.test(name) && /^[\p{L}\p{M} .'-]+$/u.test(name);
}

function showConsumerValidation(message, ids) {
  clearConsumerValidation();
  $('#consumerError').textContent = message;
  ids.forEach(id => {
    const field = $('#' + id);
    field.classList.add('invalid');
    field.setAttribute('aria-invalid', 'true');
  });
  if (ids.length) $('#' + ids[0]).focus();
}

function clearConsumerValidation() {
  const error = $('#consumerError');
  if (error) error.textContent = '';
  ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9', 'a10', 'a11', 'a12'].forEach(id => {
    const field = $('#' + id);
    if (field) {
      field.classList.remove('invalid');
      field.removeAttribute('aria-invalid');
    }
  });
}

/* ------------------------------------------------------------ Meter reading */
let readingDraftStorageWarningShown = false;
const readingDraftKey = account => `swd-reading-draft-v1:${user.username}:${account}`;

function getMeterReadingDraft(account) {
  try {
    const draft = JSON.parse(sessionStorage.getItem(readingDraftKey(account)) || 'null');
    return draft && draft.account === account ? draft : null;
  } catch (error) {
    return null;
  }
}

function newMeterReadingEntryId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)))
      .map(value => value.toString(16).padStart(2, '0')).join('');
  }
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

function meterReadingValidation(customer, reading, readingDate) {
  let issue = '';
  const present = reading === '' ? NaN : Number(reading);
  if (!/^\d+$/.test(reading) || !Number.isSafeInteger(present)) {
    issue = 'Reading must be a whole number.';
  } else if (present < Number(customer.lastReading)) {
    issue = `Reading is below the previous value (${customer.lastReading}).`;
  } else {
    const validDate = /^\d{4}-\d{2}-\d{2}$/.test(readingDate)
      && toIso(new Date(`${readingDate}T00:00:00`)) === readingDate;
    if (!validDate) {
      issue = 'Reading date is missing or invalid.';
    } else if (DATA.bills.some(bill =>
      bill.account === customer.account && bill.readingDate.slice(0, 7) === readingDate.slice(0, 7))) {
      issue = 'A bill already exists for this month.';
    }
  }
  return { status: issue ? 'invalid' : 'ready', issue };
}

function saveMeterReadingDraft() {
  if (!user || tab !== 'read' || !selected) return;
  const reading = $('#pr');
  const readingDate = $('#rd');
  const remarks = $('#rm');
  if (!reading || !readingDate || !remarks) return;
  try {
    const customer = customerOf(selected);
    if (!customer) return;
    const draft = getMeterReadingDraft(selected) || { account: selected };
    const existing = DATA.readingEntries.find(entry => entry.id === draft.entryId);
    if (!draft.entryId || (existing && existing.status === 'billed')) {
      draft.entryId = newMeterReadingEntryId();
    }
    const validation = meterReadingValidation(customer, reading.value.trim(), readingDate.value);
    const entry = {
      id: draft.entryId,
      account: selected,
      zone: zoneOf(customer) === NO_ZONE ? '' : zoneOf(customer),
      previous: customer.lastReading,
      reading: reading.value.trim(),
      readingDate: readingDate.value,
      remarks: remarks.value.trim(),
      submittedBy: user.username,
      readBy: user.name,
      updatedAt: new Date().toISOString(),
      status: validation.status,
      issue: validation.issue,
      billNo: null
    };
    const index = DATA.readingEntries.findIndex(item => item.id === entry.id);
    if (index >= 0) DATA.readingEntries[index] = entry;
    else DATA.readingEntries.push(entry);
    Object.assign(draft, {
      account: selected,
      reading: reading.value,
      readingDate: readingDate.value,
      remarks: remarks.value,
      entryId: entry.id
    });
    saveData();
    sessionStorage.setItem(readingDraftKey(selected), JSON.stringify(draft));
  } catch (error) {
    if (!readingDraftStorageWarningShown) {
      readingDraftStorageWarningShown = true;
      appAlert(error.message || 'Could not save this reading input.', 'Unable to save reading');
    }
  }
}

function markMeterReadingEntryBilled(account, bill) {
  const draft = getMeterReadingDraft(account);
  const entry = draft && DATA.readingEntries.find(item => item.id === draft.entryId);
  if (!entry) return;
  entry.status = 'billed';
  entry.issue = '';
  entry.billNo = bill.no;
  entry.updatedAt = new Date().toISOString();
  saveData();
}

function clearMeterReadingDraft(account) {
  try {
    sessionStorage.removeItem(readingDraftKey(account));
  } catch (error) {
    if (!readingDraftStorageWarningShown) {
      readingDraftStorageWarningShown = true;
      appAlert('Could not clear the saved reading draft on this device.', 'Unable to clear reading draft');
    }
  }
}

VIEWS.read = () => {
  const c = selected && customerOf(selected);
  const hasExistingBill = c && DATA.bills.some(b => b.account === c.account);
  const draft = c ? getMeterReadingDraft(c.account) : null;
  const form = c ? `
      <p><b>${esc(c.name)}</b> <span class="tag">${esc(c.classification)}</span><br>${esc(displayAddress(c.address))}<br>
      Meter ${esc(c.meter)} | ${hasExistingBill ? 'Previous reading' : 'Starting reading'}: <b>${hasPreviousReading(c) ? formatNumber(c.lastReading) : 'Not set'}</b></p>
      ${!hasExistingBill ? '<p class="mut">This is the first bill for this consumer; a previous bill is not required. The saved starting meter reading is used to calculate usage.</p>' : ''}
      ${hasPreviousReading(c) ? `
        <label>Current reading<input id="pr" type="number" min="0" inputmode="numeric" value="${esc(draft ? draft.reading : '')}" oninput="saveMeterReadingDraft();previewAmount()"><span id="prHint" class="field-hint" aria-live="polite"></span></label>
        <label>Reading date${datePicker('rd', draft ? draft.readingDate : today(), 'validateReadingDate();saveMeterReadingDraft()')}<span id="rdHint" class="field-hint" aria-live="polite"></span></label>
        <label>Remarks (optional)<input id="rm" value="${esc(draft ? draft.remarks : '')}" oninput="saveMeterReadingDraft()"></label>
        <p id="pv" class="mut"></p>
        <button class="p" onclick="submitReading()">Generate bill</button>` :
        '<p class="form-error" role="alert">Cannot generate a bill until a valid starting meter reading is entered for this consumer.</p>'}` : '';
  const zone = currentZone();
  const readerNeedsZones = user.role === 'reader' && Array.isArray(user.assignedZones) && !user.assignedZones.length;
  return `<div class="card"><h3>Meter reading</h3>
      ${c ? '<button type="button" class="s" onclick="backToReadingConsumers()">Back</button>' : ''}
      ${readerNeedsZones ? '<p class="mut">No reading zones are assigned to your account yet. Ask the administrator to assign your zones in Staff Accounts.</p>' : `<label>Zone being read
        <select onchange="chooseZone(this.value)">
          <option value="" ${zone ? '' : 'selected'}>Select zone</option>
          ${zoneChoices().map(z => `<option value="${z}" ${z === zone ? 'selected' : ''}>${zoneLabel(z)} (${customersInZone(z).length})</option>`).join('')}
        </select></label>
      ${zone ? `<input list="cl" placeholder="Account no. or consumer name in ${zoneLabel(zone)}" onchange="selectCustomer(this.value)" value="${c ? esc(c.account) : ''}">
      ${customerDatalist(customersInZone(zone))}` : '<p class="mut">Choose one of your assigned zones to see its consumers.</p>'}`}${form}</div>
      ${zone && !c ? zoneListCard(zone) : ''}
      ${lastBill ? printCard(billText(lastBill)) : ''}
      ${c ? readingCard(c) : ''}`;
};

/* The digital version of the paper Meter Reading Card (Form BC-15) */
function readingCard(c) {
  const accountBills = DATA.bills.filter(b => b.account === c.account);
  const latestBill = [...accountBills].sort((a, b) =>
    b.readingDate.localeCompare(a.readingDate) || b.no.localeCompare(a.no))[0];
  const canEdit = user && MENU[user.role].includes('read');
  const rows = accountBills.slice(-12).reverse()
    .map(b => {
      const editable = canEdit && latestBill === b && canEditBillReading(b);
      const reading = editingBillReadingNo === b.no
        ? `<input id="correctedReading-${esc(b.no)}" type="number" min="${Number(b.previous)}" step="1" value="${esc(b.present)}">`
        : formatNumber(b.present);
      const actions = editingBillReadingNo === b.no
        ? `${miniButton('Generate corrected bill', `saveBillReading('${esc(c.account)}','${esc(b.no)}')`)} ${miniButton('Cancel', 'cancelBillReadingEdit()')}`
        : `${canEdit && b.correctedAt ? miniButton('Reprint', `reprintBill('${esc(c.account)}','${esc(b.no)}')`) : ''} ${editable ? miniButton('Edit reading', `editBillReading('${esc(b.no)}')`) : ''}`;
      return `<tr><td>${fmtDate(b.readingDate)}</td><td>${esc(b.zone || '')}</td><td>${reading}</td><td>${formatNumber(b.consumption)}</td><td>${money(b.amount)}</td><td>${esc(b.remarks || '')}</td><td>${esc(b.readBy)}</td><td>${actions}</td></tr>`;
    }).join('');
  return `<div class="card"><h3>Meter reading card</h3>
      <p class="mut">The latest unpaid reading can be corrected within 20 minutes of generation. Correcting it recalculates the bill; the corrected bill is ready to print again.</p>
      <div class="tw"><table><tr><th>Date</th><th>Zone</th><th>Reading</th><th>Cu.m</th><th>Amount</th><th>Remarks</th><th>Read by</th><th></th></tr>
      ${rows || '<tr><td colspan="8" class="mut">No readings yet.</td></tr>'}</table></div></div>`;
}

function editBillReading(billNo) {
  if (!user || !MENU[user.role].includes('read')) return appAlert('You do not have permission to edit meter readings.');
  const bill = DATA.bills.find(b => b.account === selected && b.no === billNo);
  if (!canEditBillReading(bill)) return appAlert('The 20-minute edit period has ended, or this bill is no longer eligible for correction.');
  editingBillReadingNo = billNo;
  render();
}

function cancelBillReadingEdit() {
  editingBillReadingNo = null;
  render();
}

function reprintBill(account, billNo) {
  if (!user || !MENU[user.role].includes('read')) return appAlert('You do not have permission to print bills.');
  const bill = DATA.bills.find(b => b.account === account && b.no === billNo);
  if (!bill) return appAlert('Bill not found.');
  lastBill = bill;
  audit('BILL REPRINT PREPARED', bill.no, `acct ${account}`);
  saveSession();
  render();
  window.scrollTo(0, 0);
}

function saveBillReading(account, billNo) {
  if (!user || !MENU[user.role].includes('read')) return appAlert('You do not have permission to edit meter readings.');
  const bill = DATA.bills.find(b => b.account === account && b.no === billNo);
  const customer = customerOf(account);
  if (!bill || !customer || !canEditBillReading(bill)) {
    editingBillReadingNo = null;
    render();
    return appAlert('The 20-minute edit period has ended, or this bill is no longer eligible for correction.');
  }
  const field = $('#correctedReading-' + billNo);
  const present = field.value === '' ? NaN : Number(field.value);
  if (!Number.isInteger(present) || present < bill.previous) {
    appAlert(`Enter a whole-number reading equal to or greater than the previous reading (${formatNumber(bill.previous)}).`);
    field.focus();
    return;
  }
  const consumption = present - bill.previous;
  let amount;
  try {
    amount = computeAmount(consumption, bill.classification);
  } catch (e) {
    appAlert(e.message, 'Unable to regenerate bill');
    return;
  }
  const rate = rateOf(bill.classification);
  bill.present = present;
  bill.consumption = consumption;
  bill.minimumCharge = rate.minimum;
  bill.amount = amount;
  bill.total = amount;
  bill.arrears = 0;
  bill.latePercent = rate.latePercent;
  bill.totalAfterDue = round2(amount * (1 + rate.latePercent / 100));
  customer.lastReading = present;
  editingBillReadingNo = null;
  bill.correctedAt = new Date().toISOString();
  lastBill = bill;
  audit('BILL READING CORRECTED', bill.no, `acct ${account}, ${consumption} cu.m, PHP ${money(amount)}`);
  saveSession();
  render();
  appAlert('Corrected bill regenerated and ready to print.');
}

/* Readers pick from their admin-assigned zones. The selection stays local to
   this device and each new bill records the consumer's zone. */
// Meter Reading and Payments each remember their own zone on this device
const zoneKey = () => tab === 'pay' ? 'payZone' : 'zone';
const zonePreferenceKey = key => `swd-billing-zone-v1:${user.username}:${key}`;
function saveZonePreference(key, value) {
  try {
    localStorage.setItem(zonePreferenceKey(key), value);
    return true;
  } catch (error) {
    appAlert('Could not save your selected zone on this device.', 'Unable to save zone');
    return false;
  }
}
const currentZone = () => {
  let value = '';
  try {
    value = localStorage.getItem(zonePreferenceKey(zoneKey())) || '';
  } catch (error) {
    value = '';
  }
  if (!value) value = DATA.config[zoneKey()] || '';
  return zoneChoices().includes(value) ? value : '';
};

function chooseZone(value) {
  if (!zoneChoices().includes(value) || !saveZonePreference(zoneKey(), value)) return;
  selected = lastBill = selectedBillNo = null;
  saveSession();
  render();
}

const customersInZone = z => sortedCustomers(DATA.customers.filter(c => zoneOf(c) === z));
// zones 1-9, plus "No zone" only when some customers have none yet
const zoneChoices = () => {
  const choices = customersInZone(NO_ZONE).length ? [...ZONES, NO_ZONE] : ZONES;
  return user && user.role === 'reader' && Array.isArray(user.assignedZones)
    ? choices.filter(zone => user.assignedZones.includes(zone))
    : choices;
};

/* The consumers inside the chosen zone, each with a Read button */
function zoneListCard(z) {
  const paying = tab === 'pay';
  const rows = customersInZone(z).map(c => {
    const bills = openBillsOf(c.account);
    const last = paying ? (bills.length ? bills.length + ' unpaid month(s)' : '<span class="mut">No unpaid bills</span>') : formatNumber(c.lastReading);
    return `<tr><td>${esc(c.account)}</td><td>${esc(c.name)}</td><td>${esc(displayAddress(c.address))}</td><td>${esc(c.classification)}</td><td>${last}</td>
      <td>${miniButton(paying ? 'Select' : 'Read', `selectCustomer('${esc(c.account)}')`)}</td></tr>`;
  }).join('');
  return `<div class="card"><h3>Consumers in ${zoneLabel(z)} (${customersInZone(z).length})</h3><div class="tw"><table>
    <tr><th>Account</th><th>Name</th><th>Address</th><th>Classification</th><th>${paying ? 'Unpaid months' : 'Previous reading'}</th><th></th></tr>
    ${rows || '<tr><td colspan="6" class="mut">No consumers in this zone yet.</td></tr>'}</table></div></div>`;
}

function selectCustomer(text) {
  const t = text.trim().toLowerCase();
  const c = DATA.customers.find(x => x.account.toLowerCase() === t || x.name.toLowerCase() === t);
  if (!c) {
    appAlert('Consumer not found.');
    return;
  }
  else if ((tab === 'read' || tab === 'pay') && zoneOf(c) !== currentZone()) {
    appAlert(c.name + ' is not in ' + zoneLabel(currentZone()) + '. Change the zone first.');
    return;
  }
  selected = c ? c.account : null;
  selectedBillNo = null;
  lastBill = null;
  lastReceipt = null;
  saveSession();
  render();
}

function backToReadingConsumers() {
  selected = null;
  selectedBillNo = null;
  lastBill = null;
  saveSession();
  render();
}

function backToPaymentConsumers() {
  selected = null;
  selectedBillNo = null;
  payAllOutstanding = false;
  lastReceipt = null;
  lastBulkReceipts = [];
  reprintText = '';
  render();
}

// Shows consumption and amount while the reader is still typing
function previewAmount() {
  const c = customerOf(selected);
  if (!hasPreviousReading(c)) return;
  const field = $('#pr');
  const hint = $('#prHint');
  const value = field.value;
  if (value === '') {
    field.classList.remove('invalid');
    field.removeAttribute('aria-invalid');
    hint.textContent = '';
    $('#pv').textContent = '';
    return;
  }
  const present = Number(value);
  if (!Number.isInteger(present) || present < 0 || present < c.lastReading) {
    field.classList.add('invalid');
    field.setAttribute('aria-invalid', 'true');
    hint.textContent = 'Invalid';
    $('#pv').textContent = '';
    return;
  }
  field.classList.remove('invalid');
  field.removeAttribute('aria-invalid');
  hint.textContent = '';
  const consumption = present - c.lastReading;
  try {
    $('#pv').innerHTML = `Consumption <b>${formatNumber(consumption)} cu.m</b> | Amount <b>PHP ${money(computeAmount(consumption, c.classification))}</b> (this month's bill only)`;
  } catch (e) {
    $('#pv').innerHTML = `<span class="Unpaid">${esc(e.message)}</span>`;
  }
}

function validateReadingDate() {
  const field = $('#rd');
  const display = $('#rd-display');
  const hint = $('#rdHint');
  if (!field || !hint) return true;
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(field.value)
    && toIso(new Date(`${field.value}T00:00:00`)) === field.value;
  const existingBill = DATA.bills.find(b =>
    validDate && b.account === selected && b.readingDate.slice(0, 7) === field.value.slice(0, 7));
  const duplicate = !!existingBill;
  const month = duplicate
    ? new Date(`${existingBill.readingDate.slice(0, 7)}-01T00:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
    : '';
  const message = !validDate
    ? 'Enter a valid date as MM/DD/YYYY.'
    : duplicate
      ? `A bill for ${month} already exists. Choose a different month.`
      : '';
  const invalid = !validDate || duplicate;
  [field, display].filter(Boolean).forEach(input => {
    input.classList.toggle('invalid', invalid);
    if (invalid) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  });
  hint.textContent = message;
  return !invalid;
}

async function submitReading() {
  const c = customerOf(selected);
  if (!hasPreviousReading(c)) {
    appAlert('Cannot generate a bill: enter a valid starting meter reading first.');
    return;
  }
  const raw = $('#pr').value;
  const present = raw === '' ? NaN : Number(raw);
  if (!Number.isInteger(present) || present < 0 || present < c.lastReading) {
    $('#pr').classList.add('invalid');
    $('#pr').setAttribute('aria-invalid', 'true');
    $('#prHint').textContent = `Enter a whole number equal to or greater than the previous reading (${formatNumber(c.lastReading)}).`;
    $('#pr').focus();
    return;
  }
  if (!validateReadingDate()) {
    $('#rd-display').focus();
    return;
  }
  try {
    await cloudEnsureNumberRange('bill');
    lastBill = await generateBill({ account: selected, present, readingDate: $('#rd').value, readBy: user.name, remarks: $('#rm').value.trim() });
    markMeterReadingEntryBilled(selected, lastBill);
    clearMeterReadingDraft(selected);
    saveSession();
    render();
  } catch (e) {
    if (/already exists for that month/i.test(e.message)) {
      validateReadingDate();
      $('#rd-display').focus();
      return;
    }
    appAlert(e.message, 'Unable to generate bill');
  }
}

/* ------------------------------------------------- Payments (the teller) */
VIEWS.pay = () => {
  const c = selected && customerOf(selected);
  const bills = c
    ? DATA.bills.filter(b => b.account === c.account).sort((a, b) => a.readingDate.localeCompare(b.readingDate) || a.no.localeCompare(b.no))
    : [];
  const bill = bills.find(b => b.no === selectedBillNo && isOpen(b));
  const openBills = c ? openBillsOf(c.account) : [];
  let body = '';
  if (c && !bills.some(isOpen)) body = `<p>${esc(c.name)} has no outstanding bills.</p>`;
  if (c && payAllOutstanding && openBills.length) {
    const totalDue = sumOf(openBills, monthBill => amountDueOn(monthBill));
    const rows = openBills.map(monthBill => `<tr><td>${esc(billingMonthLabel(monthBill))}</td><td>${monthBill.no}</td><td>${money(amountDueOn(monthBill))}</td></tr>`).join('');
    body = `<div class="card"><h3>Pay all</h3>
      <p><b>${esc(c.name)}</b> | Account ${esc(c.account)}</p>
      <div class="tw"><table><tr><th>Month</th><th>Bill</th><th>Amount due today</th></tr>${rows}</table></div>
      <p>Total due today: <span class="big">PHP ${money(totalDue)}</span></p>
      <p class="mut">Payment is applied oldest month first. If the tendered amount is less than the total, remaining months stay unpaid. Any extra is returned as change.</p>
      <label>Amount tendered<input id="tn" type="number" step="0.01" inputmode="decimal" oninput="updatePaymentChange(this, ${totalDue})"></label>
      <p class="mut" id="changeEstimate" aria-live="polite">Enter amount tendered to calculate change.</p>
      <button type="button" class="p" onclick="submitAllPayments()">Pay all</button></div>`;
  }
  if (c && bill) {
    const late = today() > bill.dueDate ? ` + ${bill.latePercent}% late charge` : '';
    const due = amountDueOn(bill);
    body = `<div class="card"><h3>Pay ${esc(billingMonthLabel(bill))}</h3>
      <p><b>${esc(c.name)}</b> ${isArchived(c.account) ? '<span class="tag Unpaid">In archive</span>' : ''}<br>Bill ${bill.no} | Due ${fmtDate(bill.dueDate)}</p>
      <div class="mut">Amount due today</div><div class="big">PHP ${money(due)}</div>
      <p class="mut">Current ${money(bill.amount)} + arrears ${money(bill.arrears)}${late}</p>
      <label>Amount tendered<input id="tn" type="number" step="0.01" inputmode="decimal" oninput="updatePaymentChange(this, ${due})"></label>
      <p class="mut" id="changeEstimate" aria-live="polite">Enter amount tendered to calculate change.</p>
      <button type="button" class="p" onclick="submitPayment()">Record payment and show receipt</button></div>`;
  }
  const billRows = bills.map(monthBill => {
    const due = isOpen(monthBill) ? money(amountDueOn(monthBill))
      : monthBill.status === 'Rolled' ? 'Included in later bill'
        : money(Math.max(0, monthBill.total - monthBill.paid));
    const actions = isOpen(monthBill)
      ? miniButton(monthBill.no === selectedBillNo ? 'Selected' : 'Pay this month', `selectBillForPayment('${monthBill.no}')`)
      : '';
    return `<tr><td>${esc(billingMonthLabel(monthBill))}</td><td>${fmtDate(monthBill.readingDate)}</td><td>${formatNumber(monthBill.consumption)} cu.m</td><td>${due}</td><td class="${monthBill.status}">${esc(monthBill.status)}</td><td>${actions}</td></tr>`;
  }).join('');
  const payAllButton = c && openBills.length && MENU[user.role].includes('pay')
    ? `<button class="p" onclick="payConsumerAll('${esc(c.account)}')">Pay all (${money(sumOf(openBills, monthBill => amountDueOn(monthBill)))})</button>`
    : '';
  const monthlyRecords = c ? `<div class="card"><h3>Monthly bills — ${esc(c.name)}</h3>
      <p class="mut">Pay one month by selecting its row, or pay all unpaid months together.</p>
      ${payAllButton}
      <div class="tw"><table><tr><th>Billing month</th><th>Reading date</th><th>Usage</th><th>Balance</th><th>Status</th><th>Actions</th></tr>
      ${billRows || '<tr><td colspan="6" class="mut">No monthly bills yet.</td></tr>'}</table></div></div>` : '';
  const zone = currentZone();
  return `<div class="card"><h3>Record payment (teller)</h3>
      ${c ? '<button type="button" class="s" onclick="backToPaymentConsumers()">Back</button>' : ''}
      <label>Consumer zone
        <select onchange="chooseZone(this.value)">
          <option value="" ${zone ? '' : 'selected'}>Select zone</option>
          ${zoneChoices().map(z => `<option value="${z}" ${z === zone ? 'selected' : ''}>${zoneLabel(z)} (${customersInZone(z).length})</option>`).join('')}
        </select></label>
      ${zone ? `<input list="cl" placeholder="Account no. or consumer name in ${zoneLabel(zone)}" onchange="selectCustomer(this.value)" value="${c ? esc(c.account) : ''}">
      ${customerDatalist(customersInZone(zone))}` : '<p class="mut">Choose the zone first. Only the consumers of that zone will be listed.</p>'}${body}</div>
      ${monthlyRecords}
      ${lastBulkReceipts.length || lastReceipt
        ? `<div id="paymentReceipt"><p class="form-success" role="status">Payment recorded. Receipt is ready below; choose a print option.</p>
            ${lastBulkReceipts.map(payment => printCard(receiptText(payment))).join('')}
            ${lastReceipt ? printCard(receiptText(lastReceipt)) : ''}</div>`
        : reprintText ? printCard(reprintText) : ''}
      ${zone && !c ? zoneListCard(zone) : ''}`;
};

function billingMonthLabel(bill) {
  const month = (bill.billingMonth || bill.readingDate || '').slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) return 'Unknown month';
  return new Date(month + '-01T00:00:00').toLocaleDateString('en', { month: 'long', year: 'numeric' });
}

function selectBillForPayment(billNo) {
  const bill = DATA.bills.find(b => b.no === billNo && b.account === selected && isOpen(b));
  if (!bill) return appAlert('That monthly bill is no longer unpaid.');
  selectedBillNo = billNo;
  payAllOutstanding = false;
  lastBulkReceipts = [];
  lastReceipt = null;
  reprintText = '';
  render();
}

function updatePaymentChange(input, due) {
  const estimate = document.getElementById('changeEstimate');
  const tendered = input.value === '' ? NaN : Number(input.value);
  if (!estimate) return;
  if (!Number.isFinite(tendered) || tendered < 0) {
    estimate.textContent = 'Enter amount tendered to calculate change.';
    return;
  }

  const change = round2(tendered - due);
  estimate.textContent = change > 0
    ? `Change: PHP ${money(change)}`
    : change < 0
      ? `Change: PHP 0.00 (balance remaining: PHP ${money(Math.abs(change))})`
      : 'Change: PHP 0.00';
}

async function submitPayment() {
  try {
    await cloudEnsureNumberRange('receipt');
    lastReceipt = await recordPayment({ account: selected, billNo: selectedBillNo, tendered: Number($('#tn').value), teller: user.name });
    lastBulkReceipts = [];
    render();
    const receipt = document.getElementById('paymentReceipt');
    if (receipt) receipt.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) { appAlert(e.message, 'Unable to record payment'); }
}

async function submitAllPayments() {
  try {
    const billNos = openBillsOf(selected).map(bill => bill.no);
    await cloudEnsureNumberRange('receipt', billNos.length);
    lastBulkReceipts = await recordPayments({
      account: selected,
      billNos,
      tendered: Number($('#tn').value),
      teller: user.name
    });
    lastReceipt = null;
    render();
    const receipt = document.getElementById('paymentReceipt');
    if (receipt) receipt.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) { appAlert(e.message, 'Unable to record payment'); }
}

/* ------------------------------- Turn over collections (teller -> cashier) */
VIEWS.turnover = () => {
  const mine = uncollectedBy(user.name);
  const rows = mine.map(p => `<tr><td>${p.or}</td><td>${esc(p.account)}</td><td>${fmtDate(p.date)}</td><td>${money(p.amountPaid)}</td></tr>`).join('');
  const history = [...DATA.remittances].reverse().filter(r => r.teller === user.name).slice(0, 30)
    .map(r => `<tr><td>${r.id}</td><td>${fmtDate(r.date)}</td><td>${r.receipts.length}</td><td>${money(r.total)}</td><td>${r.counted == null ? '' : money(r.counted)}</td><td class="${r.status}">${r.status}</td></tr>`).join('');
  return `<div class="card"><h3>Collections to turn over to the cashier</h3>
      <div class="tw"><table><tr><th>OR</th><th>Account</th><th>Date</th><th>Amount</th></tr>
      ${rows || '<tr><td colspan="4" class="mut">Nothing to turn over.</td></tr>'}</table></div>
      <p>Total: <span class="big">PHP ${money(sumOf(mine, p => p.amountPaid))}</span></p>
      ${mine.length ? '<button class="p" onclick="submitTurnover()">Turn over to cashier</button>' : ''}</div>
    <div class="card"><h3>My turn-overs</h3><div class="tw"><table>
      <tr><th>No.</th><th>Date</th><th>Receipts</th><th>Total</th><th>Counted</th><th>Status</th></tr>
      ${history || '<tr><td colspan="6" class="mut">None yet.</td></tr>'}</table></div></div>`;
};

function submitTurnover() {
  const pending = uncollectedBy(user.name);
  if (!pending.length) return;
  const total = sumOf(pending, p => p.amountPaid);
  showAppConfirmation(
    'Confirm turn-over',
    `Turn over PHP ${money(total)} (${pending.length} receipts) to the cashier?`,
    completeTurnover
  );
}

function completeTurnover() {
  try {
    const r = turnOverCollections(user.name);
    render();
    showAppDialog('Turn-over complete', `Turned over PHP ${money(r.total)} (${r.receipts.length} receipts) to the cashier. Turn-over no. ${r.id}.`);
  } catch (e) { appAlert(e.message, 'Unable to turn over collections'); }
}

/* --------------------------------- Receive and deposit (the cashier) */
VIEWS.deposit = () => {
  const pending = DATA.remittances.filter(r => r.status === 'Pending');
  const received = DATA.remittances.filter(r => r.status === 'Received');
  const pendingRows = pending.map(r => `<tr><td>${r.id}</td><td>${esc(r.teller)}</td><td>${fmtDate(r.date)}</td><td>${r.receipts.length}</td><td>${money(r.total)}</td>
      <td><input id="cnt-${r.id}" type="number" step="0.01" value="${r.total}"></td>
      <td><button class="p" style="margin:0;padding:6px 10px" onclick="submitReceive('${r.id}')">Receive</button></td></tr>`).join('');
  const receivedRows = received.map(r => `<tr><td>${r.id}</td><td>${esc(r.teller)}</td><td>${money(r.total)}</td><td>${money(r.counted)}</td><td>${money(r.counted - r.total)}</td></tr>`).join('');
  const depositRows = [...DATA.deposits].reverse().slice(0, 30)
    .map(d => `<tr><td>${d.id}</td><td>${fmtDate(d.date)}</td><td>${esc(d.bank)}</td><td>${esc(d.reference)}</td><td>${d.remittanceIds.length}</td><td>${money(d.amount)}</td></tr>`).join('');
  return `<div class="card"><h3>1. Receive cash from tellers</h3><div class="tw"><table>
      <tr><th>No.</th><th>Teller</th><th>Date</th><th>Receipts</th><th>Total</th><th>Counted</th><th></th></tr>
      ${pendingRows || '<tr><td colspan="7" class="mut">No turn-overs waiting.</td></tr>'}</table></div></div>
    <div class="card"><h3>2. Deposit in the bank</h3><div class="tw"><table>
      <tr><th>No.</th><th>Teller</th><th>Total</th><th>Counted</th><th>Variance</th></tr>
      ${receivedRows || '<tr><td colspan="5" class="mut">Nothing received yet.</td></tr>'}</table></div>
      <p>To deposit: <span class="big">PHP ${money(sumOf(received, r => r.counted))}</span></p>
      ${received.length ? `<label>Bank<input id="bk" placeholder="Bank name"></label>
        <label>Deposit slip no.<input id="bs"></label>
        <button class="p" onclick="submitDeposit()">Record deposit</button>` : ''}</div>
    <div class="card"><h3>Deposit history</h3><div class="tw"><table>
      <tr><th>No.</th><th>Date</th><th>Bank</th><th>Slip no.</th><th>Turn-overs</th><th>Amount</th></tr>
      ${depositRows || '<tr><td colspan="6" class="mut">No deposits yet.</td></tr>'}</table></div></div>`;
};

function submitReceive(id) {
  try { receiveRemittance(id, Number($('#cnt-' + id).value), user.name); render(); }
  catch (e) { appAlert(e.message, 'Unable to receive cash'); }
}

function submitDeposit() {
  const bank = $('#bk').value.trim();
  const reference = $('#bs').value.trim();
  if (!bank || !reference) {
    showAppDialog('Unable to record deposit', 'Enter the bank and the deposit slip number.');
    return;
  }
  showAppConfirmation(
    'Confirm deposit details',
    `Record this deposit at ${bank} using slip no. ${reference}? Check the slip number before confirming.`,
    () => completeDeposit(bank, reference)
  );
}

function completeDeposit(bank, reference) {
  try {
    const d = recordDeposit({ bank, reference, cashier: user.name });
    render();
    showAppDialog('Deposit recorded', `Deposit no. ${d.id} recorded: PHP ${money(d.amount)}.`);
  } catch (e) {
    showAppDialog('Unable to record deposit', e.message);
  }
}

/* ------------------------------------------------------------------ Archive
   Consumers with an unpaid bill past the disconnection date. The list is
   computed from the bills, so a consumer leaves it automatically when paid. */
function archiveRows(query = '') {
  const q = query.toLowerCase();
  return archivedAccounts()
    .map((a, i) => ({ ...a, rank: i + 1 }))
    .filter(a => (a.customer.account + a.customer.name).toLowerCase().includes(q))
    .slice(0, 300)
    .map(a => `<tr><td>${a.rank}</td><td>${esc(a.customer.account)}</td><td>${esc(a.customer.name)}</td><td>${esc(displayAddress(a.customer.address))}</td>
      <td>${fmtDate(a.since)}</td><td><b class="Unpaid">${a.days}</b></td><td>${money(a.due)}</td></tr>`).join('');
}

VIEWS.archive = () => {
  const list = archivedAccounts();
  const longest = list[0];
  const summary = longest
    ? `<div class="g"><div class="st"><b>${list.length}</b><span>Consumers in archive</span></div>
        <div class="st"><b>${money(sumOf(list, a => a.due))}</b><span>Total unpaid (PHP)</span></div>
        <div class="st"><b>${longest.days} days</b><span>Longest unpaid: ${esc(longest.customer.name)}</span></div></div>` : '';
  return `<div class="card"><h3>Archive: consumers who have not paid</h3>
      <p class="mut">A consumer is moved here automatically when their bill is still unpaid after the disconnection date,
      and is removed automatically once the bill is paid in full. The longest unpaid is listed first.</p>
      ${summary}
      <input style="margin-top:10px" placeholder="Search account or name" oninput="$('#arcRows').innerHTML = archiveRows(this.value)">
      <div class="tw"><table><tr><th>#</th><th>Account</th><th>Name</th><th>Address</th><th>Unpaid since</th><th>Days</th><th>Amount due</th></tr>
      <tbody id="arcRows">${archiveRows() || '<tr><td colspan="7" class="mut">No consumers in the archive.</td></tr>'}</tbody></table></div></div>`;
};

/* ------------------------------------------------------------------ Records */
let recordsSearch = '';
let recordsStatus = '';
let recordsFrom = '';
let recordsTo = '';

function recordRows(query = recordsSearch) {
  const q = query.trim().toLowerCase();
  const nameOf = account => (customerOf(account) || { name: '' }).name;
  const hasFilters = q || (recordsTab === 'bills' && recordsStatus) || recordsFrom || recordsTo;
  if (recordsTab === 'bills') {
    const bills = [...DATA.bills].reverse()
      .filter(b => (!recordsStatus || b.status === recordsStatus)
        && (!recordsFrom || b.readingDate >= recordsFrom)
        && (!recordsTo || b.readingDate <= recordsTo)
        && [
        b.no, billingMonthLabel(b), b.account, nameOf(b.account), b.readingDate,
        fmtDate(b.readingDate), formatNumber(b.consumption), b.total, b.status
      ].join(' ').toLowerCase().includes(q))
      .slice(0, 300)
      .map(b => `<tr><td>${b.no}</td><td>${esc(billingMonthLabel(b))}</td><td>${esc(b.account)}</td><td>${fmtDate(b.readingDate)}</td><td>${formatNumber(b.consumption)}</td><td>${money(b.total)}</td>
        <td class="${b.status}">${b.status}</td></tr>`).join('');
    return bills || `<tr><td colspan="7" class="mut">${hasFilters ? 'No bills match your filters.' : 'No bills yet.'}</td></tr>`;
  }
  const payments = [...DATA.payments].reverse()
    .filter(p => {
      const bill = DATA.bills.find(b => b.no === p.billNo);
      return (!recordsFrom || String(p.date).slice(0, 10) >= recordsFrom)
        && (!recordsTo || String(p.date).slice(0, 10) <= recordsTo)
        && [
        p.or, p.billNo, bill ? billingMonthLabel(bill) : '', p.account, nameOf(p.account),
        p.date, fmtDate(p.date), p.amountPaid, p.balance, p.teller
      ].join(' ').toLowerCase().includes(q);
    })
    .slice(0, 300)
    .map(p => {
      const bill = DATA.bills.find(b => b.no === p.billNo);
      return `<tr><td>${p.or}</td><td>${esc(bill ? billingMonthLabel(bill) : 'Unknown month')}</td><td>${esc(p.account)}</td><td>${fmtDate(p.date)}</td><td>${money(p.amountPaid)}</td><td>${money(p.balance)}</td>
      <td>${esc(p.teller)}</td><td>${miniButton('Reprint', `reprintReceipt('${p.or}')`)}</td></tr>`;
    }).join('');
  return payments || `<tr><td colspan="8" class="mut">${hasFilters ? 'No payments match your filters.' : 'No payments yet.'}</td></tr>`;
}

function updateRecordsSearch(value) {
  recordsSearch = value;
  $('#recRows').innerHTML = recordRows();
}

function updateRecordsStatus(value) {
  recordsStatus = value;
  $('#recRows').innerHTML = recordRows();
}

function updateRecordsDates() {
  recordsFrom = $('#recFrom').value;
  recordsTo = $('#recTo').value;
  $('#recRows').innerHTML = recordRows();
}

VIEWS.records = () => {
  const head = recordsTab === 'bills'
    ? '<tr><th>Bill</th><th>Billing month</th><th>Account</th><th>Reading date</th><th>Cu.m</th><th>Total</th><th>Status</th></tr>'
    : '<tr><th>OR</th><th>Billing month</th><th>Account</th><th>Payment date</th><th>Paid</th><th>Balance</th><th>Teller</th><th></th></tr>';
  return `${reprintText ? printCard(reprintText) : ''}
    <div class="card records-page"><h3>Bills and receipts</h3>
      <button class="${recordsTab === 'bills' ? 'p' : 's'}" onclick="setRecordsTab('bills')">Bills</button>
      <button class="${recordsTab === 'payments' ? 'p' : 's'}" onclick="setRecordsTab('payments')">Payments</button>
      <div class="filters records-filters">
        <input type="search" value="${esc(recordsSearch)}" placeholder="Search account or name" aria-label="Search records" oninput="updateRecordsSearch(this.value)">
        ${recordsTab === 'bills' ? `<select aria-label="Filter by bill status" onchange="updateRecordsStatus(this.value)">
          <option value="" ${recordsStatus ? '' : 'selected'}>All statuses</option>
          ${['Unpaid', 'Partial', 'Paid', 'Rolled'].map(status => `<option value="${status}" ${recordsStatus === status ? 'selected' : ''}>${status}</option>`).join('')}
        </select>` : ''}
        <label class="records-date">From ${datePicker('recFrom', recordsFrom, 'updateRecordsDates()', 'en-GB')}</label>
        <label class="records-date">To ${datePicker('recTo', recordsTo, 'updateRecordsDates()', 'en-GB')}</label>
      </div>
      <div class="tw"><table>${head}<tbody id="recRows">${recordRows()}</tbody></table></div></div>`;
};

function setRecordsTab(name) { recordsTab = name; render(); }
function reprintReceipt(or) { audit('RECEIPT REPRINTED', or); reprintText = receiptText(DATA.payments.find(p => p.or === or)); lastReceipt = null; render(); window.scrollTo(0, 0); }

/* ----------------------------------------------------------------- Settings */
const rateInput = (id, value) => `<input id="${id}" type="number" step="0.01" min="0" value="${value == null ? '' : value}">`;

function settingsCards() {
  const k = DATA.config;
  const head = `<tr><th>Classification</th><th>Minimum</th>${BLOCKS.map(b => `<th>${b.label} cu.m</th>`).join('')}<th>Late %</th></tr>`;
  const rows = k.rates.map((r, i) => `<tr><td>${esc(r.classification)}</td><td>${rateInput('m' + i, r.minimum)}</td>
      ${r.blocks.map((v, j) => `<td>${rateInput(`b${i}_${j}`, v)}</td>`).join('')}<td>${rateInput('l' + i, r.latePercent)}</td></tr>`).join('');
  const ratesHtml = `<div class="card"><h3>Water rates (per classification)</h3>
      <p class="mut">Rates of the Sindangan Water District. The minimum charge covers the first
      ${k.minimumCubicMeters} cu.m; each block is the price per cu.m inside that block.
      A blank cell means the rate is not set yet, and a bill cannot reach that block until it is entered.</p>
      <div class="tw"><table>${head}${rows}</table></div>
      <div class="g" style="margin-top:10px">
        <label>Minimum covers (cu.m)<input id="s2" type="number" value="${k.minimumCubicMeters}"></label>
        <label>Due after (days)<input id="s4" type="number" value="${k.dueDays}"></label>
        <label>Disconnection after (days)<input id="s5" type="number" value="${k.disconnectionDays}"></label>
      </div><button class="p" onclick="saveSettings()">Save rates</button></div>`;
  const pendingDraftHtml = localStorage.getItem(CLOUD_DRAFT_KEY)
    ? `<div class="card"><h4>Changes saved on this device</h4>
        <p class="mut">These changes are not online yet. Downloading a password-protected copy will not send or remove them. Keep the password safe.</p>
        <button class="s" onclick="cloudDownloadPendingDraft()">Download a copy</button></div>`
    : '';
  const backupHtml = `<div class="card"><h3>Download or use a backup</h3>
      <p class="mut">Only an administrator with internet can download the latest billing records saved online. Create a password to protect the backup. Changes on this device that are not online yet will not be included.</p>
      <button class="s" onclick="downloadBackup()">Download backup</button>
      <label>View backup contents without changing records<input type="file" accept=".swdbackup,.json" onchange="previewBackup(this.files[0]);this.value=''"></label>
      <label>Replace current records using a backup<input type="file" accept=".swdbackup,.json" onchange="restoreBackup(this.files[0])"></label></div>${pendingDraftHtml}`;
  return { ratesHtml, backupHtml };
}

function staffAccountError(message, fieldId) {
  const error = $('#userSettingsError');
  if (error) error.textContent = message;
  if (fieldId) $( '#' + fieldId)?.focus();
}

function addStaffAccount() {
  if (!user || user.role !== 'admin') return appAlert('Only the administrator can add user accounts.');
  const name = $('#newStaffName').value.trim();
  const role = $('#newStaffRole').value;
  const username = $('#newStaffUsername').value.trim().toLowerCase();
  const password = $('#newStaffPassword').value;
  if (!name) return staffAccountError('Enter the staff member name.', 'newStaffName');
  if (!ROLE_DEFINITIONS.some(r => r.key === role)) return staffAccountError('Select a valid role.');
  if (username.length < 4 || username.length > 30) return staffAccountError('Username must be 4–30 characters.', 'newStaffUsername');
  if (!/^[a-z0-9._-]+$/.test(username)) return staffAccountError('Username may contain letters, numbers, dot, dash, or underscore.', 'newStaffUsername');
  if (USERS[username]) return staffAccountError('That username already exists.', 'newStaffUsername');
  if (password.length < 8 || password.length > 64) return staffAccountError('Password must be 8–64 characters.', 'newStaffPassword');

  const accounts = Object.values(USERS).map(account => ({ ...account }));
  const nextId = Math.max(0, ...accounts.map(account => Number(account.id) || 0)) + 1;
  accounts.push({ id: nextId, name, username, password, role, active: true });
  if (!saveUsers(accounts)) return staffAccountError('Could not save the new user account.');
  staffInfo(role).passwordChangedAt = new Date().toISOString();
  audit('STAFF ACCOUNT ADDED', username, `role ${role}`);
  render();
  appAlert('New staff account added.');
}

function saveStaffAccount(id) {
  if (!user || user.role !== 'admin') return appAlert('Only the administrator can change user accounts.');
  const current = Object.values(USERS).find(account => account.id === id);
  if (!current) return;
  const name = $('#staff-name-' + id).value.trim();
  const role = $('#staff-role-' + id).value;
  const username = $('#staff-user-' + id).value.trim().toLowerCase();
  if (!name) return staffAccountError('Enter the staff member name.', 'staff-name-' + id);
  if (!ROLE_DEFINITIONS.some(r => r.key === role)) return staffAccountError('Select a valid role.');
  if (username.length < 4 || username.length > 30) return staffAccountError('Username must be 4–30 characters.', 'staff-user-' + id);
  if (!/^[a-z0-9._-]+$/.test(username)) return staffAccountError('Username may contain letters, numbers, dot, dash, or underscore.', 'staff-user-' + id);
  if (USERS[username] && USERS[username].id !== id) return staffAccountError('That username already exists.', 'staff-user-' + id);
  if (current.username === user.username && role !== 'admin') return staffAccountError('You cannot remove administrator role from your own account.');

  const accounts = Object.values(USERS).map(account => account.id === id
    ? { ...account, name, username, role }
    : { ...account });
  if (!saveUsers(accounts)) return staffAccountError('Could not save user account changes.');
  if (current.username === user.username) {
    user = { ...user, username, name };
    saveSession();
  }
  audit('STAFF ACCOUNT CHANGED', username, `role ${role}`);
  render();
  appAlert('Staff account saved.');
}

function toggleStaffAccount(id) {
  if (!user || user.role !== 'admin') return;
  const current = Object.values(USERS).find(account => account.id === id);
  if (!current || current.username === user.username) return;
  const accounts = Object.values(USERS).map(account => account.id === id
    ? { ...account, active: account.active === false }
    : { ...account });
  if (!saveUsers(accounts)) return;
  audit(current.active === false ? 'STAFF ACCOUNT ACTIVATED' : 'STAFF ACCOUNT DEACTIVATED', current.username);
  render();
}

function deleteStaffAccount(id) {
  if (!user || user.role !== 'admin') return;
  const current = Object.values(USERS).find(account => account.id === id);
  if (!current || current.username === user.username) return;
  const admins = Object.values(USERS).filter(account => account.role === 'admin' && account.active);
  if (current.role === 'admin' && admins.length === 1) return appAlert('The last active administrator cannot be deleted.');
  showAppConfirmation('Delete staff account?', `Delete ${current.name} (${current.username})?`, () => {
    const accounts = Object.values(USERS).filter(account => account.id !== id).map(account => ({ ...account }));
    if (!saveUsers(accounts)) return;
    audit('STAFF ACCOUNT DELETED', current.username, `role ${current.role}`);
    render();
  });
}

function saveSettings() {
  const k = DATA.config;
  const num = id => { const v = $('#' + id).value.trim(); return v === '' ? null : Number(v); };
  k.rates.forEach((r, i) => {
    r.minimum = num('m' + i);
    r.blocks = r.blocks.map((_, j) => num(`b${i}_${j}`));
    r.latePercent = num('l' + i) || 0;
  });
  k.minimumCubicMeters = Number($('#s2').value);
  k.dueDays = Number($('#s4').value);
  k.disconnectionDays = Number($('#s5').value);
  audit('RATES CHANGED', 'rates and rules');
  appAlert('Rates saved.');
}
