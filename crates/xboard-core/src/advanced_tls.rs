//! Bounded protocol configuration parsing. Entropy comes from the host; no network
//! or filesystem access occurs here, and errors never echo private key material.
use crate::CoreResult;
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};

const MAX_PEM: usize = 16_384;
const MAX_CONFIGS: usize = 8;

pub fn domain_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 253
        && value.is_ascii()
        && value.contains('.')
        && !value.bytes().all(|b| b.is_ascii_digit() || b == b'.')
        && value.parse::<std::net::IpAddr>().is_err()
        && value.split('.').all(|part| {
            !part.is_empty()
                && part.len() <= 63
                && !part.starts_with('-')
                && !part.ends_with('-')
                && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

fn decode_pem_or_base64(value: &str, label: &str, require_pem: bool) -> CoreResult<Vec<u8>> {
    if value.len() > MAX_PEM || value.is_empty() {
        return Err("ECH value must be nonempty and at most 16 KiB".into());
    }
    let value = value.trim();
    let body = if value.starts_with("-----BEGIN") {
        value
            .strip_prefix(&format!("-----BEGIN {label}-----"))
            .and_then(|v| v.strip_suffix(&format!("-----END {label}-----")))
            .ok_or("Invalid ECH PEM label or trailing data")?
    } else if require_pem {
        return Err("ECH private keys require ECH KEYS PEM".into());
    } else {
        value
    };
    if body
        .bytes()
        .any(|b| b.is_ascii_control() && !b.is_ascii_whitespace())
    {
        return Err("Invalid ECH encoding".into());
    }
    let compact: String = body.chars().filter(|c| !c.is_ascii_whitespace()).collect();
    let bytes = STANDARD
        .decode(&compact)
        .map_err(|_| "Invalid ECH base64")?;
    if bytes.is_empty() || STANDARD.encode(&bytes) != compact {
        return Err("ECH base64 must use canonical standard encoding".into());
    }
    Ok(bytes)
}

fn pem(label: &str, bytes: &[u8]) -> String {
    let data = STANDARD.encode(bytes);
    let mut out = format!("-----BEGIN {label}-----\n");
    for line in data.as_bytes().chunks(64) {
        out.push_str(std::str::from_utf8(line).expect("base64 is ASCII"));
        out.push('\n');
    }
    out.push_str(&format!("-----END {label}-----"));
    out
}

struct Reader<'a> {
    bytes: &'a [u8],
    offset: usize,
}
impl<'a> Reader<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, offset: 0 }
    }
    fn take(&mut self, len: usize) -> CoreResult<&'a [u8]> {
        let end = self.offset.checked_add(len).ok_or("Invalid ECH length")?;
        let value = self
            .bytes
            .get(self.offset..end)
            .ok_or("Truncated ECH value")?;
        self.offset = end;
        Ok(value)
    }
    fn u8(&mut self) -> CoreResult<u8> {
        Ok(self.take(1)?[0])
    }
    fn u16(&mut self) -> CoreResult<u16> {
        let v = self.take(2)?;
        Ok(u16::from_be_bytes([v[0], v[1]]))
    }
    fn vector(&mut self) -> CoreResult<&'a [u8]> {
        let len = usize::from(self.u16()?);
        self.take(len)
    }
    fn done(&self) -> bool {
        self.offset == self.bytes.len()
    }
}

#[derive(Debug)]
struct Config {
    id: u8,
    #[cfg(feature = "server")]
    public_key: [u8; 32],
    #[cfg(feature = "server")]
    bytes: Vec<u8>,
}

