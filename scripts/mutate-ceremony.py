"""Break each check in the ceremony contract in turn and confirm some test fails."""
import os, subprocess, sys

SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "contracts", "ceremony", "src", "lib.rs")
MUTANTS = [
    ("no contributor auth", "        contributor.require_auth_for_args(\n            (id, prev_hash.clone(), new_hash.clone(), file_cid.clone()).into_val(&env),\n        );\n", ""),
    ("auth omits new_hash", "(id, prev_hash.clone(), new_hash.clone(), file_cid.clone()).into_val(&env)", "(id, prev_hash.clone(), file_cid.clone()).into_val(&env)"),
    ("auth omits file_cid", "(id, prev_hash.clone(), new_hash.clone(), file_cid.clone()).into_val(&env)", "(id, prev_hash.clone(), new_hash.clone()).into_val(&env)"),
    ("contribute after close", "        let mut c = load(&env, id)?;\n        if c.beacon_ledger != 0 {\n            return Err(Error::Closed);\n        }\n        if prev_hash", "        let mut c = load(&env, id)?;\n        if prev_hash"),
    ("no head check", "        if prev_hash != c.head {\n            return Err(Error::StaleHead);\n        }\n", ""),
    ("no-change allowed", "        if new_hash == prev_hash {\n            return Err(Error::NoChange);\n        }\n", ""),
    ("empty cid allowed", "file_cid.len() == 0 || ", ""),
    ("no opener auth on commit", "        c.opener.require_auth();\n", ""),
    ("beacon re-commit", "        c.opener.require_auth();\n        if c.beacon_ledger != 0 {\n            return Err(Error::Closed);\n        }\n", "        c.opener.require_auth();\n"),
    ("no min contributors", "        if c.count < c.min_contributors {\n            return Err(Error::TooFewContributions);\n        }\n", ""),
    ("no beacon delay", "        if ledger < earliest {\n            return Err(Error::BeaconTooSoon);\n        }\n", ""),
    ("delay off by one", "if ledger < earliest {", "if ledger + 1 < earliest {"),
    ("hash_at past head", "            let c = load(&env, id)?;\n            if index > c.count {\n                return Err(Error::BadIndex);\n            }\n            if index >= c.base {", "            let c = load(&env, id)?;\n            if index >= c.base {"),
    ("fork no auth", "    pub fn fork(env: Env, opener: Address, parent: u64, at_index: u32) -> Result<u64, Error> {\n        opener.require_auth();\n", "    pub fn fork(env: Env, opener: Address, parent: u64, at_index: u32) -> Result<u64, Error> {\n"),
    ("open no auth", "    ) -> Result<u64, Error> {\n        opener.require_auth();\n", "    ) -> Result<u64, Error> {\n"),
    ("open min 0", "if min_contributors == 0 || delay == 0 {", "if delay == 0 {"),
    ("open delay 0", "if min_contributors == 0 || delay == 0 {", "if min_contributors == 0 {"),
    ("fork copies wrong head", "        let head = Self::hash_at(env.clone(), parent, at_index)?;", "        let head = p.head.clone();"),
    ("step reads own base", "            if index > c.base {\n                return env\n                    .storage()\n                    .persistent()\n                    .get(&Key::Step(id, index))", "            if index >= c.base {\n                return env\n                    .storage()\n                    .persistent()\n                    .get(&Key::Step(id, index))"),
    ("no event", "        Contributed { id, index, contributor, prev_hash, new_hash, file_cid }.publish(&env);\n", ""),
]

orig = open(SRC).read()
survivors = []
try:
    for name, a, b in MUTANTS:
        assert orig.count(a) == 1, f"pattern not unique for {name!r}"
        open(SRC, "w").write(orig.replace(a, b))
        r = subprocess.run(["cargo", "test", "--offline", "-q"], cwd=os.path.dirname(os.path.dirname(os.path.dirname(SRC))),
                           capture_output=True, text=True)
        killed = r.returncode != 0
        print(("killed  " if killed else "SURVIVED"), name)
        if not killed:
            survivors.append(name)
finally:
    open(SRC, "w").write(orig)
print(f"{len(MUTANTS) - len(survivors)} of {len(MUTANTS)} broken checks caught")
sys.exit(1 if survivors else 0)
