# Bingri — gestion PME partagée

Bingri est une PWA de gestion pour une petite ou moyenne entreprise : produits et stocks, clients, ventes, crédits, versements, dépenses, paramètres d’entreprise et membres d’équipe. Le périmètre reste celui de cette application commerciale ; présence, QR et tâches ne sont pas inclus.

## État actuel

Le code est sur la branche locale `work/bingri-foundation`. Les changements de cette séquence restent locaux : aucun commit, push ou déploiement Pages n’a été effectué, et aucune configuration Supabase distante n’a été modifiée. Le projet Supabase de **recette** `Bingri-Recette` a été créé le 5 décembre 2026 dans la région `eu-west-1` (plan Free), référence `xgrmiigidmvrktdgzvyf`.

La migration `supabase/migrations/20261205161433_bingri_sme_core_20261205.sql` a été appliquée au projet et vérifiée : les huit tables métier/profil attendues sont présentes avec RLS activé, et les RPC métier sont installées. À l’état observé lors de l’audit, les Edge Functions `invite-member`, `manage-member` et `accept-invitation` étaient actives avec vérification JWT; les changements locaux décrits ci-dessous ne sont pas déployés. L’authentification e-mail est activée, les inscriptions publiques sont désactivées et la redirection autorisée est limitée à `http://localhost:8000/**`. Aucun SMTP personnalisé de production n’est configuré.

Un compte administrateur actif avec e-mail confirmé est présent : le bootstrap a été exécuté et le compte vérifié dans Supabase. Le frontend local pointe sur ce projet avec une clé API publishable. La nouvelle version locale de `invite-member` exige la variable d’environnement `BINGRI_AUTH_REDIRECT_URL`; elle n’est pas configurée à distance. **Avant toute mise en service :** configurer le SMTP, ajouter le retour Pages exact aux URL Auth autorisées, définir cette variable pour la fonction d’invitation, renseigner les variables publiques GitHub Actions, puis réaliser la recette navigateur. Les URL de production ne sont pas devinées ni ajoutées automatiquement.

Le mot de passe de base de données créé lors du provisionnement n’est pas conservé dans le dépôt. Si un accès direct par CLI est nécessaire, réinitialiser ce mot de passe depuis le tableau de bord Supabase et le conserver dans un gestionnaire de mots de passe.

## Modèle d’accès

- Un seul espace Supabase représente **une entreprise** ; les comptes actifs partagent ses données métier. Ce schéma n’implémente pas plusieurs organisations cloisonnées dans un même projet.
- Les rôles sont `admin`, `responsible` et `employee`. Tout utilisateur actif authentifié peut créer/modifier produits, clients et dépenses. Les ventes, ajustements de stock et opérations de crédit passent par des RPC serveur avec validation transactionnelle et contrôle de concurrence.
- Les suppressions métier ne sont pas accordées. Les paramètres d’entreprise et la gestion des comptes (inviter, attribuer les rôles, puis gérer l’accès) sont réservés à l’administrateur.
- Un compte invité est inactif par défaut. Après confirmation de son e-mail, l’invité choisit son mot de passe et accepte sa propre invitation ; le serveur active alors ce compte invité vérifié. L’administrateur conserve la gestion de son rôle et peut ensuite désactiver ou réactiver son accès.

## Mode hors ligne et données héritées

Le cache local conserve les derniers éléments consultés. Les créations et modifications prises hors ligne sont associées au compte courant dans une file locale ; elles sont marquées **en attente — non confirmées**, restent exclues des totaux confirmés et ne changent le stock partagé qu’après validation serveur. À la reconnexion, les requêtes sont rejouées dans l’ordre ; les conflits ou refus sont affichés dans la file au lieu d’être présentés comme des succès.

L’ancienne base navigateur `PMEManagerDB` n’est ni importée ni effacée automatiquement. La page Paramètres propose un export JSON en lecture seule lorsque le navigateur permet de détecter cette base. Conserver une copie externe avant tout changement de navigateur ou d’appareil.

## Prochaines étapes de configuration

