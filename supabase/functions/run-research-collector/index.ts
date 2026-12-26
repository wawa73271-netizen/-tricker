const allowedOrigins = new Set([
  "https://tricker.wawa73271.workers.dev",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
]);

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function corsHeaders(origin: string | null) {
  const allowed = origin && allowedOrigins.has(origin)
    ? origin
    : "https://tricker.wawa73271.workers.dev";
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Headers": "authorization, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

function getSecretKey(): string {
  const keysJson = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (keysJson) {
    try {
      const keys = JSON.parse(keysJson) as Record<string, string>;
      if (keys.default) return keys.default;
    } catch {
      // Fall through to the legacy key when the modern key dictionary is absent or invalid.
    }
  }
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  throw new Error("Server-side database key is not configured.");
}

async function validateDerivAccount(token: string, requestedAccountId: string) {
  const response = await fetch("https://api.derivws.com/trading/v1/options/accounts", {
    headers: { Authorization: "Bearer " + token, Accept: "application/json" },
  });
  if (!response.ok) throw new Response("Deriv authorization failed.", { status: 401 });
  const result = await response.json();
  const rows = Array.isArray(result?.data) ? result.data : result?.data ? [result.data] : [];
  const match = rows.find((account: Record<string, unknown>) =>
    String(account.account_id ?? account.loginid ?? "") === requestedAccountId);
  if (!match) throw new Response("The selected Deriv account was not authorized by this token.", { status: 403 });
  return requestedAccountId;
}

async function dbRequest(path: string, method: string, body?: unknown, prefer = "return=minimal") {
  const baseUrl = Deno.env.get("SUPABASE_URL");
  if (!baseUrl) throw new Error("Supabase URL is not configured.");
  const databaseKey = getSecretKey();
  const headers = new Headers({
    apikey: databaseKey,
    "Content-Type": "application/json",
    Prefer: prefer,
  });
  // Modern sb_secret keys are sent only as apikey; legacy service-role JWTs also need Authorization.
  if (!databaseKey.startsWith("sb_secret_")) headers.set("Authorization", "Bearer " + databaseKey);
  const response = await fetch(baseUrl.replace(/\/$/, "") + "/rest/v1/" + path, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const detail = await response.text();
    console.error("Run research database request failed", response.status, detail.slice(0, 300));
    throw new Error("Research data could not be saved.");
  }
  if (response.status === 204) return null;
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

async function requireSession(sessionId: string, accountId: string) {
  if (!isUuid(sessionId)) throw new Response("Invalid Run session identifier.", { status: 400 });
  const query = "run_research_sessions?id=eq." + encodeURIComponent(sessionId) +
    "&deriv_account_id=eq." + encodeURIComponent(accountId) +
    "&select=id,market_symbol,deriv_account_id";
  const rows = await dbRequest(query, "GET", undefined, "return=representation") as Array<JsonObject> | null;
  if (!rows?.length) throw new Response("Run session not found for this Deriv account.", { status: 404 });
  return rows[0];
}

async function handleStart(payload: JsonObject, accountId: string) {
  const sessionId = payload.session_id;
  const market = payload.market_symbol;
  if (!isUuid(sessionId) || typeof market !== "string" || !market.trim() || market.length > 64) {
    throw new Response("Invalid Run session details.", { status: 400 });
  }
  const settings = isObject(payload.settings_snapshot) ? payload.settings_snapshot : {};
  const initialState = isObject(payload.initial_state) ? payload.initial_state : {};
  const initialDigits = Array.isArray(payload.initial_tick_digits)
    ? payload.initial_tick_digits.slice(-1_000).filter(value =>
      Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 9)
    : [];
  await dbRequest("run_research_sessions", "POST", {
    id: sessionId,
    deriv_account_id: accountId,
    market_symbol: market,
    status: "running",
    started_at: typeof payload.started_at === "string" ? payload.started_at : new Date().toISOString(),
    settings_snapshot: settings,
    initial_state: initialState,
    initial_tick_digits: initialDigits,
  });
  return { session_id: sessionId, stored_initial_ticks: initialDigits.length };
}

async function handleObservations(payload: JsonObject, accountId: string) {
  if (!Array.isArray(payload.observations) || payload.observations.length < 1 || payload.observations.length > 25) {
    throw new Response("Observation batch must contain between 1 and 25 rows.", { status: 400 });
  }
  const first = payload.observations[0];
  if (!isObject(first) || typeof first.session_id !== "string") {
    throw new Response("Observation batch is missing its Run session.", { status: 400 });
  }
  const sessionId = first.session_id;
  await requireSession(sessionId, accountId);
  const rows = payload.observations.map((item: unknown) => {
    if (!isObject(item) || item.session_id !== sessionId ||
        !Number.isInteger(item.tick_epoch) || typeof item.tick_quote !== "string" ||
        item.tick_quote.length > 64 || !Number.isInteger(item.sample_size) ||
        Number(item.sample_size) < 0 || Number(item.sample_size) > 100_000 ||
        (item.final_digit !== null && (!Number.isInteger(item.final_digit) ||
          Number(item.final_digit) < 0 || Number(item.final_digit) > 9)) ||
        typeof item.market_symbol !== "string" || item.market_symbol.length > 64) {
      throw new Response("Observation row failed validation.", { status: 400 });
    }
    const jsonFields = ["parity_counts", "parity_percentages", "windows", "run_statistics", "green_blue",
      "current_streaks", "pattern_state", "run_state", "data_quality"];
    for (const field of jsonFields) {
      if (!isObject(item[field])) throw new Response("Observation JSON field is invalid: " + field, { status: 400 });
    }
    if (!Array.isArray(item.digit_counts) || item.digit_counts.length !== 10) {
      throw new Response("Observation digit counts are invalid.", { status: 400 });
    }
    return {
      session_id: sessionId,
      deriv_account_id: accountId,
      market_symbol: item.market_symbol,
      tick_epoch: Number(item.tick_epoch),
      tick_quote: item.tick_quote,
      final_digit: item.final_digit,
      sample_size: Number(item.sample_size),
      context_sample_size: Math.max(0, Math.min(1_000, Number(item.context_sample_size) || 0)),
      parity_counts: item.parity_counts,
      parity_percentages: item.parity_percentages,
      windows: item.windows,
      run_statistics: item.run_statistics,
      digit_counts: item.digit_counts,
      green_blue: item.green_blue,
      recent_parity_sequence: typeof item.recent_parity_sequence === "string" ? item.recent_parity_sequence.slice(-100) : "",
      current_streaks: item.current_streaks,
      pattern_state: item.pattern_state,
      run_state: item.run_state,
      data_quality: item.data_quality,
      tick_interval_seconds: item.tick_interval_seconds == null ? null : (Number.isFinite(Number(item.tick_interval_seconds)) ? Number(item.tick_interval_seconds) : null),
      is_seed: false,
      observed_at: typeof item.observed_at === "string" ? item.observed_at : new Date().toISOString(),
    };
  });
  await dbRequest(
    "run_research_observations?on_conflict=session_id,market_symbol,tick_epoch,tick_quote",
    "POST",
    rows,
    "resolution=ignore-duplicates,return=minimal",
  );
  return { stored: rows.length };
}

async function handleEvents(payload: JsonObject, accountId: string) {
  if (!Array.isArray(payload.events) || payload.events.length < 1 || payload.events.length > 25) {
    throw new Response("Event batch must contain between 1 and 25 rows.", { status: 400 });
  }
  const first = payload.events[0];
  if (!isObject(first) || typeof first.session_id !== "string") {
    throw new Response("Event batch is missing its Run session.", { status: 400 });
  }
  const sessionId = first.session_id;
  await requireSession(sessionId, accountId);
  const rows = payload.events.map((item: unknown) => {
    if (!isObject(item) || item.session_id !== sessionId ||
        typeof item.event_type !== "string" || item.event_type.length < 1 ||
        item.event_type.length > 100 || !isObject(item.event_data)) {
      throw new Response("Event row failed validation.", { status: 400 });
    }
    return {
      id: isUuid(item.event_id) ? item.event_id : crypto.randomUUID(),
      session_id: sessionId,
      deriv_account_id: accountId,
      event_type: item.event_type,
      event_data: item.event_data,
      occurred_at: typeof item.occurred_at === "string" ? item.occurred_at : new Date().toISOString(),
    };
  });
  await dbRequest("run_research_events?on_conflict=id", "POST", rows,
    "resolution=ignore-duplicates,return=minimal");
  return { stored: rows.length };
}

async function handleContracts(payload: JsonObject, accountId: string) {
  const sessionId = payload.session_id;
  if (typeof sessionId !== "string" || !Array.isArray(payload.contracts) ||
      payload.contracts.length < 1 || payload.contracts.length > 25) {
    throw new Response("Invalid contract research batch.", { status: 400 });
  }
  await requireSession(sessionId, accountId);
  const allowedStatuses = new Set(["open", "won", "lost", "sold", "expired", "void", "error", "unknown"]);
  const rows = payload.contracts.map((item: unknown) => {
    if (!isObject(item) || (item.session_id !== undefined && item.session_id !== sessionId) ||
        typeof item.contract_id !== "string" || !item.contract_id.trim() || item.contract_id.length > 64) {
      throw new Response("Invalid Deriv contract identifier.", { status: 400 });
    }
    const row: JsonObject = {
      session_id: sessionId,
      deriv_account_id: accountId,
      deriv_contract_id: item.contract_id,
      updated_at: new Date().toISOString(),
    };
    if (typeof item.market_symbol === "string") row.market_symbol = item.market_symbol;
    if (typeof item.contract_type === "string") row.contract_type = item.contract_type;
    if (typeof item.direction === "string") row.direction = item.direction;
    if (item.barrier !== undefined) row.barrier = item.barrier == null ? null : String(item.barrier);
    if (item.stake !== undefined && item.stake !== null) {
      if (!Number.isFinite(Number(item.stake))) throw new Response("Invalid contract stake.", { status: 400 });
      row.stake = Number(item.stake);
    }
    if (item.buy_price !== undefined && item.buy_price !== null) {
      if (!Number.isFinite(Number(item.buy_price))) throw new Response("Invalid contract buy price.", { status: 400 });
      row.buy_price = Number(item.buy_price);
    }
    if (item.payout !== undefined && item.payout !== null) {
      if (!Number.isFinite(Number(item.payout))) throw new Response("Invalid contract payout.", { status: 400 });
      row.payout = Number(item.payout);
    }
    if (item.profit !== undefined && item.profit !== null) {
      if (!Number.isFinite(Number(item.profit))) throw new Response("Invalid contract profit.", { status: 400 });
      row.profit = Number(item.profit);
    }
    if (typeof item.status === "string") {
      const allowedStatuses = new Set(["open", "won", "lost", "sold", "expired", "void", "error", "unknown"]);
      if (!allowedStatuses.has(item.status)) throw new Response("Invalid contract status.", { status: 400 });
      row.status = item.status;
    }
    if (typeof item.purchased_at === "string") row.purchased_at = item.purchased_at;
    if (typeof item.settled_at === "string") row.settled_at = item.settled_at;
    if (isObject(item.details)) row.details = item.details;
    return row;
  });
  await dbRequest(
    "run_research_contracts?on_conflict=session_id,deriv_contract_id",
    "POST",
    rows,
    "resolution=merge-duplicates,return=minimal",
  );
  return { stored: rows.length };
}

async function handleSessionStatus(payload: JsonObject, accountId: string) {
  const sessionId = payload.session_id;
  if (typeof sessionId !== "string" || !["running", "paused"].includes(String(payload.status))) {
    throw new Response("Invalid Run session status.", { status: 400 });
  }
  await requireSession(sessionId, accountId);
  await dbRequest(
    "run_research_sessions?id=eq." + encodeURIComponent(sessionId) +
      "&deriv_account_id=eq." + encodeURIComponent(accountId),
    "PATCH",
    { status: payload.status, updated_at: new Date().toISOString() },
  );
  return { updated: true };
}

async function handleFinish(payload: JsonObject, accountId: string) {
  const sessionId = payload.session_id;
  if (typeof sessionId !== "string" || !["stopped", "completed"].includes(String(payload.status))) {
    throw new Response("Invalid Run completion details.", { status: 400 });
  }
  await requireSession(sessionId, accountId);
  await dbRequest(
    "run_research_sessions?id=eq." + encodeURIComponent(sessionId) +
      "&deriv_account_id=eq." + encodeURIComponent(accountId),
    "PATCH",
    {
      status: payload.status,
      ended_at: typeof payload.ended_at === "string" ? payload.ended_at : new Date().toISOString(),
      stop_reason: typeof payload.stop_reason === "string" ? payload.stop_reason.slice(0, 250) : null,
      updated_at: new Date().toISOString(),
    },
  );
  return { updated: true };
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin");
  const cors = corsHeaders(origin);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (origin && !allowedOrigins.has(origin)) {
    return Response.json({ error: "Origin not allowed." }, { status: 403, headers: cors });
  }
  if (req.method !== "POST") {
    return Response.json({ error: "Method not allowed." }, { status: 405, headers: cors });
  }
  const contentLength = Number(req.headers.get("Content-Length") ?? 0);
  if (contentLength > 1_000_000) return Response.json({ error: "Research batch is too large." }, { status: 413, headers: cors });

  try {
    const authorization = req.headers.get("Authorization") ?? "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
    const publishableKey = req.headers.get("apikey") ?? "";
    if (!token || !publishableKey) {
      return Response.json({ error: "A valid Deriv session is required." }, { status: 401, headers: cors });
    }
    const body = await req.json();
    if (!isObject(body) || typeof body.action !== "string" || !isObject(body.payload)) {
      return Response.json({ error: "Invalid research request." }, { status: 400, headers: cors });
    }
    const payload = body.payload;
    const accountId = typeof payload.account_id === "string"
      ? payload.account_id
      : typeof payload.contract?.account_id === "string" ? payload.contract.account_id : "";
    const sessionId = typeof payload.session_id === "string" ? payload.session_id : "";
    let verifiedAccountId = accountId;

    if (body.action === "start_session") {
      if (!verifiedAccountId) throw new Response("Selected Deriv account is required.", { status: 400 });
    } else if (body.action === "observations") {
      const first = Array.isArray(payload.observations) ? payload.observations[0] : null;
      if (isObject(first) && typeof first.session_id === "string") {
        const sessionRows = await dbRequest(
          "run_research_sessions?id=eq." + encodeURIComponent(first.session_id) + "&select=deriv_account_id",
          "GET",
          undefined,
          "return=representation",
        ) as Array<JsonObject> | null;
        verifiedAccountId = String(sessionRows?.[0]?.deriv_account_id ?? "");
      }
    } else if (body.action === "events") {
      const first = Array.isArray(payload.events) ? payload.events[0] : null;
      if (isObject(first) && typeof first.session_id === "string") {
        const sessionRows = await dbRequest(
          "run_research_sessions?id=eq." + encodeURIComponent(first.session_id) + "&select=deriv_account_id",
          "GET",
          undefined,
          "return=representation",
        ) as Array<JsonObject> | null;
        verifiedAccountId = String(sessionRows?.[0]?.deriv_account_id ?? "");
      }
    } else if (body.action === "contracts" || body.action === "session_status" || body.action === "finish_session") {
      if (sessionId) {
        const sessionRows = await dbRequest(
          "run_research_sessions?id=eq." + encodeURIComponent(sessionId) + "&select=deriv_account_id",
          "GET",
          undefined,
          "return=representation",
        ) as Array<JsonObject> | null;
        verifiedAccountId = String(sessionRows?.[0]?.deriv_account_id ?? "");
      }
    }

    if (!verifiedAccountId) throw new Response("Run session could not be authorized.", { status: 404 });
    await validateDerivAccount(token, verifiedAccountId);

    let result: unknown;
    switch (body.action) {
      case "start_session":
        result = await handleStart(payload, verifiedAccountId);
        break;
      case "observations":
        result = await handleObservations(payload, verifiedAccountId);
        break;
      case "events":
        result = await handleEvents(payload, verifiedAccountId);
        break;
      case "contracts":
        result = await handleContracts(payload, verifiedAccountId);
        break;
      case "session_status":
        result = await handleSessionStatus(payload, verifiedAccountId);
        break;
      case "finish_session":
        result = await handleFinish(payload, verifiedAccountId);
        break;
      default:
        throw new Response("Unsupported research operation.", { status: 400 });
    }
    return Response.json({ ok: true, result }, { headers: { ...cors, "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof Response) {
      return Response.json({ error: await error.text() }, { status: error.status, headers: cors });
    }
    console.error("Run research collector failed", error instanceof Error ? error.message : "unknown error");
    return Response.json({ error: "Run research data could not be saved." }, { status: 500, headers: cors });
  }
});
