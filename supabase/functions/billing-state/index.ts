const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type BillingPayload = {
  [key: string]: unknown;
  customers: unknown[];
  bills: unknown[];
  payments: unknown[];
  remittances: unknown[];
  deposits: unknown[];
  audit: unknown[];
  config: Record<string, unknown>;
};

function isBillingPayload(value: unknown): value is BillingPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const payload = value as Record<string, unknown>;
  return Array.isArray(payload.customers)
    && Array.isArray(payload.bills)
    && Array.isArray(payload.payments)
    && Array.isArray(payload.remittances)
    && Array.isArray(payload.deposits)
    && Array.isArray(payload.audit)
    && !!payload.config
    && typeof payload.config === "object"
    && !Array.isArray(payload.config);
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const readKeys: Record<string, string[]> = {
  admin: ["customers", "bills", "payments", "remittances", "deposits"],
  reader: ["customers", "bills"],
  teller: ["customers", "bills", "payments", "remittances"],
  cashier: ["remittances", "deposits"],
};

const writeKeys: Record<string, string[]> = {
  admin: ["customers", "bills", "payments", "remittances", "deposits"],
  reader: ["customers", "bills"],
  teller: ["customers", "bills", "payments", "remittances"],
  cashier: ["remittances", "deposits"],
};

const configWriteKeys: Record<string, string[]> = {
  admin: [],
  reader: ["nextBill", "zone"],
  teller: ["nextReceipt", "nextRemittance", "payZone"],
  cashier: ["nextDeposit"],
};

function visiblePayload(payload: BillingPayload, profile: Record<string, any>): BillingPayload {
  const audit = payload.audit.filter((entry) =>
    !!entry && typeof entry === "object" && (entry as Record<string, unknown>).user === profile.username
  );
  const result: BillingPayload = {
    customers: [],
    bills: [],
    payments: [],
    remittances: [],
    deposits: [],
    audit,
    staff: {},
    loginFails: {},
    config: payload.config,
  };
  for (const key of readKeys[profile.role] || []) result[key] = payload[key] || [];
  if (profile.role === "admin") {
    result.audit = payload.audit;
    result.staff = payload.staff || {};
    result.loginFails = payload.loginFails || {};
    result.config = payload.config;
  }
  return result;
}

const arrayRecordKeys: Record<string, string> = {
  customers: "account",
  bills: "no",
  payments: "or",
  remittances: "id",
  deposits: "id",
};

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function mergeRecordArray(
  key: string,
  base: unknown[],
  current: unknown[],
  incoming: unknown[],
): { records: unknown[]; conflicts: string[] } {
  const recordKey = arrayRecordKeys[key];
  if (!recordKey) return { records: incoming, conflicts: [key] };
  const toMap = (records: unknown[]) => {
    const recordsById = new Map<string, Record<string, unknown>>();
    for (const record of records) {
      if (!record || typeof record !== "object" || Array.isArray(record)
        || !Object.prototype.hasOwnProperty.call(record, recordKey)) {
        throw new Error(`Invalid ${key} record: missing ${recordKey}.`);
      }
      recordsById.set(
        String((record as Record<string, unknown>)[recordKey]),
        record as Record<string, unknown>,
      );
    }
    return recordsById;
  };
  const baseById = toMap(base);
  const currentById = toMap(current);
  const incomingById = toMap(incoming);
  const merged = new Map(currentById);
  const conflicts: string[] = [];

  for (const id of new Set([...baseById.keys(), ...incomingById.keys()])) {
    const original = baseById.get(id);
    const local = incomingById.get(id);
    const remote = currentById.get(id);

    if (!original) {
      if (local && remote && !sameValue(local, remote)) conflicts.push(`${key}:${id}`);
      else if (local && !remote) merged.set(id, local);
      continue;
    }

    if (!local) {
      if (!remote || sameValue(original, remote)) merged.delete(id);
      else conflicts.push(`${key}:${id}`);
      continue;
    }
    if (!remote) {
      if (!sameValue(original, local)) conflicts.push(`${key}:${id}`);
      continue;
    }

    const result = { ...remote };
    const fields = new Set([...Object.keys(original), ...Object.keys(local), ...Object.keys(remote)]);
    for (const field of fields) {
      const hadOriginal = Object.prototype.hasOwnProperty.call(original, field);
      const hasLocal = Object.prototype.hasOwnProperty.call(local, field);
      const hasRemote = Object.prototype.hasOwnProperty.call(remote, field);
      const originalValue = original[field];
      const localValue = local[field];
      const remoteValue = remote[field];
      const localChanged = hadOriginal !== hasLocal || !sameValue(originalValue, localValue);
      const remoteChanged = hadOriginal !== hasRemote || !sameValue(originalValue, remoteValue);
      if (!localChanged) continue;
      if (remoteChanged && (hasLocal !== hasRemote || !sameValue(localValue, remoteValue))) {
        conflicts.push(`${key}:${id}.${field}`);
        continue;
      }
      if (hasLocal) result[field] = localValue;
      else delete result[field];
    }
    merged.set(id, result);
  }
  return { records: [...merged.values()], conflicts };
}

