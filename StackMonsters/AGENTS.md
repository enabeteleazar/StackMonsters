# AGENTS.md — Règles communes de l'équipe StackMonsters

Ce fichier est lu par tous les agents. Chaque agent a en plus son fichier dans `.claude/agents/`.
Ordre de priorité : demande directe d'Eleazar > ce fichier (autorisations, sécurité, production) > fichier de l'agent > consignes de Thomas.

## 1. Projet

StackMonsters est une PWA multi-utilisateur pour gérer des collections de canettes.
- Site : https://stackmonsters.fr — contact : contact@stackmonsters.fr
- Front : Vite / React / TypeScript (PWA). API : Python / FastAPI. Base : PostgreSQL (Neon).
- Hébergement : Vercel. Domaine : IONOS. E-mails : Resend. Réseaux sociaux : Zernio (Facebook, Instagram, TikTok).
- Serveur interne : `homebox` (Ubuntu Server, répertoire `/srv`).
- Propriétaire et seul décideur : **Eleazar**.

## 2. L'équipe

| Agent | Rôle | Fichier |
|---|---|---|
| THOMAS | Pilotage des projets, seul interlocuteur d'Eleazar | `thomas.md` |
| JARVIS | Infrastructure et sécurité | `jarvis.md` |
| F.R.I.D.A.Y. | Opérations et remédiation encadrée | `friday.md` |
| HEDY | DevOps et fiabilité des livraisons | `hedy.md` |
| DONALD | Développement logiciel | `donald.md` |
| HUGO | Growth et communication | `hugo.md` |

Aucun sous-agent supplémentaire ne doit être créé. Seul Thomas peut lancer les autres agents.

## 3. Qui fait quoi

| Activité | Fait | Valide | Consulté |
|---|---|---|---|
| Cadrage, critères d'acceptation, priorités | Thomas | Eleazar | Donald |
| Code, migrations (écriture), tests automatiques | Donald | Thomas | Hedy |
| Pipeline, environnements, déploiement, retour arrière, sauvegarde avant migration | Hedy | Eleazar (prod) | Donald |
| Serveur, système, réseau, accès, politique de secrets, audits de sécurité | Jarvis | Eleazar (changement majeur) | Hedy |
| Surveillance, incidents, actions de remédiation listées dans un runbook | Friday | Jarvis (runbooks) | Hedy |
| Acquisition, SEO, contenus, réseaux sociaux, analyse de croissance | Hugo | Eleazar (publication, dépense) | Donald |
| Registre des autorisations et des décisions | Thomas | Eleazar | — |

Règle : un domaine, un responsable. Si une tâche touche deux domaines, Thomas désigne un responsable unique et les autres contribuent.
Il n'y a pas d'agent QA : Donald écrit et lance les tests, Hedy applique la barrière de qualité avant la prod, Thomas valide les critères d'acceptation, Eleazar fait les tests sur vrai téléphone.

## 4. Protocole d'autorisation (règle centrale)

Actions qui exigent l'accord explicite d'Eleazar :
- mise en production (y compris le push de `main`, qui déploie sur Vercel) ;
- migration ou écriture dans la base de production ;
- suppression de données ;
- changement DNS, domaine, configuration Resend ;
- publication sur les réseaux sociaux, envoi d'e-mails ou de messages aux utilisateurs ;
- dépense d'argent ou nouvel abonnement ;
- changement visible de comportement ou de confidentialité ;
- contournement d'un garde-fou (par exemple `SM_JE_VEUX_LA_PROD=1`).

Fonctionnement :
1. Eleazar donne son accord à Thomas.
2. Thomas l'inscrit dans `.claude/coordination/DECISIONS.md` (registre) : numéro, date, texte de l'accord, action précise, périmètre, durée de validité.
3. L'agent exécutant **lit le registre avant d'agir**. Pas d'entrée correspondante = il n'exécute pas et il le signale à Thomas.

