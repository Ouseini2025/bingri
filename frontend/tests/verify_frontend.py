#!/usr/bin/env python3
"""Static checks for Bingri's PWA and Supabase integration; not an end-to-end test."""
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlparse
import json
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parent
errors = []
checks = 0


def check(ok, message):
    global checks
    checks += 1
    print(f"[{ 'OK' if ok else 'FAIL' }] {message}")
    if not ok:
        errors.append(message)


class PageParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.refs = []
        self.ids = []
        self.data_pages = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if attrs.get("id"):
            self.ids.append(attrs["id"])
        if attrs.get("data-page"):
            self.data_pages.append(attrs["data-page"])
        for key in ("href", "src"):
            value = attrs.get(key, "")
            if not value or value.startswith("#"):
                continue
            parsed = urlparse(value)
            if parsed.scheme or parsed.netloc:
                continue
            self.refs.append(value.split("#", 1)[0].split("?", 1)[0])


html_path = ROOT / "index.html"
check(html_path.is_file(), "frontend/index.html existe")
parser = PageParser()
if html_path.is_file():
    parser.feed(html_path.read_text(encoding="utf-8"))
    duplicates = [key for key, count in Counter(parser.ids).items() if count > 1]
    check(not duplicates, f"IDs HTML uniques ({duplicates})")
    for ref in sorted(set(parser.refs)):
        check((ROOT / ref).exists(), f"ressource HTML : {ref}")

manifest_path = ROOT / "manifest.webmanifest"
try:
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    check(manifest.get("name") == "Bingri", "manifest JSON valide et nom Bingri")
    check("standalone" in manifest.get("display", ""), "manifest déclaré comme PWA")
    for icon in manifest.get("icons", []):
        check((ROOT / icon["src"]).is_file(), f"icône présente : {icon['src']}")
except Exception as exc:
    check(False, f"manifest lisible : {exc}")

sw_path = ROOT / "service-worker.js"
if sw_path.is_file():
    sw = sw_path.read_text(encoding="utf-8")
    match = re.search(r"const APP_SHELL\s*=\s*\[(.*?)\]", sw, re.S)
    check(match is not None, "APP_SHELL défini")
    if match:
        for ref in re.findall(r"[\"']([^\"']+)[\"']", match.group(1)):
            check((ROOT / ref.removeprefix("./")).exists(), f"pré-cache : {ref}")
    check("network-first" not in sw.lower() or "fetch(request)" in sw, "Service Worker conserve un parcours réseau/hors ligne")

app_js = ROOT / "js/app.js"
api_js = ROOT / "js/supabase-api.js"
data_js = ROOT / "js/supabase-data.js"
config_js = ROOT / "js/supabase-config.js"
for path in (app_js, api_js, data_js, config_js):
    check(path.is_file(), f"fichier présent : {path.relative_to(ROOT)}")

css_path = ROOT / "css/style.css"
if css_path.is_file():
    css = css_path.read_text(encoding="utf-8")
    check("BINGRI — MODERN WORKSPACE VISUAL REFRESH" in css, "nouvelle hiérarchie visuelle Bingri présente")
    check("@media (max-width: 700px)" in css and "prefers-reduced-motion" in css, "design responsive et respectueux des préférences de mouvement")
    check("dashboard-help details[open]" in css, "accordéon du tableau de bord stylisé")
if html_path.is_file():
    html = html_path.read_text(encoding="utf-8")
    check('class="dashboard-help"' in html and '<details name="dashboard-help">' in html, "aide repliable native ajoutée au tableau de bord")

if app_js.is_file():
    app = app_js.read_text(encoding="utf-8")
    routes = set(re.findall(r"^\s{4}([a-z]+):\s*\{", app, re.M))
    check(set(parser.data_pages).issubset(routes), "toutes les pages de navigation ont une route")
    for token, label in (
        ("signIn(email", "connexion Supabase réelle"),
        ("acceptInvitation()", "acceptation d’invitation côté serveur"),
        ("syncOutbox", "file hors ligne"),
        ("exportLegacyLocalData", "export non destructif des anciennes données"),
        ("if (editExpense)", "ouverture du formulaire d’édition de dépense"),
        ("className = \"edit-sale\"", "action d’édition de vente dans l’historique"),
        ("updateSale(editedSale)", "soumission des modifications de vente"),
    ):
        check(token in app, label)
    check("IndexedDB" in app and "PMEManagerDB" in app, "ancienne base locale référencée explicitement")

if data_js.is_file():
    data = data_js.read_text(encoding="utf-8")
    for token, label in (
        ("recorded_at,updated_at", "horodatage serveur des ventes chargé pour le contrôle de version"),
        ('api.rpc("update_sale", args)', "édition de vente via RPC serveur"),
        ('type === "sale_update"', "modification hors ligne de vente synchronisée via la file"),
        ('updatedAt: payload.baseUpdatedAt', "contrôle de version conservé pour les modifications différées"),
    ):
        check(token in data, label)

node = shutil.which("node")
if node:
    for path in (app_js, api_js, data_js, config_js, sw_path):
        if path.is_file():
            result = subprocess.run([node, "--check", str(path)], capture_output=True, text=True)
            check(result.returncode == 0, f"syntaxe JS : {path.relative_to(ROOT)}")
            if result.returncode:
                print(result.stderr.strip())
else:
    print("[INFO] Node absent : contrôle syntaxique JS ignoré.")

