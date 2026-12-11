import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  OAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  updatePassword,
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  addDoc,
  collection,
  getDocs,
  deleteDoc,
  query,
  orderBy,
  limit,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-functions.js";

let firebaseConfig = null;
const MASTER_EMAIL = "jtsdowload@gmail.com";
const SESSION_TIMEOUT_MS = 8 * 60 * 60 * 1000; // 8 horas

// Página para onde voltar depois do login (enviada pelo auth-guard).
// Aceita apenas caminho absoluto do próprio site, nunca outro domínio.
function getNextDestination() {
  try {
    const raw = new URLSearchParams(window.location.search).get("next");
    if (raw && raw.startsWith("/") && !raw.startsWith("//")) return raw;
  } catch {}
  return "index.html";
}

let app = null;
let auth = null;
let db = null;
let functions = null;
let firebaseReady = false;
let firebaseReadyPromise = null;

async function loadFirebaseConfig() {
  if (firebaseReady) return;
  if (firebaseReadyPromise) return firebaseReadyPromise;
  firebaseReadyPromise = (async () => {
    // Resolve a partir deste módulo (/DashBoard/js/) e não da página atual.
    // Sem isso, páginas em subpastas (ex.: checklist_veicular) buscam
    // /DashBoard/checklist_veicular/firebase-config.json e recebem 404.
    const configUrl = new URL("../firebase-config.json", import.meta.url).href;
    const res = await fetch(configUrl, { cache: "no-store" });
    if (!res.ok) throw new Error("Falha ao carregar configuração do Firebase.");
    firebaseConfig = await res.json();
    app = initializeApp(firebaseConfig);
    auth = getAuth(app);
    db = getFirestore(app);
    functions = getFunctions(app);
    // Deixa a persistencia pronta antes do clique; assim o popup abre
    // imediatamente, sem awaits que consomem o gesto do usuario.
    setPersistence(auth, browserLocalPersistence).catch(() => {});
    firebaseReady = true;
  })();
  return firebaseReadyPromise;
}

// Inicializa Firebase assim que o módulo é carregado
loadFirebaseConfig().catch((e) => {
  console.error("[MapfyAuth] Falha ao inicializar Firebase:", e.message);
});

async function ensureFirebaseReady() {
  await loadFirebaseConfig();
  if (!auth) throw new Error("Firebase Authentication não inicializado.");
}

let cachedIp = null;
async function getClientIp() {
  if (cachedIp) return cachedIp;
  try {
    const res = await fetch("https://api.ipify.org?format=json", { signal: AbortSignal.timeout(2000) });
    const json = await res.json();
    cachedIp = json.ip || "desconhecido";
  } catch {
    cachedIp = "indisponível";
  }
  return cachedIp;
}

async function logAudit(action, details = {}, uidOverride = null) {
  try {
    await ensureFirebaseReady();
    const user = auth.currentUser;
    const uid = uidOverride || (user ? user.uid : "anonymous");
    const ip = await getClientIp();
    await addDoc(collection(db, "users_audit"), {
      action,
      userId: uid,
      email: user ? user.email : (details.email || null),
      ip,
      device: navigator.userAgent,
      details,
      timestamp: serverTimestamp()
    });
  } catch (e) {
    console.warn("[MapfyAuth] Falha ao registrar auditoria:", e.message);
  }
}

function validatePasswordPolicy(pw) {
  const checks = {
    length: pw.length >= 8,
    upper: /[A-Z]/.test(pw),
    lower: /[a-z]/.test(pw),
    number: /[0-9]/.test(pw),
    special: /[^A-Za-z0-9]/.test(pw)
  };
  const missing = [];
  if (!checks.length) missing.push("mínimo 8 caracteres");
  if (!checks.upper) missing.push("uma letra maiúscula");
  if (!checks.lower) missing.push("uma letra minúscula");
  if (!checks.number) missing.push("um número");
  if (!checks.special) missing.push("um caractere especial");
  return { valid: missing.length === 0, checks, missing };
}

function isApprovedProfile(data) {
  return data && data.active === true && data.approvalStatus === "approved";
}

