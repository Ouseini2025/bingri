import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { authenticatedUser, callerClient, handleOptions, jsonResponse } from "../_shared/http.ts";

function objectBody(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

Deno.serve(async request => {
  if (request.method === "OPTIONS") return handleOptions();
  if (request.method !== "POST") return jsonResponse({ ok: false, error: "Méthode non autorisée." }, 405);

  try {
    const caller = callerClient(request);
    const authUser = await authenticatedUser(caller);
    const { data: actor, error: actorError } = await caller
      .from("profiles")
      .select("role,is_active")
      .eq("id", authUser.id)
      .maybeSingle();
    if (actorError || !actor || actor.role !== "admin" || actor.is_active !== true) {
      return jsonResponse({ ok: false, error: "Seul l’administrateur peut gérer les comptes." }, 403);
    }

    const body = objectBody(await request.json());
    const targetId = String(body.user_id || "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetId)) {
      return jsonResponse({ ok: false, error: "Identifiant de compte invalide." }, 400);
    }
    if (targetId === authUser.id) {
      return jsonResponse({ ok: false, error: "Pour éviter de perdre l’accès, l’administrateur ne peut pas désactiver ni rétrograder son propre compte." }, 400);
    }
    const role = String(body.role || "");
    const isActive = body.is_active;
    if (role && !["responsible", "employee"].includes(role)) {
      return jsonResponse({ ok: false, error: "Seuls les rôles Responsable et Employé sont modifiables ici." }, 400);
    }
    if (typeof isActive !== "boolean" && !role) {
      return jsonResponse({ ok: false, error: "Aucune modification de compte fournie." }, 400);
    }

    const projectUrl = Deno.env.get("SUPABASE_URL");
    const serviceRole = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!projectUrl || !serviceRole) {
      return jsonResponse({ ok: false, error: "Fonction de gestion non configurée côté serveur Supabase." }, 503);
    }
    const admin = createClient(projectUrl, serviceRole, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });

    const { data: target, error: targetError } = await admin
      .from("profiles")
      .select("id,role,is_active,invited_at")
      .eq("id", targetId)
      .maybeSingle();
    if (targetError || !target) return jsonResponse({ ok: false, error: "Compte introuvable." }, 404);
    if (target.role === "admin") {
      return jsonResponse({ ok: false, error: "Le compte administrateur initial ne peut pas être modifié ici." }, 400);
    }

    if (isActive === true && target.is_active !== true) {
      const { data: authRecord, error: authRecordError } = await admin.auth.admin.getUserById(targetId);
      if (authRecordError || !authRecord.user?.email_confirmed_at) {
        return jsonResponse({ ok: false, error: "Le membre doit d’abord confirmer son invitation depuis son e-mail." }, 400);
      }
    }

    const update: Record<string, unknown> = {};
    if (role) update.role = role;
    if (typeof isActive === "boolean") update.is_active = isActive;
    const { error: updateError } = await admin.from("profiles").update(update).eq("id", targetId);
    if (updateError) {
      console.error("Bingri member update failed:", updateError.message);
      return jsonResponse({ ok: false, error: "La modification du compte a échoué." }, 500);
    }
    return jsonResponse({ ok: true, user_id: targetId, role: role || target.role, is_active: typeof isActive === "boolean" ? isActive : target.is_active });
  } catch (error) {
    console.error("Bingri member management failed:", error instanceof Error ? error.message : "Unknown error");
    return jsonResponse({ ok: false, error: "La gestion du compte a échoué." }, 400);
  }
});