fn config(bytes: &[u8]) -> CoreResult<Config> {
    let mut outer = Reader::new(bytes);
    if outer.u16()? != 0xfe0d {
        return Err("Only ECH version fe0d is supported".into());
    }
    let mut r = Reader::new(outer.vector()?);
    if !outer.done() {
        return Err("Trailing ECH config bytes".into());
    }
    let id = r.u8()?;
    if r.u16()? != 0x0020 {
        return Err("Only X25519 ECH KEM is supported".into());
    }
    let public_key: [u8; 32] = r
        .vector()?
        .try_into()
        .map_err(|_| "ECH X25519 key must be 32 bytes")?;
    if public_key.iter().all(|b| *b == 0) {
        return Err("Invalid ECH X25519 public key".into());
    }
    let suites = r.vector()?;
    if suites.is_empty() || suites.len() > 12 || suites.len() % 4 != 0 {
        return Err("ECH requires one to three supported HPKE cipher suites".into());
    }
    let mut seen = Vec::new();
    for suite in suites.as_chunks::<4>().0 {
        let kdf = u16::from_be_bytes([suite[0], suite[1]]);
        let aead = u16::from_be_bytes([suite[2], suite[3]]);
        if kdf != 1 || !(1..=3).contains(&aead) || seen.contains(&aead) {
            return Err("Unsupported or duplicate ECH cipher suite".into());
        }
        seen.push(aead);
    }
    let _max_name_length = r.u8()?;
    let len = usize::from(r.u8()?);
    let name = std::str::from_utf8(r.take(len)?).map_err(|_| "Invalid ECH public name")?;
    if !domain_name(name) {
        return Err("ECH public name must be an ASCII DNS name".into());
    }
    if !r.vector()?.is_empty() {
        return Err("ECH config extensions are not supported".into());
    }
    if !r.done() {
        return Err("Trailing ECH config contents".into());
    }
    Ok(Config {
        id,
        #[cfg(feature = "server")]
        public_key,
        #[cfg(feature = "server")]
        bytes: bytes.to_vec(),
    })
}

fn configs(bytes: &[u8]) -> CoreResult<Vec<Config>> {
    let mut outer = Reader::new(bytes);
    let mut r = Reader::new(outer.vector()?);
    if !outer.done() {
        return Err("Trailing ECH config list bytes".into());
    }
    let mut result: Vec<Config> = Vec::new();
    while !r.done() {
        if result.len() == MAX_CONFIGS {
            return Err("At most eight ECH configs are supported".into());
        }
        let start = r.offset;
        r.take(2)?;
        r.vector()?;
        let current = config(&r.bytes[start..r.offset])?;
        if result.iter().any(|c| c.id == current.id) {
            return Err("ECH config IDs must be unique".into());
        }
        result.push(current);
    }
    if result.is_empty() {
        return Err("ECH config list cannot be empty".into());
    }
    Ok(result)
}

pub fn normalize_ech_config(value: &str) -> CoreResult<String> {
    let bytes = decode_pem_or_base64(value, "ECH CONFIGS", false)?;
    configs(&bytes)?;
    Ok(pem("ECH CONFIGS", &bytes))
}

pub fn ech_config_base64(value: &str) -> CoreResult<String> {
    let bytes = decode_pem_or_base64(value, "ECH CONFIGS", false)?;
    configs(&bytes)?;
    Ok(STANDARD.encode(bytes))
}

fn vless_parts(value: &str) -> CoreResult<Vec<&str>> {
    if value.len() > 256 {
        return Err("VLESS Encryption value exceeds 256 bytes".into());
    }
    let parts: Vec<_> = value.split('.').collect();
    if parts.len() != 4
        || parts[0] != "mlkem768x25519plus"
        || !["native", "xorpub", "random"].contains(&parts[1])
    {
        return Err("VLESS Encryption requires a supported appearance and one X25519 authentication key; custom padding and multiple keys are unsupported".into());
    }
    Ok(parts)
}

