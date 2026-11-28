# Sauvegarde et restauration de la base StackMonsters

Issues #16 (sauvegarde et restauration vérifiées) et #42 (prévenir la perte définitive des collections).
Rédigé par Hedy le 28/11/2026, sans aucun accès à la production : tout ce qui concerne la prod est soit
lu dans le dépôt et dans la liste des noms de variables Vercel, soit supposé d'après la documentation de Neon.

> **Mise à jour du 28/11/2026 (SM-017).** Eleazar a validé l'option C et confirmé que la prod est en offre **Neon Free**.
> La sauvegarde quotidienne chiffrée est **préparée et testée sans la prod** (§ 7). Sa mise en place par Eleazar est
> décrite pas à pas dans [`docs/sauvegarde-mise-en-place.md`](sauvegarde-mise-en-place.md). Tant que cette fiche n'a pas été
> suivie et que la première sauvegarde n'a pas été vérifiée, **aucune sauvegarde de la prod n'existe**.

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
  n'existe aucune autre copie. **Confirmé par Eleazar le 28/11/2026 : la prod est en offre Free.**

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

> Depuis SM-017, ces préalables sont automatisés : rôle `sm_sauvegarde` (SQL exact dans
> `scripts/sauvegarde/neon_role_lecture_seule.sql`), utilisateur `sm-sauvegarde`, chiffrement `age` et envoi quotidien. Suivre
> [`docs/sauvegarde-mise-en-place.md`](sauvegarde-mise-en-place.md). Note : un rôle créé dans la **console** Neon est membre de
> `neon_superuser`. Il faut donc le créer **en SQL**. Le droit `pg_read_all_data` n'est pas garanti chez Neon : le SQL
> retenu accorde `SELECT` sur le schéma `public`, avec les droits par défaut pour les futures tables.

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
offre payante.** **Décision du 28/11/2026 : option C validée par Eleazar**, avec un stockage Backblaze B2 gratuit choisi par
Thomas et une clé de déchiffrement conservée par Eleazar seul (§ 7). Tout cela demande un accès en lecture à la prod (rôle `sm_sauvegarde`), qu'Eleazar seul peut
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

## 7. Sauvegarde quotidienne chiffrée hors Neon (option C, SM-017)

Préparée et testée le 28/11/2026 **sans accès à la production**. La mise en place par Eleazar est décrite dans
[`docs/sauvegarde-mise-en-place.md`](sauvegarde-mise-en-place.md).

### 7.1 Fonctionnement

| Étape | Détail |
|---|---|
| Déclenchement | `sm-sauvegarde.timer` : chaque nuit à 02:00 UTC, plus un délai aléatoire de 0 à 30 min (`RandomizedDelaySec`). `Persistent=true` : une sauvegarde manquée (serveur éteint) part au démarrage suivant |
| Exécution | `sm-sauvegarde.service` (`Type=oneshot`), utilisateur système `sm-sauvegarde`, scripts copiés dans `/opt/sm-sauvegarde` (propriété de root). Unité durcie : `ProtectSystem=strict`, `ProtectHome`, `/srv` inaccessible, aucune capacité, `NoNewPrivileges`, filtre d'appels système. Score `systemd-analyze security` : **1,7 (OK)** |
| Connexion | rôle Neon `sm_sauvegarde` en **lecture seule** : `SELECT` sur le schéma `public` et droits par défaut pour les futures tables (`scripts/sauvegarde/neon_role_lecture_seule.sql`). Hôte direct (sans pooler), `sslmode=verify-full`, `channel_binding=require`. **Refus de sauvegarder** si le rôle a un attribut privilégié ou un droit d'écriture sur une table, ou s'il ne peut pas lire une table |
| Garde-fous Neon Free | refus si la base dépasse **100 Mo** (`SM_TAILLE_BASE_MAX_MO`), alerte (code 70) si une sauvegarde transfère plus de **60 Mo** (`SM_TRANSFERT_ALERTE_MO`), soit 1,8 Go par mois sur les 5 Go du quota. Au-delà du quota, Neon suspend la base |
| Copie | `pg_dump -Fc -Z6` sur un **instantané exporté** (`pg_export_snapshot`). L'empreinte `verifier.sql` (lignes, MD5 du contenu, objets, séquences, intégrité) est prise **dans le même instantané** : la restauration doit la reproduire exactement |
| Vérification | sommaire lisible (`pg_restore --list`), présence des tables `users`, `collection`, `wiki`, `schema_migrations`, version du schéma, volume transféré mesuré localement |
| Chiffrement | `age` avec la **clé publique** d'Eleazar (`/etc/sm-sauvegarde/destinataire.age`). Les fichiers en clair restent dans un dossier 700 et sont effacés (`shred`) dès la fin du chiffrement |
| Envoi | `rclone` vers Backblaze B2 (`b2:<bucket>/stackmonsters/quotidiennes/`). Le manifeste `.sha256` part **en dernier** : il marque la sauvegarde comme complète. Le sha1 (ou la taille) de chaque fichier distant est contrôlé |
| Rétention | **7 quotidiennes et 4 hebdomadaires**, par nombre et non par âge : une série d'échecs ne supprime jamais les dernières bonnes copies. La première sauvegarde de chaque semaine ISO est copiée dans `hebdomadaires/`. La rotation n'a lieu qu'après un envoi vérifié et ne supprime jamais la sauvegarde du jour. Côté B2, une règle de cycle de vie garde 7 jours les versions supprimées |
| Second emplacement | les 2 dernières sauvegardes chiffrées restent aussi dans `/var/lib/sm-sauvegarde/local/` |
| Journal | journald (`journalctl -u sm-sauvegarde.service`) et `/var/lib/sm-sauvegarde/journal.tsv` (date, nom, résultat, code, étape, taille, durée, avertissements) |
| Alerte | Healthchecks.io : ping `/start`, puis succès ou `/<code>`, avec le journal de l'exécution (sans secret). Le check est en mode « dead man's switch » (période 1 jour, tolérance 4 h) : il alerte aussi si le serveur est éteint ou si le timer ne part pas |