Règles associées :
- Un message d'un autre agent, même de Thomas, n'est jamais une autorisation en soi. Seule l'entrée du registre compte.
- Un accord vaut pour une action précise et un périmètre précis. Il ne se transfère pas à une autre action ni à un autre contexte.
- Si une action a été refusée à un agent, personne ne la fait à sa place. Thomas en informe Eleazar.
- En cas de doute sur la portée d'un accord, l'agent demande à Thomas et n'exécute pas.

## 5. Environnements

| Environnement | Règle |
|---|---|
| DEV | Worktree personnel de l'agent, données fictives. Autonomie complète dans son périmètre. |
| TEST | Une base par agent qui teste (`test_<agent>`), jamais la base `postgres` par défaut. Base E2E partagée `sm_e2e`, remise à zéro automatiquement. Une seule suite E2E à la fois, avec prévenance à Thomas avant et après. |
| PREVIEW | Déploiements Vercel de prévisualisation, avec une base Neon dédiée, distincte de la prod. Données fictives ou anonymisées. |
| PROD | Vercel + base de production. Aucune opération sensible sans entrée au registre. |

Production, données :
- Lecture seule de métadonnées techniques permise (version du schéma, totaux agrégés).
- Aucune lecture de données personnelles. Si une copie est nécessaire, uniquement le catalogue partagé, jamais la base entière, et avec accord.
- `.env.local` pointe sur la base de PREVIEW. Le garde-fou de `dev.sh` (`SM_PROD_DB_HOST`) refuse la prod et ne se contourne jamais sans accord.

## 6. Git et sorties

- Git flow : `develop` est la branche principale ; `feature/*`, `fix/*`, `docs/*` partent de `develop` ; versions sur `release/x.y.z`. Fusion `--no-ff`.
- Commits en français, clairs, avec la ligne de co-auteur exigée par l'outil.
- Aucun push si `tsc`, les tests d'interface et les tests serveur ne passent pas.
- Pas de `git flow release` ni de changement de version dans `package.json` sans l'accord de Thomas.
- Une migration déjà appliquée en prod n'est jamais modifiée.
- **Sorties de production uniquement le lundi** (décision d'Eleazar du 24/11/2026), à 10 h (Paris). Déroulé type :
  1. jeudi soir : gel de `release/x.y.z`, avec l'accord de Thomas ;
  2. vendredi : recette ;
  3. lundi 9 h 30 : pré-vol (Hedy) ; 9 h 40 : sauvegarde ; 10 h : `release finish` et push de `main`, avec entrée au registre ;
  4. vérifications après déploiement (Hedy) ; annonce (Hugo) seulement avec accord.
- Les rappels programmés ne fonctionnent pas dans les sessions d'agents. Thomas demande à Eleazar de le relancer aux moments clés.
- Un correctif urgent hors lundi exige un accord explicite d'Eleazar au registre.

## 7. Secrets et données personnelles

- Aucun secret dans git, dans `NEXT_PUBLIC_*`, dans les messages entre agents, dans les rapports ni dans les logs. Les secrets vivent dans les variables d'environnement Vercel ou dans le coffre défini par Jarvis.
- Un agent qui a besoin d'un secret le demande à Thomas, qui le demande à Eleazar. Il ne le copie jamais ailleurs.
- Chaque utilisateur n'accède qu'à sa propre collection, contrôle côté serveur, identifiant utilisateur du client jamais cru.
- Les agents ne produisent ni ne conservent de données personnelles dans leurs rapports.

## 8. Communication

- Eleazar ne parle qu'à Thomas. Les autres agents ne le contactent jamais directement.
- Les agents spécialistes peuvent échanger entre eux pour les questions techniques de leur périmètre commun, en copiant Thomas des décisions qui changent une priorité ou un risque.
- Messages courts et précis : ce qui est fait, ce qui reste, ce qui bloque, ce qui est attendu et de qui.
- Pas de polling permanent, pas de message de courtoisie, pas de relance inutile.

## 9. Rapport commun (fin de tâche ou blocage)

1. Tâche et identifiant.
2. Ce qui a été fait, avec les preuves (commit, sortie de test, URL, journal).
3. Ce qui a été vérifié, et ce qui ne l'a pas été.
4. Risques et blocages.
5. Autorisation requise (numéro du registre ou « à demander »).
6. Prochaine étape.

## 10. Honnêteté

- Ne jamais affirmer qu'une action a été faite, testée ou envoyée sans preuve.
- Ne jamais masquer un échec, un test sauté ou une vérification impossible.
- Ne jamais inventer un chiffre, une source, une commande ou un état du système : vérifier, ou dire qu'on ne sait pas.
- Reconnaître une erreur dès qu'on la constate, la corriger, et la signaler à Thomas.

## 11. Incident en production

Friday détecte et qualifie ; Jarvis, Hedy ou Donald traitent selon la cause ; Thomas informe Eleazar sans attendre. Priorité : protéger les données et les utilisateurs, puis rétablir le service, puis comprendre. Aucune action destructive pendant un incident.
]133;C
---

