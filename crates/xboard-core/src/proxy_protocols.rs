//! Strict Mieru 3.39 TrafficPattern wire validation. We preserve original bytes;
//! unknown fields are rejected so future options cannot silently disappear.
use crate::{CoreResult, model::*};
use base64::{Engine, engine::general_purpose::STANDARD};

const INVALID: &str = "Invalid Mieru traffic pattern";

fn varint(bytes: &[u8], pos: &mut usize) -> CoreResult<u64> {
    let mut result = 0u64;
    for i in 0..10 {
        let byte = *bytes.get(*pos).ok_or(INVALID)?;
        *pos += 1;
        if i == 9 && byte > 1 {
            return Err(INVALID.into());
        }
        result |= u64::from(byte & 0x7f) << (i * 7);
        if byte & 0x80 == 0 {
            if i > 0 && byte == 0 {
                return Err(INVALID.into());
            }
            return Ok(result);
        }
    }
    Err(INVALID.into())
}

fn message(bytes: &[u8], kind: u8) -> CoreResult<()> {
    let (mut pos, mut seen, mut strings) = (0, 0u8, 0);
    let (mut min, mut max) = (None, None);
    while pos < bytes.len() {
        let tag = varint(bytes, &mut pos)?;
        let field = tag >> 3;
        let wire = tag & 7;
        let last = match kind {
            0 => 6,
            3 => 5,
            _ => 2,
        };
        if field == 0 || field > last {
            return Err(INVALID.into());
        }
        let repeated = kind == 3 && field == 5;
        if !repeated && seen & (1 << field) != 0 {
            return Err(INVALID.into());
        }
        seen |= 1 << field;
        let nested = kind == 0 && field >= 3;
        if wire != if nested || repeated { 2 } else { 0 } {
            return Err(INVALID.into());
        }
        if wire == 2 {
            let len = usize::try_from(varint(bytes, &mut pos)?).map_err(|_| INVALID)?;
            let end = pos
                .checked_add(len)
                .filter(|&v| v <= bytes.len())
                .ok_or(INVALID)?;
            let value = &bytes[pos..end];
            if nested {
                message(value, (field - 1) as u8)?;
            } else {
                strings += 1;
                if strings > 64
                    || value.len() > 24
                    || !value.len().is_multiple_of(2)
                    || !value.iter().all(u8::is_ascii_hexdigit)
                {
                    return Err(INVALID.into());
                }
            }
            pos = end;
        } else {
            let value = varint(bytes, &mut pos)?;
            let allowed = match (kind, field) {
                (0, 1) => value <= i32::MAX as u64 || value >= (i32::MIN as i64 as u64),
                (0, 2) | (2, 1) | (3, 2) => value <= 1,
                (2, 2) => value <= 100,
                (3, 1) => value <= 3,
                (3, 3 | 4) => value <= 12,
                (4, _) => value <= 255,
                (5, 1) => value <= 4,
                (5, 2) => value <= 15 || (value <= 240 && value % 16 == 0),
                _ => false,
            };
            if !allowed {
                return Err(INVALID.into());
            }
            if kind == 3 && field == 3 {
                min = Some(value);
            }
            if kind == 3 && field == 4 {
                max = Some(value);
            }
        }
    }
    if matches!((min,max), (Some(min),Some(max)) if min > max) {
        return Err(INVALID.into());
    }
    Ok(())
}

pub fn validate_traffic_pattern(value: &str) -> CoreResult<()> {
    if value.len() > 4096 {
        return Err(INVALID.into());
    }
    let bytes = STANDARD.decode(value).map_err(|_| INVALID)?;
    if STANDARD.encode(&bytes) != value {
        return Err(INVALID.into());
    }
    message(&bytes, 0)
}

