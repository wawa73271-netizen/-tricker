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
 * Serve public app configuration at runtime so OAuth setup does not depend
 * on whether Cloudflare injected Vite build-time variables into the bundle.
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
