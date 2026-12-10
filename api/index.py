"""API StackMonsters (Vercel) : connexion par e-mail + code, collection par utilisateur.

Flux : POST /auth/demande {email} envoie un code à 6 chiffres ; POST /auth/verification
{email, code} renvoie un jeton de session (30 jours). Les routes privées exigent
« Authorization: Bearer <session> ». La route Communauté ne publie que les photos
personnelles des membres ayant explicitement activé le partage.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import importlib.util
import ipaddress
import json
import logging
import os
import re
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator, Literal

import psycopg
from fastapi import APIRouter, Depends, FastAPI, Header, HTTPException, Query, Request, Response
from fastapi.datastructures import DefaultPlaceholder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from psycopg.rows import dict_row
from pydantic import BaseModel, Field, field_validator

# convert.py (à la racine du dépôt) fabrique les codes internes « 20… » à partir d'un nom.
_spec = importlib.util.spec_from_file_location("convert", Path(__file__).resolve().parent.parent / "convert.py")
convert = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(convert)


def _version() -> str:
    """Numéro de version, lu dans package.json : une seule source pour le front et l'API."""
    try:
        paquet = json.loads((Path(__file__).resolve().parent.parent / "package.json").read_text(encoding="utf-8"))
        return str(paquet.get("version") or "0.0.0")
    except (FileNotFoundError, ValueError):
        return "0.0.0"


VERSION = _version()
logger = logging.getLogger(__name__)
COLONNES = "ean, nom, volume, etat, nb, notes, photo, ajout"
DUREE_NOUVEAUTE = 30 * 86400


def _statut(prefixe: str) -> str:
    """Statut affiché : une « Nouveauté » de plus de 30 jours redevient « Active », sans tâche planifiée."""
    return (
        f"CASE WHEN {prefixe}status = 'Nouveauté' AND COALESCE({prefixe}nouveaute_depuis, 0) "
        f"< extract(epoch FROM now()) - {DUREE_NOUVEAUTE} THEN 'Active' ELSE {prefixe}status END"
    )


# Une canette de la collection affiche les informations de sa fiche du Wiki (nom, édition, volume,
# description, photo...). Ses propres valeurs ne servent que lorsque le Wiki n'en a pas
# (canette LOCAL-, fiche retirée, champ vide). État, quantité et notes restent personnels.
# Photo du Wiki montrée hors du Wiki (collection, échanges) : jamais celle d'une fiche refusée (#32), qui a pu
# l'être à cause de sa photo.
PHOTO_WIKI_VISIBLE = "(w.photo IS NOT NULL AND w.moderation <> 'refusee')"
# Compte en attente de suppression (#3, délai de grâce) : invisible des autres membres. Ses recherches ne comptent
# plus, ses doubles non plus, et aucun échange avec lui (même terminé) ni ses messages ne s'affichent.
# Compte bloqué par le propriétaire (BUG-06) : traité de même pour les doubles, les recherches et les mises en relation
# (il ne peut plus se connecter) ; ses conversations déjà ouvertes restent lisibles. Débloqué, tout redevient visible.
RECHERCHE_ACTIVE = (
    "NOT EXISTS (SELECT 1 FROM users ru WHERE ru.id = r.user_id AND (ru.suppression_prevue_le IS NOT NULL OR ru.bloque IS NOT NULL))"
)
DEUX_COMPTES_ACTIFS = (
    "NOT EXISTS (SELECT 1 FROM users ux WHERE ux.id IN (e.chercheur, e.possesseur) AND ux.suppression_prevue_le IS NOT NULL)"
)
# Codes d'une fiche (principal et secondaires) : « c.ean » est l'un d'eux. Forme indexable (P-API-01, 0.7.3) :
# l'ancienne « c.ean = fiche OR c.ean IN (…) » lisait toute la table collection pour chaque fiche.
def _parmi_codes(fiche: str) -> str:
    return f"c.ean = ANY (ARRAY(SELECT {fiche} UNION ALL SELECT k.ean FROM wiki_codes k WHERE k.fiche = {fiche}))"


# Compte « u » dont les doubles sont proposés aux autres : partage activé, ni suppression programmée ni blocage.
PARTAGE_ACTIF = "u.partage_doubles AND u.suppression_prevue_le IS NULL AND u.bloque IS NULL"


def _doubles_partages(fiche: str) -> str:
    """Lignes de collection en double (2 exemplaires ou plus) de cette fiche, sous l'un de ses codes, chez un compte
    qui partage ses doubles (D-03 : une seule écriture de la règle). S'utilise après « SELECT … »."""
    return (f"FROM collection c JOIN users u ON u.id = c.user_id AND {PARTAGE_ACTIF} "
            f"WHERE c.nb >= 2 AND {_parmi_codes(fiche)}")


COLONNES_COLLECTION = (
    "c.ean, COALESCE(NULLIF(w.nom, ''), c.nom) AS nom, c.pays_ajout, "
    "COALESCE(NULLIF(w.volume, ''), c.volume) AS volume, c.etat, c.nb, c.notes, c.ajout, "
    "CASE WHEN " + PHOTO_WIKI_VISIBLE + " THEN 'wiki-' || w.maj WHEN c.photo IS NOT NULL THEN c.maj END AS photo_version, "
    "COALESCE(" + PHOTO_WIKI_VISIBLE + ", false) AS photo_wiki, (w.ean IS NOT NULL) AS dans_wiki, "
    "COALESCE(w.description, '') AS description, "
    "COALESCE(NULLIF(w.categorie, ''), w.gamme, '') AS categorie, "
    "COALESCE(w.flavor, '') AS flavor, COALESCE(" + _statut("w.") + ", '') AS status, COALESCE(w.region, '') AS region, "
    "COALESCE(w.variante, '') AS variante, "
    # Réglage du compte, le même pour toutes ses lignes : lu par la jointure JOINTURE_COMPTE (une seule lecture
    # de users au lieu d'une sous-requête par ligne, P-API-06). Gardé dans chaque ligne : forme de /cans inchangée.
    "pu.partage_doubles AS partage_doubles, "
    "(SELECT COUNT(*) FROM recherches r WHERE r.fiche = w.ean AND " + RECHERCHE_ACTIVE + ") AS recherches"
)
JOINTURE_COMPTE = "JOIN users pu ON pu.id = c.user_id"
# Fiche du Wiki d'une ligne de collection : par son code, par la fiche dont c'est un code secondaire,
# ou par celle qui a remplacé ce code (wiki_exclus.vers).
JOINTURE_WIKI = (
    "LEFT JOIN wiki w ON w.ean = COALESCE((SELECT k.fiche FROM wiki_codes k WHERE k.ean = c.ean), "
    "(SELECT x.vers FROM wiki_exclus x WHERE x.ean = c.ean), c.ean)"
)
DUREE_CODE, ESSAIS_MAX, DEMANDES_MAX = 600, 5, 5
# Sessions (issue #4, voir « Sessions » dans le README) : expiration glissante après 30 jours sans utilisation,
# 90 jours au plus après la connexion, jeton renouvelé une fois par jour d'usage. L'ancien jeton reste
# valable quelques minutes après son remplacement (requêtes déjà parties, autre onglet).
INACTIVITE_SESSION, DUREE_MAX_SESSION = 30 * 86400, 90 * 86400
ROTATION_SESSION, GRACE_ROTATION = 86400, 600
PROLONGATION_MIN = 3600  # une session n'est réécrite en base qu'une fois par heure d'usage au plus
FENETRE_DEMANDES = 3600
DEMANDES_MAX_IP, VERIFICATIONS_MAX_IP = 20, 60  # par IP et par heure ; SM_DEMANDES_MAX_IP, SM_VERIFICATIONS_MAX_IP
# Limites complémentaires (issue #2). Voir « Limites anti-abus » dans le README pour les seuils et le déblocage.
FENETRE_JOUR = 86400
DEMANDES_MAX_IP_JOUR = 60  # demandes de code par IP sur 24 h ; SM_DEMANDES_MAX_IP(_JOUR) pour l'heure et le jour
COMPTES_MAX_IP_JOUR = 5  # nouveaux comptes par IP sur 24 h ; SM_COMPTES_MAX_IP_JOUR
DEMANDES_MAX_HEURE, COMPTES_MAX_HEURE = 300, 30  # tous visiteurs confondus ; SM_DEMANDES_MAX_HEURE, SM_COMPTES_MAX_HEURE
INSCRIPTIONS_LIMITEES = "inscriptions limitées"
DUREE_EMPREINTES_IP = 395 * 86400  # 13 mois : durée de conservation annoncée dans la politique de confidentialité
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
# Les photos sont stockées en data URL ; seuls ces formats sont servis par /wiki/{ean}/photo.
PHOTO_RE = re.compile(r"^data:(image/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$")
CODE_LOCAL_RE = re.compile(r"^LOCAL-[A-Z0-9]{1,40}$")
# Préfixe GS1 « 20 » (usage interne) : codes inventés pour les fiches du Wiki dont on ignore le vrai
# code-barres (voir convert.py). Aucun produit du commerce ne le porte.
CODE_INTERNE_RE = re.compile(r"^20[0-9]{11}$")


def _photo_valide(photo: str) -> bool:
    m = PHOTO_RE.match(photo)
    if not m:
        return False
    try:
        base64.b64decode(m.group(2), validate=True)
    except (binascii.Error, ValueError):
        return False
    return True


# Début de mot : début du nom, ou lettre précédée d'un espace, tiret, barre, point ou parenthèse.
DEBUT_MOT_RE = re.compile(r"(^|[\s\-/.(\[])(\w)")


# Fiches normalisées (issue #5, voir « Champs d'une fiche » dans le README). Mêmes listes que src/categories.ts
# (un test vérifie qu'elles restent identiques).
CATEGORIES = ("Original", "Ultra", "Juiced", "Reserve", "Special", "Java", "Killer Brew", "Rehab", "Nitro", "Water",
              "Asia")
REGIONS = ("Global", "US", "Canada", "Europe", "Europe/Aus", "US/Global", "Japan")
VARIANTES = ("Standard", "Zero Sugar", "Shot", "Édition limitée", "Collaboration")
SAVEUR_MAX = 60
VOLUME_RE = re.compile(r"^\s*(\d{2,4})(?:[.,]\d+)?\s*(ml|oz|fl\.?\s*oz)?\s*$", re.IGNORECASE)
VOLUME_NORMAL_RE = re.compile(r"^\d{2,4} ml$")


def normaliser_volume(texte: str) -> str | None:
    """« 500 », « 500ml », « 16 oz » → « 500 ml » / « 473 ml » ; chaîne vide gardée ; None si illisible."""
    if not texte.strip():
        return ""
    m = VOLUME_RE.match(texte)
    if not m:
        return None
    n = int(m.group(1))
    if m.group(2) and m.group(2).lower() != "ml":
        n = round(n * 29.5735)  # once liquide américaine
    return f"{n} ml" if 50 <= n <= 3000 else None


def _valeur_controlee(valeur: str, permises: tuple[str, ...], champ: str) -> str:
    valeur = valeur.strip()
    if valeur and valeur not in permises:
        raise ValueError(f"{champ} inconnu(e) : {valeur}")
    return valeur


def _a_reprendre(r: dict) -> list[str]:
    """Champs d'une fiche ancienne hors des valeurs contrôlées (à corriger par le propriétaire)."""
    champs = []
    if r["volume"] and not VOLUME_NORMAL_RE.match(r["volume"]):
        champs.append("volume")
    if len(r["flavor"]) > SAVEUR_MAX:
        champs.append("saveur")
    if (r["categorie"] or r["gamme"]) and (r["categorie"] or r["gamme"]) not in CATEGORIES:
        champs.append("catégorie")
    if r["region"] and r["region"] not in REGIONS:
        champs.append("pays")
    return champs


class ChampsControles(BaseModel):
    """Volume en ml, saveur courte, gamme, pays et variante pris dans leurs listes (fiche, proposition)."""

    @field_validator("volume", check_fields=False)
    @classmethod
    def volume_normalise(cls, volume: str) -> str:
        v = normaliser_volume(volume)
        if v is None:
            raise ValueError("volume attendu en ml, entre 50 et 3000 (ex. : 500)")
        return v

    @field_validator("flavor", check_fields=False)
    @classmethod
    def saveur_courte(cls, flavor: str) -> str:
        flavor = " ".join(flavor.split())
        if len(flavor) > SAVEUR_MAX:
            raise ValueError(f"saveur trop longue ({SAVEUR_MAX} caractères au plus) : la description sert aux détails")
        return flavor

    @field_validator("categorie", check_fields=False)
    @classmethod
    def categorie_connue(cls, categorie: str) -> str:
        return _valeur_controlee(categorie, CATEGORIES, "catégorie")

    @field_validator("region", check_fields=False)
    @classmethod
    def region_connue(cls, region: str) -> str:
        return _valeur_controlee(region, REGIONS, "pays")

    @field_validator("variante", check_fields=False)
    @classmethod
    def variante_connue(cls, variante: str) -> str:
        return _valeur_controlee(variante, VARIANTES, "variante")


def formater_nom(nom: str) -> str:
    """Nom d'un produit : espaces superflus retirés et majuscule à chaque mot.

    Seule la première lettre de chaque mot change : « vr46 » devient « Vr46 », mais « USA » reste « USA ».
    """
    nom = " ".join(nom.split())
    return DEBUT_MOT_RE.sub(lambda m: m.group(1) + m.group(2).upper(), nom)


def _normaliser_code(code: str) -> str | None:
    """Forme canonique d'un code-barres : UPC-A complété à 13 chiffres, EAN-8 inchangé ; None si invalide."""
    if CODE_LOCAL_RE.match(code):
        return code
    if not re.fullmatch(r"[0-9]{8}|[0-9]{12,13}", code):
        return None
    total = sum(int(c) * (3 if i % 2 == 0 else 1) for i, c in enumerate(reversed(code[:-1])))
    if (10 - total % 10) % 10 != int(code[-1]):
        return None
    return f"0{code}" if len(code) == 12 else code

# Migrations versionnées et SQL de schéma : api/_sm/migrations.py (lot 6, étape 1). Import relatif pour
# « api.index » (tests, uvicorn, scripts) ; import direct quand Vercel charge index.py seul (api/ dans sys.path).
try:
    from ._sm import fusion
    from ._sm.migrations import CHAMPS, FICHES_MANQUANTES, MIGRATIONS
except ImportError:
    from _sm import fusion  # type: ignore[no-redef]
    from _sm.migrations import CHAMPS, FICHES_MANQUANTES, MIGRATIONS  # type: ignore[no-redef]
# « wiki » est le catalogue partagé : une fiche par EAN, sans propriétaire ni donnée de collection
# (ni quantité, ni état, ni notes). Il est rempli à l'ajout d'une canette ; à la première création de
# la table, il est amorcé depuis les collections existantes.
# « canettes » est la table historique (collection unique) : scripts/importer_collection.py y écrit encore,
# et elle est reprise dans la collection de OWNER_EMAIL à sa toute première connexion.


class Canette(BaseModel):
    ean: str = Field(min_length=1, max_length=64)
    nom: str = Field(default="", max_length=200)
    volume: str = Field(default="", max_length=40)
    categorie: str = Field(default="", max_length=80)
    flavor: str = Field(default="", max_length=200)
    status: Literal["", "Active", "Stop", "Nouveauté"] = ""
    region: str = Field(default="", max_length=80)
    variante: str = Field(default="", max_length=40)
    etat: str = Field(default="", max_length=40)
    nb: int = Field(default=1, ge=1, le=9999)
    notes: str = Field(default="", max_length=4000)
    photo: str | None = Field(default=None, max_length=300_000)
    ajout: str = ""
    pays_ajout: str = Field(default="", max_length=80)

    @field_validator("photo")
    @classmethod
    def verifier_photo(cls, photo: str | None) -> str | None:
        if photo is not None and not _photo_valide(photo):
            raise ValueError("format de photo refusé")
        return photo

    @field_validator("nom")
    @classmethod
    def formater(cls, nom: str) -> str:
        return formater_nom(nom)

    @field_validator("volume")
    @classmethod
    def volume_normalise(cls, volume: str) -> str:
        """Ajout depuis la collection : volume mis au format « 500 ml » s'il est lisible, gardé sinon."""
        v = normaliser_volume(volume)
        return volume.strip() if v is None else v

    @field_validator("variante")
    @classmethod
    def variante_connue(cls, variante: str) -> str:
        return variante.strip() if variante.strip() in VARIANTES else ""


class FicheWiki(ChampsControles):
    """Champs d'une fiche du Wiki modifiables par le propriétaire."""

    ean: str | None = Field(default=None, min_length=1, max_length=64)
    nom: str = Field(default="", max_length=200)
    volume: str = Field(default="", max_length=40)
    categorie: str = Field(default="", max_length=80)
    flavor: str = Field(default="", max_length=200)
    status: Literal["", "Active", "Stop", "Nouveauté"] = ""
    region: str = Field(default="", max_length=80)
    variante: str = Field(default="", max_length=40)
    description: str = Field(default="", max_length=4000)

    @field_validator("nom")
    @classmethod
    def formater(cls, nom: str) -> str:
        return formater_nom(nom)


class CodeBarres(BaseModel):
    ean: str = Field(min_length=1, max_length=64)


class PhotoFiche(BaseModel):
    photo: str = Field(max_length=300_000)


class Signalement(BaseModel):
    """Erreur signalée sur une fiche du Wiki ; le motif est transmis sans lien avec le compte."""

    motif: str = Field(min_length=3, max_length=500)

    @field_validator("motif")
    @classmethod
    def nettoyer(cls, motif: str) -> str:
        motif = " ".join(motif.split())
        if len(motif) < 3:
            raise ValueError("motif trop court")
        return motif


class Proposition(ChampsControles):
    """Canette proposée au catalogue par un membre, sans l'ajouter à sa collection."""

    ean: str = Field(default="", max_length=64)
    nom: str = Field(min_length=1, max_length=200)
    volume: str = Field(default="", max_length=40)
    categorie: str = Field(default="", max_length=80)
    flavor: str = Field(default="", max_length=200)
    region: str = Field(default="", max_length=80)
    variante: str = Field(default="", max_length=40)
    photo: str | None = Field(default=None, max_length=300_000)
    # Envoyée après avoir vu les fiches proches : le membre confirme qu'il ne s'agit pas d'un doublon.
    confirmer_doublon: bool = False

    @field_validator("nom")
    @classmethod
    def formater(cls, nom: str) -> str:
        nom = formater_nom(nom)
        if not nom:
            raise ValueError("nom obligatoire")
        return nom

    @field_validator("photo")
    @classmethod
    def verifier_photo(cls, photo: str | None) -> str | None:
        if photo is not None and not _photo_valide(photo):
            raise ValueError("format de photo refusé")
        return photo


class Decision(BaseModel):
    """Décision du propriétaire sur une fiche à vérifier."""

    decision: Literal["acceptee", "refusee"]
    motif: str = Field(default="", max_length=500)


class Delta(BaseModel):
    delta: int = Field(ge=-99, le=99)
    # Quantité affichée quand l'utilisateur a décidé (SM-035) : le delta ne s'applique que si elle n'a pas changé.
    # Un double envoi, un renvoi ou deux requêtes simultanées ne comptent ainsi qu'une fois. Absent : comportement inchangé.
    attendu: int | None = Field(default=None, ge=1)


class AjoutExemplaire(BaseModel):
    attendu: int = Field(ge=1)
    ajout: str = Field(min_length=1, max_length=40)
    pays_ajout: str = Field(default="", max_length=80)
    photo: str | None = Field(default=None, max_length=300_000)

    @field_validator("photo")
    @classmethod
    def verifier_photo(cls, photo: str | None) -> str | None:
        if photo is not None and not _photo_valide(photo):
            raise ValueError("format de photo refusé")
        return photo


class Demande(BaseModel):
    email: str = Field(max_length=254)


class Verification(Demande):
    code: str = Field(min_length=6, max_length=6)


class Echange(BaseModel):
    echange: bool


class PreferencesCommunaute(BaseModel):
    partage_photos: bool
    nom_public: str = Field(default="", max_length=40)

    @field_validator("nom_public")
    @classmethod
    def pseudo_normalise(cls, valeur: str) -> str:
        valeur = " ".join(valeur.split()).strip()
        if valeur and not re.fullmatch(r"[\wÀ-ÿ .'-]{2,40}", valeur):
            raise ValueError("pseudo invalide (2 à 40 caractères)")
        return valeur


class Message(BaseModel):
    texte: str = Field(min_length=1, max_length=1000)


MOTIFS_SIGNALEMENT_MEMBRE = ("Spam ou publicité", "Propos déplacés", "Arnaque ou tentative de vente", "Autre")


