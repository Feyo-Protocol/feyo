"""Read-only verification of one exact classic Stellar Testnet payment."""
from __future__ import annotations

import base64
import binascii
import http.client
import json
import re
import time
from datetime import datetime, timezone
from typing import Callable, Literal, NotRequired, TypedDict

HORIZON_URL = "https://horizon-testnet.stellar.org"
PASSPHRASE = "Test SDF Network ; September 2015"
MAX_STROOPS = 2**63 - 1
MAX_SAFE = 2**53 - 1
MAX_BODY = 8 * 1024 * 1024

class Asset(TypedDict):
    type: Literal["native", "issued"]
    code: str
    issuer: NotRequired[str]

class Evidence(TypedDict):
    network: Literal["testnet"]
    networkPassphrase: str
    horizonUrl: str
    transactionHash: str
    ledger: int
    ledgerClosedAt: str
    operationId: str
    source: str
    destination: str
    amountStroops: str
    asset: Asset
    verifiedAt: str

Status = Literal["verified", "not_found", "failed", "mismatched",
                 "invalid_request", "unavailable", "malformed"]

class Result(TypedDict):
    status: Status
    evidence: NotRequired[Evidence]
    transactionHash: NotRequired[str]
    network: NotRequired[Literal["testnet"]]
    ledger: NotRequired[int]
    stage: NotRequired[Literal["transaction", "operations"]]
    httpStatus: NotRequired[int]
    mismatches: NotRequired[list[str]]
    paymentOperationCount: NotRequired[int]
    message: NotRequired[str]

Transport = Callable[[str, float], tuple[int, object]]

def _decode(address: object, version: int, size: int) -> bytes | None:
    if (not isinstance(address, str) or len(address) != ((size + 3) * 8 + 4) // 5
        or not re.fullmatch("[A-Z2-7]+", address)):
        return None
    try:
        raw = base64.b32decode(address + "=" * (-len(address) % 8))
    except (ValueError, binascii.Error):
        return None
    if (len(raw) != size + 3 or raw[0] != version
        or base64.b32encode(raw).decode().rstrip("=") != address):
        return None
    if binascii.crc_hqx(raw[:-2], 0).to_bytes(2, "little") != raw[-2:]:
        return None
    return raw[1:-2]

def _public(address: object) -> bool:
    return _decode(address, 48, 32) is not None

def _destination(address: object) -> tuple[bytes, str | None] | None:
    key = _decode(address, 48, 32)
    if key is not None:
        return key, None
    muxed = _decode(address, 96, 40)
    if muxed is not None:
        return muxed[:32], str(int.from_bytes(muxed[32:], "big"))
    return None

def _amount(value: object) -> int | None:
    if not isinstance(value, str):
        return None
    match = re.fullmatch(r"([0-9]+)(?:\.([0-9]{1,7}))?", value)
    if not match:
        return None
    whole = match[1].lstrip("0") or "0"
    if len(whole) > 12:
        return None
    total = int(whole) * 10_000_000 + int((match[2] or "").ljust(7, "0"))
    return total if 0 < total <= MAX_STROOPS else None

def _asset(value: object) -> bool:
    if not isinstance(value, dict):
        return False
    if value.get("type") == "native":
        return value.get("code") == "XLM" and "issuer" not in value
    return (value.get("type") == "issued"
            and isinstance(value.get("code"), str)
            and re.fullmatch("[A-Za-z0-9]{1,12}", value["code"]) is not None
            and _public(value.get("issuer")))

def _safe_integer(value: object, minimum: int) -> bool:
    return type(value) is int and minimum <= value <= MAX_SAFE

def _date(value: object) -> bool:
    if not isinstance(value, str):
        return False
    try:
        datetime.fromisoformat(value.replace("Z", "+00:00"))
        return True
    except ValueError:
        return False

class _Malformed(Exception):
    pass

def _horizon(path: str, timeout: float) -> tuple[int, object]:
    # No URL overrides, redirects, credentials or non-GET methods.
    deadline = time.monotonic() + timeout
    connection = http.client.HTTPSConnection("horizon-testnet.stellar.org", timeout=timeout)
    try:
        connection.request("GET", path, headers={"Accept": "application/json"})
        response = connection.getresponse()
        if not 200 <= response.status < 300:
            return response.status, None
        body = bytearray()
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError
            if connection.sock:
                connection.sock.settimeout(remaining)
            chunk = response.read1(65536)
            if not chunk:
                break
            body.extend(chunk)
            if len(body) > MAX_BODY:
                raise _Malformed("Response too large")
        try:
            return response.status, json.loads(body)
        except (UnicodeError, ValueError) as exc:
            raise _Malformed("Invalid JSON") from exc
    finally:
        connection.close()

