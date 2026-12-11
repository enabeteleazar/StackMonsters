"""Fusion de deux fiches du Wiki (SM-037) : la fiche B (absorbée) rejoint la fiche A (gardée).

Inventaire des tables qui désignent une fiche ou un code-barres (api/_sm/migrations.py, versions 1 à 26) et sort de
chacune pendant la fusion :

- wiki (ean) : A gardée, champs vides complétés par B (photo comprise si A n'en a pas), rien d'écrasé ; B effacée.
- wiki_codes (ean, fiche → wiki) : le code principal de B et ses codes secondaires deviennent des codes de A ; un
  scan de l'un d'eux trouve A (/wiki/code, PUT /cans).
- wiki_exclus (ean, vers) : les anciens codes redirigés vers B (« vers ») le sont vers A.
- wiki_signalements, wiki_moderations (fiche → wiki) : rattachés à A (historique gardé, rien d'effacé).
- recherches (user_id, fiche ; clé primaire) : rattachées à A ; doublon (le membre cherchait déjà A) ou canette
  désormais possédée (le membre avait A ou B) : la recherche de B est retirée (« trouvée », règle de PUT /cans).
- echanges (fiche → wiki ; UNIQUE (fiche, chercheur, possesseur)) : rattachés à A, en cours comme historiques.
  Même paire sur A et B : l'une des deux, si elle n'est qu'une mise en relation sans conversation (signalee ou
  annulee, aucun message, aucun signalement), est retirée ; sinon la fusion est refusée (rien n'est perdu).
- messages, signalements_membres (→ echanges) : suivent leur échange, jamais touchés.
- collection (user_id, ean ; clé primaire) : les lignes sous un code de B rejoignent A (voir fusionner_lignes).
- canettes (table historique), sauvegarde_migration_14 (copie figée), abonnements_push, annonces, accueil, users,
  sessions, codes, limites_ip, connexions_uniques, adresses_bloquees : aucune référence à une fiche, non touchées.

Crédit « pionnier » : la base ne garde aucun auteur de fiche (migration 11 : « Pas d'auteur gardé »), ni crédit
ni badge par membre. Le seul lien d'un membre à une canette est sa ligne de collection, gardée avec sa date
d'ajout la plus ancienne : aucun membre ne perd rien. La provenance anonyme de B (source, cree) reste dans le journal.

Tout se fait dans la transaction de l'appelant, sous un verrou consultatif (une fusion ou annulation à la fois).
Le journal (wiki_fusions, migration 26) garde un instantané suffisant pour annuler exactement.
"""

from __future__ import annotations

import psycopg
from psycopg.types.json import Jsonb

VERROU_FUSIONS = 7306  # pg_advisory_xact_lock : fusions et annulations l'une après l'autre
EN_COURS = ("signalee", "demandee", "acceptee")
# Champs de la fiche complétés quand ils sont vides sur A (status emporte nouveaute_depuis, categorie emporte gamme).
CHAMPS_TEXTE = ("nom", "edition", "volume", "flavor", "region", "pays", "description", "variante")


class FusionImpossible(Exception):
    """Refus explicite (code HTTP et explication lisible)."""

    def __init__(self, code: int, detail: str) -> None:
        super().__init__(detail)
        self.code, self.detail = code, detail


def _categorie(w: dict) -> str:
    return w.get("categorie") or w.get("gamme") or ""


def champs_a_completer(a: dict, b: dict) -> dict:
    """Champs vides de A que B peut remplir : {colonne: valeur de B}. Rien de rempli sur A n'est remplacé."""
    maj = {}
    for champ in CHAMPS_TEXTE:
        if not (a.get(champ) or "").strip() and (b.get(champ) or "").strip():
            maj[champ] = b[champ]
    if not _categorie(a) and _categorie(b):
        maj["categorie"], maj["gamme"] = b.get("categorie") or "", b.get("gamme") or ""
    if not a.get("status") and b.get("status"):
        maj["status"], maj["nouveaute_depuis"] = b["status"], b.get("nouveaute_depuis")
    if a.get("photo") is None and b.get("photo") is not None:
        maj["photo"] = b["photo"]
    return maj


