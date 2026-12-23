"""Keys, signatures and encryption as static/Server/crypto.js and compress.js do them."""

import base64
import gzip
import hashlib
import hmac
import json
import os
import re
import sys
import zlib

MISSING_PACKAGES = []


class _NotInstalled:
    """Stands in for a missing package, so that `scc.py --help` works without it."""

    def __call__(self, *args, **kwargs):
        sys.exit(f"error: {missing_packages_message()}")

    def __getattr__(self, name):
        self()


def missing_packages_message():
    return (f"this Python ({sys.executable}) lacks {' and '.join(MISSING_PACKAGES)}. Run: {sys.executable} -m pip install cryptography coincurve "
            f"(if the system refuses that, make a virtual environment and run scc.py with its python)")


try:
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature, encode_dss_signature
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
    from cryptography.hazmat.primitives.keywrap import InvalidUnwrap, aes_key_unwrap, aes_key_wrap  # noqa: F401
except ImportError:
    MISSING_PACKAGES.append("cryptography")
    hashes = serialization = ec = decode_dss_signature = encode_dss_signature = AESGCM = HKDF = aes_key_unwrap = aes_key_wrap = _NotInstalled()
    InvalidUnwrap = ValueError
try:
    from coincurve import PrivateKey, PublicKey, PublicKeyXOnly
except ImportError:
    MISSING_PACKAGES.append("coincurve")
    PrivateKey = PublicKey = PublicKeyXOnly = _NotInstalled()


def b64e(data):
    return base64.b64encode(data).decode("ascii")


def b64d(text):
    return base64.b64decode(text, validate=True)


def sha256_hex(text):
    return hashlib.sha256(text.encode("utf-8") if isinstance(text, str) else text).hexdigest()


def hmac_hex(key, text):
    return hmac.new(key, text.encode("utf-8"), hashlib.sha256).hexdigest()


def hkdf(ikm, salt, info, length=32):
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=salt, info=info).derive(ikm)


def is_nostr_key(key):
    return isinstance(key, str) and re.fullmatch(r"[0-9a-f]{64}", key) is not None


def nostr_public_key(private_hex):
    return PrivateKey(bytes.fromhex(private_hex)).public_key_xonly.format().hex()


def secp256k1_shared_secret(private_hex, public_hex):
    """The 32-byte x-coordinate of the secp256k1 ECDH point."""
    return PublicKey(b"\x02" + bytes.fromhex(public_hex)).multiply(bytes.fromhex(private_hex)).format()[1:]


def sign_schnorr(data, ident):
    return b64e(PrivateKey(bytes.fromhex(ident["nostrPrivateKey"])).sign_schnorr(hashlib.sha256(data).digest()))


def sign_p1363(data, signing_private_b64):
    der = serialization.load_der_private_key(b64d(signing_private_b64), password=None).sign(data, ec.ECDSA(hashes.SHA256()))
    r, s = decode_dss_signature(der)
    return b64e(r.to_bytes(32, "big") + s.to_bytes(32, "big"))


def verify_signature(public_key, signature_b64, data):
    """Schnorr over SHA-256 of the data for a Nostr key, ECDSA P-256 for a base64 SPKI key."""
    if not is_nostr_key(public_key):
        return verify_p1363(public_key, signature_b64, data)
    try:
        sig = b64d(signature_b64 or "")
        return len(sig) == 64 and PublicKeyXOnly(bytes.fromhex(public_key)).verify(sig, hashlib.sha256(data).digest())
    except Exception:
        return False


def verify_p1363(public_b64, signature_b64, data):
    try:
        sig = b64d(signature_b64 or "")
        if len(sig) != 64:
            return False
        r, s = int.from_bytes(sig[:32], "big"), int.from_bytes(sig[32:], "big")
        serialization.load_der_public_key(b64d(public_b64)).verify(
            encode_dss_signature(r, s), data, ec.ECDSA(hashes.SHA256()))
        return True
    except Exception:
        return False


def gcm_encrypt(key, plaintext, aad=None):
    iv = os.urandom(12)
    return b64e(iv + AESGCM(key).encrypt(iv, plaintext, aad))


def gcm_decrypt(key, blob_b64, aad=None):
    raw = b64d(blob_b64)
    return AESGCM(key).decrypt(raw[:12], raw[12:], aad)


def encrypt_json(key, value, aad=None):
    # Escaped, since a name someone else wrote can hold half a character, which UTF-8 can't.
    text = value if isinstance(value, str) else json.dumps(value, separators=(",", ":"), allow_nan=False)
    return gcm_encrypt(key, gzip.compress(text.encode("utf-8"), mtime=0), aad)


def unzip(raw, limit):
    unzipper = zlib.decompressobj(wbits=31)
    data = unzipper.decompress(raw, limit + 1)
    if len(data) > limit or not unzipper.eof or unzipper.unused_data:
        raise ValueError("unpacks to too much, or isn't one gzip file")
    return data


def whole_number(digits):
    """As JavaScript reads it: beyond 2^53 only the nearest number it has."""
    value = float(digits)
    return int(value) if abs(value) <= 2 ** 53 else value


def read_json(text):
    """JSON as JavaScript reads it, which has no NaN or Infinity."""
    def refuse(constant):
        raise ValueError(f"{constant} is not JSON")
    return json.loads(text, parse_constant=refuse, parse_int=whole_number)


def decrypt_json(key, blob_b64, aad=None, limit=128 * 1024 * 1024):
    raw = gcm_decrypt(key, blob_b64, aad)
    if raw[:2] == b"\x1f\x8b":
        raw = unzip(raw, limit)
    return read_json(raw.decode("utf-8"))


# --------------------------------------------------------------------------- npub, how people write a public key (NIP-19)

BECH32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"


def _bech32_checksum(values):
    checksum = 1
    for value in values:
        top = checksum >> 25
        checksum = (checksum & 0x1FFFFFF) << 5 ^ value
        for i, generator in enumerate((0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3)):
            if top >> i & 1:
                checksum ^= generator
    return checksum


def _regroup(values, size, new_size, pad):
    held = bits = 0
    for value in values:
        held, bits = held << size | value, bits + size
        while bits >= new_size:
            bits -= new_size
            yield held >> bits & (1 << new_size) - 1
    if pad and bits:
        yield held << new_size - bits & (1 << new_size) - 1


NPUB_PREFIX = [*(ord(c) >> 5 for c in "npub"), 0, *(ord(c) & 31 for c in "npub")]


def npub_of(public_hex):
    data = list(_regroup(bytes.fromhex(public_hex), 8, 5, True))
    check = _bech32_checksum([*NPUB_PREFIX, *data, 0, 0, 0, 0, 0, 0]) ^ 1
    return "npub1" + "".join(BECH32[v] for v in [*data, *(check >> 5 * (5 - i) & 31 for i in range(6))])


def public_key_of(text):
    """The hex public key of an npub, of hex itself or of a contact link from the app, or None."""
    link = re.search(r"[#&]contact=(npub1\w+)", str(text or ""))
    text = (link[1] if link else str(text or "")).strip().lower()
    if is_nostr_key(text):
        return text
    if not re.fullmatch(f"npub1[{BECH32}]{{58}}", text):
        return None
    values = [BECH32.index(c) for c in text[5:]]
    return bytes(_regroup(values[:-6], 5, 8, False)).hex() if _bech32_checksum([*NPUB_PREFIX, *values]) == 1 else None
