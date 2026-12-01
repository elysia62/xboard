//! SOCKS5 and HTTP CONNECT use their native transports; only SNI and certificate verification can
//! configure an optional TLS wrapper.
use crate::{CoreResult, model::*};

pub fn validate(n: &Node) -> CoreResult<()> {
    if !matches!(n.protocol, Protocol::Socks | Protocol::Http) {
        return Ok(());
    }
    let t = &n.transport;
    if t.kind != "tcp"
        || t.path != "/"
        || !t.host.is_empty()
        || !t.hosts.is_empty()
        || !t.service_name.is_empty()
        || t.max_early_data != 0
        || !t.early_data_header_name.is_empty()
        || t.mode != "auto"
        || t.extra != serde_json::json!({})
    {
        return Err("SOCKS5/HTTP requires the native transport defaults".into());
    }
    if !n.tls.alpn.is_empty()
        || !n.tls.fingerprint.is_empty()
        || !n.tls.reality_public_key.is_empty()
        || !n.tls.reality_short_id.is_empty()
        || n.tls.ech != Ech::default()
    {
        return Err("Unsupported SOCKS5/HTTP TLS options".into());
    }
    if !n.tls.enabled && (!n.tls.server_name.is_empty() || n.tls.insecure) {
        return Err("Disabled TLS must not retain SOCKS5/HTTP settings".into());
    }
    if !n.tls.server_name.is_empty() && !crate::advanced_tls::domain_name(&n.tls.server_name) {
        return Err("SOCKS5/HTTP TLS server name must be an ASCII DNS name".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine, engine::general_purpose::STANDARD};
    use serde_json::{Value, json};

    fn render(protocol: &str, format: &str, tls: Value) -> SubscriptionOutput {
        crate::subscription::render(serde_json::from_value(json!({
            "format":format,"credential":"550e8400-e29b-41d4-a716-446655440000","nodes":[{
                "id":1,"name":"Proxy","protocol":protocol,"host":"proxy.example.test","port":443,"tls":tls
            }]
        })).unwrap()).unwrap()
    }

    #[test]
    fn credentials_tls_udp_and_client_capabilities_are_preserved() {
        for protocol in ["socks", "http"] {
            for tls in [false, true] {
                for format in [
                    "clash",
                    "sing_box",
                    "surge",
                    "quantumult_x",
                    "base64",
                    "stash",
                    "loon",
                    "surfboard",
                    "shadowrocket",
                    "shadowsocks",
                ] {
                    let output = render(protocol, format, json!({"enabled":tls}));
                    let expected = !["loon", "surfboard", "shadowsocks"].contains(&format)
                        && if protocol == "socks" {
                            !(tls && ["sing_box", "base64", "shadowrocket"].contains(&format))
                        } else {
                            format != "shadowrocket"
                        };
                    assert_eq!(
                        output.count,
                        usize::from(expected),
                        "{protocol}/{tls}/{format}"
                    );
                    assert_eq!(output.warnings.len(), usize::from(!expected));
                    if expected {
                        let content =
                            if ["base64", "shadowrocket", "quantumult_x"].contains(&format) {
                                String::from_utf8(STANDARD.decode(output.content).unwrap()).unwrap()
                            } else {
                                output.content
                            };
                        assert!(
                            content.contains("550e8400")
                                || content.starts_with("socks://")
                                || content.starts_with("http://")
                        );
                        if format == "surge" {
                            let kind = match (protocol, tls) {
                                ("socks", true) => "socks5-tls",
                                ("socks", false) => "socks5",
                                (_, true) => "https",
                                _ => "http",
                            };
                            assert!(content.contains(&format!(" = {kind},")));
                        }
                        if format == "quantumult_x" {
                            assert!(
                                content.contains(&format!("udp-relay={}", protocol == "socks"))
                            );
                        }
                    }
                }
            }
            let profile: Value =
                serde_json::from_str(&render(protocol, "clash", json!({})).content).unwrap();
            let proxy = &profile["proxies"][0];
            assert_eq!(
                proxy["type"],
                if protocol == "socks" {
                    "socks5"
                } else {
                    "http"
                }
            );
            assert_eq!(proxy["username"], proxy["password"]);
            assert_eq!(proxy.get("udp").is_some(), protocol == "socks");
            let sing: Value =
                serde_json::from_str(&render(protocol, "sing_box", json!({})).content).unwrap();
            assert_eq!(sing["outbounds"][2]["type"], protocol);
            if protocol == "socks" {
                assert_eq!(sing["outbounds"][2]["version"], "5");
            }
        }
    }

    #[test]
    fn independent_sni_and_certificate_verification_are_preserved() {
        for format in ["clash", "stash"] {
            assert_eq!(
                render(
                    "socks",
                    format,
                    json!({"enabled":true,"server_name":"other.example.test"})
                )
                .count,
                0
            );
            let output = render(
                "socks",
                format,
                json!({"enabled":true,"server_name":"PROXY.example.test","insecure":true}),
            );
            assert_eq!(output.count, 1);
            let profile: Value = serde_json::from_str(&output.content).unwrap();
            assert_eq!(profile["proxies"][0]["tls"], true);
            assert_eq!(profile["proxies"][0]["skip-cert-verify"], true);
        }
        for protocol in ["socks", "http"] {
            let surge = render(
                protocol,
                "surge",
                json!({"enabled":true,"server_name":"other.example.test"}),
            );
            assert!(surge.content.contains("sni=other.example.test"));
        }
        let tls = json!({"enabled":true,"server_name":"other.example.test","insecure":false});
        let clash: Value =
            serde_json::from_str(&render("http", "clash", tls.clone()).content).unwrap();
        assert_eq!(clash["proxies"][0]["sni"], "other.example.test");
        assert_eq!(clash["proxies"][0]["tls"], true);
        assert_eq!(clash["proxies"][0]["skip-cert-verify"], false);
        let sing: Value =
            serde_json::from_str(&render("http", "sing_box", tls.clone()).content).unwrap();
        assert_eq!(
            sing["outbounds"][2]["tls"]["server_name"],
            "other.example.test"
        );
        assert_eq!(sing["outbounds"][2]["tls"]["insecure"], false);
        assert_eq!(render("http", "stash", tls.clone()).count, 0);
        let uri = render("http", "base64", tls);
        let uri = String::from_utf8(STANDARD.decode(uri.content).unwrap()).unwrap();
        assert!(uri.contains("security=tls&sni=other%2Eexample%2Etest&allowInsecure=0"));
    }

    #[test]
    fn unrepresentable_native_proxy_settings_are_rejected() {
        for protocol in ["socks", "http"] {
            let base =
                json!({"id":1,"name":"Proxy","protocol":protocol,"host":"127.0.0.1","port":1080});
            for (key, value) in [
                ("transport", json!({"kind":"tcp","host":"ignored.test"})),
                ("transport", json!({"kind":"ws"})),
                ("tls", json!({"enabled":true,"alpn":["h2"]})),
                ("tls", json!({"fingerprint":"chrome"})),
                ("tls", json!({"server_name":"unused.example.test"})),
                ("tls", json!({"enabled":true,"server_name":"localhost"})),
            ] {
                let mut node = base.clone();
                node[key] = value;
                assert!(validate(&serde_json::from_value(node).unwrap()).is_err());
            }
        }
    }

    #[test]
    fn excluded_protocol_and_parameters_fail_at_the_public_boundary() {
        let base = json!({"id":1,"name":"Proxy","protocol":"socks","host":"127.0.0.1","port":1080});
        let mut node = base.clone();
        node["protocol"] = json!("mieru");
        assert!(serde_json::from_value::<Node>(node).is_err());
        for key in ["mieru", "traffic_pattern"] {
            for settings in [json!({}), json!(null), json!({"enabled":true})] {
                let mut node = base.clone();
                node[key] = settings;
                assert!(serde_json::from_value::<Node>(node).is_err());
            }
        }
        for protocol in [
            "vmess",
            "vless",
            "shadowsocks",
            "trojan",
            "anytls",
            "hysteria2",
            "socks",
            "tuic",
            "naive",
            "http",
        ] {
            assert!(serde_json::from_value::<Protocol>(json!(protocol)).is_ok());
        }
    }
}