def fusionner_lignes(gardee: dict, autres: list[dict]) -> dict:
    """Une seule ligne pour un membre qui avait A et B (ou plusieurs lignes de B).

    nb : additionnés ; notes : celles de A puis celles de B, chaque texte différent une fois, séparés d'une ligne
    vide ; photo : celle de A, sinon celle de B ; état : celui de A s'il est renseigné, sinon celui de B (les états
    Pleine, Vide, Ouverte proprement, Cabossée n'ont pas d'ordre commun : un collectionneur garde « Pleine », un autre
    « Vide » ; on garde donc la ligne de A, qu'il a choisie) ; nom et volume : ceux de A, sinon ceux de B ; date
    d'ajout : la plus ancienne (le membre l'avait depuis) ; partage d'échange : l'un ou l'autre."""
    lignes = [gardee, *autres]
    notes: list[str] = []
    for ligne in lignes:
        n = (ligne.get("notes") or "").strip()
        if n and n not in notes:
            notes.append(n)

    def premier(champ: str) -> str:
        return next((ligne[champ] for ligne in lignes if (ligne.get(champ) or "").strip()), gardee.get(champ) or "")

    return {
        "nb": sum(int(ligne["nb"]) for ligne in lignes),
        "notes": "\n\n".join(notes),
        "photo": next((ligne["photo"] for ligne in lignes if ligne.get("photo")), None),
        "etat": premier("etat"),
        "nom": premier("nom"),
        "volume": premier("volume"),
        "ajout": min(ligne["ajout"] for ligne in lignes),
        "echange": any(ligne.get("echange") for ligne in lignes),
    }


def _ligne_vide(cx: psycopg.Connection, e: dict) -> bool:
    """Mise en relation sans conversation : rien ne se perd si elle disparaît."""
    if e["statut"] not in ("signalee", "annulee"):
        return False
    r = cx.execute(
        "SELECT EXISTS (SELECT 1 FROM messages WHERE echange = %(i)s) "
        "OR EXISTS (SELECT 1 FROM signalements_membres WHERE echange = %(i)s) AS occupe", {"i": e["id"]},
    ).fetchone()
    return not r["occupe"]


def _codes(cx: psycopg.Connection, fiche: str) -> tuple[list[str], list[str]]:
    """Codes secondaires d'une fiche, et anciens codes redirigés vers elle (wiki_exclus.vers)."""
    secondaires = [r["ean"] for r in cx.execute("SELECT ean FROM wiki_codes WHERE fiche = %s ORDER BY ean", (fiche,))]
    exclus = [r["ean"] for r in cx.execute("SELECT ean FROM wiki_exclus WHERE vers = %s ORDER BY ean", (fiche,))]
    return secondaires, exclus


