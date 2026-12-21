import json
import unittest
from pathlib import Path
from feyo_verifier import verify_payment

CASES = json.loads((Path(__file__).resolve().parents[1] / "fixtures" / "shared-payment-cases.json").read_text())

class SharedCases(unittest.TestCase):
    def test_shared_payment_cases(self):
        for case in CASES:
            with self.subTest(case=case["name"]):
                calls = []
                def transport(path, timeout):
                    calls.append(path)
                    self.assertGreater(timeout, 0)
                    if case.get("offline"):
                        raise OSError("offline fixture")
                    if path.endswith("/operations?limit=200&order=asc"):
                        return case["opsStatus"], case["ops"]
                    self.assertEqual(path, "/transactions/" + case["expected"]["transactionHash"])
                    return case["txStatus"], case["tx"]
                expected = case["expected"]
                result = verify_payment(expected["transactionHash"], expected["source"],
                                        expected["destination"], int(expected["amountStroops"]),
                                        expected["asset"], _transport=transport)
                self.assertEqual(result["status"], case["status"])
                if "mismatches" in case:
                    self.assertEqual(result["mismatches"], case["mismatches"])
                if result["status"] == "verified":
                    self.assertEqual(result["evidence"]["amountStroops"], expected["amountStroops"])
                    self.assertEqual(result["evidence"]["asset"], expected["asset"])
                    self.assertEqual(len(calls), 2)
                if result["status"] == "invalid_request":
                    self.assertEqual(calls, [])

if __name__ == "__main__":
    unittest.main()
