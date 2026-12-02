use crate::CoreResult;
use argon2::{
    Algorithm, Argon2, Params, PasswordHash, PasswordHasher, PasswordVerifier, Version,
    password_hash::SaltString,
};
use base64::Engine;
use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;

/// Salt comes from host Web Crypto, never from a deterministic WASM RNG.
pub fn hash_password(password: &str, salt: &[u8]) -> CoreResult<String> {
    if password.len() < 12 {
        return Err("Password must contain at least 12 bytes".into());
    }
    hash_initial_password(password, salt)
}

/// Administrators can initialize accounts with their email as the password.
pub fn hash_initial_password(password: &str, salt: &[u8]) -> CoreResult<String> {
    if password.is_empty() || password.len() > 128 || salt.len() != 16 {
        return Err("Invalid password or salt length".into());
    }
    let params = Params::new(19_456, 2, 1, Some(32)).map_err(|e| e.to_string())?;
    let salt = SaltString::encode_b64(salt).map_err(|e| e.to_string())?;
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password(password.as_bytes(), &salt)
        .map(|v| v.to_string())
        .map_err(|e| e.to_string())
}

pub fn verify_password(password: &str, hash: &str) -> bool {
    if password.is_empty() || password.len() > 128 {
        return false;
    }
    if hash.starts_with("$2") {
        return verify_legacy_bcrypt(password, hash);
    }
    PasswordHash::new(hash).is_ok_and(|hash| {
        if !hash.salt.is_some_and(|s| {
            let mut buffer = [0u8; 64];
            s.decode_b64(&mut buffer)
                .is_ok_and(|b| (8..=64).contains(&b.len()))
        }) || hash.algorithm.as_str() != "argon2id"
            || hash.version != Some(19)
            || !hash
                .params
                .get_decimal("m")
                .is_some_and(|n| (19_456..=65_536).contains(&n))
            || !hash
                .params
                .get_decimal("t")
                .is_some_and(|n| (2..=4).contains(&n))
            || !hash
                .params
                .get_decimal("p")
                .is_some_and(|n| (1..=4).contains(&n))
            || !hash.hash.is_some_and(|h| h.len() == 32)
        {
            return false;
        }
        Argon2::default()
            .verify_password(password.as_bytes(), &hash)
            .is_ok()
    })
}

// Use the no-alloc bcrypt primitive; salt/randomness stay in the host and no WASI RNG is linked.
fn verify_legacy_bcrypt(password: &str, hash: &str) -> bool {
    if hash.len() != 60
        || !hash.is_ascii()
        || password.len() > 72
        || password.contains('\0')
        || !["$2a$", "$2b$", "$2y$"].iter().any(|p| hash.starts_with(p))
        || &hash[6..7] != "$"
    {
        return false;
    }
    let Ok(cost) = hash[4..6].parse::<u32>() else {
        return false;
    };
    if !(4..=14).contains(&cost) {
        return false;
    }
    let codec = base64::engine::GeneralPurpose::new(
        &base64::alphabet::BCRYPT,
        base64::engine::general_purpose::NO_PAD,
    );
    let (Ok(salt), Ok(expected)) = (codec.decode(&hash[7..29]), codec.decode(&hash[29..])) else {
        return false;
    };
    let Ok(salt): Result<[u8; 16], _> = salt.try_into() else {
        return false;
    };
    if expected.len() != 23 {
        return false;
    }
    let mut input = password.as_bytes().to_vec();
    input.push(0);
    input.truncate(72);
    let actual = bcrypt::bcrypt(cost, salt, &input);
    actual[..23]
        .iter()
        .zip(expected)
        .fold(0u8, |diff, (a, b)| diff | (a ^ b))
        == 0
}

pub fn verify_hmac(secret: &str, payload: &str, signature: &str) -> bool {
    let Ok(bytes) = hex::decode(signature) else {
        return false;
    };
    let Ok(mut mac) = Hmac::<Sha256>::new_from_slice(secret.as_bytes()) else {
        return false;
    };
    mac.update(payload.as_bytes());
    mac.verify_slice(&bytes).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn password_roundtrip() {
        let hash = hash_password("correct horse battery", &[7; 16]).unwrap();
        assert!(hash.starts_with("$argon2id$v=19$m=19456,t=2,p=1$"));
        assert!(verify_password("correct horse battery", &hash));
        assert!(!verify_password("wrong password", &hash));
    }
    #[test]
    fn legacy_bcrypt_and_resource_limits() {
        let codec = base64::engine::GeneralPurpose::new(
            &base64::alphabet::BCRYPT,
            base64::engine::general_purpose::NO_PAD,
        );
        let salt = [3; 16];
        let digest = bcrypt::bcrypt(4, salt, b"legacy123\0");
        let hash = format!(
            "$2y$04${}{}",
            codec.encode(salt),
            codec.encode(&digest[..23])
        );
        assert!(verify_password("legacy123", &hash));
        assert!(!verify_password("wrong", &hash));
        assert!(!verify_password("legacy123", &hash.replace("$04$", "$31$")));
        let hash = hash_password("correct horse battery", &[7; 16]).unwrap();
        assert!(!verify_password(
            "correct horse battery",
            &hash.replace("m=19456", "m=1048576")
        ));
    }
    #[test]
    fn rfc4231_signature() {
        assert!(verify_hmac(
            "Jefe",
            "what do ya want for nothing?",
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        ));
        assert!(!verify_hmac(
            "Jefe",
            "tampered",
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        ));
    }
}
