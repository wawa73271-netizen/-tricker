import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { User } from "@supabase/supabase-js";
import { supabase } from "../lib/supabase";

export default function AuthControl() {
  const [user, setUser] = useState<User | null>(null);
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    const client = supabase;
    if (!client) return;
    let alive = true;
    client.auth.getSession().then(({ data }) => {
      if (!alive) return;
      setUser(data.session?.user ?? null);
      if (data.session?.user) void client.from("profiles").upsert({ user_id: data.session.user.id }, { onConflict: "user_id" });
    });
    const { data } = client.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
      if (session?.user) void supabase.from("profiles").upsert({ user_id: session.user.id }, { onConflict: "user_id" });
    });
    return () => { alive = false; data.subscription.unsubscribe(); };
  }, []);

  async function login(event: FormEvent) {
    event.preventDefault();
    if (!supabase) { setMessage("Login setup is incomplete. Add the Supabase publishable key to the website settings."); return; }
    setBusy(true); setMessage("");
    const { error } = await supabase.auth.signInWithOtp({
      email: email.trim(),
      options: { emailRedirectTo: window.location.origin, shouldCreateUser: true },
    });
    setBusy(false);
    setMessage(error ? error.message : "Check your email for your secure login link.");
  }

  async function logout() {
    if (supabase) await supabase.auth.signOut();
    setUser(null);
  }

  return <>
    {user
      ? <button className="account-button" onClick={logout}>Logout</button>
      : <button className="account-button" onClick={() => { setOpen(true); setMessage(""); }}>Login</button>}
    {open && <div className="login-backdrop" onClick={() => setOpen(false)}>
      <section className="login-card" role="dialog" aria-modal="true" aria-labelledby="tricker-login-title" onClick={event => event.stopPropagation()}>
        <button className="login-close" onClick={() => setOpen(false)} aria-label="Close">×</button>
        <span className="eyebrow">WELCOME TO TRICKER</span>
        <h2 id="tricker-login-title">Login</h2>
        <p>Enter your email and we will send you a secure sign-in link.</p>
        <form onSubmit={login}>
          <label>Email address<input type="email" autoComplete="email" required value={email} onChange={event => setEmail(event.target.value)} placeholder="you@example.com" /></label>
          <button className="primary active" type="submit" disabled={busy}>{busy ? "Sending..." : "Send login link"}</button>
        </form>
        {message && <p className="login-message" role="status">{message}</p>}
        <small>Your sign-in is handled securely by Supabase.</small>
      </section>
    </div>}
  </>;
}
