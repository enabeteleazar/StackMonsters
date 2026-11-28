-- Rôle EN LECTURE SEULE pour la sauvegarde quotidienne (SM-017). À coller dans le SQL Editor de Neon, projet de
-- PRODUCTION, base neondb, en restant connecté avec le rôle PROPRIÉTAIRE de la base (celui de l'application, par
-- défaut neondb_owner) : les droits par défaut ci-dessous valent pour les tables que CE rôle créera plus tard
-- (migrations). Remplacer MOT_DE_PASSE_A_REMPLACER par le mot de passe généré (voir la fiche), rien d'autre.
-- Rôle créé en SQL : il n'est PAS membre de neon_superuser (contrairement aux rôles créés dans la console Neon).
-- Utilisé tel quel par scripts/sauvegarde/tests/test_bout_en_bout.sh.

CREATE ROLE sm_sauvegarde WITH LOGIN PASSWORD 'MOT_DE_PASSE_A_REMPLACER'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT CONNECTION LIMIT 3;
ALTER ROLE sm_sauvegarde SET default_transaction_read_only = on;
ALTER ROLE sm_sauvegarde SET idle_in_transaction_session_timeout = '30min';
GRANT CONNECT ON DATABASE neondb TO sm_sauvegarde;
GRANT USAGE ON SCHEMA public TO sm_sauvegarde;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO sm_sauvegarde;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO sm_sauvegarde;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO sm_sauvegarde;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON SEQUENCES TO sm_sauvegarde;

-- Contrôle (doit afficher : sm_sauvegarde | f | f | 0) :
SELECT r.rolname, r.rolsuper, r.rolcreaterole,
       (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r'
            AND has_table_privilege('sm_sauvegarde', c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')) AS tables_modifiables
FROM pg_roles r WHERE r.rolname = 'sm_sauvegarde';

-- ANNULATION (si besoin, dans le même SQL Editor) :
--   ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT ON TABLES FROM sm_sauvegarde;
--   ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT ON SEQUENCES FROM sm_sauvegarde;
--   REVOKE ALL ON ALL TABLES IN SCHEMA public FROM sm_sauvegarde;
--   REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM sm_sauvegarde;
--   REVOKE ALL ON SCHEMA public FROM sm_sauvegarde;
--   REVOKE ALL ON DATABASE neondb FROM sm_sauvegarde;
--   DROP ROLE sm_sauvegarde;
