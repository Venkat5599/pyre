"""Break each check in the contracts in turn and confirm some test fails.

Each mutant is (file, name, original, replacement); the original must occur
exactly once. Run from anywhere: python3 scripts/mutate-contracts.py
"""
import os, subprocess, sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "contracts")
CER, VK, REG, ACC, VER = "ceremony/src/lib.rs", "ceremony/src/vk.rs", "registry/src/lib.rs", "account/src/lib.rs", "verifier/src/lib.rs"
MUTANTS = [
    (CER, "no contributor auth", "        contributor.require_auth_for_args(\n            (id, prev_hash.clone(), new_hash.clone(), file_cid.clone()).into_val(&env),\n        );\n", ""),
    (CER, "auth omits new_hash", "(id, prev_hash.clone(), new_hash.clone(), file_cid.clone()).into_val(&env)", "(id, prev_hash.clone(), file_cid.clone()).into_val(&env)"),
    (CER, "auth omits file_cid", "(id, prev_hash.clone(), new_hash.clone(), file_cid.clone()).into_val(&env)", "(id, prev_hash.clone(), new_hash.clone()).into_val(&env)"),
    (CER, "contribute after close", "        let mut c = load(&env, id)?;\n        if c.beacon_ledger != 0 {\n            return Err(Error::Closed);\n        }\n        if prev_hash", "        let mut c = load(&env, id)?;\n        if prev_hash"),
    (CER, "no head check", "        if prev_hash != c.head {\n            return Err(Error::StaleHead);\n        }\n", ""),
    (CER, "no-change allowed", "        if new_hash == prev_hash {\n            return Err(Error::NoChange);\n        }\n", ""),
    (CER, "empty cid allowed", "file_cid.len() == 0 || ", ""),
    (CER, "no opener auth on commit", "        let mut c = load(&env, id)?;\n        c.opener.require_auth();\n", "        let mut c = load(&env, id)?;\n"),
    (CER, "beacon re-commit", "        c.opener.require_auth();\n        if c.beacon_ledger != 0 {\n            return Err(Error::Closed);\n        }\n", "        c.opener.require_auth();\n"),
    (CER, "no min contributors", "        if c.count < c.min_contributors {\n            return Err(Error::TooFewContributions);\n        }\n", ""),
    (CER, "no beacon delay", "        if ledger < earliest {\n            return Err(Error::BeaconTooSoon);\n        }\n", ""),
    (CER, "delay off by one", "if ledger < earliest {", "if ledger + 1 < earliest {"),
    (CER, "hash_at past head", "            let c = load(&env, id)?;\n            if index > c.count {\n                return Err(Error::BadIndex);\n            }\n            if index >= c.base {", "            let c = load(&env, id)?;\n            if index >= c.base {"),
    (CER, "fork no auth", "    pub fn fork(env: Env, opener: Address, parent: u64, at_index: u32) -> Result<u64, Error> {\n        opener.require_auth();\n", "    pub fn fork(env: Env, opener: Address, parent: u64, at_index: u32) -> Result<u64, Error> {\n"),
    (CER, "open no auth", "    ) -> Result<u64, Error> {\n        opener.require_auth();\n", "    ) -> Result<u64, Error> {\n"),
    (CER, "open min 0", "if min_contributors == 0 || delay == 0 {", "if delay == 0 {"),
    (CER, "open delay 0", "if min_contributors == 0 || delay == 0 {", "if min_contributors == 0 {"),
    (CER, "fork copies wrong head", "        let head = Self::hash_at(env.clone(), parent, at_index)?;", "        let head = p.head.clone();"),
    (CER, "step reads own base", "            if index > c.base {\n                return env\n                    .storage()\n                    .persistent()\n                    .get(&Key::Step(id, index))", "            if index >= c.base {\n                return env\n                    .storage()\n                    .persistent()\n                    .get(&Key::Step(id, index))"),
    (CER, "no event", "        Contributed { id, index, contributor, prev_hash, new_hash, file_cid }.publish(&env);\n", ""),
    (CER, "finalize no auth", "        let c = load(&env, id)?;\n        c.opener.require_auth();\n        if c.beacon_ledger == 0 {", "        let c = load(&env, id)?;\n        if c.beacon_ledger == 0 {"),
    (CER, "finalize while open", "        if c.beacon_ledger == 0 {\n            return Err(Error::NotClosed);\n        }\n", ""),
    (CER, "finalize before beacon", "        if env.ledger().sequence() <= c.beacon_ledger {\n            return Err(Error::BeaconPending);\n        }\n", ""),
    (CER, "finalize twice", "        if env.storage().persistent().has(&Key::Final(id)) {\n            return Err(Error::AlreadyFinal);\n        }\n", ""),
    (CER, "final equals head", " || final_hash == c.head {", " {"),
    (CER, "no key check", "        vk::check(&env, c.curve, &vk_bytes)?;\n", ""),
    (CER, "hash supplied bytes wrong", "let vk_hash: BytesN<32> = env.crypto().sha256(&vk_bytes).into();", "let vk_hash: BytesN<32> = final_hash.clone();"),
    (VK, "no shape check", "    if vk.len() < head + l.g1 || (vk.len() - head) % l.g1 != 0 {\n        return Err(Error::BadKey);\n    }\n", "    if vk.len() < head + l.g1 {\n        return Err(Error::BadKey);\n    }\n"),
    (VK, "no delta=gamma check", "    if gamma == delta {\n        return Err(Error::SkippedPhase2);\n    }\n", ""),
    (VK, "no zero G1 check", "        let p = vk.slice(off..off + l.g1);\n        if all_zero(&p) {\n            return Err(Error::BadKey);\n        }\n", "        let p = vk.slice(off..off + l.g1);\n"),
    (VK, "no G1 curve check", "        if !ok {\n            return Err(Error::BadKey);\n        }\n", "        let _ = ok;\n"),
    (VK, "IC not checked", "    for i in 0..n_ic {\n        g1s.push_back(head + i * l.g1);\n    }\n", ""),
    (VK, "no BLS G2 check", "            if !(bls.g2_is_on_curve(&pt) && bls.g2_is_in_subgroup(&pt)) {", "            if false && !(bls.g2_is_on_curve(&pt) && bls.g2_is_in_subgroup(&pt)) {"),
    (VK, "no zero G2 check", "        let p = vk.slice(off..off + l.g2);\n        if all_zero(&p) {\n            return Err(Error::BadKey);\n        }\n", "        let p = vk.slice(off..off + l.g2);\n"),
    (REG, "register twice", "        if env.storage().persistent().has(&Key::Record(f.vk_hash.clone())) {\n            return Err(Error::AlreadyRegistered);\n        }\n", ""),
    (REG, "count from caller", "            contributors: c.count,", "            contributors: 0,"),
    (REG, "attest no auth", "        attester.require_auth();\n", ""),
    (REG, "attest twice", "        if env.storage().persistent().has(&flag) {\n            return Err(Error::AlreadyAttested);\n        }\n", ""),
    (REG, "sealed off by one", "Some(r) => r.attestations >= min_attestations,", "Some(r) => r.attestations + 1 >= min_attestations,"),
    (REG, "unregistered sealed", "            None => false,\n        }\n    }\n\n    pub fn has_attested", "            None => true,\n        }\n    }\n\n    pub fn has_attested"),
    (REG, "page unbounded", "let end = start.saturating_add(PAGE).min(n);", "let end = n;"),
    (ACC, "no type check", "        if count(cdj, b\"\\\"type\\\":\\\"webauthn.get\\\"\") != 1 || count(cdj, b\"\\\"type\\\"\") != 1 {\n            return Err(Error::NotAnAssertion);\n        }\n", ""),
    (ACC, "no challenge check", "        if count(cdj, &needle) != 1 || count(cdj, b\"\\\"challenge\\\"\") != 1 {\n            return Err(Error::ChallengeMismatch);\n        }\n", ""),
    (ACC, "second challenge allowed", " || count(cdj, b\"\\\"challenge\\\"\") != 1 {", " {"),
    (ACC, "no UV check", "if flags & UP == 0 || flags & UV == 0 {", "if flags & UP == 0 {"),
    (ACC, "no UP check", "if flags & UP == 0 || flags & UV == 0 {", "if flags & UV == 0 {"),
    (ACC, "no length check", "        if ad.len() < 37 {\n            return Err(Error::BadAuthenticatorData);\n        }\n", "        if ad.len() < 33 {\n            return Err(Error::BadAuthenticatorData);\n        }\n"),
    (ACC, "no signature check", "        env.crypto().secp256r1_verify(&pk, &digest, &sig.signature);\n", "        let _ = (&pk, &digest);\n"),
    (ACC, "client data not hashed in", "        msg.append(&Bytes::from_array(&env, &cdh.to_array()));\n", "        let _ = cdh;\n"),
    (ACC, "compressed key accepted", "        if public_key.get(0) != Some(0x04) {", "        if false && public_key.get(0) != Some(0x04) {"),
    (VER, "no registry gate", "            if !RegistryClient::new(&env, &reg).is_sealed(&h, &min_attestations) {", "            if false && !RegistryClient::new(&env, &reg).is_sealed(&h, &min_attestations) {"),
    (VER, "gate ignores min", "is_sealed(&h, &min_attestations)", "is_sealed(&h, &0)"),
    (VER, "A not negated", "        g1.push_back(neg_g1(&env, &proof.a));", "        g1.push_back(Bn254G1Affine::from_bytes(proof.a.clone()));"),
    (VER, "inputs ignored", "            vk_x = bn.g1_add(&vk_x, &term);", "            let _ = term;"),
    (VER, "no input count check", "        if inputs.len() + 1 != vk.ic.len() {\n            return Err(Error::WrongInputCount);\n        }\n", "        if inputs.len() + 1 > vk.ic.len() {\n            return Err(Error::WrongInputCount);\n        }\n"),
]