fn x25519_key(value: &str) -> CoreResult<[u8; 32]> {
    let bytes = URL_SAFE_NO_PAD
        .decode(value)
        .map_err(|_| "Invalid VLESS X25519 key encoding")?;
    if URL_SAFE_NO_PAD.encode(&bytes) != value {
        return Err("VLESS keys must be canonical base64url without padding".into());
    }
    let bytes: [u8; 32] = bytes
        .try_into()
        .map_err(|_| "VLESS authentication requires a 32-byte X25519 key")?;
    if bytes.iter().all(|b| *b == 0) {
        return Err("Invalid VLESS X25519 key".into());
    }
    Ok(bytes)
}

pub fn validate_vless_encryption(value: &str) -> CoreResult<()> {
    if value == "none" {
        return Ok(());
    }
    let parts = vless_parts(value)?;
    if !["0rtt", "1rtt"].contains(&parts[2]) {
        return Err("VLESS client resumption must be 0rtt or 1rtt".into());
    }
    x25519_key(parts[3])?;
    Ok(())
}

#[cfg(feature = "server")]
pub fn validate_vless_keypair(encryption: &str, decryption: &str) -> CoreResult<()> {
    validate_vless_encryption(encryption)?;
    let client = vless_parts(encryption)?;
    let server = vless_parts(decryption)?;
    if client[1] != server[1] {
        return Err("VLESS client/server appearances must match".into());
    }
    let lifetime = server[2]
        .strip_suffix('s')
        .ok_or("VLESS server ticket lifetime requires an s suffix")?;
    let values: Vec<_> = lifetime.split('-').collect();
    if values.is_empty() || values.len() > 2 {
        return Err("Invalid VLESS server ticket lifetime".into());
    }
    let mut seconds = Vec::new();
    for value in values {
        if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
            return Err("Invalid VLESS server ticket lifetime".into());
        }
        let number = value
            .parse::<u32>()
            .map_err(|_| "Invalid VLESS server ticket lifetime")?;
        if number > 86400 {
            return Err("VLESS server ticket lifetime must not exceed 86400 seconds".into());
        }
        seconds.push(number);
    }
    if seconds.len() == 2 && seconds[0] > seconds[1] {
        return Err("VLESS server ticket range must be ordered".into());
    }
    let private = x25519_key(server[3])?;
    let expected = x25519_dalek::x25519(private, x25519_dalek::X25519_BASEPOINT_BYTES);
    if expected != x25519_key(client[3])? {
        return Err("VLESS encryption/decryption key pair does not match".into());
    }
    Ok(())
}

#[cfg(feature = "server")]
fn append_vector(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend_from_slice(&(bytes.len() as u16).to_be_bytes());
    out.extend_from_slice(bytes);
}

#[cfg(feature = "server")]
pub fn generate_ech_keypair(
    public_name: &str,
    seed: &[u8],
    config_id: u8,
) -> CoreResult<serde_json::Value> {
    if !domain_name(public_name) {
        return Err("ECH public name must be an ASCII DNS name".into());
    }
    let private: [u8; 32] = seed
        .try_into()
        .map_err(|_| "ECH seed must be exactly 32 random bytes")?;
    if private.iter().all(|b| *b == 0) {
        return Err("ECH seed cannot be all zero".into());
    }
    let public = x25519_dalek::x25519(private, x25519_dalek::X25519_BASEPOINT_BYTES);
    let mut contents = vec![config_id, 0, 0x20];
    append_vector(&mut contents, &public);
    append_vector(&mut contents, &[0, 1, 0, 1, 0, 1, 0, 3]);
    contents.extend_from_slice(&[0, public_name.len() as u8]);
    contents.extend_from_slice(public_name.as_bytes());
    contents.extend_from_slice(&[0, 0]);
    let mut config = vec![0xfe, 0x0d];
    append_vector(&mut config, &contents);
    let mut list = Vec::new();
    append_vector(&mut list, &config);
    let mut key = Vec::new();
    append_vector(&mut key, &private);
    append_vector(&mut key, &config);
    Ok(serde_json::json!({"config":pem("ECH CONFIGS", &list), "key":pem("ECH KEYS", &key)}))
}

