"""A shop's own public contact details from its own website: its Instagram account and email address.

Used only for Knewdle NOW's one-to-one outreach (Pulse's Outreach queue, where the owner sends each message by
hand). Kept out of the public repo: the styles job hands them to the Worker's private database.
"""
from __future__ import annotations

import re
from urllib.parse import unquote, urljoin, urlparse

IG_SKIP = {"p", "reel", "reels", "explore", "accounts", "stories", "tv", "about", "developer", "legal", "direct", "share", "web"}
IG_HANDLE = re.compile(r"^[a-z0-9._]{1,30}$")
EMAIL = re.compile(r"[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}")
EMAIL_SKIP = re.compile(r"(example\.|sentry|wixpress|wix\.com|godaddy|squarespace|domain\.com|yourdomain|email\.com|"
                        r"\.(png|jpe?g|gif|webp|svg)$|^(no-?reply|donotreply|privacy|abuse|webmaster|postmaster)@)", re.I)


def instagram_of(soup, base: str) -> str | None:
    for a in soup.find_all("a", href=True):
        href = urljoin(base, a["href"].strip())
        u = urlparse(href)
        host = (u.hostname or "").lower().removeprefix("www.").removeprefix("m.")
        if host not in ("instagram.com", "instagr.am"):
            continue
        parts = [p for p in u.path.split("/") if p]
        if not parts:
            continue
        h = parts[0].lower().lstrip("@")
        if h in IG_SKIP or not IG_HANDLE.match(h):
            continue
        return h
    return None


def email_of(soup, base: str, text: str = "") -> str | None:
    site = (urlparse(base).hostname or "").lower().removeprefix("www.")
    found: list[str] = []
    for a in soup.find_all("a", href=True):
        h = a["href"].strip()
        if h.lower().startswith("mailto:"):
            addr = unquote(h[7:].split("?")[0]).strip()
            if EMAIL.fullmatch(addr):
                found.append(addr)
    if not found:
        found = EMAIL.findall(text or soup.get_text(" ", strip=True))
    found = [e.lower() for e in found if not EMAIL_SKIP.search(e)]
    if not found:
        return None
    # The shop's own domain first (info@theshop.com), then any other.
    same = [e for e in found if site and e.split("@")[1].endswith(site.split(".", 1)[-1] if site.count(".") > 1 else site)]
    return (same or found)[0]