for f, name, a, b in MUTANTS:  # check every pattern before touching anything
    n = open(os.path.join(ROOT, f)).read().count(a)
    assert n == 1, f"pattern not unique for {name!r}: {n}"

survivors, broken, ran = [], [], 0
only = sys.argv[1:]
for f, name, a, b in MUTANTS:
    if only and not any(o in name for o in only):
        continue
    ran += 1
    path = os.path.join(ROOT, f)
    orig = open(path).read()
    try:
        open(path, "w").write(orig.replace(a, b))
        pkg = {"verifier": "pyre-demo-verifier"}.get(f.split("/")[0], "pyre-" + f.split("/")[0])
        r = subprocess.run(["cargo", "test", "--offline", "-q", "-p", pkg], cwd=ROOT, capture_output=True, text=True)
    finally:
        open(path, "w").write(orig)
    # A mutant that does not compile proves nothing about the tests.
    if r.returncode != 0 and "error[E" in r.stderr:
        print("NOCOMPILE", f, name)
        broken.append(name)
        continue
    killed = r.returncode != 0
    print(("killed  " if killed else "SURVIVED"), f, name)
    if not killed:
        survivors.append(name)
print(f"{ran - len(survivors) - len(broken)} of {ran} broken checks caught"
      + (f"; {len(broken)} mutants did not compile" if broken else ""))
sys.exit(1 if survivors or broken else 0)