#[cfg(feature = "server")]
pub fn validate_ech_keypair(public_config: &str, private_key: &str) -> CoreResult<()> {
    let bytes = decode_pem_or_base64(private_key, "ECH KEYS", true)?;
    let mut r = Reader::new(&bytes);
    let mut all: Vec<Config> = Vec::new();
    while !r.done() {
        if all.len() == MAX_CONFIGS {
            return Err("At most eight ECH keys are supported".into());
        }
        let private: [u8; 32] = r
            .vector()?
            .try_into()
            .map_err(|_| "ECH private key must be 32 bytes")?;
        if private.iter().all(|b| *b == 0) {
            return Err("Invalid ECH private key".into());
        }
        let current = config(r.vector()?)?;
        if current.public_key != x25519_dalek::x25519(private, x25519_dalek::X25519_BASEPOINT_BYTES)
        {
            return Err("ECH private/public key pair does not match".into());
        }
        if all.iter().any(|c| c.id == current.id) {
            return Err("ECH key config IDs must be unique".into());
        }
        all.push(current);
    }
    if all.is_empty() {
        return Err("ECH key list cannot be empty".into());
    }
    if !public_config.is_empty() {
        let public = configs(&decode_pem_or_base64(public_config, "ECH CONFIGS", false)?)?;
        if public.len() != all.len()
            || public
                .iter()
                .any(|p| !all.iter().any(|k| k.bytes == p.bytes))
        {
            return Err("ECH public configs do not match private key configs".into());
        }
    }
    Ok(())
}

#[cfg(all(test, feature = "server"))]
mod tests {
    use super::*;

    #[test]
    fn ech_generated_configs_and_keys_roundtrip_and_reject_mismatches() {
        let pair = generate_ech_keypair("public.example.test", &[7; 32], 19).unwrap();
        let public = pair["config"].as_str().unwrap();
        let key = pair["key"].as_str().unwrap();
        validate_ech_keypair(public, key).unwrap();
        validate_ech_keypair("", key).unwrap();
        assert_eq!(
            normalize_ech_config(&ech_config_base64(public).unwrap()).unwrap(),
            public
        );
        let other = generate_ech_keypair("public.example.test", &[8; 32], 19).unwrap();
        assert!(validate_ech_keypair(public, other["key"].as_str().unwrap()).is_err());
        assert!(validate_ech_keypair(public, &(key.to_owned() + "trailing")).is_err());
        assert!(generate_ech_keypair("127.0.0.1", &[7; 32], 1).is_err());
        assert!(generate_ech_keypair("localhost", &[7; 32], 1).is_err());
        assert!(generate_ech_keypair("999.999.999.999", &[7; 32], 1).is_err());
        assert!(generate_ech_keypair("bad..name", &[7; 32], 1).is_err());
        assert!(generate_ech_keypair("public.example.test", &[0; 32], 1).is_err());
        assert!(generate_ech_keypair("public.example.test", &[7; 31], 1).is_err());
        let mut bytes = decode_pem_or_base64(key, "ECH KEYS", true).unwrap();
        bytes[3] ^= 0x80;
        assert!(validate_ech_keypair(public, &pem("ECH KEYS", &bytes)).is_err());
    }

