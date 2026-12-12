import { useCallback, useEffect, useState } from "react";
import { isSupabaseConfigured, supabase } from "./lib/supabaseClient";
import CourierApp from "./CourierApp";
import "./AuthGate.css";

export default function AuthGate({ children }) {
  const [session, setSession] = useState(null);
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [demoMode, setDemoMode] = useState(false);
  const [settingPassword, setSettingPassword] = useState(() => {
    const authType = new URLSearchParams(window.location.hash.slice(1)).get("type");
    return authType === "invite" || authType === "recovery";
  });

  const loadSession = useCallback(async nextSession => {
    setSession(nextSession);
    setProfile(null);

    if (!nextSession?.user) {
      setLoading(false);
      return;
    }

    setLoading(true);
    const { data, error: profileError } = await supabase
      .from("profiles")
      .select("role, driver_id")
      .eq("user_id", nextSession.user.id)
      .maybeSingle();

    setProfile(profileError ? { error: profileError.message } : data ? { ...data, email: nextSession.user.email || "" } : null);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setLoading(false);
      return undefined;
    }

    let alive = true;
    const authType = new URLSearchParams(window.location.hash.slice(1)).get("type");
    if (authType === "invite" || authType === "recovery") setSettingPassword(true);
    supabase.auth.getSession().then(({ data, error: sessionError }) => {
      if (!alive) return;
      if (sessionError) setError(sessionError.message);
      loadSession(data.session);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (event === "PASSWORD_RECOVERY" || (event === "SIGNED_IN" && authType === "invite")) {
        setSettingPassword(true);
      }
      if (alive) window.setTimeout(() => loadSession(nextSession), 0);
    });

    return () => {
      alive = false;
      subscription.unsubscribe();
    };
  }, [loadSession]);

  async function signIn(event) {
    event.preventDefault();
    setError("");
    setSubmitting(true);
    const { error: signInError } = await supabase.auth.signInWithPassword({ email, password });
    if (signInError) setError("No se pudo iniciar sesión. Revisá el correo y la contraseña.");
    setSubmitting(false);
  }

  async function signOut() {
    setError("");
    await supabase.auth.signOut();
    setSession(null);
    setProfile(null);
  }

  async function requestPasswordReset(event) {
    event.preventDefault();
    setError("");
    setNotice("");
    setSubmitting(true);
    const { error: resetError } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: window.location.origin
    });
    if (resetError) setError("No se pudo enviar el correo. Revisá la dirección e intentá de nuevo.");
    else setNotice("Te enviamos un enlace para elegir una contraseña. Revisá tu correo.");
    setSubmitting(false);
  }

  async function saveNewPassword(event) {
    event.preventDefault();
    setError("");
    if (newPassword.length < 8) {
      setError("La contraseña debe tener al menos 8 caracteres.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("Las contraseñas no coinciden.");
      return;
    }

    setSubmitting(true);
    const { error: updateError } = await supabase.auth.updateUser({ password: newPassword });
    if (updateError) {
      setError("No se pudo guardar la contraseña. Pedí un enlace nuevo e intentá otra vez.");
      setSubmitting(false);
      return;
    }

    await supabase.auth.signOut();
    setSession(null);
    setProfile(null);
    setSettingPassword(false);
    setRecoveryMode(false);
    setPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setNotice("Contraseña configurada. Ya podés iniciar sesión.");
    setSubmitting(false);
  }

  if (demoMode) {
    return <CourierApp profile={{ role: "courier", driver_id: "demo-courier", email: "repartidor.demo@logistica-pro.local" }} demoMode onSignOut={() => setDemoMode(false)}/>;
  }

  if (!isSupabaseConfigured) {
    return <AuthMessage title="Falta conectar Supabase">
      <p>La base ya está preparada. Para habilitar el acceso, falta configurar la URL y la clave publicable del proyecto en <code>.env.local</code>.</p>
      <p>Copiá <code>.env.example</code> como <code>.env.local</code> y completá esos dos valores desde el panel de Supabase.</p>
      <button className="auth-back" onClick={() => setDemoMode(true)}>Probar panel de repartidor</button>
    </AuthMessage>;
  }

  if (loading) return <AuthMessage title="Conectando…"><p>Estamos verificando tu acceso.</p></AuthMessage>;

  if (settingPassword && session) {
    return <main className="auth-shell"><form className="auth-card" onSubmit={saveNewPassword}>
      <div className="auth-brand"><span>LP</span><div><strong>LOGÍSTICA PRO</strong><small>Configurar acceso</small></div></div>
      <h1>Elegí una contraseña</h1>
      <p className="auth-description">Usá al menos 8 caracteres para tu cuenta.</p>
      <label>Nueva contraseña<input type="password" autoComplete="new-password" value={newPassword} onChange={event => setNewPassword(event.target.value)} required minLength={8} /></label>
      <label>Repetir contraseña<input type="password" autoComplete="new-password" value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} required minLength={8} /></label>
      {error && <p className="auth-error" role="alert">{error}</p>}
      <button className="auth-submit" type="submit" disabled={submitting}>{submitting ? "Guardando…" : "Guardar contraseña"}</button>
    </form></main>;
  }

  if (settingPassword && !session) {
    return <AuthMessage title="El enlace ya no es válido">
      <p>Pedí un enlace nuevo para configurar tu contraseña.</p>
      <button className="auth-submit" onClick={() => { setSettingPassword(false); setRecoveryMode(true); }}>Pedir enlace nuevo</button>
      <button className="auth-back" onClick={() => setDemoMode(true)}>Probar panel de repartidor</button>
    </AuthMessage>;
  }

  if (!session) {
    if (recoveryMode) return <main className="auth-shell"><form className="auth-card" onSubmit={requestPasswordReset}>
      <div className="auth-brand"><span>LP</span><div><strong>LOGÍSTICA PRO</strong><small>Recuperar acceso</small></div></div>
      <h1>Elegí tu contraseña</h1>
      <p className="auth-description">Te enviaremos un enlace para crear una contraseña para tu cuenta.</p>
      <label>Correo electrónico<input type="email" autoComplete="username" value={email} onChange={event => setEmail(event.target.value)} required /></label>
      {error && <p className="auth-error" role="alert">{error}</p>}
      {notice && <p className="auth-notice" role="status">{notice}</p>}
      <button className="auth-submit" type="submit" disabled={submitting}>{submitting ? "Enviando…" : "Enviar enlace"}</button>
      <button className="auth-back" type="button" onClick={() => { setRecoveryMode(false); setError(""); setNotice(""); }}>Volver al inicio de sesión</button>
    </form></main>;

    return <main className="auth-shell">
      <form className="auth-card" onSubmit={signIn}>
        <div className="auth-brand"><span>LP</span><div><strong>LOGÍSTICA PRO</strong><small>Acceso al sistema</small></div></div>
        <h1>Iniciar sesión</h1>
        <p className="auth-description">Ingresá con la cuenta que te asignó el administrador.</p>
        <label>Correo electrónico<input type="email" autoComplete="username" value={email} onChange={event => setEmail(event.target.value)} required /></label>
        <label>Contraseña<input type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} required /></label>
        {error && <p className="auth-error" role="alert">{error}</p>}
        {notice && <p className="auth-notice" role="status">{notice}</p>}
        <button className="auth-submit" type="submit" disabled={submitting}>{submitting ? "Ingresando…" : "Ingresar"}</button>
        <button className="auth-back" type="button" onClick={() => setDemoMode(true)}>Probar panel de repartidor</button>
        <button className="auth-back" type="button" onClick={() => { setRecoveryMode(true); setError(""); setNotice(""); }}>No tengo contraseña / la olvidé</button>
      </form>
    </main>;
  }

  if (profile?.error) {
    return <AuthMessage title="No se pudo verificar el perfil">
      <p>La sesión inició, pero no pudimos consultar tu perfil. Revisá que hayas ejecutado <code>schema.sql</code>.</p>
      <p className="auth-error">{profile.error}</p>
      <button className="auth-submit" onClick={signOut}>Cerrar sesión</button>
      <button className="auth-back" onClick={() => setDemoMode(true)}>Probar panel de repartidor</button>
    </AuthMessage>;
  }

  if (!profile) {
    return <AuthMessage title="Cuenta todavía sin perfil">
      <p>Esta cuenta aún no tiene un rol asignado. El administrador debe vincularla como administrador o repartidor.</p>
      <button className="auth-submit" onClick={signOut}>Cerrar sesión</button>
      <button className="auth-back" onClick={() => setDemoMode(true)}>Probar panel de repartidor</button>
    </AuthMessage>;
  }

  if (profile.role !== "admin") {
    return <CourierApp profile={profile} onSignOut={signOut}/>;
  }

  return children({ profile, signOut });
}

function AuthMessage({ title, children }) {
  return <main className="auth-shell"><section className="auth-card auth-message">
    <div className="auth-brand"><span>LP</span><div><strong>LOGÍSTICA PRO</strong><small>Acceso al sistema</small></div></div>
    <h1>{title}</h1>{children}
  </section></main>;
}
