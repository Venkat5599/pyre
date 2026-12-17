extern crate std;

use super::*;
use p256::ecdsa::{signature::Signer, Signature as P256Sig, SigningKey};
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    xdr::{
        self, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs, Limits,
        ScSymbol, ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials, VecM,
        WriteXdr,
    },
    Address, Bytes, BytesN, Env, IntoVal, String, TryFromVal, Val,
};
use std::vec::Vec as StdVec;

const SECRET: [u8; 32] = [7u8; 32];

fn key() -> SigningKey {
    SigningKey::from_bytes(&SECRET.into()).unwrap()
}

fn pubkey(env: &Env, k: &SigningKey) -> BytesN<65> {
    let p = k.verifying_key().to_encoded_point(false);
    BytesN::from_array(env, p.as_bytes().try_into().unwrap())
}

fn b64url(b: &[u8]) -> std::string::String {
    let t = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut s = std::string::String::new();
    for c in b.chunks(3) {
        let n = c.iter().enumerate().fold(0u32, |a, (i, &x)| a | (x as u32) << (16 - 8 * i));
        for i in 0..=c.len() {
            s.push(t[((n >> (18 - 6 * i)) & 63) as usize] as char);
        }
    }
    s
}

/// What a browser + authenticator produce for `challenge`.
struct Assertion {
    ad: StdVec<u8>,
    cdj: StdVec<u8>,
}

fn assertion(challenge: &[u8; 32], flags: u8) -> Assertion {
    let mut ad = [0x49u8; 32].to_vec();
    ad.push(flags);
    ad.extend_from_slice(&[0, 0, 0, 9]);
    let cdj = std::format!(
        "{{\"type\":\"webauthn.get\",\"challenge\":\"{}\",\"origin\":\"https://pyre.test\",\"crossOrigin\":false}}",
        b64url(challenge)
    );
    Assertion { ad, cdj: cdj.into_bytes() }
}

fn sign(env: &Env, k: &SigningKey, a: &Assertion) -> Signature {
    use sha2::{Digest, Sha256};
    let mut msg = a.ad.clone();
    msg.extend_from_slice(&Sha256::digest(&a.cdj));
    let sig: P256Sig = k.sign(&msg); // ECDSA over SHA-256(msg)
    let sig = sig.normalize_s().unwrap_or(sig);
    Signature {
        authenticator_data: Bytes::from_slice(env, &a.ad),
        client_data_json: Bytes::from_slice(env, &a.cdj),
        signature: BytesN::from_array(env, &sig.to_bytes().into()),
    }
}

fn account(env: &Env, pk: &BytesN<65>) -> Address {
    env.register(PyreAccount, (pk.clone(),))
}

fn check(env: &Env, acct: &Address, payload: [u8; 32], sig: Signature) -> Result<(), ()> {
    let r = env.try_invoke_contract_check_auth::<Error>(
        acct,
        &BytesN::from_array(env, &payload),
        sig.into_val(env),
        &soroban_sdk::Vec::new(env),
    );
    r.map_err(|_| ())
}

#[test]
fn a_signature_over_the_payload_is_accepted() {
    let env = Env::default();
    let k = key();
    let acct = account(&env, &pubkey(&env, &k));
    let payload = [3u8; 32];
    let sig = sign(&env, &k, &assertion(&payload, UP | UV));
    assert_eq!(check(&env, &acct, payload, sig), Ok(()));
    assert_eq!(PyreAccountClient::new(&env, &acct).public_key(), pubkey(&env, &k));
}

#[test]
fn a_real_chrome_assertion_verifies() {
    // Produced by Chrome's WebAuthn stack (virtual platform authenticator, ES256)
    // for the day-one check; the challenge stands in for a signature payload.
    let raw = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/webauthn.json")).unwrap();
    let v: serde_json::Value = serde_json::from_str(&raw).unwrap();
    let h = |k: &str| hex::decode(v[k].as_str().unwrap()).unwrap();
    let spki = h("spki");
    let der = P256Sig::from_der(&h("sig")).unwrap();
    let low = der.normalize_s().unwrap_or(der);
    let env = Env::default();
    let pk = BytesN::from_array(&env, spki[spki.len() - 65..].try_into().unwrap());
    let acct = account(&env, &pk);
    let sig = Signature {
        authenticator_data: Bytes::from_slice(&env, &h("authData")),
        client_data_json: Bytes::from_slice(&env, &h("cdj")),
        signature: BytesN::from_array(&env, &low.to_bytes().into()),
    };
    let payload: [u8; 32] = h("challenge_hex").try_into().unwrap();
    assert_eq!(check(&env, &acct, payload, sig.clone()), Ok(()));
    let mut other = payload;
    other[31] ^= 1;
    assert_eq!(check(&env, &acct, other, sig), Err(()));
}

