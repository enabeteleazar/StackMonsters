"""Aides communes aux tests de suppression, de modération et de non-régression (ex-recette 0.7.1, fusion I-35)."""
import api.index as ix

D, E = "test-d@example.com", "test-e@example.com"
MANGO, ULTRA, PIPE = "2000000000015", "2000000000022", "2000000000039"


def _uid(email):
    with ix.base() as cx:
        r = cx.execute("SELECT id FROM users WHERE email = %s", (email,)).fetchone()
    return r["id"] if r else None


def _nb(email, ean=MANGO):
    with ix.base() as cx:
        r = cx.execute("SELECT c.nb FROM collection c JOIN users u ON u.id = c.user_id WHERE u.email = %s AND c.ean = %s",
                       (email, ean)).fetchone()
    return r["nb"] if r else None


def _statut(eid):
    with ix.base() as cx:
        return cx.execute("SELECT statut FROM echanges WHERE id = %s", (eid,)).fetchone()["statut"]
