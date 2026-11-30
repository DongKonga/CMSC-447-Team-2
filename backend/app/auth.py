"""
Authentication and password hashing utilities using Python's standard library.
Uses PBKDF2-HMAC-SHA256 with random per-password salts (100,000 iterations).
Requires zero external dependencies.
"""

import hashlib
import secrets


def hash_password(password: str) -> str:
    """
    Hash a plain-text password using PBKDF2-HMAC-SHA256 and a 16-byte random salt.
    Format: salt$hex_digest
    """
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt.encode("utf-8"),
        100_000,
    )
    return f"{salt}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    """
    Verify a plain-text password against a stored PBKDF2-HMAC-SHA256 hash string.
    Uses constant-time comparison to prevent timing attacks.
    """
    try:
        salt, expected_hex = stored_hash.split("$", 1)
        dk = hashlib.pbkdf2_hmac(
            "sha256",
            password.encode("utf-8"),
            salt.encode("utf-8"),
            100_000,
        )
        return secrets.compare_digest(dk.hex(), expected_hex)
    except Exception:
        return False
