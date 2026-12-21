const allowedOrigins = new Set([
  "https://tricker.wawa73271.workers.dev",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
]);
const redirectUri = "https://tricker.wawa73271.workers.dev/auth/deriv/callback";

function corsHeaders(origin: string | null) {
  const allowed = origin && allowedOrigins.has(origin) ? origin : "https://tricker.wawa73271.workers.dev";
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin");
  const cors = corsHeaders(origin);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (origin && !allowedOrigins.has(origin)) {
    return new Response(JSON.stringify({ error: "Origin not allowed" }), {
      status: 403, headers: { ...cors, "Content-Type": "application/json" },
    });
  }
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405, headers: { ...cors, "Content-Type": "application/json" },
    });
  }

  try {
    const body = await req.json();
    const code = typeof body.code === "string" ? body.code : "";
    const verifier = typeof body.code_verifier === "string" ? body.code_verifier : "";
    const clientId = typeof body.client_id === "string" ? body.client_id.trim() : "";
    const requestedRedirect = typeof body.redirect_uri === "string" ? body.redirect_uri : "";

    if (!code || code.length > 4096 || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || !clientId || clientId.length > 128 || requestedRedirect !== redirectUri) {
      return new Response(JSON.stringify({ error: "Invalid login request" }), {
        status: 400, headers: { ...cors, "Content-Type": "application/json" },
      });
    }

    const tokenResponse = await fetch("https://auth.deriv.com/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientId,
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
      }),
    });
    const tokenData = await tokenResponse.json();
    if (!tokenResponse.ok || !tokenData?.access_token) {
      return new Response(JSON.stringify({ error: "Deriv rejected the login. Please try again." }), {
        status: tokenResponse.status || 400,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({
      access_token: tokenData.access_token,
      expires_in: Number(tokenData.expires_in) || 0,
      token_type: tokenData.token_type || "Bearer",
    }), {
      status: 200,
      headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  } catch {
    return new Response(JSON.stringify({ error: "Unable to complete Deriv login." }), {
      status: 400, headers: { ...cors, "Content-Type": "application/json" },
    });
  }
});
