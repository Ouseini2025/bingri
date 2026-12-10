(function () {
  "use strict";

  const config = window.BINGRI_SUPABASE_CONFIG || {};
  const SESSION_KEY = "bingri-supabase-session-v1";

  class ApiError extends Error {
    constructor(message, status = 0, code = "request_failed", details = null) {
      super(message);
      this.name = "BingriApiError";
      this.status = status;
      this.code = code;
      this.details = details;
    }
  }

  function isPublicKey(key) {
    if (typeof key !== "string") return false;
    if (key.startsWith("sb_publishable_")) return true;
    if (!key.startsWith("eyJ")) return false;
    try {
      const segment = key.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      const payload = JSON.parse(atob(segment.padEnd(Math.ceil(segment.length / 4) * 4, "=")));
      return payload.role === "anon";
    } catch { return false; }
  }

  function configIsValid() {
    return typeof config.url === "string" &&
      /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(config.url) &&
      isPublicKey(config.publishableKey);
  }

  function parseJson(raw) {
    try { return JSON.parse(raw); } catch { return null; }
  }

  function readTokenSubject(token) {
    if (typeof token !== "string") return null;
    const segment = token.split(".")[1];
    if (!segment) return null;
    try {
      const base64 = segment.replace(/-/g, "+").replace(/_/g, "/");
      const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
      const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
      const payload = JSON.parse(new TextDecoder().decode(bytes));
      return typeof payload.sub === "string" ? payload.sub : null;
    } catch { return null; }
  }

  class SupabaseApi {
    constructor() {
      this.baseUrl = typeof config.url === "string" ? config.url.replace(/\/+$/, "") : "";
      this.key = typeof config.publishableKey === "string" ? config.publishableKey : "";
      this.configured = configIsValid();
      this.session = this.loadSession();
      this.refreshPromise = null;
    }

    loadSession() {
      try {
        const raw = localStorage.getItem(SESSION_KEY);
        const value = raw ? parseJson(raw) : null;
        return value && typeof value.access_token === "string" && typeof value.refresh_token === "string" ? value : null;
      } catch { return null; }
    }

    saveSession(value) {
      this.session = value;
      try {
        if (value) localStorage.setItem(SESSION_KEY, JSON.stringify(value));
        else localStorage.removeItem(SESSION_KEY);
      } catch { /* The in-memory session remains usable for this page. */ }
    }

    ensureConfigured() {
      if (!this.configured) throw new ApiError("La configuration Supabase publique n’est pas disponible.", 0, "not_configured");
    }

    async captureAuthSessionFromUrl() {
      const url = new URL(window.location.href);
      const fragment = new URLSearchParams(url.hash.replace(/^#/, ""));
      let payload = null;
      let authType = fragment.get("type") || url.searchParams.get("type");
      const callbackErrors = ["error", "error_code", "error_description"];
      const hasCallbackError = callbackErrors.some(name => fragment.has(name) || url.searchParams.has(name));
      if (hasCallbackError) {
        const error = new ApiError("Lien d’authentification invalide ou expiré.", 400, "auth_callback_error");
        error.authType = authType;
        throw error;
      }

      if (fragment.get("access_token") && fragment.get("refresh_token")) {
        payload = {
          access_token: fragment.get("access_token"),
          refresh_token: fragment.get("refresh_token"),
          token_type: fragment.get("token_type") || "bearer",
          expires_at: Number(fragment.get("expires_at")) || Math.floor(Date.now() / 1000) + Number(fragment.get("expires_in") || 3600),
        };
      } else if (url.searchParams.get("token_hash") && url.searchParams.get("type")) {
        authType = url.searchParams.get("type");
        try {
          payload = await this.request("/auth/v1/verify", {
            method: "POST",
            authenticated: false,
            body: { token_hash: url.searchParams.get("token_hash"), type: authType },
          });
        } catch (error) {
          if (error && typeof error === "object") error.authType = authType;
          throw error;
        }
      }

      if (!payload?.access_token || !payload?.refresh_token) return null;
      this.saveSession({
        access_token: payload.access_token,
        refresh_token: payload.refresh_token,
        token_type: payload.token_type || "bearer",
        expires_at: Number(payload.expires_at) || Math.floor(Date.now() / 1000) + Number(payload.expires_in || 3600),
      });
      url.hash = "";
      url.searchParams.delete("token_hash");
      url.searchParams.delete("type");
      window.history.replaceState({}, document.title, `${url.pathname}${url.search}`);
      return authType || "invite";
    }

    async request(path, options = {}) {
      this.ensureConfigured();
      const authenticated = options.authenticated !== false;
      if (authenticated && options.allowRefresh !== false && this.session?.expires_at && Date.now() > (this.session.expires_at - 45) * 1000) {
        await this.refreshSession();
      }

      const headers = new Headers(options.headers || {});
      headers.set("apikey", this.key);
      headers.set("Accept", "application/json");
      if (options.body !== undefined && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
      if (options.prefer) headers.set("Prefer", options.prefer);
      if (authenticated && this.session?.access_token) headers.set("Authorization", `Bearer ${this.session.access_token}`);

      const init = { method: options.method || "GET", headers, cache: "no-store" };
      if (options.body !== undefined) init.body = JSON.stringify(options.body);
      let response;
      try {
        response = await fetch(`${this.baseUrl}${path}`, init);
      } catch (error) {
        throw new ApiError("Le serveur Supabase n’est pas joignable.", 0, "network_error", error);
      }
      const raw = await response.text();
      const payload = raw ? parseJson(raw) : null;
      if (response.status === 401 && authenticated && options.allowRefresh !== false && this.session?.refresh_token) {
        await this.refreshSession();
        return this.request(path, { ...options, allowRefresh: false });
      }
      if (!response.ok) {
        const message = payload?.message || payload?.msg || payload?.error_description || payload?.error || "La requête a échoué.";
        throw new ApiError(message, response.status, payload?.code || "http_error", payload);
      }
      return payload;
    }

    async signIn(email, password) {
      const payload = await this.request("/auth/v1/token?grant_type=password", {
        method: "POST",
        authenticated: false,
        body: { email, password },
      });
      if (!payload?.access_token || !payload?.refresh_token) throw new ApiError("Réponse d’authentification invalide.", 502, "invalid_auth_response");
      this.saveSession({
        access_token: payload.access_token,
        refresh_token: payload.refresh_token,
        token_type: payload.token_type || "bearer",
        expires_at: Math.floor(Date.now() / 1000) + Number(payload.expires_in || 3600),
      });
      return payload.user;
    }

    async setPassword(password) {
      return this.request("/auth/v1/user", { method: "PUT", body: { password } });
    }

    async requestPasswordReset(email) {
      const redirectTo = `${window.location.origin}${window.location.pathname}`;
      const params = new URLSearchParams({ redirect_to: redirectTo });
      return this.request(`/auth/v1/recover?${params.toString()}`, {
        method: "POST",
        authenticated: false,
        body: { email },
      });
    }

    async selectAll(table, query = {}, pageSize = 500) {
      if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) {
        throw new ApiError("Taille de page invalide.", 0, "invalid_page_size");
      }

      const baseQuery = { ...query };
      delete baseQuery.limit;
      delete baseQuery.offset;

      const rows = [];
      let offset = 0;
      while (true) {
        const page = await this.select(table, {
          ...baseQuery,
          limit: String(pageSize),
          offset: String(offset),
        });
        if (!Array.isArray(page)) {
          throw new ApiError("Réponse de pagination invalide.", 502, "invalid_page_response");
        }
        rows.push(...page);
        if (page.length < pageSize) return rows;
        offset += page.length;
      }
    }

    async refreshSession() {
      if (!this.session?.refresh_token) throw new ApiError("Session expirée. Reconnecte-toi.", 401, "session_expired");
      if (this.refreshPromise) return this.refreshPromise;
      this.refreshPromise = (async () => {
        try {
          const payload = await this.request("/auth/v1/token?grant_type=refresh_token", {
            method: "POST",
            authenticated: false,
            allowRefresh: false,
            body: { refresh_token: this.session.refresh_token },
          });
          this.saveSession({
            access_token: payload.access_token,
            refresh_token: payload.refresh_token,
            token_type: payload.token_type || "bearer",
            expires_at: Math.floor(Date.now() / 1000) + Number(payload.expires_in || 3600),
          });
          return this.session;
        } catch (error) {
          if (error.status === 400 || error.status === 401) this.saveSession(null);
          throw error;
        } finally { this.refreshPromise = null; }
      })();
      return this.refreshPromise;
    }

    async currentUser() {
      if (!this.session?.access_token) return null;
      const user = await this.request("/auth/v1/user");
      return user?.id ? user : null;
    }

    async signOut() {
      if (this.session?.access_token && this.configured) {
        try { await this.request("/auth/v1/logout", { method: "POST" }); } catch { /* Clear local token even when offline. */ }
      }
      this.saveSession(null);
    }

    select(table, query = {}) {
      const params = new URLSearchParams(query);
      return this.request(`/rest/v1/${encodeURIComponent(table)}?${params.toString()}`);
    }

    rpc(name, args = {}) {
      return this.request(`/rest/v1/rpc/${encodeURIComponent(name)}`, { method: "POST", body: args });
    }

    insert(table, row, { upsert = false } = {}) {
      const path = `/rest/v1/${encodeURIComponent(table)}${upsert ? "?on_conflict=id" : ""}`;
      const prefer = upsert ? "resolution=merge-duplicates,return=representation" : "return=representation";
      return this.request(path, { method: "POST", body: row, prefer });
    }

    update(table, filters, values) {
      const params = new URLSearchParams(filters);
      return this.request(`/rest/v1/${encodeURIComponent(table)}?${params.toString()}`, {
        method: "PATCH", body: values, prefer: "return=representation",
      });
    }

    get isConfigured() { return this.configured; }
    get hasSession() { return Boolean(this.session?.access_token); }
    get sessionUserId() { return readTokenSubject(this.session?.access_token); }
  }

  window.BingriSupabase = Object.freeze({ client: new SupabaseApi(), Error: ApiError });
})();
