---
name: bingri-pwa
description: Développer, auditer et finaliser Bingri en respectant son architecture HTML, CSS, JavaScript et PWA existante.
---

# Bingri PWA Development

## Mission

Finaliser Bingri sans détruire les fonctionnalités existantes.

## Architecture obligatoire

- Conserver HTML, CSS et JavaScript natifs.
- Respecter la structure et les conventions existantes.
- Ne pas introduire React, Angular ou Vue.
- Ne pas remplacer les fichiers sans justification.
- Réutiliser les composants et fonctions existants.

## PWA

- Vérifier manifest.json.
- Vérifier service-worker.js.
- Contrôler la stratégie de cache.
- Tester le fonctionnement hors connexion.
- Vérifier l'installation sur mobile et ordinateur.
- Vérifier les mises à jour du Service Worker.
- Éviter les fichiers obsolètes dans le cache.

## Qualité

- Tester chaque fonctionnalité après modification.
- Vérifier les erreurs JavaScript.
- Contrôler le responsive.
- Vérifier les formulaires.
- Vérifier l'accessibilité.
- Ne jamais déclarer une fonctionnalité terminée sans test.

## Méthode de travail

1. Examiner le code existant.
2. Identifier les fonctionnalités manquantes.
3. Établir un plan d'intervention.
4. Modifier uniquement les fichiers nécessaires.
5. Tester les modifications.
6. Documenter les résultats.

## Interdictions

- Ne pas supprimer une fonctionnalité opérationnelle.
- Ne pas inventer de données de démonstration.
- Ne pas ajouter de dépendances sans justification.
- Ne pas créer de doublons.
- Ne pas réécrire toute l'application.
- Ne pas simuler une fonctionnalité non opérationnelle.

## Livraison

Fournir :

- Les fichiers modifiés.
- Les fonctionnalités finalisées.
- Les tests exécutés.
- Les anomalies restantes.
- Les éventuelles limitations.
