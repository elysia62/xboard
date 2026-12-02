//! SIP008 online configuration for classic Shadowsocks AEAD clients.
use crate::{
    CoreResult,
    model::{Node, Protocol},
};
use serde_json::json;
use std::collections::HashSet;

pub fn supported(node: &Node) -> bool {
    node.protocol == Protocol::Shadowsocks
        && [
            "aes-128-gcm",
            "aes-192-gcm",
            "aes-256-gcm",
            "chacha20-ietf-poly1305",
        ]
        .contains(&node.cipher.as_str())
}

fn valid_server_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, byte)| match i {
            8 | 13 | 18 | 23 => byte == b'-',
            14 => byte == b'4',
            19 => matches!(byte, b'8' | b'9' | b'a' | b'b' | b'A' | b'B'),
            _ => byte.is_ascii_hexdigit(),
        })
}

pub fn render(nodes: &[&Node], credential: &str) -> CoreResult<String> {
    let mut ids = HashSet::new();
    let mut servers = Vec::with_capacity(nodes.len());
    for node in nodes {
        if !valid_server_id(&node.subscription_id) {
            return Err(format!(
                "Node {} requires a persistent UUIDv4 subscription_id for SIP008",
                node.id
            ));
        }
        if !ids.insert(node.subscription_id.to_ascii_lowercase()) {
            return Err(format!(
                "Node {} has a duplicate SIP008 subscription_id",
                node.id
            ));
        }
        let mut server = json!({
            "id": node.subscription_id,
            "remarks": format!("{}{}", node.display_prefix, node.name),
            "server": node.host,
            "server_port": node.port,
            "password": credential,
            "method": node.cipher,
        });
        if node.sip003.enabled {
            server["plugin"] = json!("v2ray-plugin");
            server["plugin_opts"] = json!(crate::sip003::options(&node.sip003));
        }
        servers.push(server);
    }
    // Usage is deliberately absent: the API supplies fresh user counters after
    // reading a cached static profile, before calculating the response ETag.
    serde_json::to_string_pretty(&json!({"version": 1, "servers": servers}))
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{model::*, subscription};
    use base64::{Engine, engine::general_purpose::STANDARD};
    use serde_json::Value;

    const SERVER_ID: &str = "27b8a625-4f4b-4428-9f0f-8a2317db7c79";

    fn input() -> SubscriptionInput {
        serde_json::from_value(json!({
            "format": "shadowsocks",
            "credential": "550e8400-e29b-41d4-a716-446655440000",
            "nodes": [{
                "id": 7,
                "subscription_id": SERVER_ID,
                "name": "香港 🌏 [专线];=\"\\\n",
                "protocol": "shadowsocks",
                "host": "2001:db8::1",
                "port": 8443,
                "tags": ["premium"],
                "cipher": "aes-128-gcm"
            }]
        }))
        .unwrap()
    }

    fn document(input: SubscriptionInput) -> Value {
        let output = subscription::render(input).unwrap();
        assert_eq!(output.content_type, "application/json");
        serde_json::from_str(&output.content).unwrap()
    }

    #[test]
    fn preserves_identity_and_original_fields_across_profile_updates() {
        let first = input();
        let original = document(first.clone());
        let server = &original["servers"][0];
        assert_eq!(original["version"], 1);
        assert_eq!(server["id"], SERVER_ID);
        assert_eq!(server["remarks"], first.nodes[0].name);
        assert_eq!(server["server"], "2001:db8::1");
        assert_eq!(server["server_port"], 8443);
        assert_eq!(server["password"], first.credential);
        assert_eq!(server["method"], "aes-128-gcm");
        assert!(server.get("plugin").is_none());
        assert!(server.get("plugin_opts").is_none());
        assert!(original.get("bytes_used").is_none());
        assert!(original.get("bytes_remaining").is_none());
        assert_eq!(document(first.clone()), original);
        let mut changed = first;
        changed.credential = "3cb07632-dd74-4d4a-945b-ec473af8248f".into();
        changed.nodes[0].name = "改名".into();
        changed.nodes[0].host = "new.example.test".into();
        changed.nodes[0].port = 8388;
        changed.nodes[0].cipher = "aes-256-gcm".into();
        let changed = document(changed);
        assert_eq!(changed["servers"][0]["id"], SERVER_ID);
        assert_ne!(changed["servers"][0]["password"], server["password"]);
    }

    #[test]
    fn preserves_sip003_options_and_escaping() {
        for cipher in ["aes-128-gcm", "aes-256-gcm", "chacha20-ietf-poly1305"] {
            let mut value = input();
            value.nodes[0].cipher = cipher.into();
            value.nodes[0].sip003 = Sip003 {
                enabled: true,
                host: "cdn.example.test".into(),
                path: "/ws;a=b".into(),
                tls: true,
                mux: false,
            };
            let result = document(value);
            let server = &result["servers"][0];
            assert_eq!(server["method"], cipher);
            assert_eq!(server["plugin"], "v2ray-plugin");
            assert_eq!(
                server["plugin_opts"],
                "mode=websocket;host=cdn.example.test;path=/ws\\;a\\=b;mux=0;tls"
            );
        }
    }

    #[test]
    fn filters_protocols_and_ss2022_without_downgrading() {
        let mut value = input();
        let mut vmess = value.nodes[0].clone();
        vmess.id = 8;
        vmess.protocol = Protocol::Vmess;
        // Unsupported nodes do not need SIP008 IDs.
        vmess.subscription_id.clear();
        value.nodes.push(vmess);
        for (cipher, length) in [
            ("2022-blake3-aes-128-gcm", 16),
            ("2022-blake3-aes-256-gcm", 32),
        ] {
            let mut ss2022 = value.nodes[0].clone();
            ss2022.id = value.nodes.len() as u32 + 8;
            ss2022.subscription_id.clear();
            ss2022.cipher = cipher.into();
            ss2022.ss2022.server_key = STANDARD.encode(vec![7; length]);
            value.nodes.push(ss2022);
        }
        let output = subscription::render(value.clone()).unwrap();
        assert_eq!(output.count, 1);
        assert_eq!(output.warnings.len(), 3);
        let result: Value = serde_json::from_str(&output.content).unwrap();
        assert_eq!(result["servers"].as_array().unwrap().len(), 1);
        value.nodes.remove(0);
        let empty = subscription::render(value).unwrap();
        assert_eq!(empty.count, 0);
        assert!(empty.content.is_empty());
        assert_eq!(empty.warnings.len(), 3);

        let mut filtered = input();
        filtered.include = vec!["premium".into()];
        filtered.types = vec![Protocol::Shadowsocks];
        assert_eq!(subscription::render(filtered.clone()).unwrap().count, 1);
        filtered.exclude = vec!["香港".into()];
        assert_eq!(subscription::render(filtered).unwrap().count, 0);
        let mut wrong_type = input();
        wrong_type.types = vec![Protocol::Vless];
        assert_eq!(subscription::render(wrong_type).unwrap().count, 0);
    }

    #[test]
    fn requires_unique_persisted_uuid_only_for_selected_sip008_servers() {
        for invalid in [
            "",
            "7",
            "not-a-uuid",
            "27b8a625-4f4b-1428-9f0f-8a2317db7c79",
            "27b8a625-4f4b-4428-7f0f-8a2317db7c79",
            "27b8a625-4f4b-4428-9f0f-8a2317db7c7z",
        ] {
            let mut value = input();
            value.nodes[0].subscription_id = invalid.into();
            assert!(
                subscription::render(value.clone())
                    .unwrap_err()
                    .contains("persistent UUIDv4 subscription_id")
            );
            value.format = Format::Base64;
            assert_eq!(subscription::render(value).unwrap().count, 1);
        }
        let mut legacy = serde_json::to_value(input()).unwrap();
        legacy["nodes"][0]
            .as_object_mut()
            .unwrap()
            .remove("subscription_id");
        let legacy: SubscriptionInput = serde_json::from_value(legacy).unwrap();
        assert!(legacy.nodes[0].subscription_id.is_empty());
        assert!(
            subscription::render(legacy)
                .unwrap_err()
                .contains("subscription_id")
        );

        let mut duplicate = input();
        let mut other = duplicate.nodes[0].clone();
        other.id = 8;
        other.subscription_id = SERVER_ID.to_ascii_uppercase();
        duplicate.nodes.push(other);
        assert!(
            subscription::render(duplicate.clone())
                .unwrap_err()
                .contains("duplicate SIP008")
        );
        duplicate.nodes[1].subscription_id = "7842c068-c667-41f2-8f7d-04feece3cb67".into();
        assert_eq!(subscription::render(duplicate).unwrap().count, 2);
    }
}
