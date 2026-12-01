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
  const result = {
    customers: [],
    bills: [],
    payments: [],
    remittances: [],
    deposits: [],
    audit,
    staff: {},
    loginFails: {},
    config: payload.config,
  } as Record<string, any>;
  for (const key of readKeys[profile.role] || []) result[key] = payload[key] || [];
  if (profile.role === "admin") {
    result.audit = payload.audit;
    result.staff = payload.staff || {};
    result.loginFails = payload.loginFails || {};
    result.config = payload.config;
  }
  return result;
}

function mergePayload(current: BillingPayload, incoming: BillingPayload, profile: Record<string, any>): BillingPayload {
  if (profile.role === "admin") return incoming;
  const merged = structuredClone(current);
  for (const key of writeKeys[profile.role] || []) merged[key] = incoming[key];
  for (const key of configWriteKeys[profile.role] || []) {
    if (Object.prototype.hasOwnProperty.call(incoming.config, key)) {
      merged.config[key] = incoming.config[key];
    }
  }
  const existingAudit = merged.audit.filter((entry) =>
    !!entry && typeof entry === "object"
  );
  const seenIds = new Set(existingAudit.map((entry) => (entry as Record<string, unknown>).id));
  const newAudit = incoming.audit.filter((entry) =>
    !!entry && typeof entry === "object"
      && (entry as Record<string, unknown>).user === profile.username
      && (entry as Record<string, unknown>).role === profile.role
      && !seenIds.has((entry as Record<string, unknown>).id)
  );
  merged.audit = [...existingAudit, ...newAudit].slice(-5000);
  return merged;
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
  const mergedPayload = current
    ? mergePayload(current.payload, incomingPayload, profile)
    : incomingPayload;

  const saveResponse = await fetch(`${projectUrl}/rest/v1/rpc/save_billing_state`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      p_payload: mergedPayload,
      p_expected_revision: body.expectedRevision,
      p_actor: authUser.id,
    }),
  });
  if (!saveResponse.ok) return jsonResponse({ error: "Could not save cloud data." }, 502);
  const savedRows = await saveResponse.json();
  if (!savedRows.length) {
    const latestResponse = await fetch(
      `${projectUrl}/rest/v1/billing_state?singleton=eq.true&select=payload,revision`,
      { headers: adminHeaders },
    );
    const latestRow = latestResponse.ok ? (await latestResponse.json())[0] || null : null;
    const latest = latestRow
      ? { ...latestRow, payload: visiblePayload(latestRow.payload, profile) }
      : null;
    return jsonResponse({ error: "conflict", latest }, 409);
  }
  return jsonResponse({ state: { revision: savedRows[0].revision } });
});