class SignalementMembre(BaseModel):
    motif: str
    detail: str = Field(default="", max_length=500)

    @field_validator("motif")
    @classmethod
    def _motif_connu(cls, v: str) -> str:
        if v not in MOTIFS_SIGNALEMENT_MEMBRE:
            raise ValueError("motif inconnu")
        return v


class Vidage(BaseModel):
    """Confirmation explicite du vidage de la collection."""
    confirmation: Literal["vider"]


class Suppression(BaseModel):
    """Confirmation explicite : l'adresse du compte, saisie par l'utilisateur."""
    confirmation: str = Field(max_length=254)


# --- base --------------------------------------------------------------------

_schema_pret = False


def _url() -> str:
    url = os.environ.get("DATABASE_URL") or os.environ.get("POSTGRES_URL")
    if not url:
        raise HTTPException(503, "DATABASE_URL non configurée")
    return url


def appliquer_migrations(cx: psycopg.Connection) -> list[int]:
    """Applique les migrations manquantes, dans une seule transaction que l'appelant valide."""
    cx.execute("SELECT pg_advisory_xact_lock(7305)")
    cx.execute("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, appliquee TEXT NOT NULL)")
    faites = {r["version"] for r in cx.execute("SELECT version FROM schema_migrations").fetchall()}
    appliquees = []
    for version, sql in MIGRATIONS:
        if version not in faites:
            cx.execute(sql)
            cx.execute("INSERT INTO schema_migrations (version, appliquee) VALUES (%s, %s)", (version, maintenant()))
            appliquees.append(version)
    return appliquees


def _verifier_schema(cx: psycopg.Connection) -> None:
    """Lecture seule, une fois par instance : l'API ne modifie jamais le schéma au démarrage."""
    global _schema_pret
    if _schema_pret:
        return
    existe = cx.execute("SELECT to_regclass('schema_migrations') AS t").fetchone()["t"]
    version = 0
    if existe:
        version = cx.execute("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations").fetchone()["v"]
    cx.commit()
    if version < MIGRATIONS[-1][0]:
        # Déploiement Preview de Vercel : l'API ne se met elle-même à jour que si SM_MIGRATION_AUTO=1 (Preview
        # sur une base de test). Sinon, et toujours en production, le schéma ne change que par le script : une
        # Preview qui partage la base de production ne doit pas la migrer avant le déploiement du code qui va avec.
        if os.environ.get("VERCEL_ENV") == "preview" and os.environ.get("SM_MIGRATION_AUTO") == "1":
            with cx.transaction():
                appliquees = appliquer_migrations(cx)
            logger.warning("Preview (SM_MIGRATION_AUTO=1) : migrations appliquées automatiquement %s", appliquees)
        else:
            logger.error("Schéma en version %d, attendu %d : lancer scripts/migrer_schema.py", version, MIGRATIONS[-1][0])
            raise HTTPException(503, "Base de données à mettre à jour.")
    _schema_pret = True


def connecter() -> psycopg.Connection:
    try:
        return psycopg.connect(
            _url(), row_factory=dict_row, prepare_threshold=None, connect_timeout=10,
        )
    except psycopg.OperationalError as exc:
        logger.warning("Connexion PostgreSQL impossible (%s)", type(exc).__name__)
        detail = "Connexion PostgreSQL impossible. Vérifie DATABASE_URL et l'accès à Neon."
        if "password authentication failed" in str(exc).lower():
            detail = "Identifiants PostgreSQL refusés. Actualise DATABASE_URL depuis Neon."
        raise HTTPException(503, detail) from None


@contextmanager
def base() -> Iterator[psycopg.Connection]:
    with connecter() as cx:
        _verifier_schema(cx)
        yield cx


def maintenant() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())


# --- e-mail et sessions --------------------------------------------------------


def _secret() -> bytes:
    s = os.environ.get("SESSION_SECRET", "")
    if not s:
        raise HTTPException(503, "SESSION_SECRET non configuré")
    return s.encode()


def _hash_code(email: str, code: str) -> str:
    return hmac.new(_secret(), f"{email}:{code}".encode(), hashlib.sha256).hexdigest()