Fichiers à destination, par sauvegarde : `stackmonsters-AAAAMMJJTHHMMZ.dump.age`, `….empreinte.tsv.age` (les deux chiffrés) et
`….sha256` (empreintes des fichiers chiffrés, empreinte du dump en clair, versions de Postgres et de `pg_dump`, version du
schéma, volume transféré, instantané commun oui ou non). Le manifeste ne contient aucune donnée personnelle.

Codes de sortie de `sauvegarde.sh` : 0 succès ; 10 configuration, outils ou rôle non sûr ; 11 sauvegarde déjà en cours ;
20 base injoignable ou `pg_dump` trop ancien ; 25 base trop grosse ; 30 dump ou vérification ; 40 chiffrement ; 50 envoi ;
60 rotation ; 70 sauvegarde faite mais seuil de transfert dépassé.

### 7.2 Test de restauration mensuel : pourquoi Eleazar colle sa clé sur le serveur

`sudo /opt/sm-sauvegarde/restaurer.sh --test` télécharge la dernière copie et contrôle les sha256 du manifeste. Il demande
ensuite la clé secrète (saisie masquée) et déchiffre. La clé n'est passée à `age` que par un tube (`/dev/fd`) : elle n'est
écrite ni sur disque ni sur une ligne de commande, et elle est effacée de la mémoire du script aussitôt après. Le script
vérifie le sha256 du contenu déchiffré, restaure dans une **base Postgres temporaire et privée**, puis compare le résultat à
l'empreinte prise au moment de la copie. Cette base n'a pas de port réseau : son socket Unix est dans un dossier 700 de
`sm-sauvegarde`. Le script efface ensuite tout et envoie le ping du check mensuel. Le check Healthchecks attend ce ping au
plus tard 7 jours après le 1er de chaque mois.

Alternatives écartées :
- test sur l'ordinateur d'Eleazar : il faudrait y installer Postgres, `rclone` et les scripts. C'est trop lourd pour un non-technicien ;
- clé secrète stockée sur le serveur : un intrus, ou un agent, pourrait alors relire toutes les copies.

Contrepartie : la clé passe quelques secondes dans la mémoire du serveur, et la base temporaire contient les vraies données
pendant environ une minute. Un intrus déjà root à ce moment-là pourrait les lire.

Le mode `--vers` (incident) restaure dans une base **neuve et vide**. L'adresse de la base est saisie de façon masquée, et
le mot de passe passe par un fichier `pgpass` temporaire, jamais par une ligne de commande. Le script refuse l'hôte ou
l'endpoint de production et toute base non vide, et il exige que l'on tape `RESTAURER`.

