"""Deploy the Pyre contracts to testnet and open the ceremony the web app serves.

Writes deployments/testnet.json. Uses stellar CLI identities pyre-opener (deploys,
opens, closes) and pyre-sponsor (pays for passkey accounts and contributions);
both are generated and funded by friendbot if missing.

    python3 rehearsal/deploy_testnet.py
"""
import json, os, re, subprocess, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REL = os.path.join(ROOT, "contracts", "target", "wasm32v1-none", "release")
OUT = os.path.join(ROOT, "deployments", "testnet.json")
NET = ["--network", "testnet"]


def sh(args, cwd=ROOT):
    r = subprocess.run(args, cwd=cwd, capture_output=True, text=True)
    if r.returncode != 0:
        sys.exit(f"failed: {' '.join(args)}\n{r.stdout}\n{r.stderr}")
    return r.stdout.strip()


def ident(name):
    if subprocess.run(["stellar", "keys", "address", name], capture_output=True).returncode != 0:
        sh(["stellar", "keys", "generate", name, *NET, "--fund"])
    return sh(["stellar", "keys", "address", name])


def wasm(name):
    return os.path.join(REL, f"{name}.wasm")


opener, sponsor = ident("pyre-opener"), ident("pyre-sponsor")
sh(["stellar", "contract", "build"], cwd=os.path.join(ROOT, "contracts"))

d = {"network": "testnet", "opener": opener, "sponsor": sponsor}
d["ceremony"] = sh(["stellar", "contract", "deploy", *NET, "--source", "pyre-opener", "--wasm", wasm("pyre_ceremony")]).splitlines()[-1]
d["registry"] = sh(["stellar", "contract", "deploy", *NET, "--source", "pyre-opener", "--wasm", wasm("pyre_registry"),
                    "--", "--ceremony", d["ceremony"]]).splitlines()[-1]
d["account_wasm"] = sh(["stellar", "contract", "upload", *NET, "--source", "pyre-opener", "--wasm", wasm("pyre_account")]).splitlines()[-1]
d["verifier_wasm"] = sh(["stellar", "contract", "upload", *NET, "--source", "pyre-opener", "--wasm", wasm("pyre_demo_verifier")]).splitlines()[-1]
for k in ("ceremony", "registry"):
    assert re.fullmatch(r"C[A-Z2-7]{55}", d[k]), d[k]
for k in ("account_wasm", "verifier_wasm"):
    assert re.fullmatch(r"[0-9a-f]{64}", d[k]), d[k]

# The registry must point at this ceremony contract.
got = sh(["stellar", "contract", "invoke", *NET, "--source", "pyre-opener", "--id", d["registry"], "--send", "no", "--", "ceremony_contract"])
assert got.strip('"') == d["ceremony"], got

# The app's ceremony: the rehearsal circuit, its key from the public stage one.
k = json.loads(sh(["node", "keys.mjs", "info", "keys/k0.zkey"], cwd=os.path.join(ROOT, "rehearsal")))
circuit = json.loads(sh(["node", "keys.mjs", "info", "circuit.r1cs"], cwd=os.path.join(ROOT, "rehearsal")))
ptau = json.loads(sh(["node", "keys.mjs", "info", "ppot_0080_08.ptau"], cwd=os.path.join(ROOT, "rehearsal")))
cid = sh(["stellar", "contract", "invoke", *NET, "--source", "pyre-opener", "--id", d["ceremony"], "--send", "yes", "--", "open",
          "--opener", opener, "--circuit_hash", circuit["sha256"], "--k0_hash", k["sha256"], "--ptau_hash", ptau["sha256"],
          "--curve", '"Bn254"', "--min_contributors", "5", "--delay", "60"])
d["ceremony_id"] = int(cid.strip('"'))
d["k0"] = {"sha256": k["sha256"], "cid": k["cid"]}
d["circuit_sha256"], d["ptau_sha256"] = circuit["sha256"], ptau["sha256"]

os.makedirs(os.path.dirname(OUT), exist_ok=True)
json.dump(d, open(OUT, "w"), indent=1)
print(json.dumps(d, indent=1))