def planifier(cx: psycopg.Connection, gardee: str, absorbee: str, verrou: bool = False) -> dict:
    """Tout ce que la fusion fera, sans rien écrire. Lève FusionImpossible pour un refus."""
    gardee, absorbee = gardee.strip(), absorbee.strip()
    if not gardee or not absorbee:
        raise FusionImpossible(422, "deux fiches sont nécessaires")
    if gardee == absorbee:
        raise FusionImpossible(422, "une fiche ne peut pas être fusionnée avec elle-même")
    pour = " FOR UPDATE" if verrou else ""
    fiches = {r["j"]["ean"]: r["j"] for r in cx.execute(
        f"SELECT to_jsonb(w) AS j FROM wiki w WHERE ean = ANY(%s) ORDER BY ean{pour}", ([gardee, absorbee],))}
    if absorbee not in fiches:
        deja = cx.execute(
            "SELECT id, gardee FROM wiki_fusions WHERE absorbee = %s AND annulee IS NULL ORDER BY id DESC LIMIT 1",
            (absorbee,),
        ).fetchone()
        if deja:
            raise FusionImpossible(409, f"la fiche {absorbee} a déjà été fusionnée dans {deja['gardee']} (fusion n° {deja['id']})")
        raise FusionImpossible(404, f"fiche à absorber inconnue : {absorbee} (code principal attendu)")
    if gardee not in fiches:
        raise FusionImpossible(404, f"fiche à garder inconnue : {gardee} (code principal attendu)")
    a, b = fiches[gardee], fiches[absorbee]
    codes_a, exclus_a = _codes(cx, gardee)
    codes_b, exclus_b = _codes(cx, absorbee)

    # Collection : lignes sous un code de B (principal, secondaire, ancien code redirigé), et celles de A.
    tous_b = [absorbee, *codes_b, *exclus_b]
    tous_a = [gardee, *codes_a, *exclus_a]
    lignes = cx.execute(
        f"SELECT to_jsonb(c) AS j FROM collection c WHERE ean = ANY(%s) ORDER BY user_id, ean{pour}",
        (tous_a + tous_b,),
    ).fetchall()
    par_membre: dict[int, dict] = {}
    for r in lignes:
        ligne = r["j"]
        m = par_membre.setdefault(ligne["user_id"], {"a": [], "b": []})
        m["b" if ligne["ean"] in tous_b else "a"].append(ligne)
    collection = []
    for user_id, m in sorted(par_membre.items()):
        if not m["b"]:
            continue
        if m["a"]:  # la ligne de A sous son code principal d'abord
            gardee_ligne = sorted(m["a"], key=lambda x: (x["ean"] != gardee, x["ean"]))[0]
            autres = m["b"]
        else:
            ordre = sorted(m["b"], key=lambda x: (x["ean"] != absorbee, x["ean"]))
            gardee_ligne, autres = ordre[0], ordre[1:]
        collection.append({
            "user_id": user_id, "gardee": gardee_ligne, "autres": autres, "conflit": bool(m["a"]) or len(m["b"]) > 1,
            "apres": {**fusionner_lignes(gardee_ligne, autres),
                      "ean": gardee_ligne["ean"] if m["a"] else gardee},
        })

    # Échanges : même paire (chercheur, possesseur) sur A et B → une seule ligne possible (UNIQUE).
    echanges_b = cx.execute(
        f"SELECT id, chercheur, possesseur, statut FROM echanges WHERE fiche = %s ORDER BY id{pour}", (absorbee,),
    ).fetchall()
    deplaces, supprimes, bloquants = [], [], []
    for e in echanges_b:
        x = cx.execute(
            f"SELECT id, chercheur, possesseur, statut FROM echanges WHERE fiche = %s AND chercheur = %s AND possesseur = %s{pour}",
            (gardee, e["chercheur"], e["possesseur"]),
        ).fetchone()
        if x is None:
            deplaces.append(e)
        elif _ligne_vide(cx, e):
            supprimes.append(e)
        elif _ligne_vide(cx, x):
            supprimes.append(x)
            deplaces.append(e)
        else:
            bloquants.append(
                f"échanges n° {x['id']} (A) et n° {e['id']} (B) : mêmes membres, deux conversations ; "
                "l'une ne peut pas absorber l'autre sans perdre de messages")

    # Recherches : doublon, ou canette désormais possédée par le membre → retirée (« trouvée »).
    possesseurs = {c["user_id"] for c in collection} | {
        r["user_id"] for r in cx.execute("SELECT DISTINCT user_id FROM collection WHERE ean = ANY(%s)", (tous_a,))}
    recherches_b = cx.execute(f"SELECT to_jsonb(r) AS j FROM recherches r WHERE fiche = %s ORDER BY user_id{pour}",
                              (absorbee,)).fetchall()
    cherche_a = {r["user_id"] for r in cx.execute("SELECT user_id FROM recherches WHERE fiche = %s", (gardee,))}
    r_deplacees, r_supprimees = [], []
    for r in recherches_b:
        r = r["j"]
        (r_supprimees if r["user_id"] in cherche_a or r["user_id"] in possesseurs else r_deplacees).append(r)
    # Un membre qui cherchait A et possédait B possède désormais A : sa recherche de A est retirée aussi.
    r_supprimees += [r["j"] for r in cx.execute(
        f"SELECT to_jsonb(r) AS j FROM recherches r WHERE fiche = %s AND user_id = ANY(%s) ORDER BY user_id{pour}",
        (gardee, [c["user_id"] for c in collection]))]

    signalements = [r["id"] for r in cx.execute("SELECT id FROM wiki_signalements WHERE fiche = %s ORDER BY id", (absorbee,))]
    moderations = [r["id"] for r in cx.execute("SELECT id FROM wiki_moderations WHERE fiche = %s ORDER BY id", (absorbee,))]
    return {
        "a": a, "b": b, "champs": champs_a_completer(a, b), "codes_b": codes_b, "exclus_b": exclus_b,
        "collection": collection, "echanges_deplaces": deplaces, "echanges_supprimes": supprimes,
        "bloquants": bloquants, "recherches_deplacees": r_deplacees, "recherches_supprimees": r_supprimees,
        "signalements": signalements, "moderations": moderations,
        "en_cours": [e for e in deplaces if e["statut"] in EN_COURS],
    }