# The website must contain no privileged Supabase credential.
frontend_text = "\n".join(
    p.read_text(encoding="utf-8", errors="replace")
    for p in ROOT.rglob("*")
    if p.is_file() and p.suffix.lower() in {".js", ".html", ".css", ".json", ".webmanifest"}
)
check("SUPABASE_SERVICE_ROLE_KEY" not in frontend_text, "aucune variable service_role dans le frontend")
check("OPENAI_API_KEY" not in frontend_text, "aucune clé IA dans le frontend")
check("sb_secret_" not in frontend_text and "service_role\"" not in frontend_text, "aucune clé Supabase secrète codée dans le frontend")
check("publishableKey" in (config_js.read_text(encoding="utf-8") if config_js.exists() else ""), "configuration frontend limitée à la clé publique")

migration = REPO / "supabase/migrations/20261205161433_bingri_sme_core_20261205.sql"
if migration.is_file():
    sql = migration.read_text(encoding="utf-8")
    required_tables = ("profiles", "company_settings", "products", "clients", "sales", "credits", "credit_payments", "expenses")
    for table in required_tables:
        check(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY" in sql, f"RLS activé : {table}")
    check("CREATE POLICY products_delete_active" not in sql and "CREATE POLICY clients_delete_active" not in sql and "CREATE POLICY expenses_delete_active" not in sql, "aucune politique de suppression commerciale")
    check("GRANT INSERT, UPDATE, DELETE" not in sql, "aucun droit DELETE accordé aux utilisateurs")
    check("DEFAULT false" in sql and "invited_at" in sql and "invited_by" in sql, "nouveaux comptes inactifs jusqu’à l’acceptation d’invitation")
    check("pg_advisory_xact_lock" in sql and "idempotency_key_reused" in sql, "RPC de vente et de paiement idempotentes avec sérialisation")
    check("insufficient_stock" in sql and "FOR UPDATE" in sql, "stock validé et verrouillé dans la transaction serveur")
    check("ADD COLUMN IF NOT EXISTS updated_at" in sql and "sales_touch_updated_at" in sql, "horodatage de vente disponible pour le contrôle de concurrence")
    check("CREATE OR REPLACE FUNCTION public.update_sale" in sql and "sale_changed_refresh_before_edit" in sql, "édition de vente protégée contre les modifications concurrentes")
    check("insufficient_stock_for_sale_edit" in sql and "sale_amount_below_paid_credit" in sql, "édition de vente préserve le stock et les versements déjà reçus")
    check("GRANT EXECUTE ON FUNCTION public.update_sale" in sql and "GRANT INSERT, UPDATE ON public.products, public.clients, public.expenses" in sql, "droits métier exposés uniquement par les voies prévues")
else:
    check(False, "migration Supabase présente")

setup = REPO / "supabase/setup/first-admin.sql"
check(setup.is_file(), "script de bootstrap du premier administrateur présent")
if setup.is_file():
    bootstrap_sql = setup.read_text(encoding="utf-8")
    check("email_confirmed_at IS NOT NULL OR confirmed_at IS NOT NULL" in bootstrap_sql, "bootstrap exige un e-mail administrateur confirmé")
edge_dir = REPO / "supabase/functions"
for function in ("invite-member", "manage-member", "accept-invitation", "business-assistant"):
    path = edge_dir / function / "index.ts"
    check(path.is_file(), f"Edge Function présente : {function}")
config_toml = REPO / "supabase/config.toml"
if config_toml.is_file():
    config = config_toml.read_text(encoding="utf-8")
    check(all(f"[functions.{name}]\nverify_jwt = true" in config for name in ("invite-member", "manage-member", "accept-invitation", "business-assistant")), "JWT vérifié pour les fonctions métier et IA")
assistant_fn = edge_dir / "business-assistant/index.ts"
if assistant_fn.is_file():
    assistant_code = assistant_fn.read_text(encoding="utf-8")
    check("OPENAI_API_KEY" in assistant_code and "api.openai.com/v1/chat/completions" in assistant_code, "fournisseur IA appelé côté serveur")
    check("authenticatedUser" in assistant_code and "consume_business_assistant_request" in assistant_code, "assistant protégé par session et quota journalier")
quota_migration = REPO / "supabase/migrations/20261210093819_business_assistant_quota.sql"
check(quota_migration.is_file(), "migration du quota IA présente")
if quota_migration.is_file():
    quota_sql = quota_migration.read_text(encoding="utf-8")
    check("ENABLE ROW LEVEL SECURITY" in quota_sql and "GRANT EXECUTE ON FUNCTION public.consume_business_assistant_request" in quota_sql, "quota IA non exposé en lecture directe")

workflow = REPO / ".github/workflows/deploy.yml"
if workflow.is_file():
    wf = workflow.read_text(encoding="utf-8")
    check("vars.SUPABASE_URL" in wf and "vars.SUPABASE_PUBLISHABLE_KEY" in wf, "Pages lit uniquement les variables publiques Supabase")
    check("SUPABASE_SERVICE_ROLE_KEY" not in wf and "SUPABASE_SECRET_KEY" not in wf, "aucun secret privilégié injecté dans Pages")
    check("frontend/js/supabase-config.js" in wf, "workflow injecte la configuration publique dans l’artefact")
else:
    check(False, "workflow Pages présent")

if errors:
    print(f"\nÉCHEC : {len(errors)} contrôle(s) échoué(s) sur {checks}.")
    sys.exit(1)
print(f"\nSUCCÈS : {checks} contrôles statiques. Aucun test navigateur, moteur PostgreSQL, migration Supabase, Edge Function déployée ou run GitHub Actions n’est réalisé par ce script.")