#[test]
fn a_signature_over_another_payload_is_refused() {
    let env = Env::default();
    let k = key();
    let acct = account(&env, &pubkey(&env, &k));
    let sig = sign(&env, &k, &assertion(&[3u8; 32], UP | UV));
    assert_eq!(check(&env, &acct, [4u8; 32], sig), Err(()));
}

#[test]
fn a_different_device_is_refused() {
    let env = Env::default();
    let acct = account(&env, &pubkey(&env, &key()));
    let stranger = SigningKey::from_bytes(&[9u8; 32].into()).unwrap();
    let payload = [3u8; 32];
    assert_eq!(check(&env, &acct, payload, sign(&env, &stranger, &assertion(&payload, UP | UV))), Err(()));
}

#[test]
fn a_tampered_signature_or_edited_client_data_is_refused() {
    let env = Env::default();
    let k = key();
    let acct = account(&env, &pubkey(&env, &k));
    let payload = [3u8; 32];
    let good = sign(&env, &k, &assertion(&payload, UP | UV));

    let mut s = good.clone();
    let mut raw = s.signature.to_array();
    raw[10] ^= 1;
    s.signature = BytesN::from_array(&env, &raw);
    assert_eq!(check(&env, &acct, payload, s), Err(()));

    // Same challenge, edited origin: the signature no longer matches.
    let mut s = good.clone();
    let a = assertion(&payload, UP | UV);
    let edited = std::string::String::from_utf8(a.cdj).unwrap().replace("pyre.test", "evil.test");
    s.client_data_json = Bytes::from_slice(&env, edited.as_bytes());
    assert_eq!(check(&env, &acct, payload, s), Err(()));
}

#[test]
fn an_assertion_without_user_verification_is_refused() {
    let env = Env::default();
    let k = key();
    let acct = account(&env, &pubkey(&env, &k));
    let payload = [3u8; 32];
    assert_eq!(check(&env, &acct, payload, sign(&env, &k, &assertion(&payload, UP))), Err(()));
    assert_eq!(check(&env, &acct, payload, sign(&env, &k, &assertion(&payload, UV))), Err(()));
}

#[test]
fn a_registration_or_a_second_challenge_is_refused() {
    let env = Env::default();
    let k = key();
    let acct = account(&env, &pubkey(&env, &k));
    let payload = [3u8; 32];
    let a = assertion(&payload, UP | UV);
    let create = Assertion {
        ad: a.ad.clone(),
        cdj: std::string::String::from_utf8(a.cdj.clone()).unwrap().replace("webauthn.get", "webauthn.create").into_bytes(),
    };
    assert_eq!(check(&env, &acct, payload, sign(&env, &k, &create)), Err(()));
    // The real challenge plus a second "challenge" key, all signed by the device.
    let twice = Assertion {
        ad: a.ad.clone(),
        cdj: std::format!(
            "{{\"type\":\"webauthn.get\",\"challenge\":\"{}\",\"challenge\":\"x\",\"origin\":\"https://pyre.test\"}}",
            b64url(&payload)
        )
        .into_bytes(),
    };
    assert_eq!(check(&env, &acct, payload, sign(&env, &k, &twice)), Err(()));
}

#[test]
fn short_authenticator_data_and_a_bad_key_are_refused() {
    let env = Env::default();
    let k = key();
    let acct = account(&env, &pubkey(&env, &k));
    let payload = [3u8; 32];
    let mut a = assertion(&payload, UP | UV);
    a.ad.truncate(33);
    assert_eq!(check(&env, &acct, payload, sign(&env, &k, &a)), Err(()));
}

#[test]
#[should_panic]
fn an_account_cannot_be_made_with_a_compressed_or_bad_key() {
    let env = Env::default();
    let mut bad = pubkey(&env, &key()).to_array();
    bad[0] = 0x02;
    env.register(PyreAccount, (BytesN::from_array(&env, &bad),));
}

// ---- the whole path: a contribution authorized by a passkey account ----------

mod ceremony {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/pyre_ceremony.wasm");
}