def resume(plan: dict) -> dict:
    """Ce qu'un humain doit savoir avant de confirmer (prévisualisation) ou après (journal)."""
    col = plan["collection"]
    return {
        "utilisateurs": len(col),
        "conflits": [{"membre": c["user_id"], "lignes": 1 + len(c["autres"]),
                      "nb": [c["gardee"]["nb"], *[x["nb"] for x in c["autres"]]], "nb_apres": c["apres"]["nb"]}
                     for c in col if c["conflit"]],
        "lignes_avant": sum(1 + len(c["autres"]) for c in col),
        "lignes_apres": len(col),
        "exemplaires": sum(c["apres"]["nb"] for c in col),
        "codes": [plan["b"]["ean"], *plan["codes_b"]],
        "redirections": plan["exclus_b"],
        "champs_completes": sorted(k for k in plan["champs"] if k not in ("gamme", "nouveaute_depuis")),
        "echanges": len(plan["echanges_deplaces"]),
        "echanges_en_cours": len(plan["en_cours"]),
        "echanges_retires": [e["id"] for e in plan["echanges_supprimes"]],
        "recherches": len(plan["recherches_deplacees"]),
        "recherches_retirees": len(plan["recherches_supprimees"]),
        "signalements": len(plan["signalements"]),
        "moderations": len(plan["moderations"]),
        "bloquants": plan["bloquants"],
    }


def _empreinte_fiche(cx: psycopg.Connection, ean: str) -> str | None:
    r = cx.execute("SELECT md5(to_jsonb(w)::text) AS h FROM wiki w WHERE ean = %s", (ean,)).fetchone()
    return r["h"] if r else None


def _empreinte_ligne(cx: psycopg.Connection, user_id: int, ean: str) -> str | None:
    r = cx.execute("SELECT md5(to_jsonb(c)::text) AS h FROM collection c WHERE user_id = %s AND ean = %s",
                   (user_id, ean)).fetchone()
    return r["h"] if r else None


