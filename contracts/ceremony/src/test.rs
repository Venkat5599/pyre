extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger as _, MockAuth, MockAuthInvoke},
    Address, BytesN, Env, IntoVal, String,
};

struct T {
    env: Env,
    id: Address,
    c: PyreCeremonyClient<'static>,
    opener: Address,
}

fn h(env: &Env, b: u8) -> BytesN<32> {
    BytesN::from_array(env, &[b; 32])
}

fn cid(env: &Env, n: u8) -> String {
    let s = std::format!("bafkreitest{n}");
    String::from_str(env, &s)
}

fn setup(min: u32, delay: u32) -> (T, u64) {
    setup_curve(min, delay, Curve::Bn254)
}

fn setup_curve(min: u32, delay: u32, curve: Curve) -> (T, u64) {
    let env = Env::default();
    env.ledger().set_sequence_number(1_000);
    let id = env.register(PyreCeremony, ());
    let c = PyreCeremonyClient::new(&env, &id);
    let opener = Address::generate(&env);
    env.mock_all_auths();
    let cer = c.open(&opener, &h(&env, 0xC1), &h(&env, 0), &h(&env, 0xAA), &curve, &min, &delay);
    env.set_auths(&[]);
    (T { env, id, c, opener }, cer)
}

/// Contribute with an authorization that covers exactly these arguments, as a
/// passkey signature would, rather than mocking every auth in the call.
fn contribute_as(t: &T, cer: u64, who: &Address, prev: &BytesN<32>, new: &BytesN<32>, file: &String) -> Result<u32, Error> {
    t.env.mock_auths(&[MockAuth {
        address: who,
        invoke: &MockAuthInvoke {
            contract: &t.id,
            fn_name: "contribute",
            args: (cer, prev.clone(), new.clone(), file.clone()).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    let r = t.c.try_contribute(&cer, who, prev, new, file);
    t.env.set_auths(&[]);
    match r {
        Ok(Ok(i)) => Ok(i),
        Ok(Err(_)) => panic!("conversion"),
        Err(Ok(e)) => Err(e),
        Err(Err(e)) => panic!("host error {e:?}"),
    }
}

fn add(t: &T, cer: u64, from: u8, to: u8) -> u32 {
    let who = Address::generate(&t.env);
    contribute_as(t, cer, &who, &h(&t.env, from), &h(&t.env, to), &cid(&t.env, to)).unwrap()
}

fn commit(t: &T, cer: u64, ledger: u32) -> Result<(), Error> {
    t.env.mock_auths(&[MockAuth {
        address: &t.opener,
        invoke: &MockAuthInvoke {
            contract: &t.id,
            fn_name: "commit_beacon",
            args: (cer, ledger).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    let r = t.c.try_commit_beacon(&cer, &ledger);
    t.env.set_auths(&[]);
    match r {
        Ok(_) => Ok(()),
        Err(Ok(e)) => Err(e),
        Err(Err(e)) => panic!("host error {e:?}"),
    }
}

#[test]
fn contributions_in_order_are_accepted_and_recorded() {
    let (t, cer) = setup(3, 10);
    let alice = Address::generate(&t.env);
    assert_eq!(contribute_as(&t, cer, &alice, &h(&t.env, 0), &h(&t.env, 1), &cid(&t.env, 1)), Ok(1));
    assert_eq!(add(&t, cer, 1, 2), 2);
    assert_eq!(add(&t, cer, 2, 3), 3);

    let c = t.c.ceremony(&cer);
    assert_eq!(c.count, 3);
    assert_eq!(c.head, h(&t.env, 3));
    assert_eq!(c.beacon_ledger, 0);
    let s1 = t.c.step(&cer, &1);
    assert_eq!(s1.contributor, alice);
    assert_eq!(s1.prev_hash, h(&t.env, 0));
    assert_eq!(s1.new_hash, h(&t.env, 1));
    assert_eq!(s1.ledger, 1_000);
    assert_eq!(t.c.hash_at(&cer, &0), h(&t.env, 0));
    assert_eq!(t.c.hash_at(&cer, &3), h(&t.env, 3));
    assert_eq!(t.c.last_id(), 1);
}

#[test]
fn each_contribution_emits_an_event() {
    let (t, cer) = setup(1, 10);
    add(&t, cer, 0, 1);
    // open happened in setup; the last call's events hold the contribution.
    assert_eq!(t.env.events().all().events().len(), 1);
}

#[test]
fn a_stale_previous_hash_is_refused() {
    let (t, cer) = setup(3, 10);
    add(&t, cer, 0, 1);
    // A second contributor who raced on the same head loses cleanly.
    let bob = Address::generate(&t.env);
    assert_eq!(
        contribute_as(&t, cer, &bob, &h(&t.env, 0), &h(&t.env, 9), &cid(&t.env, 9)),
        Err(Error::StaleHead)
    );
    // Skipping ahead to a hash that is not the head is refused too.
    assert_eq!(
        contribute_as(&t, cer, &bob, &h(&t.env, 7), &h(&t.env, 9), &cid(&t.env, 9)),
        Err(Error::StaleHead)
    );
    assert_eq!(t.c.ceremony(&cer).count, 1);
}

#[test]
fn a_contribution_that_does_not_change_the_key_is_refused() {
    let (t, cer) = setup(3, 10);
    let who = Address::generate(&t.env);
    assert_eq!(
        contribute_as(&t, cer, &who, &h(&t.env, 0), &h(&t.env, 0), &cid(&t.env, 0)),
        Err(Error::NoChange)
    );
}

#[test]
fn a_contribution_without_the_contributors_authorization_is_refused() {
    let (t, cer) = setup(3, 10);
    let who = Address::generate(&t.env);
    // No authorization at all.
    let r = t.c.try_contribute(&cer, &who, &h(&t.env, 0), &h(&t.env, 1), &cid(&t.env, 1));
    assert!(matches!(r, Err(Err(_))), "expected an auth failure, got {r:?}");
    assert_eq!(t.c.ceremony(&cer).count, 0);
}

#[test]
fn an_authorization_for_one_key_cannot_be_used_for_another() {
    let (t, cer) = setup(3, 10);
    let who = Address::generate(&t.env);
    // The contributor signed for new_hash = 1 ...
    t.env.mock_auths(&[MockAuth {
        address: &who,
        invoke: &MockAuthInvoke {
            contract: &t.id,
            fn_name: "contribute",
            args: (cer, h(&t.env, 0), h(&t.env, 1), cid(&t.env, 1)).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    // ... and someone submits it with new_hash = 66.
    let r = t.c.try_contribute(&cer, &who, &h(&t.env, 0), &h(&t.env, 66), &cid(&t.env, 1));
    assert!(matches!(r, Err(Err(_))), "expected an auth failure, got {r:?}");
    // Same signature with a different file is refused as well.
    t.env.mock_auths(&[MockAuth {
        address: &who,
        invoke: &MockAuthInvoke {
            contract: &t.id,
            fn_name: "contribute",
            args: (cer, h(&t.env, 0), h(&t.env, 1), cid(&t.env, 1)).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    let r = t.c.try_contribute(&cer, &who, &h(&t.env, 0), &h(&t.env, 1), &cid(&t.env, 2));
    assert!(matches!(r, Err(Err(_))), "expected an auth failure, got {r:?}");
    assert_eq!(t.c.ceremony(&cer).count, 0);
}

#[test]
fn a_contribution_after_commit_beacon_is_refused() {
    let (t, cer) = setup(2, 10);
    add(&t, cer, 0, 1);
    add(&t, cer, 1, 2);
    assert_eq!(commit(&t, cer, 1_010), Ok(()));
    assert_eq!(t.c.ceremony(&cer).beacon_ledger, 1_010);
    let late = Address::generate(&t.env);
    assert_eq!(
        contribute_as(&t, cer, &late, &h(&t.env, 2), &h(&t.env, 3), &cid(&t.env, 3)),
        Err(Error::Closed)
    );
    // And the beacon cannot be moved once committed.
    assert_eq!(commit(&t, cer, 2_000), Err(Error::Closed));
    assert_eq!(t.c.ceremony(&cer).beacon_ledger, 1_010);
}

#[test]
fn commit_beacon_before_min_contributors_is_refused() {
    let (t, cer) = setup(3, 10);
    add(&t, cer, 0, 1);
    add(&t, cer, 1, 2);
    assert_eq!(commit(&t, cer, 5_000), Err(Error::TooFewContributions));
    add(&t, cer, 2, 3);
    assert_eq!(commit(&t, cer, 5_000), Ok(()));
}

#[test]
fn commit_beacon_with_a_ledger_too_soon_is_refused() {
    let (t, cer) = setup(1, 720);
    add(&t, cer, 0, 1);
    t.env.ledger().set_sequence_number(2_000);
    assert_eq!(commit(&t, cer, 2_000), Err(Error::BeaconTooSoon));
    assert_eq!(commit(&t, cer, 2_719), Err(Error::BeaconTooSoon));
    assert_eq!(commit(&t, cer, 1_500), Err(Error::BeaconTooSoon));
    assert_eq!(commit(&t, cer, 2_720), Ok(()));
}

#[test]
fn only_the_opener_can_commit_the_beacon() {
    let (t, cer) = setup(1, 10);
    add(&t, cer, 0, 1);
    let stranger = Address::generate(&t.env);
    t.env.mock_auths(&[MockAuth {
        address: &stranger,
        invoke: &MockAuthInvoke {
            contract: &t.id,
            fn_name: "commit_beacon",
            args: (cer, 1_100u32).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    let r = t.c.try_commit_beacon(&cer, &1_100);
    assert!(matches!(r, Err(Err(_))), "expected an auth failure, got {r:?}");
    assert_eq!(t.c.ceremony(&cer).beacon_ledger, 0);
}

#[test]
fn fork_from_a_past_index_continues_from_that_key() {
    let (t, cer) = setup(3, 10);
    add(&t, cer, 0, 1);
    add(&t, cer, 1, 2);
    add(&t, cer, 2, 3); // say step 3 turns out to be invalid

    let rescuer = Address::generate(&t.env);
    t.env.mock_all_auths();
    let f = t.c.fork(&rescuer, &cer, &2);
    t.env.set_auths(&[]);
    assert_eq!(f, 2);

    let fc = t.c.ceremony(&f);
    assert_eq!(fc.opener, rescuer);
    assert_eq!(fc.parent, cer);
    assert_eq!(fc.head, h(&t.env, 2));
    assert_eq!(fc.count, 2);
    assert_eq!(fc.circuit_hash, h(&t.env, 0xC1));
    assert_eq!(fc.beacon_ledger, 0);

    // Earlier steps are read through the parent, not copied.
    assert_eq!(t.c.hash_at(&f, &0), h(&t.env, 0));
    assert_eq!(t.c.hash_at(&f, &2), h(&t.env, 2));
    assert_eq!(t.c.step(&f, &1).new_hash, h(&t.env, 1));
    assert_eq!(t.c.step(&f, &2).new_hash, h(&t.env, 2));
    assert_eq!(t.c.try_step(&f, &3), Err(Ok(Error::BadIndex)));

    // Building on the bad step is refused on the fork; building on step 2 works.
    let who = Address::generate(&t.env);
    assert_eq!(
        contribute_as(&t, f, &who, &h(&t.env, 3), &h(&t.env, 4), &cid(&t.env, 4)),
        Err(Error::StaleHead)
    );
    assert_eq!(contribute_as(&t, f, &who, &h(&t.env, 2), &h(&t.env, 5), &cid(&t.env, 5)), Ok(3));
    assert_eq!(t.c.step(&f, &3).new_hash, h(&t.env, 5));
    // The parent is untouched.
    assert_eq!(t.c.ceremony(&cer).head, h(&t.env, 3));
    assert_eq!(t.c.step(&cer, &3).new_hash, h(&t.env, 3));

    // Inherited contributions count toward min_contributors; the fork's opener commits.
    t.env.mock_auths(&[MockAuth {
        address: &rescuer,
        invoke: &MockAuthInvoke {
            contract: &t.id,
            fn_name: "commit_beacon",
            args: (f, 1_010u32).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    t.c.commit_beacon(&f, &1_010);
    assert_eq!(t.c.ceremony(&f).beacon_ledger, 1_010);
}

#[test]
fn fork_of_a_fork_reads_through_both_parents() {
    let (t, cer) = setup(1, 10);
    add(&t, cer, 0, 1);
    add(&t, cer, 1, 2);
    t.env.mock_all_auths();
    let f1 = t.c.fork(&t.opener, &cer, &1);
    t.env.set_auths(&[]);
    add(&t, f1, 1, 8);
    t.env.mock_all_auths();
    let f2 = t.c.fork(&t.opener, &f1, &2);
    t.env.set_auths(&[]);
    assert_eq!(t.c.hash_at(&f2, &0), h(&t.env, 0));
    assert_eq!(t.c.hash_at(&f2, &1), h(&t.env, 1));
    assert_eq!(t.c.hash_at(&f2, &2), h(&t.env, 8));
    assert_eq!(t.c.step(&f2, &1).new_hash, h(&t.env, 1));
    assert_eq!(t.c.step(&f2, &2).new_hash, h(&t.env, 8));
}

#[test]
fn fork_beyond_the_head_or_of_an_unknown_ceremony_is_refused() {
    let (t, cer) = setup(1, 10);
    add(&t, cer, 0, 1);
    t.env.mock_all_auths();
    assert_eq!(t.c.try_fork(&t.opener, &cer, &2), Err(Ok(Error::BadIndex)));
    assert_eq!(t.c.try_fork(&t.opener, &99, &0), Err(Ok(Error::NotFound)));
}

#[test]
fn fork_needs_the_new_openers_authorization() {
    let (t, cer) = setup(1, 10);
    let someone = Address::generate(&t.env);
    let r = t.c.try_fork(&someone, &cer, &0);
    assert!(matches!(r, Err(Err(_))), "expected an auth failure, got {r:?}");
}

#[test]
fn a_closed_ceremony_can_still_be_forked() {
    let (t, cer) = setup(1, 10);
    add(&t, cer, 0, 1);
    commit(&t, cer, 1_010).unwrap();
    t.env.mock_all_auths();
    let f = t.c.fork(&t.opener, &cer, &1);
    t.env.set_auths(&[]);
    assert_eq!(t.c.ceremony(&f).beacon_ledger, 0);
    assert_eq!(add(&t, f, 1, 2), 2);
}

#[test]
fn bad_open_parameters_and_unknown_ids_are_refused() {
    let (t, cer) = setup(1, 10);
    t.env.mock_all_auths();
    let z = h(&t.env, 0);
    assert_eq!(t.c.try_open(&t.opener, &z, &z, &z, &Curve::Bls12381, &0, &10), Err(Ok(Error::BadParams)));
    assert_eq!(t.c.try_open(&t.opener, &z, &z, &z, &Curve::Bls12381, &1, &0), Err(Ok(Error::BadParams)));
    assert_eq!(t.c.try_ceremony(&(cer + 5)), Err(Ok(Error::NotFound)));
    let who = Address::generate(&t.env);
    assert_eq!(
        contribute_as(&t, cer + 5, &who, &h(&t.env, 0), &h(&t.env, 1), &cid(&t.env, 1)),
        Err(Error::NotFound)
    );
    assert_eq!(
        contribute_as(&t, cer, &who, &h(&t.env, 0), &h(&t.env, 1), &String::from_str(&t.env, "")),
        Err(Error::BadParams)
    );
}

#[test]
fn open_needs_the_openers_authorization() {
    let env = Env::default();
    let id = env.register(PyreCeremony, ());
    let c = PyreCeremonyClient::new(&env, &id);
    let opener = Address::generate(&env);
    let z = h(&env, 0);
    let r = c.try_open(&opener, &z, &z, &z, &Curve::Bn254, &1, &10);
    assert!(matches!(r, Err(Err(_))), "expected an auth failure, got {r:?}");
}


// ---- finalize -------------------------------------------------------------

fn fixture(env: &Env, name: &str) -> soroban_sdk::Bytes {
    let path = std::format!("{}/fixtures/{name}.hex", env!("CARGO_MANIFEST_DIR"));
    let raw = hex::decode(std::fs::read_to_string(path).unwrap().trim()).unwrap();
    soroban_sdk::Bytes::from_slice(env, &raw)
}

/// A ceremony with one contribution, closed at ledger 1_010, now at 1_011.
fn closed(curve: Curve) -> (T, u64) {
    let (t, cer) = setup_curve(1, 10, curve);
    add(&t, cer, 0, 1);
    commit(&t, cer, 1_010).unwrap();
    t.env.ledger().set_sequence_number(1_011);
    (t, cer)
}

fn finalize(t: &T, cer: u64, vk: &soroban_sdk::Bytes, final_hash: &BytesN<32>) -> Result<BytesN<32>, Error> {
    let file = cid(&t.env, 77);
    let beacon = h(&t.env, 0xBE);
    t.env.mock_auths(&[MockAuth {
        address: &t.opener,
        invoke: &MockAuthInvoke {
            contract: &t.id,
            fn_name: "finalize",
            args: (cer, vk.clone(), beacon.clone(), final_hash.clone(), file.clone()).into_val(&t.env),
            sub_invokes: &[],
        },
    }]);
    let r = t.c.try_finalize(&cer, vk, &beacon, final_hash, &file);
    t.env.set_auths(&[]);
    match r {
        Ok(Ok(v)) => Ok(v),
        Ok(Err(_)) => panic!("conversion"),
        Err(Ok(e)) => Err(e),
        Err(Err(e)) => panic!("host error {e:?}"),
    }
}

fn flip(env: &Env, vk: &soroban_sdk::Bytes, at: u32) -> soroban_sdk::Bytes {
    let mut v = vk.clone();
    v.set(at, vk.get(at).unwrap() ^ 1);
    let _ = env;
    v
}

#[test]
fn finalize_records_a_real_bn254_key_and_computes_its_hash_on_chain() {
    let (t, cer) = closed(Curve::Bn254);
    let vk = fixture(&t.env, "bn254-sealed");
    let got = finalize(&t, cer, &vk, &h(&t.env, 0xF1)).unwrap();
    let want: BytesN<32> = t.env.crypto().sha256(&vk).into();
    assert_eq!(got, want);
    let f = t.c.final_of(&cer);
    assert_eq!(f.vk_hash, want);
    assert_eq!(f.final_hash, h(&t.env, 0xF1));
    assert_eq!(f.beacon_hash, h(&t.env, 0xBE));
    assert_eq!(f.ledger, 1_011);
    // Once only.
    assert_eq!(finalize(&t, cer, &vk, &h(&t.env, 0xF1)), Err(Error::AlreadyFinal));
}

#[test]
fn finalize_accepts_a_real_bls12_381_key_on_a_bls_ceremony() {
    let (t, cer) = closed(Curve::Bls12381);
    let vk = fixture(&t.env, "bls12381");
    assert!(finalize(&t, cer, &vk, &h(&t.env, 0xF1)).is_ok());
}

#[test]
fn finalize_before_close_or_before_the_beacon_ledger_is_refused() {
    let (t, cer) = setup(1, 10);
    add(&t, cer, 0, 1);
    let vk = fixture(&t.env, "bn254-sealed");
    assert_eq!(finalize(&t, cer, &vk, &h(&t.env, 0xF1)), Err(Error::NotClosed));
    commit(&t, cer, 1_010).unwrap();
    t.env.ledger().set_sequence_number(1_010);
    assert_eq!(finalize(&t, cer, &vk, &h(&t.env, 0xF1)), Err(Error::BeaconPending));
    t.env.ledger().set_sequence_number(1_011);
    assert!(finalize(&t, cer, &vk, &h(&t.env, 0xF1)).is_ok());
}

#[test]
fn only_the_opener_can_finalize() {
    let (t, cer) = closed(Curve::Bn254);
    let vk = fixture(&t.env, "bn254-sealed");
    let r = t.c.try_finalize(&cer, &vk, &h(&t.env, 0xBE), &h(&t.env, 0xF1), &cid(&t.env, 77));
    assert!(matches!(r, Err(Err(_))), "expected an auth failure, got {r:?}");
    assert_eq!(t.c.try_final_of(&cer), Err(Ok(Error::NotFinal)));
}

#[test]
fn a_key_with_no_phase_2_is_refused() {
    let (t, cer) = closed(Curve::Bn254);
    let vk = fixture(&t.env, "bn254-nophase2");
    assert_eq!(finalize(&t, cer, &vk, &h(&t.env, 0xF1)), Err(Error::SkippedPhase2));
}

#[test]
fn a_key_with_a_point_off_the_curve_is_refused() {
    let (t, cer) = closed(Curve::Bn254);
    let vk = fixture(&t.env, "bn254-sealed");
    // alpha's y coordinate, and the last IC point's y coordinate.
    assert_eq!(finalize(&t, cer, &flip(&t.env, &vk, 63), &h(&t.env, 0xF1)), Err(Error::BadKey));
    assert_eq!(finalize(&t, cer, &flip(&t.env, &vk, vk.len() - 1), &h(&t.env, 0xF1)), Err(Error::BadKey));
}

#[test]
fn a_bls_key_with_a_bad_g2_point_is_refused() {
    let (t, cer) = closed(Curve::Bls12381);
    let vk = fixture(&t.env, "bls12381");
    // last byte of beta (96..288)
    assert_eq!(finalize(&t, cer, &flip(&t.env, &vk, 287), &h(&t.env, 0xF1)), Err(Error::BadKey));
}

#[test]
fn a_key_of_the_wrong_shape_or_with_a_zero_point_is_refused() {
    let (t, cer) = closed(Curve::Bn254);
    let vk = fixture(&t.env, "bn254-sealed");
    assert_eq!(finalize(&t, cer, &vk.slice(0..vk.len() - 1), &h(&t.env, 0xF1)), Err(Error::BadKey));
    assert_eq!(finalize(&t, cer, &vk.slice(0..448), &h(&t.env, 0xF1)), Err(Error::BadKey));
    let mut zero = vk.clone();
    for i in 0..64 {
        zero.set(i, 0);
    }
    assert_eq!(finalize(&t, cer, &zero, &h(&t.env, 0xF1)), Err(Error::BadKey));
    // A zero G2 (beta): BN254 has no G2 curve-check host function, so this is
    // the only G2 check made on chain.
    let mut zero_g2 = vk.clone();
    for i in 64..192 {
        zero_g2.set(i, 0);
    }
    assert_eq!(finalize(&t, cer, &zero_g2, &h(&t.env, 0xF1)), Err(Error::BadKey));
    // BN254 bytes on a BLS12-381 ceremony do not fit its layout.
    let (t2, cer2) = closed(Curve::Bls12381);
    assert_eq!(finalize(&t2, cer2, &fixture(&t2.env, "bn254-sealed"), &h(&t2.env, 0xF1)), Err(Error::BadKey));
}

#[test]
fn a_final_key_equal_to_the_unbeaconed_head_is_refused() {
    let (t, cer) = closed(Curve::Bn254);
    let vk = fixture(&t.env, "bn254-sealed");
    assert_eq!(finalize(&t, cer, &vk, &h(&t.env, 1)), Err(Error::BadParams));
}
