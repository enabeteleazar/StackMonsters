"""Schéma de la base : migrations versionnées (sorties d'api/index.py en 0.7.3, lot 6 étape 1, sans changement).

Le dossier api/_sm/ commence par « _ » : Vercel n'en fait pas une fonction. index.py réimporte ces noms
(ix.MIGRATIONS, ix.CHAMPS, ix.FICHES_MANQUANTES restent valables pour les scripts et les tests).
"""

CHAMPS = """ean TEXT NOT NULL, nom TEXT NOT NULL DEFAULT '', edition TEXT NOT NULL DEFAULT '',
    volume TEXT NOT NULL DEFAULT '', etat TEXT NOT NULL DEFAULT '', nb INTEGER NOT NULL DEFAULT 1,
    notes TEXT NOT NULL DEFAULT '', photo TEXT, ajout TEXT NOT NULL, maj TEXT NOT NULL"""

# Migrations versionnées, appliquées uniquement par scripts/migrer_schema.py : à ajouter à la fin, sans jamais
# modifier une version déjà déployée. Chacune tourne une seule fois, dans la transaction du script.

# Le Wiki est le seul endroit où une canette existe : chaque ligne de collection pointe vers une fiche.
# Crée la fiche des lignes qui n'en ont pas (code inchangé, nom/édition/volume de la ligne la plus
# ancienne qui a un nom) ; une fiche possédée n'est plus « retirée ». Les photos ne sont pas copiées :
# elles avaient été envoyées comme privées. Aucune ligne de collection n'est modifiée.
FICHES_MANQUANTES = """
DELETE FROM wiki_exclus x WHERE EXISTS (SELECT 1 FROM collection c WHERE c.ean = x.ean);
INSERT INTO wiki (ean, nom, volume, source, cree, maj)
    SELECT DISTINCT ON (c.ean) c.ean, c.nom, c.volume, 'migration', c.ajout, c.maj FROM collection c
    WHERE NOT EXISTS (SELECT 1 FROM wiki w WHERE w.ean = c.ean)
      AND NOT EXISTS (SELECT 1 FROM wiki_codes k WHERE k.ean = c.ean)
    ORDER BY c.ean, (c.nom = ''), c.ajout
ON CONFLICT (ean) DO NOTHING;
"""

