extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    Address, Bytes, BytesN, Env, String,
};

struct T {
    env: Env,
    cer: ceremony::Client<'static>,
    reg: PyreRegistryClient<'static>,
    opener: Address,
}

fn h(env: &Env, b: u8) -> BytesN<32> {
    BytesN::from_array(env, &[b; 32])
}

fn vk(env: &Env, name: &str) -> Bytes {
    let path = std::format!("{}/../ceremony/fixtures/{name}.hex", env!("CARGO_MANIFEST_DIR"));
    Bytes::from_slice(env, &hex::decode(std::fs::read_to_string(path).unwrap().trim()).unwrap())
}

fn setup() -> T {
    let env = Env::default();
    env.ledger().set_sequence_number(1_000);
    env.mock_all_auths();
    let cid = env.register(CEREMONY_WASM, ());
    let rid = env.register(PyreRegistry, (cid.clone(),));
    let cer = ceremony::Client::new(&env, &cid);
    let reg = PyreRegistryClient::new(&env, &rid);
    let opener = Address::generate(&env);
    T { env, cer, reg, opener }
}

/// A full ceremony on the real ceremony contract: open, `n` contributions,
/// close, wait for the beacon ledger, finalize with a real key.
fn ceremony_with(t: &T, n: u8, key: &str, curve: Curve) -> u64 {
    t.env.ledger().set_sequence_number(1_000);
    let id = t.cer.open(&t.opener, &h(&t.env, 0xC1), &h(&t.env, 0), &h(&t.env, 0xAA), &curve, &1, &10);
    for i in 0..n {
        let who = Address::generate(&t.env);
        t.cer.contribute(&id, &who, &h(&t.env, i), &h(&t.env, i + 1), &String::from_str(&t.env, "bafkreix"));
    }
    t.cer.commit_beacon(&id, &1_010);
    t.env.ledger().set_sequence_number(1_011);
    t.cer.finalize(&id, &vk(&t.env, key), &h(&t.env, 0xBE), &h(&t.env, 0xF1), &String::from_str(&t.env, "bafkreifinal"));
    id
}

#[test]
fn a_finalized_key_registers_with_every_field_read_from_the_ceremony() {
    let t = setup();
    let id = ceremony_with(&t, 3, "bn254-sealed", Curve::Bn254);
    let vh = t.reg.register(&id);
    let want: BytesN<32> = t.env.crypto().sha256(&vk(&t.env, "bn254-sealed")).into();
    assert_eq!(vh, want);
    let r = t.reg.lookup(&vh).unwrap();
    assert_eq!(r.ceremony_id, id);
    assert_eq!(r.contributors, 3);
    assert_eq!(r.curve, Curve::Bn254);
    assert_eq!(r.circuit_hash, h(&t.env, 0xC1));
    assert_eq!(r.beacon_ledger, 1_010);
    assert_eq!(r.beacon_hash, h(&t.env, 0xBE));
    assert_eq!(r.final_hash, h(&t.env, 0xF1));
    assert_eq!(r.final_cid, String::from_str(&t.env, "bafkreifinal"));
    assert_eq!(r.attestations, 0);
    assert_eq!(t.reg.ceremony_contract(), t.cer.address);
}

#[test]
fn registering_twice_or_an_unfinished_ceremony_is_refused() {
    let t = setup();
    let id = ceremony_with(&t, 1, "bn254-sealed", Curve::Bn254);
    t.reg.register(&id);
    assert_eq!(t.reg.try_register(&id), Err(Ok(Error::AlreadyRegistered)));

    let open = t.cer.open(&t.opener, &h(&t.env, 0xC2), &h(&t.env, 0), &h(&t.env, 0xAA), &Curve::Bn254, &1, &10);
    assert_eq!(t.reg.try_register(&open), Err(Ok(Error::NotFinal)));
    assert_eq!(t.reg.try_register(&999), Err(Ok(Error::NotFound)));
}

