use super::*;

fn input(format: Format, protocol: Protocol) -> SubscriptionInput {
    serde_json::from_value(json!({"format":format,"user_id":47,"credential":"550e8400-e29b-41d4-a716-446655440000","nodes":[{"id":1,"name":"Advanced TLS","protocol":protocol,"host":"127.0.0.1","port":443,"tls":{"enabled":true,"server_name":"inner.example.test"}}]})).unwrap()
}

// Known public config from the fixed upstream example, independent from our encoder.
const PUBLIC: &str = "AEn+DQBFKwAgACABWIHUGj4u+PIggYXcR5JF0gYk3dCRioBW8uJq9H4mKAAIAAEAAQABAANAEnB1YmxpYy50bHMtZWNoLmRldgAA";

#[test]
fn ech_public_mapping_never_silently_omits_security() {
    for protocol in [
        Protocol::Vmess,
        Protocol::Vless,
        Protocol::Trojan,
        Protocol::Anytls,
        Protocol::Hysteria2,
        Protocol::Tuic,
        Protocol::Http,
    ] {
        for format in [
            Format::Clash,
            Format::SingBox,
            Format::Base64,
            Format::Surge,
            Format::QuantumultX,
            Format::Loon,
            Format::Stash,
            Format::Surfboard,
            Format::Shadowrocket,
        ] {
            let mut test = input(format, protocol);
            test.nodes[0].tls.ech = Ech {
                enabled: true,
                config: PUBLIC.into(),
                query_server_name: "ech.example.test".into(),
            };
            let result = render(test).unwrap();
            if format == Format::SingBox
                || (format == Format::Clash && !matches!(protocol, Protocol::Http | Protocol::Tuic))
            {
                assert_eq!(result.count, 1);
                let v: Value = serde_json::from_str(&result.content).unwrap();
                let ech = if format == Format::Clash {
                    &v["proxies"][0]["ech-opts"]
                } else {
                    &v["outbounds"][2]["tls"]["ech"]
                };
                assert_eq!(
                    ech[if format == Format::Clash {
                        "enable"
                    } else {
                        "enabled"
                    }],
                    true
                );
                assert_eq!(
                    ech[if format == Format::Clash {
                        "query-server-name"
                    } else {
                        "query_server_name"
                    }],
                    "ech.example.test"
                );
                if format == Format::Clash {
                    assert_eq!(ech["config"], PUBLIC);
                } else {
                    assert!(
                        ech["config"][0]
                            .as_str()
                            .unwrap()
                            .starts_with("-----BEGIN ECH CONFIGS-----")
                    );
                }
                assert!(!result.content.contains("ECH KEYS"));
            } else {
                assert_eq!(result.count, 0);
                assert_eq!(result.warnings.len(), 1);
            }
        }
    }
}

#[test]
fn ech_dns_requires_an_explicit_usable_template_resolver() {
    for format in [Format::Clash, Format::SingBox] {
        let mut test = input(format, Protocol::Vless);
        test.nodes[0].tls.ech.enabled = true;
        assert_eq!(render(input_with_dns(&test, None)).unwrap().count, 0);
        let mut template = crate::template::default_template(format);
        if format == Format::Clash {
            template["dns"] = json!({"enable":true,"nameserver":["udp://127.0.0.1:5353"]});
        } else {
            template["dns"] = json!({"servers":[{"type":"udp","tag":"bootstrap","server":"127.0.0.1","server_port":5353}]});
            template["route"]["default_domain_resolver"] = json!("bootstrap");
        }
        assert_eq!(
            render(input_with_dns(&test, Some(template))).unwrap().count,
            1
        );
        if format == Format::SingBox {
            let mut local = crate::template::default_template(format);
            local["dns"] = json!({"servers":[{"type":"local","tag":"os-dependent"}]});
            local["route"]["default_domain_resolver"] = json!("os-dependent");
            assert_eq!(render(input_with_dns(&test, Some(local))).unwrap().count, 0);
        }
    }
}
fn input_with_dns(test: &SubscriptionInput, template: Option<Value>) -> SubscriptionInput {
    let mut value: SubscriptionInput =
        serde_json::from_value(serde_json::to_value(test).unwrap()).unwrap();
    value.template = template;
    value
}

