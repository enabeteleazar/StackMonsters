# Sauvegarde et restauration de la base StackMonsters

Issues #16 (sauvegarde et restauration vérifiées) et #42 (prévenir la perte définitive des collections).
Rédigé par Hedy le 28/11/2026, sans aucun accès à la production : tout ce qui concerne la prod est soit
lu dans le dépôt et dans la liste des noms de variables Vercel, soit supposé d'après la documentation de Neon.

> **Règle.** Toute opération sur la production (lecture des données, `pg_dump`, création d'un rôle, réglage
> Neon, restauration, changement de `DATABASE_URL`, déploiement) attend l'autorisation explicite d'Eleazar.
> Ce document ne contient aucun secret et ne doit jamais en contenir.

## 1. Ce qu'il faut sauvegarder

| Élément | Où | Couvert par une sauvegarde de la base ? |
|---|---|---|
| Comptes, collections privées, catalogue (Wiki), échanges, messages, signalements, annonces | Postgres (Neon) | Oui |
| **Photos** (fiches du Wiki et photos personnelles) | Postgres, en *data URL* dans `wiki.photo`, `collection.photo` et `canettes.photo` (300 000 caractères au plus, voir `PHOTO_RE` dans `api/index.py`) | Oui : aucune photo n'est stockée ailleurs |
| Vercel Blob | Non utilisé : aucune variable `BLOB_*` dans le projet, aucun appel dans le code | Sans objet |
| Code, migrations | Git (GitHub) | Oui, par Git |
| Variables d'environnement Vercel (secrets) | Vercel | Non : à reconstituer depuis les consoles (Neon, Resend, VAPID) ; voir § 6 |

Une sauvegarde logique de la base (`pg_dump`) suffit donc à reconstruire **toutes** les données des membres.

## 2. État des lieux au 28/11/2026

### Vérifié

- **Aucune sauvegarde gérée par le projet.** Le dépôt ne contient ni script `pg_dump`, ni tâche planifiée.
  `vercel.json` ne déclare aucun cron et `.github/workflows/tests.yml` ne fait que les tests. Ce workflow ne tourne
  d'ailleurs plus depuis le 08/11, à cause du blocage de facturation GitHub.
- **Aucune copie hors fournisseur.** Ce serveur n'a ni fichier `.dump`, ni timer, ni crontab de sauvegarde.
- `sauvegarde_migration_14` n'est pas une sauvegarde. C'est une copie ponctuelle de quelques colonnes, prise avant
  la migration 14 et stockée **dans la même base**.