async function ensureUserProfile(user) {
  const email = (user.email || "").toLowerCase();
  const ref = doc(db, "users", user.uid);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    const isMaster = email === MASTER_EMAIL;
    const profile = {
      email,
      displayName: user.displayName || email.split("@")[0],
      role: isMaster ? "MASTER" : "VISUALIZADOR",
      active: isMaster,
      allowedScreens: isMaster ? ["*"] : ["mandala"],
      mustChangePassword: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      lastLoginAt: null,
      approvalStatus: isMaster ? "approved" : "pending",
      approvedBy: isMaster ? null : null,
      approvedAt: null
    };
    await setDoc(ref, profile);
    return profile;
  }
  const data = snap.data();
  const hasApprovalStatus = Object.prototype.hasOwnProperty.call(data, "approvalStatus");

  // Mantém compatibilidade com perfis antigos sem aprovar cadastros pendentes.
  let approvalStatus = hasApprovalStatus
    ? data.approvalStatus
    : (data.pendingApproval === true ? "pending" : "approved");
  const active = data.active !== undefined ? data.active : true;

  if (
    !hasApprovalStatus &&
    data.pendingApproval !== true &&
    email === MASTER_EMAIL &&
    data.role === "MASTER" &&
    active === true
  ) {
    const getStatusFn = httpsCallable(functions, "getUserApprovalStatus");
    const result = await getStatusFn({});
    if (result.data.approvalStatus !== "approved") {
      throw new Error("Não foi possível confirmar a aprovação do perfil MASTER.");
    }
    approvalStatus = result.data.approvalStatus;
  }

  if (approvalStatus === "rejected") {
    return { ...data, _blocked: true, _reason: "rejected", approvalStatus, active };
  }
  if (approvalStatus === "disabled" || active === false) {
    return { ...data, _blocked: true, _reason: approvalStatus === "disabled" ? "disabled" : "inactive", approvalStatus, active };
  }
  if (approvalStatus !== "approved") {
    return { ...data, _blocked: true, _reason: "pending", approvalStatus, active };
  }
  await updateDoc(ref, { lastLoginAt: serverTimestamp() }).catch(() => {});
  return { ...data, approvalStatus, active };
}

function checkRateLimit() {
  const raw = localStorage.getItem("mapfy_auth_attempts");
  if (!raw) return;
  const { count, until } = JSON.parse(raw);
  if (until && Date.now() < until) {
    const secs = Math.ceil((until - Date.now()) / 1000);
    throw new Error(`Muitas tentativas falhas. Aguarde ${secs}s para tentar novamente.`);
  }
  if (until && Date.now() >= until) {
    localStorage.removeItem("mapfy_auth_attempts");
  }
}

function recordFailedAttempt() {
  const raw = localStorage.getItem("mapfy_auth_attempts");
  const prev = raw ? JSON.parse(raw) : { count: 0, until: 0 };
  const count = prev.count + 1;
  const until = count >= 5 ? Date.now() + 60000 : 0;
  localStorage.setItem("mapfy_auth_attempts", JSON.stringify({ count, until }));
}

function clearFailedAttempts() {
  localStorage.removeItem("mapfy_auth_attempts");
}

async function completeRedirectLogin() {
  try {
    await loadFirebaseConfig();
    const cred = await getRedirectResult(auth);
    if (!cred || !cred.user) return null;

    const providerName = localStorage.getItem("mapfy_pending_provider") || "google";
    localStorage.removeItem("mapfy_pending_provider");
    localStorage.setItem("mapfy_last_provider", providerName);
    localStorage.setItem("mapfy_session_start", String(Date.now()));

    const profile = await ensureUserProfile(cred.user);
    if (!isApprovedProfile(profile)) {
      if (profile.approvalStatus === "rejected" || profile.approvalStatus === "disabled" || profile.active === false) {
        const msg = profile.approvalStatus === "rejected"
          ? "Sua solicitação de acesso foi rejeitada pelo administrador."
          : "Sua conta está desativada. Contate o administrador.";
        await signOut(auth).catch(() => {});
        sessionStorage.setItem("mapfy_redirect_error", msg);
        window.location.replace("login.html");
      } else {
        window.location.replace("awaiting-approval.html");
      }
      return { blocked: true };
    }

    await logAudit("LOGIN", { provider: providerName, via: "redirect" });
    clearFailedAttempts();

    if (profile.mustChangePassword) {
      window.location.replace("login.html?changepw=1");
      return { mustChangePassword: true };
    }

    window.location.replace(getNextDestination());
    return { ok: true };
  } catch (err) {
    console.error("[MapfyAuth] Falha no retorno do login:", err);
    sessionStorage.setItem("mapfy_redirect_error", err?.message || "Falha ao concluir o login.");
    return { error: err };
  }
}

