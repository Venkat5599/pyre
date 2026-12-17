extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    vec, Address, BytesN, Env, String,
};

mod ceremony {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/pyre_ceremony.wasm");
}
mod registry {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/pyre_registry.wasm");
}

fn hexs(name: &str) -> std::vec::Vec<u8> {
    let p = std::format!("{}/../ceremony/fixtures/{name}.hex", env!("CARGO_MANIFEST_DIR"));
    hex::decode(std::fs::read_to_string(p).unwrap().trim()).unwrap()
}

fn vk(env: &Env, name: &str) -> VerificationKey {
    let b = hexs(name);
    let n = |a: usize, z: usize| b[a..z].to_vec();
    let mut ic = Vec::new(env);
    let mut i = 448;
    while i < b.len() {
        ic.push_back(BytesN::<64>::from_array(env, &n(i, i + 64).try_into().unwrap()));
        i += 64;
    }
    VerificationKey {
        alpha: BytesN::from_array(env, &n(0, 64).try_into().unwrap()),
        beta: BytesN::from_array(env, &n(64, 192).try_into().unwrap()),
        gamma: BytesN::from_array(env, &n(192, 320).try_into().unwrap()),
        delta: BytesN::from_array(env, &n(320, 448).try_into().unwrap()),
        ic,
    }
}

fn proof(env: &Env, which: &str) -> (Proof, Vec<BytesN<32>>) {
    let raw = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/proofs.json")).unwrap();
    let v: serde_json::Value = serde_json::from_str(&raw).unwrap();
    let p = &v[which];
    let h = |k: &str| hex::decode(p[k].as_str().unwrap()).unwrap();
    let mut inputs = Vec::new(env);
    for x in p["inputs"].as_array().unwrap() {
        inputs.push_back(BytesN::from_array(env, &hex::decode(x.as_str().unwrap()).unwrap().try_into().unwrap()));
    }
    (
        Proof {
            a: BytesN::from_array(env, &h("a").try_into().unwrap()),
            b: BytesN::from_array(env, &h("b").try_into().unwrap()),
            c: BytesN::from_array(env, &h("c").try_into().unwrap()),
        },
        inputs,
    )
}

fn deploy(env: &Env, key: &str, reg: Option<Address>, min: u32) -> DemoVerifierClient<'static> {
    let id = env.register(DemoVerifier, (vk(env, key), reg, min));
    DemoVerifierClient::new(env, &id)
}

#[test]
fn an_honest_proof_verifies_and_the_key_bytes_match_what_the_ceremony_hashes() {
    let env = Env::default();
    let v = deploy(&env, "bn254-sealed", None, 0);
    let (p, x) = proof(&env, "honest");
    assert!(v.verify(&p, &x));
    assert_eq!(key_bytes(&env, &v.vk()), Bytes::from_slice(&env, &hexs("bn254-sealed")));
}

#[test]
fn a_forged_proof_of_a_false_statement_passes_on_a_key_with_no_phase_2() {
    let env = Env::default();
    let v = deploy(&env, "bn254-nophase2", None, 0);
    let (p, x) = proof(&env, "forged_on_no_phase2");
    assert!(v.verify(&p, &x), "the forgery should pass: this is the attack");
}

#[test]
fn the_same_forgery_fails_on_the_sealed_key() {
    let env = Env::default();
    let v = deploy(&env, "bn254-sealed", None, 0);
    let (p, x) = proof(&env, "forged_on_sealed");
    assert!(!v.verify(&p, &x));
}

#[test]
fn a_tampered_proof_or_a_different_input_fails() {
    let env = Env::default();
    let v = deploy(&env, "bn254-sealed", None, 0);
    let (p, x) = proof(&env, "honest");
    let mut other = x.clone();
    let mut nine = x.get(0).unwrap().to_array();
    nine[31] = 10;
    other.set(0, BytesN::from_array(&env, &nine));
    assert!(!v.verify(&p, &other));
    // Swapping in the forged C on the honest proof breaks it.
    let (fp, _) = proof(&env, "forged_on_sealed");
    assert!(!v.verify(&Proof { c: fp.c, ..p.clone() }, &x));
    assert_eq!(v.try_verify(&p, &vec![&env]), Err(Ok(Error::WrongInputCount)));
}

/// A real ceremony + registry, with the sealed key registered and `attests`
/// attestations.
fn sealed_registry(env: &Env, attests: u32) -> Address {
    env.ledger().set_sequence_number(1_000);
    env.mock_all_auths();
    let cid = env.register(ceremony::WASM, ());
    let rid = env.register(registry::WASM, (cid.clone(),));
    let c = ceremony::Client::new(env, &cid);
    let r = registry::Client::new(env, &rid);
    let opener = Address::generate(env);
    let h = |b: u8| BytesN::from_array(env, &[b; 32]);
    let id = c.open(&opener, &h(0xC1), &h(0), &h(0xAA), &ceremony::Curve::Bn254, &1, &10);
    c.contribute(&id, &Address::generate(env), &h(0), &h(1), &String::from_str(env, "bafkreix"));
    c.commit_beacon(&id, &1_010);
    env.ledger().set_sequence_number(1_011);
    c.finalize(&id, &Bytes::from_slice(env, &hexs("bn254-sealed")), &h(0xBE), &h(0xF1), &String::from_str(env, "bafkreif"));
    let vh = r.register(&id);
    for _ in 0..attests {
        r.attest(&vh, &Address::generate(env));
    }
    rid
}

#[test]
fn an_app_gated_on_the_registry_accepts_a_sealed_and_attested_key() {
    let env = Env::default();
    let reg = sealed_registry(&env, 2);
    let v = deploy(&env, "bn254-sealed", Some(reg), 2);
    let (p, x) = proof(&env, "honest");
    assert!(v.verify(&p, &x));
}

#[test]
#[should_panic(expected = "Error(Contract, #1)")]
fn an_app_gated_on_the_registry_refuses_a_key_with_no_seal() {
    let env = Env::default();
    let reg = sealed_registry(&env, 2);
    deploy(&env, "bn254-nophase2", Some(reg), 0);
}

#[test]
#[should_panic(expected = "Error(Contract, #1)")]
fn an_app_gated_on_the_registry_refuses_a_key_with_too_few_attestations() {
    let env = Env::default();
    let reg = sealed_registry(&env, 1);
    deploy(&env, "bn254-sealed", Some(reg), 2);
}