def fusionner(cx: psycopg.Connection, gardee: str, absorbee: str, maintenant: str) -> dict:
    """Applique la fusion dans la transaction de l'appelant ; renvoie la ligne du journal (id, résumé)."""
    cx.execute("SELECT pg_advisory_xact_lock(%s)", (VERROU_FUSIONS,))
    plan = planifier(cx, gardee, absorbee, verrou=True)
    if plan["bloquants"]:
        raise FusionImpossible(409, "fusion impossible : " + " ; ".join(plan["bloquants"]))
    a, b = plan["a"]["ean"], plan["b"]["ean"]

    # 1. Échanges : paires en double retirées (instantané gardé), les autres rattachés à A.
    supprimes = [cx.execute("DELETE FROM echanges e WHERE id = %s RETURNING to_jsonb(e) AS j", (e["id"],)).fetchone()["j"]
                 for e in plan["echanges_supprimes"]]
    if plan["echanges_deplaces"]:
        cx.execute("UPDATE echanges SET fiche = %s WHERE id = ANY(%s)", (a, [e["id"] for e in plan["echanges_deplaces"]]))
    # 2. Recherches, signalements, modérations.
    for r in plan["recherches_supprimees"]:
        cx.execute("DELETE FROM recherches WHERE user_id = %s AND fiche = %s", (r["user_id"], r["fiche"]))
    if plan["recherches_deplacees"]:
        cx.execute("UPDATE recherches SET fiche = %s WHERE fiche = %s AND user_id = ANY(%s)",
                   (a, b, [r["user_id"] for r in plan["recherches_deplacees"]]))
    cx.execute("UPDATE wiki_signalements SET fiche = %s WHERE fiche = %s", (a, b))
    cx.execute("UPDATE wiki_moderations SET fiche = %s WHERE fiche = %s", (a, b))
    # 3. Codes : les secondaires de B, puis B lui-même, deviennent des codes de A ; les redirections suivent.
    cx.execute("UPDATE wiki_codes SET fiche = %s WHERE fiche = %s", (a, b))
    cx.execute("UPDATE wiki_exclus SET vers = %s WHERE vers = %s", (a, b))
    cx.execute("DELETE FROM wiki WHERE ean = %s", (b,))  # plus rien n'y est rattaché : aucune cascade
    cx.execute("INSERT INTO wiki_codes (ean, fiche, ajout) VALUES (%s, %s, %s)", (b, a, maintenant))
    # 4. Fiche A : seulement ses champs vides.
    if plan["champs"]:
        colonnes = ", ".join(f"{k} = %s" for k in plan["champs"])
        cx.execute(f"UPDATE wiki SET {colonnes}, maj = %s WHERE ean = %s", (*plan["champs"].values(), maintenant, a))
    # 5. Collection : une ligne par membre, sous A.
    instantane_collection, likes_avant, notifs_avant = [], [], []
    for c in plan["collection"]:
        g, ap = c["gardee"], c["apres"]
        for x in c["autres"]:
            cx.execute("DELETE FROM collection WHERE user_id = %s AND ean = %s", (c["user_id"], x["ean"]))
        cx.execute(
            "UPDATE collection SET ean = %s, nb = %s, notes = %s, photo = %s, etat = %s, nom = %s, volume = %s, "
            "ajout = %s, echange = %s, maj = %s WHERE user_id = %s AND ean = %s",
            (ap["ean"], ap["nb"], ap["notes"], ap["photo"], ap["etat"], ap["nom"], ap["volume"], ap["ajout"],
             ap["echange"], maintenant, c["user_id"], g["ean"]),
        )
        instantane_collection.append({"user_id": c["user_id"], "avant": [g, *c["autres"]], "ean": ap["ean"],
                                      "empreinte": _empreinte_ligne(cx, c["user_id"], ap["ean"])})
        # Les J'aime et notifications de la communauté désignent la ligne de collection de l'auteur par son code :
        # ils suivent la ligne vers sa nouvelle adresse (instantané gardé pour l'annulation).
        anciens = sorted({x["ean"] for x in [g, *c["autres"]]} - {ap["ean"]})
        if anciens:
            likes_avant.extend(r["j"] for r in cx.execute(
                "SELECT to_jsonb(l) AS j FROM communaute_likes l WHERE auteur_id = %s AND ean = ANY(%s)",
                (c["user_id"], anciens)))
            cx.execute(  # le membre avait déjà aimé la publication sous le nouveau code : pas de doublon
                "DELETE FROM communaute_likes l WHERE auteur_id = %s AND ean = ANY(%s) AND EXISTS ("
                "SELECT 1 FROM communaute_likes n WHERE n.user_id = l.user_id AND n.auteur_id = l.auteur_id AND n.ean = %s)",
                (c["user_id"], anciens, ap["ean"]))
            cx.execute("UPDATE communaute_likes SET ean = %s WHERE auteur_id = %s AND ean = ANY(%s)",
                       (ap["ean"], c["user_id"], anciens))
            notifs_avant.extend({"id": r["id"], "ean": r["ean"], "destinataire_id": c["user_id"]} for r in cx.execute(
                "SELECT id, ean FROM notifications_communaute WHERE destinataire_id = %s AND ean = ANY(%s)",
                (c["user_id"], anciens)))
            cx.execute("UPDATE notifications_communaute SET ean = %s WHERE destinataire_id = %s AND ean = ANY(%s)",
                       (ap["ean"], c["user_id"], anciens))

    res = resume(plan)
    instantane = {
        "b": plan["b"], "a_avant": {k: plan["a"].get(k) for k in [*plan["champs"], "maj"]}, "champs": list(plan["champs"]),
        "a_empreinte": _empreinte_fiche(cx, a), "codes_b": plan["codes_b"], "exclus_b": plan["exclus_b"],
        "codes_b_ajout": {r["ean"]: r["ajout"] for r in cx.execute(
            "SELECT ean, ajout FROM wiki_codes WHERE ean = ANY(%s)", (plan["codes_b"],))},
        "signalements": plan["signalements"], "moderations": plan["moderations"],
        "recherches_deplacees": plan["recherches_deplacees"], "recherches_supprimees": plan["recherches_supprimees"],
        "echanges_deplaces": [e["id"] for e in plan["echanges_deplaces"]], "echanges_supprimes": supprimes,
        "collection": instantane_collection, "likes": likes_avant, "notifications": notifs_avant,
    }
    j = cx.execute(
        "INSERT INTO wiki_fusions (gardee, absorbee, resume, instantane, cree) VALUES (%s, %s, %s, %s, %s) RETURNING id",
        (a, b, Jsonb(res), Jsonb(instantane), maintenant),
    ).fetchone()
    return {"id": j["id"], "gardee": a, "absorbee": b, "resume": res}


