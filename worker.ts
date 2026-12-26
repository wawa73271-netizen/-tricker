interface Env {
  ASSETS: {
    fetch(request: Request): Promise<Response>;
  };
  // These are public client configuration values, not account credentials.
  VITE_DERIV_CLIENT_ID?: string;
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_PUBLISHABLE_KEY?: string;
}

/**
 * Serve the non-secret client configuration consumed by AuthControl at runtime.
 * These values configure OAuth/Supabase access; they are not account credentials.
 */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api/config") {
      return Response.json({
        derivClientId: env.VITE_DERIV_CLIENT_ID?.trim() || "",
        supabaseUrl: env.VITE_SUPABASE_URL?.trim() || "",
        supabasePublishableKey: env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() || "",
      }, {
        headers: {
          "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": url.origin,
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    return env.ASSETS.fetch(request);
  },
};
