"""Shop contacts (Instagram, email) added by hand, sent privately to Pulse's Outreach queue.

The repo is public and so are workflow inputs, so a contact never travels in the clear:
  seal:   python -m menucheck.sealed_contacts seal '[{"site": "kokororamennc.com", "ig": "kokororamen.raleigh"}]'
          -> prints a sealed text (X25519 + ChaCha20-Poly1305) for the "Add shop contacts" workflow.
  open:   the workflow (which alone holds PULSE_KEY) derives the private key from that secret, opens the text and
          writes the rows into the Worker's private database.
  pubkey: the workflow run with no input publishes the public key to menucheck/contact_pubkey.txt.
"""
import base64
import hashlib
import json
import os
import re
import sys
from pathlib import Path

from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305
from cryptography.hazmat.primitives.hashes import SHA256
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives import serialization

PUBKEY_FILE = Path(__file__).with_name("contact_pubkey.txt")
INFO = b"knewdle-contact-v1"
SITE = re.compile(r"^[a-z0-9.-]+\.[a-z]{2,}(/[a-z0-9._~/-]*)?$")
IG = re.compile(r"^[a-z0-9._]{1,30}$")
EMAIL = re.compile(r"^[^\s@']{1,64}@[a-z0-9.-]+\.[a-z]{2,}$")


def _key(shared: bytes) -> bytes:
    return HKDF(algorithm=SHA256(), length=32, salt=None, info=INFO).derive(shared)


def private_key(secret: str) -> X25519PrivateKey:
    return X25519PrivateKey.from_private_bytes(hashlib.sha256(b"knewdle-contact-v1:" + secret.encode()).digest())


def raw(pub: X25519PublicKey) -> bytes:
    return pub.public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)


def seal(rows: list[dict]) -> str:
    pub = X25519PublicKey.from_public_bytes(base64.b64decode(PUBKEY_FILE.read_text().strip()))
    eph = X25519PrivateKey.generate()
    nonce = os.urandom(12)
    ct = ChaCha20Poly1305(_key(eph.exchange(pub))).encrypt(nonce, json.dumps(clean(rows)).encode(), None)
    return base64.urlsafe_b64encode(raw(eph.public_key()) + nonce + ct).decode()


def unseal(text: str, secret: str) -> list[dict]:
    b = base64.urlsafe_b64decode(text.strip())
    eph, nonce, ct = X25519PublicKey.from_public_bytes(b[:32]), b[32:44], b[44:]
    return clean(json.loads(ChaCha20Poly1305(_key(private_key(secret).exchange(eph))).decrypt(nonce, ct, None)))


def clean(rows: list[dict]) -> list[dict]:
    out = []
    for r in rows:
        site = str(r.get("site") or "").strip().lower().removeprefix("https://").removeprefix("http://").removeprefix("www.").rstrip("/")
        ig = re.sub(r"^https?://(www\.)?instagram\.com/", "", str(r.get("ig") or "").strip().lower()).lstrip("@").split("/")[0].split("?")[0]
        em = str(r.get("email") or "").strip().lower()
        if not SITE.match(site):
            raise ValueError(f"bad site: {site!r}")
        if ig and not IG.match(ig):
            raise ValueError("bad instagram handle")
        if em and not EMAIL.match(em):
            raise ValueError("bad email")
        if ig or em:
            out.append({"site": site, "ig": ig or None, "email": em or None})
    return out


def sql(rows: list[dict], day: str) -> str:
    q = lambda v: "NULL" if v is None else "'" + v.replace("'", "''") + "'"
    return "\n".join(
        f"INSERT INTO shop_contacts (site, ig, email, updated) VALUES ({q(r['site'])}, {q(r['ig'])}, {q(r['email'])}, {q(day)}) "
        "ON CONFLICT (site) DO UPDATE SET ig = COALESCE(excluded.ig, ig), email = COALESCE(excluded.email, email), updated = excluded.updated;"
        for r in rows) + "\n"


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "seal":
        print(seal(json.loads(sys.argv[2])))
    elif cmd == "pubkey":
        PUBKEY_FILE.write_text(base64.b64encode(raw(private_key(os.environ["PULSE_KEY"]).public_key())).decode() + "\n")
    elif cmd == "open":   # open $SEALED, write SQL to argv[2]; prints only how many rows (never the contacts)
        import datetime
        rows = unseal(os.environ["SEALED"], os.environ["PULSE_KEY"])
        Path(sys.argv[2]).write_text(sql(rows, datetime.date.today().isoformat()) if rows else "")
        print(f"{len(rows)} contact(s) ready")