#[test]
fn invalid_ech_and_unsupported_protocols_are_rejected() {
    for protocol in [Protocol::Shadowsocks, Protocol::Socks, Protocol::Naive] {
        let mut test = input(Format::Clash, protocol);
        test.nodes[0].tls.ech = Ech {
            enabled: true,
            config: PUBLIC.into(),
            query_server_name: String::new(),
        };
        assert!(render(test).is_err());
    }
    for field in ["enabled", "insecure", "server_name", "reality_public_key"] {
        let mut value = serde_json::to_value(input(Format::Clash, Protocol::Vless)).unwrap();
        value["nodes"][0]["tls"]["ech"] = json!({"enabled":true,"config":PUBLIC});
        value["nodes"][0]["tls"][field] = match field {
            "enabled" => json!(false),
            "insecure" => json!(true),
            "server_name" => json!("127.0.0.1"),
            _ => json!("public_key"),
        };
        assert!(render(serde_json::from_value(value).unwrap()).is_err());
    }
    let mut test = input(Format::Clash, Protocol::Vless);
    test.nodes[0].tls.ech.config = PUBLIC.into();
    assert!(render(test).is_err());
}

#[test]
fn vless_encryption_is_only_emitted_to_supported_profiles() {
    let encryption = "mlkem768x25519plus.native.0rtt.AT6iu3dKdkNUf_MuZCWz_YrdN7pqRjJv2S7_dDBvf1w";
    for format in [
        Format::Clash,
        Format::SingBox,
        Format::Base64,
        Format::Surge,
        Format::QuantumultX,
        Format::Loon,
        Format::Stash,
        Format::Surfboard,
        Format::Shadowrocket,
    ] {
        let mut test = input(format, Protocol::Vless);
        test.nodes[0].encryption = encryption.into();
        let result = render(test).unwrap();
        if format == Format::Clash {
            let v: Value = serde_json::from_str(&result.content).unwrap();
            assert_eq!(v["proxies"][0]["encryption"], encryption);
        } else if format == Format::Base64 {
            let uri = String::from_utf8(STANDARD.decode(result.content).unwrap()).unwrap();
            assert!(uri.contains(&format!("encryption={}", encode(encryption))));
        } else {
            assert_eq!(result.count, 0);
            assert_eq!(result.warnings.len(), 1);
        }
    }
    let mut test = input(Format::Clash, Protocol::Trojan);
    test.nodes[0].encryption = encryption.into();
    assert!(render(test).is_err());
}

#[test]
fn vless_eight_mlkem_public_keys_survive_both_subscription_formats() {
    let keys: Vec<_> = (0..8)
        .map(|i| crate::advanced_tls::vless_mlkem_public_key(&[i; 64]).unwrap())
        .collect();
    let encryption = format!(
        "mlkem768x25519plus.random.0rtt.100-35-35.{}",
        keys.join(".")
    );
    assert!(encryption.len() > 12_000);
    for format in [Format::Clash, Format::Base64] {
        let mut test = input(format, Protocol::Vless);
        test.nodes[0].encryption.clone_from(&encryption);
        let result = render(test).unwrap();
        assert_eq!(result.count, 1);
        if format == Format::Clash {
            let value: Value = serde_json::from_str(&result.content).unwrap();
            assert_eq!(value["proxies"][0]["encryption"], encryption);
        } else {
            let uri = String::from_utf8(STANDARD.decode(result.content).unwrap()).unwrap();
            assert!(uri.contains(&format!("encryption={}", encode(&encryption))));
        }
    }
}
