"""Login for the web interface (single admin account, signed session cookie)."""
from __future__ import annotations

import base64
import hashlib
import hmac
import os
import time

COOKIE = "hc_session"
SESSION_TTL = 7 * 86400


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 240_000)
    return "pbkdf2$240000$" + base64.b64encode(salt).decode() + "$" + base64.b64encode(dk).decode()


def verify_password(password: str, stored: str) -> bool:
    try:
        _algo, iterations, salt_b64, dk_b64 = stored.split("$")
        salt = base64.b64decode(salt_b64)
        dk = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, int(iterations))
        return hmac.compare_digest(dk, base64.b64decode(dk_b64))
    except Exception:
        return False


def make_token(secret: bytes, username: str, pw_hash: str) -> str:
    exp = int(time.time()) + SESSION_TTL
    # binding the token to the password hash invalidates sessions on password change
    payload = f"{username}|{exp}|{hashlib.sha256(pw_hash.encode()).hexdigest()[:12]}"
    sig = hmac.new(secret, payload.encode(), hashlib.sha256).hexdigest()
    return base64.urlsafe_b64encode(f"{payload}|{sig}".encode()).decode()


def check_token(secret: bytes, token: str | None, username: str, pw_hash: str) -> bool:
    if not token:
        return False
    try:
        raw = base64.urlsafe_b64decode(token.encode()).decode()
        user, exp, pwh, sig = raw.split("|")
    except Exception:
        return False
    payload = f"{user}|{exp}|{pwh}"
    good = hmac.new(secret, payload.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(good, sig):
        return False
    if user != username or int(exp) < time.time():
        return False
    return pwh == hashlib.sha256(pw_hash.encode()).hexdigest()[:12]
