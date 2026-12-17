//! pyre-ceremony: an ordered, append-only log of Groth16 phase-2 contributions.
//!
//! The contract records and orders the steps of a ceremony; it does not run the
//! cryptography. Each contribution must build on the current head, must be
//! authorized by the contributor for the exact hashes it moves between, and is
//! refused once the opener has committed the future beacon ledger. Anyone can
//! fork a ceremony from a past step to recover from a bad or lost contribution.
//!
//! There is no admin and no upgrade path. Specification: docs/PROTOCOL.md §4.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, Bytes, BytesN,
    Env, IntoVal, String,
};

mod vk;
pub use vk::MAX_IC;

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Curve {
    Bn254,
    Bls12381,
}

/// One ceremony. Index 0 is the initial key (k0); contribution i moves the head
/// from index i-1 to index i, so `count` is both the head's index and the number
/// of contributions behind it (inherited ones included, for a fork).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Ceremony {
    pub opener: Address,
    pub circuit_hash: BytesN<32>,
    pub ptau_hash: BytesN<32>,
    pub curve: Curve,
    pub min_contributors: u32,
    /// Minimum distance, in ledgers, between `commit_beacon` and the beacon ledger.
    pub delay: u32,
    pub head: BytesN<32>,
    pub count: u32,
    /// Parent ceremony for a fork, 0 otherwise (ids start at 1).
    pub parent: u64,
    /// First index this ceremony stores itself; lower indexes live in `parent`.
    pub base: u32,
    /// Ledger whose header hash is the final beacon. 0 while open.
    pub beacon_ledger: u32,
    pub opened_ledger: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Step {
    pub contributor: Address,
    pub prev_hash: BytesN<32>,
    pub new_hash: BytesN<32>,
    pub file_cid: String,
    pub ledger: u32,
}

/// The finished key of a closed ceremony. The contract checks the verifying key's
/// points and computes `vk_hash` itself; that the final key really is the head
/// plus the beacon step is checked off chain by anyone, then attested in the
/// registry (docs/PROTOCOL.md §7).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Final {
    pub vk_hash: BytesN<32>,
    /// SHA-256 of the final .zkey (the head after the beacon step).
    pub final_hash: BytesN<32>,
    pub final_cid: String,
    /// Header hash of `beacon_ledger`, as claimed by the opener.
    pub beacon_hash: BytesN<32>,
    pub ledger: u32,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    NextId,
    Ceremony(u64),
    Hash(u64, u32),
    Step(u64, u32),
    Final(u64),
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotFound = 1,
    Closed = 2,
    StaleHead = 3,
    TooFewContributions = 4,
    BeaconTooSoon = 5,
    BadIndex = 6,
    BadParams = 7,
    NoChange = 8,
    NotClosed = 9,
    BeaconPending = 10,
    AlreadyFinal = 11,
    BadKey = 12,
    SkippedPhase2 = 13,
    NotFinal = 14,
}

#[contractevent(topics = ["pyre", "opened"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Opened {
    #[topic]
    pub id: u64,
    pub opener: Address,
    pub circuit_hash: BytesN<32>,
    pub head: BytesN<32>,
}

#[contractevent(topics = ["pyre", "contributed"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Contributed {
    #[topic]
    pub id: u64,
    pub index: u32,
    pub contributor: Address,
    pub prev_hash: BytesN<32>,
    pub new_hash: BytesN<32>,
    pub file_cid: String,
}

#[contractevent(topics = ["pyre", "beacon"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BeaconCommitted {
    #[topic]
    pub id: u64,
    pub ledger: u32,
    pub count: u32,
}

#[contractevent(topics = ["pyre", "forked"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Forked {
    #[topic]
    pub id: u64,
    pub parent: u64,
    pub at_index: u32,
    pub head: BytesN<32>,
}

#[contractevent(topics = ["pyre", "finalized"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Finalized {
    #[topic]
    pub id: u64,
    pub vk_hash: BytesN<32>,
    pub final_hash: BytesN<32>,
    pub beacon_hash: BytesN<32>,
}

const DAY: u32 = 17_280;

fn keep(env: &Env, key: &Key) {
    let s = env.storage().persistent();
    s.extend_ttl(key, 30 * DAY, env.storage().max_ttl());
}

fn put<V: IntoVal<Env, soroban_sdk::Val>>(env: &Env, key: Key, v: &V) {
    env.storage().persistent().set(&key, v);
    keep(env, &key);
}

