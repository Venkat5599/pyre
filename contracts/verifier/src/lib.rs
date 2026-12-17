//! pyre-demo-verifier: a minimal BN254 Groth16 verifier, the shape of the apps
//! Pyre protects. It exists for the testnet rehearsal: to show the checker a
//! real deployed key, to run the forgery demonstration on chain, and to show an
//! app refusing a key that has no Pyre seal.
//!
//! If deployed with a registry, the constructor refuses any key the registry
//! does not hold with at least `min_attestations` attestations. The key is
//! fixed at deploy; there is no admin and no way to swap it.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractimpl, contracttype,
    crypto::bn254::{Bn254Fr, Bn254G1Affine, Bn254G2Affine},
    panic_with_error, Address, Bytes, BytesN, Env, Vec, U256,
};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VerificationKey {
    pub alpha: BytesN<64>,
    pub beta: BytesN<128>,
    pub gamma: BytesN<128>,
    pub delta: BytesN<128>,
    pub ic: Vec<BytesN<64>>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Proof {
    pub a: BytesN<64>,
    pub b: BytesN<128>,
    pub c: BytesN<64>,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Vk,
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    UnsealedKey = 1,
    WrongInputCount = 2,
    EmptyKey = 3,
}

#[contractclient(name = "RegistryClient")]
pub trait Registry {
    fn is_sealed(env: Env, vk_hash: BytesN<32>, min_attestations: u32) -> bool;
}

/// BN254 base field modulus.
const P: [u8; 32] = [
    0x30, 0x64, 0x4e, 0x72, 0xe1, 0x31, 0xa0, 0x29, 0xb8, 0x50, 0x45, 0xb6, 0x81, 0x81, 0x58, 0x5d,
    0x97, 0x81, 0x6a, 0x91, 0x68, 0x71, 0xca, 0x8d, 0x3c, 0x20, 0x8c, 0x16, 0xd8, 0x7c, 0xfd, 0x47,
];

/// The key's bytes as pyre-ceremony hashes them: alpha|beta|gamma|delta|ic...
pub fn key_bytes(env: &Env, vk: &VerificationKey) -> Bytes {
    let mut b = Bytes::new(env);
    b.append(&vk.alpha.clone().into());
    b.append(&vk.beta.clone().into());
    b.append(&vk.gamma.clone().into());
    b.append(&vk.delta.clone().into());
    for p in vk.ic.iter() {
        b.append(&p.into());
    }
    b
}

fn neg_g1(env: &Env, p: &BytesN<64>) -> Bn254G1Affine {
    let raw = p.to_array();
    let mut y = [0u8; 32];
    y.copy_from_slice(&raw[32..]);
    let mut out = [0u8; 64];
    out[..32].copy_from_slice(&raw[..32]);
    if y != [0u8; 32] {
        let py = U256::from_be_bytes(env, &Bytes::from_array(env, &P));
        let yy = U256::from_be_bytes(env, &Bytes::from_array(env, &y));
        let ny = py.sub(&yy).to_be_bytes();
        let mut ny_arr = [0u8; 32];
        ny.copy_into_slice(&mut ny_arr);
        out[32..].copy_from_slice(&ny_arr);
    }
    Bn254G1Affine::from_array(env, &out)
}

#[contract]
pub struct DemoVerifier;

#[contractimpl]
impl DemoVerifier {
    pub fn __constructor(env: Env, vk: VerificationKey, registry: Option<Address>, min_attestations: u32) {
        if vk.ic.is_empty() {
            panic_with_error!(&env, Error::EmptyKey);
        }
        if let Some(reg) = registry {
            let h: BytesN<32> = env.crypto().sha256(&key_bytes(&env, &vk)).into();
            if !RegistryClient::new(&env, &reg).is_sealed(&h, &min_attestations) {
                panic_with_error!(&env, Error::UnsealedKey);
            }
        }
        env.storage().instance().set(&Key::Vk, &vk);
    }

    pub fn vk(env: Env) -> VerificationKey {
        env.storage().instance().get(&Key::Vk).unwrap()
    }

    /// Groth16: e(-A, B) · e(alpha, beta) · e(vk_x, gamma) · e(C, delta) == 1,
    /// with vk_x = IC[0] + Σ inputs[i] · IC[i+1].
    pub fn verify(env: Env, proof: Proof, inputs: Vec<BytesN<32>>) -> Result<bool, Error> {
        let vk: VerificationKey = env.storage().instance().get(&Key::Vk).unwrap();
        env.storage().instance().extend_ttl(30 * 17_280, env.storage().max_ttl());
        if inputs.len() + 1 != vk.ic.len() {
            return Err(Error::WrongInputCount);
        }
        let bn = env.crypto().bn254();
        let mut vk_x = Bn254G1Affine::from_bytes(vk.ic.get_unchecked(0));
        for i in 0..inputs.len() {
            let term = bn.g1_mul(&Bn254G1Affine::from_bytes(vk.ic.get_unchecked(i + 1)), &Bn254Fr::from_bytes(inputs.get_unchecked(i)));
            vk_x = bn.g1_add(&vk_x, &term);
        }
        let mut g1 = Vec::new(&env);
        g1.push_back(neg_g1(&env, &proof.a));
        g1.push_back(Bn254G1Affine::from_bytes(vk.alpha.clone()));
        g1.push_back(vk_x);
        g1.push_back(Bn254G1Affine::from_bytes(proof.c));
        let mut g2 = Vec::new(&env);
        g2.push_back(Bn254G2Affine::from_bytes(proof.b));
        g2.push_back(Bn254G2Affine::from_bytes(vk.beta));
        g2.push_back(Bn254G2Affine::from_bytes(vk.gamma));
        g2.push_back(Bn254G2Affine::from_bytes(vk.delta));
        Ok(bn.pairing_check(g1, g2))
    }
}

#[cfg(test)]
mod test;
