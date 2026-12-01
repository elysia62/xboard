use crate::CoreResult;
use base64::{Engine, engine::general_purpose::STANDARD};

pub fn ss2022_key_length(cipher: &str) -> Option<usize> {
    match cipher {
        "2022-blake3-aes-128-gcm" => Some(16),
        "2022-blake3-aes-256-gcm" => Some(32),
        _ => None,
    }
}

/// Xboard Helper::uuidToBase64 truncates the UTF-8 UUID string, not its binary UUID.
pub fn ss2022_user_key(cipher: &str, uuid: &str) -> CoreResult<String> {
    let length = ss2022_key_length(cipher).ok_or("Unsupported SS2022 cipher")?;
    if uuid.len() != 36
        || !uuid.is_ascii()
        || !uuid.bytes().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
    {
        return Err("SS2022 requires a canonical ASCII UUID".into());
    }
    Ok(STANDARD.encode(&uuid.as_bytes()[..length]))
}

pub fn validate_ss2022_server_key(cipher: &str, key: &str) -> CoreResult<()> {
    let length = ss2022_key_length(cipher).ok_or("Unsupported SS2022 cipher")?;
    let decoded = STANDARD
        .decode(key)
        .map_err(|_| "SS2022 server key must be canonical standard base64")?;
    if decoded.len() != length || STANDARD.encode(decoded) != key {
        return Err("SS2022 server key has an invalid length or encoding".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keys_match_upstream_string_truncation() {
        let uuid = "550e8400-e29b-41d4-a716-446655440000";
        assert_eq!(
            ss2022_user_key("2022-blake3-aes-128-gcm", uuid).unwrap(),
            "NTUwZTg0MDAtZTI5Yi00MQ=="
        );
        assert_eq!(
            ss2022_user_key("2022-blake3-aes-256-gcm", uuid).unwrap(),
            STANDARD.encode(&uuid.as_bytes()[..32])
        );
        assert!(ss2022_user_key("2022-blake3-chacha20-poly1305", uuid).is_err());
        assert!(
            ss2022_user_key(
                "2022-blake3-aes-128-gcm",
                "550e8400e29b41d4a716446655440000"
            )
            .is_err()
        );
        assert!(
            ss2022_user_key(
                "2022-blake3-aes-128-gcm",
                "🔥50e8400-e29b-41d4-a716-446655440000"
            )
            .is_err()
        );
        assert!(
            validate_ss2022_server_key("2022-blake3-aes-128-gcm", &STANDARD.encode([0u8; 16]))
                .is_ok()
        );
        assert!(
            validate_ss2022_server_key("2022-blake3-aes-128-gcm", &STANDARD.encode([0u8; 32]))
                .is_err()
        );
        assert!(
            validate_ss2022_server_key("2022-blake3-aes-128-gcm", "AAAAAAAAAAAAAAAAAAAAAA")
                .is_err()
        );
    }
}
