# Répondre aux clients depuis contact@stackmonsters.fr (#25)

Fiche pas à pas pour Eleazar. Il fait lui-même toutes les manipulations, dans l'ordre : **Resend**, **IONOS**,
**clé SMTP**, **Gmail**, **test**. L'équipe n'a aucun accès à ces comptes. Aucun code de l'application ne change,
et l'application n'envoie rien de nouveau.

But : quand Eleazar répond à un client depuis Gmail, l'e-mail part de `contact@stackmonsters.fr` (et non plus de
son adresse Gmail ni de `contact@mail.stackmonsters.fr`), sans finir dans les spams.

## Avant de commencer
- Relevé DNS public du 28 novembre 2026 (`scripts/verifier_dns_contact.sh`) :
  - en place, à ne pas toucher : MX `@` → `receive-euw1.forge.rmta.net` (priorité 9, réception des e-mails
    clients), TXT `resend._domainkey` (clé DKIM Resend), MX `mail` et tout ce qui concerne `mail.stackmonsters.fr` ;
  - absents : sous-domaine `send` (ni MX ni TXT), `_dmarc`, et aucun SPF sur `@` (aucun TXT du tout sur `@`).
- **Les valeurs affichées par Resend à l'étape 1 font foi.** Le tableau de l'étape 2 reprend celles de
  `mail.stackmonsters.fr`, déjà en service ; si Resend affiche autre chose, recopier ce qu'affiche Resend.
