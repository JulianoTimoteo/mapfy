const { onCall, HttpsError } = require("firebase-functions/v2/https");
const admin = require("firebase-admin");

admin.initializeApp();
const db = admin.firestore();

const MASTER_EMAIL = "jtsdowload@gmail.com";
const VALID_ROLES = ["MASTER", "ADMINISTRADOR", "SUPERVISOR", "USUÁRIO", "VISUALIZADOR"];

async function assertAdmin(request) {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Autenticação obrigatória.");
  }
  const callerEmail = (request.auth.token.email || "").toLowerCase();
  if (callerEmail === MASTER_EMAIL) {
    return { uid: request.auth.uid, email: callerEmail, role: "MASTER" };
  }
  const userSnap = await db.collection("users").doc(request.auth.uid).get();
  if (!userSnap.exists) {
    throw new HttpsError("permission-denied", "Perfil de usuário não encontrado.");
  }
  const data = userSnap.data();
  if (!data.active || !["MASTER", "ADMINISTRADOR"].includes(data.role)) {
    throw new HttpsError("permission-denied", "Acesso restrito a administradores.");
  }
  return { uid: request.auth.uid, email: callerEmail, role: data.role };
}

async function writeAudit(action, actorUid, actorEmail, targetUid, details = {}) {
  await db.collection("users_audit").add({
    action,
    userId: actorUid,
    actorEmail,
    targetUid: targetUid || null,
    details,
    timestamp: admin.firestore.FieldValue.serverTimestamp(),
  });
}

exports.adminCreateUser = onCall(async (request) => {
  const actor = await assertAdmin(request);
  const { email, password, displayName, role, allowedScreens, mustChangePassword } = request.data || {};
  if (!email || !password) {
    throw new HttpsError("invalid-argument", "E-mail e senha são obrigatórios.");
  }
  const normalizedEmail = String(email).trim().toLowerCase();
  const targetRole = VALID_ROLES.includes(role) ? role : "VISUALIZADOR";
  if (targetRole === "MASTER" && actor.role !== "MASTER") {
    throw new HttpsError("permission-denied", "Apenas o MASTER pode atribuir nível MASTER.");
  }

  const userRecord = await admin.auth().createUser({
    email: normalizedEmail,
    password,
    displayName: displayName || normalizedEmail.split("@")[0],
    disabled: false,
  });

  await db.collection("users").doc(userRecord.uid).set({
    email: normalizedEmail,
    displayName: userRecord.displayName,
    role: targetRole,
    active: true,
    allowedScreens: Array.isArray(allowedScreens) ? allowedScreens : [],
    mustChangePassword: mustChangePassword !== false,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  await writeAudit("USER_CREATED", actor.uid, actor.email, userRecord.uid, {
    email: normalizedEmail,
    role: targetRole,
  });

  return { ok: true, uid: userRecord.uid };
});

exports.adminUpdateUser = onCall(async (request) => {
  const actor = await assertAdmin(request);
  const { targetUid, role, active, allowedScreens, displayName } = request.data || {};
  if (!targetUid) {
    throw new HttpsError("invalid-argument", "targetUid é obrigatório.");
  }

  const targetRef = db.collection("users").doc(targetUid);
  const targetSnap = await targetRef.get();
  if (!targetSnap.exists) {
    throw new HttpsError("not-found", "Usuário não encontrado.");
  }
  const targetData = targetSnap.data();
  const targetEmail = (targetData.email || "").toLowerCase();

  // Proteção absoluta no backend ao usuário MASTER permanente
  if (targetEmail === MASTER_EMAIL || targetData.role === "MASTER") {
    if ((role && role !== "MASTER") || active === false) {
      await writeAudit("MASTER_PROTECTION_TRIGGERED", actor.uid, actor.email, targetUid, {
        attemptedRole: role,
        attemptedActive: active,
      });
      throw new HttpsError(
        "permission-denied",
        "O usuário MASTER permanente não pode ser rebaixado ou desativado."
      );
    }
  }

  const updates = { updatedAt: admin.firestore.FieldValue.serverTimestamp() };
  if (typeof displayName === "string") updates.displayName = displayName.trim();
  if (Array.isArray(allowedScreens)) updates.allowedScreens = allowedScreens;
  if (role && VALID_ROLES.includes(role)) {
    if (role === "MASTER" && actor.role !== "MASTER") {
      throw new HttpsError("permission-denied", "Apenas o MASTER pode promover para MASTER.");
    }
    updates.role = targetEmail === MASTER_EMAIL ? "MASTER" : role;
  }
  if (typeof active === "boolean") {
    updates.active = targetEmail === MASTER_EMAIL ? true : active;
    await admin.auth().updateUser(targetUid, { disabled: !updates.active });
  }

  await targetRef.update(updates);
  await writeAudit("PERMISSIONS_UPDATED", actor.uid, actor.email, targetUid, updates);

  return { ok: true };
});

exports.adminDeleteUser = onCall(async (request) => {
  const actor = await assertAdmin(request);
  const { targetUid } = request.data || {};
  if (!targetUid) {
    throw new HttpsError("invalid-argument", "targetUid é obrigatório.");
  }

  const targetRef = db.collection("users").doc(targetUid);
  const targetSnap = await targetRef.get();
  if (targetSnap.exists) {
    const targetData = targetSnap.data();
    const targetEmail = (targetData.email || "").toLowerCase();
    if (targetEmail === MASTER_EMAIL || targetData.role === "MASTER") {
      await writeAudit("MASTER_DELETE_BLOCKED", actor.uid, actor.email, targetUid, {
        email: targetEmail,
      });
      throw new HttpsError(
        "permission-denied",
        "O usuário MASTER permanente nunca pode ser excluído."
      );
    }
  }

  await admin.auth().deleteUser(targetUid);
  await targetRef.delete();
  await writeAudit("USER_DELETED", actor.uid, actor.email, targetUid, {});

  return { ok: true };
});
