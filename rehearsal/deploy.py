"""Deploy Pyre's contracts to a network and open the ceremony the app serves.

The same script for testnet and mainnet, so the mainnet run is the one
already rehearsed. On mainnet it spends real XLM, so it stops unless
--yes-spend is given, and it checks balances and the build first.

    python3 rehearsal/deploy.py --network testnet [--out deployments/testnet.json]
    python3 rehearsal/deploy.py --network mainnet --plan          # checks only, spends nothing
    python3 rehearsal/deploy.py --network mainnet --yes-spend     # the real deploy

Identities (stellar CLI): <prefix>-opener deploys, opens and later closes and
finalizes; <prefix>-sponsor pays for passkey accounts and contributions. The
prefix is pyre on testnet (friendbot funds them) and pyre-mainnet on mainnet
(generated if missing; you fund them).

Steps:
  1. build all four contracts from source with stellar-cli, record each WASM's SHA-256
  2. deploy pyre-ceremony; deploy pyre-registry fixed to it; check registry.ceremony_contract()
  3. upload the pyre-account and demo-verifier WASM
  4. open the ceremony: circuit, first key and stage-one hashes from the files themselves
"""
import argparse, hashlib, json, os, re, subprocess, sys, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REL = os.path.join(ROOT, "contracts", "target", "wasm32v1-none", "release")
HORIZON = {"testnet": "https://horizon-testnet.stellar.org", "mainnet": "https://horizon.stellar.org"}
EXPLORER = {"testnet": "https://stellar.expert/explorer/testnet", "mainnet": "https://stellar.expert/explorer/public"}
# Margins over what testnet charged: the first full deploy cost the opener about
# 1 XLM per new WASM upload or contract; each passkey account the sponsor
# deploys costs about 0.97 XLM and each relayed contribution about 0.012 XLM.
# 100 XLM for the sponsor covers about 100 contributors.
NEED_XLM = {"opener": 60, "sponsor": 100}

ap = argparse.ArgumentParser()
ap.add_argument("--network", choices=["testnet", "mainnet"], required=True)
ap.add_argument("--out")
ap.add_argument("--plan", action="store_true", help="check everything, deploy nothing")
ap.add_argument("--yes-spend", action="store_true", help="required to deploy on mainnet")
ap.add_argument("--min-contributors", type=int, default=5)
ap.add_argument("--delay", type=int, default=720, help="ledgers between commit_beacon and the beacon ledger")
a = ap.parse_args()
NET = ["--network", a.network]
PREFIX = "pyre" if a.network == "testnet" else "pyre-mainnet"
OUT = a.out or os.path.join(ROOT, "deployments", f"{a.network}.json")


def sh(args, cwd=ROOT):
    r = subprocess.run(args, cwd=cwd, capture_output=True, text=True)
    if r.returncode != 0:
        sys.exit(f"failed: {' '.join(args)}\n{r.stdout}\n{r.stderr}")
    return r.stdout.strip()


def ident(role):
    name = f"{PREFIX}-{role}"
    if subprocess.run(["stellar", "keys", "address", name], capture_output=True).returncode != 0:
        sh(["stellar", "keys", "generate", name, *NET, *(["--fund"] if a.network == "testnet" else [])])
    return name, sh(["stellar", "keys", "address", name])


def xlm(address):
    try:
        with urllib.request.urlopen(f"{HORIZON[a.network]}/accounts/{address}") as f:
            return float(next(b["balance"] for b in json.load(f)["balances"] if b["asset_type"] == "native"))
    except Exception:
        return 0.0


def sha_file(p):
    return hashlib.sha256(open(p, "rb").read()).hexdigest()


def info(path):
    return json.loads(sh(["node", "keys.mjs", "info", path], cwd=os.path.join(ROOT, "rehearsal")))


if a.network == "mainnet" and not (a.plan or a.yes_spend):
    sys.exit("mainnet spends real XLM: run with --plan first, then --yes-spend")

