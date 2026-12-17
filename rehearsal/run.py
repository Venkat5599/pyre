"""Testnet rehearsal for pyre-ceremony: deploy, open a ceremony on a real key,
add 3 real snarkjs contributions from 3 accounts, show a stale contribution is
refused on chain, commit the beacon ledger, apply that ledger's hash as the final
step and verify the whole transcript. Writes run.json with every tx hash.

Needs: stellar CLI with funded testnet identities pyre-opener, pyre-alice,
pyre-bob, pyre-carol; node deps installed (npm ci).
"""
import json, os, re, subprocess, sys, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
WASM = os.path.join(HERE, "..", "contracts", "target", "wasm32v1-none", "release", "pyre_ceremony.wasm")
HORIZON = "https://horizon-testnet.stellar.org"
EXPLORER = "https://stellar.expert/explorer/testnet"
DELAY = 12  # ledgers between commit_beacon and the beacon ledger (~1 min); mainnet default is 720

run = {"network": "testnet", "steps": []}


def sh(args, cwd=HERE, ok=True):
    r = subprocess.run(args, cwd=cwd, capture_output=True, text=True)
    if ok and r.returncode != 0:
        sys.exit(f"failed: {' '.join(args)}\n{r.stdout}\n{r.stderr}")
    return r


def keys(*a):
    return json.loads(sh(["node", "keys.mjs", *a]).stdout.strip().splitlines()[-1])


def addr(name):
    return sh(["stellar", "keys", "address", name]).stdout.strip()


def last_tx(source):
    """Hash of the source account's latest contract transaction, read from Horizon."""
    a = addr(source)
    with urllib.request.urlopen(f"{HORIZON}/accounts/{a}/operations?order=desc&limit=5") as f:
        recs = [o for o in json.load(f)["_embedded"]["records"] if o["type"] == "invoke_host_function"]
    return recs[0]["transaction_hash"] if recs else None


def invoke(source, fn, *args, expect_fail=False):
    r = sh(["stellar", "contract", "invoke", "--network", "testnet", "--source", source, "--id", run["contract"],
            "--send", "yes", "--", fn, *args], ok=False)
    out = r.stdout + r.stderr
    if expect_fail:
        if r.returncode == 0:
            sys.exit(f"{fn} should have been refused:\n{out}")
        err = re.search(r"Error\(Contract, #(\d+)\)", out)
        # Refused in simulation against the live contract, so nothing is submitted.
        return {"refused": True, "contract_error": int(err.group(1)) if err else None}
    if r.returncode != 0:
        sys.exit(f"{fn} failed:\n{out}")
    time.sleep(2)
    return {"result": r.stdout.strip(), "tx": last_tx(source)}


def latest_ledger():
    with urllib.request.urlopen(f"{HORIZON}/ledgers?order=desc&limit=1") as f:
        return json.load(f)["_embedded"]["records"][0]["sequence"]


def ledger_hash(n):
    with urllib.request.urlopen(f"{HORIZON}/ledgers/{n}") as f:
        return json.load(f)["hash"]


def step(name, **kw):
    kw["what"] = name
    run["steps"].append(kw)
    print(json.dumps(kw))


# 1. Real initial key from the public perpetual powers-of-tau file.
sh(["rm", "-rf", "keys"])
k = keys("init")
run["circuit_sha256"], run["ptau_sha256"] = k["circuit"]["sha256"], k["ptau"]["sha256"]
run["ptau"] = "ppot_0080_08.ptau (public perpetual powers of tau)"

# 2. Deploy. No constructor, no admin, no upgrade function.
r = sh(["stellar", "contract", "deploy", "--network", "testnet", "--source", "pyre-opener", "--wasm", WASM])
run["contract"] = r.stdout.strip().splitlines()[-1]
time.sleep(2)
run["deploy_tx"] = last_tx("pyre-opener")
step("deploy", contract=run["contract"], tx=run["deploy_tx"])

# 3. Open the ceremony at k0.
opener = addr("pyre-opener")
o = invoke("pyre-opener", "open", "--opener", opener, "--circuit_hash", k["circuit"]["sha256"],
           "--k0_hash", k["k0"]["sha256"], "--ptau_hash", k["ptau"]["sha256"], "--curve", '"Bn254"',
           "--min_contributors", "3", "--delay", str(DELAY))
cid = int(o["result"].strip('"'))
run["ceremony_id"] = cid
step("open", id=cid, k0=k["k0"]["sha256"], tx=o["tx"])

# 4. Three contributions, each a real snarkjs phase-2 step signed by its own account.
for name in ["alice", "bob", "carol"]:
    c = keys("contribute", name)
    who = addr(f"pyre-{name}")
    res = invoke(f"pyre-{name}", "contribute", "--id", str(cid), "--contributor", who,
                 "--prev_hash", c["prev"]["sha256"], "--new_hash", c["next"]["sha256"], "--file_cid", c["next"]["cid"])
    step("contribute", by=name, account=who, index=c["index"], prev=c["prev"]["sha256"],
         new=c["next"]["sha256"], cid=c["next"]["cid"], tx=res["tx"])

# 5. A contribution built on an old key is refused on chain (StaleHead = 3).
stale = invoke("pyre-bob", "contribute", "--id", str(cid), "--contributor", addr("pyre-bob"),
               "--prev_hash", k["k0"]["sha256"], "--new_hash", "ab" * 32, "--file_cid", "bafkreistale",
               expect_fail=True)
step("stale contribution refused", **stale)

# 6. Close: commit a future ledger as the beacon.
n = latest_ledger() + DELAY + 3
b = invoke("pyre-opener", "commit_beacon", "--id", str(cid), "--ledger", str(n))
run["beacon_ledger"] = n
step("commit_beacon", ledger=n, tx=b["tx"])

late = invoke("pyre-alice", "contribute", "--id", str(cid), "--contributor", addr("pyre-alice"),
              "--prev_hash", keys("info", "keys/k3.zkey")["sha256"],
              "--new_hash", "cd" * 32, "--file_cid", "bafkreilate", expect_fail=True)
step("contribution after close refused", **late)

# 7. Wait for ledger N, apply its hash as the final beacon step, verify everything.
while latest_ledger() <= n:
    time.sleep(5)
bh = ledger_hash(n)
fin = keys("beacon", bh, "10")
run["beacon_hash"], run["final_sha256"] = bh, fin["final"]["sha256"]
step("beacon applied off chain", ledger=n, ledger_hash=bh, final=fin["final"]["sha256"])

v = sh(["node", "keys.mjs", "verify"], ok=False)
run["zkey_verify"] = "ZKey Ok!" in v.stdout
step("snarkjs zkey verify", ok=run["zkey_verify"])

# 8. Read the ceremony back from chain.
state = sh(["stellar", "contract", "invoke", "--network", "testnet", "--source", "pyre-opener", "--id", run["contract"],
            "--send", "no", "--", "ceremony", "--id", str(cid)]).stdout.strip()
run["onchain_state"] = json.loads(state)
step("read back", count=run["onchain_state"]["count"], head=run["onchain_state"]["head"],
     beacon_ledger=run["onchain_state"]["beacon_ledger"])

run["explorer"] = f"{EXPLORER}/contract/{run['contract']}"
json.dump(run, open(os.path.join(HERE, "run.json"), "w"), indent=1)
print("contract", run["explorer"])
sys.exit(0 if run["zkey_verify"] and run["onchain_state"]["count"] == 3 else 1)
