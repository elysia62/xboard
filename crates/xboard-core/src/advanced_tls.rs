//! Bounded protocol configuration parsing. Entropy comes from the host; no network
//! or filesystem access occurs here, and errors never echo private key material.
use crate::CoreResult;
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use ml_kem::{DecapsulationKey768, EncapsulationKey768, KeyExport, Seed, TryKeyInit};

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
    public_key: [u8; 32],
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
        public_key,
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

const MAX_VLESS_VALUE: usize = 16_384;
const MAX_VLESS_KEYS: usize = 8;
const MAX_VLESS_PADDING: usize = 16;

struct VlessParts<'a> {
    appearance: &'a str,
    resumption: &'a str,
    keys: Vec<&'a str>,
}

fn vless_padding(value: &str, index: usize) -> CoreResult<[u32; 3]> {
    let parts: Vec<_> = value.split('-').collect();
    if parts.len() != 3 {
        return Err("VLESS padding requires probability-min-max triples".into());
    }
    let mut numbers = [0; 3];
    for (i, part) in parts.iter().enumerate() {
        let max_digits = if i == 0 { 3 } else { 5 };
        if part.is_empty() || part.len() > max_digits || !part.bytes().all(|b| b.is_ascii_digit()) {
            return Err("VLESS padding requires bounded nonnegative decimal integers".into());
        }
        numbers[i] = part.parse().map_err(|_| "Invalid VLESS padding number")?;
    }
    let [probability, min, max] = numbers;
    if probability > 100 || min > max {
        return Err("VLESS padding requires probability 0-100 and an ordered range".into());
    }
    // Xray and Mihomo require 18 bytes of encrypted length plus at least
    // 17 bytes of encrypted padding in the first fragment.
    if index == 0 && (probability != 100 || min < 35) {
        return Err("VLESS first padding must have probability 100 and minimum length 35".into());
    }
    // A panel bound; the upstream parser itself does not cap delay duration.
    if index % 2 == 1 && max > 60_000 {
        return Err("VLESS padding delay must not exceed 60000 milliseconds".into());
    }
    Ok(numbers)
}

fn vless_parts(value: &str) -> CoreResult<VlessParts<'_>> {
    if value.len() > MAX_VLESS_VALUE || !value.is_ascii() {
        return Err("VLESS Encryption requires ASCII and at most 16384 bytes".into());
    }
    let mut parts = value.split('.');
    let method = parts.next().unwrap_or_default();
    let appearance = parts.next().unwrap_or_default();
    let resumption = parts.next().unwrap_or_default();
    if method != "mlkem768x25519plus" || !["native", "xorpub", "random"].contains(&appearance) {
        return Err("VLESS Encryption requires a supported handshake and appearance".into());
    }
    let mut keys = Vec::new();
    let mut padding_count = 0;
    let mut max_padding_length = 0;
    for part in parts {
        // Upstream distinguishes padding from keys by block length. Requiring
        // all padding first also avoids Xray's positional slicing ambiguity.
        if part.len() < 20 {
            if !keys.is_empty() {
                return Err("VLESS padding must precede all authentication keys".into());
            }
            if padding_count == MAX_VLESS_PADDING {
                return Err("VLESS supports at most 16 padding length/delay blocks".into());
            }
            let [_, _, max] = vless_padding(part, padding_count)?;
            if padding_count % 2 == 0 {
                max_padding_length += max;
                if max_padding_length > 65_553 {
                    return Err("VLESS total maximum padding length must not exceed 65553".into());
                }
            }
            padding_count += 1;
        } else {
            if keys.len() == MAX_VLESS_KEYS {
                return Err("VLESS supports one to eight ordered authentication keys".into());
            }
            keys.push(part);
        }
    }
    if keys.is_empty() {
        return Err("VLESS requires one to eight ordered authentication keys".into());
    }
    Ok(VlessParts {
        appearance,
        resumption,
        keys,
    })
}

fn vless_key_bytes<const N: usize>(value: &str) -> CoreResult<[u8; N]> {
    let mut bytes = [0; N];
    // URL_SAFE_NO_PAD rejects both padding and nonzero unused bits in the last digit.
    if URL_SAFE_NO_PAD.decode_slice(value, &mut bytes) != Ok(N) {
        return Err(
            "VLESS keys must use canonical unpadded base64url of the expected length".into(),
        );
    }
    Ok(bytes)
}

fn x25519_key(value: &str) -> CoreResult<[u8; 32]> {
    let bytes = vless_key_bytes(value)?;
    if bytes.iter().all(|b| *b == 0) {
        return Err("Invalid VLESS X25519 key".into());
    }
    Ok(bytes)
}

pub fn vless_mlkem_public_key(seed: &[u8]) -> CoreResult<String> {
    let seed = Seed::try_from(seed).map_err(|_| "VLESS ML-KEM-768 requires a 64-byte seed")?;
    let key = DecapsulationKey768::from_seed(seed);
    Ok(URL_SAFE_NO_PAD.encode(key.encapsulation_key().to_bytes()))
}