- Durée : environ 30 minutes, plus le temps de propagation DNS (souvent quelques minutes, jusqu'à quelques heures).
- Prévoir une autre adresse e-mail à soi pour le test (une seconde adresse Gmail, Outlook…), pas celle d'un client.

## Étape 1 — Resend : activer l'envoi sur stackmonsters.fr
1. Se connecter à resend.com, menu **Domains**, cliquer sur **stackmonsters.fr** (déjà présent pour la réception).
2. Activer l'envoi (**Sending** / « Enable sending »). La réception continue de fonctionner comme avant.
3. Resend affiche la liste des enregistrements DNS à créer. Garder cette page ouverte : elle sert à l'étape 2.
   Normalement : un **MX** et un **TXT** sur `send`, et le **TXT** `resend._domainkey` (déjà en place, à ne pas
   recréer si Resend le montre déjà comme vérifié).

## Étape 2 — IONOS : ajouter les enregistrements DNS
Dans IONOS : **Domaines & SSL** → `stackmonsters.fr` → **DNS** → **Ajouter un enregistrement**. Dans le champ
« Nom d'hôte », taper seulement le début (`send`, `_dmarc`) : IONOS ajoute `.stackmonsters.fr` tout seul.

Ajouter exactement ces trois enregistrements, un par un :

| Type | Nom d'hôte | Valeur | Priorité | TTL |
|---|---|---|---|---|
| MX | `send` | `feedback-smtp.eu-west-1.amazonses.com` | 10 | par défaut (1 h) |
| TXT | `send` | `v=spf1 include:amazonses.com ~all` | — | par défaut |
| TXT | `_dmarc` | `v=DMARC1; p=none;` | — | par défaut |

Règles :
- **Rien à modifier ni à supprimer.** Ne pas toucher au MX de `@` (réception), ni à `resend._domainkey`, ni à
  `mail`, `send.mail` et `resend._domainkey.mail`.
- **Ne pas créer de SPF sur `@`** : l'envoi utilise `send.stackmonsters.fr`. S'il en existe un un jour, il ne doit
  jamais y en avoir deux (deux SPF sur le même nom = échec SPF pour tous les e-mails).
- Si IONOS propose d'ajouter des guillemets autour du TXT, le laisser faire ; ne pas en taper soi-même.
- `p=none` : DMARC observe sans rien bloquer. Il s'applique aussi à `mail.stackmonsters.fr`, qui reste donc
  inchangé dans les faits.

Ensuite, revenir dans Resend et cliquer sur **Verify DNS records** (ou attendre : Resend vérifie seul).
Le domaine doit passer en **Verified** pour l'envoi. Tant que ce n'est pas le cas, ne pas passer à l'étape 4.

## Étape 3 — Resend : créer la clé SMTP
1. Resend → **API Keys** → **Create API Key**.
2. Nom : `Gmail SMTP`. Permission : **Sending access**. Domaine : **stackmonsters.fr** uniquement.
3. Copier la clé (elle commence par `re_`) : Resend ne l'affiche qu'une fois. Elle sert de mot de passe à
   l'étape 4. Ne la donner à personne, ne pas l'envoyer par e-mail ni à un agent. En cas de perte : la supprimer
   dans Resend et en créer une nouvelle.

## Étape 4 — Gmail : ajouter l'adresse contact@stackmonsters.fr
À faire depuis Gmail **sur ordinateur** (l'application mobile ne propose pas ce réglage).
1. Roue dentée → **Voir tous les paramètres** → onglet **Comptes et importation**.
2. Ligne **Envoyer des e-mails en tant que** → **Ajouter une autre adresse e-mail**.
3. Nom : `StackMonsters` ; adresse : `contact@stackmonsters.fr` ; laisser **Traiter comme un alias** coché →
   **Étape suivante**.
4. Renseigner :
   - Serveur SMTP : `smtp.resend.com`
   - Port : `465`
   - Nom d'utilisateur : `resend`
   - Mot de passe : la clé de l'étape 3
   - Cocher **Connexion sécurisée avec SSL** → **Ajouter un compte**.
5. Gmail envoie un **code de confirmation** à `contact@stackmonsters.fr`. Il arrive dans la boîte Gmail par le
   transfert habituel, avec un sujet commençant par « [Contact] ». Saisir le code (ou cliquer le lien).
   Si rien n'arrive au bout de 10 minutes : le message est visible dans Resend → **Emails** → **Receiving**.
6. Ne pas choisir `contact@stackmonsters.fr` comme adresse par défaut : sinon tous les e-mails personnels
   partiraient aussi de contact@.

## Étape 5 — Test, puis usage au quotidien
1. Écrire un nouvel e-mail dans Gmail. Dans le champ **De**, choisir `StackMonsters <contact@stackmonsters.fr>`.
   L'envoyer à son autre adresse personnelle (pas à un client).
2. Ouvrir l'e-mail reçu → menu **⋮** → **Afficher l'original**. Le tableau du haut doit montrer :
   - **De** : `contact@stackmonsters.fr`
   - **SPF** : `PASS` (avec `send.stackmonsters.fr`)
   - **DKIM** : `PASS` avec le domaine `stackmonsters.fr`
   - **DMARC** : `PASS`

   Dans le texte, la ligne `Authentication-Results` contient `spf=pass`, `dkim=pass` et `dmarc=pass`.
   L'e-mail ne doit pas être dans les spams, et Gmail ne doit pas afficher « via amazonses.com ».
3. Si un des trois n'est pas `PASS` : ne pas répondre aux clients avec cette adresse et transmettre à Thomas
   une capture du tableau (sans la clé, qui n'y figure de toute façon pas).
4. Au quotidien : les e-mails clients arrivent toujours avec « [Contact] » dans le sujet. Pour répondre, cliquer
   **Répondre**, vérifier que **À** est bien l'adresse du client, et choisir `contact@stackmonsters.fr` dans
   **De** à chaque réponse.

## Pièges connus
- **Délai DNS** : un enregistrement ajouté chez IONOS peut mettre de quelques minutes à quelques heures pour être
  visible. Ne rien recréer en double en attendant ; relancer la vérification Resend un peu plus tard.
- **Code de confirmation Gmail** : il passe par Resend puis par le transfert de l'application. Si le transfert est
  en panne, le code reste lisible dans Resend → Emails → Receiving. Le code expire : en redemander un si besoin.
- **Erreur Gmail à l'étape 4** (« authentification impossible ») : clé mal copiée, clé limitée à un autre domaine,
  ou domaine pas encore **Verified** dans Resend.
- **Quotas de l'offre gratuite Resend** (relevé du 28/11/2026 sur resend.com/pricing) : 100 e-mails par jour et
  3 000 par mois, **pour tout le compte**. Ce quota est partagé avec les codes de connexion de l'application, les
  e-mails reçus (chaque e-mail reçu compte) et leurs transferts. Au-delà, Resend refuse les envois de la journée,
  y compris les codes de connexion. Volume réel non vérifié par l'équipe : à regarder dans Resend → Usage.
  L'offre gratuite autorise 3 domaines : activer l'envoi sur `stackmonsters.fr`, déjà présent, n'en ajoute pas.
- Resend conserve une copie des e-mails envoyés dans son tableau de bord (Emails → Sending).

## Vérification par l'équipe
Après les étapes 1 et 2, Thomas ou Hedy lancent `scripts/verifier_dns_contact.sh` (lecture seule, DNS public).
Il doit finir par « DNS prêts ». Si Resend a affiché d'autres valeurs que celles du tableau, les passer au script
(voir l'en-tête du script). Le test de l'étape 5 reste la seule preuve que l'envoi fonctionne.

## Revenir en arrière
Supprimer chez IONOS les trois enregistrements ajoutés, la clé `Gmail SMTP` dans Resend et l'adresse dans Gmail
(Comptes et importation → supprimer). La réception des e-mails clients n'est pas concernée.
