import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { authenticatedUser, callerClient, handleOptions, jsonResponse } from "../_shared/http.ts";

Deno.serve(async request => {
  if (request.method === "OPTIONS") return handleOptions();
  if (request.method !== "POST") return jsonResponse({ ok: false, error: "Méthode non autorisée." }, 405);

  try {
    const caller = callerClient(request);
    const user = await authenticatedUser(caller);
    if (!user.email_confirmed_at && !user.confirmed_at) {
      return jsonResponse({ ok: false, error: "Confirme d’abord ton adresse e-mail depuis le lien reçu." }, 403);
    }

    const projectUrl = Deno.env.get("SUPABASE_URL");
    const serviceRole = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!projectUrl || !serviceRole) {
      return jsonResponse({ ok: false, error: "Fonction d’activation non configurée côté serveur Supabase." }, 503);
    }
    const admin = createClient(projectUrl, serviceRole, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { data: profile, error: profileError } = await admin
      .from("profiles")
      .select("id,role,is_active,invited_by,invited_at")
      .eq("id", user.id)
      .maybeSingle();
    if (profileError || !profile || !profile.invited_by || !profile.invited_at || !["employee", "responsible"].includes(profile.role)) {
      return jsonResponse({ ok: false, error: "Aucune invitation valide n’est associée à ce compte." }, 403);
    }
    if (profile.is_active) return jsonResponse({ ok: true, already_active: true });

    const { error: updateError } = await admin.from("profiles")
      .update({ is_active: true })
      .eq("id", user.id)
      .eq("is_active", false);
    if (updateError) {
      console.error("Bingri invitation activation failed:", updateError.message);
      return jsonResponse({ ok: false, error: "Activation du compte impossible. Contacte l’administrateur." }, 500);
    }
    return jsonResponse({ ok: true, is_active: true });
  } catch (error) {
    console.error("Bingri invitation acceptance failed:", error instanceof Error ? error.message : "Unknown error");
    return jsonResponse({ ok: false, error: "L’activation de l’invitation a échoué." }, 400);
  }
});