fn vless_client_parts(value: &str) -> CoreResult<VlessParts<'_>> {
    let parts = vless_parts(value)?;
    if !["0rtt", "1rtt"].contains(&parts.resumption) {
        return Err("VLESS client resumption must be 0rtt or 1rtt".into());
    }
    for key in &parts.keys {
        match key.len() {
            43 => {
                x25519_key(key)?;
            }
            1579 => {
                let bytes = vless_key_bytes::<1184>(key)?;
                // RustCrypto performs the FIPS 203 section 7.2 encapsulation key check.
                EncapsulationKey768::new_from_slice(&bytes)
                    .map_err(|_| "Invalid VLESS ML-KEM-768 encapsulation key")?;
            }
            _ => {
                return Err(
                    "VLESS requires 32-byte X25519 or 1184-byte ML-KEM-768 public keys".into(),
                );
            }
        }
    }
    Ok(parts)
}

pub fn validate_vless_encryption(value: &str) -> CoreResult<()> {
    if value == "none" {
        return Ok(());
    }
    vless_client_parts(value).map(|_| ())
}

pub fn validate_vless_keypair(encryption: &str, decryption: &str) -> CoreResult<()> {
    let client = vless_client_parts(encryption)?;
    let server = vless_parts(decryption)?;
    if client.appearance != server.appearance {
        return Err("VLESS client/server appearances must match".into());
    }
    let lifetime = server
        .resumption
        .strip_suffix('s')
        .ok_or("VLESS server ticket lifetime requires an s suffix")?;
    let values: Vec<_> = lifetime.split('-').collect();
    if values.is_empty() || values.len() > 2 {
        return Err("Invalid VLESS server ticket lifetime".into());
    }
    let mut seconds = Vec::new();
    for value in values {
        if value.is_empty() || value.len() > 5 || !value.bytes().all(|b| b.is_ascii_digit()) {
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
    if client.keys.len() != server.keys.len() {
        return Err("VLESS encryption/decryption key counts do not match".into());
    }
    for (public, private) in client.keys.into_iter().zip(server.keys) {
        let expected = match (public.len(), private.len()) {
            (43, 43) => URL_SAFE_NO_PAD.encode(x25519_dalek::x25519(
                x25519_key(private)?,
                x25519_dalek::X25519_BASEPOINT_BYTES,
            )),
            (1579, 86) => vless_mlkem_public_key(&vless_key_bytes::<64>(private)?)?,
            _ => return Err("VLESS encryption/decryption key types must match in order".into()),
        };
        if expected != public {
            return Err("VLESS encryption/decryption keys must match in order".into());
        }
    }
    Ok(())
}

fn append_vector(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend_from_slice(&(bytes.len() as u16).to_be_bytes());
    out.extend_from_slice(bytes);
}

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

#[cfg(test)]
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
        let invalid_coefficients = format!(
            "mlkem768x25519plus.native.0rtt.{}",
            URL_SAFE_NO_PAD.encode([255; 1184])
        );
        assert!(validate_vless_encryption(&invalid_coefficients).is_err());
    }

    fn vless_test_chain(count: usize) -> (Vec<String>, Vec<String>) {
        let private: Vec<_> = (1..=count).map(|i| [i as u8; 32]).collect();
        let public = private
            .iter()
            .map(|key| {
                URL_SAFE_NO_PAD.encode(x25519_dalek::x25519(
                    *key,
                    x25519_dalek::X25519_BASEPOINT_BYTES,
                ))
            })
            .collect();
        let private = private
            .iter()
            .map(|key| URL_SAFE_NO_PAD.encode(key))
            .collect();
        (public, private)
    }

    #[test]
    fn vless_mlkem_derivation_matches_go_and_checks_seed_size() {
        use sha2::{Digest, Sha256};
        let seed = std::array::from_fn::<_, 64, _>(|i| i as u8);
        let public = vless_mlkem_public_key(&seed).unwrap();
        // Go crypto/mlkem.NewDecapsulationKey768(seed).EncapsulationKey().Bytes()
        let bytes = URL_SAFE_NO_PAD.decode(&public).unwrap();
        assert_eq!(bytes.len(), 1184);
        assert_eq!(
            hex::encode(Sha256::digest(bytes)),
            "0b7934c83125c788995e2ba6bd761e33046b3e40571be53e023309a29f398cc9"
        );
        let (x_public, x_private) = vless_test_chain(2);
        let encryption = format!(
            "mlkem768x25519plus.native.0rtt.{}.{}.{}",
            x_public[0], public, x_public[1]
        );
        let private = URL_SAFE_NO_PAD.encode(seed);
        let decryption = format!(
            "mlkem768x25519plus.native.600s.{}.{}.{}",
            x_private[0], private, x_private[1]
        );
        validate_vless_keypair(&encryption, &decryption).unwrap();
        let wrong_order = format!(
            "mlkem768x25519plus.native.600s.{private}.{}.{}",
            x_private[0], x_private[1]
        );
        let error = validate_vless_keypair(&encryption, &wrong_order).unwrap_err();
        assert!(!error.contains(&private));
        for length in [0, 32, 63, 65, 1184] {
            assert!(vless_mlkem_public_key(&vec![0; length]).is_err());
        }
    }

    #[test]
    fn vless_ordered_x25519_chains_accept_independent_padding() {
        for count in [1, 2, 8] {
            let (public, private) = vless_test_chain(count);
            for appearance in ["native", "xorpub", "random"] {
                for rtt in ["0rtt", "1rtt"] {
                    let client = format!(
                        "mlkem768x25519plus.{appearance}.{rtt}.100-35-35.75-0-111.50-0-3333.{}",
                        public.join(".")
                    );
                    for padding in ["", "100-111-1111.", "100-35-35.100-0-0."] {
                        let server = format!(
                            "mlkem768x25519plus.{appearance}.300-600s.{padding}{}",
                            private.join(".")
                        );
                        validate_vless_keypair(&client, &server).unwrap();
                    }
                }
            }
        }
    }

    #[test]
    fn vless_chain_mismatch_and_invalid_order_do_not_leak_keys() {
        let (public, private) = vless_test_chain(2);
        let client = format!("mlkem768x25519plus.native.0rtt.{}", public.join("."));
        for server in [
            format!("mlkem768x25519plus.native.600s.{}", private[0]),
            format!(
                "mlkem768x25519plus.native.600s.{}.{}",
                private[1], private[0]
            ),
            format!("mlkem768x25519plus.random.600s.{}", private.join(".")),
            format!(
                "mlkem768x25519plus.native.600s.{}.100-35-35.{}",
                private[0], private[1]
            ),
            format!(
                "mlkem768x25519plus.native.600s.100-34-35.{}",
                private.join(".")
            ),
        ] {
            let error = validate_vless_keypair(&client, &server).unwrap_err();
            for secret in &private {
                assert!(!error.contains(secret));
            }
            assert!(!error.contains(&server));
        }
    }

    #[test]
    fn vless_padding_limits_match_wire_lengths_and_panel_delay_budget() {
        let (public, private) = vless_test_chain(1);
        for padding in [
            "100-35-35",
            "100-35-65553",
            "100-35-35.100-60000-60000",
            "100-35-35.0-0-0.0-0-65518",
        ] {
            let client = format!("mlkem768x25519plus.native.0rtt.{padding}.{}", public[0]);
            let server = format!("mlkem768x25519plus.native.600s.{padding}.{}", private[0]);
            validate_vless_keypair(&client, &server).unwrap();
        }
        for padding in [
            "100-34-35",
            "99-35-35",
            "101-35-35",
            "100-36-35",
            "100-35-65554",
            "100-35-35.100-0-60001",
            "100-35-35.100-0-0.100-0-65519",
            "100-35-35.100-0-0.101-0-0",
            "100-35-35.100-0-0.100-2-1",
            "100-35-35-0",
            "100-35",
            "100-35-",
            "100--35",
            "100-+35-35",
            "100-35-35.100-0-1.1--1-0",
            "100-35-35.100-0-1.",
            "100-35-100000",
            "1000-35-35",
            "100-000035-35",
            "100-35-35\n",
            "100-３５-35",
        ] {
            let client = format!("mlkem768x25519plus.native.0rtt.{padding}.{}", public[0]);
            assert!(validate_vless_encryption(&client).is_err(), "{padding}");
        }
    }

    #[test]
    fn vless_parser_rejects_missing_excessive_and_interleaved_fields() {
        let (public, _) = vless_test_chain(9);
        let padding: Vec<_> = std::iter::once("100-35-35")
            .chain(std::iter::repeat_n("0-0-0", 15))
            .collect();
        validate_vless_encryption(&format!(
            "mlkem768x25519plus.native.0rtt.{}.{}",
            padding.join("."),
            public[..8].join(".")
        ))
        .unwrap();
        for value in [
            "mlkem768x25519plus.native.0rtt".to_owned(),
            "mlkem768x25519plus.native.0rtt.100-35-35".to_owned(),
            format!("mlkem768x25519plus.native.0rtt.{}", public.join(".")),
            format!(
                "mlkem768x25519plus.native.0rtt.{}.0-0-0.{}",
                padding.join("."),
                public[0]
            ),
            format!("mlkem768x25519plus.native.0rtt.{}.100-35-35", public[0]),
            format!(
                "mlkem768x25519plus.native.0rtt.{}.100-35-35.{}",
                public[0], public[1]
            ),
            format!("mlkem768x25519plus.native.0rtt.{}=", public[0]),
            format!(
                "mlkem768x25519plus.native.0rtt.{}",
                "A".repeat(MAX_VLESS_VALUE)
            ),
        ] {
            assert!(validate_vless_encryption(&value).is_err());
        }
    }
}
