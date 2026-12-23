import base64
import hashlib
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scc  # noqa: E402
import scccrypto  # noqa: E402
import sccprotocol7  # noqa: E402

# Shared with static/Server/nostrKeys.test.mjs: both implementations must agree.
VECTOR = {
    "signingPrivateKey": "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgvVhDnJCfRpEMVBbUz9LVQQae4/r0usTWb4jbunaqwZShRANCAAQv9Ssiio1IXOh05c8u6/CK8ZlRZS8WRIRaPYKQT/jziTt+EsGUg98V0DaVraDBKofcbuNg5LGtXdfaIfWJFBKT",
    "nostrPrivateKey": "6796bca6557a6ec36bf21eb4291ad43342516eb55442fe5ac2927e1c182959ae",
    "nostrPublicKey": "903ed21378d44d168754aeaa5da8e08dcff2379d6a69053cd39d2a0e546b6834",
    "sharedSecret": "9ca63aeb064f02f207a9034f65fe578395b8277c18459754f6d784705d5982b1",
    "chartKey": "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
    "chartUuid": "6f1c1a52-8f0e-4a39-9c63-2f9b1c4f7d10",
    "wrappedChartKey": "/uwcW2fQHGcAMXeqYdNRTa3qfKvGQ5FTabU0mKCSdXYZgJWncO/29g==",
    "browserSignature": "aqp8cyL772Pjf83Y01T8TjkBvRUqqXvBufBptAfjiSaOWKtzp9M0TOPMMa2AdeFdfdB/HsJmH1XZzd/JF+tS5w==",
}
BROWSER_SIGNED = ("scc-identity-migration-v1\nX\n" + VECTOR["nostrPublicKey"]).encode("utf-8")


class NostrKeyTests(unittest.TestCase):
    def setUp(self):
        self.ident = scc.build_identity("https://example.test", "Agent",
                                        {"signingPrivateKey": VECTOR["signingPrivateKey"]})

    def test_derivation_matches_the_browser(self):
        self.assertEqual(scc.derive_nostr_private_key(VECTOR["signingPrivateKey"]), VECTOR["nostrPrivateKey"])
        self.assertEqual(self.ident["nostrPublicKey"], VECTOR["nostrPublicKey"])
        self.assertEqual(self.ident["userId"], hashlib.sha256(VECTOR["nostrPublicKey"].encode()).hexdigest())
        self.assertFalse(self.ident["serverMigrated"])
        self.assertIn("signingPrivateKey", self.ident["legacyKeys"])

    def test_wrap_matches_the_browser(self):
        self.assertEqual(scccrypto.secp256k1_shared_secret(VECTOR["nostrPrivateKey"], VECTOR["nostrPublicKey"]).hex(),
                         VECTOR["sharedSecret"])
        self.assertEqual(sccprotocol7.unwrap_chart_key(self.ident, VECTOR["chartUuid"], VECTOR["wrappedChartKey"]).hex(), VECTOR["chartKey"])

    def test_legacy_wrapped_key_still_unwraps(self):
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.hazmat.primitives import serialization
        ecdh = ec.generate_private_key(ec.SECP256R1())
        ecdh_b64 = base64.b64encode(ecdh.private_bytes(serialization.Encoding.DER, serialization.PrivateFormat.PKCS8,
                                                       serialization.NoEncryption())).decode()
        ident = scc.build_identity("https://example.test", "Agent",
                                   {"signingPrivateKey": VECTOR["signingPrivateKey"], "ecdhPrivateKey": ecdh_b64})
        old = scccrypto.aes_key_wrap(sccprotocol7.legacy_wrapping_key(ident, VECTOR["chartUuid"]), bytes.fromhex(VECTOR["chartKey"]))
        self.assertEqual(sccprotocol7.unwrap_chart_key(ident, VECTOR["chartUuid"], scccrypto.b64e(old)).hex(), VECTOR["chartKey"])

    def test_schnorr_signatures_cross_verify(self):
        self.assertTrue(scccrypto.verify_signature(VECTOR["nostrPublicKey"], VECTOR["browserSignature"], BROWSER_SIGNED))
        signature = scccrypto.sign_schnorr(b"tc2-left\nchart\n1", self.ident)
        self.assertTrue(scccrypto.verify_signature(VECTOR["nostrPublicKey"], signature, b"tc2-left\nchart\n1"))
        self.assertFalse(scccrypto.verify_signature(VECTOR["nostrPublicKey"], signature, b"tc2-left\nchart\n2"))

    def test_a_contact_link_stands_for_the_key_in_it(self):
        npub = scccrypto.npub_of(VECTOR["nostrPublicKey"])
        for text in (npub, f" {npub.upper()} ", f"https://example.test/#contact={npub}&name=Sam%20Okafor", f"https://example.test/#name=Sam&contact={npub}"):
            self.assertEqual(scccrypto.public_key_of(text), VECTOR["nostrPublicKey"], text)
        for text in ("Sam", "", None, "https://example.test/#contact=Sam", f"https://example.test/{npub}", f"https://example.test/#contact={npub[:-1]}"):
            self.assertIsNone(scccrypto.public_key_of(text), text)

    def test_migration_records_link_old_and_new_keys(self):
        old_key = self.ident["legacyKeys"]["signingPublicKey"]
        message = sccprotocol7.migration_message(old_key, self.ident["nostrPublicKey"])
        record = {"old_key": old_key, "nostr_key": self.ident["nostrPublicKey"],
                  "old_sig": scccrypto.sign_p1363(message, VECTOR["signingPrivateKey"]),
                  "nostr_sig": scccrypto.sign_schnorr(message, self.ident)}
        self.assertEqual(sccprotocol7.migration_links({"migrations": [record]}), {old_key: self.ident["nostrPublicKey"]})
        forged = dict(record, old_sig=record["nostr_sig"])
        with self.assertRaises(ValueError):
            sccprotocol7.migration_links({"migrations": [forged]})

    def test_new_csv_columns(self):
        row = {"nostrPrivateKey": VECTOR["nostrPrivateKey"], "serverMigrated": "true",
               "legacySigningPublicKeyB64": self.ident["legacyKeys"]["signingPublicKey"]}
        ident = scc.build_identity("https://example.test", "Agent", scc.csv_source(row))
        self.assertEqual(ident["nostrPublicKey"], VECTOR["nostrPublicKey"])
        self.assertTrue(ident["serverMigrated"])
        self.assertTrue(scc.is_owner({"publicKey": self.ident["legacyKeys"]["signingPublicKey"]}, ident))


if __name__ == "__main__":
    unittest.main()
