# Assistant IA Bingri

Cette Edge Function appelle l’API OpenAI côté serveur et lit les données avec le JWT de l’utilisateur connecté, donc sous les règles RLS de Bingri. Elle parcourt les résultats par pages de 500 lignes, agrège les ventes et dépenses des 90 derniers jours ainsi que les crédits et le stock, puis n’envoie que ce résumé au fournisseur IA. Les noms, coordonnées et notes des clients ne sont pas lus; les messages libres saisis par l’utilisateur sont toutefois transmis à OpenAI et ne doivent pas contenir de données personnelles sensibles.

## Configuration requise

1. Appliquer la migration `20261210093819_business_assistant_quota.sql` au projet Supabase.
2. Ajouter `OPENAI_API_KEY` dans **Supabase → Project Settings → Edge Functions → Secrets** (ou avec la CLI Supabase). Ne jamais placer cette clé dans `frontend/`, dans GitHub Pages ou dans le navigateur.
3. Optionnel : définir `OPENAI_MODEL`; la valeur par défaut est `gpt-4o-mini`.
4. Déployer la fonction après avoir lié le dépôt au bon projet Supabase :

```sh
supabase functions deploy business-assistant
```

Le workflow GitHub Pages ne déploie pas les Edge Functions. Après revue du diff, lier le CLI au bon projet, vérifier l’état des migrations, puis déployer explicitement la fonction avec la commande ci-dessus. Ne jamais déployer directement depuis un checkout non validé.

## Limites et données

- L’utilisateur doit être authentifié et avoir un profil actif.
- Les opérations sont lues via le client de l’utilisateur et restent soumises au RLS.
- L’historique est limité à huit messages et 1 200 caractères par message; le quota est de 40 demandes par utilisateur et par jour.
- Le contexte porte sur les ventes et dépenses des 90 derniers jours, les crédits et le stock actuels; aucun identifiant de client n’est inclus.
- Les rapports Bingri restent l’endroit de référence pour vérifier les montants avant une décision.