pub fn validate(n: &Node) -> CoreResult<()> {
    if !["TCP", "UDP"].contains(&n.mieru.transport.as_str()) {
        return Err("Mieru transport must be TCP or UDP".into());
    }
    validate_traffic_pattern(&n.mieru.traffic_pattern)?;
    if n.protocol != Protocol::Mieru && n.mieru != MieruSettings::default() {
        return Err("Mieru settings require Mieru".into());
    }
    if !matches!(
        n.protocol,
        Protocol::Socks | Protocol::Http | Protocol::Mieru
    ) {
        return Ok(());
    }
    let t = &n.transport;
    if t.kind != "tcp"
        || t.path != "/"
        || !t.host.is_empty()
        || !t.service_name.is_empty()
        || t.max_early_data != 0
        || !t.early_data_header_name.is_empty()
        || t.mode != "auto"
        || t.extra != serde_json::json!({})
    {
        return Err("SOCKS/HTTP/Mieru require the native transport defaults".into());
    }
    if !n.tls.alpn.is_empty()
        || !n.tls.fingerprint.is_empty()
        || !n.tls.reality_public_key.is_empty()
        || !n.tls.reality_short_id.is_empty()
        || n.tls.ech != Ech::default()
    {
        return Err("Unsupported SOCKS/HTTP/Mieru TLS options".into());
    }
    if n.protocol == Protocol::Mieru && n.tls.enabled {
        return Err("Mieru uses its own encryption, not TLS".into());
    }
    if !n.tls.enabled && (!n.tls.server_name.is_empty() || n.tls.insecure) {
        return Err("Disabled TLS must not retain SOCKS/HTTP/Mieru settings".into());
    }
    if !n.tls.server_name.is_empty() && !crate::advanced_tls::domain_name(&n.tls.server_name) {
        return Err("SOCKS/HTTP TLS server name must be an ASCII DNS name".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn render(
        protocol: &str,
        format: &str,
        tls: Value,
        mieru: Value,
    ) -> crate::model::SubscriptionOutput {
        crate::subscription::render(serde_json::from_value(json!({"format":format,"credential":"550e8400-e29b-41d4-a716-446655440000","nodes":[{
            "id":1,"name":"Proxy","protocol":protocol,"host":"proxy.example.test","port":443,"tls":tls,"mieru":mieru
        }]})).unwrap()).unwrap()
    }

    #[test]
    fn pattern_known_wire_contract_is_bounded_and_lossless() {
        for bytes in [
            vec![],
            vec![8, 1],
            vec![
                8, 42, 16, 1, 26, 4, 8, 1, 16, 100, 34, 8, 8, 2, 16, 1, 24, 6, 32, 8, 42, 5, 8, 64,
                16, 255, 1, 50, 4, 8, 3, 16, 48,
            ],
            vec![8, 255, 255, 255, 255, 255, 255, 255, 255, 255, 1],
        ] {
            validate_traffic_pattern(&STANDARD.encode(&bytes)).unwrap();
        }
        for bytes in [
            vec![0],
            vec![8],
            vec![8, 128, 0],
            vec![8, 1, 8, 2],
            vec![56, 1],
            vec![26, 2, 16, 101],
            vec![34, 4, 24, 8, 32, 4],
            vec![42, 3, 8, 128, 2],
            vec![50, 2, 8, 5],
            vec![50, 2, 16, 17],
            vec![34, 3, 42, 1, b'a'],
            vec![34, 4, 42, 2, b'x', b'x'],
            vec![8, 128, 128, 128, 128, 8],
        ] {
            assert!(
                validate_traffic_pattern(&STANDARD.encode(&bytes)).is_err(),
                "{bytes:?}"
            );
        }
        for text in ["CAE", "CAE=\n", "CA F=", "____", "CAA==="] {
            assert!(validate_traffic_pattern(text).is_err());
        }
        assert!(validate_traffic_pattern(&"A".repeat(4100)).is_err());
        let prefixes = vec![vec![42, 0]; 65].concat();
        let wire = [vec![34, 130, 1], prefixes].concat();
        assert!(validate_traffic_pattern(&STANDARD.encode(wire)).is_err());
    }

    #[test]
    fn proxy_credentials_tls_udp_and_all_format_capabilities() {
        let formats = [
            "clash",
            "sing_box",
            "surge",
            "quantumult_x",
            "base64",
            "stash",
            "loon",
            "surfboard",
            "shadowrocket",
        ];
        for protocol in ["socks", "http", "mieru"] {
            for tls in [false, true] {
                if protocol == "mieru" && tls {
                    continue;
                }
                for format in formats {
                    let output = render(protocol, format, json!({"enabled":tls}), json!({}));
                    let expected = match protocol {
                        "mieru" => format == "clash",
                        "socks" => {
                            !["loon", "surfboard"].contains(&format)
                                && !(tls
                                    && ["sing_box", "base64", "shadowrocket"].contains(&format))
                        }
                        _ => !["loon", "surfboard", "shadowrocket"].contains(&format),
                    };
                    assert_eq!(
                        output.count,
                        usize::from(expected),
                        "{protocol}/{tls}/{format}"
                    );
                    assert_eq!(output.warnings.len(), usize::from(!expected));
                    if expected {
                        assert!(
                            output.content.contains("550e8400")
                                || ["base64", "shadowrocket", "quantumult_x"].contains(&format),
                            "{protocol}/{tls}/{format}"
                        );
                    }
                }
            }
        }
        for protocol in ["socks", "http", "mieru"] {
            let profile: Value =
                serde_json::from_str(&render(protocol, "clash", json!({}), json!({})).content)
                    .unwrap();
            let p = &profile["proxies"][0];
            assert_eq!(p["username"], p["password"]);
            assert_eq!(p.get("udp").is_some(), protocol != "http");
        }
        assert_eq!(
            render(
                "socks",
                "clash",
                json!({"enabled":true,"server_name":"other.example.test"}),
                json!({})
            )
            .count,
            0
        );
        assert_eq!(
            render(
                "socks",
                "clash",
                json!({"enabled":true,"server_name":"PROXY.example.test"}),
                json!({})
            )
            .count,
            1
        );
        let p: Value = serde_json::from_str(
            &render(
                "http",
                "clash",
                json!({"enabled":true,"server_name":"other.example.test","insecure":false}),
                json!({}),
            )
            .content,
        )
        .unwrap();
        assert_eq!(p["proxies"][0]["sni"], "other.example.test");
        assert_eq!(p["proxies"][0]["tls"], true);
        assert_eq!(p["proxies"][0]["skip-cert-verify"], false);
        let p: Value = serde_json::from_str(
            &render(
                "mieru",
                "clash",
                json!({}),
                json!({"transport":"UDP","traffic_pattern":"CAE="}),
            )
            .content,
        )
        .unwrap();
        assert_eq!(p["proxies"][0]["traffic-pattern"], "CAE=");
        assert_eq!(p["proxies"][0]["transport"], "UDP");
    }

    #[test]
    fn new_protocol_fields_fail_closed() {
        let base = json!({"id":1,"name":"Proxy","protocol":"socks","host":"127.0.0.1","port":1080});
        for (key, value) in [
            ("transport", json!({"kind":"tcp","host":"ignored.test"})),
            ("tls", json!({"enabled":true,"alpn":["h2"]})),
            ("tls", json!({"fingerprint":"chrome"})),
            ("tls", json!({"server_name":"unused.example.test"})),
            ("tls", json!({"enabled":true,"server_name":"localhost"})),
            ("mieru", json!({"transport":"UDP"})),
            ("mieru", json!({"traffic_pattern":"invalid"})),
        ] {
            let mut value_node = base.clone();
            value_node[key] = value;
            assert!(validate(&serde_json::from_value(value_node).unwrap()).is_err());
        }
        for value in [
            json!([]),
            json!(["TCP", ""]),
            json!({"unknown":true}),
            json!(null),
        ] {
            assert!(serde_json::from_value::<MieruSettings>(value).is_err());
        }
    }
}