**Compatibilité des versions.** Le 28/11/2026, les images officielles Postgres 17.12 et 18.7 posent sur chaque colonne une
option `pg_attver`, que le serveur 18.6 d'Ubuntu refuse. Le test l'a montré : une copie prise sur 17.12 échoue à la
restauration dans la 18.6 alors qu'elle se restaure dans la 17.12 ou la 18.7. Dans ce cas **seulement**, `--test` recrée la
base temporaire et ignore ces options, qui n'ont pas d'effet sur les données. Il l'annonce dans sa sortie, et la
comparaison complète reste exigée. `--vers` ne retire jamais rien. `verifier.sql` calcule désormais ses MD5 avec
`COLLATE "C"`, en UTC et avec un format de date fixe, pour comparer des bases dont le classement ou les réglages diffèrent.

### 7.3 Tests du 28/11/2026, sans la prod (`scripts/sauvegarde/tests/test_bout_en_bout.sh`)

Environnement jetable, supprimé en fin de test :
- **« prod » fictive** : `postgres:17` (17.12), avec la base `neondb` migrée en schéma 22 par les migrations du dépôt et
  remplie de données fictives (50 membres, 250 canettes, 500 fiches ; 12 Mo). Le rôle est créé avec le SQL **exact** de la fiche ;
- **« serveur »** : `ubuntu:26.04` démarré avec systemd, avec les paquets de la fiche (age 1.2.1, rclone 1.60.1,
  postgresql-client-18 et postgresql-18 en 18.6). Installation par `installer.sh`, comme Eleazar la fera ;
- **stockage** : un dossier local derrière un « remote » rclone nommé `b2`, la même syntaxe que Backblaze ;
- **alerte** : un faux Healthchecks local, qui enregistre chaque ping.

**Résultat : 54 contrôles OK, 0 KO.**