#[test]
fn an_unregistered_key_is_not_sealed() {
    let t = setup();
    assert!(!t.reg.is_sealed(&h(&t.env, 9), &0));
    assert_eq!(t.reg.lookup(&h(&t.env, 9)), None);
    assert_eq!(t.reg.try_attest(&h(&t.env, 9), &Address::generate(&t.env)), Err(Ok(Error::NotFound)));
}

#[test]
fn attestations_count_once_per_attester_and_gate_is_sealed() {
    let t = setup();
    let id = ceremony_with(&t, 2, "bn254-sealed", Curve::Bn254);
    let vh = t.reg.register(&id);
    assert!(t.reg.is_sealed(&vh, &0));
    assert!(!t.reg.is_sealed(&vh, &1));
    let a = Address::generate(&t.env);
    let b = Address::generate(&t.env);
    assert_eq!(t.reg.attest(&vh, &a), 1);
    assert_eq!(t.reg.try_attest(&vh, &a), Err(Ok(Error::AlreadyAttested)));
    assert_eq!(t.reg.attest(&vh, &b), 2);
    assert!(t.reg.is_sealed(&vh, &2));
    assert!(!t.reg.is_sealed(&vh, &3));
    assert!(t.reg.has_attested(&vh, &a));
    assert!(!t.reg.has_attested(&vh, &t.opener));
    let list = t.reg.attesters(&vh, &0);
    assert_eq!(list.len(), 2);
    assert_eq!(list.get(0).unwrap(), a);
    assert_eq!(list.get(1).unwrap(), b);
    assert_eq!(t.reg.attesters(&vh, &1).len(), 1);
    assert_eq!(t.reg.attesters(&vh, &5).len(), 0);
}

#[test]
fn attesters_are_paged() {
    let t = setup();
    let id = ceremony_with(&t, 1, "bn254-sealed", Curve::Bn254);
    let vh = t.reg.register(&id);
    for _ in 0..(PAGE + 3) {
        t.reg.attest(&vh, &Address::generate(&t.env));
    }
    assert_eq!(t.reg.attesters(&vh, &0).len(), PAGE);
    assert_eq!(t.reg.attesters(&vh, &PAGE).len(), 3);
}

#[test]
fn attest_needs_the_attesters_authorization() {
    let t = setup();
    let id = ceremony_with(&t, 1, "bn254-sealed", Curve::Bn254);
    let vh = t.reg.register(&id);
    t.env.set_auths(&[]);
    let r = t.reg.try_attest(&vh, &Address::generate(&t.env));
    assert!(matches!(r, Err(Err(_))), "expected an auth failure, got {r:?}");
    assert_eq!(t.reg.lookup(&vh).unwrap().attestations, 0);
}

#[test]
fn a_bls12_381_ceremony_registers_too() {
    let t = setup();
    let id = ceremony_with(&t, 1, "bls12381", Curve::Bls12381);
    let vh = t.reg.register(&id);
    assert_eq!(t.reg.lookup(&vh).unwrap().curve, Curve::Bls12381);
}

#[test]
fn a_fork_registers_with_its_inherited_contributions_counted() {
    let t = setup();
    let id = t.cer.open(&t.opener, &h(&t.env, 0xC1), &h(&t.env, 0), &h(&t.env, 0xAA), &Curve::Bn254, &1, &10);
    for i in 0..3u8 {
        t.cer.contribute(&id, &Address::generate(&t.env), &h(&t.env, i), &h(&t.env, i + 1), &String::from_str(&t.env, "bafkreix"));
    }
    let f = t.cer.fork(&t.opener, &id, &2);
    t.cer.contribute(&f, &Address::generate(&t.env), &h(&t.env, 2), &h(&t.env, 9), &String::from_str(&t.env, "bafkreix"));
    t.cer.commit_beacon(&f, &1_010);
    t.env.ledger().set_sequence_number(1_011);
    t.cer.finalize(&f, &vk(&t.env, "bn254-sealed"), &h(&t.env, 0xBE), &h(&t.env, 0xF1), &String::from_str(&t.env, "bafkreifinal"));
    let vh = t.reg.register(&f);
    assert_eq!(t.reg.lookup(&vh).unwrap().contributors, 3);
}