function mergePayload(
  base: BillingPayload,
  current: BillingPayload,
  incoming: BillingPayload,
  profile: Record<string, any>,
): { payload: BillingPayload; conflicts: string[] } {
  const merged = structuredClone(current) as BillingPayload;
  const allowedArrays = profile.role === "admin" ? Object.keys(arrayRecordKeys) : writeKeys[profile.role] || [];
  const conflicts: string[] = [];

  for (const key of allowedArrays) {
    const baseRecords = Array.isArray(base[key]) ? base[key] as unknown[] : [];
    const currentRecords = Array.isArray(current[key]) ? current[key] as unknown[] : [];
    const incomingRecords = Array.isArray(incoming[key]) ? incoming[key] as unknown[] : [];
    const result = mergeRecordArray(key, baseRecords, currentRecords, incomingRecords);
    merged[key] = result.records;
    conflicts.push(...result.conflicts);
  }

  const allowedConfig = profile.role === "admin"
    ? Object.keys(incoming.config)
    : configWriteKeys[profile.role] || [];
  for (const key of allowedConfig) {
    const hasBase = Object.prototype.hasOwnProperty.call(base.config, key);
    const hasLocal = Object.prototype.hasOwnProperty.call(incoming.config, key);
    const hasRemote = Object.prototype.hasOwnProperty.call(current.config, key);
    const baseValue = base.config[key];
    const localValue = incoming.config[key];
    const remoteValue = current.config[key];
    const localChanged = hasBase !== hasLocal || !sameValue(baseValue, localValue);
    const remoteChanged = hasBase !== hasRemote || !sameValue(baseValue, remoteValue);
    if (!localChanged) continue;
    if (remoteChanged && (hasLocal !== hasRemote || !sameValue(localValue, remoteValue))) {
      conflicts.push(`config.${key}`);
    } else if (hasLocal) {
      merged.config[key] = localValue;
    } else {
      delete merged.config[key];
    }
  }

  const existingAudit = merged.audit.filter((entry) => !!entry && typeof entry === "object");
  const seenIds = new Set(existingAudit.map((entry) => (entry as Record<string, unknown>).id));
  const newAudit = incoming.audit.filter((entry) =>
    !!entry && typeof entry === "object"
      && (entry as Record<string, unknown>).user === profile.username
      && (entry as Record<string, unknown>).role === profile.role
      && !seenIds.has((entry as Record<string, unknown>).id)
  );
  merged.audit = [...existingAudit, ...newAudit].slice(-5000);

  if (profile.role === "admin") {
    for (const key of ["staff", "loginFails"]) {
      if (!sameValue(base[key], incoming[key])) {
        if (!sameValue(base[key], current[key]) && !sameValue(incoming[key], current[key])) {
          conflicts.push(key);
        } else {
          merged[key] = incoming[key];
        }
      }
    }
  }
  return { payload: merged, conflicts };
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405);
  }
  const contentLength = Number(request.headers.get("Content-Length") || 0);
  if (contentLength > 10 * 1024 * 1024) {
    return jsonResponse({ error: "Billing data is too large to save in one request." }, 413);
  }

  const authorization = request.headers.get("Authorization");
  const tokenMatch = authorization?.match(/^Bearer\s+(.+)$/i);
  if (!tokenMatch) return jsonResponse({ error: "Authentication required." }, 401);

  const projectUrl = Deno.env.get("SUPABASE_URL");
  const publishableKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!projectUrl || !publishableKey || !serviceRoleKey) {
    return jsonResponse({ error: "Cloud function is not configured." }, 500);
  }

  const authResponse = await fetch(`${projectUrl}/auth/v1/user`, {
    headers: {
      apikey: publishableKey,
      Authorization: `Bearer ${tokenMatch[1]}`,
    },
  });
  if (!authResponse.ok) return jsonResponse({ error: "Invalid or expired session." }, 401);

  const authUser = await authResponse.json();
  const adminHeaders = {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    "Content-Type": "application/json",
  };
  const profileResponse = await fetch(
    `${projectUrl}/rest/v1/staff_profiles?user_id=eq.${encodeURIComponent(authUser.id)}&select=username,full_name,role,active`,
    { headers: adminHeaders },
  );
  if (!profileResponse.ok) {
    return jsonResponse({ error: "Could not verify staff profile." }, 502);
  }
  const profiles = await profileResponse.json();
  const profile = profiles[0];
  if (!profile || !profile.active) {
    return jsonResponse({ error: "This staff account is inactive or has no profile." }, 403);
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid request body." }, 400);
  }

  if (body.action === "mark-password-changed") {
    const passwordChangedAt = new Date().toISOString();
    const updateResponse = await fetch(
      `${projectUrl}/rest/v1/staff_profiles?user_id=eq.${encodeURIComponent(authUser.id)}`,
      {
        method: "PATCH",
        headers: { ...adminHeaders, Prefer: "return=representation" },
        body: JSON.stringify({ password_changed_at: passwordChangedAt }),
      },
    );
    if (!updateResponse.ok) {
      return jsonResponse({ error: "Could not record the password change date." }, 502);
    }
    const updatedProfiles = await updateResponse.json();
    if (!updatedProfiles.length) {
      return jsonResponse({ error: "Staff account not found." }, 404);
    }
    return jsonResponse({ passwordChangedAt: updatedProfiles[0].password_changed_at });
  }

  if (body.action === "list-staff") {
    if (profile.role !== "admin") {
      return jsonResponse({ error: "Only the administrator can view cloud users." }, 403);
    }
    const staffResponse = await fetch(
      `${projectUrl}/rest/v1/staff_profiles?select=user_id,username,full_name,role,active,created_at,password_changed_at&order=username.asc&limit=1000`,
      { headers: adminHeaders },
    );
    if (!staffResponse.ok) {
      return jsonResponse({ error: "Could not load cloud staff accounts." }, 502);
    }
    const profiles = await staffResponse.json();
    const authUsersResponse = await fetch(
      `${projectUrl}/auth/v1/admin/users?page=1&per_page=1000`,
      { headers: adminHeaders },
    );
    if (!authUsersResponse.ok) {
      return jsonResponse({ error: "Could not load cloud sign-in history." }, 502);
    }
    const authUsersResult = await authUsersResponse.json();
    if (!Array.isArray(authUsersResult.users)) {
      return jsonResponse({ error: "Supabase returned an invalid user list." }, 502);
    }
    const lastSignInById = new Map<string, string | null>(
      authUsersResult.users.map((authUser: Record<string, unknown>) => [
        String(authUser.id),
        typeof authUser.last_sign_in_at === "string" ? authUser.last_sign_in_at : null,
      ] as [string, string | null]),
    );
    const staff = profiles.map((staffProfile: Record<string, unknown>) => {
      const { user_id, ...publicProfile } = staffProfile;
      return { ...publicProfile, last_sign_in_at: lastSignInById.get(String(user_id)) || null };
    });
    return jsonResponse({ staff });
  }

  if (body.action === "update-staff") {
    if (profile.role !== "admin") {
      return jsonResponse({ error: "Only the administrator can update staff accounts." }, 403);
    }
    const currentUsername = typeof body.currentUsername === "string"
      ? body.currentUsername.trim().toLowerCase()
      : "";
    const newUsername = typeof body.newUsername === "string"
      ? body.newUsername.trim().toLowerCase()
      : "";
    const fullName = typeof body.fullName === "string" ? body.fullName.trim() : "";
    const requestedRole = typeof body.role === "string" ? body.role : "";
    if (typeof body.password === "string" && body.password.length > 0) {
      return jsonResponse({ error: "Staff members must change their own password from My Profile." }, 400);
    }
    if (!/^[a-z0-9._-]{5,15}$/.test(currentUsername)
      || !/^[a-z0-9._-]{5,15}$/.test(newUsername)) {
      return jsonResponse({ error: "Usernames must be 5–15 lowercase letters, numbers, dots, underscores, or hyphens." }, 400);
    }
    if (!fullName || fullName.length > 40) {
      return jsonResponse({ error: "Enter a staff name up to 40 characters." }, 400);
    }
    if (requestedRole && !["admin", "cashier", "reader", "teller"].includes(requestedRole)) {
      return jsonResponse({ error: "Select a valid staff role." }, 400);
    }
    const targetResponse = await fetch(
      `${projectUrl}/rest/v1/staff_profiles?username=eq.${encodeURIComponent(currentUsername)}&select=user_id,username,full_name,role,active`,
      { headers: adminHeaders },
    );
    if (!targetResponse.ok) {
      return jsonResponse({ error: "Could not find the staff account to update." }, 502);
    }
    const targetProfiles = await targetResponse.json();
    const target = targetProfiles[0];
    if (!target) {
      return jsonResponse({ error: "Staff account not found." }, 404);
    }
    const role = requestedRole || target.role;
    if (target.user_id === authUser.id && role !== target.role) {
      return jsonResponse({ error: "You cannot change your own administrator role." }, 403);
    }
    if (target.role === "admin" && target.active && role !== "admin") {
      const activeAdminsResponse = await fetch(
        `${projectUrl}/rest/v1/staff_profiles?role=eq.admin&active=eq.true&select=user_id`,
        { headers: adminHeaders },
      );
      if (!activeAdminsResponse.ok) {
        return jsonResponse({ error: "Could not verify the active administrator count." }, 502);
      }
      const activeAdmins = await activeAdminsResponse.json();
      if (activeAdmins.length <= 1) {
        return jsonResponse({ error: "The last active administrator cannot be demoted." }, 409);
      }
    }
    if (newUsername !== currentUsername) {
      const usernameResponse = await fetch(
        `${projectUrl}/rest/v1/staff_profiles?username=eq.${encodeURIComponent(newUsername)}&select=user_id`,
        { headers: adminHeaders },
      );
      if (!usernameResponse.ok) {
        return jsonResponse({ error: "Could not check whether the new username is available." }, 502);
      }
      const usernameProfiles = await usernameResponse.json();
      if (usernameProfiles.some((item: Record<string, unknown>) => item.user_id !== target.user_id)) {
        return jsonResponse({ error: "That username is already in use." }, 409);
      }
    }

    const profileChanges: Record<string, unknown> = {
      username: newUsername,
      full_name: fullName,
      role,
    };
    const profileUpdateResponse = await fetch(
      `${projectUrl}/rest/v1/staff_profiles?user_id=eq.${encodeURIComponent(target.user_id)}`,
      {
        method: "PATCH",
        headers: { ...adminHeaders, Prefer: "return=representation" },
        body: JSON.stringify(profileChanges),
      },
    );
    if (!profileUpdateResponse.ok) {
      return jsonResponse({ error: "Could not update the staff profile." }, 502);
    }
    const updatedProfiles = await profileUpdateResponse.json();
    if (!updatedProfiles.length) {
      return jsonResponse({ error: "Staff account not found after the update." }, 404);
    }
    const authChanges: Record<string, unknown> = {};
    if (newUsername !== currentUsername) {
      authChanges.email = `${newUsername}@swd-billing.invalid`;
      authChanges.email_confirm = true;
    }
    if (Object.keys(authChanges).length) {
      const authUpdateResponse = await fetch(
        `${projectUrl}/auth/v1/admin/users/${encodeURIComponent(target.user_id)}`,
        {
          method: "PUT",
          headers: adminHeaders,
          body: JSON.stringify(authChanges),
        },
      );
      if (!authUpdateResponse.ok) {
        const rollbackResponse = await fetch(
          `${projectUrl}/rest/v1/staff_profiles?user_id=eq.${encodeURIComponent(target.user_id)}`,
          {
            method: "PATCH",
            headers: adminHeaders,
            body: JSON.stringify({
              username: target.username,
              full_name: target.full_name,
              role: target.role,
            }),
          },
        );
        if (!rollbackResponse.ok) {
          return jsonResponse({
            error: "The login update failed and the staff profile could not be restored. Contact the administrator before this user signs in.",
          }, 502);
        }
        const status = authUpdateResponse.status === 400 || authUpdateResponse.status === 422
          ? 409
          : 502;
        return jsonResponse({
          error: "Could not change the Supabase login. Check that the username is unused.",
        }, status);
      }
    }
    return jsonResponse({
      username: updatedProfiles[0].username,
      fullName: updatedProfiles[0].full_name,
      role: updatedProfiles[0].role,
      active: updatedProfiles[0].active,
      passwordChangedAt: updatedProfiles[0].password_changed_at,
    });
  }

  if (body.action === "set-staff-active") {
    if (profile.role !== "admin") {
      return jsonResponse({ error: "Only the administrator can activate or deactivate staff accounts." }, 403);
    }
    const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
    if (!/^[a-z0-9._-]{5,15}$/.test(username) || typeof body.active !== "boolean") {
      return jsonResponse({ error: "A valid username and active status are required." }, 400);
    }
    const targetResponse = await fetch(
      `${projectUrl}/rest/v1/staff_profiles?username=eq.${encodeURIComponent(username)}&select=user_id,username,role,active`,
      { headers: adminHeaders },
    );
    if (!targetResponse.ok) {
      return jsonResponse({ error: "Could not find the staff account to update." }, 502);
    }
    const targets = await targetResponse.json();
    const target = targets[0];
    if (!target) {
      return jsonResponse({ error: "Staff account not found." }, 404);
    }
    if (!body.active && target.user_id === authUser.id) {
      return jsonResponse({ error: "You cannot deactivate your own account." }, 403);
    }
    if (!body.active && target.role === "admin" && target.active) {
      const activeAdminsResponse = await fetch(
        `${projectUrl}/rest/v1/staff_profiles?role=eq.admin&active=eq.true&select=user_id`,
        { headers: adminHeaders },
      );
      if (!activeAdminsResponse.ok) {
        return jsonResponse({ error: "Could not verify the active administrator count." }, 502);
      }
      const activeAdmins = await activeAdminsResponse.json();
      if (activeAdmins.length <= 1) {
        return jsonResponse({ error: "The last active administrator cannot be deactivated." }, 409);
      }
    }
    const updateResponse = await fetch(
      `${projectUrl}/rest/v1/staff_profiles?user_id=eq.${encodeURIComponent(target.user_id)}`,
      {
        method: "PATCH",
        headers: { ...adminHeaders, Prefer: "return=representation" },
        body: JSON.stringify({ active: body.active }),
      },
    );
    if (!updateResponse.ok) {
      return jsonResponse({ error: "Could not update the staff account status." }, 502);
    }
    const updatedProfiles = await updateResponse.json();
    if (!updatedProfiles.length) {
      return jsonResponse({ error: "Staff account not found after the update." }, 404);
    }
    return jsonResponse({ username: target.username, active: updatedProfiles[0].active });
  }

  if (body.action === "delete-staff") {
    if (profile.role !== "admin") {
      return jsonResponse({ error: "Only the administrator can delete staff accounts." }, 403);
    }
    const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
    if (!/^[a-z0-9._-]{5,15}$/.test(username)) {
      return jsonResponse({ error: "A valid username is required." }, 400);
    }
    const targetResponse = await fetch(
      `${projectUrl}/rest/v1/staff_profiles?username=eq.${encodeURIComponent(username)}&select=user_id,username,role,active`,
      { headers: adminHeaders },
    );
    if (!targetResponse.ok) {
      return jsonResponse({ error: "Could not find the staff account to delete." }, 502);
    }
    const targets = await targetResponse.json();
    const target = targets[0];
    if (!target) {
      return jsonResponse({ error: "Staff account not found." }, 404);
    }
    if (target.user_id === authUser.id) {
      return jsonResponse({ error: "You cannot delete your own account." }, 403);
    }
    if (target.role === "admin" && target.active) {
      const activeAdminsResponse = await fetch(
        `${projectUrl}/rest/v1/staff_profiles?role=eq.admin&active=eq.true&select=user_id`,
        { headers: adminHeaders },
      );
      if (!activeAdminsResponse.ok) {
        return jsonResponse({ error: "Could not verify the active administrator count." }, 502);
      }
      const activeAdmins = await activeAdminsResponse.json();
      if (activeAdmins.length <= 1) {
        return jsonResponse({ error: "The last active administrator cannot be deleted." }, 409);
      }
    }
    const deleteResponse = await fetch(
      `${projectUrl}/auth/v1/admin/users/${encodeURIComponent(target.user_id)}`,
      { method: "DELETE", headers: adminHeaders },
    );
    if (!deleteResponse.ok) {
      return jsonResponse({ error: "Could not delete the cloud login." }, 502);
    }
    return jsonResponse({ username: target.username, deleted: true });
  }

  if (body.action === "create-staff") {
    if (profile.role !== "admin") {
      return jsonResponse({ error: "Only the administrator can add cloud users." }, 403);
    }
    const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
    const fullName = typeof body.fullName === "string" ? body.fullName.trim() : "";
    const role = typeof body.role === "string" ? body.role : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (!/^[a-z0-9._-]{5,15}$/.test(username)) {
      return jsonResponse({ error: "Username must be 5–15 lowercase letters, numbers, dots, underscores, or hyphens." }, 400);
    }
    if (!fullName || fullName.length > 40) {
      return jsonResponse({ error: "Enter a staff name up to 40 characters." }, 400);
    }
    if (!["admin", "cashier", "reader", "teller"].includes(role)) {
      return jsonResponse({ error: "Select a valid staff role." }, 400);
    }
    if (password.length < 8 || password.length > 72) {
      return jsonResponse({ error: "Password must be 8–72 characters." }, 400);
    }

    const existingProfileResponse = await fetch(
      `${projectUrl}/rest/v1/staff_profiles?username=eq.${encodeURIComponent(username)}&select=user_id`,
      { headers: adminHeaders },
    );
    if (!existingProfileResponse.ok) {
      return jsonResponse({ error: "Could not check whether the username is available." }, 502);
    }
    const existingProfiles = await existingProfileResponse.json();
    if (existingProfiles.length) {
      return jsonResponse({ error: "That username already exists." }, 409);
    }

    const email = `${username}@swd-billing.invalid`;
    const authCreateResponse = await fetch(`${projectUrl}/auth/v1/admin/users`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        email,
        password,
        email_confirm: true,
        user_metadata: { full_name: fullName },
      }),
    });
    if (!authCreateResponse.ok) {
      const status = authCreateResponse.status === 400 || authCreateResponse.status === 422
        ? 409
        : 502;
      return jsonResponse({
        error: "Could not create the cloud login. Check that the username is unused and the password meets Supabase requirements.",
      }, status);
    }
    const createdAuthUser = await authCreateResponse.json();
    if (typeof createdAuthUser.id !== "string") {
      return jsonResponse({ error: "Supabase created the login but did not return its user ID." }, 502);
    }

    const profileInsertResponse = await fetch(`${projectUrl}/rest/v1/staff_profiles`, {
      method: "POST",
      headers: { ...adminHeaders, Prefer: "return=minimal" },
      body: JSON.stringify({
        user_id: createdAuthUser.id,
        username,
        full_name: fullName,
        role,
        active: true,
        password_changed_at: new Date().toISOString(),
      }),
    });
    if (!profileInsertResponse.ok) {
      const rollbackResponse = await fetch(
        `${projectUrl}/auth/v1/admin/users/${encodeURIComponent(createdAuthUser.id)}`,
        { method: "DELETE", headers: adminHeaders },
      );
      if (!rollbackResponse.ok) {
        return jsonResponse({
          error: "The staff profile could not be saved, and the new Auth user could not be rolled back. Remove that user from Supabase Authentication.",
        }, 502);
      }
      return jsonResponse({
        error: "The staff profile could not be saved. The new Auth user was rolled back.",
      }, 502);
    }
    return jsonResponse({ username, fullName, role, active: true }, 201);
  }

  if (body.action === "revision") {
    const revisionResponse = await fetch(
      `${projectUrl}/rest/v1/billing_state?singleton=eq.true&select=revision`,
      { headers: adminHeaders },
    );
    if (!revisionResponse.ok) return jsonResponse({ error: "Could not check the cloud revision." }, 502);
    const revisionRows = await revisionResponse.json();
    return jsonResponse({ profile, revision: revisionRows[0] ? revisionRows[0].revision : 0 });
  }

  if (body.action === "load") {
    const stateResponse = await fetch(
      `${projectUrl}/rest/v1/billing_state?singleton=eq.true&select=payload,revision`,
      { headers: adminHeaders },
    );
    if (!stateResponse.ok) return jsonResponse({ error: "Could not load cloud data." }, 502);
    const rows = await stateResponse.json();
    const state = rows[0] || null;
    return jsonResponse({
      profile,
      state: state ? { ...state, payload: visiblePayload(state.payload, profile) } : null,
    });
  }

  if (body.action !== "save" || !isBillingPayload(body.payload)
    || typeof body.expectedRevision !== "number"
    || !Number.isInteger(body.expectedRevision) || Number(body.expectedRevision) < 0
  ) {
    return jsonResponse({ error: "Invalid save request." }, 400);
  }
  const incomingPayload = body.payload;
  const basePayload = isBillingPayload(body.basePayload) ? body.basePayload : null;

  const currentResponse = await fetch(
    `${projectUrl}/rest/v1/billing_state?singleton=eq.true&select=payload,revision`,
    { headers: adminHeaders },
  );
  if (!currentResponse.ok) return jsonResponse({ error: "Could not read the current cloud revision." }, 502);
  const currentRows = await currentResponse.json();
  const current = currentRows[0] || null;
  if (!current && profile.role !== "admin") {
    return jsonResponse({ error: "The administrator must initialize cloud data first." }, 403);
  }
  if (current && !isBillingPayload(current.payload)) {
    return jsonResponse({ error: "Stored billing data is invalid." }, 500);
  }

  let latestCurrent = current;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!latestCurrent) {
      if (profile.role !== "admin") {
        return jsonResponse({ error: "The administrator must initialize cloud data first." }, 403);
      }
      if (body.expectedRevision !== 0) break;
      const initialSave = await fetch(`${projectUrl}/rest/v1/rpc/save_billing_state`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          p_payload: incomingPayload,
          p_expected_revision: 0,
          p_actor: authUser.id,
        }),
      });
      if (!initialSave.ok) return jsonResponse({ error: "Could not save cloud data." }, 502);
      const initialRows = await initialSave.json();
      if (initialRows.length) {
        return jsonResponse({
          state: {
            revision: initialRows[0].revision,
            payload: visiblePayload(incomingPayload, profile),
          },
        });
      }
    } else {
      if (!basePayload && Number(latestCurrent.revision) !== body.expectedRevision) {
        const latest = { ...latestCurrent, payload: visiblePayload(latestCurrent.payload, profile) };
        return jsonResponse({ error: "conflict", latest }, 409);
      }
      const mergeResult = mergePayload(
        basePayload || latestCurrent.payload,
        latestCurrent.payload,
        incomingPayload,
        profile,
      );
      if (mergeResult.conflicts.length) {
        const latest = { ...latestCurrent, payload: visiblePayload(latestCurrent.payload, profile) };
        return jsonResponse({
          error: "These same records changed on another device. Your local draft is preserved for review.",
          conflicts: mergeResult.conflicts,
          latest,
        }, 409);
      }
      const saveResponse = await fetch(`${projectUrl}/rest/v1/rpc/save_billing_state`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          p_payload: mergeResult.payload,
          p_expected_revision: Number(latestCurrent.revision),
          p_actor: authUser.id,
        }),
      });
      if (!saveResponse.ok) return jsonResponse({ error: "Could not save cloud data." }, 502);
      const savedRows = await saveResponse.json();
      if (savedRows.length) {
        return jsonResponse({
          state: {
            revision: savedRows[0].revision,
            payload: visiblePayload(mergeResult.payload, profile),
          },
        });
      }
    }

    const retryResponse = await fetch(
      `${projectUrl}/rest/v1/billing_state?singleton=eq.true&select=payload,revision`,
      { headers: adminHeaders },
    );
    if (!retryResponse.ok) return jsonResponse({ error: "Could not reload cloud data after a concurrent update." }, 502);
    latestCurrent = (await retryResponse.json())[0] || null;
    if (latestCurrent && !isBillingPayload(latestCurrent.payload)) {
      return jsonResponse({ error: "Stored billing data is invalid." }, 500);
    }
  }
  const latest = latestCurrent
    ? { ...latestCurrent, payload: visiblePayload(latestCurrent.payload, profile) }
    : null;
  return jsonResponse({ error: "Cloud data kept changing during sync. Retry when the connection is stable.", latest }, 409);
});
