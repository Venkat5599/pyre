"""Collect every testnet transaction of the rehearsal from Horizon into
evidence-testnet.json: who sent it, which contract function, success, ledger.

    python3 rehearsal/collect_evidence.py
"""
import base64, json, os, subprocess, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
D = json.load(open(os.path.join(ROOT, "deployments", "testnet.json")))
H = "https://horizon-testnet.stellar.org"


def get(url):
    with urllib.request.urlopen(url) as f:
        return json.load(f)


def fn_name(op):
    """Contract function name from an invoke_host_function op's parameters."""
    for p in (op.get("parameters") or [])[1:2]:
        raw = base64.b64decode(p["value"])
        # ScVal::Symbol: 4-byte tag 15, 4-byte length, bytes
        if raw[:4] == b"\x00\x00\x00\x0f":
            n = int.from_bytes(raw[4:8], "big")
            return raw[8:8 + n].decode()
    return op.get("function", "").replace("HostFunctionTypeHostFunctionType", "").lower()


def contract_of(op):
    p = op.get("parameters") or []
    if not p:
        return None
    raw = base64.b64decode(p[0]["value"])
    if raw[:4] == b"\x00\x00\x00\x12" and raw[4:8] == b"\x00\x00\x00\x01":  # ScVal::Address, contract
        r = subprocess.run(["node", "-e", f"const {{StrKey}}=require('@stellar/stellar-sdk');console.log(StrKey.encodeContract(Buffer.from('{raw[8:40].hex()}','hex')))"],
                           capture_output=True, text=True, cwd=os.path.join(ROOT, "app"))
        return r.stdout.strip()
    return None


names = {}
for n in ["pyre-opener", "pyre-sponsor", "pyre-alice", "pyre-bob", "pyre-carol"]:
    names[subprocess.run(["stellar", "keys", "address", n], capture_output=True, text=True).stdout.strip()] = n

rows = []
for addr, name in names.items():
    url = f"{H}/accounts/{addr}/operations?order=asc&limit=200"
    for op in get(url)["_embedded"]["records"]:
        if op["type"] != "invoke_host_function":
            continue
        rows.append({
            "time": op["created_at"], "from": name, "tx": op["transaction_hash"],
            "ok": op["transaction_successful"], "function": fn_name(op), "contract": contract_of(op),
        })
rows.sort(key=lambda r: r["time"])
known = {D["ceremony"]: "ceremony", D["registry"]: "registry", D["verifiers"]["sealed"]: "verifier (sealed)",
         D["verifiers"]["no_phase_2"]: "verifier (no phase 2)"}
for r in rows:
    r["contract_name"] = known.get(r["contract"], "other")
out = {"deployment": D, "transactions": rows}
json.dump(out, open(os.path.join(ROOT, "rehearsal", "evidence-testnet.json"), "w"), indent=1)
print(len(rows), "transactions")
for r in rows:
    print(r["time"][11:19], r["from"][5:], r["contract_name"], r["function"], r["tx"][:10], r["ok"])
