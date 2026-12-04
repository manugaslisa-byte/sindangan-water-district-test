# What was added to the original SWD Billing

Nothing of the original was removed (login with Terms, consumers, per-month bills, pay-all, date picker, printing, CSV import).

New file: js/admin.js. Small hooks in storage.js, billing.js, csv.js, views.js, app.js.

- Settings is now a hub (admin): Rates & Rules | Staff Accounts | Reading Inputs | Audit Log | Reports | Backup | My Profile
- Meter-reading inputs sync to the administrator as staff enter them, including invalid or unfinished values. Only valid readings generate official bills.
- Staff Accounts: last login, password-changed date, lock status, Unlock button (+ the original username/password form)
- Staff usernames: 4–30 characters; lowercase letters, numbers, dots, underscores, and hyphens are accepted; spaces are not allowed.
- Audit Log: logins, bills, payments, hand-overs, deposits, rates, accounts, reprints, imports, backups; filters + CSV export
- Reports: daily collections (print/PDF/CSV), cash hand-over and deposits per day, billing summary by zone. Teller and Cashier get a Reports menu too.
- My Profile (all roles): details and own recent activity; only the administrator can change staff passwords in Settings.
- Role-specific dashboards and access: Administrator has full operational and management access; Teller uses Consumers, Payments, and Turn Over; Cashier uses Deposits; Meter Reader uses Consumers (view only) and Meter Reading to read meters and print bills. Each staff role also has access to their own profile.
- Login protection: 5 wrong passwords lock the login for 5 minutes; 15-minute idle log-out
- Passwords for new staff accounts and password changes: 8–64 characters; administrators can generate a strong temporary password in the app.
- Offline numbering: while online, each browser device automatically reserves batches of 1,000 bill numbers for readers/admins or receipt numbers for tellers/admins, and can keep getting more batches. The app keeps unused numbers through refresh. If a device runs out while offline, it must reconnect before creating another bill or receipt; unused numbers may leave gaps.
- Meter Reader zones: an administrator assigns each online reader the zones they may work on. Readers only see those zones, and they must sign in online again after their assignment changes.
- Backups: no download action appears on the login screen. Online cloud backups and saved local-draft copies are available only in the administrator's Settings > Backup area and are encrypted with a password chosen for each file.
- Supabase setup: apply the updated `supabase/cloud-sync.sql` and deploy the updated `billing-state` Edge Function, then publish the updated app files. For a new Supabase setup, also use the updated `supabase/schema.sql`.