1. **Terminé :** le premier compte Auth a été confirmé et promu administrateur par `supabase/setup/first-admin.sql`. Le script ne doit pas être relancé.
2. Configurer un SMTP fiable pour les invitations et les réinitialisations de mot de passe. Dans Supabase Auth, ajouter aux URL de redirection autorisées le chemin GitHub Pages exact (y compris le sous-chemin du dépôt). Le formulaire de récupération redirige vers la page courante; l’invitation utilise `BINGRI_AUTH_REDIRECT_URL`, à définir côté Edge Function avec une URL HTTPS autorisée. Pour le développement local, le projet autorise actuellement `http://localhost:8000/**`.
3. **Terminé pour les tests locaux :** `frontend/js/supabase-config.js` contient l’URL du projet de recette et une clé API **publishable**. Cette clé est faite pour être publique ; ne jamais mettre une clé `secret` ou `service_role` dans le frontend.
4. Dans les Variables Actions du dépôt GitHub, renseigner `SUPABASE_URL` et `SUPABASE_PUBLISHABLE_KEY`. Le workflow `.github/workflows/deploy.yml` génère alors la configuration publique dans l’artefact Pages. Aucun workflow n’a encore été lancé.
5. Tester avec le compte administrateur et un compte invité : rôles/RLS, invitations, récupération de mot de passe, produits, clients, ventes/stock, crédits/versements, dépenses, conflits de modification et saisies hors ligne.
6. Après validation des migrations et des secrets côté Supabase, déployer explicitement les Edge Functions concernées. Le workflow Pages n’effectue pas ce déploiement; voir les instructions spécifiques dans `supabase/functions/business-assistant/README.md`.

La migration distante a été enregistrée sous la version `20261205161433` et son nom correspond au préfixe du fichier local. Si la CLI Supabase est utilisée, lier le projet puis vérifier la synchronisation avant d’appliquer d’autres migrations :

```bash
supabase login
supabase link --project-ref xgrmiigidmvrktdgzvyf
supabase migration list
```

Ne lancer `supabase db push` que si la liste confirme des migrations locales en attente. La migration déjà exécutée n’a importé aucune donnée depuis `PMEManagerDB`.

Pour lancer un serveur statique local, depuis `frontend/` :

```bash
python3 -m http.server 8000
```

## Vérifications disponibles

Depuis la racine du dépôt, les vérifications utilisées localement et en CI sont :

```bash
python3 frontend/tests/verify_frontend.py
node --check frontend/js/app.js
node --check frontend/js/supabase-api.js
node --check frontend/js/supabase-data.js
node --check frontend/js/supabase-config.js
node --check frontend/service-worker.js
deno task check:functions
npm ci
npm audit --audit-level=high
npx playwright install chromium
npm run test:e2e
git diff --check
```

Le script Python vérifie les références PWA, la syntaxe JavaScript si Node.js est présent, des invariants statiques RLS/RPC, la configuration publique et plusieurs flux UI. `deno task check:functions` vérifie les Edge Functions sans les déployer; Playwright couvre les parcours navigateur locaux. Lors de la dernière validation de ce worktree, 89 contrôles statiques, 28 tests Playwright et la vérification Deno ont réussi; `npm ci` a signalé zéro vulnérabilité. Cela ne remplace pas une recette Auth avec un administrateur et un invité réels, un test de migration PostgreSQL, ni une validation du déploiement Pages. La migration principale a été analysée avec `pglast` avant son application, puis les tables/RLS/RPC ont été vérifiées sur le projet de recette.

## Structure

- `frontend/index.html`, `frontend/css/style.css` — shell PWA, formulaires, navigation et design system responsive Bingri.
- `frontend/js/app.js` — authentification, vues métier et événements de l’interface.
- `frontend/js/supabase-api.js`, `frontend/js/supabase-data.js` — client REST/Auth, cache et file locale.
- `frontend/js/supabase-config.js` — configuration locale publique pour le projet de recette ; l’artefact Pages est généré depuis les Variables Actions.
- `frontend/service-worker.js`, `frontend/manifest.webmanifest`, `frontend/icons/` — ressources PWA.
- `supabase/migrations/` — schéma, RLS et RPC métier.
- `supabase/functions/` — Edge Functions source pour invitations, comptes et activation.
- `supabase/setup/first-admin.sql` — bootstrap contrôlé du premier administrateur.
- `frontend/tests/verify_frontend.py` — contrôles statiques locaux et CI.
- `tests/bingri.spec.js`, `playwright.config.js` et `package.json` — tests Chromium locaux et tâche `npm run test:e2e`.
- `deno.json`, `deno.lock` — versions verrouillées et contrôle TypeScript des Edge Functions via `deno task check:functions`.
- `.github/workflows/deploy.yml` — CI statique, Deno et Playwright avant le déploiement Pages; aucun run GitHub Actions ni déploiement n’a été lancé.