# Preflight: identities, balances, build, files.
(op_name, opener), (sp_name, sponsor) = ident("opener"), ident("sponsor")
short = []
for role, addr in (("opener", opener), ("sponsor", sponsor)):
    have = xlm(addr)
    print(f"{role:8} {addr}  {have:,.2f} XLM (needs about {NEED_XLM[role]})")
    if have < NEED_XLM[role]:
        short.append(f"fund {role} {addr} with at least {NEED_XLM[role] - have:,.0f} XLM")
sh(["stellar", "contract", "build"], cwd=os.path.join(ROOT, "contracts"))
wasm = {n: os.path.join(REL, f"{n}.wasm") for n in ("pyre_ceremony", "pyre_registry", "pyre_account", "pyre_demo_verifier")}
hashes = {n: sha_file(p) for n, p in wasm.items()}
for n, h in hashes.items():
    print(f"wasm     {n:20} sha256 {h}")
k0, circuit, ptau = info("keys/k0.zkey"), info("circuit.r1cs"), info("ppot_0080_08.ptau")
print(f"circuit  {circuit['sha256']}\nk0       {k0['sha256']} ({k0['cid']})\nptau     {ptau['sha256']}")
if short:
    print("\nnot ready:\n  " + "\n  ".join(short))
    sys.exit(1 if not a.plan else 0)
if a.plan:
    print("\nplan ok: balances cover the deploy; nothing was sent")
    sys.exit(0)

d = {"network": a.network, "opener": opener, "sponsor": sponsor, "wasm_sha256": hashes}
d["ceremony"] = sh(["stellar", "contract", "deploy", *NET, "--source", op_name, "--wasm", wasm["pyre_ceremony"]]).splitlines()[-1]
d["registry"] = sh(["stellar", "contract", "deploy", *NET, "--source", op_name, "--wasm", wasm["pyre_registry"],
                    "--", "--ceremony", d["ceremony"]]).splitlines()[-1]
d["account_wasm"] = sh(["stellar", "contract", "upload", *NET, "--source", op_name, "--wasm", wasm["pyre_account"]]).splitlines()[-1]
d["verifier_wasm"] = sh(["stellar", "contract", "upload", *NET, "--source", op_name, "--wasm", wasm["pyre_demo_verifier"]]).splitlines()[-1]
for k in ("ceremony", "registry"):
    assert re.fullmatch(r"C[A-Z2-7]{55}", d[k]), d[k]
for k, n in (("account_wasm", "pyre_account"), ("verifier_wasm", "pyre_demo_verifier")):
    assert d[k] == hashes[n], f"uploaded {n} hash {d[k]} differs from the build {hashes[n]}"
got = sh(["stellar", "contract", "invoke", *NET, "--source", op_name, "--id", d["registry"], "--send", "no", "--", "ceremony_contract"])
assert got.strip('"') == d["ceremony"], got

cid = sh(["stellar", "contract", "invoke", *NET, "--source", op_name, "--id", d["ceremony"], "--send", "yes", "--", "open",
          "--opener", opener, "--circuit_hash", circuit["sha256"], "--k0_hash", k0["sha256"], "--ptau_hash", ptau["sha256"],
          "--curve", '"Bn254"', "--min_contributors", str(a.min_contributors), "--delay", str(a.delay)])
d["ceremony_id"] = int(cid.strip('"'))
d["k0"] = {"sha256": k0["sha256"], "cid": k0["cid"]}
d["circuit_sha256"], d["ptau_sha256"] = circuit["sha256"], ptau["sha256"]
d["ptau_url"] = "https://pse-trusted-setup-ppot.s3.eu-central-1.amazonaws.com/pot28_0080/ppot_0080_08.ptau"

os.makedirs(os.path.dirname(OUT), exist_ok=True)
json.dump(d, open(OUT, "w"), indent=1)
print(json.dumps(d, indent=1))
print(f"\nceremony {EXPLORER[a.network]}/contract/{d['ceremony']}\nregistry {EXPLORER[a.network]}/contract/{d['registry']}")
