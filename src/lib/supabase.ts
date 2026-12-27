import { createClient, type SupabaseClient } from "@supabase/supabase-js";

type PublicConfig = {
  supabaseUrl?: string;
  supabasePublishableKey?: string;
};

export let supabase: SupabaseClient | null = null;
export let supabaseReady = false;
export let supabaseInitializationError = "";

export async function initializeSupabase() {
  try {
    let config: PublicConfig = {};
    try {
      const response = await fetch("/api/config", { headers: { Accept: "application/json" }, cache: "no-store" });
      if (response.ok) config = await response.json() as PublicConfig;
    } catch {
      // Fall back to build-time values when the runtime configuration endpoint is unavailable.
    }

    const url = (config.supabaseUrl || import.meta.env.VITE_SUPABASE_URL || "").trim();
    const key = (config.supabasePublishableKey || import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || "").trim();
    if (!url || !key) throw new Error("Research database configuration is missing. Check the Cloudflare Supabase settings.");

    const client = createClient(url, key, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });
    const { data, error: sessionError } = await client.auth.getSession();
    if (sessionError) throw new Error("Could not restore the research session: " + sessionError.message);

    if (!data.session) {
      const { error: signInError } = await client.auth.signInAnonymously();
      if (signInError) {
        throw new Error("Shared research sign-in failed: " + signInError.message +
          ". Enable Anonymous Sign-Ins in the Supabase Auth settings.");
      }
    }

    supabase = client;
    supabaseReady = true;
    supabaseInitializationError = "";
  } catch (error) {
    supabase = null;
    supabaseReady = false;
    supabaseInitializationError = error instanceof Error ? error.message : "Shared research could not initialize.";
  }
}
