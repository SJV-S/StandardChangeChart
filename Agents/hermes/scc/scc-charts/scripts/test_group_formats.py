"""The fixed formats of groups. Shared with static/Server/groupFormats.test.mjs: both implementations must agree."""
import json
import os
import sys
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sccgroups as groups  # noqa: E402
from scccrypto import nostr_public_key, sha256_hex  # noqa: E402

VECTOR = {
    "anaPrivateKey": "1111111111111111111111111111111111111111111111111111111111111111",
    "leoPrivateKey": "2222222222222222222222222222222222222222222222222222222222222222",
    "chart": "6f1c1a52-8f0e-4a39-9c63-2f9b1c4f7d10",
    "group": "446fe6e89d2c40cb225c863a8e5631a7",
    "contactsGroup": "2aa667a354e4eaea0f6fe451345ef5e6",
    "teamNonce": "abababababababababababababababab",
    "team": "d6a6a78064cd075861d177c1c7820b75",
    "groupKey": "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
    "keyId": "70c667d866f121b46ca7c8435bd6e72a",
    "teamKey": "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100",
    "link": "0123456789abcdef",
    "secret": "bc4e25a75da21fceb566cb9d26868a9b",
    "wrappedForLeo": "M+gY3ADw+EmjPGrDcK0r85shm49xQRWq38aAmEVtvUBL1d3JitQv/A==",
    "wrappedForTeam": "N4tSd67DR6rV5TdTjHU10oFSskMMepKMhZW4J78PeMC2SG9SghDZaA==",
    "wrappedOlder": "8+4gMtjZVvdo203Ot4SzjpQ+Yfy0Vkw/yNK8LVs8jKKLFZOpMuuyUA==",
    "request": '{"group":"446fe6e89d2c40cb225c863a8e5631a7","link":"0123456789abcdef","npub":"466d7fcae563e5cb09a0d1870bb580344804617879a14949cf22285f1bae3f27","name":"x"}',
    "proof": "455b1fd198bf8e2f8006fb6e18283e812274a4151b2470a1f56b59032b85716c",
    "stateText": '{"group":"446fe6e89d2c40cb225c863a8e5631a7","gv":1}',
    "stateSig": "UOfPe2/Vvhm1xYYmKluczTrvhXE3XE74nhQTRttlKE96txOceIn/t5PX7pGNfkAR4NSNPLAPWIwvNfKh6kMpSw==",
    "stateHash": "67e5c75784fce8759d2feb1af30eb14688994cb631eb1aa68d3ab2897a5b69db",
    "sealed": {
        "text": '{"type":"full","group":"446fe6e89d2c40cb225c863a8e5631a7","chart":"6f1c1a52-8f0e-4a39-9c63-2f9b1c4f7d10","key":"70c667d866f121b46ca7c8435bd6e72a","schema":33,"covers":0,"teams":{}}',
        "data": "Y6R6JtVE1Re2GfaieFhZ5+d4mjnkXok6oqbe9DqojUQZay9ADZen9IJ57XLSmIih5qEsdHL1e6EblTcStWK8z0P/uDtMSHajV2fePI5E7dtva7j45g1qHeAVr56x+IVpEjWTfpje09VN9yX0Qx/WX38DNbmVyQblAHMoeUGp3RASnzJuW8WiM9Cn9TaEyx45Bsw9eYZwVFLr7StUaRR6mKX+ZC9h",
        "sig": "VdVafDfPArr7gfuYslkZTo8uIcBVJd9BFN7iwZY6tm8PrzpgC6G3LNCMlBgJDDL8OcCjKYoU8i4CQ1KMSy7OMQ==",
    },
    "sealedHash": "23815410dbb7d41a7c0ed29fd0158ba19c4e94d549b20f38f2017db4b9a57f37",
    "nameForAna": "KsbFgf9SLYvg8joxLqMDZHviRw7JUgNSgIQJ++3WgVZojykK68M=",
    "contactRequest": {
        "text": '{"npub":"4f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa","to":"466d7fcae563e5cb09a0d1870bb580344804617879a14949cf22285f1bae3f27","name":"Pxnb7/0x9aTjz6cofAiKZ53dxvIw7EUYEIZMcHeT+WB5K8m9CBRSTC4=","at":1800000000000}',
        "sig": "+6RT2bCMiPnBtk8Y3nI4wKu5eFdf0hD1z8v9S/cy7MEQY+es0T0nWPKzg/N/AOMn7P4L4/d9b6+IeAvuO9mRhw==",
    },
    "nameForTeam": "onPFzN53vgOfr/Rfo8z8z5iCp2U40PV03b1Ma3bvardtzwfKCpU=",
}


