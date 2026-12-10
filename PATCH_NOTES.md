# Bingri — fondation PME et recette Supabase

## Travail local

Branche `work/bingri-foundation`. Les changements locaux ne sont pas commités, poussés ni publiés sur GitHub Pages.

- PWA Bingri conservant le périmètre commercial PME : produits/stock, clients, ventes, crédits, versements, dépenses, paramètres et équipe. Les modules présence, QR et tâches restent hors périmètre.
- Auth Supabase par e-mail/mot de passe, profils actifs, rôles, acceptation d’invitation et configuration publique séparée des secrets.
- RLS pour l’espace d’une entreprise partagée. Les utilisateurs actifs créent/modifient les données métier par les voies prévues ; seuls les administrateurs gèrent les paramètres et les comptes. Aucune suppression métier n’est accordée.
- RPC transactionnelles de vente et de paiement idempotentes ; l’édition de vente contrôle la version, le stock disponible et les remboursements déjà reçus.
- Les modifications produit/client/dépense et vente utilisent les horodatages serveur pour éviter d’écraser silencieusement une modification concurrente.
- File hors ligne locale associée à l’utilisateur : opérations en attente clairement signalées, exclues des totaux tant que le serveur ne les confirme pas, et conflits/refus restaurent la version confirmée.
- Édition de dépenses réparée ; édition de vente ajoutée au flux UI et à la RPC serveur.
- Libellé monétaire configurable, export JSON non destructif de l’ancienne `PMEManagerDB`.
- Refonte visuelle du shell et des composants partagés : suppression du bloc d’override qui aplatissait les rayons/ombres, hiérarchie plus lisible, navigation latérale premium, cartes KPI/panneaux modernes, formulaires, auth et styles responsive/dark harmonisés. Les flux métier existants restent en place.
- Ajout au tableau de bord d’un accordéon natif et accessible expliquant les indicateurs confirmés, le stock et les données historiques.
- Service Worker passé à `v6` pour invalider l’ancien cache de styles.
- README et contrôles statiques actualisés.

## Projet Supabase distant de recette

- `Bingri-Recette`, Free, région `eu-west-1`, project ref `xgrmiigidmvrktdgzvyf`.
- Migration `20261205161433_bingri_sme_core_20261205` appliquée et enregistrée dans l’historique. Tables attendues, RLS, RPC de vente, d’édition, de paiement et paramètres vérifiés par requête cataloguée.
- Edge Functions `invite-member`, `manage-member`, `accept-invitation` déployées/actives, avec JWT obligatoire.
- Auth e-mail activée, inscriptions publiques désactivées, confirmations e-mail exigées. URL de site/redirect autorisée pour l’instant : `http://localhost:8000`.
- Le bootstrap administrateur a réussi ; une vérification distante confirme exactement un compte admin actif dont l’e-mail est confirmé. Le frontend local est relié au projet via son URL et une clé publishable publique (aucun secret privilégié dans le frontend).

## À terminer avant un déploiement

- Créer le premier utilisateur Auth, confirmer son e-mail puis exécuter `supabase/setup/first-admin.sql` avec l’adresse réelle.
- Configurer SMTP pour les invitations, puis la redirection Auth finale GitHub Pages.
- Relier une clé publishable et l’URL Supabase aux Variables Actions `SUPABASE_URL` et `SUPABASE_PUBLISHABLE_KEY` ; déployer ensuite Pages.
- Effectuer une recette navigateur réelle avec admin et invité. Les Edge Functions et flux Auth n’ont pas encore été invoqués avec un utilisateur.
- Le mot de passe DB n’est pas conservé dans le dépôt ; réinitialiser depuis Supabase si un accès direct CLI est nécessaire.

## Contrôles réalisés

- `python3 frontend/tests/verify_frontend.py` : 83 contrôles statiques réussis dans le worktree ; le script reste indépendant de l’environnement Supabase distant.
- `node --check` sur les scripts frontend, `git diff --check` et analyse `pglast` réussis avant l’application distante.
- Santé Supabase Auth/DB/REST vérifiée ; 8 tables avec RLS actif ; migration et fonctions référencées dans Supabase.
- Pas de test navigateur complet, de scénario avec compte réel ou de déploiement Pages.