MIGRATIONS: list[tuple[int, str]] = [
    (1, f"""
CREATE TABLE IF NOT EXISTS canettes (ean TEXT PRIMARY KEY, nom TEXT NOT NULL DEFAULT '',
    edition TEXT NOT NULL DEFAULT '', volume TEXT NOT NULL DEFAULT '', etat TEXT NOT NULL DEFAULT '',
    nb INTEGER NOT NULL DEFAULT 1, notes TEXT NOT NULL DEFAULT '', photo TEXT,
    ajout TEXT NOT NULL, maj TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (id BIGSERIAL PRIMARY KEY, email TEXT NOT NULL UNIQUE, cree BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS codes (id BIGSERIAL PRIMARY KEY, email TEXT NOT NULL, hash TEXT NOT NULL,
    expire BIGINT NOT NULL, essais INTEGER NOT NULL DEFAULT 0, cree BIGINT NOT NULL);
CREATE INDEX IF NOT EXISTS codes_email ON codes (email);
CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expire BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS connexions_uniques (ip_hash TEXT PRIMARY KEY, premiere_connexion BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS limites_ip (cle TEXT PRIMARY KEY, debut BIGINT NOT NULL, n INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS collection (user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    {CHAMPS}, PRIMARY KEY (user_id, ean));
CREATE TABLE IF NOT EXISTS wiki (ean TEXT PRIMARY KEY, nom TEXT NOT NULL DEFAULT '',
    edition TEXT NOT NULL DEFAULT '', volume TEXT NOT NULL DEFAULT '',
    gamme TEXT NOT NULL DEFAULT '',
    categorie TEXT NOT NULL DEFAULT '', flavor TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '', region TEXT NOT NULL DEFAULT '',
    pays TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '',
    photo TEXT, cree TEXT NOT NULL, maj TEXT NOT NULL);
ALTER TABLE wiki ADD COLUMN IF NOT EXISTS edition TEXT NOT NULL DEFAULT '';
ALTER TABLE wiki ADD COLUMN IF NOT EXISTS gamme TEXT NOT NULL DEFAULT '';
ALTER TABLE wiki ADD COLUMN IF NOT EXISTS categorie TEXT NOT NULL DEFAULT '';
ALTER TABLE wiki ADD COLUMN IF NOT EXISTS flavor TEXT NOT NULL DEFAULT '';
ALTER TABLE wiki ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT '';
ALTER TABLE wiki ADD COLUMN IF NOT EXISTS region TEXT NOT NULL DEFAULT '';
"""),
    # Codes-barres retirés du Wiki : une fiche supprimée ou renommée ne doit pas être recréée.
    (2, "CREATE TABLE IF NOT EXISTS wiki_exclus (ean TEXT PRIMARY KEY, exclu TEXT NOT NULL);"),
    (3, """UPDATE wiki SET categorie = gamme, gamme = '' WHERE categorie = '' AND gamme <> '';
INSERT INTO wiki (ean, nom, edition, volume, cree, maj)
    SELECT DISTINCT ON (ean) ean, nom, edition, volume, ajout, maj FROM collection
    WHERE NOT EXISTS (SELECT 1 FROM wiki) AND ean NOT LIKE 'LOCAL-%'
    ORDER BY ean, (nom = ''), maj;
"""),
    # Numéro déjà utilisé par une migration retirée avant livraison (couleur) : certaines bases de développement
    # l'ont enregistré. Il reste réservé et ne fait rien ; un numéro ne doit jamais être réattribué.
    (4, "SELECT 1;"),
    # Date de passage au statut « Nouveauté » (affiché « Active » après 30 jours).
    (5, "ALTER TABLE wiki ADD COLUMN IF NOT EXISTS nouveaute_depuis BIGINT;"),
    # Codes-barres supplémentaires d'une fiche (autre pays, autre format) : scanner l'un d'eux retrouve la fiche.
    (6, """CREATE TABLE IF NOT EXISTS wiki_codes (ean TEXT PRIMARY KEY,
        fiche TEXT NOT NULL REFERENCES wiki(ean) ON UPDATE CASCADE ON DELETE CASCADE, ajout TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS wiki_codes_fiche ON wiki_codes (fiche);"""),
    # Plus aucune canette hors du Wiki (LOCAL-, fiches retirées) : voir FICHES_MANQUANTES. Le texte est
    # recopié ici pour que la migration ne change jamais, même si la constante évolue.
    (7, """
DELETE FROM wiki_exclus x WHERE EXISTS (SELECT 1 FROM collection c WHERE c.ean = x.ean);
INSERT INTO wiki (ean, nom, edition, volume, cree, maj)
    SELECT DISTINCT ON (c.ean) c.ean, c.nom, c.edition, c.volume, c.ajout, c.maj FROM collection c
    WHERE NOT EXISTS (SELECT 1 FROM wiki w WHERE w.ean = c.ean)
      AND NOT EXISTS (SELECT 1 FROM wiki_codes k WHERE k.ean = c.ean)
    ORDER BY c.ean, (c.nom = ''), c.ajout
ON CONFLICT (ean) DO NOTHING;
"""),
    # Code remplacé (code interne → vrai code, correction) : « vers » mène à la fiche qui le porte désormais.
    # Vide pour une fiche supprimée par le propriétaire.
    (8, "ALTER TABLE wiki_exclus ADD COLUMN IF NOT EXISTS vers TEXT;"),
    # Provenance anonyme d'une fiche (comment elle a été créée, dernière correction du propriétaire) et
    # signalements d'erreurs envoyés par les comptes, sans lien avec eux.
    (9, """
ALTER TABLE wiki ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT '';
ALTER TABLE wiki ADD COLUMN IF NOT EXISTS corrigee TEXT;
CREATE TABLE IF NOT EXISTS wiki_signalements (id BIGSERIAL PRIMARY KEY,
    fiche TEXT NOT NULL REFERENCES wiki(ean) ON UPDATE CASCADE ON DELETE CASCADE,
    motif TEXT NOT NULL, cree TEXT NOT NULL, traite TEXT);
CREATE INDEX IF NOT EXISTS wiki_signalements_fiche ON wiki_signalements (fiche);
"""),
    # Recherche dans le catalogue : texte sans accents ni majuscules (sm_texte, IMMUTABLE pour pouvoir
    # l'indexer) et index trigramme sur nom, saveur, pays, gamme et code-barres. Voir DOC_RECHERCHE.
    (10, """
CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA public;
CREATE EXTENSION IF NOT EXISTS unaccent SCHEMA public;
-- Noms complets (public.…) : PostgreSQL 17+ restreint le search_path pendant la création d'un index.
CREATE OR REPLACE FUNCTION public.sm_texte(t text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$ SELECT pg_catalog.lower(public.unaccent('public.unaccent'::regdictionary, coalesce(t, ''))) $$;
CREATE INDEX IF NOT EXISTS wiki_recherche ON wiki USING gin (
    sm_texte(nom || ' ' || flavor || ' ' || region || ' ' || COALESCE(NULLIF(categorie, ''), gamme) || ' ' || ean)
    gin_trgm_ops);
CREATE INDEX IF NOT EXISTS wiki_recherche_nom ON wiki USING gin (sm_texte(nom) gin_trgm_ops);
"""),
    # Modération des fiches créées par les membres (« à vérifier » jusqu'à la décision du propriétaire) et
    # historique des décisions. Les fiches existantes sont considérées comme acceptées. Pas d'auteur gardé.
    (11, """
ALTER TABLE wiki ADD COLUMN IF NOT EXISTS moderation TEXT NOT NULL DEFAULT 'acceptee'
    CHECK (moderation IN ('en_attente', 'acceptee', 'refusee'));
CREATE TABLE IF NOT EXISTS wiki_moderations (id BIGSERIAL PRIMARY KEY,
    fiche TEXT NOT NULL REFERENCES wiki(ean) ON UPDATE CASCADE ON DELETE CASCADE,
    decision TEXT NOT NULL CHECK (decision IN ('acceptee', 'refusee')), motif TEXT NOT NULL DEFAULT '',
    cree TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS wiki_moderations_fiche ON wiki_moderations (fiche);
CREATE INDEX IF NOT EXISTS wiki_moderation_en_attente ON wiki (moderation) WHERE moderation <> 'acceptee';
"""),
    # Sessions : date de connexion (plafond de 90 jours), date d'émission du jeton (rotation) et date de
    # remplacement (délai de grâce). Les sessions existantes gardent leur échéance : elles sont datées de
    # leur connexion supposée (échéance - 30 jours), personne n'est déconnecté.
    (12, """
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS cree BIGINT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS emis BIGINT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS remplacee BIGINT;
UPDATE sessions SET cree = expire - 2592000 WHERE cree IS NULL;
UPDATE sessions SET emis = cree WHERE emis IS NULL;
ALTER TABLE sessions ALTER COLUMN cree SET NOT NULL;
ALTER TABLE sessions ALTER COLUMN emis SET NOT NULL;
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
"""),
    # Compatibilité avec la version précédente de l'API, qui crée ses sessions sans « cree » ni « emis » :
    # sans valeur par défaut, sa connexion échouait (NOT NULL) dès que la base passait en version 12.
    (13, """
ALTER TABLE sessions ALTER COLUMN cree SET DEFAULT (EXTRACT(EPOCH FROM now())::BIGINT);
ALTER TABLE sessions ALTER COLUMN emis SET DEFAULT (EXTRACT(EPOCH FROM now())::BIGINT);
"""),
    # Fiches normalisées (issue #5). Rien n'est perdu : les valeurs d'avant sont copiées dans
    # sauvegarde_migration_14 ; une saveur trop longue ne part dans la description que si celle-ci est vide ;
    # un volume illisible reste tel quel (signalé « à reprendre » au propriétaire).
    (14, r"""
CREATE TABLE IF NOT EXISTS sauvegarde_migration_14 AS
    SELECT 'wiki' AS source, NULL::bigint AS user_id, ean, volume, flavor, description, status FROM wiki
    UNION ALL SELECT 'collection', user_id, ean, volume, '', '', '' FROM collection;
ALTER TABLE wiki ADD COLUMN IF NOT EXISTS variante TEXT NOT NULL DEFAULT '';
UPDATE wiki SET volume = substring(volume FROM '^\s*(\d{2,4})') || ' ml'
    WHERE volume ~* '^\s*\d{2,4}\s*(ml)?\s*$' AND volume !~ '^\d{2,4} ml$'
      AND substring(volume FROM '^\s*(\d{2,4})')::int BETWEEN 50 AND 3000;
UPDATE collection SET volume = substring(volume FROM '^\s*(\d{2,4})') || ' ml'
    WHERE volume ~* '^\s*\d{2,4}\s*(ml)?\s*$' AND volume !~ '^\d{2,4} ml$'
      AND substring(volume FROM '^\s*(\d{2,4})')::int BETWEEN 50 AND 3000;
UPDATE wiki SET status = 'Stop' WHERE status = 'Discontinued';
UPDATE wiki SET description = flavor, flavor = '' WHERE length(flavor) > 60 AND description = '';
UPDATE wiki SET variante = CASE
        WHEN nom ~* '\mshots?\M' THEN 'Shot'
        WHEN nom ~* '\mzero\M' THEN 'Zero Sugar'
        WHEN nom ~* '\m(vr46|rossi|lando|norris|mclaren)\M' OR nom ~* '\s[x×]\s' THEN 'Collaboration'
        ELSE '' END
    WHERE variante = '';
DROP INDEX IF EXISTS wiki_recherche;
CREATE INDEX wiki_recherche ON wiki USING gin (
    sm_texte(nom || ' ' || flavor || ' ' || region || ' ' || COALESCE(NULLIF(categorie, ''), gamme) || ' ' || variante
             || ' ' || ean) gin_trgm_ops);
"""),
    # Variante : « Limited » / « Édition limitée » → Édition limitée, sinon Standard, pour les fiches nommées dont
    # la variante est encore vide (mêmes règles que varianteDuNom dans src/categories.ts). Une variante déjà
    # remplie ne change pas ; seules des valeurs vides sont complétées.
    (15, r"""
UPDATE wiki SET variante = CASE WHEN sm_texte(nom) ~ '\m(limited|limitee)\M' THEN 'Édition limitée' ELSE 'Standard' END
    WHERE variante = '' AND btrim(nom) <> '';
"""),
    # Échanges, étape 1 (doubles et recherchées) : un membre propose ses doubles d'une canette (collection.echange,
    # compté seulement s'il en a au moins 2) et note les canettes qu'il cherche (recherches). Les fiches n'en
    # montrent que des compteurs, jamais qui. Tout part avec le compte (ON DELETE CASCADE) ; une recherche suit la
    # fiche si son code-barres change (ON UPDATE CASCADE) et disparaît avec elle.
    # Depuis, collection.echange n'est plus lue : le partage se règle pour tout le compte (users.partage_doubles,
    # migration 17). La colonne reste (migration déjà appliquée, schéma conservé).
    (16, """
ALTER TABLE collection ADD COLUMN IF NOT EXISTS echange BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS collection_echange ON collection (ean) WHERE echange;
CREATE TABLE IF NOT EXISTS recherches (
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    fiche TEXT NOT NULL REFERENCES wiki(ean) ON UPDATE CASCADE ON DELETE CASCADE,
    ajout TEXT NOT NULL,
    PRIMARY KEY (user_id, fiche));
CREATE INDEX IF NOT EXISTS recherches_fiche ON recherches (fiche);
"""),
    # Réglage du compte : partager ou non ses doublons (seul réglage, activé par défaut). Activé, toute canette en
    # 2 exemplaires ou plus compte comme double ; désactivé, aucun double du compte n'est compté.
    (17, """
ALTER TABLE users ADD COLUMN IF NOT EXISTS partage_doubles BOOLEAN NOT NULL DEFAULT true;
"""),
    # Échanges, étape 2 : mise en relation. Une ligne par trio (fiche, chercheur, possesseur), créée quand l'appli
    # repère que l'un cherche une canette que l'autre a en double (statut « signalee » : notifié au chercheur).
    # Le chercheur demande l'échange (« demandee » : notifié au possesseur), qui l'accepte (« acceptee » : la
    # messagerie s'ouvre) ; l'un ou l'autre peut annuler (« annulee », rien n'est dit à l'autre). Les membres ne
    # voient jamais l'adresse de l'autre. vu_* : dernier message lu par chacun. Tout part avec le compte.
    (18, """
CREATE TABLE IF NOT EXISTS echanges (
    id BIGSERIAL PRIMARY KEY,
    fiche TEXT NOT NULL REFERENCES wiki(ean) ON UPDATE CASCADE ON DELETE CASCADE,
    chercheur BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    possesseur BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    statut TEXT NOT NULL DEFAULT 'signalee' CHECK (statut IN ('signalee', 'demandee', 'acceptee', 'annulee')),
    cree TEXT NOT NULL,
    maj TEXT NOT NULL,
    vu_chercheur BIGINT NOT NULL DEFAULT 0,
    vu_possesseur BIGINT NOT NULL DEFAULT 0,
    UNIQUE (fiche, chercheur, possesseur),
    CHECK (chercheur <> possesseur));
CREATE INDEX IF NOT EXISTS echanges_chercheur ON echanges (chercheur);
CREATE INDEX IF NOT EXISTS echanges_possesseur ON echanges (possesseur);
CREATE TABLE IF NOT EXISTS messages (
    id BIGSERIAL PRIMARY KEY,
    echange BIGINT NOT NULL REFERENCES echanges(id) ON DELETE CASCADE,
    auteur BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    texte TEXT NOT NULL,
    cree TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS messages_echange ON messages (echange, id);
"""),
    # Échanges, étape 3 : fin d'une conversation. « Valider l'échange » : quand les deux ont validé (valide_*),
    # -1 chez le possesseur, +1 chez le chercheur, statut « terminee ». « Signaler » : la conversation se ferme
    # (« fermee ») et ces deux membres ne sont plus mis en relation ; le propriétaire du service examine le
    # signalement (motif, conversation) puis le marque traité.
    (19, """
ALTER TABLE echanges ADD COLUMN IF NOT EXISTS valide_chercheur BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE echanges ADD COLUMN IF NOT EXISTS valide_possesseur BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE echanges DROP CONSTRAINT IF EXISTS echanges_statut_check;
ALTER TABLE echanges ADD CONSTRAINT echanges_statut_check
    CHECK (statut IN ('signalee', 'demandee', 'acceptee', 'annulee', 'terminee', 'fermee'));
CREATE TABLE IF NOT EXISTS signalements_membres (
    id BIGSERIAL PRIMARY KEY,
    echange BIGINT NOT NULL REFERENCES echanges(id) ON DELETE CASCADE,
    auteur BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    signale BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    motif TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    cree TEXT NOT NULL,
    traite TEXT,
    UNIQUE (echange, auteur));
CREATE INDEX IF NOT EXISTS signalements_membres_paire ON signalements_membres (auteur, signale);
"""),
    # Administration : compte bloqué par le propriétaire (date du blocage ; plus de connexion possible), messages
    # du propriétaire à tous les membres (popup à l'ouverture, une seule fois par compte, et notification
    # système), et abonnements aux notifications (un par appareil, effacés avec le compte).
    (20, """
ALTER TABLE users ADD COLUMN IF NOT EXISTS bloque TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS annonce_vue BIGINT NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS annonces (
    id BIGSERIAL PRIMARY KEY,
    texte TEXT NOT NULL,
    cree BIGINT NOT NULL,
    notifies INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS abonnements_push (
    endpoint TEXT PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    cree TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS abonnements_push_user ON abonnements_push (user_id);
"""),
    # Titre facultatif d'un message à tous (popup, notification système, onglet Notifications).
    (21, "ALTER TABLE annonces ADD COLUMN IF NOT EXISTS titre TEXT NOT NULL DEFAULT '';"),
    # Message d'accueil des nouveaux comptes (#34) : un seul texte, modifiable par le propriétaire, désactivé tant
    # qu'il n'a pas été enregistré actif. accueil_vu vaut true par défaut : les comptes existants ne le voient pas
    # (aucune mise à jour de leurs lignes) ; seuls les comptes créés ensuite sont inscrits à false.
    # Retour arrière : DROP TABLE accueil; ALTER TABLE users DROP COLUMN accueil_vu;
    # DELETE FROM schema_migrations WHERE version = 22; (sinon la version reste notée comme appliquée)
    (22, """
CREATE TABLE IF NOT EXISTS accueil (
    id BOOLEAN PRIMARY KEY DEFAULT true CHECK (id),
    titre TEXT NOT NULL DEFAULT '',
    texte TEXT NOT NULL DEFAULT '',
    actif BOOLEAN NOT NULL DEFAULT false,
    maj TEXT);
ALTER TABLE users ADD COLUMN IF NOT EXISTS accueil_vu BOOLEAN NOT NULL DEFAULT true;
"""),
    # Suppression du compte par le membre (#3, SM-019) : délai de grâce de 30 jours. suppression_prevue_le est la
    # date de l'effacement définitif ; NULL (toutes les lignes existantes) : compte actif. Additive, sans réécriture
    # des lignes ; l'API précédente l'ignore. Retour arrière (les demandes en cours seraient perdues, les comptes
    # redeviendraient actifs) : DROP INDEX users_suppression_prevue; ALTER TABLE users DROP COLUMN suppression_prevue_le;
    # DELETE FROM schema_migrations WHERE version = 23; (sinon la version reste notée comme appliquée)
    (23, """
ALTER TABLE users ADD COLUMN IF NOT EXISTS suppression_prevue_le TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS users_suppression_prevue ON users (suppression_prevue_le)
    WHERE suppression_prevue_le IS NOT NULL;
"""),
    # Performances (0.7.3, P-API-01 et P-API-09) : les doubles d'une fiche (nb >= 2) cherchés par code, et les
    # signalements visant un compte (l'index existant commence par « auteur »). Additive : index seulement, aucune
    # ligne réécrite ; l'API précédente l'ignore. CREATE INDEX (sans CONCURRENTLY, la migration est dans une
    # transaction) bloque les écritures sur ces deux tables le temps de la construction : moins d'une seconde aux
    # volumes actuels. Retour arrière : DROP INDEX IF EXISTS collection_ean_doubles;
    # DROP INDEX IF EXISTS signalements_membres_signale;
    # DELETE FROM schema_migrations WHERE version = 24; (sinon la version reste notée comme appliquée)
    (24, """
CREATE INDEX IF NOT EXISTS collection_ean_doubles ON collection (ean) WHERE nb >= 2;
CREATE INDEX IF NOT EXISTS signalements_membres_signale ON signalements_membres (signale);
"""),
    # BUG-02 (#46, K-02) : une adresse bloquée reste bloquée après l'effacement de son compte (purge après le délai
    # de grâce, ou suppression par le propriétaire). Seule une empreinte HMAC de l'adresse est gardée (secret serveur
    # SM_SECRET_ADRESSES), jamais l'adresse en clair. Additive : table neuve, vide ; l'API précédente l'ignore.
    # Retour arrière (les adresses bloquées dont le compte a été effacé pourraient se réinscrire) :
    # DROP TABLE IF EXISTS adresses_bloquees; DELETE FROM schema_migrations WHERE version = 25;
    (25, """
CREATE TABLE IF NOT EXISTS adresses_bloquees (
    empreinte TEXT PRIMARY KEY,
    depuis TIMESTAMPTZ NOT NULL);
"""),
    # Fusion de fiches du Wiki (SM-037, api/_sm/fusion.py) : journal des fusions, avec l'instantané qui permet de les
    # annuler (fiche absorbée complète, lignes de collection d'avant, échanges et recherches retirés…). Pas de clé
    # étrangère vers wiki : la fiche gardée peut changer de code ou disparaître ensuite, le journal reste. Additive :
    # table neuve, vide ; l'API précédente l'ignore. Retour arrière (les fusions déjà faites restent faites, mais ne
    # peuvent plus être annulées : les instantanés sont perdus) :
    # DROP TABLE IF EXISTS wiki_fusions; DELETE FROM schema_migrations WHERE version = 26;
    (26, """
CREATE TABLE IF NOT EXISTS wiki_fusions (
    id BIGSERIAL PRIMARY KEY,
    gardee TEXT NOT NULL,
    absorbee TEXT NOT NULL,
    resume JSONB NOT NULL,
    instantane JSONB NOT NULL,
    cree TEXT NOT NULL,
    annulee TEXT);
CREATE INDEX IF NOT EXISTS wiki_fusions_absorbee ON wiki_fusions (absorbee) WHERE annulee IS NULL;
"""),
    # Communauté : publication explicite des photos personnelles et pseudonyme public. Désactivé par défaut.
    (27, """
ALTER TABLE users ADD COLUMN IF NOT EXISTS partage_photos BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS nom_public TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS collection_communaute ON collection (ajout DESC)
    WHERE photo IS NOT NULL;
"""),
    # Communauté : partage activé par défaut pour tous les comptes, existants et futurs.
    # Les membres gardent la possibilité de le désactiver à tout moment dans Réglages.
    (28, """
ALTER TABLE users ALTER COLUMN partage_photos SET DEFAULT true;
UPDATE users SET partage_photos = true;
UPDATE users SET nom_public = 'Collectionneur ' || id::text WHERE btrim(nom_public) = '';
"""),
    # Communauté : J'aime sur les photos partagées.
    (29, """
CREATE TABLE IF NOT EXISTS communaute_likes (
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    auteur_id BIGINT NOT NULL,
    ean TEXT NOT NULL,
    cree TEXT NOT NULL,
    PRIMARY KEY (user_id, auteur_id, ean)
);
CREATE INDEX IF NOT EXISTS communaute_likes_publication ON communaute_likes (auteur_id, ean);
"""),
    # Pays où le membre a ajouté physiquement sa canette, distinct du pays/région de la fiche Wiki.
    (30, """
ALTER TABLE collection ADD COLUMN IF NOT EXISTS pays_ajout TEXT NOT NULL DEFAULT '';
"""),
    # Communauté : partage automatique et permanent de toutes les photos publiées.
    (31, """
ALTER TABLE users ALTER COLUMN partage_photos SET DEFAULT true;
UPDATE users SET partage_photos = true;
"""),
    # Notifications sociales : historique persistant et état lu/non lu par destinataire.
    (32, """
CREATE TABLE IF NOT EXISTS notifications_communaute (
    id BIGSERIAL PRIMARY KEY,
    destinataire_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    acteur_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    acteur_pseudo TEXT NOT NULL,
    type TEXT NOT NULL,
    ean TEXT NOT NULL,
    lu BOOLEAN NOT NULL DEFAULT false,
    cree TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notifications_communaute_non_lues
    ON notifications_communaute (destinataire_id, id DESC) WHERE lu = false;
CREATE INDEX IF NOT EXISTS notifications_communaute_destinataire
    ON notifications_communaute (destinataire_id, id DESC);
"""),
    # Catégories Wiki : alignement des anciennes valeurs sur les libellés canoniques actuels.
    # Ne modifie que wiki.categorie ; les fiches, codes-barres, photos et collections restent intacts.
    (33, """
UPDATE wiki
SET categorie = CASE categorie
    WHEN 'Original' THEN 'Monster Original'
    WHEN 'Ultra' THEN 'Monster Ultra'
    WHEN 'Juiced' THEN 'Juiced/Punch Monster'
    WHEN 'Reserve' THEN 'Monster Reserve'
    WHEN 'Special' THEN 'Special / Limited'
    WHEN 'Java' THEN 'Java Monster (Coffee)'
    WHEN 'Rehab' THEN 'Rehab Monster (Tea)'
    WHEN 'Nitro' THEN 'Monster Nitro'
    WHEN 'Water' THEN 'Tour Water'
    WHEN 'Core' THEN 'Monster Energy (Core)'
    ELSE categorie
END
WHERE categorie IN (
    'Original', 'Ultra', 'Juiced', 'Reserve', 'Special',
    'Java', 'Rehab', 'Nitro', 'Water', 'Core'
);
"""),
]