fn sc<T: IntoVal<Env, Val>>(env: &Env, v: T) -> ScVal {
    ScVal::try_from_val(env, &v.into_val(env)).unwrap()
}

/// Build the auth entry the host will ask the account for, sign its payload with
/// the passkey exactly as a browser would, and return the signed entry.
fn signed_entry(
    env: &Env,
    k: &SigningKey,
    acct: &Address,
    contract: &Address,
    args: StdVec<ScVal>,
    nonce: i64,
    expiry: u32,
) -> SorobanAuthorizationEntry {
    let ScVal::Address(addr) = sc(env, acct.clone()) else { panic!() };
    let ScVal::Address(caddr) = sc(env, contract.clone()) else { panic!() };
    let invocation = SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: caddr,
            function_name: ScSymbol("contribute".try_into().unwrap()),
            args: args.try_into().unwrap(),
        }),
        sub_invocations: VecM::default(),
    };
    let pre = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
        network_id: xdr::Hash(env.ledger().network_id().to_array()),
        nonce,
        signature_expiration_ledger: expiry,
        invocation: invocation.clone(),
    });
    let payload: [u8; 32] = {
        use sha2::{Digest, Sha256};
        Sha256::digest(pre.to_xdr(Limits::none()).unwrap()).into()
    };
    let sig = sign(env, k, &assertion(&payload, UP | UV));
    SorobanAuthorizationEntry {
        credentials: SorobanCredentials::Address(SorobanAddressCredentials {
            address: addr,
            nonce,
            signature_expiration_ledger: expiry,
            signature: sc(env, sig),
        }),
        root_invocation: invocation,
    }
}

#[test]
fn a_passkey_account_contributes_to_a_real_ceremony_without_mocked_auth() {
    let env = Env::default();
    env.ledger().set_sequence_number(500);
    let k = key();
    let acct = account(&env, &pubkey(&env, &k));
    let cid = env.register(ceremony::WASM, ());
    let cer = ceremony::Client::new(&env, &cid);
    let opener = Address::generate(&env);
    let h = |b: u8| BytesN::from_array(&env, &[b; 32]);
    env.mock_all_auths();
    let id = cer.open(&opener, &h(0xC1), &h(0), &h(0xAA), &ceremony::Curve::Bn254, &1, &10);
    env.set_auths(&[]);

    let file = String::from_str(&env, "bafkreiabc");
    let args = std::vec![sc(&env, id), sc(&env, h(0)), sc(&env, h(1)), sc(&env, file.clone())];
    let entry = signed_entry(&env, &k, &acct, &cid, args.clone(), 41, 600);

    // The signed entry for new_hash = 1 does not authorize new_hash = 2.
    env.set_auths(&[entry.clone()]);
    assert!(cer.try_contribute(&id, &acct, &h(0), &h(2), &file).is_err());
    assert_eq!(cer.ceremony(&id).count, 0);

    env.set_auths(&[entry.clone()]);
    assert_eq!(cer.contribute(&id, &acct, &h(0), &h(1), &file), 1);
    assert_eq!(cer.step(&id, &1).contributor, acct);

    // Replaying the same entry (same nonce) is refused by the host.
    let args2 = std::vec![sc(&env, id), sc(&env, h(1)), sc(&env, h(2)), sc(&env, file.clone())];
    let replay = signed_entry(&env, &k, &acct, &cid, args2.clone(), 41, 600);
    env.set_auths(&[replay]);
    assert!(cer.try_contribute(&id, &acct, &h(1), &h(2), &file).is_err());

    // An expired signature is refused.
    let late = signed_entry(&env, &k, &acct, &cid, args2.clone(), 42, 499);
    env.set_auths(&[late]);
    assert!(cer.try_contribute(&id, &acct, &h(1), &h(2), &file).is_err());

    // Someone else's passkey cannot sign for this account.
    let stranger = SigningKey::from_bytes(&[9u8; 32].into()).unwrap();
    let forged = signed_entry(&env, &stranger, &acct, &cid, args2.clone(), 43, 600);
    env.set_auths(&[forged]);
    assert!(cer.try_contribute(&id, &acct, &h(1), &h(2), &file).is_err());

    let ok = signed_entry(&env, &k, &acct, &cid, args2, 44, 600);
    env.set_auths(&[ok]);
    assert_eq!(cer.contribute(&id, &acct, &h(1), &h(2), &file), 2);
}
