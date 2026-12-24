import { useEffect, useState } from "react";

type DerivAccount = {
  account_id?: string;
  loginid?: string;
  account_type?: string;
  currency?: string;
  balance?: number;
  status?: string;
};

const REDIRECT_URI = "https://tricker.wawa73271.workers.dev/auth/deriv/callback";
const TOKEN_KEY = "tricker_deriv_session";
const VERIFIER_KEY = "tricker_deriv_pkce_verifier";
const STATE_KEY = "tricker_deriv_oauth_state";

function base64Url(bytes: Uint8Array) {
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function randomToken(size = 32) {
  const bytes = new Uint8Array(size);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

async function createChallenge(verifier: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

type PublicConfig = {
  derivClientId: string;
  supabaseUrl: string;
  supabasePublishableKey: string;
};

let publicConfigPromise: Promise<PublicConfig> | null = null;

async function getPublicConfig(): Promise<PublicConfig> {
  if (!publicConfigPromise) {
    publicConfigPromise = fetch("/api/config", { headers: { Accept: "application/json" } })
      .then(async (response) => {
        if (!response.ok) throw new Error("Website configuration could not be loaded.");
        return await response.json() as PublicConfig;
      })
      .catch(() => ({
        // Build-time values remain a fallback for local development.
        derivClientId: import.meta.env.VITE_DERIV_CLIENT_ID || "",
        supabaseUrl: import.meta.env.VITE_SUPABASE_URL || "",
        supabasePublishableKey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || "",
      }));
  }
  return publicConfigPromise;
}

function publishTradingSession(token: string, account: DerivAccount | undefined) {
  if (!account) return;
  window.setTimeout(() => window.dispatchEvent(new CustomEvent("tricker:account-session", { detail: {
    token,
    accountId: account.account_id || account.loginid || "",
    currency: account.currency || "USD",
    accountType: account.account_type || "demo",
  }})), 0);
}

function readSession(): { access_token: string; expires_at: number } | null {
  try {
    const value = sessionStorage.getItem(TOKEN_KEY);
    if (!value) return null;
    const session = JSON.parse(value) as { access_token: string; expires_at: number };
    if (!session.access_token || !Number.isFinite(session.expires_at) || session.expires_at <= Date.now()) {
      sessionStorage.removeItem(TOKEN_KEY);
      return null;
    }
    return session;
  } catch {
    sessionStorage.removeItem(TOKEN_KEY);
    return null;
  }
}

async function loadAccounts(token: string): Promise<DerivAccount[]> {
  const response = await fetch("https://api.derivws.com/trading/v1/options/accounts", {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  const result = await response.json();
  if (!response.ok) {
    const detail = result?.errors?.[0]?.message || "Could not load your Deriv accounts.";
    throw new Error(detail);
  }
  const rows = result?.data;
  return Array.isArray(rows) ? rows : rows ? [rows] : [];
}

export default function AuthControl() {
  const [accounts, setAccounts] = useState<DerivAccount[]>([]);
  const [selectedAccount, setSelectedAccount] = useState("");
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const finishLogin = async (token: string, expiresIn: number) => {
    sessionStorage.setItem(TOKEN_KEY, JSON.stringify({
      access_token: token,
      expires_at: Date.now() + Math.max(60, expiresIn) * 1000,
    }));
    const available = await loadAccounts(token);
    setAccounts(available);
    setSelectedAccount(available[0]?.account_id || available[0]?.loginid || "");
    setConnected(true);
    publishTradingSession(token, available[0]);
    setMessage(available.length ? "" : "Deriv approved access, but no trading accounts were returned.");
  };

  useEffect(() => {
    let alive = true;
    const url = new URL(window.location.href);
    const isCallback = url.pathname === "/auth/deriv/callback";
    const error = url.searchParams.get("error");
    const code = url.searchParams.get("code");
    const returnedState = url.searchParams.get("state");

    const cleanCallbackUrl = () => {
      window.history.replaceState({}, document.title, "/");
    };

    const restore = async () => {
      if (isCallback) {
        if (error) {
          sessionStorage.removeItem(VERIFIER_KEY);
          sessionStorage.removeItem(STATE_KEY);
          cleanCallbackUrl();
          if (alive) setMessage("Deriv login was cancelled or not approved.");
          return;
        }
        const expectedState = sessionStorage.getItem(STATE_KEY);
        const verifier = sessionStorage.getItem(VERIFIER_KEY);
        if (!code || !returnedState || !expectedState || returnedState !== expectedState || !verifier) {
          cleanCallbackUrl();
          if (alive) setMessage("We could not verify this login. Please try again.");
          return;
        }
        sessionStorage.removeItem(STATE_KEY);
        sessionStorage.removeItem(VERIFIER_KEY);
        cleanCallbackUrl();
        if (alive) setBusy(true);
        try {
          const config = await getPublicConfig();
          if (!config.derivClientId || !config.supabaseUrl || !config.supabasePublishableKey) {
            throw new Error("Deriv Login setup is incomplete. Please contact the TRICKER administrator.");
          }
          const response = await fetch(`${config.supabaseUrl.replace(/\/$/, "")}/functions/v1/deriv-oauth-exchange`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              apikey: config.supabasePublishableKey,
            },
            body: JSON.stringify({ code, code_verifier: verifier, client_id: config.derivClientId, redirect_uri: REDIRECT_URI }),
          });
          const result = await response.json();
          if (!response.ok || !result?.access_token) {
            throw new Error(result?.error || "Deriv could not complete the login.");
          }
          await finishLogin(result.access_token, Number(result.expires_in) || 3600);
        } catch (caught) {
          if (alive) setMessage(caught instanceof Error ? caught.message : "Login could not be completed.");
        } finally {
          if (alive) setBusy(false);
        }
        return;
      }

      const session = readSession();
      if (session) {
        try {
          const available = await loadAccounts(session.access_token);
          if (!alive) return;
          setAccounts(available);
          setSelectedAccount(available[0]?.account_id || available[0]?.loginid || "");
          setConnected(true);
          publishTradingSession(session.access_token, available[0]);
        } catch {
          sessionStorage.removeItem(TOKEN_KEY);
        }
      }
    };

    void restore();
    return () => { alive = false; };
  }, []);

  async function login() {
    setBusy(true);
    setMessage("");
    try {
      const config = await getPublicConfig();
      const clientId = config.derivClientId.trim();
      if (!clientId) {
        throw new Error("Deriv Login is not configured yet. Please contact the TRICKER administrator.");
      }
      const verifier = randomToken(48);
      const state = randomToken(32);
      const challenge = await createChallenge(verifier);
      sessionStorage.setItem(VERIFIER_KEY, verifier);
      sessionStorage.setItem(STATE_KEY, state);
      const params = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: REDIRECT_URI,
        scope: "trade",
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
      window.location.assign(`https://auth.deriv.com/oauth2/auth?${params.toString()}`);
    } catch (caught) {
      setBusy(false);
      setMessage(caught instanceof Error ? caught.message : "Could not start Deriv Login. Please try again.");
    }
  }

  function logout() {
    // Clear this browser session first. Notify the app so any account-bound
    // execution controller can immediately block new purchases. Public
    // market-data observation is intentionally left running.
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(VERIFIER_KEY);
    sessionStorage.removeItem(STATE_KEY);
    setAccounts([]);
    setSelectedAccount("");
    setConnected(false);
    setBusy(false);
    setMessage("You are signed out. Live market analysis will continue.");
    window.dispatchEvent(new Event("tricker:account-logout"));
  }

  return (
    <div className="deriv-auth-control flex min-w-0 flex-wrap items-center gap-2">
      {connected ? (
        <>
          <span className="deriv-auth-message" role="status">Deriv account · Signed in</span>
          {accounts.length > 0 && (
            <select
              className="deriv-account-select"
              aria-label="Deriv account"
              value={selectedAccount}
              onChange={(event) => {
                const nextId = event.target.value;
                setSelectedAccount(nextId);
                const account = accounts.find((item, index) => (item.account_id || item.loginid || String(index)) === nextId);
                const session = readSession();
                if (session) publishTradingSession(session.access_token, account);
              }}
            >
              {accounts.map((account, index) => {
                const id = account.account_id || account.loginid || String(index);
                const kind = account.account_type === "real" ? "Real" : "Demo";
                return <option key={id} value={id}>{kind} · {id} · {account.currency || "USD"}</option>;
              })}
            </select>
          )}
          <button className="account-button" onClick={logout}>Logout</button>
        </>
      ) : (
        <>
          <span className="deriv-auth-message" role="status">Deriv account · Not signed in</span>
          <button className="account-button" onClick={login} disabled={busy}>
            {busy ? "Connecting..." : "Login"}
          </button>
        </>
      )}
      {message && <span className="deriv-auth-message" role="status">{message}</span>}
    </div>
  );
}