window.MapfyAuth = {
  MASTER_EMAIL,
  // Getters: auth/db são inicializados de forma assíncrona depois que este
  // objeto é criado. Sem getters, window.MapfyAuth.auth ficaria null para sempre.
  get auth() { return auth; },
  get db() { return db; },
  get functions() { return functions; },
  validatePasswordPolicy,
  async signInWithProvider(providerName, keepConnected = true) {
    if (!auth) {
      throw new Error("O Firebase ainda está carregando. Aguarde um instante e clique novamente.");
    }
    if (!keepConnected) {
      // Não espera: o popup precisa abrir dentro do gesto do clique.
      setPersistence(auth, browserSessionPersistence).catch(() => {});
    }
    let provider;
    if (providerName === "google") provider = new GoogleAuthProvider();
    else if (providerName === "microsoft") provider = new OAuthProvider("microsoft.com");
    else if (providerName === "apple") provider = new OAuthProvider("apple.com");
    else throw new Error("Provedor inválido.");

    localStorage.setItem("mapfy_pending_provider", providerName);

    try {
      // Popup aberto imediatamente no clique, sem awaits antes. Assim o
      // Chrome/Edge reconhecem o gesto do usuário e não bloqueiam a janela.
      const cred = await signInWithPopup(auth, provider);
      localStorage.removeItem("mapfy_pending_provider");
      localStorage.setItem("mapfy_last_provider", providerName);
      localStorage.setItem("mapfy_session_start", String(Date.now()));
      const profile = await ensureUserProfile(cred.user);
      if (!isApprovedProfile(profile)) {
        const msg = profile.approvalStatus === "rejected"
          ? "Sua solicitação de acesso foi rejeitada pelo administrador."
          : profile.approvalStatus === "disabled" || profile.active === false
            ? "Sua conta está desativada. Contate o administrador."
            : "Sua conta está aguardando aprovação de um administrador.";
        if (profile.approvalStatus === "rejected" || profile.approvalStatus === "disabled" || profile.active === false) {
          await signOut(auth);
          throw new Error(msg);
        }
        return { user: cred.user, profile, _blocked: true };
      }
      await logAudit("LOGIN", { provider: providerName });
      clearFailedAttempts();
      return { user: cred.user, profile };
    } catch (err) {
      const code = err?.code || "";
      if (code === "auth/popup-blocked" || code === "auth/operation-not-supported-in-this-environment") {
        // Último recurso: redirecionamento de página inteira.
        try {
          await signInWithRedirect(auth, provider);
          return { redirecting: true };
        } catch (redirectErr) {
          localStorage.removeItem("mapfy_pending_provider");
          await logAudit("LOGIN_FAILED", { provider: providerName, error: redirectErr.code || redirectErr.message });
          throw redirectErr;
        }
      }
      localStorage.removeItem("mapfy_pending_provider");
      await logAudit("LOGIN_FAILED", { provider: providerName, error: code || err.message });
      throw err;
    }
  },
  async signInWithEmail(email, password, keepConnected = true) {
    checkRateLimit();
    await ensureFirebaseReady();
    await setPersistence(auth, keepConnected ? browserLocalPersistence : browserSessionPersistence);
    try {
      const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
      localStorage.setItem("mapfy_last_provider", "email");
      localStorage.setItem("mapfy_session_start", String(Date.now()));
      const profile = await ensureUserProfile(cred.user);
      if (!isApprovedProfile(profile)) {
        const msg = profile.approvalStatus === "rejected"
          ? "Sua solicitação de acesso foi rejeitada pelo administrador."
          : profile.approvalStatus === "disabled" || profile.active === false
            ? "Sua conta está desativada. Contate o administrador."
            : "Sua conta está aguardando aprovação de um administrador.";
        if (profile.approvalStatus === "rejected" || profile.approvalStatus === "disabled" || profile.active === false) {
          await signOut(auth);
          throw new Error(msg);
        }
        return { user: cred.user, profile, _blocked: true };
      }
      await logAudit("LOGIN", { provider: "email" });
      clearFailedAttempts();
      return { user: cred.user, profile };
    } catch (err) {
      recordFailedAttempt();
      await logAudit("LOGIN_FAILED", { provider: "email", email, error: err.code || err.message });
      throw err;
    }
  },
  async registerFirstAccess(email, password, displayName) {
    await ensureFirebaseReady();
    const check = validatePasswordPolicy(password);
    if (!check.valid) {
      throw new Error("A senha não atende aos requisitos mínimos: " + check.missing.join(", ") + ".");
    }
    const registerUserFn = httpsCallable(functions, "registerUser");
    const result = await registerUserFn({ email, password, displayName });
    const cred = { user: { uid: result.data.uid, email: email.trim(), displayName } };
    await logAudit("USER_CREATED", { email, selfRegister: true }, cred.user.uid);
    return cred.user;
  },
  async resetPassword(email) {
    await ensureFirebaseReady();
    await sendPasswordResetEmail(auth, email.trim());
    await logAudit("PASSWORD_RESET_REQUESTED", { email });
  },
  async changeCurrentPassword(newPassword) {
    await ensureFirebaseReady();
    const user = auth.currentUser;
    if (!user) throw new Error("Usuário não autenticado.");
    const check = validatePasswordPolicy(newPassword);
    if (!check.valid) throw new Error("A nova senha não atende à política de segurança.");
    await updatePassword(user, newPassword);
    await updateDoc(doc(db, "users", user.uid), {
      mustChangePassword: false,
      updatedAt: serverTimestamp()
    });
    await logAudit("PASSWORD_CHANGED", {});
  },
  async logout() {
    await ensureFirebaseReady();
    try {
      await logAudit("LOGOUT", {});
    } catch (e) {
      console.warn("[MapfyAuth] Falha ao registrar auditoria de logout:", e?.message || e);
    }
    try {
      localStorage.removeItem("mapfy_session_start");
    } catch {}
    await signOut(auth);
    window.location.href = new URL("../login.html", import.meta.url).href;
  },
  onAuthReady(callback) {
    ensureFirebaseReady()
      .then(() => {
        return onAuthStateChanged(auth, async (user) => {
          if (!user) {
            callback(null, null, null);
            return;
          }
          const start = Number(localStorage.getItem("mapfy_session_start") || 0);
          if (start && Date.now() - start > SESSION_TIMEOUT_MS) {
            try {
              await this.logout();
            } catch (e) {
              console.error("[MapfyAuth] Falha no logout por timeout:", e);
            }
            return;
          }
          try {
            const profile = await ensureUserProfile(user);
            callback(user, profile, null);
          } catch (err) {
            console.error("[MapfyAuth] Falha ao carregar perfil do usuário:", err);
            callback(user, null, err);
          }
        });
      })
      .catch((err) => {
        console.error("[MapfyAuth] Falha ao inicializar autenticação:", err);
        callback(null, null, err);
      });
  },
  // Funções Admin (protegidas por Firestore Rules)
  async listUsers() {
    await ensureFirebaseReady();
    const snap = await getDocs(collection(db, "users"));
    return snap.docs.map((d) => ({ uid: d.id, ...d.data() }));
  },
  async updateUserPermissions(targetUid, payload) {
    await ensureFirebaseReady();
    await updateDoc(doc(db, "users", targetUid), {
      ...payload,
      updatedAt: serverTimestamp()
    });
    await logAudit("PERMISSIONS_UPDATED", { targetUid, ...payload });
  },
  async deleteUserProfile(targetUid) {
    await ensureFirebaseReady();
    await deleteDoc(doc(db, "users", targetUid));
    await logAudit("USER_DELETED", { targetUid });
  },
  async listAuditLogs(max = 50) {
    await ensureFirebaseReady();
    const q = query(collection(db, "users_audit"), orderBy("timestamp", "desc"), limit(max));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  },
  async logReportAction(reportName, action, details = {}) {
    await logAudit(`REPORT_${String(action || "ACTION").toUpperCase()}`, {
      report: reportName,
      ...details
    });
  },
  async listPendingUsers() {
    await ensureFirebaseReady();
    const approveUserFn = httpsCallable(functions, "listPendingUsers");
    const result = await approveUserFn({});
    return result.data.users || [];
  },
  async listAllUsers() {
    await ensureFirebaseReady();
    try {
      const listAllFn = httpsCallable(functions, "listAllUsers");
      const result = await listAllFn({});
      return result.data.users || [];
    } catch (err) {
      const code = String(err?.code || "");
      if (code === "functions/unauthenticated" || code === "functions/permission-denied") {
        throw err;
      }
      console.warn(`[MapfyAuth] Cloud Function listAllUsers indisponível (${code || "erro de rede/CORS"}), usando Firestore:`, err?.message || err);
      return await this.listUsers();
    }
  },
  async approveUser(targetUid, active = true) {
    const approveUserFn = httpsCallable(functions, "approveUser");
    await approveUserFn({ targetUid, active });
    return { ok: true };
  },
  async rejectUser(targetUid, reason) {
    const rejectUserFn = httpsCallable(functions, "rejectUser");
    await rejectUserFn({ targetUid, reason });
    return { ok: true };
  },
  async disableUser(targetUid, reason) {
    const disableUserFn = httpsCallable(functions, "disableUser");
    await disableUserFn({ targetUid, reason });
    return { ok: true };
  },
  async getUserApprovalStatus(targetUid) {
    const getStatusFn = httpsCallable(functions, "getUserApprovalStatus");
    const result = await getStatusFn({ targetUid });
    return result.data;
  },
  async ensureFirebaseReady() {
    await ensureFirebaseReady();
    return { auth, db, functions };
  }
};

// Conclui o login social que voltou do Google/Microsoft/Apple.
// Só roda na pagina de login, que e para onde o provedor redireciona.
if (/\/login\.html$/i.test(window.location.pathname)) {
  completeRedirectLogin();
}