fn load(env: &Env, id: u64) -> Result<Ceremony, Error> {
    let key = Key::Ceremony(id);
    let c = env.storage().persistent().get(&key).ok_or(Error::NotFound)?;
    keep(env, &key);
    Ok(c)
}

fn next_id(env: &Env) -> u64 {
    let s = env.storage().instance();
    let id: u64 = s.get(&Key::NextId).unwrap_or(1);
    s.set(&Key::NextId, &(id + 1));
    s.extend_ttl(30 * DAY, env.storage().max_ttl());
    id
}

#[contract]
pub struct PyreCeremony;

#[contractimpl]
impl PyreCeremony {
    /// Start a ceremony at the initial key `k0_hash`. Returns its id.
    pub fn open(
        env: Env,
        opener: Address,
        circuit_hash: BytesN<32>,
        k0_hash: BytesN<32>,
        ptau_hash: BytesN<32>,
        curve: Curve,
        min_contributors: u32,
        delay: u32,
    ) -> Result<u64, Error> {
        opener.require_auth();
        if min_contributors == 0 || delay == 0 {
            return Err(Error::BadParams);
        }
        let id = next_id(&env);
        let c = Ceremony {
            opener: opener.clone(),
            circuit_hash: circuit_hash.clone(),
            ptau_hash,
            curve,
            min_contributors,
            delay,
            head: k0_hash.clone(),
            count: 0,
            parent: 0,
            base: 0,
            beacon_ledger: 0,
            opened_ledger: env.ledger().sequence(),
        };
        put(&env, Key::Ceremony(id), &c);
        put(&env, Key::Hash(id, 0), &k0_hash);
        Opened { id, opener, circuit_hash, head: k0_hash }.publish(&env);
        Ok(id)
    }

    /// Append one contribution. Permissionless: anyone may contribute, but only
    /// on top of the current head, while the ceremony is open, and with the
    /// contributor's authorization over exactly (id, prev_hash, new_hash, file_cid).
    pub fn contribute(
        env: Env,
        id: u64,
        contributor: Address,
        prev_hash: BytesN<32>,
        new_hash: BytesN<32>,
        file_cid: String,
    ) -> Result<u32, Error> {
        contributor.require_auth_for_args(
            (id, prev_hash.clone(), new_hash.clone(), file_cid.clone()).into_val(&env),
        );
        let mut c = load(&env, id)?;
        if c.beacon_ledger != 0 {
            return Err(Error::Closed);
        }
        if prev_hash != c.head {
            return Err(Error::StaleHead);
        }
        if new_hash == prev_hash {
            return Err(Error::NoChange);
        }
        if file_cid.len() == 0 || file_cid.len() > 128 {
            return Err(Error::BadParams);
        }
        c.count += 1;
        c.head = new_hash.clone();
        let index = c.count;
        let step = Step {
            contributor: contributor.clone(),
            prev_hash: prev_hash.clone(),
            new_hash: new_hash.clone(),
            file_cid: file_cid.clone(),
            ledger: env.ledger().sequence(),
        };
        put(&env, Key::Step(id, index), &step);
        put(&env, Key::Hash(id, index), &new_hash);
        put(&env, Key::Ceremony(id), &c);
        Contributed { id, index, contributor, prev_hash, new_hash, file_cid }.publish(&env);
        Ok(index)
    }

    /// Close the ceremony and fix the future ledger whose header hash becomes the
    /// final beacon. Only the opener, only after `min_contributors`, and only for
    /// a ledger at least `delay` ledgers ahead, so the last contribution is fixed
    /// before that ledger exists.
    pub fn commit_beacon(env: Env, id: u64, ledger: u32) -> Result<(), Error> {
        let mut c = load(&env, id)?;
        c.opener.require_auth();
        if c.beacon_ledger != 0 {
            return Err(Error::Closed);
        }
        if c.count < c.min_contributors {
            return Err(Error::TooFewContributions);
        }
        let earliest = env.ledger().sequence().checked_add(c.delay).ok_or(Error::BadParams)?;
        if ledger < earliest {
            return Err(Error::BeaconTooSoon);
        }
        c.beacon_ledger = ledger;
        put(&env, Key::Ceremony(id), &c);
        BeaconCommitted { id, ledger, count: c.count }.publish(&env);
        Ok(())
    }

