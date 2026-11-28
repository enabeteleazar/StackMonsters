-- Empreinte d'une base StackMonsters, en lecture seule : une ligne « clé<TAB>valeur » par contrôle.
-- Lancé sur la source puis sur la base restaurée par scripts/test_restauration.sh : les deux sorties doivent être
-- identiques, et toutes les clés « integrite.* » valoir 0. N'affiche aucune donnée personnelle (seulement des
-- nombres, des noms d'objets et des empreintes MD5 du contenu des tables).
\set ON_ERROR_STOP on
\pset format unaligned
\pset tuples_only on
\pset fieldsep '\t'
\pset footer off
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
-- Représentation texte stable (empreintes MD5) quel que soit le réglage du serveur ou de la session.
SET LOCAL TimeZone = 'UTC';
SET LOCAL DateStyle = 'ISO, YMD';
SET LOCAL IntervalStyle = 'postgres';
SET LOCAL extra_float_digits = 1;
SET LOCAL bytea_output = 'hex';

-- Version du schéma.
SELECT 'schema.version', COALESCE(MAX(version), 0)::text FROM schema_migrations
UNION ALL SELECT 'schema.migrations_enregistrees', count(*)::text FROM schema_migrations;

-- Nombre de lignes et empreinte du contenu de chaque table (ordre stable, indépendant du classement de la base :
-- COLLATE "C", pour comparer une base Neon à une base restaurée avec un autre classement).
SELECT 'lignes.' || c.relname,
       (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM public.%I', c.relname), false, true, '')))[1]::text
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1;
SELECT 'contenu.' || c.relname,
       (xpath('/row/n/text()', query_to_xml(format(
           'SELECT md5(COALESCE(string_agg(t::text, ''|'' ORDER BY t::text COLLATE "C"), '''')) AS n FROM public.%I t', c.relname),
           false, true, '')))[1]::text
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1;

-- Objets du schéma : sans eux, l'appli démarre mais la recherche ou les échanges cassent.
SELECT 'objets.tables', count(*)::text FROM pg_tables WHERE schemaname = 'public'
UNION ALL SELECT 'objets.index', count(*)::text FROM pg_indexes WHERE schemaname = 'public'
UNION ALL SELECT 'objets.cles_etrangeres', count(*)::text FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.contype = 'f'
UNION ALL SELECT 'objets.contraintes_check', count(*)::text FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.contype = 'c'
UNION ALL SELECT 'objets.extensions', string_agg(extname, ',' ORDER BY extname) FROM pg_extension WHERE extname <> 'plpgsql'
UNION ALL SELECT 'objets.fonction_sm_texte', count(*)::text FROM pg_proc WHERE proname = 'sm_texte'
UNION ALL SELECT 'objets.recherche_fonctionne', (SELECT count(*) FROM wiki WHERE sm_texte(nom) LIKE '%canette%')::text;

-- Séquences : une valeur en retard ferait échouer les prochaines insertions (clé déjà prise).
SELECT 'sequence.' || sequencename, COALESCE(last_value, 0)::text FROM pg_sequences WHERE schemaname = 'public' ORDER BY 1;

-- Intégrité référentielle et invariants de l'application : chaque valeur attendue est 0.
SELECT 'integrite.contraintes_non_validees', count(*)::text FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND NOT c.convalidated
UNION ALL SELECT 'integrite.collection_sans_membre', count(*)::text FROM collection c
    WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = c.user_id)
UNION ALL SELECT 'integrite.collection_hors_catalogue', count(*)::text FROM collection c
    WHERE NOT EXISTS (SELECT 1 FROM wiki w WHERE w.ean = c.ean) AND NOT EXISTS (SELECT 1 FROM wiki_codes k WHERE k.ean = c.ean)
UNION ALL SELECT 'integrite.recherches_orphelines', count(*)::text FROM recherches r
    WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = r.user_id) OR NOT EXISTS (SELECT 1 FROM wiki w WHERE w.ean = r.fiche)
UNION ALL SELECT 'integrite.echanges_orphelins', count(*)::text FROM echanges e
    WHERE NOT EXISTS (SELECT 1 FROM wiki w WHERE w.ean = e.fiche)
       OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = e.chercheur)
       OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = e.possesseur)
UNION ALL SELECT 'integrite.echanges_avec_soi', count(*)::text FROM echanges WHERE chercheur = possesseur
UNION ALL SELECT 'integrite.messages_orphelins', count(*)::text FROM messages m
    WHERE NOT EXISTS (SELECT 1 FROM echanges e WHERE e.id = m.echange) OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = m.auteur)
UNION ALL SELECT 'integrite.messages_auteur_hors_echange', count(*)::text FROM messages m JOIN echanges e ON e.id = m.echange
    WHERE m.auteur NOT IN (e.chercheur, e.possesseur)
UNION ALL SELECT 'integrite.signalements_membres_incoherents', count(*)::text FROM signalements_membres s
    LEFT JOIN echanges e ON e.id = s.echange
    WHERE e.id IS NULL OR s.auteur NOT IN (e.chercheur, e.possesseur) OR s.signale NOT IN (e.chercheur, e.possesseur)
UNION ALL SELECT 'integrite.sessions_orphelines', count(*)::text FROM sessions s
    WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = s.user_id)
UNION ALL SELECT 'integrite.abonnements_orphelins', count(*)::text FROM abonnements_push a
    WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = a.user_id)
UNION ALL SELECT 'integrite.wiki_rattachements_orphelins', (
      (SELECT count(*) FROM wiki_codes k WHERE NOT EXISTS (SELECT 1 FROM wiki w WHERE w.ean = k.fiche))
    + (SELECT count(*) FROM wiki_signalements s WHERE NOT EXISTS (SELECT 1 FROM wiki w WHERE w.ean = s.fiche))
    + (SELECT count(*) FROM wiki_moderations m WHERE NOT EXISTS (SELECT 1 FROM wiki w WHERE w.ean = m.fiche)))::text
UNION ALL SELECT 'integrite.sequences_en_retard', count(*)::text FROM (
      SELECT 'users' t WHERE (SELECT COALESCE(MAX(id), 0) FROM users) > (SELECT COALESCE(last_value, 0) FROM pg_sequences WHERE sequencename = 'users_id_seq')
      UNION ALL SELECT 'echanges' WHERE (SELECT COALESCE(MAX(id), 0) FROM echanges) > (SELECT COALESCE(last_value, 0) FROM pg_sequences WHERE sequencename = 'echanges_id_seq')
      UNION ALL SELECT 'messages' WHERE (SELECT COALESCE(MAX(id), 0) FROM messages) > (SELECT COALESCE(last_value, 0) FROM pg_sequences WHERE sequencename = 'messages_id_seq')
    ) x;

COMMIT;
