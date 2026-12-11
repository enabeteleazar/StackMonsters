# Corrections faites suite à l'analyse (11/12/2026)

## Ce qui a changé
1. `src/data/informations-legales.json` : fichier absent du zip, RECONSTITUÉ avec des valeurs « À COMPLÉTER ».
   Le build, le typecheck et les tests repassent, mais il faut y remettre les vraies mentions légales et le texte
   de confidentialité AVANT toute mise en production. S'il existe encore sur ta machine, garde l'original et ignore celui-ci.
2. `api/_sm/fusion.py` : la fusion de fiches Wiki remet désormais les J'aime et notifications de la communauté sous le code
   de la fiche gardée (sans doublon), et l'annulation les rend. Test de régression ajouté (tests/test_fusion.py).
3. `tests/test_fusion.py` (inventaire des tables) et `tests/test_api.py` : deux tests périmés mis à jour
   (champs de /auth/moi ; routes publiques retirées, on vérifie maintenant qu'elles ne répondent plus).
4. `.github/workflows/tests.yml` : CI activée (push main/develop/release/*, pull requests). À annuler si le coût
   en minutes Actions pose problème.

## Résultats vérifiés
- typecheck : OK · Vitest : 155/155 · pytest : 302 réussis, 1 ignoré (base PostgreSQL 16 locale) · pnpm build : OK
- NON exécutés : tests E2E Playwright, déploiement Vercel.

## Volontairement NON inclus dans ce zip
`.env.local` (secrets), `api/index.py.bak-*`, APK de debug, dossiers de build Android, node_modules, e2e-results.
