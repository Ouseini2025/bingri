import { createClient } from "npm:@supabase/supabase-js@2.120.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

export function handleOptions(): Response {
  return new Response("ok", { headers: corsHeaders });
}

export function callerClient(request: Request) {
  const url = Deno.env.get("SUPABASE_URL");
  const apiKey = request.headers.get("apikey");
  const authorization = request.headers.get("Authorization");
  if (!url || !apiKey || !authorization?.startsWith("Bearer ")) {
    throw new Error("Configuration ou session manquante.");
  }
  return createClient(url, apiKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: authorization } },
  });
}

export async function authenticatedUser(client: ReturnType<typeof callerClient>) {
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) throw new Error("Session invalide ou expirée.");
  return data.user;
}
