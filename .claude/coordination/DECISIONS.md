# Registre des décisions — StackMonsters

## DEC-001 — Lecture du catalogue partagé de production pour le travail sur les collections

- **Date :** 2026-12-25
- **Décideur :** Eleazar
- **Autorisation explicite :** accord donné dans la conversation du 25/12/2026.
- **Action autorisée :** lecture seule du catalogue partagé de production PostgreSQL (Neon) et des ressources images associées, afin de développer et vérifier l'affichage des collections sur la branche `feature/site-app`.
- **Périmètre des données :** données du catalogue partagé uniquement. Exclusion stricte des collections privées, comptes, données personnelles et toute autre donnée utilisateur.
- **Opérations interdites :** INSERT, UPDATE, DELETE, migrations, modification de schéma, import/export de base complète, copie de données personnelles, modification de configuration ou de secrets de production.
- **Environnement cible :** production, accès strictement en lecture seule.
- **Durée :** limitée aux travaux d'affichage des collections sur `feature/site-app`; toute extension du périmètre nécessite une nouvelle autorisation.
- **Vérification préalable obligatoire :** confirmer que les identifiants utilisés sont limités techniquement à SELECT sur les seules tables/vues du catalogue partagé et aux ressources images nécessaires. Si cette restriction ne peut pas être garantie, ne pas se connecter à la production.
