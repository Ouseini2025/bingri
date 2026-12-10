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
    const { data: profile, error: profileError } = await caller
      .from("profiles")
      .select("role,is_active")
      .eq("id", authUser.id)
      .maybeSingle();
    if (profileError || !profile || profile.role !== "admin" || profile.is_active !== true) {
      return jsonResponse({ ok: false, error: "Seul l’administrateur peut gérer les comptes." }, 403);
    }

    const body = objectBody(await request.json());
    const fullName = String(body.full_name || "").trim();
    const email = String(body.email || "").trim().toLowerCase();
    const role = String(body.role || "employee");
    if (!fullName || fullName.length > 120) return jsonResponse({ ok: false, error: "Nom invalide." }, 400);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      return jsonResponse({ ok: false, error: "Adresse e-mail invalide." }, 400);
    }
    if (!["responsible", "employee"].includes(role)) {
      return jsonResponse({ ok: false, error: "Le rôle demandé n’est pas attribuable par invitation." }, 400);
    }

    const projectUrl = Deno.env.get("SUPABASE_URL");
    const serviceRole = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const configuredRedirect = Deno.env.get("BINGRI_AUTH_REDIRECT_URL")?.trim();
    if (!projectUrl || !serviceRole || !configuredRedirect) {
      return jsonResponse({ ok: false, error: "Fonction d’invitation non configurée côté serveur Supabase." }, 503);
    }

    let redirectTo: string;
    try {
      const url = new URL(configuredRedirect);
      const isSecure = url.protocol === "https:";
      const isLocalDevelopment = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
      if ((!isSecure && !isLocalDevelopment) || url.username || url.password || url.search || url.hash) {
        throw new Error("invalid_redirect_url");
      }
      redirectTo = url.toString();
    } catch {
      return jsonResponse({ ok: false, error: "URL de retour d’invitation invalide côté serveur." }, 503);
    }

    const admin = createClient(projectUrl, serviceRole, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { data, error } = await admin.auth.admin.inviteUserByEmail(email, {
      data: { full_name: fullName },
      redirectTo,
    });
    if (error || !data.user) {
      console.error("Bingri invite failed:", error?.message || "No user returned");
      return jsonResponse({ ok: false, error: error?.message || "Invitation impossible." }, 400);
    }

    const { error: updateError } = await admin.from("profiles").update({
      email,
      full_name: fullName,
      role,
      is_active: false,
      invited_by: authUser.id,
      invited_at: new Date().toISOString(),
    }).eq("id", data.user.id);
    if (updateError) {
      console.error("Bingri invited profile update failed:", updateError.message);
      return jsonResponse({ ok: false, error: "Compte invité, mais profil non configuré. Vérifie le profil depuis le tableau de bord Supabase." }, 500);
    }
    return jsonResponse({ ok: true, email, role });
  } catch (error) {
    console.error("Bingri invite function failed:", error instanceof Error ? error.message : "Unknown error");
    return jsonResponse({ ok: false, error: "La fonction d’invitation a échoué." }, 400);
  }
});