def identity(private_key):
    return {"nostrPrivateKey": private_key, "nostrPublicKey": nostr_public_key(private_key), "displayName": "x"}


ANA, LEO = identity(VECTOR["anaPrivateKey"]), identity(VECTOR["leoPrivateKey"])
ana, leo = ANA["nostrPublicKey"], LEO["nostrPublicKey"]


class GroupFormats(unittest.TestCase):
    def test_ids_secrets_wraps_and_proofs_match_the_fixed_vectors(self):
        group = VECTOR["group"]
        self.assertEqual(groups.chart_group_id(ana, VECTOR["chart"]), group)
        self.assertEqual(groups.contacts_group_id(ana), VECTOR["contactsGroup"])
        self.assertEqual(groups.team_group_id(ana, VECTOR["teamNonce"]), VECTOR["team"])
        self.assertEqual(groups.sealed_hash(VECTOR["sealed"]), VECTOR["sealedHash"])
        self.assertEqual(groups.group_key_id(group, VECTOR["groupKey"]), VECTOR["keyId"])
        self.assertEqual(groups.wrap_for_member(VECTOR["groupKey"], ANA, leo, group), VECTOR["wrappedForLeo"])
        self.assertEqual(groups.wrap_for_team(VECTOR["groupKey"], VECTOR["teamKey"], group), VECTOR["wrappedForTeam"])
        self.assertEqual(groups.join_proof(VECTOR["secret"], VECTOR["request"]), VECTOR["proof"])
        self.assertEqual(sha256_hex(VECTOR["stateText"]), VECTOR["stateHash"])

    def test_a_wrapped_key_opens_only_for_its_reader_and_purpose(self):
        group, key = VECTOR["group"], VECTOR["groupKey"]
        self.assertEqual(groups.unwrap_from_signer(VECTOR["wrappedForLeo"], LEO, ana, group), key)
        self.assertEqual(groups.unwrap_from_team(VECTOR["wrappedForTeam"], VECTOR["teamKey"], group), key)
        self.assertEqual(groups.unwrap_older_key(VECTOR["wrappedOlder"], VECTOR["teamKey"], VECTOR["team"]), key)
        for wrong in (lambda: groups.unwrap_from_signer(VECTOR["wrappedForLeo"], LEO, ana, VECTOR["team"]),
                      lambda: groups.unwrap_from_signer(VECTOR["wrappedForLeo"], LEO, leo, group),
                      lambda: groups.unwrap_from_team(VECTOR["wrappedOlder"], VECTOR["teamKey"], VECTOR["team"])):
            with self.assertRaises(Exception):
                wrong()

    def test_signed_texts(self):
        signed = {"text": VECTOR["stateText"], "sig": VECTOR["stateSig"]}
        self.assertEqual(groups.read_signed(groups.STATE, signed, ana), {"group": VECTOR["group"], "gv": 1})
        self.assertIsNone(groups.read_signed(groups.KEYS, signed, ana))
        self.assertIsNone(groups.read_signed(groups.STATE, signed, leo))
        self.assertIsNone(groups.read_signed(groups.STATE, {**signed, "text": signed["text"].replace("1}", "2}")}, ana))
        self.assertIsNone(groups.read_signed(groups.STATE, groups.sign_value(groups.STATE, [1], ANA), ana))

    def test_sealed_entries(self):
        sealed = VECTOR["sealed"]
        self.assertEqual(groups.read_head(sealed, ana)["schema"], 33)
        self.assertEqual(groups.open_sealed(sealed, VECTOR["groupKey"])["pieces"], [[["chartName"], [1800000000000, "abcdefgh"], "Läsning"]])
        self.assertIsNone(groups.read_head(sealed, leo))
        moved = {**sealed, "text": sealed["text"].replace('"schema":33', '"schema":34')}
        self.assertIsNone(groups.read_head(moved, ana))
        with self.assertRaises(Exception):
            groups.open_sealed(moved, VECTOR["groupKey"])
        again = groups.seal(json.loads(sealed["text"]), {"pieces": []}, VECTOR["groupKey"], ANA)
        self.assertTrue(groups.read_head(again, ana))
        self.assertNotEqual(again["data"], sealed["data"])

    def test_a_piece_without_a_value_can_be_ahead_of_its_time_too(self):
        group = groups.Group(VECTOR["group"], "chart", VECTOR["chart"], ana)
        group.keys, group.schema, group.ident, group.teams = {VECTOR["keyId"]: VECTOR["groupKey"]}, 33, ANA, {}
        head = {**json.loads(VECTOR["sealed"]["text"]), "type": "pieces"}
        at = int(time.time() * 1000)

        def opened(*pieces):
            sealed = groups.seal(head, {"chart": VECTOR["chart"], "schema": 33, "pieces": list(pieces), "deleted": []}, VECTOR["groupKey"], ANA)
            state = {"owner": ana, "members": {}, "teams": {}, "key": {"id": VECTOR["keyId"]}}
            return group.open_entry(sealed, {"by": ana, "at": at}, state, "pieces")[1]["pieces"]
        name = [["chartName"], [at, "abcdefgh"], "Gold"]
        self.assertEqual(opened(name, [["tags"], [at, ""]], [["tags"]]), [name])
        with self.assertRaisesRegex(groups.Dropped, "ahead of its time"):
            opened(name, [["tags"], [at + 2 * groups.DAY_MS, ""]])

    def test_what_unpacks_to_too_much_or_is_no_json_does_not_open(self):
        head = json.loads(VECTOR["sealed"]["text"])

        def opened(content):
            return groups.open_sealed(groups.seal(head, content, VECTOR["groupKey"], ANA), VECTOR["groupKey"])
        self.assertEqual(len(opened(json.dumps({"text": "x" * 1000}))["text"]), 1000)
        for bad in ('"' + "x" * groups.MAX_UNPACKED_BYTES + '"', '{"pieces":[NaN]}', '\ufeff{"pieces":[]}'):
            with self.assertRaises(ValueError):
                opened(bad)

    def test_names(self):
        group = VECTOR["group"]
        self.assertEqual(groups.decrypt_name_from(VECTOR["nameForAna"], ANA, leo, group), "Leo Brandt")
        self.assertEqual(groups.decrypt_name_from(groups.encrypt_name_for("Åsa", ANA, leo, group), LEO, ana, group), "Åsa")

    def test_contact_requests(self):
        listed = {"npub": ana, **VECTOR["contactRequest"]}
        self.assertEqual(groups.read_contact_request(listed, LEO), {"by": ana, "byName": "Ana Lindqvist", "at": 1800000000000})
        self.assertIsNone(groups.read_contact_request(listed, ANA))
        self.assertIsNone(groups.read_contact_request({**listed, "npub": leo}, LEO))
        self.assertIsNone(groups.read_contact_request({**listed, "sig": VECTOR["stateSig"]}, LEO))

    def test_link_fragments(self):
        self.assertEqual(groups.read_link_fragment(f"c.{ana}.{VECTOR['secret']}"), {"kind": "chart", "owner": ana, "secret": VECTOR["secret"]})
        self.assertEqual(groups.read_link_fragment(f"t.12.{VECTOR['stateHash']}.{VECTOR['secret']}"),
                         {"kind": "team", "gv": 12, "hash": VECTOR["stateHash"], "secret": VECTOR["secret"]})
        for bad in ("", "c.x.y", f"c.{ana}", f"t.0.{VECTOR['stateHash']}.{VECTOR['secret']}", f"c.{ana}.{VECTOR['secret']}0"):
            self.assertIsNone(groups.read_link_fragment(bad))


if __name__ == "__main__":
    unittest.main()