def _parse_operation(op: object, tx_hash: str) -> dict | None:
    if not isinstance(op, dict):
        raise _Malformed
    if (not isinstance(op.get("transaction_hash"), str)
        or op["transaction_hash"].lower() != tx_hash
        or op.get("transaction_successful") is not True
        or not isinstance(op.get("type"), str) or not _public(op.get("source_account"))):
        raise _Malformed
    if op["type"] != "payment":
        return None
    if not isinstance(op.get("id"), str) or not op["id"]:
        raise _Malformed
    to = op.get("to")
    legacy = _destination(to)
    if legacy is None or not _public(op.get("from")) or op["from"] != op["source_account"]:
        raise _Malformed
    if "to_muxed" in op or "to_muxed_id" in op:
        muxed = _destination(op.get("to_muxed"))
        if muxed is None or muxed[0] != legacy[0]:
            raise _Malformed
        if "to_muxed_id" in op:
            muxed_id = op["to_muxed_id"]
            if _safe_integer(muxed_id, 0):
                muxed_id = str(muxed_id)
            if not isinstance(muxed_id, str) or muxed_id != (muxed[1] or "0"):
                raise _Malformed
        to = op["to_muxed"]
    amount = _amount(op.get("amount"))
    if amount is None:
        raise _Malformed
    kind = op.get("asset_type")
    if kind == "native":
        if "asset_code" in op or "asset_issuer" in op:
            raise _Malformed
        asset = {"type": "native", "code": "XLM"}
    elif kind in ("credit_alphanum4", "credit_alphanum12"):
        asset = {"type": "issued", "code": op.get("asset_code"), "issuer": op.get("asset_issuer")}
        if not _asset(asset) or len(asset["code"]) > (4 if kind.endswith("4") else 12):
            raise _Malformed
    else:
        raise _Malformed
    return {"operationId": op["id"], "source": op["from"], "destination": to,
            "amountStroops": str(amount), "asset": asset}

def verify_payment(transaction_hash: str, source: str, destination: str,
                   amount_stroops: int, asset: Asset, *,
                   timeout_seconds: float = 10, _transport: Transport | None = None) -> Result:
    """Check one payment; fixture transport is for offline tests only."""
    if (not isinstance(transaction_hash, str) or not re.fullmatch("[0-9a-fA-F]{64}", transaction_hash)
        or not _public(source) or _destination(destination) is None
        or type(amount_stroops) is not int or not 0 < amount_stroops <= MAX_STROOPS
        or not _asset(asset) or type(timeout_seconds) not in (int, float)
        or not 0 < timeout_seconds <= 60):
        return {"status": "invalid_request", "network": "testnet", "message": "Invalid expected payment."}
    tx_hash = transaction_hash.lower()
    transport = _transport or _horizon
    deadline = time.monotonic() + timeout_seconds
    expected_asset = {key: asset[key] for key in ("type", "code", "issuer") if key in asset}
    stage: Literal["transaction", "operations"] = "transaction"
    def result(status: Status, message: str) -> Result:
        return {"status": status, "network": "testnet", "transactionHash": tx_hash, "message": message}
    def read(path: str) -> tuple[int, object]:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError
        response = transport(path, remaining)
        if time.monotonic() > deadline:
            raise TimeoutError
        return response
    try:
        code, tx = read("/transactions/" + tx_hash)
        if code == 404:
            return result("not_found", "Transaction may be pending or absent.")
        if not 200 <= code < 300:
            return {**result("unavailable", "Transaction evidence unavailable."), "stage": stage, "httpStatus": code}
        if (not isinstance(tx, dict) or not isinstance(tx.get("hash"), str)
            or tx["hash"].lower() != tx_hash or not _safe_integer(tx.get("ledger"), 1)
            or type(tx.get("successful")) is not bool or not _date(tx.get("created_at"))
            or not _public(tx.get("source_account")) or not _safe_integer(tx.get("operation_count"), 0)):
            raise _Malformed
        ledger = tx["ledger"]
        if not tx["successful"]:
            return {**result("failed", "Transaction failed on Testnet."), "ledger": ledger}
        stage = "operations"
        code, payload = read("/transactions/" + tx_hash + "/operations?limit=200&order=asc")
        if not 200 <= code < 300:
            return {**result("unavailable", "Operation evidence unavailable."), "stage": stage, "httpStatus": code}
        embedded = payload.get("_embedded") if isinstance(payload, dict) else None
        records = embedded.get("records") if isinstance(embedded, dict) else None
        if not isinstance(records, list) or len(records) != tx["operation_count"]:
            raise _Malformed
        payments = [_parse_operation(op, tx_hash) for op in records]
        mismatches = ["operation_type"] if not payments or any(op is None for op in payments) else []
        count = 0
        for op in payments:
            if op is None:
                continue
            count += 1
            differences = []
            for field, expected in (("source", source), ("destination", destination),
                                    ("amountStroops", str(amount_stroops)), ("asset", expected_asset)):
                if op[field] != expected:
                    differences.append("amount" if field == "amountStroops" else field)
            if not differences:
                evidence = {"network": "testnet", "networkPassphrase": PASSPHRASE,
                            "horizonUrl": HORIZON_URL, "transactionHash": tx_hash, "ledger": ledger,
                            "ledgerClosedAt": tx["created_at"], **op,
                            "verifiedAt": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")}
                return {"status": "verified", "evidence": evidence}
            mismatches.extend(field for field in differences if field not in mismatches)
        return {**result("mismatched", "No exact payment operation matched."), "ledger": ledger,
                "mismatches": mismatches, "paymentOperationCount": count}
    except _Malformed:
        return {**result("malformed", "Malformed Horizon evidence."), "stage": stage}
    except (OSError, http.client.HTTPException, ValueError, TypeError):
        return {**result("unavailable", "Could not check Testnet Horizon."), "stage": stage}