def annuler(cx: psycopg.Connection, fusion_id: int, maintenant: str) -> dict:
    """Rétablit exactement l'état d'avant la fusion, ou refuse (409) en disant pourquoi.

    Refus si, depuis la fusion : la fiche A a changé (modification, photo, modération, autre fusion), un code de B
    a été retiré de A, ou une ligne de collection concernée a changé (quantité, notes, état, échange validé,
    suppression). Ce qui a été fait depuis sans toucher à ces lignes reste en place : nouveaux échanges, nouvelles
    recherches et nouveaux signalements sur A restent sur A ; une recherche ou un échange déplacé puis modifié par
    son membre garde la décision du membre. Un compte effacé depuis n'a plus rien à restaurer."""
    cx.execute("SELECT pg_advisory_xact_lock(%s)", (VERROU_FUSIONS,))
    f = cx.execute("SELECT * FROM wiki_fusions WHERE id = %s FOR UPDATE", (fusion_id,)).fetchone()
    if f is None:
        raise FusionImpossible(404, "fusion inconnue")
    if f["annulee"]:
        raise FusionImpossible(409, "cette fusion a déjà été annulée")
    s, a, b = f["instantane"], f["gardee"], f["absorbee"]
    raisons = []
    plus_recente = cx.execute(
        "SELECT id FROM wiki_fusions WHERE id > %s AND annulee IS NULL AND (gardee = ANY(%s) OR absorbee = ANY(%s)) "
        "ORDER BY id DESC LIMIT 1", (fusion_id, [a, b], [a, b]),
    ).fetchone()
    if plus_recente:
        raisons.append(f"la fusion n° {plus_recente['id']}, plus récente, concerne ces fiches : l'annuler d'abord")
    if cx.execute("SELECT 1 FROM wiki WHERE ean = %s FOR UPDATE", (a,)).fetchone() is None:
        raisons.append(f"la fiche {a} n'existe plus (code changé ou fiche supprimée)")
    elif _empreinte_fiche(cx, a) != s["a_empreinte"]:
        raisons.append(f"la fiche {a} a été modifiée depuis la fusion (champs, photo ou modération)")
    codes = [b, *s["codes_b"]]
    restants = {r["ean"] for r in cx.execute("SELECT ean FROM wiki_codes WHERE ean = ANY(%s) AND fiche = %s", (codes, a))}
    if set(codes) - restants:
        raisons.append("code(s) retiré(s) de la fiche depuis la fusion : " + ", ".join(sorted(set(codes) - restants)))
    if cx.execute("SELECT 1 FROM wiki WHERE ean = %s", (b,)).fetchone():
        raisons.append(f"le code {b} est de nouveau une fiche")
    membres = {r["id"] for r in cx.execute(
        "SELECT id FROM users WHERE id = ANY(%s) FOR UPDATE", ([c["user_id"] for c in s["collection"]],))}
    for c in s["collection"]:
        if c["user_id"] not in membres:
            continue  # compte effacé depuis : sa collection est partie avec lui
        if _empreinte_ligne(cx, c["user_id"], c["ean"]) != c["empreinte"]:
            raisons.append(f"la canette du membre n° {c['user_id']} a changé depuis la fusion (quantité, notes, état ou suppression)")
            continue
        for x in c["avant"]:
            if x["ean"] != c["ean"] and _empreinte_ligne(cx, c["user_id"], x["ean"]) is not None:
                raisons.append(f"le membre n° {c['user_id']} a de nouveau une ligne sous le code {x['ean']}")
    if raisons:
        raise FusionImpossible(409, "annulation impossible sans perte : " + " ; ".join(raisons))

    # 1. Fiche B recréée, codes rendus, champs de A remis à vide.
    cx.execute("DELETE FROM wiki_codes WHERE ean = ANY(%s)", (codes,))
    cx.execute("INSERT INTO wiki SELECT * FROM jsonb_populate_record(NULL::wiki, %s)", (Jsonb(s["b"]),))
    for code in s["codes_b"]:
        cx.execute("INSERT INTO wiki_codes (ean, fiche, ajout) VALUES (%s, %s, %s)",
                   (code, b, s["codes_b_ajout"].get(code) or maintenant))
    if s["exclus_b"]:
        cx.execute("UPDATE wiki_exclus SET vers = %s WHERE vers = %s AND ean = ANY(%s)", (b, a, s["exclus_b"]))
    if s["champs"]:
        # Valeurs d'avant, date de mise à jour comprise : la fiche A redevient exactement ce qu'elle était.
        colonnes = ", ".join(f"{k} = (v.r).{k}" for k in [*s["champs"], "maj"])
        cx.execute(f"UPDATE wiki SET {colonnes} FROM (SELECT jsonb_populate_record(NULL::wiki, %s) AS r) v WHERE ean = %s",
                   (Jsonb({**s["a_avant"], "ean": a}), a))
    # 2. Collection : lignes d'avant, telles quelles.
    for c in s["collection"]:
        if c["user_id"] not in membres:
            continue
        cx.execute("DELETE FROM collection WHERE user_id = %s AND ean = %s", (c["user_id"], c["ean"]))
        for x in c["avant"]:
            cx.execute("INSERT INTO collection SELECT * FROM jsonb_populate_record(NULL::collection, %s)", (Jsonb(x),))
    # 2 bis. J'aime et notifications de la communauté : retour sous leurs anciens codes (les fusions d'avant cette
    # clé de l'instantané n'en ont pas : rien à remettre).
    nouveau_code = {c["user_id"]: c["ean"] for c in s["collection"]}
    for l in s.get("likes", []):
        nouveau = nouveau_code.get(l["auteur_id"])
        if nouveau:
            cx.execute("DELETE FROM communaute_likes WHERE user_id = %s AND auteur_id = %s AND ean = %s",
                       (l["user_id"], l["auteur_id"], nouveau))
            cx.execute("INSERT INTO communaute_likes SELECT * FROM jsonb_populate_record(NULL::communaute_likes, %s) "
                       "WHERE EXISTS (SELECT 1 FROM users WHERE id = %s) ON CONFLICT DO NOTHING", (Jsonb(l), l["user_id"]))
    for n in s.get("notifications", []):
        nouveau = nouveau_code.get(n["destinataire_id"])
        if nouveau:
            cx.execute("UPDATE notifications_communaute SET ean = %s WHERE id = %s AND ean = %s", (n["ean"], n["id"], nouveau))
    # 3. Signalements, modérations, échanges, recherches.
    cx.execute("UPDATE wiki_signalements SET fiche = %s WHERE fiche = %s AND id = ANY(%s)", (b, a, s["signalements"]))
    cx.execute("UPDATE wiki_moderations SET fiche = %s WHERE fiche = %s AND id = ANY(%s)", (b, a, s["moderations"]))
    for e_id in s["echanges_deplaces"]:
        e = cx.execute("SELECT chercheur, possesseur FROM echanges WHERE id = %s AND fiche = %s", (e_id, a)).fetchone()
        if e and not cx.execute("SELECT 1 FROM echanges WHERE fiche = %s AND chercheur = %s AND possesseur = %s",
                                (b, e["chercheur"], e["possesseur"])).fetchone():
            cx.execute("UPDATE echanges SET fiche = %s WHERE id = %s", (b, e_id))
    for e in s["echanges_supprimes"]:  # mises en relation sans conversation, retirées par la fusion
        cx.execute("INSERT INTO echanges SELECT * FROM jsonb_populate_record(NULL::echanges, %s) "
                   "WHERE EXISTS (SELECT 1 FROM users WHERE id = %s) AND EXISTS (SELECT 1 FROM users WHERE id = %s) "
                   "AND EXISTS (SELECT 1 FROM wiki WHERE ean = %s) ON CONFLICT DO NOTHING",
                   (Jsonb(e), e["chercheur"], e["possesseur"], e["fiche"]))
    for r in s["recherches_deplacees"]:
        cx.execute("UPDATE recherches SET fiche = %s WHERE fiche = %s AND user_id = %s AND ajout = %s "
                   "AND NOT EXISTS (SELECT 1 FROM recherches x WHERE x.fiche = %s AND x.user_id = %s)",
                   (b, a, r["user_id"], r["ajout"], b, r["user_id"]))
    for r in s["recherches_supprimees"]:
        cx.execute("INSERT INTO recherches SELECT * FROM jsonb_populate_record(NULL::recherches, %s) "
                   "WHERE EXISTS (SELECT 1 FROM users WHERE id = %s) ON CONFLICT DO NOTHING", (Jsonb(r), r["user_id"]))
    cx.execute("UPDATE wiki_fusions SET annulee = %s WHERE id = %s", (maintenant, fusion_id))
    return {"id": fusion_id, "gardee": a, "absorbee": b, "annulee": maintenant}
