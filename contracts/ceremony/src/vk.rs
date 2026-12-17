//! Verifying-key checks that run on chain.
//!
//! Encoding (Soroban's own point encodings, big-endian coordinates):
//!   alpha G1 | beta G2 | gamma G2 | delta G2 | IC[0..n] G1
//! BN254: G1 = x|y (64 bytes), G2 = x.c1|x.c0|y.c1|y.c0 (128 bytes).
//! BLS12-381: G1 = 96 bytes, G2 = 192 bytes, same layout.
use crate::{Curve, Error};
use soroban_sdk::{
    crypto::bls12_381::{Bls12381G1Affine, Bls12381G2Affine},
    crypto::bn254::Bn254G1Affine,
    Bytes, BytesN, Env,
};

/// Most public inputs a registered key may have. Bounds the cost of the checks.
pub const MAX_IC: u32 = 64;

pub struct Layout {
    pub g1: u32,
    pub g2: u32,
}

pub fn layout(curve: Curve) -> Layout {
    match curve {
        Curve::Bn254 => Layout { g1: 64, g2: 128 },
        Curve::Bls12381 => Layout { g1: 96, g2: 192 },
    }
}

fn all_zero(b: &Bytes) -> bool {
    b.iter().all(|x| x == 0)
}

/// Checks the shape of `vk`, that no point is the zero encoding, that every point
/// the host can check is on its curve (and in the subgroup for BLS12-381), and
/// that delta differs from gamma (a key whose phase 2 never ran).
pub fn check(env: &Env, curve: Curve, vk: &Bytes) -> Result<(), Error> {
    let l = layout(curve);
    let head = l.g1 + 3 * l.g2;
    if vk.len() < head + l.g1 || (vk.len() - head) % l.g1 != 0 {
        return Err(Error::BadKey);
    }
    let n_ic = (vk.len() - head) / l.g1;
    if n_ic > MAX_IC {
        return Err(Error::BadKey);
    }
    let gamma = vk.slice(l.g1 + l.g2..l.g1 + 2 * l.g2);
    let delta = vk.slice(l.g1 + 2 * l.g2..head);
    if gamma == delta {
        return Err(Error::SkippedPhase2);
    }

    let mut g1s = soroban_sdk::Vec::<u32>::new(env);
    g1s.push_back(0);
    for i in 0..n_ic {
        g1s.push_back(head + i * l.g1);
    }
    for off in g1s.iter() {
        let p = vk.slice(off..off + l.g1);
        if all_zero(&p) {
            return Err(Error::BadKey);
        }
        let ok = match curve {
            Curve::Bn254 => {
                let b: BytesN<64> = p.try_into().map_err(|_| Error::BadKey)?;
                env.crypto().bn254().g1_is_on_curve(&Bn254G1Affine::from_bytes(b))
            }
            Curve::Bls12381 => {
                let b: BytesN<96> = p.try_into().map_err(|_| Error::BadKey)?;
                let pt = Bls12381G1Affine::from_bytes(b);
                let bls = env.crypto().bls12_381();
                bls.g1_is_on_curve(&pt) && bls.g1_is_in_subgroup(&pt)
            }
        };
        if !ok {
            return Err(Error::BadKey);
        }
    }
    for k in 0..3u32 {
        let off = l.g1 + k * l.g2;
        let p = vk.slice(off..off + l.g2);
        if all_zero(&p) {
            return Err(Error::BadKey);
        }
        // No BN254 G2 curve check host function exists; those points are checked
        // off chain by the transcript verification (docs/PROTOCOL.md §7).
        if let Curve::Bls12381 = curve {
            let b: BytesN<192> = p.try_into().map_err(|_| Error::BadKey)?;
            let pt = Bls12381G2Affine::from_bytes(b);
            let bls = env.crypto().bls12_381();
            if !(bls.g2_is_on_curve(&pt) && bls.g2_is_in_subgroup(&pt)) {
                return Err(Error::BadKey);
            }
        }
    }
    Ok(())
}