    /// Open a new ceremony whose head is `parent`'s key at `at_index`. Used for
    /// recovery from an invalid or lost step, or an unresponsive opener. Earlier
    /// contributions are reused, not copied. The caller becomes the fork's opener.
    pub fn fork(env: Env, opener: Address, parent: u64, at_index: u32) -> Result<u64, Error> {
        opener.require_auth();
        let p = load(&env, parent)?;
        // Refuses an index past the parent's head.
        let head = Self::hash_at(env.clone(), parent, at_index)?;
        let id = next_id(&env);
        let c = Ceremony {
            opener,
            circuit_hash: p.circuit_hash,
            ptau_hash: p.ptau_hash,
            curve: p.curve,
            min_contributors: p.min_contributors,
            delay: p.delay,
            head: head.clone(),
            count: at_index,
            parent,
            base: at_index,
            beacon_ledger: 0,
            opened_ledger: env.ledger().sequence(),
        };
        put(&env, Key::Ceremony(id), &c);
        put(&env, Key::Hash(id, at_index), &head);
        Forked { id, parent, at_index, head }.publish(&env);
        Ok(id)
    }

    /// Record the finished key of a closed ceremony. Only the opener, only after
    /// the beacon ledger has closed, once. `vk_bytes` must pass the on-chain point
    /// checks and must not have delta = gamma; its hash is computed here.
    pub fn finalize(
        env: Env,
        id: u64,
        vk_bytes: Bytes,
        beacon_hash: BytesN<32>,
        final_hash: BytesN<32>,
        final_cid: String,
    ) -> Result<BytesN<32>, Error> {
        let c = load(&env, id)?;
        c.opener.require_auth();
        if c.beacon_ledger == 0 {
            return Err(Error::NotClosed);
        }
        if env.ledger().sequence() <= c.beacon_ledger {
            return Err(Error::BeaconPending);
        }
        if env.storage().persistent().has(&Key::Final(id)) {
            return Err(Error::AlreadyFinal);
        }
        if final_cid.len() == 0 || final_cid.len() > 128 || final_hash == c.head {
            return Err(Error::BadParams);
        }
        vk::check(&env, c.curve, &vk_bytes)?;
        let vk_hash: BytesN<32> = env.crypto().sha256(&vk_bytes).into();
        let f = Final {
            vk_hash: vk_hash.clone(),
            final_hash: final_hash.clone(),
            final_cid,
            beacon_hash: beacon_hash.clone(),
            ledger: env.ledger().sequence(),
        };
        put(&env, Key::Final(id), &f);
        Finalized { id, vk_hash: vk_hash.clone(), final_hash, beacon_hash }.publish(&env);
        Ok(vk_hash)
    }

    pub fn final_of(env: Env, id: u64) -> Result<Final, Error> {
        load(&env, id)?;
        let key = Key::Final(id);
        let f = env.storage().persistent().get(&key).ok_or(Error::NotFinal)?;
        keep(&env, &key);
        Ok(f)
    }

    pub fn ceremony(env: Env, id: u64) -> Result<Ceremony, Error> {
        load(&env, id)
    }

    /// The key hash at `index`, following a fork back into its parent.
    pub fn hash_at(env: Env, id: u64, index: u32) -> Result<BytesN<32>, Error> {
        let mut id = id;
        loop {
            let c = load(&env, id)?;
            if index > c.count {
                return Err(Error::BadIndex);
            }
            if index >= c.base {
                return env
                    .storage()
                    .persistent()
                    .get(&Key::Hash(id, index))
                    .ok_or(Error::NotFound);
            }
            id = c.parent;
        }
    }

    /// The contribution that produced the key at `index` (index >= 1), following forks.
    pub fn step(env: Env, id: u64, index: u32) -> Result<Step, Error> {
        if index == 0 {
            return Err(Error::BadIndex);
        }
        let mut id = id;
        loop {
            let c = load(&env, id)?;
            if index > c.count {
                return Err(Error::BadIndex);
            }
            if index > c.base {
                return env
                    .storage()
                    .persistent()
                    .get(&Key::Step(id, index))
                    .ok_or(Error::NotFound);
            }
            id = c.parent;
        }
    }

    /// Id the next `open` or `fork` will get; ceremonies are 1..last_id().
    pub fn last_id(env: Env) -> u64 {
        env.storage().instance().get::<_, u64>(&Key::NextId).unwrap_or(1) - 1
    }
}

#[cfg(test)]
mod test;
