-- Jeu de données FICTIF pour le test de restauration (scripts/test_restauration.sh).
-- À appliquer uniquement sur une base jetable déjà migrée (schéma 22) : adresses en @exemple.test, codes-barres
-- internes « 20… », photos générées. Aucune donnée réelle. Variables psql : nb_membres, nb_fiches.
-- Toutes les tables applicatives reçoivent des lignes, dans le respect des contraintes et des invariants de l'appli
-- (chaque canette possédée a sa fiche dans le Wiki, un échange relie deux membres différents, etc.).
\set ON_ERROR_STOP on
BEGIN;

-- Membres (quelques comptes bloqués, partage des doubles désactivé pour certains).
INSERT INTO users (email, cree, partage_doubles, bloque, annonce_vue, accueil_vu)
SELECT format('membre%s@exemple.test', i), 1760000000 + i * 3600, i % 5 <> 0,
       CASE WHEN i % 97 = 0 THEN '2026-11-01T00:00:00.000Z' END, i % 4, i % 3 = 0
FROM generate_series(1, :nb_membres) i;

-- Catalogue partagé : un tiers des fiches avec photo (data URL JPEG fictive d'environ 13 Ko, peu compressible).
INSERT INTO wiki (ean, nom, edition, volume, gamme, categorie, flavor, status, region, pays, description, photo,
                  cree, maj, nouveaute_depuis, source, corrigee, moderation, variante)
SELECT '20' || lpad(i::text, 11, '0'), format('Canette fictive %s', i), '', (ARRAY['250 ml','355 ml','500 ml'])[1 + i % 3],
       '', (ARRAY['Energy','Zero','Juice','Shot'])[1 + i % 4], format('Saveur %s', i % 40),
       (ARRAY['','Active','Stop','Nouveauté'])[1 + i % 4], (ARRAY['Europe','Amérique','Asie'])[1 + i % 3],
       (ARRAY['France','Belgique','Japon','Canada'])[1 + i % 4], CASE WHEN i % 7 = 0 THEN 'Description fictive' ELSE '' END,
       CASE WHEN i % 3 = 0 THEN 'data:image/jpeg;base64,'
            || replace(encode(decode((SELECT string_agg(md5(i || '-' || k), '') FROM generate_series(1, 600) k), 'hex'), 'base64'), E'\n', '') END,
       '2026-10-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', CASE WHEN i % 4 = 3 THEN 1763000000 END,
       (ARRAY['','scan','proposition'])[1 + i % 3], CASE WHEN i % 11 = 0 THEN '2026-11-02T00:00:00.000Z' END,
       CASE WHEN i % 50 = 0 THEN 'en_attente' WHEN i % 77 = 0 THEN 'refusee' ELSE 'acceptee' END,
       (ARRAY['Standard','Zero Sugar','Édition limitée','Shot'])[1 + i % 4]
FROM generate_series(1, :nb_fiches) i;

-- Codes-barres supplémentaires, codes retirés, signalements et décisions de modération.
INSERT INTO wiki_codes (ean, fiche, ajout)
SELECT '30' || lpad(i::text, 11, '0'), '20' || lpad(i::text, 11, '0'), '2026-11-03T00:00:00.000Z'
FROM generate_series(10, :nb_fiches, 10) i;
INSERT INTO wiki_exclus (ean, exclu, vers)
SELECT '29' || lpad(i::text, 11, '0'), '2026-11-04T00:00:00.000Z', CASE WHEN i % 2 = 0 THEN '20' || lpad(i::text, 11, '0') END
FROM generate_series(1, 50) i;
INSERT INTO wiki_signalements (fiche, motif, cree, traite)
SELECT '20' || lpad((i * 29 % :nb_fiches + 1)::text, 11, '0'), 'Motif fictif', '2026-11-05T00:00:00.000Z',
       CASE WHEN i % 2 = 0 THEN '2026-11-06T00:00:00.000Z' END
FROM generate_series(1, 100) i;
INSERT INTO wiki_moderations (fiche, decision, motif, cree)
SELECT '20' || lpad((i * 50)::text, 11, '0'), CASE WHEN i % 3 = 0 THEN 'refusee' ELSE 'acceptee' END, '', '2026-11-07T00:00:00.000Z'
FROM generate_series(1, :nb_fiches / 50) i;

-- Collections privées : environ 1 fiche sur 100 par membre, 1 à 3 exemplaires, photos personnelles pour certaines.
INSERT INTO collection (user_id, ean, nom, edition, volume, etat, nb, notes, photo, ajout, maj, echange)
SELECT u.id, '20' || lpad(f.i::text, 11, '0'), format('Canette fictive %s', f.i), '', '500 ml',
       (ARRAY['Neuve','Bon','Abîmée'])[1 + (u.id + f.i) % 3], 1 + (u.id + f.i) % 3,
       CASE WHEN (u.id + f.i) % 5 = 0 THEN 'Note fictive' ELSE '' END,
       CASE WHEN (u.id + f.i) % 9 = 0 THEN 'data:image/png;base64,'
            || replace(encode(decode((SELECT string_agg(md5(u.id || '-' || f.i || '-' || k), '') FROM generate_series(1, 300) k), 'hex'), 'base64'), E'\n', '') END,
       '2026-10-15T00:00:00.000Z', '2026-11-15T00:00:00.000Z', false
FROM users u CROSS JOIN generate_series(1, :nb_fiches) f(i)
WHERE (f.i * 7 + u.id * 13) % 100 = 0;

-- Recherches : fiches que le membre n'a pas.
INSERT INTO recherches (user_id, fiche, ajout)
SELECT u.id, '20' || lpad(f.i::text, 11, '0'), '2026-11-10T00:00:00.000Z'
FROM users u CROSS JOIN generate_series(1, :nb_fiches) f(i)
WHERE (f.i * 11 + u.id * 5) % 300 = 0
  AND NOT EXISTS (SELECT 1 FROM collection c WHERE c.user_id = u.id AND c.ean = '20' || lpad(f.i::text, 11, '0'));

-- Échanges : un chercheur et un possesseur qui a la canette en double, statuts variés.
INSERT INTO echanges (fiche, chercheur, possesseur, statut, cree, maj, vu_chercheur, vu_possesseur,
                      valide_chercheur, valide_possesseur)
SELECT DISTINCT ON (r.fiche, r.user_id) r.fiche, r.user_id, c.user_id,
       (ARRAY['signalee','demandee','acceptee','annulee','terminee','fermee'])[1 + abs(hashtext(r.fiche || '-' || r.user_id)) % 6],
       '2026-11-11T00:00:00.000Z', '2026-11-12T00:00:00.000Z', 0, 0,
       abs(hashtext(r.fiche || '-' || r.user_id)) % 6 = 4, abs(hashtext(r.fiche || '-' || r.user_id)) % 6 = 4
FROM recherches r JOIN collection c ON c.ean = r.fiche AND c.nb >= 2 AND c.user_id <> r.user_id
ORDER BY r.fiche, r.user_id, c.user_id;

-- Messages des conversations ouvertes, toujours écrits par l'un des deux membres de l'échange.
INSERT INTO messages (echange, auteur, texte, cree)
SELECT e.id, CASE WHEN n % 2 = 0 THEN e.chercheur ELSE e.possesseur END, format('Message fictif %s', n),
       '2026-11-13T00:00:00.000Z'
FROM echanges e CROSS JOIN generate_series(1, 3) n
WHERE e.statut IN ('acceptee', 'terminee', 'fermee');

-- Signalements de membres sur les conversations fermées (un traité sur deux).
INSERT INTO signalements_membres (echange, auteur, signale, motif, detail, cree, traite)
SELECT e.id, e.chercheur, e.possesseur, 'Motif fictif', '', '2026-11-14T00:00:00.000Z',
       CASE WHEN e.id % 2 = 0 THEN '2026-11-15T00:00:00.000Z' END
FROM echanges e WHERE e.statut = 'fermee';

-- Annonces, abonnements aux notifications (clés fictives), message d'accueil.
INSERT INTO annonces (texte, cree, notifies, titre)
SELECT format('Annonce fictive %s', i), 1763000000 + i, i, format('Titre %s', i) FROM generate_series(1, 5) i;
INSERT INTO abonnements_push (endpoint, user_id, p256dh, auth, cree)
SELECT format('https://push.exemple.test/%s', id), id, md5(id::text), md5((id * 2)::text), '2026-11-16T00:00:00.000Z'
FROM users WHERE id % 4 = 0;
INSERT INTO accueil (id, titre, texte, actif, maj) VALUES (true, 'Bienvenue', 'Texte d''accueil fictif', true, '2026-11-17T00:00:00.000Z');

-- Sessions (empreintes fictives) et, pour le membre 1, la session du contrôle de l'API restaurée :
-- jeton « jeton-fictif-test-restauration », dont seule l'empreinte SHA-256 est stockée (comme l'API).
INSERT INTO sessions (hash, user_id, expire, cree, emis)
SELECT md5('session' || id) || md5(id::text), id, 1900000000, 1763000000, 1763000000 FROM users;
INSERT INTO sessions (hash, user_id, expire, cree, emis)
VALUES (encode(sha256('jeton-fictif-test-restauration'::bytea), 'hex'), 1, 1900000000,
        EXTRACT(EPOCH FROM now())::bigint, EXTRACT(EPOCH FROM now())::bigint);

-- Tables techniques : codes de connexion, empreintes d'IP, compteurs anti-abus, ancienne collection unique.
INSERT INTO codes (email, hash, expire, essais, cree)
SELECT format('membre%s@exemple.test', i), md5('code' || i), 1900000000, i % 3, 1763000000 FROM generate_series(1, 20) i;
INSERT INTO connexions_uniques (ip_hash, premiere_connexion) SELECT md5('ip' || i), 1763000000 + i FROM generate_series(1, 100) i;
INSERT INTO limites_ip (cle, debut, n) SELECT md5('lim' || i), 1763000000, i FROM generate_series(1, 50) i;
INSERT INTO canettes (ean, nom, edition, volume, etat, nb, notes, photo, ajout, maj)
SELECT '20' || lpad(i::text, 11, '0'), format('Ancienne canette %s', i), '', '500 ml', 'Bon', 1, '', NULL,
       '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z' FROM generate_series(1, 30) i;

COMMIT;
ANALYZE;
