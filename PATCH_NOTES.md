# Bingri — état des changements locaux

## Changements réalisés

Les modifications sont dans le worktree de `work/bingri-foundation`. Aucun commit, push, déploiement Pages ou changement Supabase distant n’a été effectué.

- Les lectures métier du frontend et les agrégats de l’assistant IA parcourent les résultats Supabase par pages ordonnées, sous les règles RLS de l’utilisateur.
- Les formulaires Auth couvrent la demande de réinitialisation, le callback `recovery` distinct de l’invitation et la mise à jour du mot de passe. Le message de demande de récupération n’indique pas si l’adresse existe.
- La nouvelle version locale de `invite-member` exige `BINGRI_AUTH_REDIRECT_URL` côté Edge Function et refuse une URL non sécurisée ou mal formée. Cette variable n’a pas été configurée à distance.
- Le cache de profil hors ligne est limité au sujet de la session, à un profil actif et à sept jours; il n’est enregistré qu’après vérification en ligne.
- Le Service Worker est à `bingri-v10` et sert `supabase-config.js` du réseau, avec fallback cache hors ligne.
- Les cellules CSV neutralisent les débuts de formule. Le graphique de ventes avec valeurs fictives a été retiré, de même que ses styles CSS désormais inutilisés.
- Le workflow GitHub valide le frontend, vérifie les Edge Functions avec Deno, audite npm et exécute les tests Playwright avant Pages. Les Actions tierces sont épinglées par SHA; l’accès Pages est limité au job de déploiement.
- `deno.json`/`deno.lock` fournissent une tâche `check:functions`; `npm run test:e2e` exécute la suite Chromium, dont les régressions pagination >1 000 lignes, rapports confirmés, Auth recovery, cache hors ligne et export CSV.

## Projet Supabase distant de recette

- Projet `Bingri-Recette`, région `eu-west-1`, référence `xgrmiigidmvrktdgzvyf`.
- Lors de l’audit, la migration principale et les huit tables RLS/RPC avaient été vérifiées; les fonctions `invite-member`, `manage-member` et `accept-invitation` étaient actives avec JWT obligatoire.
- L’inscription publique est désactivée. La liste de redirections Auth observée n’autorise que `http://localhost:8000/**`; aucun SMTP personnalisé de production n’est configuré.
- Le compte administrateur de recette est déjà initialisé et confirmé. La clé de base de données n’est pas conservée dans le dépôt.
- Les versions locales modifiées de `invite-member` et `business-assistant` ne sont pas déployées. Aucune migration, aucun secret ni aucune configuration distante n’ont été modifiés pour ce patch.

## Vérifications locales effectuées

- `python3 frontend/tests/verify_frontend.py` : 89 contrôles statiques réussis.
- `node --check` : cinq scripts frontend valides.
- `npx --yes deno task check:functions` : vérification des Edge Functions réussie.
- `npm ci` : installation réussie, zéro vulnérabilité signalée; `npm run test:e2e` : 28 tests Chromium réussis.
- `git diff --check` : réussi.

Aucun run GitHub Actions, test PostgreSQL/migration, test Auth avec un compte réel ni déploiement n’a été exécuté.

## À résoudre avant la production

1. Configurer le SMTP, l’URL Pages exacte dans les redirections Auth et `BINGRI_AUTH_REDIRECT_URL` côté Edge Function. Ne pas deviner l’URL de production.
2. Définir `SUPABASE_URL` et `SUPABASE_PUBLISHABLE_KEY` dans les variables GitHub Actions avant un déploiement Pages.
3. Pour l’assistant IA : appliquer/vérifier sa migration, définir `OPENAI_API_KEY` côté serveur et déployer explicitement la fonction après revue du diff.
4. Réaliser la recette avec un administrateur et un invité; confirmer la règle métier des dates utilisée par les rapports et la RPC `p_occurred_at`.

Les rapports restent à valider avec des données réelles. Les champs libres saisis à l’assistant sont envoyés à OpenAI; ne pas y inclure de données personnelles sensibles.
