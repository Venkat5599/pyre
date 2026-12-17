//! pyre-account: a Soroban account controlled by one passkey (a WebAuthn
//! secp256r1 credential on the contributor's device).
//!
//! `__check_auth` accepts a signature only if the device signed a WebAuthn
//! assertion (user present and user verified) whose challenge is exactly the
//! Soroban signature payload. The host supplies that payload and consumes the
//! nonce, so a signature covers one invocation with its exact arguments and
//! cannot be replayed. The key is set once at deploy; there is no admin and
//! no upgrade path. Spec: docs/PROTOCOL.md §5.
#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractimpl, contracttype,
    crypto::Hash,
    Bytes, BytesN, Env, Vec,
};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Signature {
    pub authenticator_data: Bytes,
    pub client_data_json: Bytes,
    /// ECDSA P-256 signature as r|s, low-S form.
    pub signature: BytesN<64>,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    PublicKey,
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotAnAssertion = 1,
    ChallengeMismatch = 2,
    NotUserVerified = 3,
    BadAuthenticatorData = 4,
    BadPublicKey = 5,
}

const B64URL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
/// authenticatorData flags: user present (bit 0) and user verified (bit 2).
const UP: u8 = 0x01;
const UV: u8 = 0x04;

/// base64url without padding of 32 bytes: always 43 characters.
fn b64url_32(h: &[u8; 32]) -> [u8; 43] {
    let mut out = [0u8; 43];
    let (mut o, mut i) = (0, 0);
    while i + 3 <= 30 {
        let n = ((h[i] as u32) << 16) | ((h[i + 1] as u32) << 8) | (h[i + 2] as u32);
        out[o] = B64URL[((n >> 18) & 63) as usize];
        out[o + 1] = B64URL[((n >> 12) & 63) as usize];
        out[o + 2] = B64URL[((n >> 6) & 63) as usize];
        out[o + 3] = B64URL[(n & 63) as usize];
        o += 4;
        i += 3;
    }
    let n = ((h[30] as u32) << 16) | ((h[31] as u32) << 8);
    out[o] = B64URL[((n >> 18) & 63) as usize];
    out[o + 1] = B64URL[((n >> 12) & 63) as usize];
    out[o + 2] = B64URL[((n >> 6) & 63) as usize];
    out
}

/// How many times `needle` occurs in `hay`. Browsers serialise clientDataJSON
/// with `type` and `challenge` as plain strings without escapes, so a byte match
/// of the whole `"key":"value"` pair is exact; requiring exactly one occurrence
/// keeps a second `"challenge"` from shadowing the first.
fn count(hay: &Bytes, needle: &[u8]) -> u32 {
    let n = needle.len() as u32;
    let mut found = 0;
    let mut i = 0;
    while i + n <= hay.len() {
        let mut j = 0;
        while j < n && hay.get_unchecked(i + j) == needle[j as usize] {
            j += 1;
        }
        if j == n {
            found += 1;
        }
        i += 1;
    }
    found
}

#[contract]
pub struct PyreAccount;

#[contractimpl]
impl PyreAccount {
    /// `public_key` is the credential's uncompressed P-256 point (0x04|x|y).
    pub fn __constructor(env: Env, public_key: BytesN<65>) -> Result<(), Error> {
        if public_key.get(0) != Some(0x04) {
            return Err(Error::BadPublicKey);
        }
        env.storage().instance().set(&Key::PublicKey, &public_key);
        Ok(())
    }

    pub fn public_key(env: Env) -> BytesN<65> {
        env.storage().instance().get(&Key::PublicKey).unwrap()
    }
}

#[contractimpl]
impl CustomAccountInterface for PyreAccount {
    type Signature = Signature;
    type Error = Error;

    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        sig: Signature,
        _auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        let cdj = &sig.client_data_json;
        if count(cdj, b"\"type\":\"webauthn.get\"") != 1 || count(cdj, b"\"type\"") != 1 {
            return Err(Error::NotAnAssertion);
        }
        let mut needle = [0u8; 13 + 43 + 1];
        needle[..13].copy_from_slice(b"\"challenge\":\"");
        needle[13..56].copy_from_slice(&b64url_32(&signature_payload.to_array()));
        needle[56] = b'"';
        if count(cdj, &needle) != 1 || count(cdj, b"\"challenge\"") != 1 {
            return Err(Error::ChallengeMismatch);
        }
        // rpIdHash (32) | flags (1) | signCount (4) | ...
        let ad = &sig.authenticator_data;
        if ad.len() < 37 {
            return Err(Error::BadAuthenticatorData);
        }
        let flags = ad.get_unchecked(32);
        if flags & UP == 0 || flags & UV == 0 {
            return Err(Error::NotUserVerified);
        }
        let pk: BytesN<65> = env.storage().instance().get(&Key::PublicKey).unwrap();
        env.storage().instance().extend_ttl(30 * 17_280, env.storage().max_ttl());
        let cdh = env.crypto().sha256(cdj);
        let mut msg = ad.clone();
        msg.append(&Bytes::from_array(&env, &cdh.to_array()));
        let digest = env.crypto().sha256(&msg);
        // Traps unless the signature is valid and in low-S form.
        env.crypto().secp256r1_verify(&pk, &digest, &sig.signature);
        Ok(())
    }
}

#[cfg(test)]
mod test;