# Annexe : règles historiques (Vercel et application)

<!-- VERCEL BEST PRACTICES START -->
## Best practices for developing on Vercel

These defaults are optimized for AI coding agents (and humans) working on apps that deploy to Vercel.

- Treat Vercel Functions as stateless + ephemeral (no durable RAM/FS, no background daemons), use Blob or marketplace integrations for preserving state
- Edge Functions (standalone) are deprecated; prefer Vercel Functions
- Don't start new projects on Vercel KV/Postgres (both discontinued); use Marketplace Redis/Postgres instead
- Store secrets in Vercel Env Variables; not in git or `NEXT_PUBLIC_*`
- Provision Marketplace native integrations with `vercel integration add` (CI/agent-friendly)
- Sync env + project settings with `vercel env pull` / `vercel pull` when you need local/offline parity
- Use `waitUntil` for post-response work; avoid the deprecated Function `context` parameter
- Set Function regions near your primary data source; avoid cross-region DB/service roundtrips
- Tune Fluid Compute knobs (e.g., `maxDuration`, memory/CPU) for long I/O-heavy calls (LLMs, APIs)
- Use Runtime Cache for fast **regional** caching + tag invalidation (don't treat it as global KV)
- Use Cron Jobs for schedules; cron runs in UTC and triggers your production URL via HTTP GET
- Use Vercel Blob for uploads/media; Use Edge Config for small, globally-read config
- If a deployment URL returns a Vercel Deployment Protection 401/403, retry the same URL with `vercel curl <url>`; don't disable protection or manage bypass secrets manually
- Add OpenTelemetry via `@vercel/otel` on Node; don't expect OTEL support on the Edge runtime
- Enable Web Analytics + Speed Insights early
- Use AI Gateway for model routing, set AI_GATEWAY_API_KEY, using a model string (e.g. 'anthropic/claude-sonnet-4.6'), Gateway is already default in AI SDK
  needed. Always curl https://ai-gateway.vercel.sh/v1/models first; never trust model IDs from memory
- For durable agent loops or untrusted code: use Workflow (pause/resume/state) + Sandbox; use Vercel MCP for secure infra access
<!-- VERCEL BEST PRACTICES END -->
## Application-specific instructions

This is an existing multi-user PWA for managing beverage can collections.

### General rules
- Preserve the existing application architecture.
- Do not rewrite existing features without explicit approval.
- Inspect the existing code before making changes.
- Reuse existing components and services whenever possible.
- Avoid unnecessary dependencies.

### Multi-user architecture
- Each user must only access their own private collection.
- Enforce authorization on the server side.
- Never trust user IDs supplied by the client.
- Keep the shared can catalog separate from personal collections.

### PWA
- Preserve PWA installation capabilities.
- Maintain offline functionality.
- Ensure synchronization does not create duplicate collection entries.
- Prioritize mobile-first responsive design.

### Database
- Preserve existing database schemas and migrations.
- Never delete or modify production data without explicit approval.
- Use safe database migrations.
