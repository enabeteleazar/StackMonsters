# Mise en place de la sauvegarde quotidienne : fiche pour Eleazar

Tâche SM-017 (issues #16 et #42), option C validée le 28/11/2026. Rédigée par Hedy le 28/11/2026.

**Ce que vous mettez en place.** Chaque nuit, le serveur copie la base de production en **lecture seule**, chiffre
la copie avec **votre** clé, puis l'envoie chez Backblaze B2, hors de Neon. Il garde 7 copies quotidiennes et
4 hebdomadaires. Si une nuit se passe sans sauvegarde réussie, vous recevez un e-mail de Healthchecks.io. C'est le
cas aussi quand le serveur est éteint. Une fois par mois, vous lancez un test de restauration avec votre clé.

**Coût : 0 €.** Aucune carte bancaire n'est demandée (conditions vérifiées le 28/11/2026, § « Limites »).
**Durée : environ 1 h**, la première fois.

> **Trois règles, pendant toute la fiche :**
> 1. **Ne collez jamais un secret** (mot de passe, clé Backblaze, clé secrète `AGE-SECRET-KEY-…`) dans une
>    conversation avec Claude ou avec un agent, ni dans un message à Thomas. Rangez-les dans votre gestionnaire de mots de passe.
> 2. Faites les étapes sur le serveur dans **votre propre terminal**, pas dans une session Claude.
> 3. En cas de doute ou de message inattendu, **arrêtez-vous** et transmettez le message à Thomas (sans secret).

Préparez une note dans votre gestionnaire de mots de passe, appelée par exemple « StackMonsters — sauvegarde ».
Vous y rangerez, au fil des étapes, les valeurs marquées 🔒 (secrètes) et 📝 (non secrètes, à recopier plus loin).

---

## Étape 1 — Neon : trois relevés (5 min, aucune modification)

Console Neon → projet de **production** :

1. **Settings → General** (ou la fiche de la branche `main`) : relevez la **version de Postgres** (16, 17 ou 18). 📝
2. **Monitoring** (ou **Usage**) : relevez la **taille de la base** (*Storage*) et le **transfert du mois en cours**
   (*Network transfer* ou *Data transfer*). 📝

> **Pourquoi ?** L'offre gratuite de Neon limite le transfert sortant à **5 Go par mois**, application comprise. Au-delà,
> Neon **suspend la base jusqu'au mois suivant**, et le site est alors coupé. Chaque sauvegarde transfère à peu près la
> taille des données. **Si la base dépasse 100 Mo, ou si le transfert du mois dépasse déjà 2 Go, arrêtez-vous ici et
> prévenez Thomas.** Le script refuse d'ailleurs de sauvegarder une base de plus de 100 Mo. Il envoie une alerte dès qu'une
> sauvegarde transfère plus de 60 Mo, soit environ 1,8 Go par mois.

## Étape 2 — Neon : créer le rôle en lecture seule (10 min)

1. **Générez un mot de passe** de 32 caractères, composé seulement de lettres et de chiffres : utilisez le générateur de votre
   gestionnaire de mots de passe, sans symboles. 🔒 *mot de passe du rôle*
2. Console Neon → projet de production → **SQL Editor**. En haut, vérifiez la branche **`main`** (production), la base
   **`neondb`** et le rôle **propriétaire** (celui proposé par défaut, en général `neondb_owner`).
3. Ouvrez le fichier `scripts/sauvegarde/neon_role_lecture_seule.sql` du dépôt. Copiez **tout** son contenu
   dans l'éditeur. Remplacez `MOT_DE_PASSE_A_REMPLACER` par votre mot de passe, **sans toucher aux apostrophes**.
   Si votre base ne s'appelle pas `neondb`, remplacez aussi `neondb` dans la ligne `GRANT CONNECT`.
4. Cliquez sur **Run**. La dernière ligne de résultat doit être : `sm_sauvegarde | f | f | 0`.
   (Le rôle n'est pas administrateur, ne peut pas créer de rôles, et ne peut modifier aucune table.)

Ce que fait ce SQL, en clair :

| Instruction | Effet |
|---|---|
| `CREATE ROLE sm_sauvegarde … NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS … CONNECTION LIMIT 3` | crée le compte de connexion, sans aucun pouvoir d'administration, 3 connexions au plus. Créé en SQL, il n'est **pas** membre de `neon_superuser`, contrairement aux rôles créés depuis la console |
| `ALTER ROLE … SET default_transaction_read_only = on` | ses sessions sont en lecture seule par défaut (double sécurité) |
| `GRANT CONNECT ON DATABASE neondb`, `GRANT USAGE ON SCHEMA public` | il peut se connecter et voir le schéma |
| `GRANT SELECT ON ALL TABLES / ALL SEQUENCES IN SCHEMA public` | il peut **lire** les tables et les compteurs existants, et rien d'autre |
| `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES / SEQUENCES` | il pourra aussi lire les tables que les **futures migrations** créeront (d'où l'importance d'utiliser le rôle propriétaire à l'étape 2.2) |

5. **Relevez l'hôte direct** : Neon → **Dashboard → Connect**. Choisissez la branche `main`, la base `neondb` et le rôle
   `sm_sauvegarde`, puis **désactivez « Connection pooling »**. Recopiez l'hôte, du type `ep-xxxx-xxxx.eu-central-1.aws.neon.tech`.
   Il ne doit **pas** contenir `-pooler`. 📝 *hôte Neon*

## Étape 3 — Backblaze B2 : compte, bucket privé, clé limitée (15 min)

1. Allez sur **backblaze.com → B2 Cloud Storage → Get Started Free** (« No credit card required »). À l'inscription,
   choisissez la région **EU Central**, pour que les copies restent en Europe. Validez votre e-mail.
2. **Activez la double authentification** du compte : *My Settings → Security*, c'est recommandé.
3. **Buckets → Create a Bucket** :
   - *Bucket Unique Name* : par exemple `stackmonsters-sauvegardes-` suivi de 6 chiffres au hasard (le nom doit être
     unique chez Backblaze). 📝 *nom du bucket*
   - *Files in Bucket are* : **Private**
   - *Default Encryption* : **Enable**
   - *Object Lock* : **Disable**
4. Sur ce bucket, **Lifecycle Settings** → **Keep prior versions for this number of days : 7** → Update.
   Une copie supprimée par la rotation, par erreur ou par un intrus reste ainsi récupérable pendant 7 jours.
5. **Application Keys → Add a New Application Key** :
   - *Name of Key* : `sm-sauvegarde-serveur`
   - *Allow access to Bucket(s)* : **votre bucket seulement**
   - *Type of Access* : **Read and Write**
   - *Allow List All Bucket Names* : **non coché** ; *File name prefix* et *Duration* : **vides**
   - **Create New Key**. Backblaze affiche alors **une seule fois** le `keyID` et l'`applicationKey` : copiez-les tout de suite.
     🔒 *keyID* et 🔒 *applicationKey*

## Étape 4 — Votre clé de chiffrement `age`, sur VOTRE ordinateur (10 min)

La sauvegarde est chiffrée avec une clé **publique** : le serveur peut chiffrer, mais il ne peut pas relire. Seule votre clé
**secrète** permet de relire les copies. Ni le serveur, ni les agents, ni un intrus ne la possèdent.

1. Installez `age` sur votre ordinateur (pas sur le serveur) :
   - Windows : `winget install --id FiloSottile.age` (dans PowerShell) ;
   - macOS : `brew install age` ;
   - Linux : `sudo apt install age` ;
   - sinon, téléchargez l'outil sur la page officielle github.com/FiloSottile/age/releases.
2. Dans un terminal : `age-keygen -o stackmonsters-sauvegarde.key`
   La commande affiche `Public key: age1…` : c'est la clé **publique**. 📝 *clé publique* (elle n'est pas secrète).
3. Ouvrez le fichier `stackmonsters-sauvegarde.key`. Copiez **tout** son contenu, en particulier la ligne
   `AGE-SECRET-KEY-1…`, dans votre gestionnaire de mots de passe. 🔒 *clé secrète age*
4. Faites une **seconde copie hors ligne** : imprimez-la, ou mettez-la sur une clé USB rangée en lieu sûr. Supprimez ensuite le
   fichier de l'ordinateur, ou rangez-le dans un dossier chiffré.

> ⚠️ **Sans cette clé secrète, les sauvegardes sont illisibles, pour toujours.** Personne, ni Backblaze ni l'équipe,
> ne peut la retrouver. Ne la mettez **jamais** sur le serveur, sauf en la collant au moment du test mensuel (étape 8).

## Étape 5 — Healthchecks.io : l'alerte par e-mail (10 min)

1. Créez un compte sur **healthchecks.io** avec votre adresse e-mail (offre *Hobbyist*, gratuite). Dans **Integrations**,
   vérifiez qu'un canal **Email** vers votre adresse existe. Sinon, ajoutez-le (*Add Integration → Email*). Si l'e-mail
   n'est pas proposé gratuitement, arrêtez-vous et prévenez Thomas.
2. **Add Check**, nommé `StackMonsters — sauvegarde quotidienne` :
   *Schedule* → **Simple**, *Period* **1 day**, *Grace Time* **4 hours** → Save. Copiez l'URL de ping
   (`https://hc-ping.com/…`). 🔒 *URL quotidienne*. Elle n'est pas très sensible, mais quiconque la connaît pourrait
   masquer une panne.
3. **Add Check**, nommé `StackMonsters — test de restauration mensuel` :
   *Schedule* → **Cron**, expression `0 9 1 * *`, fuseau **UTC**, *Grace Time* **7 days** → Save. Copiez son URL.
   🔒 *URL mensuelle*. Vous serez prévenu si le test du mois n'a pas été fait dans la première semaine.

Vous recevrez un e-mail si : la sauvegarde échoue (le message contient le journal, sans aucun secret), le serveur est éteint
ou ne lance pas la sauvegarde, le transfert approche du quota Neon, ou le test mensuel est oublié ou en échec.

## Étape 6 — Sur le serveur, avec sudo (15 min)

Dans **votre** terminal sur le serveur :

1. Placez-vous sur la version validée par Thomas, en remplaçant `<commit>` par le code qu'il vous donne :
   ```bash
   cd /srv/Projects/StackMonsters-hedy
   git status --short            # doit n'afficher AUCUNE ligne (aucune modification locale)
   git log -1 --format=%h        # doit afficher exactement <commit>
   ```
   Si l'une des deux vérifications ne correspond pas, arrêtez-vous et prévenez Thomas. Le script tourne en root : il doit
   être exactement celui qui a été relu.
2. Installez les outils (paquets Ubuntu officiels) :
   ```bash
   sudo apt update
   sudo apt install age rclone postgresql-client-18 postgresql-18 curl
   ```
   `postgresql-18` est déjà installé sur ce serveur ; il sert seulement au test de restauration mensuel, dans une base temporaire.
3. Lancez l'installation :
   ```bash
   sudo bash scripts/sauvegarde/installer.sh
   ```
   Le script pose 10 questions. Les réponses marquées « saisie masquée » ne s'affichent pas : c'est normal.

   | Question | Réponse |
   |---|---|
   | Hôte Neon de la production | 📝 *hôte Neon* (étape 2.5, sans `-pooler`) |
   | Nom de la base | Entrée (`neondb`) |
   | Rôle en lecture seule | Entrée (`sm_sauvegarde`) |
   | Mot de passe de ce rôle | 🔒 *mot de passe du rôle* |
   | Backblaze : keyID | 🔒 *keyID* |
   | Backblaze : applicationKey | 🔒 *applicationKey* |
   | Backblaze : nom du bucket | 📝 *nom du bucket* |
   | Votre clé PUBLIQUE age | 📝 *clé publique* (`age1…`, **pas** la clé secrète) |
   | URL de ping « sauvegarde quotidienne » | 🔒 *URL quotidienne* |
   | URL de ping « test mensuel » | 🔒 *URL mensuelle* |

   Résultat attendu : une série de lignes `[OK]`, dont `connexion : sm_sauvegarde / Postgres … / … MB`,
   `accès au stockage b2:…`, `Healthchecks joignable` et `prochaine sauvegarde : …`, puis **« Installation terminée. »**

   Ce que le script a fait :
   - il a créé l'utilisateur système `sm-sauvegarde`, sans mot de passe et sans shell ;
   - il a copié les scripts dans `/opt/sm-sauvegarde`, où les agents ne peuvent pas les modifier ;
   - il a rangé les secrets dans `/etc/sm-sauvegarde`, lisibles par `sm-sauvegarde` seul (droits 600) ;
   - il a activé le timer : chaque nuit entre **02:00 et 02:30 UTC** (03:00 à 03:30 à Paris en hiver, 04:00 à 04:30 en été).
     Si le serveur était éteint à cette heure-là, la sauvegarde part au démarrage suivant.

## Étape 7 — Première sauvegarde (5 min)

```bash
sudo systemctl start sm-sauvegarde.service          # attend la fin : de quelques secondes à quelques minutes
systemctl status sm-sauvegarde.service --no-pager   # attendu : « status=0/SUCCESS »
sudo tail -1 /var/lib/sm-sauvegarde/journal.tsv     # attendu : … SUCCES 0 terminé …
sudo journalctl -u sm-sauvegarde.service -n 20 --no-pager
```

Vérifiez ensuite :
- **Healthchecks** : le check quotidien est vert (*up*) ;
- **Backblaze** → *Browse Files* → votre bucket : un dossier `stackmonsters/quotidiennes/` (et `hebdomadaires/`) avec trois
  fichiers `stackmonsters-AAAAMMJJTHHMMZ.dump.age`, `.empreinte.tsv.age` et `.sha256`.

## Étape 8 — Premier test de restauration, avec votre clé (5 min)

```bash
sudo /opt/sm-sauvegarde/restaurer.sh --test
```

Collez votre 🔒 *clé secrète age* (la ligne `AGE-SECRET-KEY-1…`) quand le script la demande, puis appuyez sur Entrée.
Rien ne s'affiche pendant la saisie, c'est normal. Résultat attendu : `Base restaurée identique à la source : … contrôles`,
puis **`RÉSULTAT : SUCCÈS`**. Une ligne « mode compatibilité » peut s'afficher : c'est prévu (une version de Postgres un peu
plus ancienne sur le serveur). Signalez-la simplement à Thomas.

Le script télécharge la dernière copie et vérifie son empreinte. Il la déchiffre en mémoire, la restaure dans une base
**temporaire et privée** (sans port réseau, dans un dossier que seul `sm-sauvegarde` peut lire), puis la compare à la
production telle qu'elle était au moment de la copie. Ensuite, **il efface tout** : la base temporaire, la copie
déchiffrée, et votre clé, qui n'a été gardée qu'en mémoire.
**À refaire la première semaine de chaque mois** (Healthchecks vous le rappelle).

## Étape 9 — Prévenir Thomas (aucun secret)

Envoyez à Thomas :
1. la date et l'heure de l'installation, et la ligne `[OK] <commit> installée` ;
2. les relevés de l'étape 1 : version de Postgres, taille de la base, transfert du mois ;
3. la région Backblaze et le nom du bucket ;
4. la sortie complète de l'installateur (étape 6.3) : elle ne contient aucun secret ;
5. la sortie des quatre commandes de l'étape 7 ;
6. la ligne `RÉSULTAT : …` du test de l'étape 8, et la ligne `Base restaurée identique…` qui la précède.

**Ne transmettez jamais** : le mot de passe du rôle, le keyID ni l'applicationKey, la clé secrète age, les URL de ping.

Thomas me confiera ensuite la vérification : je relirai les journaux et je contrôlerai la taille et le transfert réels.

---

## À savoir

- **Le test de restauration mensuel** se fait avec `sudo /opt/sm-sauvegarde/restaurer.sh --test`. Pour tester une copie
  hebdomadaire : `--test --hebdo`. Pour voir la liste des copies : `sudo /opt/sm-sauvegarde/restaurer.sh --liste`.
- **En cas d'incident** (données perdues) : ne faites rien dans Neon et prévenez Thomas. La procédure se trouve dans
  `docs/sauvegarde-restauration.md`, § 5.3. Elle peut utiliser `restaurer.sh --vers` : la copie est restaurée dans une base
  **neuve et vide**, jamais par-dessus la production.
- **Mettre à jour les scripts** après une correction validée : `sudo bash scripts/sauvegarde/installer.sh --mettre-a-jour`,
  qui garde les réglages.
- **Réserve de sécurité, à trancher avec Thomas.** Les agents tournent sous votre utilisateur. Or celui-ci est membre du groupe
  `docker`, ce qui équivaut, techniquement, aux droits root. Les droits 600 empêchent toute lecture accidentelle des secrets,
  mais pas un contournement volontaire par Docker. Les **sauvegardes** restent illisibles dans tous les cas, puisque votre
  clé secrète n'est pas sur le serveur. Exposés : le mot de passe **en lecture seule** et la clé Backblaze.

## Problèmes fréquents

| Message | Que faire |
|---|---|
| `Outils absents : …` | refaire l'étape 6.2 |
| `l'hôte contient « -pooler »` | reprendre l'hôte à l'étape 2.5 avec « Connection pooling » désactivé |
| `clé publique age invalide` | coller la ligne `age1…`, pas la clé secrète |
| `[À CORRIGER] connexion à la base impossible` | vérifier l'hôte et le mot de passe ; recommencer : `sudo bash scripts/sauvegarde/desinstaller.sh` puis l'installateur |
| `[À CORRIGER] accès au stockage impossible` | vérifier le keyID, l'applicationKey et le nom du bucket (même méthode) |
| e-mail Healthchecks « DOWN » | `sudo journalctl -u sm-sauvegarde.service -n 50 --no-pager`, puis transmettre la sortie à Thomas |
| `ÉCHEC … base de … Mo, au-dessus du seuil` | rien n'a été transféré ; prévenir Thomas (quota Neon) |
| `RÉSULTAT : ÉCHEC (code 32)` au test | mauvaise clé, ou clé publique collée à la place de la clé secrète |

## Tout annuler

Dans cet ordre. Chaque étape est indépendante.

1. **Serveur** : `sudo bash scripts/sauvegarde/desinstaller.sh`. Le script arrête le timer et retire les scripts. Il efface
   aussi les secrets avec `shred`. Ajoutez `--tout` pour supprimer également les copies locales chiffrées, le journal et
   l'utilisateur `sm-sauvegarde`.
2. **Neon** : dans le SQL Editor, exécutez le bloc « ANNULATION », à la fin de `scripts/sauvegarde/neon_role_lecture_seule.sql`.
   Il retire les droits, puis exécute `DROP ROLE sm_sauvegarde`.
3. **Backblaze** : *Application Keys* → supprimez `sm-sauvegarde-serveur`. Si vous ne voulez plus des copies, videz puis
   supprimez le bucket.
4. **Healthchecks** : supprimez les deux checks, ou le compte.
5. **Clé age** : gardez-la tant qu'il reste des copies chiffrées (Backblaze, ou copies locales). Détruisez-la ensuite.

**En cas de fuite supposée d'un secret** : supprimez d'abord la clé Backblaze (étape 3 ci-dessus) et changez le mot de passe
du rôle Neon (`ALTER ROLE sm_sauvegarde PASSWORD '…';`). Lancez ensuite le désinstalleur, puis l'installateur, avec les
nouvelles valeurs. Prévenez Thomas.

## Limites vérifiées le 28/11/2026 (sites officiels)

| Service | Offre gratuite constatée |
|---|---|
| Backblaze B2 | 10 Go toujours gratuits ; page d'inscription : « No credit card required » ; téléchargement gratuit jusqu'à 3 fois le volume stocké ; appels API des classes A, B et C gratuits |
| Healthchecks.io | offre Hobbyist à 0 $/mois, 20 checks, 100 entrées de journal par check ; présentée comme « free for hobby use » |
| Neon Free (pour mémoire) | 1 Go par projet, 100 CU-heures par projet et par mois, 5 Go de transfert par mois, historique de 6 h ; au-delà, la base est suspendue jusqu'au mois suivant |
