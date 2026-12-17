//! pyre-registry: the record any Soroban contract can check before trusting a
//! Groth16 verifying key.
//!
//! A key gets in only from a finalized ceremony of the one ceremony contract
//! fixed at deploy time, keyed by the verifying-key hash that contract computed
//! on chain. Anyone who re-runs the transcript verification off chain can attest
//! to it. There is no admin and no upgrade path. Spec: docs/PROTOCOL.md §7.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, BytesN, Env,
    String, Vec,
};

mod ceremony {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/pyre_ceremony.wasm");
}
pub use ceremony::{Curve, WASM as CEREMONY_WASM};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Record {
    pub ceremony_id: u64,
    pub vk_hash: BytesN<32>,
    pub curve: Curve,
    pub circuit_hash: BytesN<32>,
    pub ptau_hash: BytesN<32>,
    /// Contributions behind the final key (inherited ones included for a fork).
    pub contributors: u32,
    pub beacon_ledger: u32,
    pub beacon_hash: BytesN<32>,
    pub final_hash: BytesN<32>,
    pub final_cid: String,
    pub attestations: u32,
    pub registered_ledger: u32,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Ceremony,
    Record(BytesN<32>),
    Attester(BytesN<32>, u32),
    Attested(BytesN<32>, Address),
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotFound = 1,
    AlreadyRegistered = 2,
    AlreadyAttested = 3,
    NotFinal = 4,
}

#[contractevent(topics = ["pyre", "registered"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Registered {
    #[topic]
    pub vk_hash: BytesN<32>,
    pub ceremony_id: u64,
    pub contributors: u32,
}

#[contractevent(topics = ["pyre", "attested"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Attested {
    #[topic]
    pub vk_hash: BytesN<32>,
    pub attester: Address,
    pub count: u32,
}

const DAY: u32 = 17_280;
/// Attester addresses returned by one `attesters` call.
pub const PAGE: u32 = 50;

fn keep(env: &Env, key: &Key) {
    env.storage().persistent().extend_ttl(key, 30 * DAY, env.storage().max_ttl());
}

fn get_record(env: &Env, vk_hash: &BytesN<32>) -> Option<Record> {
    let key = Key::Record(vk_hash.clone());
    let r = env.storage().persistent().get(&key);
    if r.is_some() {
        keep(env, &key);
    }
    r
}

#[contract]
pub struct PyreRegistry;

#[contractimpl]
impl PyreRegistry {
    /// Fix the ceremony contract this registry reads from. Set once, at deploy.
    pub fn __constructor(env: Env, ceremony: Address) {
        env.storage().instance().set(&Key::Ceremony, &ceremony);
    }

    pub fn ceremony_contract(env: Env) -> Address {
        env.storage().instance().get(&Key::Ceremony).unwrap()
    }

    /// Copy a finalized ceremony's key into the registry. Permissionless: every
    /// field is read from the ceremony contract, none is supplied by the caller.
    pub fn register(env: Env, ceremony_id: u64) -> Result<BytesN<32>, Error> {
        let addr: Address = env.storage().instance().get(&Key::Ceremony).unwrap();
        env.storage().instance().extend_ttl(30 * DAY, env.storage().max_ttl());
        let cc = ceremony::Client::new(&env, &addr);
        let c = match cc.try_ceremony(&ceremony_id) {
            Ok(Ok(c)) => c,
            _ => return Err(Error::NotFound),
        };
        let f = match cc.try_final_of(&ceremony_id) {
            Ok(Ok(f)) => f,
            _ => return Err(Error::NotFinal),
        };
        if env.storage().persistent().has(&Key::Record(f.vk_hash.clone())) {
            return Err(Error::AlreadyRegistered);
        }
        let r = Record {
            ceremony_id,
            vk_hash: f.vk_hash.clone(),
            curve: c.curve,
            circuit_hash: c.circuit_hash,
            ptau_hash: c.ptau_hash,
            contributors: c.count,
            beacon_ledger: c.beacon_ledger,
            beacon_hash: f.beacon_hash,
            final_hash: f.final_hash,
            final_cid: f.final_cid,
            attestations: 0,
            registered_ledger: env.ledger().sequence(),
        };
        let key = Key::Record(f.vk_hash.clone());
        env.storage().persistent().set(&key, &r);
        keep(&env, &key);
        Registered { vk_hash: f.vk_hash.clone(), ceremony_id, contributors: r.contributors }.publish(&env);
        Ok(f.vk_hash)
    }

    /// Say "I re-ran the transcript verification and the beacon step, and got
    /// this key". One attestation per attester per key.
    pub fn attest(env: Env, vk_hash: BytesN<32>, attester: Address) -> Result<u32, Error> {
        attester.require_auth();
        let mut r = get_record(&env, &vk_hash).ok_or(Error::NotFound)?;
        let flag = Key::Attested(vk_hash.clone(), attester.clone());
        if env.storage().persistent().has(&flag) {
            return Err(Error::AlreadyAttested);
        }
        env.storage().persistent().set(&flag, &true);
        keep(&env, &flag);
        let slot = Key::Attester(vk_hash.clone(), r.attestations);
        env.storage().persistent().set(&slot, &attester);
        keep(&env, &slot);
        r.attestations += 1;
        let key = Key::Record(vk_hash.clone());
        env.storage().persistent().set(&key, &r);
        keep(&env, &key);
        Attested { vk_hash, attester, count: r.attestations }.publish(&env);
        Ok(r.attestations)
    }

    pub fn lookup(env: Env, vk_hash: BytesN<32>) -> Option<Record> {
        get_record(&env, &vk_hash)
    }

    /// The one call an app contract needs: is this key registered with at
    /// least `min_attestations` independent attestations?
    pub fn is_sealed(env: Env, vk_hash: BytesN<32>, min_attestations: u32) -> bool {
        match get_record(&env, &vk_hash) {
            Some(r) => r.attestations >= min_attestations,
            None => false,
        }
    }

    pub fn has_attested(env: Env, vk_hash: BytesN<32>, attester: Address) -> bool {
        env.storage().persistent().has(&Key::Attested(vk_hash, attester))
    }

    /// Attesters in the order they attested, `PAGE` at a time from `start`.
    pub fn attesters(env: Env, vk_hash: BytesN<32>, start: u32) -> Vec<Address> {
        let mut out = Vec::new(&env);
        let n = match get_record(&env, &vk_hash) {
            Some(r) => r.attestations,
            None => return out,
        };
        let end = start.saturating_add(PAGE).min(n);
        let mut i = start;
        while i < end {
            if let Some(a) = env.storage().persistent().get(&Key::Attester(vk_hash.clone(), i)) {
                out.push_back(a);
            }
            i += 1;
        }
        out
    }
}

#[cfg(test)]
mod test;
