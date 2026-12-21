interface Env {
  ASSETS: {
    fetch(request: Request): Promise<Response>;
  };
}

/**
 * Worker runtime entry point.
 *
 * Keep the React/Vite application in Cloudflare's static asset store while
 * routing requests through the Worker runtime. This enables runtime bindings
 * and server-side routes to be added without changing the public app URL.
 */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return env.ASSETS.fetch(request);
  },
};