- Variables Vercel (noms seulement, lus avec `vercel env ls`, aucune valeur lue) :
  - Production : `DATABASE_URL` (posée à la main, c'est elle que le code lit) et les variables `NEON_PROD_*` de
    l'intégration Neon ;
  - Preview : les variables `DATABASE_*` de l'intégration Neon (base `stackmonsters-preview-db`) et
    `SM_MIGRATION_AUTO` ;
  - aucune variable `BLOB_*`.
- Le schéma du dépôt est en version **22**. La restauration a été testée sur des données fictives (§ 4).

### Supposé, d'après la documentation de Neon (consultée le 28/11/2026, non vérifié sur le compte)

| Offre Neon | Historique (instant restore / PITR) | Snapshots | Prix indicatifs |
|---|---|---|---|
| Free (base de preview, offre de la prod inconnue) | 6 h au plus, limité à 1 Go d'historique | 1 snapshot manuel, pas de planification | 0 € |
| Launch | 1 jour par défaut, 7 jours au plus | 100 manuels et planification quotidienne, hebdomadaire ou mensuelle, conservation de 35 jours au plus | stockage 0,35 $/Go-mois, historique 0,20 $/Go-mois, snapshots 0,09 $/Go-mois, plus le calcul consommé |
| Scale | 1 jour par défaut, 30 jours au plus | idem Launch | idem Launch |

Sources : neon.com/pricing, neon.com/docs/introduction/restore-window, neon.com/docs/guides/backup-restore.

- L'historique Neon permet de revenir à un instant passé. Mais il reste **chez le même fournisseur, dans le même
  projet** : il ne protège ni d'une suppression du projet, ni d'un problème de compte, ni d'une erreur remarquée
  après la fin de la fenêtre.
- Si la prod est en offre Free, une suppression accidentelle n'est rattrapable que pendant **6 heures**, et il
  n'existe aucune autre copie.

### À vérifier par Eleazar (Hedy n'a pas accès aux consoles)

Console Neon, projet de production (« neon-alizarin-ribbon ») :
1. **Offre** du projet (Free, Launch, Scale).
2. Settings → Postgres (ou Storage) : valeur de la **fenêtre d'historique** (*history retention* / *restore window*).
3. Page Backup & restore : snapshots existants et **planification** éventuelle (fréquence, rétention).
4. **Version de Postgres**. `pg_dump` doit être d'une version majeure supérieure ou égale ; ce serveur a la 18.6.
5. Taille de la base et de l'historique (Monitoring ou Usage), pour chiffrer les coûts.
6. Région, à comparer à la région des fonctions Vercel.
7. Rôles existants, pour savoir si un rôle **en lecture seule** dédié aux sauvegardes existe déjà.
8. Projet de preview : branches restantes et offre Free confirmée.

Console Vercel, projet StackMonsters :
9. Settings → Environment Variables → Production → `DATABASE_URL` : l'hôte (`ep-…`) doit être celui du projet Neon
   de production, et jamais celui de `stackmonsters-preview-db`.
10. Onglet Storage : aucune autre ressource reliée (Blob, autre base).
11. `API_TOKEN` est encore présente en Production alors que le README la déclare inutile. La supprimer réduit les
    secrets en circulation ; c'est une modification de prod, donc soumise à son accord.

## 3. Outils du dépôt

- `scripts/test_restauration.sh` : test de restauration complet dans des conteneurs Docker **jetables**
  (`sm-restau-source-*`, `sm-restau-cible-*`, étiquette `sm.usage=test-restauration`). Ils sont liés à `127.0.0.1`,
  ont des mots de passe aléatoires et sont supprimés en fin de script, même en cas d'échec. Le script ne touche ni
  `stackmonsters-test-pg`, ni les bases des agents, ni `.env.local`. Les commandes Python tournent sous `env -i`,
  sans aucune variable héritée.
- `scripts/restauration/donnees_fictives.sql` : jeu de données fictif qui remplit toutes les tables (adresses
  `@exemple.test`, photos générées).
- `scripts/restauration/verifier.sql` : empreinte en lecture seule d'une base. Elle contient la version du schéma,
  le nombre de lignes et une empreinte MD5 du contenu de chaque table, les objets (index, clés étrangères,
  extensions, fonction de recherche), les séquences et 13 contrôles d’intégrité qui doivent tous valoir 0. Elle
  n'affiche aucune donnée personnelle.

```bash
# Test sur données fictives (aucune base existante contactée) :
scripts/test_restauration.sh
SM_NB_MEMBRES=1000 SM_NB_FICHES=10000 scripts/test_restauration.sh       # volume plus grand

# Contrôle d'une sauvegarde existante, par rapport à l'empreinte prise sur la source :
scripts/test_restauration.sh --dump stackmonsters-AAAAMMJJ.dump --attendu empreinte-source.tsv
```

Prérequis : Docker, l'image `postgres:18` (ou `SM_PG_IMAGE`) et un Python qui a les dépendances de l'API
(`.venv` du dépôt, ou `SM_PYTHON`). Code de sortie 0 seulement si tout concorde.

## 4. Résultat du test du 28/11/2026 (données fictives, postgres:18.7)

Une source jetable a été migrée de 1 à 22 avec `scripts/migrer_schema.py`, puis remplie. Elle a été sauvegardée
avec `pg_dump -Fc`, contrôlée par sha256 après copie, puis restaurée avec `pg_restore --exit-on-error` dans un
**second conteneur**.

| Essai | Base source | Sauvegarde | Sauvegarde (s) | Restauration (s) | Contrôles (s) | API | Total (s) |
|---|---|---|---|---|---|---|---|
| 200 membres, 3 000 fiches | 36 Mo | 13 Mo | 1,6 | 3,2 | 0,8 | OK | 28 |
| 1 000 membres, 10 000 fiches | 193 Mo | 85 Mo | 9,5 | 10,1 | 5,7 | OK | 76 |

Lignes de l'essai de référence (200 membres), identiques entre la source et la restauration :

| Table | Lignes | Table | Lignes |
|---|---|---|---|
| users | 200 | echanges | 1 920 |
| collection | 6 000 | messages | 2 916 |
| wiki | 3 000 | signalements_membres | 363 |
| wiki_codes | 300 | recherches | 1 920 |
| wiki_exclus | 50 | sessions | 201 |
| wiki_moderations | 60 | abonnements_push | 50 |
| wiki_signalements | 100 | annonces | 5 |
| canettes | 30 | accueil | 1 |
| codes | 20 | connexions_uniques | 100 |
| limites_ip | 50 | schema_migrations | 22 |
| sauvegarde_migration_14 | 0 (vide sur une base neuve) | | |

- **72 contrôles identiques** entre la source et la base restaurée : lignes, contenu MD5 de chaque table, objets,
  séquences. **Écarts : 0.**
- Schéma restauré en **version 22**, avec 22 migrations enregistrées. Les extensions `pg_trgm` et `unaccent`, la
  fonction `sm_texte` et ses index de recherche sont restaurés, et la recherche fonctionne.
- Intégrité référentielle : les 13 contrôles valent 0. Ils couvrent membres ↔ collections ↔ catalogue,
  recherches, échanges ↔ messages ↔ signalements, sessions, abonnements, rattachements du Wiki et séquences.
- **L'API démarre sur la base restaurée** (`uvicorn api.index:app`). `GET /api/health` répond 200
  (`status: ok`, version 0.7.0). `GET /api/cans` renvoie les 30 canettes du membre 1, comme dans la source.
  Sans jeton, la réponse est 401.
- La détection des erreurs a été vérifiée :
  - une sauvegarde **tronquée** passe la lecture du sommaire (`pg_restore -l`) mais fait **échouer** la
    restauration. Seule une restauration complète prouve qu'une sauvegarde est exploitable ;
  - une empreinte attendue modifiée (`collection` 5 999 au lieu de 6 000) est signalée en écart (ÉCHEC).

Limite : ce test valide la **procédure** et le schéma, pas les sauvegardes de production, qui n'existent pas et
n'ont pas été lues. Les durées sont celles d'une machine locale. Une restauration réelle vers Neon dépend aussi du
réseau et des étapes manuelles (§ 5.3).

## 5. Procédure pour la production (le jour où Eleazar l'autorise)

### 5.1 Préalables (à faire par Eleazar ou avec son accord)

1. Créer dans Neon un rôle **en lecture seule** dédié, par exemple `sm_sauvegarde`, avec `pg_read_all_data` sur la
   base. Les sauvegardes ne passent jamais par le propriétaire de la base.
2. Utiliser l'hôte **direct** (sans `-pooler`). `pg_dump` passe mal par le pooler en mode transaction.
3. Enregistrer la connexion dans `~/.pg_service.conf` (service `stackmonsters-prod-lecture`) et le mot de passe
   dans `~/.pgpass` (droits 600), hors du dépôt. La commande ne contient ainsi aucun secret.
   **Attention : sur ce serveur, les agents tournent sous le même utilisateur qu'Eleazar.** Ces fichiers doivent
   appartenir à un utilisateur système dédié (par exemple `sm-sauvegarde`) que les agents ne peuvent pas lire.
4. Préparer le chiffrement des copies (par exemple `age`, avec une clé publique sur le serveur et la clé privée
   **ailleurs**, chez Eleazar).

### 5.2 Sauvegarde manuelle vérifiée

```bash
J=$(date -u +%Y%m%d-%H%M)
pg_dump "service=stackmonsters-prod-lecture" -Fc -Z 6 -f "stackmonsters-$J.dump"
psql "service=stackmonsters-prod-lecture" -X -q -f scripts/restauration/verifier.sql > "empreinte-$J.tsv"
sha256sum "stackmonsters-$J.dump" > "stackmonsters-$J.dump.sha256"
scripts/test_restauration.sh --dump "stackmonsters-$J.dump" --attendu "empreinte-$J.tsv"
age -r "<clé publique>" -o "stackmonsters-$J.dump.age" "stackmonsters-$J.dump" && shred -u "stackmonsters-$J.dump"
```

- L'empreinte est prise juste après la sauvegarde. Si des membres sont actifs, les tables qui changent sans cesse
  (`sessions`, `codes`, `limites_ip`, `connexions_uniques`) peuvent différer légèrement. Il faut alors examiner
  `ecarts.diff` table par table ; un écart sur `collection`, `users` ou `wiki` doit être expliqué. Pour une
  empreinte exacte, faire la sauvegarde en mode maintenance (`scripts/maintenance.sh`, avec accord).
- Le test `--dump` restaure des **données personnelles réelles** dans un conteneur local. Il faut une autorisation
  explicite ; le conteneur est supprimé en fin de test.
- La copie chiffrée part ensuite hors de Neon et hors de Vercel (§ 6.2).

### 5.3 Restauration réelle en cas d'incident

1. **Arrêter les écritures** : page de maintenance (`scripts/maintenance.sh`, accord d'Eleazar). Noter l'heure de
   l'incident et ne rien supprimer.
2. **Choisir la source** :
   - incident récent, dans la fenêtre d'historique Neon : *instant restore* (ou une branche créée à l'instant qui
     précède l'incident) depuis la console Neon. Neon garde l'état courant dans une branche de secours ;
   - hors fenêtre, ou projet perdu : la dernière copie chiffrée. Il faut la déchiffrer, vérifier son sha256, puis
     la contrôler avec `scripts/test_restauration.sh --dump …` avant de l'utiliser.
3. **Restaurer dans une base neuve**, jamais par-dessus la base abîmée (une nouvelle branche ou un nouveau projet
   Neon) :
   `pg_restore --no-owner --no-acl --exit-on-error -d "<base neuve>" stackmonsters-….dump`.
4. **Vérifier** : `psql "<base neuve>" -f scripts/restauration/verifier.sql`. La version du schéma doit être celle
   du code déployé, et toutes les clés `integrite.*` doivent valoir 0.
5. **Basculer** : remplacer `DATABASE_URL` de Production dans Vercel, puis redéployer.
6. **Contrôler** : connexion, une collection connue, recherche, échanges. Remettre ensuite `STATUS_APP=PRODUCTION`.
7. **Documenter** : heure de l'incident, point de reprise retenu, données perdues entre ce point et l'incident.

Chaque étape de 5.3 est une opération de production : une seule autorisation d'Eleazar peut couvrir la
procédure entière, mais elle est nécessaire.

## 6. Recommandations (#42)

### 6.1 Objectifs proposés

| Indicateur | Cible proposée | Moyen |
|---|---|---|
| **RPO** (données perdues au pire) | 24 h, et quelques minutes pendant la fenêtre d'historique Neon | sauvegarde quotidienne hors fournisseur, plus l'historique Neon |
| **RTO** (temps pour revenir) | 4 h | procédure 5.3. La restauration technique prend moins d'une minute au volume actuel ; le reste est humain (diagnostic, accord, bascule Vercel) |
| Rétention | 7 quotidiennes + 4 hebdomadaires (environ 35 jours) | rotation automatique |
| Test de restauration | mensuel, et après chaque migration | `scripts/test_restauration.sh --dump …` |

RGPD : un compte supprimé reste dans les sauvegardes jusqu'à la fin de la rétention. Il faut le mentionner dans la
politique de confidentialité (durée de 35 jours) et ne jamais restaurer une sauvegarde sans réappliquer les
suppressions de compte demandées depuis.

### 6.2 Options et coûts estimés (à confirmer avec la taille réelle de la base)

| Option | Ce qu'elle apporte | Coût estimé |
|---|---|---|
| A. Fenêtre d'historique Neon au maximum de l'offre | rattrapage fin d'une erreur récente, sans copie hors fournisseur | Free : 0 € (6 h). Launch : environ 0,20 $/Go-mois d'historique, soit **moins de 1 $/mois** pour une base de moins de 1 Go, plus le passage en offre payante (calcul facturé à l'usage) |
| B. Snapshots planifiés Neon (quotidiens, 35 jours) | restauration en un clic, mais toujours chez Neon | offre payante requise ; 0,09 $/Go-mois, incrémental : **moins de 1 $/mois** au volume actuel |
| C. **Copie quotidienne `pg_dump` chiffrée, hors fournisseur** (indispensable) | protège d'une perte du projet ou du compte Neon | 0 € sur ce serveur (timer systemd, utilisateur dédié), plus un second emplacement : stockage objet (Backblaze B2, Cloudflare R2, Scaleway, etc.), **0 à 1 €/mois** pour quelques Go, prix à vérifier au moment du choix |
| D. Même copie par GitHub Actions planifié | pas de dépendance à ce serveur | 0 € dans le quota gratuit, mais **bloqué** tant que la facturation GitHub n'est pas réglée, et le secret de prod serait stocké chez GitHub |

**Proposition de Hedy : C dès l'accord d'Eleazar (coût à peu près nul), puis A et B si la prod est ou passe en
offre payante.** Tout cela demande un accès en lecture à la prod (rôle `sm_sauvegarde`), qu'Eleazar seul peut
autoriser et créer. Une restauration de test mensuelle permet ensuite de présenter les sauvegardes comme vérifiées.

### 6.3 Protections applicatives manquantes (pour Donald ; rien n'est codé ici)

Constat fait dans `api/index.py` au 28/11/2026 : toutes les suppressions sont **définitives et immédiates**.

| Action | Endpoint | Protection actuelle | Manque |
|---|---|---|---|
| Suppression de son compte | `DELETE /api/auth/compte` | saisie de l'adresse ; refus si un signalement non traité vise le compte ; compte propriétaire protégé | effacement immédiat en cascade (collection, photos, recherches, échanges, messages) ; pas de délai de grâce (par exemple 30 jours, compte désactivé puis purgé) ; pas d'export proposé avant |
| Vider sa collection | `DELETE /api/cans` | confirmation « vider » | aucune annulation possible ; pas de corbeille |
| Retirer une canette | `DELETE /api/cans/{ean}` | aucune côté serveur | pas d'annulation (« Annuler » pendant quelques secondes, ou corbeille) |
| Suppression d'un compte par le propriétaire | `DELETE /api/admin/comptes/{id}` | saisie de l'adresse | même cascade définitive ; pas de trace |
| Suppression d'une fiche du Wiki | `DELETE /api/wiki/{ean}` | refusée si la fiche est dans une collection | les recherches liées partent en cascade |

Pistes, par ordre d'intérêt :
1. **Suppression douce de la collection** : colonne `supprimee` (date) sur `collection`, filtrée par les lectures,
   avec une corbeille restaurable pendant 30 jours puis une purge planifiée. Cela couvre le retrait unitaire et le
   vidage. C'est une migration additive, compatible avec l'ancien code.
2. **Délai de grâce sur la suppression de compte** : compte désactivé (`supprime_le`), purge définitive au bout de
   30 jours. Annulable par une reconnexion ou par le propriétaire.
3. **Journal des opérations destructives** (table `journal_suppressions` : qui, quoi, quand, nombre de lignes),
   sans le contenu ou avec un minimum de contenu, pour savoir quoi restaurer et à partir de quand.
4. **Export par le membre** (JSON ou CSV de sa collection, photos comprises), proposé avant toute suppression.
   L'ancienne « Sauvegarde JSON » a été retirée de l'appli ; `scripts/migrer.py` sait encore la réimporter.
5. Garde-fou de synchronisation PWA : un client resté hors ligne longtemps ne doit jamais pouvoir écraser ou vider
   une collection plus récente. Aujourd'hui, les suppressions partent directement à l'API, sans file hors ligne ;
   c'est à vérifier à chaque évolution de `public/sw.js`.

Ces protections limitent les pertes dues aux membres ou au propriétaire. Elles ne remplacent pas les sauvegardes,
qui couvrent les pannes, les erreurs de migration et les pertes chez le fournisseur.