def _hash_session(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _adresse_ip(request: Request) -> str | None:
    candidates = [
        request.headers.get("x-real-ip", ""),
        request.headers.get("x-forwarded-for", "").split(",", 1)[0].strip(),
        request.client.host if request.client else "",
    ]
    for candidate in candidates:
        try:
            adresse = ipaddress.ip_address(candidate)
        except ValueError:
            continue
        if isinstance(adresse, ipaddress.IPv6Address) and adresse.ipv4_mapped:
            adresse = adresse.ipv4_mapped
        return str(adresse)
    return None


def _empreinte_ip(adresse: str) -> str:
    return hmac.new(_secret(), f"unique-ip:{adresse}".encode(), hashlib.sha256).hexdigest()


def _empreinte_adresse(email: str) -> str | None:
    """Empreinte HMAC d'une adresse e-mail bloquée (BUG-02) ; None si SM_SECRET_ADRESSES n'est pas configuré.

    Secret distinct de SESSION_SECRET : les empreintes sont gardées sans limite de durée, et changer SESSION_SECRET
    ne doit pas les rendre inopérantes. Ce secret ne doit jamais changer une fois des empreintes enregistrées."""
    s = os.environ.get("SM_SECRET_ADRESSES", "")
    if not s:
        return None
    return hmac.new(s.encode(), f"adresse-bloquee:{email.strip().lower()}".encode(), hashlib.sha256).hexdigest()


def _adresse_bloquee(cx: psycopg.Connection, email: str) -> bool:
    """Compte bloqué, ou adresse d'un compte bloqué puis effacé (BUG-02)."""
    if cx.execute("SELECT 1 FROM users WHERE email = %s AND bloque IS NOT NULL", (email,)).fetchone():
        return True
    e = _empreinte_adresse(email)
    return e is not None and cx.execute("SELECT 1 FROM adresses_bloquees WHERE empreinte = %s", (e,)).fetchone() is not None


def _adresse_limitee(adresse: str) -> str:
    """Adresse retenue pour les limites : un abonné IPv6 dispose en général d'un /64 entier."""
    if ":" in adresse:
        return str(ipaddress.ip_network(f"{adresse}/64", strict=False).network_address)
    return adresse


def _cle_limite(action: str, adresse: str | None = None) -> str:
    """Clé HMAC d'un compteur : par IP, ou globale (sans adresse). L'IP n'est jamais stockée en clair."""
    sujet = f"limite-ip:{action}:{_adresse_limitee(adresse)}" if adresse else f"limite-globale:{action}"
    return hmac.new(_secret(), sujet.encode(), hashlib.sha256).hexdigest()


def _compter(
    cx: psycopg.Connection, cle: str, maximum: int, fenetre: int, now: int,
    detail: str = "trop de tentatives", consommer: bool = True,
) -> None:
    """Compteur à fenêtre fixe : 429 au-delà du maximum.

    Sans « consommer », vérifie seulement qu'il reste de la place (l'appel sera compté s'il aboutit).
    """
    expiree = now - fenetre
    if consommer:
        n = cx.execute(
            """INSERT INTO limites_ip (cle, debut, n) VALUES (%s, %s, 1)
               ON CONFLICT (cle) DO UPDATE SET
                 n = CASE WHEN limites_ip.debut <= %s THEN 1 ELSE limites_ip.n + 1 END,
                 debut = CASE WHEN limites_ip.debut <= %s THEN EXCLUDED.debut ELSE limites_ip.debut END
               RETURNING n, debut""",
            (cle, now, expiree, expiree),
        ).fetchone()
        cx.commit()  # le compteur doit survivre au 429 qui suit
        depasse = n["n"] > maximum
    else:
        n = cx.execute("SELECT n, debut FROM limites_ip WHERE cle = %s AND debut > %s", (cle, expiree)).fetchone()
        depasse = bool(n) and n["n"] >= maximum
    if depasse:
        raise _trop_de_tentatives(n["debut"] + fenetre - now, detail)


def _limiter_ip(
    cx: psycopg.Connection, request: Request, action: str, maximum: int, now: int,
    fenetre: int = FENETRE_DEMANDES, detail: str = "trop de tentatives", consommer: bool = True,
) -> None:
    """Compte l'appel pour cette IP (fenêtre fixe, une heure par défaut) et répond 429 au-delà du maximum."""
    adresse = _adresse_ip(request)
    if adresse:
        _compter(cx, _cle_limite(action, adresse), maximum, fenetre, now, detail, consommer)


def _seuil(nom: str, defaut: int) -> int:
    """Seuil global réglable sans changer le code (variable d'environnement), sinon valeur par défaut."""
    try:
        return max(1, int(os.environ.get(nom, "")))
    except ValueError:
        return defaut


def _trop_de_tentatives(attente: int, detail: str = "trop de tentatives") -> HTTPException:
    """429 commun à toutes les limites, avec le délai réel avant de pouvoir réessayer."""
    return HTTPException(429, detail, headers={"Retry-After": str(max(1, attente))})


def _url_site() -> str:
    """Adresse publique du site, pour les liens et images du mail (une image de mail doit être en ligne)."""
    return (os.environ.get("SITE_URL") or "https://stackmonsters.fr").rstrip("/")


def mail_code_html(code: str) -> str:
    """Mail du code de connexion, dans le style du site : fond noir, vert lumineux, code en grand.

    HTML d'e-mail : mise en page en tableaux et styles sur chaque balise (Gmail et Outlook ignorent
    les feuilles de style), polices de repli, image PNG en ligne (le SVG n'est pas affiché par Gmail).
    """
    site = _url_site()
    chiffres = "".join(
        f'<td style="padding:0 2px"><div style="width:34px;height:50px;line-height:50px;border:2px solid #9EE818;'
        f'border-radius:11px;background:#050603;color:#C6FF4D;font:700 28px/50px Arial,Helvetica,sans-serif;'
        f'text-align:center">{c}</div></td>'
        for c in code
    )
    return f"""<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark light"><meta name="supported-color-schemes" content="dark light">
<title>Ton code StackMonsters</title></head>
<body style="margin:0;padding:0;background:#000000">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">Ton code {code} est valable 10 minutes.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#000000">
<tr><td align="center" style="padding:24px 8px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
    style="max-width:480px;background:#0B0D08;border:1px solid #2E3A12;border-radius:22px">
    <tr><td align="center" style="padding:28px 12px 8px">
      <img src="{site}/images/logo-mail.png" width="64" height="64" alt="" style="display:block;border:0">
      <div style="margin-top:12px;font:700 20px Arial,Helvetica,sans-serif;letter-spacing:3px;color:#F2F4EC">
        STACK<span style="color:#9EE818">MONSTERS</span></div>
    </td></tr>
    <tr><td align="center" style="padding:20px 12px 4px">
      <div style="font:italic 700 24px Arial,Helvetica,sans-serif;color:#F2F4EC">Ton code de
        <span style="color:#9EE818">connexion.</span></div>
      <div style="width:160px;height:3px;margin:14px auto 0;background:#9EE818;border-radius:3px"></div>
    </td></tr>
    <tr><td align="center" style="padding:24px 4px 8px">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>{chiffres}</tr></table>
    </td></tr>
    <tr><td align="center" style="padding:12px 28px 28px;font:15px/1.5 Arial,Helvetica,sans-serif;color:#9AA394">
      Saisis-le dans l'application. Il est valable <b style="color:#F2F4EC">10&nbsp;minutes</b>.
    </td></tr>
    <tr><td style="padding:0 28px"><div style="height:1px;background:#2E3A12"></div></td></tr>
    <tr><td align="center" style="padding:18px 28px 28px;font:12px/1.6 Arial,Helvetica,sans-serif;color:#9AA394">
      Si tu n'es pas à l'origine de cette demande, ignore ce message&nbsp;: personne ne peut se connecter sans ce code.<br>
      <a href="{site}" style="color:#9EE818;text-decoration:none">{site.removeprefix("https://")}</a>
    </td></tr>
  </table>
</td></tr></table>
</body></html>"""


def envoyer_code(email: str, code: str) -> None:
    cle = os.environ.get("RESEND_API_KEY")
    if not cle:
        if os.environ.get("AUTH_DEV") == "1":
            print(f"[dev] code de connexion pour {email} : {code}", flush=True)
            return
        raise HTTPException(503, "envoi d'e-mail non configuré")
    corps = {
        "from": os.environ.get("MAIL_FROM", "StackMonsters <onboarding@resend.dev>"),
        "to": [email],
        "subject": f"Ton code StackMonsters : {code}",
        "text": f"Ton code de connexion : {code}\nIl est valable 10 minutes. Si tu n'es pas à l'origine de cette demande, ignore ce message.",
        "html": mail_code_html(code),
    }
    req = urllib.request.Request(
        "https://api.resend.com/emails", data=json.dumps(corps).encode(), method="POST",
        headers={"Authorization": f"Bearer {cle}", "Content-Type": "application/json", "User-Agent": "stackmonster/1"},
    )
    try:
        urllib.request.urlopen(req, timeout=10).close()
    except urllib.error.HTTPError as exc:
        logger.warning("Resend a refusé l'envoi du code (HTTP %d)", exc.code)
        if exc.code in (401, 403):
            raise HTTPException(
                503,
                "Configuration Resend invalide : vérifie RESEND_API_KEY et MAIL_FROM. "
                "L'expéditeur onboarding@resend.dev ne livre qu'à l'adresse du compte Resend.",
            ) from None
        if exc.code == 422:
            raise HTTPException(422, "Adresse e-mail refusée par le fournisseur.") from None
        raise HTTPException(502, "Le fournisseur d'e-mail a refusé l'envoi.") from None
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        logger.warning("Service Resend injoignable (%s)", type(exc).__name__)
        raise HTTPException(502, "envoi d'e-mail impossible") from None


def _est_proprietaire(email: str) -> bool:
    proprio = os.environ.get("OWNER_EMAIL", "").strip().lower()
    return bool(proprio) and email == proprio


def _jeton(authorization: str | None) -> str:
    return (authorization or "").removeprefix("Bearer ").strip()


# utilisateur() et connexion() lisent l'en-tête Authorization dans la requête plutôt que par Header() : même valeur,
# mais FastAPI n'a plus à construire un champ Pydantic par route pour cet en-tête (P-API-05, démarrage à froid).
def connexion(request: Request) -> Iterator[psycopg.Connection]:
    """Unique connexion d'une requête protégée ; sans jeton, la base n'est même pas contactée."""
    if not _jeton(request.headers.get("authorization")):
        raise HTTPException(401, "connexion requise")
    with base() as cx:
        yield cx


def connexion_publique() -> Iterator[psycopg.Connection]:
    """Connexion en lecture pour les routes publiques ; aucun jeton de session n'est requis."""
    with base() as cx:
        yield cx


# Routes ouvertes à un compte en attente de suppression (#3) : savoir qu'il l'est, annuler, se déconnecter.
ROUTES_PENDANT_LA_SUPPRESSION = frozenset({"moi", "annuler_suppression", "deconnexion", "deconnexion_partout", "renouveler"})
SUPPRESSION_PROGRAMMEE = "suppression du compte programmée"


def utilisateur(
    request: Request, cx: psycopg.Connection = Depends(connexion),
) -> dict:
    h, now = _hash_session(_jeton(request.headers.get("authorization"))), int(time.time())
    # Un compte dont la date d'effacement est passée n'a plus de session valable (la purge suit).
    u = cx.execute(
        "SELECT u.id, u.email, u.suppression_prevue_le, s.expire, s.cree, s.emis, s.remplacee FROM sessions s "
        "JOIN users u ON u.id = s.user_id WHERE s.hash = %s AND s.expire > %s AND u.bloque IS NULL "
        "AND (u.suppression_prevue_le IS NULL OR u.suppression_prevue_le > now())", (h, now),
    ).fetchone()
    if u and u["remplacee"] is None:
        # Expiration glissante : chaque usage repousse l'échéance, sans dépasser le plafond depuis la connexion.
        echeance = _echeance_session(u["cree"], now)
        if echeance - u["expire"] >= PROLONGATION_MIN:
            cx.execute("UPDATE sessions SET expire = %s WHERE hash = %s", (echeance, h))
    cx.commit()  # les routes ouvrent ensuite leur propre transaction
    if u:
        # Compte en attente de suppression : tout le reste est refusé côté serveur (403), quel que soit le client.
        route = getattr(request.scope.get("endpoint"), "__name__", "")
        if u["suppression_prevue_le"] is not None and route not in ROUTES_PENDANT_LA_SUPPRESSION:
            raise HTTPException(403, SUPPRESSION_PROGRAMMEE)
        return {"id": u["id"], "email": u["email"], "hash": h, "cree": u["cree"], "emis": u["emis"],
                "remplacee": u["remplacee"], "suppression_prevue_le": u["suppression_prevue_le"],
                "proprietaire": _est_proprietaire(u["email"])}
    raise HTTPException(401, "connexion requise")


def _echeance_session(cree: int, now: int) -> int:
    return min(now + INACTIVITE_SESSION, cree + DUREE_MAX_SESSION)


def _ouvrir_session(cx: psycopg.Connection, user_id: int, cree: int, now: int) -> str:
    """Crée un jeton ; seule son empreinte est stockée."""
    token = secrets.token_urlsafe(32)
    cx.execute("INSERT INTO sessions (hash, user_id, expire, cree, emis) VALUES (%s, %s, %s, %s, %s)",
               (_hash_session(token), user_id, _echeance_session(cree, now), cree, now))
    return token


class Routeur(APIRouter):
    """Routeur sans response_model déduit des annotations de retour (P-API-04).

    Par défaut, FastAPI transforme chaque « -> dict » ou « -> list[...] » en modèle Pydantic (TypeAdapter construit à
    l'import, puis validation et sérialisation de chaque réponse). Les routes renvoient déjà du JSON simple (dict,
    list, str, int, bool, None ; les dates passent par _date_iso) : la sérialisation par défaut donne le même JSON,
    pour un démarrage à froid plus court. Un response_model explicite reste possible route par route.
    """

    def add_api_route(self, path: str, endpoint, **kw) -> None:  # noqa: ANN001
        if isinstance(kw.get("response_model"), DefaultPlaceholder):
            kw["response_model"] = None
        super().add_api_route(path, endpoint, **kw)


# --- routes publiques : connexion ----------------------------------------------

auth = Routeur(prefix="/auth")


@auth.post("/demande")
def demande(d: Demande, request: Request) -> dict:
    email = d.email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(422, "adresse invalide")
    now = int(time.time())
    code = f"{secrets.randbelow(10**6):06d}"
    with base() as cx:
        # Mêmes limites que l'adresse ait un compte ou non : la réponse ne révèle rien.
        _limiter_ip(cx, request, "demande", _seuil("SM_DEMANDES_MAX_IP", DEMANDES_MAX_IP), now)
        _limiter_ip(cx, request, "demande-jour", _seuil("SM_DEMANDES_MAX_IP_JOUR", DEMANDES_MAX_IP_JOUR), now, FENETRE_JOUR)
        _compter(cx, _cle_limite("demande"), _seuil("SM_DEMANDES_MAX_HEURE", DEMANDES_MAX_HEURE), FENETRE_DEMANDES, now)
        cx.execute("DELETE FROM limites_ip WHERE debut <= %s", (now - FENETRE_JOUR,))
        # Un code expiré compte encore dans la limite : il n'est purgé qu'une fois la fenêtre passée.
        cx.execute("DELETE FROM codes WHERE cree <= %s", (now - FENETRE_DEMANDES,))
        cx.execute("DELETE FROM sessions WHERE expire < %s", (now,))
        cx.execute("DELETE FROM connexions_uniques WHERE premiere_connexion < %s", (now - DUREE_EMPREINTES_IP,))
        recentes = cx.execute(
            "SELECT COUNT(*) AS n, MIN(cree) AS premiere FROM codes WHERE email = %s AND cree > %s",
            (email, now - FENETRE_DEMANDES),
        ).fetchone()
        if recentes["n"] >= DEMANDES_MAX:
            raise _trop_de_tentatives(recentes["premiere"] + FENETRE_DEMANDES - now)
        if _adresse_bloquee(cx, email):
            return {"ok": True}  # compte bloqué : aucun code, et la réponse ne le révèle pas
        code_row = cx.execute(
            "INSERT INTO codes (email, hash, expire, cree) VALUES (%s, %s, %s, %s) RETURNING id",
            (email, _hash_code(email, code), now + DUREE_CODE, now),
        ).fetchone()
    try:
        envoyer_code(email, code)
    except HTTPException:
        with base() as cx:
            cx.execute("DELETE FROM codes WHERE id = %s", (code_row["id"],))
        raise
    return {"ok": True}  # même réponse que l'adresse existe ou non


@auth.post("/verification")
def verification(v: Verification, request: Request) -> dict:
    email, now = v.email.strip().lower(), int(time.time())
    with base() as cx:
        # Avant de consommer un essai : une IP bloquée ne peut pas épuiser les essais d'un autre compte.
        _limiter_ip(cx, request, "verification", _seuil("SM_VERIFICATIONS_MAX_IP", VERIFICATIONS_MAX_IP), now)
        # Vérification et incrément en une seule requête : des appels simultanés ne dépassent pas la limite.
        c = cx.execute(
            "UPDATE codes SET essais = essais + 1 WHERE essais < %s AND id = ("
            "SELECT id FROM codes WHERE email = %s AND expire > %s ORDER BY id DESC LIMIT 1"
            ") RETURNING id, hash",
            (ESSAIS_MAX, email, now),
        ).fetchone()
        cx.commit()  # le compteur d'essais doit survivre à l'erreur qui suit
        if not c:
            raise HTTPException(401, "code invalide ou expiré")
        if not hmac.compare_digest(c["hash"], _hash_code(email, v.code)):
            raise HTTPException(401, "code invalide ou expiré")
        if _adresse_bloquee(cx, email):
            raise HTTPException(403, "compte bloqué")
        # Délai de grâce écoulé, purge pas encore passée : l'effacement a lieu maintenant, puis la connexion crée un
        # nouveau compte vide. Pendant le délai, la ligne existe : c'est une reconnexion (jamais de doublon).
        expire = cx.execute("SELECT id FROM users WHERE email = %s AND suppression_prevue_le <= now() FOR UPDATE",
                            (email,)).fetchone()
        if expire:
            _effacer_compte(cx, expire["id"], email)
        if not cx.execute("SELECT 1 FROM users WHERE email = %s", (email,)).fetchone():
            # Création de compte : limitée seulement ici, une fois le code validé. Seul le titulaire de
            # l'adresse apprend qu'elle n'avait pas de compte ; le code reste utilisable jusqu'à expiration.
            comptes_heure = _seuil("SM_COMPTES_MAX_HEURE", COMPTES_MAX_HEURE)
            comptes_ip = _seuil("SM_COMPTES_MAX_IP_JOUR", COMPTES_MAX_IP_JOUR)
            _limiter_ip(cx, request, "compte", comptes_ip, now, FENETRE_JOUR, INSCRIPTIONS_LIMITEES, False)
            _compter(cx, _cle_limite("compte"), comptes_heure, FENETRE_DEMANDES, now, INSCRIPTIONS_LIMITEES, False)
            _limiter_ip(cx, request, "compte", comptes_ip, now, FENETRE_JOUR, INSCRIPTIONS_LIMITEES)
            _compter(cx, _cle_limite("compte"), comptes_heure, FENETRE_DEMANDES, now, INSCRIPTIONS_LIMITEES)
        cx.execute("DELETE FROM codes WHERE email = %s", (email,))
        # Nouveau compte : le message d'accueil (#34) lui reste à montrer.
        u = cx.execute("INSERT INTO users (email, cree, accueil_vu) VALUES (%s, %s, false) "
                       "ON CONFLICT (email) DO NOTHING RETURNING id", (email, now)).fetchone()
        if u:
            # Pseudonyme neutre généré automatiquement : aucune adresse e-mail n'est exposée dans la communauté.
            cx.execute("UPDATE users SET nom_public = 'Collectionneur ' || id::text WHERE id = %s", (u["id"],))
            if _est_proprietaire(email):
                cx.execute(
                    f"INSERT INTO collection (user_id, {COLONNES}, maj) SELECT %s, {COLONNES}, maj FROM canettes ON CONFLICT DO NOTHING",
                    (u["id"],))
                cx.execute(FICHES_MANQUANTES)
        else:
            u = cx.execute("SELECT id FROM users WHERE email = %s", (email,)).fetchone()
        adresse = _adresse_ip(request)
        if adresse:
            cx.execute(
                "INSERT INTO connexions_uniques (ip_hash, premiere_connexion) VALUES (%s, %s) "
                "ON CONFLICT (ip_hash) DO NOTHING",
                (_empreinte_ip(adresse), now),
            )
        token = _ouvrir_session(cx, u["id"], now, now)
        prevue = cx.execute("SELECT suppression_prevue_le FROM users WHERE id = %s", (u["id"],)).fetchone()
    return {"token": token, "email": email, "suppression_prevue_le": _date_iso(prevue["suppression_prevue_le"])}


# --- routes protégées : la collection de l'utilisateur connecté -----------------

router = Routeur(dependencies=[Depends(utilisateur)])


@router.get("/auth/moi")
def moi(u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Compte connecté. Porte aussi ce que les Réglages affichent (P-F-02) : statut de propriétaire, version du
    service et nombre de canettes du compte, en une seule requête (avant : /health et /stats en plus)."""
    with cx.transaction():
        r = cx.execute(
            "SELECT partage_doubles, partage_photos, nom_public, (SELECT COUNT(*) FROM collection WHERE user_id = %s) AS nb_canettes "
            "FROM users WHERE id = %s", (u["id"], u["id"]),
        ).fetchone()
    return {"email": u["email"], "partage_doubles": r["partage_doubles"],
            "partage_photos": r["partage_photos"], "nom_public": r["nom_public"],
            "suppression_prevue_le": _date_iso(u["suppression_prevue_le"]),
            "proprietaire": u["proprietaire"], "version": VERSION, "references": r["nb_canettes"]}


@router.patch("/auth/partage-doubles")
def regler_partage_doubles(e: Echange, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Seul réglage du partage : activé, toutes les canettes du compte en 2 exemplaires ou plus comptent comme doubles."""
    with cx.transaction():
        cx.execute("UPDATE users SET partage_doubles = %s WHERE id = %s", (e.echange, u["id"]))
    return {"partage_doubles": e.echange}


@router.patch("/auth/communaute")
def regler_communaute(p: PreferencesCommunaute, u: dict = Depends(utilisateur),
                      cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Le partage des photos est permanent : seules les préférences de pseudonyme restent modifiables."""
    with cx.transaction():
        cx.execute("UPDATE users SET partage_photos = true, nom_public = %s WHERE id = %s",
                   (p.nom_public, u["id"]))
    return {"partage_photos": True, "nom_public": p.nom_public}


@router.post("/auth/renouveler")
def renouveler(u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Rotation : au plus une fois par jour, remplace le jeton par un nouveau (même date de connexion).

    Renvoie {"token": null} si le jeton est encore récent, ou s'il a déjà été remplacé.
    """
    now = int(time.time())
    if u["remplacee"] is not None or now - u["emis"] < ROTATION_SESSION:
        return {"token": None}
    with cx.transaction():
        # Condition sur « remplacee » : deux appels simultanés ne créent pas deux jetons.
        if not cx.execute(
            "UPDATE sessions SET remplacee = %s, expire = LEAST(expire, %s) WHERE hash = %s AND remplacee IS NULL "
            "RETURNING hash", (now, now + GRACE_ROTATION, u["hash"]),
        ).fetchone():
            return {"token": None}
        token = _ouvrir_session(cx, u["id"], u["cree"], now)
    return {"token": token}


@router.post("/auth/deconnexion", status_code=204)
def deconnexion(u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> None:
    with cx.transaction():
        cx.execute("DELETE FROM sessions WHERE hash = %s", (u["hash"],))


@router.post("/auth/deconnexion-partout", status_code=204)
def deconnexion_partout(u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> None:
    """Révoque toutes les sessions du compte, celle-ci comprise."""
    with cx.transaction():
        cx.execute("DELETE FROM sessions WHERE user_id = %s", (u["id"],))


SUPPRESSION_SIGNALEMENT = (
    "Un signalement te concernant est en cours d'examen : écris à contact@stackmonsters.fr pour supprimer ton compte."
)


DELAI_SUPPRESSION_JOURS = 30


def _date_iso(d) -> str | None:
    return d.isoformat() if d is not None else None


class EmpreinteImpossible(HTTPException):
    """Compte bloqué à effacer sans SM_SECRET_ADRESSES : l'effacement attend la configuration du secret."""

    def __init__(self) -> None:
        super().__init__(503, "SM_SECRET_ADRESSES non configuré : un compte bloqué ne peut pas encore être effacé")


def _effacer_compte(cx: psycopg.Connection, user_id: int, email: str) -> None:
    """Effacement définitif, dans la transaction de l'appelant : le compte, sa collection (photos et notes
    comprises), ses sessions, ses recherches, ses échanges et messages (ON DELETE CASCADE), et ses codes.

    Le Wiki, anonyme, est conservé : ses fiches n'ont aucun lien avec le compte.

    Compte bloqué (BUG-02) : l'empreinte HMAC de son adresse est gardée, sinon la même adresse se réinscrirait sans
    blocage. Sans SM_SECRET_ADRESSES, un compte bloqué n'est pas effacé (EmpreinteImpossible) : le blocage prime."""
    if cx.execute("SELECT 1 FROM users WHERE id = %s AND bloque IS NOT NULL", (user_id,)).fetchone():
        empreinte = _empreinte_adresse(email)
        if empreinte is None:
            raise EmpreinteImpossible()
        cx.execute("INSERT INTO adresses_bloquees (empreinte, depuis) VALUES (%s, now()) ON CONFLICT DO NOTHING",
                   (empreinte,))
    cx.execute("DELETE FROM codes WHERE email = %s", (email,))
    cx.execute("DELETE FROM users WHERE id = %s", (user_id,))


def purger_comptes(cx: psycopg.Connection) -> int:
    """Efface les comptes dont le délai de grâce est écoulé ; un compte par transaction. Idempotent : relancé, il ne
    trouve plus rien ; deux lancements simultanés ne se gênent pas (SKIP LOCKED). Jamais le compte propriétaire.

    BUG-01 (recette 0.7.1, décision option a) : l'effacement d'un compte est reporté tant qu'un signalement qu'il a
    écrit n'est pas traité, sinon la cascade effacerait le signalement et sa conversation avant l'examen. Le compte
    reste désactivé ; la purge suivante le reprend une fois le signalement traité."""
    effaces = 0
    while True:
        with cx.transaction():
            r = cx.execute(
                "SELECT id, email FROM users WHERE suppression_prevue_le <= now() AND email <> %s "
                "AND NOT EXISTS (SELECT 1 FROM signalements_membres s WHERE s.auteur = users.id AND s.traite IS NULL) "
                # BUG-02 : sans SM_SECRET_ADRESSES, un compte bloqué attend (son empreinte ne pourrait pas être gardée).
                "AND (bloque IS NULL OR %s) "
                "ORDER BY suppression_prevue_le, id LIMIT 1 FOR UPDATE SKIP LOCKED",
                (os.environ.get("OWNER_EMAIL", "").strip().lower(),  # "" : aucune adresse ne correspond
                 bool(os.environ.get("SM_SECRET_ADRESSES"))),
            ).fetchone()
            if r is None:
                return effaces
            _effacer_compte(cx, r["id"], r["email"])
            effaces += 1


@router.delete("/auth/compte")
def supprimer_compte(
    s: Suppression, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion),
) -> dict:
    """Programme l'effacement du compte dans 30 jours (#3, délai de grâce). Rien n'est effacé maintenant :

    le compte est désactivé (403 partout sauf pour annuler ou se déconnecter), toutes ses sessions sont révoquées,
    ses échanges en cours sont annulés, et les autres membres ne voient plus rien de lui. En se reconnectant d'ici
    là, le membre peut annuler. Au-delà, purger_comptes() fait l'effacement définitif (Vercel Cron, quotidien).
    """
    if u["proprietaire"]:  # il récupérerait la collection historique à sa prochaine connexion
        raise HTTPException(403, "le compte propriétaire ne peut pas être supprimé")
    if s.confirmation.strip().lower() != u["email"]:
        raise HTTPException(422, "confirmation différente de l'adresse du compte")
    with cx.transaction():
        # #3, décision d'Eleazar (option b) : un signalement non traité visant ce compte bloque la suppression, sinon
        # elle effacerait le signalement et sa preuve (cascade) avant l'examen du propriétaire.
        if cx.execute("SELECT 1 FROM signalements_membres WHERE signale = %s AND traite IS NULL LIMIT 1",
                      (u["id"],)).fetchone():
            raise HTTPException(409, SUPPRESSION_SIGNALEMENT)
        r = cx.execute(
            "UPDATE users SET suppression_prevue_le = COALESCE(suppression_prevue_le, now() + make_interval(days => %s)) "
            "WHERE id = %s RETURNING suppression_prevue_le", (DELAI_SUPPRESSION_JOURS, u["id"]),
        ).fetchone()
        cx.execute("DELETE FROM sessions WHERE user_id = %s", (u["id"],))
        cx.execute("DELETE FROM codes WHERE email = %s", (u["email"],))
        # Échanges non terminés : annulés (statut existant), l'autre membre n'attend plus de réponse. Ils le restent
        # si la suppression est annulée. Les échanges terminés ou fermés et les messages restent, masqués.
        cx.execute(
            "UPDATE echanges SET statut = 'annulee', maj = %s WHERE %s IN (chercheur, possesseur) "
            "AND statut IN ('signalee', 'demandee', 'acceptee')", (maintenant(), u["id"]),
        )
    return {"suppression_prevue_le": _date_iso(r["suppression_prevue_le"])}


@router.post("/auth/annuler-suppression")
def annuler_suppression(u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Le membre revenu pendant le délai garde son compte : tout redevient comme avant (sauf les échanges annulés
    lors de la demande). Sans effet si aucune suppression n'est programmée."""
    with cx.transaction():
        cx.execute("UPDATE users SET suppression_prevue_le = NULL WHERE id = %s AND suppression_prevue_le > now()",
                   (u["id"],))
    return {"suppression_prevue_le": None}


@router.get("/health")
def sante(u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    with cx.transaction():
        n = cx.execute("SELECT COUNT(*) AS n FROM collection WHERE user_id = %s", (u["id"],)).fetchone()["n"]
    return {"status": "ok", "version": VERSION, "references": n}


@router.get("/stats")
def statistiques(u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Chiffres globaux de l'application, réservés à OWNER_EMAIL (403 pour les autres)."""
    _reserve_au_proprietaire(u)
    with cx.transaction():
        n_users = cx.execute("SELECT COUNT(*) AS n FROM users").fetchone()["n"]
        t = cx.execute("SELECT COUNT(*) AS refs FROM collection").fetchone()
        n_connexions = cx.execute("SELECT COUNT(*) AS n FROM connexions_uniques").fetchone()["n"]
    return {"utilisateurs": n_users, "references": t["refs"], "connexions_uniques": n_connexions}


def _canette(cx: psycopg.Connection, user_id: int, ean: str) -> dict | None:
    """Canette de la collection d'un compte, complétée par sa fiche du Wiki."""
    return cx.execute(
        f"SELECT {COLONNES_COLLECTION} "
        f"FROM collection c {JOINTURE_COMPTE} {JOINTURE_WIKI} "
        "WHERE c.user_id = %s AND c.ean = %s",
        (user_id, ean),
    ).fetchone()


@router.get("/cans")
def liste(u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> list[dict]:
    with cx.transaction():
        return cx.execute(
            f"SELECT {COLONNES_COLLECTION} "
            f"FROM collection c {JOINTURE_COMPTE} {JOINTURE_WIKI} "
            "WHERE c.user_id = %s ORDER BY c.ajout DESC",
            (u["id"],),
        ).fetchall()


@router.get("/communaute")
def fil_communaute(cx: psycopg.Connection = Depends(connexion)) -> list[dict]:
    """Fil public : photos partagées par les membres, visibles sans compte, les plus récentes d'abord."""
    with cx.transaction():
        return cx.execute(
            "SELECT c.user_id, c.ean, COALESCE(NULLIF(w.nom, ''), c.nom) AS nom, c.ajout, "
            "u.nom_public, c.maj AS photo_version, "
            "(SELECT COUNT(*) FROM communaute_likes l WHERE l.auteur_id = c.user_id AND l.ean = c.ean) AS aime_count "
            "FROM collection c JOIN users u ON u.id = c.user_id "
            "LEFT JOIN wiki w ON w.ean = c.ean "
            "WHERE u.suppression_prevue_le IS NULL AND u.bloque IS NULL "
            "AND c.photo IS NOT NULL "
            "ORDER BY c.ajout DESC, c.maj DESC LIMIT 100"
        ).fetchall()


@router.get("/communaute/notifications")
def notifications_communaute(u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Dernières notifications sociales du membre et nombre de notifications non lues."""
    with cx.transaction():
        notifications = cx.execute(
            "SELECT id, acteur_pseudo, type, ean, lu, cree FROM notifications_communaute "
            "WHERE destinataire_id = %s ORDER BY id DESC LIMIT 50",
            (u["id"],),
        ).fetchall()
        non_lues = cx.execute(
            "SELECT COUNT(*) AS n FROM notifications_communaute WHERE destinataire_id = %s AND lu = false",
            (u["id"],),
        ).fetchone()["n"]
    return {"notifications": notifications, "non_lues": non_lues}


@router.post("/communaute/notifications/lues")
def marquer_notifications_communaute_lues(
    u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion),
) -> dict:
    """Marque comme lues toutes les notifications sociales du membre connecté."""
    with cx.transaction():
        cx.execute(
            "UPDATE notifications_communaute SET lu = true WHERE destinataire_id = %s AND lu = false",
            (u["id"],),
        )
    return {"non_lues": 0}


@router.get("/communaute/{auteur_id}/{ean}/like")
def etat_like_communaute(
    auteur_id: int, ean: str, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion),
) -> dict:
    """État du J'aime pour le membre connecté."""
    with cx.transaction():
        r = cx.execute(
            "SELECT EXISTS (SELECT 1 FROM communaute_likes WHERE user_id = %s AND auteur_id = %s AND ean = %s) AS aime",
            (u["id"], auteur_id, ean),
        ).fetchone()
    return {"aime": bool(r["aime"])}


@router.post("/communaute/{auteur_id}/{ean}/like")
def basculer_like_communaute(
    auteur_id: int, ean: str, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion),
) -> dict:
    """Ajoute ou retire le J'aime du membre connecté sur une photo partagée."""
    notification_id = None
    abonnements = []
    pseudo = ""
    with cx.transaction():
        publication = cx.execute(
            "SELECT c.user_id FROM collection c JOIN users m ON m.id = c.user_id "
            "WHERE c.user_id = %s AND c.ean = %s AND c.photo IS NOT NULL "
            "AND m.suppression_prevue_le IS NULL AND m.bloque IS NULL "
            "FOR UPDATE OF c",
            (auteur_id, ean),
        ).fetchone()
        if not publication:
            raise HTTPException(404, "Publication introuvable")
        existant = cx.execute(
            "SELECT 1 FROM communaute_likes WHERE user_id = %s AND auteur_id = %s AND ean = %s",
            (u["id"], auteur_id, ean),
        ).fetchone()
        if existant:
            cx.execute(
                "DELETE FROM communaute_likes WHERE user_id = %s AND auteur_id = %s AND ean = %s",
                (u["id"], auteur_id, ean),
            )
            aime = False
        else:
            insertion = cx.execute(
                "INSERT INTO communaute_likes (user_id, auteur_id, ean, cree) VALUES (%s, %s, %s, %s) "
                "ON CONFLICT (user_id, auteur_id, ean) DO NOTHING RETURNING user_id",
                (u["id"], auteur_id, ean, maintenant()),
            ).fetchone()
            aime = True
            if insertion and auteur_id != u["id"]:
                acteur = cx.execute(
                    "SELECT COALESCE(NULLIF(nom_public, ''), 'Collectionneur ' || id::text) AS pseudo "
                    "FROM users WHERE id = %s",
                    (u["id"],),
                ).fetchone()
                pseudo = acteur["pseudo"] if acteur else "Un collectionneur"
                notif = cx.execute(
                    "INSERT INTO notifications_communaute "
                    "(destinataire_id, acteur_id, acteur_pseudo, type, ean, cree) "
                    "VALUES (%s, %s, %s, 'like_photo', %s, %s) RETURNING id",
                    (auteur_id, u["id"], pseudo, ean, maintenant()),
                ).fetchone()
                notification_id = notif["id"] if notif else None
                abonnements = cx.execute(
                    "SELECT endpoint, p256dh, auth FROM abonnements_push WHERE user_id = %s",
                    (auteur_id,),
                ).fetchall()
        compte = cx.execute(
            "SELECT COUNT(*) AS n FROM communaute_likes WHERE auteur_id = %s AND ean = %s",
            (auteur_id, ean),
        ).fetchone()["n"]
    # L'envoi Web Push se fait après validation de la transaction : un appareil en panne
    # ne doit jamais annuler le J'aime ni l'enregistrement de la notification.
    cles = _cles_vapid() if notification_id is not None else None
    if cles and abonnements:
        from concurrent.futures import ThreadPoolExecutor
        charge = {
            "titre": "StackMonsters",
            "texte": f"« {pseudo} » aime votre photo.",
            "notification": notification_id,
            "url": "/app",
        }
        with ThreadPoolExecutor(max_workers=8) as pool:
            codes = list(pool.map(lambda ab: envoyer_push(ab, charge, cles[1]), abonnements))
        perimes = [ab["endpoint"] for ab, code in zip(abonnements, codes) if code in (404, 410)]
        if perimes:
            with cx.transaction():
                cx.execute("DELETE FROM abonnements_push WHERE endpoint = ANY(%s)", (perimes,))
    return {"aime": aime, "aime_count": compte}


@router.get("/communaute/{user_id}/{ean}/photo")
def photo_communaute(user_id: int, ean: str, cx: psycopg.Connection = Depends(connexion)) -> Response:
    """Photo partagée publiquement : accessible sans compte tant que le partage du membre est actif."""
    with cx.transaction():
        r = cx.execute(
            "SELECT c.photo FROM collection c JOIN users m ON m.id = c.user_id "
            "WHERE c.user_id = %s AND c.ean = %s "
            "AND m.suppression_prevue_le IS NULL AND m.bloque IS NULL",
            (user_id, ean),
        ).fetchone()
    return _reponse_photo(r["photo"] if r else None)


@router.get("/cans/{ean}")
def lire(ean: str, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    with cx.transaction():
        r = _canette(cx, u["id"], ean)
    if r is None:
        raise HTTPException(404, "canette inconnue")
    return r


def _reponse_photo(data_url: str | None) -> Response:
    """Photo stockée en data URL (canette ou fiche), servie en binaire ; 404 si absente ou illisible.
    Gardée un jour par le navigateur, propre au jeton (Vary : Authorization)."""
    m = PHOTO_RE.match(data_url) if data_url else None
    if not m:
        raise HTTPException(404, "photo inconnue")
    try:
        octets = base64.b64decode(m.group(2), validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(404, "photo illisible") from None
    return Response(
        octets, media_type=m.group(1),
        headers={
            "Cache-Control": "private, max-age=86400", "Vary": "Authorization", "X-Content-Type-Options": "nosniff",
        },
    )


@router.get("/cans/{ean}/photo")
def photo_canette(ean: str, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> Response:
    """Photo d'une canette de sa propre collection, chargée à la demande : celle du Wiki en priorité."""
    with cx.transaction():
        r = cx.execute(
            f"SELECT CASE WHEN {PHOTO_WIKI_VISIBLE} THEN w.photo ELSE c.photo END AS photo FROM collection c {JOINTURE_WIKI} "
            "WHERE c.user_id = %s AND c.ean = %s",
            (u["id"], ean),
        ).fetchone()
    return _reponse_photo(r["photo"] if r else None)


def _possede(cx: psycopg.Connection, user_id: int, ean: str) -> bool:
    """La collection du compte contient déjà une ligne sous ce code exact."""
    return cx.execute("SELECT 1 FROM collection WHERE user_id = %s AND ean = %s", (user_id, ean)).fetchone() is not None


@router.put("/cans")
def enregistrer(c: Canette, nouvelle: bool = False, u: dict = Depends(utilisateur),
                cx: psycopg.Connection = Depends(connexion)) -> dict:
    """nouvelle=1 (ajout depuis le scan, SM-035) : création seule. Une canette déjà possédée n'est jamais écrasée
    (quantité, état et notes gardés) : 409. Deux ajouts simultanés donnent une seule ligne, nb = 1, et un 409."""
    with cx.transaction():
        # Une fiche déjà en base reste modifiable telle quelle, même si son code est ancien ou non conforme.
        deja_la = _possede(cx, u["id"], c.ean)
        if nouvelle and deja_la:
            raise HTTPException(409, "cette canette est déjà dans ta collection")
        ean = c.ean if deja_la else _normaliser_code(c.ean)
        if ean is None:
            raise HTTPException(422, "code-barres invalide")
        # Nouvelle canette sans code-barres : code interne tiré du nom (convert.py). Le même nom donne
        # toujours le même code, donc la canette rejoint la fiche du Wiki déjà créée sous ce nom.
        if not deja_la and ean.startswith("LOCAL-"):
            if not c.nom:
                raise HTTPException(422, "un nom est obligatoire pour une canette sans code-barres")
            ean = convert.nom_en_13_chiffres(c.nom)
            if _possede(cx, u["id"], ean):
                raise HTTPException(409, "une canette du même nom est déjà dans ta collection")
        if not deja_la:
            retiree = cx.execute("SELECT vers FROM wiki_exclus WHERE ean = %s", (ean,)).fetchone()
            if retiree and retiree["vers"]:  # ancien code : la canette est la fiche qui l'a remplacé
                ean = retiree["vers"]
                if _possede(cx, u["id"], ean):
                    raise HTTPException(409, "cette canette est déjà dans ta collection, sous un autre code-barres")
            elif retiree:
                raise HTTPException(409, "cette canette a été retirée du Wiki")
        principal = None if deja_la else _fiche_du_code(cx, ean)
        if principal:  # un code supplémentaire désigne la fiche existante : pas de doublon
            if _possede(cx, u["id"], principal):
                raise HTTPException(409, "cette canette est déjà dans ta collection, sous un autre code-barres")
            ean = principal
        # Seul le propriétaire valide une « Nouveauté » ; venue d'un autre compte, elle est ignorée.
        statut = c.status if c.status != "Nouveauté" or u["proprietaire"] else ""
        # Le Wiki est le seul endroit où une canette existe : ajouter une canette crée sa fiche si besoin,
        # sans écraser les champs déjà remplis.
        # Ancienne ligne enregistrée sous un code devenu secondaire ou remplacé : sa fiche existe déjà.
        fiche = (_fiche_de_la_ligne(cx, ean) if deja_la else None) or ean
        cx.execute("DELETE FROM wiki_exclus WHERE ean = %s", (fiche,))
        cx.execute(
            """INSERT INTO wiki (ean, nom, volume, categorie, flavor, status, region, variante, nouveaute_depuis, source,
                                 moderation, cree, maj)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (ean) DO UPDATE SET
                  nom = CASE WHEN wiki.nom = '' THEN EXCLUDED.nom ELSE wiki.nom END,
                  volume = CASE WHEN wiki.volume = '' THEN EXCLUDED.volume ELSE wiki.volume END,
                  categorie = CASE WHEN COALESCE(NULLIF(wiki.categorie, ''), wiki.gamme, '') = ''
                                   THEN EXCLUDED.categorie ELSE wiki.categorie END,
                  flavor = CASE WHEN wiki.flavor = '' THEN EXCLUDED.flavor ELSE wiki.flavor END,
                  status = CASE WHEN wiki.status = '' THEN EXCLUDED.status ELSE wiki.status END,
                  nouveaute_depuis = CASE WHEN wiki.status = '' THEN EXCLUDED.nouveaute_depuis
                                          ELSE wiki.nouveaute_depuis END,
                  region = CASE WHEN wiki.region = '' THEN EXCLUDED.region ELSE wiki.region END,
                  variante = CASE WHEN wiki.variante = '' THEN EXCLUDED.variante ELSE wiki.variante END,
                  maj = CASE WHEN (wiki.nom = '' AND EXCLUDED.nom <> '')
                              OR (wiki.volume = '' AND EXCLUDED.volume <> '')
                              OR (COALESCE(NULLIF(wiki.categorie, ''), wiki.gamme, '') = '' AND EXCLUDED.categorie <> '')
                              OR (wiki.flavor = '' AND EXCLUDED.flavor <> '')
                              OR (wiki.status = '' AND EXCLUDED.status <> '')
                              OR (wiki.region = '' AND EXCLUDED.region <> '')
                              OR (wiki.variante = '' AND EXCLUDED.variante <> '')
                             THEN EXCLUDED.maj ELSE wiki.maj END""",
            (fiche, c.nom.strip(), c.volume.strip(), c.categorie.strip(), c.flavor.strip(),
             statut, c.region.strip(), c.variante,
             int(time.time()) if statut == "Nouveauté" else None,
             # Provenance anonyme, fixée à la création de la fiche (jamais modifiée ensuite).
             "sans-code" if c.ean.startswith("LOCAL-") else "code-barres",
             # Une fiche créée par un membre est « à vérifier » ; une fiche existante garde son statut.
             "acceptee" if u["proprietaire"] else "en_attente", maintenant(), maintenant()),
        )
        # Une photo envoyée devient celle de la fiche du Wiki si elle n'en a pas encore (visible par tous).
        if c.photo:
            cx.execute(
                "UPDATE wiki SET photo = %s, maj = %s WHERE ean = %s AND photo IS NULL",
                (c.photo, maintenant(), fiche),
            )
        valeurs = (u["id"], ean, c.nom, c.volume, c.etat, c.nb, c.notes, c.photo, c.ajout or maintenant(), c.pays_ajout, maintenant())
        if nouvelle:
            # Création seule : une ligne arrivée entre-temps (autre appareil, double envoi) n'est pas touchée, et
            # l'exception annule aussi la fiche du Wiki créée plus haut.
            n = cx.execute(
                """INSERT INTO collection (user_id, ean, nom, volume, etat, nb, notes, photo, ajout, pays_ajout, maj)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (user_id, ean) DO NOTHING""",
                valeurs,
            ).rowcount
            if n == 0:
                raise HTTPException(409, "cette canette est déjà dans ta collection")
        else:
            cx.execute(
                """INSERT INTO collection (user_id, ean, nom, volume, etat, nb, notes, photo, ajout, pays_ajout, maj)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (user_id, ean) DO UPDATE SET
                      nom=EXCLUDED.nom, volume=EXCLUDED.volume, etat=EXCLUDED.etat,
                      nb=EXCLUDED.nb, notes=EXCLUDED.notes, pays_ajout=EXCLUDED.pays_ajout, maj=EXCLUDED.maj,
                      photo = CASE WHEN %s THEN EXCLUDED.photo ELSE collection.photo END""",
                (*valeurs, "photo" in c.model_fields_set),  # champ absent : photo conservée
            )
        cx.execute("DELETE FROM recherches WHERE user_id = %s AND fiche = %s", (u["id"], fiche))  # trouvée !
        return _canette(cx, u["id"], ean)


@router.patch("/cans/{ean}/nb")
def ajuster(ean: str, d: Delta, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    with cx.transaction():
        # Avec « attendu », la condition est réévaluée après le verrou de ligne : de deux requêtes simultanées,
        # une seule s'applique.
        n = cx.execute(
            "UPDATE collection SET nb = GREATEST(1, nb + %s), maj = %s WHERE user_id = %s AND ean = %s"
            + (" AND nb = %s" if d.attendu is not None else ""),
            (d.delta, maintenant(), u["id"], ean, *(() if d.attendu is None else (d.attendu,)))).rowcount
        r = _canette(cx, u["id"], ean) if n else None
        change = n == 0 and d.attendu is not None and _possede(cx, u["id"], ean)
    if change:
        raise HTTPException(409, "la quantité a changé entre-temps")
    if r is None:
        raise HTTPException(404, "canette inconnue")
    return r


@router.patch("/cans/{ean}/ajout")
def ajouter_exemplaire(ean: str, a: AjoutExemplaire, u: dict = Depends(utilisateur),
                       cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Ajoute exactement un exemplaire et actualise les informations de cet ajout, sans écraser les autres données."""
    with cx.transaction():
        if a.photo is None:
            n = cx.execute(
                "UPDATE collection SET nb = nb + 1, ajout = %s, pays_ajout = %s, maj = %s "
                "WHERE user_id = %s AND ean = %s AND nb = %s",
                (a.ajout, a.pays_ajout, maintenant(), u["id"], ean, a.attendu),
            ).rowcount
        else:
            n = cx.execute(
                "UPDATE collection SET nb = nb + 1, ajout = %s, pays_ajout = %s, photo = %s, maj = %s "
                "WHERE user_id = %s AND ean = %s AND nb = %s",
                (a.ajout, a.pays_ajout, a.photo, maintenant(), u["id"], ean, a.attendu),
            ).rowcount
        if n == 0:
            if _possede(cx, u["id"], ean):
                raise HTTPException(409, "la quantité a changé entre-temps")
            raise HTTPException(404, "canette inconnue")
        return _canette(cx, u["id"], ean)


@router.delete("/cans")
def vider_collection(v: Vidage, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Retire toutes les canettes de la collection (quantités, états, notes, photos). Le compte et le Wiki restent."""
    with cx.transaction():
        n = cx.execute("DELETE FROM collection WHERE user_id = %s", (u["id"],)).rowcount
    return {"retirees": n}


@router.delete("/cans/{ean}", status_code=204)
def supprimer(ean: str, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> None:
    with cx.transaction():
        n = cx.execute("DELETE FROM collection WHERE user_id = %s AND ean = %s", (u["id"], ean)).rowcount
    if n == 0:
        raise HTTPException(404, "canette inconnue")


# --- Wiki : catalogue partagé, en lecture pour tous les comptes connectés ---------


# Signalements ouverts et historique de modération d'une fiche : lus seulement par le propriétaire (_fiche).
_SIGNALEMENTS_FICHE = (
    "COALESCE((SELECT json_agg(json_build_object('id', s.id, 'motif', s.motif, 'cree', s.cree) ORDER BY s.id) "
    "FROM wiki_signalements s WHERE s.fiche = wiki.ean AND s.traite IS NULL), '[]')"
)
_MODERATIONS_FICHE = (
    "COALESCE((SELECT json_agg(json_build_object('decision', m.decision, 'motif', m.motif, 'cree', m.cree) "
    "ORDER BY m.id) FROM wiki_moderations m WHERE m.fiche = wiki.ean), '[]')"
)
COLONNES_FICHE = (
    "ean, nom, volume, categorie, gamme, flavor, " + _statut("") + " AS status, region, variante, description, "
    "(photo IS NOT NULL) AS a_photo, maj, source, cree, corrigee, "
    "COALESCE((SELECT array_agg(k.ean ORDER BY k.ean) FROM wiki_codes k WHERE k.fiche = wiki.ean), '{}') AS codes, "
    + _SIGNALEMENTS_FICHE + " AS signalements, moderation, " + _MODERATIONS_FICHE + " AS moderations, "
    # Échanges : nombre de collectionneurs qui en ont des doubles (2 exemplaires ou plus, code principal ou
    # secondaire) avec le partage activé dans leurs Réglages, et nombre de ceux qui la cherchent.
    "(SELECT COUNT(DISTINCT c.user_id) " + _doubles_partages("wiki.ean") + ") AS doubles, "
    "(SELECT COUNT(*) FROM recherches r WHERE r.fiche = wiki.ean AND " + RECHERCHE_ACTIVE + ") AS recherches"
)
# Vue d'un membre : mêmes colonnes, sans calculer les deux agrégats que _fiche() ne lui montre pas (P-API-07).
COLONNES_FICHE_MEMBRE = COLONNES_FICHE.replace(_SIGNALEMENTS_FICHE, "NULL").replace(_MODERATIONS_FICHE, "NULL")
assert COLONNES_FICHE_MEMBRE.count("NULL AS ") == 2


def _colonnes_fiche(proprietaire: bool) -> str:
    return COLONNES_FICHE if proprietaire else COLONNES_FICHE_MEMBRE


def _fiche(r: dict, proprietaire: bool = False) -> dict:
    """Forme publique d'une fiche ; « photo » n'est qu'un marqueur de version.

    Le propriétaire reçoit en plus le statut de modération, la provenance (anonyme) et les signalements
    encore ouverts : les membres ne voient pas qu'une fiche est à vérifier.
    """
    fiche = {
        "ean": r["ean"], "nom": r["nom"], "volume": r["volume"],
        "categorie": r["categorie"] or r["gamme"], "flavor": r["flavor"], "status": r["status"],
        "region": r["region"], "variante": r["variante"],
        "description": r["description"], "photo": r["maj"] if r["a_photo"] else None,
        "codes": list(r["codes"]),
        "doubles": r["doubles"], "recherches": r["recherches"],
        # Visible de tous (option B, #9) : la fiche, ajoutée par un membre, attend la décision du propriétaire.
        "en_verification": r["moderation"] == "en_attente",
    }
    if proprietaire:
        fiche["moderation"] = r["moderation"]
        fiche["a_reprendre"] = _a_reprendre(r)
        fiche["provenance"] = {"source": r["source"], "cree": r["cree"], "corrigee": r["corrigee"]}
        fiche["signalements"] = r["signalements"]
        fiche["moderations"] = r["moderations"]
    return fiche


def _marquer_recherches(cx: psycopg.Connection, fiches: list[dict], user_id: int) -> list[dict]:
    """Ajoute, pour ce compte : « je_cherche » (notée comme recherchée) et « je_possede » (dans sa collection,
    sous son code principal ou un code secondaire), et « partage_doubles », le réglage du compte (désactivé, la
    fiche masque son bloc Échanges)."""
    if not fiches:
        return fiches
    # Une seule requête, limitée aux fiches demandées (P-API-08) : une ligne de collection compte pour une fiche si
    # elle porte son code principal ou l'un de ses codes secondaires.
    eans = [f["ean"] for f in fiches]
    r = cx.execute(
        "SELECT (SELECT partage_doubles FROM users WHERE id = %(u)s) AS partage, "
        "ARRAY(SELECT fiche FROM recherches WHERE user_id = %(u)s AND fiche = ANY(%(f)s)) AS miennes, "
        "ARRAY(SELECT COALESCE((SELECT k.fiche FROM wiki_codes k WHERE k.ean = c.ean), c.ean) FROM collection c "
        "WHERE c.user_id = %(u)s AND (c.ean = ANY(%(f)s) "
        "OR c.ean IN (SELECT k.ean FROM wiki_codes k WHERE k.fiche = ANY(%(f)s)))) AS possedees",
        {"u": user_id, "f": eans},
    ).fetchone()
    miennes, possedees = set(r["miennes"]), set(r["possedees"])
    for f in fiches:
        f["je_cherche"] = f["ean"] in miennes
        f["je_possede"] = f["ean"] in possedees
        f["partage_doubles"] = bool(r["partage"])
    return fiches


def _fiche_du_code(cx: psycopg.Connection, code: str) -> str | None:
    """Code principal de la fiche dont « code » est un code-barres supplémentaire."""
    r = cx.execute("SELECT fiche FROM wiki_codes WHERE ean = %s", (code,)).fetchone()
    return r["fiche"] if r else None


def _fiche_de_la_ligne(cx: psycopg.Connection, code: str) -> str | None:
    """Fiche d'une ligne de collection dont le code est secondaire ou a été remplacé (même règle que JOINTURE_WIKI)."""
    r = cx.execute(
        "SELECT COALESCE((SELECT fiche FROM wiki_codes WHERE ean = %s), (SELECT vers FROM wiki_exclus WHERE ean = %s)) AS f",
        (code, code),
    ).fetchone()
    return r["f"]


def _code_pris(cx: psycopg.Connection, code: str) -> bool:
    """Vrai si le code est déjà celui d'une fiche, principal ou supplémentaire."""
    return cx.execute(
        "SELECT 1 FROM wiki WHERE ean = %s UNION ALL SELECT 1 FROM wiki_codes WHERE ean = %s LIMIT 1", (code, code),
    ).fetchone() is not None


# Texte indexé d'une fiche (migration 10) : la requête doit reprendre exactement cette expression pour
# que PostgreSQL utilise l'index trigramme.
DOC_RECHERCHE = (
    "sm_texte(nom || ' ' || flavor || ' ' || region || ' ' || COALESCE(NULLIF(categorie, ''), gamme) || ' ' || variante "
    "|| ' ' || ean)"
)
PAR_PAGE_MAX = 60


def _motif_like(mot: str) -> str:
    """Mot de recherche utilisable dans LIKE : % et _ y sont des caractères ordinaires."""
    return "%" + mot.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


@router.get("/wiki/recherche")
def wiki_recherche(
    q: str = Query(default="", max_length=120),
    categorie: str = Query(default="", max_length=80),
    region: str = Query(default="", max_length=80),
    variante: str = Query(default="", max_length=40),
    tri: Literal["pertinence", "nom", "recent"] = "pertinence",
    page: int = Query(default=1, ge=1, le=10_000),
    par_page: int = Query(default=24, ge=1, le=PAR_PAGE_MAX),
    signalees: bool = False,
    a_verifier: bool = False,
    sans_categorie: bool = False,
    nouveautes: bool = False,
    je_cherche: bool = False,
    doubles: bool = False,
    u: dict = Depends(utilisateur),
    cx: psycopg.Connection = Depends(connexion),
) -> dict:
    """Recherche paginée dans le catalogue partagé (jamais dans les collections).

    Chaque mot saisi doit apparaître dans le nom, la saveur, le pays, la gamme ou le code-barres, sans tenir
    compte des accents ni des majuscules ; un code-barres exact trouve aussi la fiche par ses codes secondaires.
    Sans résultat, des noms proches sont proposés (« Tu cherchais… ? »).
    """
    proprio = u["proprietaire"]
    q = " ".join(q.split())
    mots = q.split(" ") if q else []
    conditions, params = [], []
    for mot in mots:
        conditions.append(f"({DOC_RECHERCHE} LIKE sm_texte(%s) "
                          "OR EXISTS (SELECT 1 FROM wiki_codes k WHERE k.fiche = wiki.ean AND k.ean = %s))")
        params += [_motif_like(mot), mot]
    if categorie:
        conditions.append("COALESCE(NULLIF(categorie, ''), gamme) = %s")
        params.append(categorie)
    if nouveautes:  # statut « Nouveauté » encore affiché (30 jours), quelle que soit la catégorie
        conditions.append(f"{_statut('')} = 'Nouveauté'")
    if sans_categorie and proprio:  # fiches à compléter (ni catégorie, ni ancienne « gamme ») ; ignoré pour un membre
        conditions.append("COALESCE(NULLIF(categorie, ''), gamme, '') = ''")
    if region:
        conditions.append("region = %s")
        params.append(region)
    if variante:
        conditions.append("variante = %s")
        params.append(variante)
    if je_cherche:  # les canettes que ce compte cherche
        conditions.append("EXISTS (SELECT 1 FROM recherches r WHERE r.fiche = wiki.ean AND r.user_id = %s)")
        params.append(u["id"])
    if doubles:  # au moins un collectionneur en a des doubles, partage activé
        conditions.append("EXISTS (SELECT 1 " + _doubles_partages("wiki.ean") + ")")
    if signalees and proprio:
        conditions.append("EXISTS (SELECT 1 FROM wiki_signalements s WHERE s.fiche = wiki.ean AND s.traite IS NULL)")
    if a_verifier and proprio:
        conditions.append("moderation = 'en_attente'")
    if not proprio:  # une fiche refusée n'apparaît plus dans le catalogue des membres
        conditions.append("moderation <> 'refusee'")
    visibles = "" if proprio else " WHERE moderation <> 'refusee'"
    ou = (" WHERE " + " AND ".join(conditions)) if conditions else ""

    if tri == "recent":
        ordre, params_ordre = "cree DESC, ean", []
    elif tri == "pertinence" and q:
        # Code-barres exact, puis nom identique, puis nom qui commence par la saisie, puis les plus proches.
        ordre = ("CASE WHEN ean = %s OR EXISTS (SELECT 1 FROM wiki_codes k WHERE k.fiche = wiki.ean AND k.ean = %s) "
                 "THEN 0 WHEN sm_texte(nom) = sm_texte(%s) THEN 1 WHEN sm_texte(nom) LIKE sm_texte(%s) THEN 2 ELSE 3 END, "
                 "similarity(sm_texte(nom), sm_texte(%s)) DESC, (nom = ''), lower(nom), ean")
        params_ordre = [q, q, q, q.replace("%", "").replace("_", "") + "%", q]
    else:
        ordre, params_ordre = "(nom = ''), lower(nom), ean", []

    with cx.transaction():
        lignes = cx.execute(
            f"SELECT {_colonnes_fiche(proprio)}, COUNT(*) OVER () AS total_filtre FROM wiki{ou} ORDER BY {ordre} "
            "LIMIT %s OFFSET %s",
            (*params, *params_ordre, par_page, (page - 1) * par_page),
        ).fetchall()
        total = lignes[0]["total_filtre"] if lignes else (
            cx.execute(f"SELECT COUNT(*) AS n FROM wiki{ou}", params).fetchone()["n"] if page > 1 else 0
        )
        # Compteurs de la page en un seul aller-retour (P-API-08). Les « Je la cherche » d'une fiche refusée sont
        # gardés mais invisibles pour un membre (comme la fiche) ; signalées et à vérifier : propriétaire seulement.
        compteurs = cx.execute(
            f"SELECT (SELECT COUNT(*) FROM wiki{visibles}) AS total_catalogue, "
            "(SELECT COUNT(*) FROM recherches r JOIN wiki w ON w.ean = r.fiche WHERE r.user_id = %s"
            + ("" if proprio else " AND w.moderation <> 'refusee'") + ") AS je_cherche, "
            + ("(SELECT COUNT(DISTINCT fiche) FROM wiki_signalements WHERE traite IS NULL) AS signalees, "
               "(SELECT COUNT(*) FROM wiki WHERE moderation = 'en_attente') AS a_verifier" if proprio
               else "0 AS signalees, 0 AS a_verifier"),
            (u["id"],),
        ).fetchone()
        total_catalogue = compteurs["total_catalogue"]
        suggestions = []
        if total == 0 and q:
            suggestions = [r["nom"] for r in cx.execute(
                "SELECT nom, GREATEST(similarity(sm_texte(nom), sm_texte(%s)), "
                "word_similarity(sm_texte(%s), sm_texte(nom)), word_similarity(sm_texte(nom), sm_texte(%s))) AS score FROM wiki "
                "WHERE nom <> ''" + ("" if proprio else " AND moderation <> 'refusee'")
                + " ORDER BY score DESC, lower(nom) LIMIT 3",
                (q, q, q),
            ).fetchall() if r["score"] >= 0.3]
        fiches = _marquer_recherches(cx, [_fiche(r, proprio) for r in lignes], u["id"])
    return {
        "peut_editer": proprio,
        "fiches": fiches,
        "je_cherche": compteurs["je_cherche"],
        "total": total,
        "total_catalogue": total_catalogue,
        "page": page,
        "pages": max(1, -(-total // par_page)),
        "suggestions": suggestions,
        "signalees": compteurs["signalees"],
        "a_verifier": compteurs["a_verifier"],
    }


@router.get("/wiki")
def wiki_liste(u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Toutes les fiches, sans les photos (servies à part, pour garder la réponse légère)."""
    with cx.transaction():
        proprio = u["proprietaire"]
        visibles = "" if proprio else " WHERE moderation <> 'refusee'"
        lignes = cx.execute(
            f"SELECT {_colonnes_fiche(proprio)} FROM wiki{visibles} ORDER BY (nom = ''), lower(nom), ean"
        ).fetchall()
        fiches = _marquer_recherches(cx, [_fiche(r, proprio) for r in lignes], u["id"])
    return {"peut_editer": proprio, "fiches": fiches}


@router.get("/wiki/code/{code}")
def wiki_par_code(code: str, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Fiche dont « code » est le code principal ou un code secondaire, sous la même forme que dans /wiki ; null si
    aucune (P-F-01 : le scan ne télécharge plus tout le catalogue). Même règle que trouverFicheParCodeBarres côté
    client (code exact, principal d'abord) ; une fiche refusée n'existe pas pour un membre."""
    code = code.strip()
    if not code or len(code) > 64:
        return {"fiche": None}
    proprio = u["proprietaire"]
    visibles = "" if proprio else " AND moderation <> 'refusee'"
    with cx.transaction():
        r = cx.execute(
            f"SELECT {_colonnes_fiche(proprio)} FROM wiki "
            f"WHERE (ean = %s OR ean IN (SELECT k.fiche FROM wiki_codes k WHERE k.ean = %s)){visibles} "
            "ORDER BY (ean = %s) DESC, ean LIMIT 1",
            (code, code, code),
        ).fetchone()
        if r is None:
            return {"fiche": None}
        return {"fiche": _marquer_recherches(cx, [_fiche(r, proprio)], u["id"])[0]}


@router.post("/wiki/{ean}/recherche")
def wiki_chercher(ean: str, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Note la canette comme recherchée par ce compte (pour les échanges). Sans effet si elle l'est déjà."""
    proprio = u["proprietaire"]
    with cx.transaction():
        f = cx.execute("SELECT moderation FROM wiki WHERE ean = %s", (ean,)).fetchone()
        if f is None or (f["moderation"] == "refusee" and not proprio):
            raise HTTPException(404, "fiche inconnue")
        if cx.execute(
            "SELECT 1 FROM collection c WHERE c.user_id = %s AND (c.ean = %s OR "
            "c.ean IN (SELECT k.ean FROM wiki_codes k WHERE k.fiche = %s))", (u["id"], ean, ean),
        ).fetchone():
            raise HTTPException(409, "cette canette est déjà dans ta collection")
        cx.execute("INSERT INTO recherches (user_id, fiche, ajout) VALUES (%s, %s, %s) ON CONFLICT DO NOTHING",
                   (u["id"], ean, maintenant()))
        r = cx.execute(f"SELECT {_colonnes_fiche(proprio)} FROM wiki WHERE ean = %s", (ean,)).fetchone()
        return _marquer_recherches(cx, [_fiche(r, proprio)], u["id"])[0]


@router.delete("/wiki/{ean}/recherche")
def wiki_ne_plus_chercher(ean: str, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Retire la canette des recherchées de ce compte. Sans effet si elle n'y était pas."""
    proprio = u["proprietaire"]
    with cx.transaction():
        cx.execute("DELETE FROM recherches WHERE user_id = %s AND fiche = %s", (u["id"], ean))
        r = cx.execute(f"SELECT {_colonnes_fiche(proprio)} FROM wiki WHERE ean = %s", (ean,)).fetchone()
        if r is None or (r["moderation"] == "refusee" and not proprio):
            raise HTTPException(404, "fiche inconnue")
        return _marquer_recherches(cx, [_fiche(r, proprio)], u["id"])[0]


# --- Échanges, étape 2 : mise en relation et messagerie --------------------------------------------------

MESSAGES_MAX_HEURE = 60  # messages envoyés par compte et par heure

# Une mise en relation en attente (« signalee », « demandee ») ne vaut que tant que le chercheur cherche toujours la
# canette, que le possesseur en a encore au moins 2, et que tous deux partagent leurs doublons. Sinon elle est
# simplement masquée (et redevient visible si les conditions reviennent).
_EN_RELATION_VALIDE = (
    "EXISTS (SELECT 1 FROM recherches r WHERE r.user_id = e.chercheur AND r.fiche = e.fiche) "
    "AND EXISTS (SELECT 1 FROM collection c WHERE c.user_id = e.possesseur AND c.nb >= 2 AND " + _parmi_codes("e.fiche") + ") "
    "AND (SELECT u.partage_doubles AND u.suppression_prevue_le IS NULL AND u.bloque IS NULL FROM users u WHERE u.id = e.chercheur) "
    "AND (SELECT u.partage_doubles AND u.suppression_prevue_le IS NULL AND u.bloque IS NULL FROM users u WHERE u.id = e.possesseur) "
    "AND NOT EXISTS (SELECT 1 FROM signalements_membres s WHERE "
    "(s.auteur = e.chercheur AND s.signale = e.possesseur) OR (s.auteur = e.possesseur AND s.signale = e.chercheur)) "
    # Fiche refusée par le propriétaire (#9) : les mises en relation pas encore acceptées sont masquées ; les
    # conversations déjà ouvertes ne passent pas par cette règle et restent lisibles et validables.
    "AND EXISTS (SELECT 1 FROM wiki w WHERE w.ean = e.fiche AND w.moderation <> 'refusee')"
)

CONVERSATIONS = ("acceptee", "terminee", "fermee")


def _reperer_paires(cx: psycopg.Connection, user_id: int) -> None:
    """Crée les mises en relation de ce compte comme chercheur : chaque collectionneur qui a en double une canette
    qu'il cherche (partage activé des deux côtés). Une paire déjà connue, même annulée, n'est jamais recréée."""
    now = maintenant()
    cx.execute(
        "INSERT INTO echanges (fiche, chercheur, possesseur, statut, cree, maj) "
        "SELECT DISTINCT r.fiche, r.user_id, c.user_id, 'signalee', %s, %s FROM recherches r "
        "JOIN wiki w ON w.ean = r.fiche AND w.moderation <> 'refusee' "  # aucune mise en relation sur une fiche refusée
        "JOIN users ur ON ur.id = r.user_id AND ur.partage_doubles AND ur.suppression_prevue_le IS NULL AND ur.bloque IS NULL "
        "JOIN collection c ON c.nb >= 2 AND c.user_id <> r.user_id AND " + _parmi_codes("r.fiche") + " "
        "JOIN users uc ON uc.id = c.user_id AND uc.partage_doubles AND uc.suppression_prevue_le IS NULL AND uc.bloque IS NULL "
        "WHERE r.user_id = %s AND NOT EXISTS (SELECT 1 FROM signalements_membres s WHERE "
        "(s.auteur = r.user_id AND s.signale = c.user_id) OR (s.auteur = c.user_id AND s.signale = r.user_id)) "
        # Paires déjà connues écartées dès la lecture (P-API-03) : relu chaque minute par chaque appli ouverte, l'INSERT
        # n'écrit plus rien, ni insertion tentée ni conflit, tant qu'aucune nouvelle paire n'apparaît.
        "AND NOT EXISTS (SELECT 1 FROM echanges x WHERE x.fiche = r.fiche AND x.chercheur = r.user_id "
        "AND x.possesseur = c.user_id) "
        "ON CONFLICT DO NOTHING",
        (now, now, user_id),
    )


def _echange_du_compte(cx: psycopg.Connection, echange_id: int, user_id: int, verrou: bool = False) -> dict:
    """La mise en relation, si ce compte y prend part ; 404 sinon (sans dire si elle existe).

    verrou : ligne de l'échange verrouillée jusqu'à la fin de la transaction (SELECT … FOR UPDATE) ; une requête
    concurrente attend, puis relit l'état laissé par la première (#39)."""
    e = cx.execute(
        "SELECT e.*, w.nom, CASE WHEN " + PHOTO_WIKI_VISIBLE + " THEN w.maj END AS photo_wiki FROM echanges e JOIN wiki w ON w.ean = e.fiche "
        "WHERE e.id = %s AND %s IN (e.chercheur, e.possesseur) AND " + DEUX_COMPTES_ACTIFS
        + (" FOR UPDATE OF e" if verrou else ""),
        (echange_id, user_id),
    ).fetchone()
    if e is None:
        raise HTTPException(404, "échange inconnu")
    e["role"] = "chercheur" if e["chercheur"] == user_id else "possesseur"
    return e


def _en_relation_valide(cx: psycopg.Connection, echange_id: int) -> bool:
    return cx.execute(f"SELECT 1 FROM echanges e WHERE e.id = %s AND {_EN_RELATION_VALIDE}", (echange_id,)).fetchone() is not None


def _vue_echange(e: dict) -> dict:
    """Ce qu'un membre voit d'une mise en relation : jamais l'identité ni l'adresse de l'autre."""
    moi, autre = ("valide_chercheur", "valide_possesseur") if e["role"] == "chercheur" else ("valide_possesseur", "valide_chercheur")
    return {
        "id": e["id"], "role": e["role"], "statut": e["statut"], "maj": e["maj"],
        "fiche": {"ean": e["fiche"], "nom": e["nom"], "photo": e["photo_wiki"]},
        "valide_moi": bool(e.get(moi)), "valide_autre": bool(e.get(autre)),
    }


@router.get("/echanges")
def echanges(u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Notifications (mises en relation qui attendent une réponse de ce compte, ou ses demandes en attente),
    conversations ouvertes, avec le nombre d'éléments non lus (pastille de l'appli), messages du service
    (« annonces », les 20 derniers depuis la création du compte, déjà montrés en popup : hors pastille), et le
    dernier pas encore vu (« annonce », à montrer en popup ; une seule relecture périodique au lieu de deux, P-F-03)."""
    uid = u["id"]
    with cx.transaction():
        _reperer_paires(cx, uid)
        a_lire = _annonce_a_lire(cx, uid)
        annonces = cx.execute(
            "SELECT a.id, a.titre, a.texte, a.cree FROM annonces a JOIN users us ON us.id = %s WHERE a.cree >= us.cree "
            "ORDER BY a.id DESC LIMIT 20", (uid,),
        ).fetchall()
        lignes = cx.execute(
            "SELECT e.*, w.nom, CASE WHEN " + PHOTO_WIKI_VISIBLE + " THEN w.maj END AS photo_wiki, "
            "(SELECT COUNT(*) FROM messages m WHERE m.echange = e.id AND m.auteur <> %s AND m.id > "
            " CASE WHEN e.chercheur = %s THEN e.vu_chercheur ELSE e.vu_possesseur END) AS non_lus, "
            "(SELECT m.texte FROM messages m WHERE m.echange = e.id ORDER BY m.id DESC LIMIT 1) AS dernier, "
            f"({_EN_RELATION_VALIDE}) AS valide "
            "FROM echanges e JOIN wiki w ON w.ean = e.fiche "
            "WHERE %s IN (e.chercheur, e.possesseur) AND e.statut <> 'annulee' AND " + DEUX_COMPTES_ACTIFS +
            " ORDER BY e.maj DESC, e.id DESC",
            (uid, uid, uid),
        ).fetchall()
    notifications, conversations, fiches_vues = [], [], set()
    # Côté chercheur, une seule notification par canette à la fois : la plus ancienne paire, et aucune tant
    # qu'une demande pour cette canette attend une réponse ou qu'une conversation est ouverte.
    occupees = {e["fiche"] for e in lignes if e["chercheur"] == uid and e["statut"] in ("demandee", "acceptee", "terminee")}
    for e in sorted(lignes, key=lambda x: x["id"]):
        e["role"] = "chercheur" if e["chercheur"] == uid else "possesseur"
        if e["statut"] in CONVERSATIONS:
            continue
        if not e["valide"]:
            continue
        if e["statut"] == "signalee":
            if e["role"] != "chercheur" or e["fiche"] in occupees or e["fiche"] in fiches_vues:
                continue
            fiches_vues.add(e["fiche"])
        notifications.append({**_vue_echange(e), "action": e["role"] == "chercheur" and e["statut"] == "signalee"
                              or e["role"] == "possesseur" and e["statut"] == "demandee"})
    for e in lignes:
        if e["statut"] in CONVERSATIONS:
            vue = _vue_echange(e)
            # L'autre a validé l'échange : c'est à ce compte de valider (compté dans la pastille).
            vue["a_valider"] = e["statut"] == "acceptee" and vue["valide_autre"] and not vue["valide_moi"]
            conversations.append({**vue, "non_lus": e["non_lus"], "dernier": e["dernier"]})
    notifications.sort(key=lambda n: n["maj"], reverse=True)
    a_traiter = sum(1 for n in notifications if n["action"]) + sum(1 for c in conversations if c["a_valider"])
    return {"notifications": notifications, "conversations": conversations, "annonces": annonces, "annonce": a_lire,
            "non_lus": a_traiter + sum(c["non_lus"] for c in conversations)}


@router.post("/echanges/{echange_id}/accepter")
def accepter_echange(echange_id: int, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """« Échange » : le chercheur demande l'échange (le possesseur est notifié), puis le possesseur l'accepte
    (la messagerie s'ouvre pour les deux)."""
    with cx.transaction():
        e = _echange_du_compte(cx, echange_id, u["id"])
        suivant = {("chercheur", "signalee"): "demandee", ("possesseur", "demandee"): "acceptee"}.get((e["role"], e["statut"]))
        if suivant is None or not _en_relation_valide(cx, echange_id):
            raise HTTPException(409, "cet échange n'attend pas ta réponse")
        cx.execute("UPDATE echanges SET statut = %s, maj = %s WHERE id = %s", (suivant, maintenant(), echange_id))
        e["statut"] = suivant
    return _vue_echange(e)


@router.post("/echanges/{echange_id}/annuler")
def annuler_echange(echange_id: int, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """« Annuler » : la mise en relation s'arrête là, rien n'est envoyé à l'autre. Elle n'est jamais reproposée."""
    with cx.transaction():
        e = _echange_du_compte(cx, echange_id, u["id"])
        if e["statut"] not in ("signalee", "demandee") or (e["role"] == "possesseur" and e["statut"] != "demandee"):
            raise HTTPException(409, "cet échange ne peut plus être annulé")
        cx.execute("UPDATE echanges SET statut = 'annulee', maj = %s WHERE id = %s", (maintenant(), echange_id))
        e["statut"] = "annulee"
    return _vue_echange(e)


def _conversation(
    cx: psycopg.Connection, echange_id: int, user_id: int, ecriture: bool = False, verrou: bool = False,
) -> dict:
    """Conversation de ce compte (404 sinon). Une conversation fermée par un signalement reste lisible, mais plus
    personne n'y écrit (409). verrou : voir _echange_du_compte."""
    e = _echange_du_compte(cx, echange_id, user_id, verrou)
    if e["statut"] not in CONVERSATIONS:
        raise HTTPException(404, "conversation inconnue")
    if ecriture and e["statut"] == "fermee":
        raise HTTPException(409, "conversation fermée")
    return e


@router.get("/echanges/{echange_id}/messages")
def lire_messages(
    echange_id: int, apres: int = Query(default=0, ge=0),
    u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion),
) -> dict:
    """Messages de la conversation (après « apres » pour les relectures), marqués lus pour ce compte."""
    with cx.transaction():
        e = _conversation(cx, echange_id, u["id"])
        lignes = cx.execute(
            "SELECT id, auteur, texte, cree FROM messages WHERE echange = %s AND id > %s ORDER BY id LIMIT 500",
            (echange_id, apres),
        ).fetchall()
        if lignes:
            colonne = "vu_chercheur" if e["role"] == "chercheur" else "vu_possesseur"
            cx.execute(f"UPDATE echanges SET {colonne} = GREATEST({colonne}, %s) WHERE id = %s",
                       (lignes[-1]["id"], echange_id))
    return {**_vue_echange(e), "messages": [
        {"id": m["id"], "de_moi": m["auteur"] == u["id"], "texte": m["texte"], "cree": m["cree"]} for m in lignes
    ]}


@router.post("/echanges/{echange_id}/messages")
def envoyer_message(
    echange_id: int, m: Message, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion),
) -> dict:
    """Envoie un message à l'autre membre de l'échange (texte seul, 1 000 caractères au plus)."""
    texte = m.texte.strip()
    if not texte:
        raise HTTPException(422, "message vide")
    now = int(time.time())
    with cx.transaction():
        e = _conversation(cx, echange_id, u["id"], ecriture=True)
    _compter(cx, _cle_limite(f"message:{u['id']}"), _seuil("SM_MESSAGES_MAX_HEURE", MESSAGES_MAX_HEURE),
             FENETRE_DEMANDES, now, "trop de messages, réessaie plus tard")
    with cx.transaction():
        # S-02 : nouvelle vérification, ligne de l'échange verrouillée jusqu'à l'insertion. Un signalement arrivé
        # depuis la première lecture a fermé la conversation : 409, aucun message n'y entre.
        e = _conversation(cx, echange_id, u["id"], ecriture=True, verrou=True)
        r = cx.execute("INSERT INTO messages (echange, auteur, texte, cree) VALUES (%s, %s, %s, %s) RETURNING id, cree",
                       (echange_id, u["id"], texte, maintenant())).fetchone()
        colonne = "vu_chercheur" if e["role"] == "chercheur" else "vu_possesseur"
        cx.execute(f"UPDATE echanges SET {colonne} = %s, maj = %s WHERE id = %s", (r["id"], maintenant(), echange_id))
    return {"id": r["id"], "de_moi": True, "texte": texte, "cree": r["cree"]}


SIGNALEMENTS_MEMBRES_MAX_JOUR = 10


def _ligne_de_collection(cx: psycopg.Connection, user_id: int, fiche: str, en_double: bool = False) -> dict | None:
    """La canette de ce compte pour cette fiche (code principal ou secondaire), le code principal d'abord.

    en_double (côté possesseur, BUG-03) : d'abord une ligne à 2 exemplaires ou plus, quel que soit son code, comme la
    règle de mise en relation (_EN_RELATION_VALIDE) : un double rangé sous un code secondaire est bien cédé."""
    ordre = "(nb >= 2) DESC, (ean = %s) DESC, ean" if en_double else "(ean = %s) DESC, ean"
    return cx.execute(
        "SELECT ean, nb FROM collection WHERE user_id = %s AND (ean = %s OR ean IN "
        f"(SELECT k.ean FROM wiki_codes k WHERE k.fiche = %s)) ORDER BY {ordre} LIMIT 1",
        (user_id, fiche, fiche, fiche),
    ).fetchone()


@router.post("/echanges/{echange_id}/valider")
def valider_echange(echange_id: int, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """« Valider l'échange » : l'échange a eu lieu. Quand les deux ont validé, -1 dans la collection du possesseur
    et +1 dans celle du chercheur (la canette y est ajoutée si besoin et n'est plus recherchée).

    Atomique (#39) : la ligne de l'échange est verrouillée, puis relue ; le transfert n'a lieu qu'une fois, lors du
    passage à « terminee ». Un appel répété (double appui, nouvel envoi après une coupure) par un membre qui a déjà
    validé ne change rien et renvoie l'état courant (200)."""
    with cx.transaction():
        e = _echange_du_compte(cx, echange_id, u["id"], verrou=True)
        colonne = "valide_chercheur" if e["role"] == "chercheur" else "valide_possesseur"
        if e[colonne] and e["statut"] in ("acceptee", "terminee"):
            return _vue_echange(e)  # déjà validé par ce membre : idempotent, aucun effet
        if e["statut"] != "acceptee":
            raise HTTPException(409, "cet échange ne peut plus être validé")
        e[colonne] = True
        if e["valide_chercheur"] and e["valide_possesseur"]:
            now = maintenant()
            donnee = _ligne_de_collection(cx, e["possesseur"], e["fiche"], en_double=True)
            # Décrément conditionnel : jamais sous un exemplaire, même si la collection a changé entre-temps.
            retire = donnee and cx.execute(
                "UPDATE collection SET nb = nb - 1, maj = %s WHERE user_id = %s AND ean = %s AND nb >= 2 RETURNING nb",
                (now, e["possesseur"], donnee["ean"]),
            ).fetchone()
            if not retire:
                # Exception dans la transaction : rien n'est écrit (ni validation, ni transfert).
                raise HTTPException(409, "la canette n'est plus en double chez l'autre collectionneur")
            recue = _ligne_de_collection(cx, e["chercheur"], e["fiche"])
            if recue:
                cx.execute("UPDATE collection SET nb = nb + 1, maj = %s WHERE user_id = %s AND ean = %s",
                           (now, e["chercheur"], recue["ean"]))
            else:
                cx.execute(
                    "INSERT INTO collection (user_id, ean, nom, volume, etat, nb, notes, ajout, maj) "
                    "SELECT %s, ean, nom, volume, '', 1, '', %s, %s FROM wiki WHERE ean = %s "
                    "ON CONFLICT (user_id, ean) DO UPDATE SET nb = collection.nb + 1, maj = EXCLUDED.maj",
                    (e["chercheur"], now, now, e["fiche"]),
                )
            cx.execute("DELETE FROM recherches WHERE user_id = %s AND fiche = %s", (e["chercheur"], e["fiche"]))
            e["statut"] = "terminee"
        cx.execute(f"UPDATE echanges SET {colonne} = true, statut = %s, maj = %s WHERE id = %s",
                   (e["statut"], maintenant(), echange_id))
    return _vue_echange(e)


@router.post("/echanges/{echange_id}/signaler")
def signaler_membre(
    echange_id: int, sg: SignalementMembre, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion),
) -> dict:
    """Signale l'autre membre de la conversation : elle se ferme pour les deux, et ils ne sont plus mis en relation.
    Le propriétaire du service examine le signalement."""
    now = int(time.time())
    with cx.transaction():
        e = _conversation(cx, echange_id, u["id"], ecriture=True)
    _compter(cx, _cle_limite(f"signalement-membre:{u['id']}"), SIGNALEMENTS_MEMBRES_MAX_JOUR, FENETRE_JOUR, now,
             "trop de signalements, réessaie demain")
    autre = e["possesseur"] if e["role"] == "chercheur" else e["chercheur"]
    with cx.transaction():
        cx.execute(
            "INSERT INTO signalements_membres (echange, auteur, signale, motif, detail, cree) VALUES (%s, %s, %s, %s, %s, %s) "
            "ON CONFLICT (echange, auteur) DO NOTHING",
            (echange_id, u["id"], autre, sg.motif, sg.detail.strip(), maintenant()),
        )
        cx.execute("UPDATE echanges SET statut = 'fermee', maj = %s WHERE id = %s", (maintenant(), echange_id))
        e["statut"] = "fermee"
    return _vue_echange(e)


def _reserve_au_proprietaire(u: dict) -> None:
    if not u["proprietaire"]:
        raise HTTPException(403, "réservé au propriétaire")


@router.get("/admin/signalements-membres")
def signalements_membres(u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> list[dict]:
    """Signalements non traités, avec la conversation, pour le propriétaire. Les membres y sont désignés par
    leur rôle (auteur du signalement, membre signalé) et un numéro, jamais par leur adresse."""
    _reserve_au_proprietaire(u)
    with cx.transaction():
        lignes = cx.execute(
            "SELECT s.id, s.echange, s.auteur, s.signale, s.motif, s.detail, s.cree, w.nom, "
            "(SELECT COUNT(*) FROM signalements_membres t WHERE t.signale = s.signale) AS signalements_du_membre "
            "FROM signalements_membres s JOIN echanges e ON e.id = s.echange JOIN wiki w ON w.ean = e.fiche "
            "WHERE s.traite IS NULL ORDER BY s.id",
        ).fetchall()
        resultat = []
        for s in lignes:
            messages = cx.execute(
                "SELECT auteur, texte, cree FROM messages WHERE echange = %s ORDER BY id", (s["echange"],),
            ).fetchall()
            resultat.append({
                "id": s["id"], "motif": s["motif"], "detail": s["detail"], "cree": s["cree"], "canette": s["nom"],
                "membre_signale": s["signale"], "signalements_du_membre": s["signalements_du_membre"],
                "messages": [{"de": "auteur" if m["auteur"] == s["auteur"] else "signale", "texte": m["texte"],
                              "cree": m["cree"]} for m in messages],
            })
    return resultat


@router.post("/admin/signalements-membres/{signalement_id}/traite")
def signalement_membre_traite(
    signalement_id: int, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion),
) -> dict:
    _reserve_au_proprietaire(u)
    with cx.transaction():
        n = cx.execute("UPDATE signalements_membres SET traite = %s WHERE id = %s AND traite IS NULL",
                       (maintenant(), signalement_id)).rowcount
    if not n:
        raise HTTPException(404, "signalement inconnu")
    return {"id": signalement_id}


# --- Administration (propriétaire) : comptes, messages à tous et notifications --------------------------

ANNONCE_MAX = 1000  # caractères d'un message à tous
TITRE_ANNONCE_MAX = 60


class Blocage(BaseModel):
    bloque: bool


class Annonce(BaseModel):
    titre: str = Field(default="", max_length=TITRE_ANNONCE_MAX)
    texte: str = Field(min_length=1, max_length=ANNONCE_MAX)


class Accueil(BaseModel):
    titre: str = Field(default="", max_length=TITRE_ANNONCE_MAX)
    texte: str = Field(default="", max_length=ANNONCE_MAX)
    actif: bool = False


class Abonnement(BaseModel):
    endpoint: str = Field(min_length=10, max_length=1000)
    p256dh: str = Field(min_length=10, max_length=200)
    auth: str = Field(min_length=8, max_length=100)

    @field_validator("endpoint")
    @classmethod
    def _https(cls, v: str) -> str:
        if not v.startswith("https://"):
            raise ValueError("adresse d'abonnement invalide")
        return v


@router.get("/admin/comptes")
def admin_comptes(u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> list[dict]:
    """Tous les comptes, du plus récent au plus ancien : adresse, création, dernière activité, collection,
    signalements reçus, blocage."""
    _reserve_au_proprietaire(u)
    with cx.transaction():
        lignes = cx.execute(
            "SELECT u.id, u.email, u.cree, u.bloque, u.suppression_prevue_le, "
            "(SELECT MAX(s.expire) FROM sessions s WHERE s.user_id = u.id) AS echeance, "
            "(SELECT COUNT(*) FROM collection c WHERE c.user_id = u.id) AS canettes, "
            "(SELECT COUNT(*) FROM signalements_membres m WHERE m.signale = u.id) AS signalements "
            "FROM users u ORDER BY u.cree DESC, u.id DESC",
        ).fetchall()
    return [{
        "id": r["id"], "email": r["email"], "cree": r["cree"], "bloque": r["bloque"], "canettes": r["canettes"],
        "signalements": r["signalements"], "proprietaire": _est_proprietaire(r["email"]),
        "suppression_prevue_le": _date_iso(r["suppression_prevue_le"]),
        # Une session glisse de 30 jours à chaque usage : son échéance moins 30 jours ≈ dernière activité.
        "activite": r["echeance"] - INACTIVITE_SESSION if r["echeance"] else None,
    } for r in lignes]


def _compte_gere(cx: psycopg.Connection, compte_id: int) -> dict:
    r = cx.execute("SELECT id, email FROM users WHERE id = %s", (compte_id,)).fetchone()
    if r is None:
        raise HTTPException(404, "compte inconnu")
    if _est_proprietaire(r["email"]):
        raise HTTPException(403, "le compte propriétaire ne peut être ni bloqué ni supprimé")
    return r


@router.post("/admin/comptes/{compte_id}/blocage")
def admin_bloquer(compte_id: int, b: Blocage, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Bloque (toutes ses sessions sont fermées, plus aucun code de connexion) ou débloque un compte."""
    _reserve_au_proprietaire(u)
    with cx.transaction():
        compte = _compte_gere(cx, compte_id)
        if b.bloque:
            cx.execute("UPDATE users SET bloque = COALESCE(bloque, %s) WHERE id = %s", (maintenant(), compte_id))
            cx.execute("DELETE FROM sessions WHERE user_id = %s", (compte_id,))
            cx.execute("DELETE FROM abonnements_push WHERE user_id = %s", (compte_id,))
        else:
            cx.execute("UPDATE users SET bloque = NULL WHERE id = %s", (compte_id,))
            # Par précaution (BUG-02) : aucune empreinte ne doit survivre au déblocage de cette adresse.
            empreinte = _empreinte_adresse(compte["email"])
            if empreinte:
                cx.execute("DELETE FROM adresses_bloquees WHERE empreinte = %s", (empreinte,))
        r = cx.execute("SELECT bloque FROM users WHERE id = %s", (compte_id,)).fetchone()
    return {"id": compte_id, "bloque": r["bloque"]}


@router.delete("/admin/comptes/{compte_id}", status_code=204)
def admin_supprimer(
    compte_id: int, s: Suppression, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion),
) -> None:
    """Supprime un compte comme s'il le faisait lui-même (collection, sessions, échanges, messages). L'adresse
    du compte doit être recopiée. Sans blocage, la personne peut recréer un compte avec la même adresse."""
    _reserve_au_proprietaire(u)
    with cx.transaction():
        r = _compte_gere(cx, compte_id)
        if s.confirmation.strip().lower() != r["email"]:
            raise HTTPException(422, "confirmation différente de l'adresse du compte")
        _effacer_compte(cx, compte_id, r["email"])  # immédiat, sans délai de grâce


def _cles_vapid() -> tuple[str, str] | None:
    """Clés des notifications (Web Push) : variables d'environnement VAPID_PUBLIC_KEY et VAPID_PRIVATE_KEY."""
    publique, privee = os.environ.get("VAPID_PUBLIC_KEY", "").strip(), os.environ.get("VAPID_PRIVATE_KEY", "").strip()
    return (publique, privee) if publique and privee else None


def envoyer_push(abonnement: dict, charge: dict, privee: str) -> int:
    """Envoie une notification à un appareil ; renvoie le code HTTP du service de notifications (0 si injoignable)."""
    from pywebpush import WebPushException, webpush  # chargé seulement pour un envoi

    try:
        r = webpush(
            subscription_info={"endpoint": abonnement["endpoint"],
                               "keys": {"p256dh": abonnement["p256dh"], "auth": abonnement["auth"]}},
            data=json.dumps(charge, ensure_ascii=False),
            vapid_private_key=privee,
            vapid_claims={"sub": os.environ.get("VAPID_SUBJECT", "mailto:contact@stackmonsters.fr")},
            ttl=86400,
            timeout=10,
        )
        return r.status_code
    except WebPushException as e:
        return e.response.status_code if e.response is not None else 0
    except Exception:  # réseau, clé d'appareil invalide… : un appareil en échec ne bloque pas les autres
        logging.exception("notification non envoyée")
        return 0


@router.get("/push/cle")
def push_cle(u: dict = Depends(utilisateur)) -> dict:
    """Clé publique à donner au navigateur pour s'abonner ; null si les notifications ne sont pas configurées."""
    cles = _cles_vapid()
    return {"cle": cles[0] if cles else None}


@router.post("/push/abonnement", status_code=204)
def push_abonner(a: Abonnement, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> None:
    """Enregistre l'abonnement de cet appareil (un appareil passé à un autre compte change de propriétaire)."""
    with cx.transaction():
        cx.execute(
            "INSERT INTO abonnements_push (endpoint, user_id, p256dh, auth, cree) VALUES (%s, %s, %s, %s, %s) "
            "ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth",
            (a.endpoint, u["id"], a.p256dh, a.auth, maintenant()),
        )


@router.post("/push/desabonnement", status_code=204)
def push_desabonner(a: Abonnement, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> None:
    with cx.transaction():
        cx.execute("DELETE FROM abonnements_push WHERE endpoint = %s AND user_id = %s", (a.endpoint, u["id"]))


@router.post("/admin/annonces", status_code=201)
def admin_annoncer(a: Annonce, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Message du propriétaire à tous : affiché une fois à l'ouverture de l'appli (popup) et envoyé en
    notification système aux appareils abonnés (comptes non bloqués)."""
    _reserve_au_proprietaire(u)
    texte, titre = a.texte.strip(), " ".join(a.titre.split())
    if not texte:
        raise HTTPException(422, "message vide")
    with cx.transaction():
        annonce = cx.execute("INSERT INTO annonces (titre, texte, cree) VALUES (%s, %s, %s) RETURNING id, cree",
                             (titre, texte, int(time.time()))).fetchone()
        # Le propriétaire a écrit le message : pas de popup pour lui.
        cx.execute("UPDATE users SET annonce_vue = %s WHERE id = %s", (annonce["id"], u["id"]))
        abonnements = cx.execute(
            "SELECT a.endpoint, a.p256dh, a.auth FROM abonnements_push a " + ABONNEMENTS_VISES,
        ).fetchall()
    cles = _cles_vapid()
    notifies, perimes = 0, []
    if cles and abonnements:
        from concurrent.futures import ThreadPoolExecutor

        charge = {"titre": titre or "StackMonsters", "texte": texte, "annonce": annonce["id"]}
        with ThreadPoolExecutor(max_workers=8) as pool:
            codes = list(pool.map(lambda ab: envoyer_push(ab, charge, cles[1]), abonnements))
        for ab, code in zip(abonnements, codes):
            if 200 <= code < 300:
                notifies += 1
            elif code in (404, 410):  # appareil désabonné ou abonnement expiré
                perimes.append(ab["endpoint"])
    with cx.transaction():
        if perimes:
            cx.execute("DELETE FROM abonnements_push WHERE endpoint = ANY(%s)", (perimes,))
        cx.execute("UPDATE annonces SET notifies = %s WHERE id = %s", (notifies, annonce["id"]))
    return {"id": annonce["id"], "notifies": notifies, "appareils": len(abonnements), "push": cles is not None}


def _service_de_notification(endpoint: str) -> str:
    """Nom du service de notifications d'un abonnement (Apple, Google, Mozilla…), sans l'adresse complète."""
    hote = urllib.parse.urlsplit(endpoint).hostname or ""
    for motif, nom in (("apple.com", "Apple"), ("googleapis.com", "Google"), ("mozilla", "Mozilla"), ("windows.com", "Microsoft")):
        if hote.endswith(motif) or motif in hote:
            return nom
    return hote or "inconnu"


def _notif_test_active() -> bool:
    """Notification de test (#31) : seulement là où NOTIF_TEST_ACTIVE=1 (Preview), pas en production pour l'instant
    (décision d'Eleazar du 23/11)."""
    return os.environ.get("NOTIF_TEST_ACTIVE") == "1"


@router.post("/admin/push/test")
def admin_push_test(u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Notification de test, envoyée UNIQUEMENT aux appareils abonnés du compte qui la demande (propriétaire).
    N'écrit rien dans annonces : ni popup ni historique chez les membres. Les abonnements expirés sont effacés.
    Sans NOTIF_TEST_ACTIVE=1, la route n'existe pas (404), pour tout le monde."""
    if not _notif_test_active():
        raise HTTPException(404, "Not Found")
    _reserve_au_proprietaire(u)
    with cx.transaction():
        abonnements = cx.execute(
            "SELECT endpoint, p256dh, auth FROM abonnements_push WHERE user_id = %s ORDER BY cree", (u["id"],),
        ).fetchall()
    cles = _cles_vapid()
    if cles is None or not abonnements:
        return {"push": cles is not None, "appareils": len(abonnements), "notifies": 0, "erreurs": []}
    from concurrent.futures import ThreadPoolExecutor

    charge = {"titre": "StackMonsters", "texte": "Notification de test : les notifications arrivent bien sur cet appareil."}
    with ThreadPoolExecutor(max_workers=4) as pool:
        codes = list(pool.map(lambda ab: envoyer_push(ab, charge, cles[1]), abonnements))
    erreurs = [{"service": _service_de_notification(ab["endpoint"]), "code": code}
               for ab, code in zip(abonnements, codes) if not 200 <= code < 300]
    perimes = [ab["endpoint"] for ab, code in zip(abonnements, codes) if code in (404, 410)]
    if perimes:
        with cx.transaction():
            cx.execute("DELETE FROM abonnements_push WHERE endpoint = ANY(%s)", (perimes,))
    return {"push": True, "appareils": len(abonnements), "notifies": len(abonnements) - len(erreurs),
            "erreurs": erreurs, "expires": len(perimes)}


# Appareils visés par un message à tous : ceux des comptes ni bloqués ni en attente de suppression (envoi et décompte).
ABONNEMENTS_VISES = "JOIN users us ON us.id = a.user_id WHERE us.bloque IS NULL AND us.suppression_prevue_le IS NULL"


@router.get("/admin/annonces")
def admin_annonces(u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Derniers messages envoyés, et nombre d'appareils abonnés aux notifications."""
    _reserve_au_proprietaire(u)
    with cx.transaction():
        annonces = cx.execute("SELECT id, titre, texte, cree, notifies FROM annonces ORDER BY id DESC LIMIT 20").fetchall()
        # BUG-04 : mêmes appareils que ceux réellement visés par l'envoi (ni comptes bloqués, ni en attente).
        n = cx.execute("SELECT COUNT(*) AS n FROM abonnements_push a " + ABONNEMENTS_VISES).fetchone()["n"]
    return {"annonces": annonces, "appareils": n, "push": _cles_vapid() is not None, "notif_test": _notif_test_active()}


def _annonce_a_lire(cx: psycopg.Connection, user_id: int) -> dict | None:
    """Dernier message du propriétaire pas encore vu par ce compte (et écrit après sa création) ; None sinon."""
    return cx.execute(
        "SELECT a.id, a.titre, a.texte, a.cree FROM annonces a JOIN users us ON us.id = %s "
        "WHERE a.id > us.annonce_vue AND a.cree >= us.cree ORDER BY a.id DESC LIMIT 1", (user_id,),
    ).fetchone()


@router.get("/annonce")
def annonce_a_lire(u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Dernier message du propriétaire pas encore vu ; null sinon. Aussi porté par /echanges (« annonce », P-F-03),
    que l'appli relit seule ; gardée pour les clients d'une version précédente."""
    with cx.transaction():
        return {"annonce": _annonce_a_lire(cx, u["id"])}


@router.post("/annonce/{annonce_id}/vue", status_code=204)
def annonce_vue(annonce_id: int, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> None:
    """Le message (et les plus anciens) ne s'affichera plus pour ce compte."""
    with cx.transaction():
        cx.execute("UPDATE users SET annonce_vue = GREATEST(annonce_vue, %s) WHERE id = %s", (annonce_id, u["id"]))


# Texte provisoire du message d'accueil (#34), proposé au propriétaire tant qu'il n'en a enregistré aucun ; le
# texte définitif est écrit par la communication, relu, puis validé par Eleazar. Jamais montré s'il n'est pas actif.
ACCUEIL_PROVISOIRE = {
    "titre": "Bienvenue sur StackMonsters",
    "texte": "Scanne tes canettes pour construire ta collection, retrouve-les toutes dans le Wiki et marque celles "
             "que tu cherches. Si un autre collectionneur en a une en double, tu pourras lui proposer un échange.",
}


@router.get("/accueil")
def accueil_a_lire(u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Message d'accueil, pour un compte qui ne l'a pas encore vu et seulement s'il est actif ; null sinon."""
    with cx.transaction():
        r = cx.execute(
            "SELECT a.titre, a.texte FROM accueil a JOIN users us ON us.id = %s "
            "WHERE a.actif AND a.texte <> '' AND NOT us.accueil_vu", (u["id"],),
        ).fetchone()
    return {"accueil": r}


@router.post("/accueil/vu", status_code=204)
def accueil_vu(u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> None:
    """Le message d'accueil ne s'affichera plus pour ce compte, sur aucun appareil."""
    with cx.transaction():
        cx.execute("UPDATE users SET accueil_vu = true WHERE id = %s", (u["id"],))


@router.get("/admin/accueil")
def admin_accueil(u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Message d'accueil actuel (texte provisoire, désactivé, tant qu'aucun n'a été enregistré)."""
    _reserve_au_proprietaire(u)
    with cx.transaction():
        r = cx.execute("SELECT titre, texte, actif, maj FROM accueil").fetchone()
        attente = cx.execute("SELECT COUNT(*) AS n FROM users WHERE NOT accueil_vu AND bloque IS NULL AND suppression_prevue_le IS NULL").fetchone()["n"]
    return {**(r or {**ACCUEIL_PROVISOIRE, "actif": False, "maj": None}), "comptes_en_attente": attente}


@router.put("/admin/accueil")
def admin_accueil_enregistrer(a: Accueil, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Enregistre le message d'accueil ; actif, il s'affiche une fois à chaque compte qui ne l'a pas encore vu."""
    _reserve_au_proprietaire(u)
    titre, texte = " ".join(a.titre.split()), a.texte.strip()
    if a.actif and not texte:
        raise HTTPException(422, "message d'accueil vide")
    with cx.transaction():
        cx.execute(
            "INSERT INTO accueil (id, titre, texte, actif, maj) VALUES (true, %s, %s, %s, %s) "
            "ON CONFLICT (id) DO UPDATE SET titre = EXCLUDED.titre, texte = EXCLUDED.texte, actif = EXCLUDED.actif, "
            "maj = EXCLUDED.maj", (titre, texte, a.actif, maintenant()),
        )
    return admin_accueil(u, cx)


@router.get("/wiki/saveurs")
def wiki_saveurs(cx: psycopg.Connection = Depends(connexion)) -> list[str]:
    """Saveurs déjà connues (les plus fréquentes d'abord), proposées dans les formulaires."""
    with cx.transaction():
        lignes = cx.execute(
            "SELECT flavor FROM wiki WHERE flavor <> '' AND length(flavor) <= %s AND moderation <> 'refusee' "
            "GROUP BY flavor ORDER BY COUNT(*) DESC, lower(flavor) LIMIT 300",
            (SAVEUR_MAX,),
        ).fetchall()
    return [r["flavor"] for r in lignes]


@router.get("/wiki/{ean}/photo")
def wiki_photo(ean: str, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> Response:
    """Photo d'une fiche (connexion requise, comme tout le routeur). Celle d'une fiche refusée (#32) : 404 pour
    tous les comptes, même celui qui l'a ajoutée, sauf le propriétaire."""
    with cx.transaction():
        r = cx.execute("SELECT photo, moderation FROM wiki WHERE ean = %s", (ean,)).fetchone()
    if r and r["moderation"] == "refusee" and not u["proprietaire"]:
        raise HTTPException(404, "photo inconnue")
    return _reponse_photo(r["photo"] if r else None)


@router.put("/wiki/{ean}/photo")
def wiki_photo_remplacer(ean: str, p: PhotoFiche, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Ajoute ou remplace la photo d'une fiche : réservé à OWNER_EMAIL."""
    _reserve_au_proprietaire(u)
    if not _photo_valide(p.photo):
        raise HTTPException(422, "format de photo refusé")
    with cx.transaction():
        r = cx.execute(
            f"UPDATE wiki SET photo = %s, maj = %s WHERE ean = %s RETURNING {COLONNES_FICHE}",
            (p.photo, maintenant(), ean),
        ).fetchone()
    if r is None:
        raise HTTPException(404, "fiche inconnue")
    return _fiche(r, proprietaire=True)


@router.delete("/wiki/{ean}/photo")
def wiki_photo_retirer(ean: str, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Retire la photo d'une fiche sans toucher au reste : réservé à OWNER_EMAIL."""
    _reserve_au_proprietaire(u)
    with cx.transaction():
        r = cx.execute(
            f"UPDATE wiki SET photo = NULL, maj = %s WHERE ean = %s RETURNING {COLONNES_FICHE}",
            (maintenant(), ean),
        ).fetchone()
    if r is None:
        raise HTTPException(404, "fiche inconnue")
    return _fiche(r, proprietaire=True)


@router.put("/wiki/{ean}")
def wiki_modifier(ean: str, f: FicheWiki, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Complète ou corrige une fiche (description, champs descriptifs…) : réservé à OWNER_EMAIL."""
    _reserve_au_proprietaire(u)
    nouvel_ean = f.ean.strip() if f.ean is not None else ean
    if not nouvel_ean:
        raise HTTPException(422, "code-barres obligatoire")
    if nouvel_ean != ean:
        nouvel_ean = _normaliser_code(nouvel_ean)
        if nouvel_ean is None:
            raise HTTPException(422, "code-barres invalide")
    now = int(time.time())
    with cx.transaction():
        if nouvel_ean != ean:
            if _code_pris(cx, nouvel_ean):
                raise HTTPException(409, "ce code-barres existe déjà dans le Wiki")
        r = cx.execute(
            "UPDATE wiki SET ean = %s, nom = %s, "
            "volume = %s, categorie = %s, flavor = %s, status = %s, region = %s, variante = %s, "
            # Une Nouveauté encore en cours garde sa date ; sinon le délai de 30 jours (re)part maintenant.
            "nouveaute_depuis = CASE WHEN %s <> 'Nouveauté' THEN NULL "
            "WHEN status = 'Nouveauté' AND nouveaute_depuis >= %s THEN nouveaute_depuis ELSE %s END, "
            "description = %s, maj = %s, corrigee = %s "
            f"WHERE ean = %s RETURNING {COLONNES_FICHE}",
            (nouvel_ean, f.nom.strip(),
             f.volume, f.categorie, f.flavor, f.status, f.region, f.variante, f.status, now - DUREE_NOUVEAUTE, now,
             f.description.strip(), maintenant(), maintenant(), ean),
        ).fetchone()
        if r is None:
            raise HTTPException(404, "fiche inconnue")
        if nouvel_ean != ean:
            _suivre_changement_de_code(cx, ean, nouvel_ean)
            # Relecture : les codes supplémentaires ne suivent le nouveau code qu'en fin d'instruction.
            r = cx.execute(f"SELECT {COLONNES_FICHE} FROM wiki WHERE ean = %s", (nouvel_ean,)).fetchone()
    return _fiche(r, proprietaire=True)


def _suivre_changement_de_code(cx: psycopg.Connection, ancien: str, nouveau: str) -> None:
    """Après un changement de code d'une fiche : les collections suivent, l'ancien code n'est plus recréé."""
    # Un compte qui possède déjà le nouveau code garde ses deux lignes.
    cx.execute(
        "UPDATE collection c SET ean = %s, maj = %s WHERE c.ean = %s AND NOT EXISTS "
        "(SELECT 1 FROM collection d WHERE d.user_id = c.user_id AND d.ean = %s)",
        (nouveau, maintenant(), ancien, nouveau),
    )
    cx.execute("DELETE FROM wiki_exclus WHERE ean = %s", (nouveau,))
    cx.execute(
        "INSERT INTO wiki_exclus (ean, exclu, vers) VALUES (%s, %s, %s) "
        "ON CONFLICT (ean) DO UPDATE SET vers = EXCLUDED.vers",
        (ancien, maintenant(), nouveau),
    )
    cx.execute("UPDATE wiki_exclus SET vers = %s WHERE vers = %s", (nouveau, ancien))  # redirections en chaîne


CODES_BARRES_MAX_HEURE = 30  # codes-barres associés à des fiches, par compte et par heure (hors propriétaire)


@router.post("/wiki/{ean}/code-barres")
def wiki_associer_code(
    ean: str, corps: CodeBarres, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion),
) -> dict:
    """Rattache un code-barres scanné à une fiche existante.

    Fiche à code interne (préfixe 20) : le code scanné devient son code principal.
    Fiche qui a déjà un vrai code : il devient un code supplémentaire (autre pays, autre format).
    """
    nouveau = _normaliser_code(corps.ean.strip())
    if nouveau is None or nouveau.startswith("LOCAL-") or CODE_INTERNE_RE.match(nouveau):
        raise HTTPException(422, "code-barres invalide")
    if not u["proprietaire"]:  # S-01 : modification du catalogue partagé, limitée par compte
        _compter(cx, _cle_limite(f"code-barres:{u['id']}"), _seuil("SM_CODES_BARRES_MAX_HEURE", CODES_BARRES_MAX_HEURE),
                 FENETRE_DEMANDES, int(time.time()), "trop de codes-barres associés, réessaie plus tard")
    try:
        with cx.transaction():
            if _code_pris(cx, nouveau):
                raise HTTPException(409, "ce code-barres est déjà dans le Wiki")
            f = cx.execute("SELECT moderation FROM wiki WHERE ean = %s FOR UPDATE", (ean,)).fetchone()
            # Fiche refusée (#32) : inconnue pour un membre, comme dans toutes les autres routes (S-01).
            if f is None or (f["moderation"] == "refusee" and not u["proprietaire"]):
                raise HTTPException(404, "fiche inconnue")
            if CODE_INTERNE_RE.match(ean):
                cx.execute("UPDATE wiki SET ean = %s, maj = %s WHERE ean = %s", (nouveau, maintenant(), ean))
                _suivre_changement_de_code(cx, ean, nouveau)
                principal = nouveau
            else:
                cx.execute(
                    "INSERT INTO wiki_codes (ean, fiche, ajout) VALUES (%s, %s, %s)", (nouveau, ean, maintenant()),
                )
                # Une canette déjà enregistrée sous ce code rejoint la fiche, sauf si le compte l'a déjà.
                cx.execute(
                    "UPDATE collection c SET ean = %s, maj = %s WHERE c.ean = %s AND NOT EXISTS "
                    "(SELECT 1 FROM collection d WHERE d.user_id = c.user_id AND d.ean = %s)",
                    (ean, maintenant(), nouveau, ean),
                )
                cx.execute("DELETE FROM wiki_exclus WHERE ean = %s", (nouveau,))
                principal = ean
            r = cx.execute(f"SELECT {_colonnes_fiche(u["proprietaire"])} FROM wiki WHERE ean = %s", (principal,)).fetchone()
            # Même forme que les autres routes de fiche (je_cherche, je_possede, partage_doubles ; vue du propriétaire).
            fiche = _marquer_recherches(cx, [_fiche(r, u["proprietaire"])], u["id"])[0]
    except psycopg.errors.UniqueViolation:  # deux associations simultanées du même code
        raise HTTPException(409, "ce code-barres est déjà dans le Wiki") from None
    return fiche


@router.delete("/wiki/{ean}/code-barres/{code}")
def wiki_retirer_code(
    ean: str, code: str, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion),
) -> dict:
    """Retire un code-barres supplémentaire associé par erreur : réservé à OWNER_EMAIL."""
    _reserve_au_proprietaire(u)
    with cx.transaction():
        n = cx.execute("DELETE FROM wiki_codes WHERE ean = %s AND fiche = %s", (code, ean)).rowcount
        if n == 0:
            raise HTTPException(404, "code inconnu pour cette fiche")
        r = cx.execute(f"SELECT {COLONNES_FICHE} FROM wiki WHERE ean = %s", (ean,)).fetchone()
    return _fiche(r)


@router.delete("/wiki/{ean}", status_code=204)
def wiki_supprimer(ean: str, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> Response:
    """Supprime une fiche du catalogue partagé : réservé à OWNER_EMAIL."""
    _reserve_au_proprietaire(u)
    with cx.transaction():
        # Une canette n'existe que dans le Wiki : une fiche encore dans une collection ne se supprime pas.
        if cx.execute(
            "SELECT 1 FROM collection WHERE ean = %s OR ean IN (SELECT ean FROM wiki_codes WHERE fiche = %s) "
            "OR ean IN (SELECT ean FROM wiki_exclus WHERE vers = %s) LIMIT 1",
            (ean, ean, ean),
        ).fetchone():
            raise HTTPException(409, "cette canette est dans au moins une collection : suppression impossible")
        # Ses codes supplémentaires disparaissent avec elle et ne doivent pas la recréer non plus.
        cx.execute(
            "INSERT INTO wiki_exclus (ean, exclu) SELECT ean, %s FROM wiki_codes WHERE fiche = %s "
            "ON CONFLICT (ean) DO NOTHING",
            (maintenant(), ean),
        )
        n = cx.execute("DELETE FROM wiki WHERE ean = %s", (ean,)).rowcount
        if n:
            cx.execute("UPDATE wiki_exclus SET vers = NULL WHERE vers = %s", (ean,))  # plus de redirection
            cx.execute(
                "INSERT INTO wiki_exclus (ean, exclu) VALUES (%s, %s) ON CONFLICT (ean) DO NOTHING",
                (ean, maintenant()),
            )
    if n == 0:
        raise HTTPException(404, "fiche inconnue")
    return Response(status_code=204)


@router.post("/wiki/{ean}/signalement", status_code=201)
def wiki_signaler(
    ean: str, sig: Signalement, request: Request,
    u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion),
) -> dict:
    """Signale une erreur sur une fiche. Le motif est gardé sans lien avec le compte (comme la fiche)."""
    _limiter_ip(cx, request, "signalement", 20, int(time.time()))
    with cx.transaction():
        if not cx.execute("SELECT 1 FROM wiki WHERE ean = %s", (ean,)).fetchone():
            raise HTTPException(404, "fiche inconnue")
        cx.execute(
            "INSERT INTO wiki_signalements (fiche, motif, cree) VALUES (%s, %s, %s)", (ean, sig.motif, maintenant()),
        )
    return {"ok": True}


def _doublons_probables(cx: psycopg.Connection, nom: str) -> list[str]:
    """Noms de fiches très proches du nom proposé (doublon probable), hors fiches refusées."""
    # word_similarity : un nom existant contenu, à une faute près, dans le nom proposé (« Monster Mango Loko »
    # contient presque « Mango Loco »), sans pénaliser les mots en plus comme « Monster ».
    return [r["nom"] for r in cx.execute(
        "SELECT nom, GREATEST(similarity(sm_texte(nom), sm_texte(%s)), word_similarity(sm_texte(nom), sm_texte(%s))) AS score "
        "FROM wiki WHERE moderation <> 'refusee' AND nom <> '' ORDER BY score DESC, lower(nom) LIMIT 3",
        (nom, nom),
    ).fetchall() if r["score"] >= 0.6]


@router.post("/wiki/propositions", status_code=201)
def wiki_proposer(
    prop: Proposition, request: Request, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion),
) -> dict:
    """Un membre propose une canette au catalogue : elle est créée « à vérifier » (acceptée si c'est le propriétaire).

    Sans code-barres, le code est tiré du nom (convert.py). Un code déjà connu est refusé ; un nom très proche
    d'une fiche existante demande une confirmation (confirmer_doublon) pour éviter les doublons.
    """
    _limiter_ip(cx, request, "proposition", 30, int(time.time()))
    proprio = u["proprietaire"]
    if prop.ean.strip():
        ean = _normaliser_code(prop.ean.strip())
        if ean is None or ean.startswith("LOCAL-"):
            raise HTTPException(422, "code-barres invalide")
    else:
        ean = convert.nom_en_13_chiffres(prop.nom)
    with cx.transaction():
        if _code_pris(cx, ean) or cx.execute("SELECT 1 FROM wiki_exclus WHERE ean = %s", (ean,)).fetchone():
            raise HTTPException(409, "cette canette existe déjà dans le Wiki" if prop.ean.strip()
                                else "une canette du même nom existe déjà dans le Wiki")
        if not prop.confirmer_doublon:
            proches = _doublons_probables(cx, prop.nom)
            if proches:
                raise HTTPException(409, "doublon probable : " + " ; ".join(proches))
        r = cx.execute(
            """INSERT INTO wiki (ean, nom, volume, categorie, flavor, region, variante, photo, source, moderation, cree, maj)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'proposition', %s, %s, %s)
               RETURNING """ + _colonnes_fiche(proprio),
            (ean, prop.nom, prop.volume, prop.categorie, prop.flavor, prop.region, prop.variante,
             prop.photo, "acceptee" if proprio else "en_attente", maintenant(), maintenant()),
        ).fetchone()
    return _fiche(r, proprio)


@router.post("/wiki/{ean}/moderation")
def wiki_moderer(ean: str, d: Decision, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Le propriétaire accepte ou refuse une fiche ; chaque décision est gardée dans l'historique."""
    _reserve_au_proprietaire(u)
    with cx.transaction():
        if cx.execute("UPDATE wiki SET moderation = %s, maj = %s WHERE ean = %s", (d.decision, maintenant(), ean)).rowcount == 0:
            raise HTTPException(404, "fiche inconnue")
        cx.execute(
            "INSERT INTO wiki_moderations (fiche, decision, motif, cree) VALUES (%s, %s, %s, %s)",
            (ean, d.decision, " ".join(d.motif.split()), maintenant()),
        )
        r = cx.execute(f"SELECT {COLONNES_FICHE} FROM wiki WHERE ean = %s", (ean,)).fetchone()
    return _fiche(r, proprietaire=True)


@router.post("/wiki/signalements/{ident}/traite")
def wiki_signalement_traite(ident: int, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Le propriétaire classe un signalement (corrigé ou rejeté) ; renvoie la fiche à jour."""
    _reserve_au_proprietaire(u)
    with cx.transaction():
        s = cx.execute(
            "UPDATE wiki_signalements SET traite = %s WHERE id = %s AND traite IS NULL RETURNING fiche",
            (maintenant(), ident),
        ).fetchone()
        if s is None:
            raise HTTPException(404, "signalement inconnu ou déjà traité")
        r = cx.execute(f"SELECT {COLONNES_FICHE} FROM wiki WHERE ean = %s", (s["fiche"],)).fetchone()
    return _fiche(r, proprietaire=True)


# --- Fusion de fiches (SM-037) : propriétaire seulement ; logique et inventaire dans api/_sm/fusion.py ------------


class Fusion(BaseModel):
    gardee: str = Field(min_length=1, max_length=64)
    absorbee: str = Field(min_length=1, max_length=64)


def _vue_fusion(cx: psycopg.Connection, plan: dict) -> dict:
    """Prévisualisation : les deux fiches (vue du propriétaire) et ce que la fusion fera."""
    fiches = {r["ean"]: _fiche(r, proprietaire=True) for r in cx.execute(
        f"SELECT {COLONNES_FICHE} FROM wiki WHERE ean = ANY(%s)", ([plan["a"]["ean"], plan["b"]["ean"]],))}
    return {"gardee": fiches[plan["a"]["ean"]], "absorbee": fiches[plan["b"]["ean"]], **fusion.resume(plan)}


@router.get("/admin/fusions/apercu")
def fusion_apercu(
    gardee: str = Query(max_length=64), absorbee: str = Query(max_length=64),
    u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion),
) -> dict:
    """Ce que la fusion de « absorbee » dans « gardee » fera, sans rien écrire (transaction annulée)."""
    _reserve_au_proprietaire(u)
    try:
        with cx.transaction(force_rollback=True):
            return _vue_fusion(cx, fusion.planifier(cx, gardee, absorbee))
    except fusion.FusionImpossible as e:
        raise HTTPException(e.code, e.detail) from None


@router.post("/admin/fusions", status_code=201)
def fusion_faire(f: Fusion, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Fusionne B (absorbee) dans A (gardee), en une transaction ; renvoie la ligne du journal et la fiche A."""
    _reserve_au_proprietaire(u)
    try:
        with cx.transaction():
            j = fusion.fusionner(cx, f.gardee, f.absorbee, maintenant())
            r = cx.execute(f"SELECT {COLONNES_FICHE} FROM wiki WHERE ean = %s", (j["gardee"],)).fetchone()
    except fusion.FusionImpossible as e:
        raise HTTPException(e.code, e.detail) from None
    return {**j, "fiche": _fiche(r, proprietaire=True)}


@router.get("/admin/fusions")
def fusion_journal(u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> list[dict]:
    """Journal des fusions, la plus récente d'abord (sans les instantanés)."""
    _reserve_au_proprietaire(u)
    with cx.transaction():
        return cx.execute(
            "SELECT id, gardee, absorbee, resume, cree, annulee, instantane -> 'b' ->> 'nom' AS nom_absorbee, "
            "(SELECT nom FROM wiki WHERE ean = gardee) AS nom_gardee FROM wiki_fusions ORDER BY id DESC LIMIT 100",
        ).fetchall()


@router.post("/admin/fusions/{fusion_id}/annulation")
def fusion_annuler(fusion_id: int, u: dict = Depends(utilisateur), cx: psycopg.Connection = Depends(connexion)) -> dict:
    """Annule une fusion si l'état d'avant peut être rétabli exactement ; sinon 409 avec les raisons."""
    _reserve_au_proprietaire(u)
    try:
        with cx.transaction():
            return fusion.annuler(cx, fusion_id, maintenant())
    except fusion.FusionImpossible as e:
        raise HTTPException(e.code, e.detail) from None


# --- Boîte de contact : e-mails reçus par Resend, transférés vers la boîte du propriétaire -------------------
# Resend reçoit tout le courrier de stackmonsters.fr et de mail.stackmonsters.fr (MX) et appelle ce webhook à chaque
# e-mail (événement email.received). Le webhook ne contient que les métadonnées : le contenu et les pièces
# jointes sont relus par l'API Receiving, puis l'e-mail est renvoyé à MAIL_TRANSFERT, avec l'adresse du client
# en « Répondre à ». Route publique, protégée par la signature Svix (RESEND_WEBHOOK_SECRET).

courrier = Routeur(prefix="/mail")
TOLERANCE_WEBHOOK = 300  # secondes d'écart admises sur svix-timestamp (rejeu d'une vieille requête)
PIECES_JOINTES_MAX = 30 * 1024 * 1024  # au-delà, les pièces jointes ne sont pas recopiées (limite d'envoi 40 Mo)


def _verifier_webhook_resend(corps: bytes, entetes) -> str:
    """Vérifie la signature Svix d'un webhook Resend ; renvoie l'identifiant du message (svix-id)."""
    secret = os.environ.get("RESEND_WEBHOOK_SECRET", "").strip()
    if not secret.startswith("whsec_"):
        raise HTTPException(503, "transfert des e-mails non configuré")
    ident = entetes.get("svix-id") or entetes.get("webhook-id")
    horodatage = entetes.get("svix-timestamp") or entetes.get("webhook-timestamp")
    signatures = entetes.get("svix-signature") or entetes.get("webhook-signature")
    if not (ident and horodatage and signatures):
        raise HTTPException(400, "en-têtes de signature manquants")
    try:
        ecart = abs(time.time() - int(horodatage))
    except ValueError:
        raise HTTPException(400, "horodatage invalide") from None
    if ecart > TOLERANCE_WEBHOOK:
        raise HTTPException(401, "requête trop ancienne")
    try:
        cle = base64.b64decode(secret.split("_", 1)[1])
    except (binascii.Error, ValueError):
        raise HTTPException(503, "secret du webhook invalide") from None
    attendue = base64.b64encode(
        hmac.new(cle, f"{ident}.{horodatage}.".encode() + corps, hashlib.sha256).digest()
    ).decode()
    for signature in signatures.split():
        version, _, valeur = signature.partition(",")
        if version == "v1" and hmac.compare_digest(valeur, attendue):
            return ident
    raise HTTPException(401, "signature invalide")


def appel_resend(methode: str, chemin: str, corps: dict | None = None, entetes: dict | None = None) -> dict:
    """Appel JSON à l'API Resend (lecture d'un e-mail reçu, envoi)."""
    cle = os.environ.get("RESEND_API_KEY")
    if not cle:
        raise HTTPException(503, "envoi d'e-mail non configuré")
    req = urllib.request.Request(
        "https://api.resend.com" + chemin, method=methode,
        data=json.dumps(corps).encode() if corps is not None else None,
        headers={"Authorization": f"Bearer {cle}", "Content-Type": "application/json", "User-Agent": "stackmonster/1",
                 **(entetes or {})},
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as exc:
        logger.warning("Resend a répondu HTTP %d sur %s %s", exc.code, methode, chemin.split("?")[0])
        raise HTTPException(502, "le fournisseur d'e-mail a refusé la requête") from None
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        logger.warning("Service Resend injoignable (%s)", type(exc).__name__)
        raise HTTPException(502, "fournisseur d'e-mail injoignable") from None


def telecharger(url: str) -> bytes:
    """Contenu d'une pièce jointe reçue (lien signé de Resend, valable une heure)."""
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "stackmonster/1"}), timeout=20) as r:
        return r.read()


def _texte_en_html(texte: str) -> str:
    import html as _html
    return "<pre style=\"white-space:pre-wrap;font:14px/1.5 sans-serif;margin:0\">" + _html.escape(texte) + "</pre>"


@courrier.post("/entrant")
async def mail_entrant(request: Request) -> dict:
    """Webhook Resend email.received : transfère l'e-mail reçu vers MAIL_TRANSFERT."""
    import html as _html

    corps = await request.body()
    ident = _verifier_webhook_resend(corps, request.headers)
    try:
        evenement = json.loads(corps)
    except ValueError:
        raise HTTPException(400, "contenu invalide") from None
    if evenement.get("type") != "email.received":
        return {"ignore": evenement.get("type")}  # autre événement : rien à faire, pas de nouvel essai
    destination = os.environ.get("MAIL_TRANSFERT", "").strip()
    if not destination:
        raise HTTPException(503, "adresse de transfert non configurée")
    email_id = (evenement.get("data") or {}).get("email_id")
    if not email_id:
        raise HTTPException(400, "email_id manquant")

    recu = appel_resend("GET", f"/emails/receiving/{email_id}")
    expediteur = (recu.get("headers") or {}).get("from") or recu.get("from") or ""
    adresse = recu.get("from") or ""
    sujet = recu.get("subject") or "(sans objet)"
    pour = ", ".join(recu.get("to") or [])

    pieces, poids = [], 0
    if recu.get("attachments"):
        for pj in appel_resend("GET", f"/emails/receiving/{email_id}/attachments").get("data", []):
            if not pj.get("download_url") or poids + (pj.get("size") or 0) > PIECES_JOINTES_MAX:
                continue
            contenu = telecharger(pj["download_url"])
            poids += len(contenu)
            piece = {"filename": pj.get("filename") or "piece-jointe", "content": base64.b64encode(contenu).decode()}
            if pj.get("content_type"):
                piece["content_type"] = pj["content_type"]
            if pj.get("content_id") and pj.get("content_disposition") == "inline":
                piece["content_id"] = pj["content_id"]
            pieces.append(piece)
    omises = len(recu.get("attachments") or []) - len(pieces)

    bandeau = (
        "<div style=\"font:13px/1.5 sans-serif;color:#555;border-bottom:1px solid #ddd;padding:0 0 8px;margin:0 0 12px\">"
        f"<b>De :</b> {_html.escape(expediteur)}<br><b>À :</b> {_html.escape(pour)}"
        + (f"<br><b>{omises} pièce(s) jointe(s) trop lourde(s)</b> : à voir dans Resend (Emails → Receiving)." if omises else "")
        + "</div>"
    )
    contenu_html = recu.get("html") or _texte_en_html(recu.get("text") or "")
    envoi = {
        # Expéditeur sur mail.stackmonsters.fr : le seul domaine où l'envoi est activé dans Resend.
        "from": os.environ.get("MAIL_CONTACT", "StackMonsters Contact <contact@mail.stackmonsters.fr>"),
        "to": [destination],
        "reply_to": adresse or None,
        "subject": f"[Contact] {sujet}",
        "html": bandeau + contenu_html,
        "text": f"De : {expediteur}\nÀ : {pour}\n\n" + (recu.get("text") or ""),
    }
    if pieces:
        envoi["attachments"] = pieces
    envoi = {k: v for k, v in envoi.items() if v is not None}
    # Resend renvoie le webhook en cas d'échec avec le même svix-id : la clé d'idempotence évite un doublon.
    appel_resend("POST", "/emails", envoi, {"Idempotency-Key": f"transfert-{ident}"[:256]})
    return {"transfere": email_id}


# --- tâches planifiées (Vercel Cron) ---------------------------------------------------

taches = Routeur(prefix="/cron")


@taches.get("/purge-comptes")
def cron_purge_comptes(authorization: str | None = Header(default=None)) -> dict:
    """Effacement définitif des comptes dont le délai de grâce est écoulé (#3). Appelée chaque jour par Vercel Cron
    (vercel.json), qui envoie « Authorization: Bearer <CRON_SECRET> » ; à la main : même en-tête. Idempotente."""
    secret = os.environ.get("CRON_SECRET", "")
    if not secret:
        raise HTTPException(503, "CRON_SECRET non configuré")
    if not hmac.compare_digest((authorization or "").encode(), f"Bearer {secret}".encode()):
        raise HTTPException(401, "non autorisé")
    with base() as cx:
        effaces = purger_comptes(cx)
    if effaces:
        logger.warning("Purge des comptes : %d compte(s) effacé(s) après le délai de grâce", effaces)
    return {"effaces": effaces}


app = FastAPI(title="StackMonsters", version=VERSION, docs_url=None, redoc_url=None, openapi_url=None)

@app.get("/public/communaute")
@app.get("/api/public/communaute")
def communaute_publique(cx: psycopg.Connection = Depends(connexion_publique)) -> list[dict]:
    """Fil des photos explicitement partagées, accessible sans compte."""
    with cx.transaction():
        return cx.execute(
            "SELECT c.user_id, c.ean, COALESCE(NULLIF(w.nom, ''), c.nom) AS nom, c.ajout, "
            "u.nom_public, c.maj AS photo_version, "
            "(SELECT COUNT(*) FROM communaute_likes l WHERE l.auteur_id = c.user_id AND l.ean = c.ean) AS aime_count FROM collection c "
            "JOIN users u ON u.id = c.user_id LEFT JOIN wiki w ON w.ean = c.ean "
            "WHERE u.suppression_prevue_le IS NULL AND u.bloque IS NULL "
            "AND c.photo IS NOT NULL ORDER BY c.ajout DESC, c.maj DESC LIMIT 100"
        ).fetchall()


@app.get("/public/communaute/{user_id}/{ean}/photo")
@app.get("/api/public/communaute/{user_id}/{ean}/photo")
def communaute_photo_publique(user_id: int, ean: str, cx: psycopg.Connection = Depends(connexion_publique)) -> Response:
    """Photo de communauté accessible publiquement pour chaque publication."""
    with cx.transaction():
        r = cx.execute(
            "SELECT c.photo FROM collection c JOIN users m ON m.id = c.user_id "
            "WHERE c.user_id = %s AND c.ean = %s "
            "AND m.suppression_prevue_le IS NULL AND m.bloque IS NULL",
            (user_id, ean),
        ).fetchone()
    return _reponse_photo(r["photo"] if r else None)


@app.get("/public/wiki/recherche")
@app.get("/api/public/wiki/recherche")
def wiki_recherche_publique(
    q: str = Query(default="", max_length=120),
    categorie: str = Query(default="", max_length=80),
    region: str = Query(default="", max_length=80),
    variante: str = Query(default="", max_length=40),
    tri: Literal["pertinence", "nom", "recent"] = "pertinence",
    page: int = Query(default=1, ge=1, le=10_000),
    par_page: int = Query(default=24, ge=1, le=PAR_PAGE_MAX),
    cx: psycopg.Connection = Depends(connexion_publique),
) -> dict:
    """Catalogue public en lecture seule : aucune donnée de collection ou de recherche personnelle."""
    q = " ".join(q.split())
    conditions, params = ["moderation <> 'refusee'"], []
    for mot in (q.split() if q else []):
        conditions.append(f"({DOC_RECHERCHE} LIKE sm_texte(%s) OR EXISTS (SELECT 1 FROM wiki_codes k WHERE k.fiche = wiki.ean AND k.ean = %s))")
        params.extend([_motif_like(mot), mot])
    if categorie:
        conditions.append("COALESCE(NULLIF(categorie, ''), gamme) = %s")
        params.append(categorie)
    if region:
        conditions.append("region = %s")
        params.append(region)
    if variante:
        conditions.append("variante = %s")
        params.append(variante)
    ordre = "cree DESC, ean" if tri == "recent" else "(nom = ''), lower(nom), ean"
    where = " WHERE " + " AND ".join(conditions)
    with cx.transaction():
        lignes = cx.execute(
            f"SELECT {_colonnes_fiche(False)}, COUNT(*) OVER () AS total_filtre FROM wiki{where} ORDER BY {ordre} LIMIT %s OFFSET %s",
            (*params, par_page, (page - 1) * par_page),
        ).fetchall()
        total = lignes[0]["total_filtre"] if lignes else (
            cx.execute(f"SELECT COUNT(*) AS n FROM wiki{where}", params).fetchone()["n"] if page > 1 else 0
        )
        total_catalogue = cx.execute("SELECT COUNT(*) AS n FROM wiki WHERE moderation <> 'refusee'").fetchone()["n"]
    return {
        "peut_editer": False,
        "fiches": [_fiche(r, False) for r in lignes],
        "je_cherche": 0,
        "total": total,
        "total_catalogue": total_catalogue,
        "page": page,
        "pages": max(1, -(-total // par_page)),
        "suggestions": [],
        "signalees": 0,
        "a_verifier": 0,
    }


@app.get("/public/wiki/{ean}/photo")
@app.get("/api/public/wiki/{ean}/photo")
def wiki_photo_publique(ean: str, cx: psycopg.Connection = Depends(connexion_publique)) -> Response:
    """Photo publique uniquement si la fiche est visible dans le catalogue."""
    with cx.transaction():
        r = cx.execute("SELECT photo FROM wiki WHERE ean = %s AND moderation <> 'refusee'", (ean,)).fetchone()
    return _reponse_photo(r["photo"] if r else None)



@app.middleware("http")
async def _cache_prive(request: Request, call_next):
    """Réponses de l'API : jamais en cache partagé, ni réutilisées pour un autre jeton (#38).

    Par défaut `Cache-Control: private, no-store` (les routes qui choisissent leur politique, comme les photos,
    la gardent) et toujours `Vary: Authorization` : une réponse obtenue avec un jeton ne correspond jamais à une
    requête portant un autre jeton (cache HTTP du navigateur, Cache API du service worker, intermédiaires).
    """
    reponse = await call_next(request)
    reponse.headers.setdefault("Cache-Control", "private, no-store")
    vary = [v.strip() for v in reponse.headers.get("Vary", "").split(",") if v.strip()]
    if not any(v.lower() == "authorization" for v in vary):
        reponse.headers["Vary"] = ", ".join([*vary, "Authorization"])
    return reponse


# --- CORS : administration dans le Dashboard (SM-038) ------------------------------------------------------------
# Le Dashboard (autre origine) appelle l'API avec le jeton du compte propriétaire (en-tête Authorization, jamais de
# cookie) : seules les origines listées dans SM_ADMIN_ORIGINS (séparées par des virgules, adresses exactes) sont
# autorisées. Aucune origine joker : « * » et toute adresse qui en contient un sont ignorés ; en production, https
# seulement. Sans la variable : aucune réponse CORS, comme avant. L'autorisation reste celle de chaque route (403).
ORIGINE_RE = re.compile(r"^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?$")


def origines_admin() -> tuple[str, ...]:
    production = os.environ.get("VERCEL_ENV") == "production"
    origines = []
    for o in os.environ.get("SM_ADMIN_ORIGINS", "").split(","):
        o = o.strip().rstrip("/")
        if ORIGINE_RE.match(o) and (o.startswith("https://") or not production):
            origines.append(o)
    return tuple(origines)


class CorsAdministration:
    """CORSMiddleware de Starlette, avec la liste d'origines relue dans l'environnement (une instance par liste)."""

    def __init__(self, app) -> None:  # noqa: ANN001
        self.app, self._cors = app, {}

    async def __call__(self, scope, receive, send) -> None:  # noqa: ANN001
        origines = origines_admin() if scope["type"] == "http" else ()
        if not origines:
            return await self.app(scope, receive, send)
        if origines not in self._cors:
            from starlette.middleware.cors import CORSMiddleware

            self._cors = {origines: CORSMiddleware(
                self.app, allow_origins=list(origines), allow_credentials=False,
                allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"], allow_headers=["Authorization", "Content-Type"],
                expose_headers=["Retry-After"], max_age=600,
            )}
        return await self._cors[origines](scope, receive, send)


app.add_middleware(CorsAdministration)


@app.exception_handler(RequestValidationError)
async def _validation_lisible(_: Request, e: RequestValidationError) -> JSONResponse:
    """422 avec un message lisible (« volume attendu en ml… ») au lieu de la liste brute de Pydantic."""
    messages = [str(err.get("msg", "")).removeprefix("Value error, ") for err in e.errors()]
    return JSONResponse(status_code=422, content={"detail": " ; ".join(m for m in messages if m) or "données invalides"})

for r in (auth, router, courrier, taches):  # avec et sans le préfixe /api (selon ce que Vercel transmet)
    app.include_router(r)
    app.include_router(r, prefix="/api")
