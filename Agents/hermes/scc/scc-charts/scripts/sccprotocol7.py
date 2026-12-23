"""The last of protocol 7: reading charts that aren't groups yet, as static/Server/protocol7.js does."""

from scccrypto import (
    InvalidUnwrap, aes_key_unwrap, b64d, decrypt_json, hkdf, is_nostr_key, secp256k1_shared_secret, sha256_hex, serialization, ec,
    verify_signature
)


def header_message(chart_uuid, hv, mode, owner):
    return f"tc2-header\n{chart_uuid}\n{hv}\n{mode}\n{owner}".encode("utf-8")


def content_message(chart_uuid, rev, ciphertext):
    return f"tc2-content\n{chart_uuid}\n{rev}\n{sha256_hex(ciphertext)}".encode("utf-8")


def migration_message(old_key, nostr_key):
    return f"scc-identity-migration-v1\n{old_key}\n{nostr_key}".encode("utf-8")


def self_wrapping_key(ident, chart_uuid):
    shared = secp256k1_shared_secret(ident["nostrPrivateKey"], ident["nostrPublicKey"])
    return hkdf(shared, chart_uuid.encode("utf-8"), b"tc2-chart-key")


def legacy_wrapping_key(ident, chart_uuid):
    legacy = ident.get("legacyKeys") or {}
    if not legacy.get("ecdhPrivateKey"):
        return None
    private_key = serialization.load_der_private_key(b64d(legacy["ecdhPrivateKey"]), password=None)
    shared = private_key.exchange(ec.ECDH(), serialization.load_der_public_key(b64d(legacy["ecdhPublicKey"])))
    return hkdf(shared, chart_uuid.encode("utf-8"), b"tc2-chart-key")


def unwrap_chart_key(ident, chart_uuid, wrapped_b64):
    try:
        return aes_key_unwrap(self_wrapping_key(ident, chart_uuid), b64d(wrapped_b64))
    except InvalidUnwrap:
        legacy = legacy_wrapping_key(ident, chart_uuid)
        if legacy is None:
            raise
        return aes_key_unwrap(legacy, b64d(wrapped_b64))


def own_keys(ident):
    """The identity's Nostr key and, if it had one, its old P-256 signing key."""
    return [k for k in (ident["nostrPublicKey"], (ident.get("legacyKeys") or {}).get("signingPublicKey")) if k]


def migration_links(item):
    """The item's migration records as {old key: Nostr key}. Raises ValueError if any does not verify."""
    links = {}
    for record in item.get("migrations") or []:
        old, new = record.get("old_key"), record.get("nostr_key")
        if not is_nostr_key(new) or not isinstance(old, str) or is_nostr_key(old):
            raise ValueError("migration record invalid")
        message = migration_message(old, new)
        if not (verify_signature(old, record.get("old_sig"), message) and verify_signature(new, record.get("nostr_sig"), message)):
            raise ValueError("migration record invalid")
        links[old] = new
    return links


def read_item(item, ident, pinned=None):
    """Verify and decrypt a chart the server sent. Returns (chart or None when deleted, owner, mode); raises ValueError."""
    chart_uuid, links, own = item["uuid"], migration_links(item), own_keys(ident)

    def same_key(a, b):
        return a == b or (a in own and b in own) or links.get(a) == b or links.get(b) == a

    owner, mode = pinned, "private"
    if item["hv"]:
        if pinned and not same_key(item["owner"], pinned):
            raise ValueError("header signed by a different owner")
        if not verify_signature(item["owner"], item["header_sig"], header_message(chart_uuid, item["hv"], item["mode"], item["owner"])):
            raise ValueError("header signature invalid")
        owner, mode = item["owner"], item["mode"]
    if not owner and item.get("author") not in own:
        raise ValueError("nothing signed says who owns it")
    owner = owner or item["author"]
    canonical = ident["nostrPublicKey"] if owner in own else links.get(owner, owner)
    if mode == "deleted" or item.get("tombstone"):
        return None, canonical, "deleted"
    if not item.get("data"):
        raise ValueError("no content")
    legacy, ciphertext = item.get("legacy") and item["rev"] == 1, b64d(item["data"])
    if not verify_signature(item["author"], item["content_sig"], ciphertext if legacy else content_message(chart_uuid, item["rev"], ciphertext)):
        raise ValueError("content signature invalid")
    key = unwrap_chart_key(ident, chart_uuid, item["wrapped_key"])
    chart = decrypt_json(key, item["data"], None if legacy else f"{chart_uuid}:{item['rev']}".encode("utf-8"))
    if not item["hv"]:
        mode = "edit" if chart.get("acceptingEdits") else "view" if chart.get("shared") else "private"
    if not same_key(item["author"], owner) and mode != "edit":
        raise ValueError("content written by a non-editor")
    return chart, canonical, mode


def other_people(chart, item, ident):
    """Whoever else a chart's collaborators name and hasn't left. The app moves such a chart over and invites them."""
    links, own = migration_links(item), own_keys(ident)
    left = {links.get(entry["key"], entry["key"]) for entry in item.get("left") or []}
    people = {links.get(c.get("publicKey"), c.get("publicKey")) for c in chart.get("collaborators") or [] if c.get("publicKey") not in own}
    return {key for key in people if key} - left
