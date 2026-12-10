# Assistant IA Bingri

Cette Edge Function appelle l’API OpenAI côté serveur et lit les données avec le JWT de l’utilisateur connecté, donc sous les règles RLS de Bingri. Elle ne transmet aucun nom, coordonnées ou note client; seuls des agrégats de ventes, dépenses et crédits ainsi qu’un résumé limité des produits et du stock sont envoyés au fournisseur IA.

## Configuration requise

1. Appliquer la migration `20261210093819_business_assistant_quota.sql` au projet Supabase.
2. Ajouter `OPENAI_API_KEY` dans **Supabase → Project Settings → Edge Functions → Secrets** (ou avec la CLI Supabase). Ne jamais placer cette clé dans `frontend/`, dans GitHub Pages ou dans le navigateur.
3. Optionnel : définir `OPENAI_MODEL`; la valeur par défaut est `gpt-4o-mini`.
4. Déployer la fonction après avoir lié le dépôt au bon projet Supabase :

```sh
supabase functions deploy business-assistant
```

Le code local est prêt, mais aucun secret n’est créé, aucune migration n’est appliquée et aucune Edge Function n’est déployée par ce changement. Tant que ces trois éléments ne sont pas configurés côté Supabase, l’interface affiche une erreur explicite au premier envoi.

## Limites et données

- L’utilisateur doit être authentifié et avoir un profil actif.
- Les opérations sont lues via le client de l’utilisateur et restent soumises au RLS.
- L’historique est limité à huit messages et 1 200 caractères par message; le quota est de 40 demandes par utilisateur et par jour.
- Le contexte porte sur les ventes et dépenses des 90 derniers jours, les crédits et le stock actuels; aucun identifiant de client n’est inclus.
- Les rapports Bingri restent l’endroit de référence pour vérifier les montants avant une décision.