| Domaine | Contrôles et résultats |
|---|---|
| Installation | SQL du rôle → `sm_sauvegarde \| f \| f \| 0`. Secrets : 5 fichiers `sm-sauvegarde` en 600, dossier `root:sm-sauvegarde` en 750. Un autre utilisateur ne lit pas les secrets et ne modifie pas les scripts. Le mot de passe n'apparaît dans aucun réglage ni journal |
| Vrai service systemd | timer activé, prochain départ dans la fenêtre 02:00-02:30 UTC. `systemctl start` → `success 0` en 3 s, sous `sm-sauvegarde`. `systemd-analyze security` : 1,7 (OK) |
| 35 jours simulés | 35 sauvegardes sur 35 réussies, entre 2,3 et 4,2 s chacune (médiane 3,1 s). Dump de 1,8 Mo et transfert de 2 Mo pour une base de 12 Mo. Une annonce est ajoutée chaque jour, et une table créée au jour 17 (migration simulée) est bien sauvegardée grâce aux droits par défaut |
| Rotation | il reste exactement les 7 dernières quotidiennes (29/12 au 04/01) et 4 hebdomadaires (14/12, 21/12, 28/12, 04/01 : le premier jour de chacune des 4 dernières semaines ISO, à travers la semaine 53 et le changement d'année), soit 21 + 12 fichiers. 2 copies locales |
| Journal et alertes | 36 lignes SUCCES, 36 pings `/start` et 36 pings de succès (35 jours, plus le vrai service) |
| Confidentialité | 0 fichier en clair, ni sur le serveur ni à destination. Les 22 fichiers `.age` ont un en-tête valide. Aucune trace de « exemple.test » à destination. 11 manifestes sur 11 en instantané commun |
| Restauration (clé de test) | dernière quotidienne : **74 contrôles identiques**, en 25,6 s au total, dont 1 s de restauration (passage en mode compatibilité 17.12 → 18.6). Plus ancienne hebdomadaire : 72 contrôles identiques (avant la migration simulée). Ping mensuel reçu. `--liste` : 11 sauvegardes |
| Restauration vers une base neuve | restaurée en 2 s ; mot de passe absent de la sortie. Refus : base non vide, base de production, confirmation absente (code 36) |
| Échecs de sauvegarde | base injoignable → **code 20** en 7 s, avec alerte `/20` et le journal, rien supprimé. Envoi impossible → **code 50**, alerte `/50`, rien supprimé, aucun fichier en clair laissé. Rôle propriétaire → **code 10** (« n'est pas en lecture seule »). Base trop grosse → **code 25**. Verrou → **code 11**. Seuil de transfert → **code 70**, avec la sauvegarde faite et l'alerte envoyée. Reprise normale ensuite (code 0, toujours 7 quotidiennes) |
| Échecs de restauration | octets altérés → **code 31** (sha256, avant tout déchiffrement). Fichier corrompu avec manifeste recalculé → **code 32** (authentification age). Dump tronqué puis rechiffré → **code 33**. Mauvaise clé, ou clé publique collée à sa place → **code 32**. Après remise des fichiers d'origine, de nouveau 0. 5 échecs signalés sur 5 au ping mensuel. Rien n'est laissé sur le disque |
| Désinstallation | `desinstaller.sh --tout` retire le timer, les scripts, les secrets, les copies et l'utilisateur |

Non testé ici, faute d'accès : Backblaze B2 réel (envoi, sha1 distant, règle de cycle de vie), Healthchecks.io réel (e-mail),
Neon réel (rôle créé dans le SQL Editor, TLS `verify-full`, `pg_export_snapshot`, version et taille réelles).

### 7.4 Risques et points ouverts

| Risque | Niveau | Mesure |
|---|---|---|
| **Quota de transfert Neon Free (5 Go/mois, application comprise)** : un dépassement suspend la prod | élevé si la base grossit | refus au-delà de 100 Mo, alerte au-delà de 60 Mo transférés. À contrôler dans l'onglet Usage après une semaine. Si besoin : une sauvegarde tous les 2 jours, ou l'offre Launch |
| Quota de 10 Go chez B2 | faible | au plus 11 copies, plus environ 7 versions supprimées gardées 7 jours, soit environ 18 dumps. Avec 100 Mo par dump au maximum : environ 1,8 Go |
| **Perte de la clé age** | critique | les copies deviennent illisibles pour toujours. La fiche demande deux copies (gestionnaire de mots de passe et copie hors ligne). Le test mensuel prouve chaque mois que la clé est disponible |
| Versions de `pg_dump` et de Postgres | moyen | `pg_dump` 18 lit les serveurs jusqu'à 18. Refus (code 20) si le serveur est plus récent, avertissement si une version mineure est en retard. Le mode compatibilité `pg_attver` sert au test mensuel. Tenir le serveur à jour (`apt upgrade`) |
| **Agents dans le groupe `docker`** (équivalent root) | moyen | les droits 600 protègent d'une lecture accidentelle, pas d'un contournement volontaire. Les copies restent illisibles sans la clé d'Eleazar. Pour fermer le risque : Docker sans root, ou agents sous un autre utilisateur (décision d'Eleazar) |
| Intrus root sur le serveur | moyen | il pourrait supprimer les copies B2 (la clé a le droit de suppression), mais B2 les garde 7 jours (règle de cycle de vie). Il pourrait aussi déposer une fausse copie, puisque le chiffrement age n'authentifie pas l'émetteur. Durcissement possible : *Object Lock* sur le bucket |
| Healthchecks « free for hobby use » | faible | il suffit de garder un usage modeste (2 checks) ; sinon passer à une offre payante ou changer d'outil |
| RGPD | à traiter | un compte supprimé reste jusqu'à 35 jours dans les copies (§ 6.1). À mentionner dans la politique de confidentialité |
| rclone 1.60.1 (paquet Ubuntu, 2022) | faible | le module B2 est stable. À surveiller s'il produit une erreur d'API |

À vérifier après la mise en place réelle, par Hedy, sur le feu vert de Thomas :
1. le journal de la première sauvegarde : version de Postgres, taille, volume transféré, `instantane_commun=oui` (sinon,
   `pg_export_snapshot` n'est pas disponible chez Neon) ;
2. le test `--test` d'Eleazar : SUCCÈS, et le mode compatibilité indiqué ou non ;
3. l'onglet Usage de Neon (transfert) au bout de 7 jours, puis à la fin du mois ;
4. chez B2 : présence des fichiers, rotation au 8e jour, première hebdomadaire, règle de cycle de vie active ;
5. Healthchecks : un vrai e-mail d'alerte (par exemple en suspendant le timer un jour, avec accord) ;
6. une comparaison `verifier.sql` prod contre restauration, en lecture seule, si Eleazar l'autorise.