    #[test]
    fn ech_lengths_extensions_duplicates_and_rotation_are_checked() {
        let a = generate_ech_keypair("public.example.test", &[7; 32], 1).unwrap();
        let b = generate_ech_keypair("public.example.test", &[8; 32], 2).unwrap();
        let bytes =
            decode_pem_or_base64(a["config"].as_str().unwrap(), "ECH CONFIGS", false).unwrap();
        for end in 0..bytes.len() {
            assert!(
                normalize_ech_config(&STANDARD.encode(&bytes[..end])).is_err(),
                "truncation {end}"
            );
        }
        for (offset, value) in [(2, 0), (7, 1), (9, 1), (43, 1)] {
            let mut broken = bytes.clone();
            broken[offset] = value;
            assert!(
                normalize_ech_config(&STANDARD.encode(broken)).is_err(),
                "offset {offset}"
            );
        }
        let mut extended = bytes.clone();
        let len = extended.len();
        extended[len - 1] = 1;
        extended.push(0);
        extended[0..2].copy_from_slice(&((len - 1) as u16).to_be_bytes());
        extended[4..6].copy_from_slice(&((len - 5) as u16).to_be_bytes());
        assert!(normalize_ech_config(&STANDARD.encode(extended)).is_err());
        let mut config_list = Vec::new();
        let mut keys = Vec::new();
        for pair in [&a, &b] {
            let c = decode_pem_or_base64(pair["config"].as_str().unwrap(), "ECH CONFIGS", false)
                .unwrap();
            config_list.extend_from_slice(&c[2..]);
            keys.extend_from_slice(
                &decode_pem_or_base64(pair["key"].as_str().unwrap(), "ECH KEYS", true).unwrap(),
            );
        }
        let mut all = Vec::new();
        append_vector(&mut all, &config_list);
        validate_ech_keypair(&pem("ECH CONFIGS", &all), &pem("ECH KEYS", &keys)).unwrap();
        assert!(
            validate_ech_keypair(a["config"].as_str().unwrap(), &pem("ECH KEYS", &keys)).is_err()
        );
        let mut duplicate = Vec::new();
        append_vector(&mut duplicate, &[&bytes[2..], &bytes[2..]].concat());
        assert!(normalize_ech_config(&STANDARD.encode(duplicate)).is_err());
        assert!(normalize_ech_config(&"A".repeat(MAX_PEM + 1)).is_err());
        assert!(
            normalize_ech_config("-----BEGIN PRIVATE KEY-----\nYQ==\n-----END PRIVATE KEY-----")
                .is_err()
        );
    }

    #[test]
    fn vless_single_x25519_contract_verifies_pair_and_bounds() {
        let private = [7; 32];
        let public = x25519_dalek::x25519(private, x25519_dalek::X25519_BASEPOINT_BYTES);
        for appearance in ["native", "xorpub", "random"] {
            for rtt in ["0rtt", "1rtt"] {
                let client = format!(
                    "mlkem768x25519plus.{appearance}.{rtt}.{}",
                    URL_SAFE_NO_PAD.encode(public)
                );
                for lifetime in ["0s", "600s", "300-600s", "86400s"] {
                    let server = format!(
                        "mlkem768x25519plus.{appearance}.{lifetime}.{}",
                        URL_SAFE_NO_PAD.encode(private)
                    );
                    validate_vless_keypair(&client, &server).unwrap();
                }
                for lifetime in ["-1s", "86401s", "600-300s", "1-2-3s", "600", "NaNs"] {
                    let server = format!(
                        "mlkem768x25519plus.{appearance}.{lifetime}.{}",
                        URL_SAFE_NO_PAD.encode(private)
                    );
                    assert!(validate_vless_keypair(&client, &server).is_err());
                }
                let other = format!(
                    "mlkem768x25519plus.{appearance}.600s.{}",
                    URL_SAFE_NO_PAD.encode([8; 32])
                );
                assert!(validate_vless_keypair(&client, &other).is_err());
            }
        }
        for malformed in [
            "",
            "auto",
            "mlkem768x25519plus.native.2rtt.x",
            "mlkem768x25519plus.native.0rtt.100-1-100.key",
            "mlkem768x25519plus.native.0rtt.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        ] {
            assert!(validate_vless_encryption(malformed).is_err());
        }
        assert!(validate_vless_encryption("none").is_ok());
        let unsupported = format!(
            "mlkem768x25519plus.native.0rtt.{}",
            URL_SAFE_NO_PAD.encode([7; 1184])
        );
        assert!(validate_vless_encryption(&unsupported).is_err());
    }
}
