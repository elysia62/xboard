use super::*;

fn input(protocol: Protocol, kind: &str, format: Format) -> SubscriptionInput {
    SubscriptionInput {
        format,
        credential: "550e8400-e29b-41d4-a716-446655440000".into(),
        nodes: vec![Node {
            id: 1,
            subscription_id: String::new(),
            name: "Transport fixture".into(),
            protocol,
            encryption: "none".into(),
            host: "127.0.0.1".into(),
            port: 443,
            tags: vec![],
            tls: Tls {
                enabled: true,
                server_name: "localhost".into(),
                ..Default::default()
            },
            transport: Transport {
                kind: kind.into(),
                path: if kind == "httpupgrade" {
                    "/upgrade"
                } else {
                    "/proxy?token=one%26two"
                }
                .into(),
                host: "cdn.example.test".into(),
                ..Default::default()
            },
            cipher: "aes-128-gcm".into(),
            flow: String::new(),
            ss2022: Ss2022::default(),
            sip003: Sip003::default(),
            hysteria2: Hysteria2Settings::default(),
            tuic: TuicSettings::default(),
            mieru: MieruSettings::default(),
        }],
        include: vec![],
        exclude: vec![],
        types: vec![],
        template: None,
    }
}
fn native(input: SubscriptionInput) -> Value {
    let format = input.format;
    let out = render(input).unwrap();
    assert_eq!(out.count, 1);
    let value: Value = serde_json::from_str(&out.content).unwrap();
    value[if format == Format::Clash {
        "proxies"
    } else {
        "outbounds"
    }][if format == Format::Clash { 0 } else { 2 }]
    .clone()
}

fn download_fixture() -> Value {
    json!({"address":"download.example.test","port":443,"network":"xhttp","security":"tls",
        "tlsSettings":{"serverName":"download.example.test"},"xhttpSettings":{"path":"/download/"}})
}

#[test]
fn xhttp_extra_preserves_uri_settings_and_native_client_options() {
    let extra = json!({"headers":{"X-Test":"value"},"xPaddingBytes":64,"noGRPCHeader":true,
        "noSSEHeader":true,"scMaxEachPostBytes":"32768-65536","scMinPostsIntervalMs":1,
        "scMaxBufferedPosts":16,"scStreamUpServerSecs":"20-40","xmux":{"maxConcurrency":2,"hKeepAlivePeriod":-1}});
    let mut fixture = input(Protocol::Vless, "xhttp", Format::Clash);
    fixture.nodes[0].transport.path = "/xhttp/".into();
    fixture.nodes[0].transport.extra = extra.clone();
    let value = native(fixture);
    assert_eq!(value["xhttp-opts"]["headers"]["X-Test"], "value");
    assert_eq!(value["xhttp-opts"]["x-padding-bytes"], "64-64");
    assert_eq!(value["xhttp-opts"]["no-grpc-header"], true);
    assert_eq!(value["xhttp-opts"]["sc-max-each-post-bytes"], "32768-65536");
    assert_eq!(
        value["xhttp-opts"]["reuse-settings"]["max-concurrency"],
        "2"
    );
    assert_eq!(
        value["xhttp-opts"]["reuse-settings"]["h-keep-alive-period"],
        -1
    );
    let mut fixture = input(Protocol::Vless, "xhttp", Format::Base64);
    fixture.nodes[0].transport.extra = extra.clone();
    let output = render(fixture).unwrap();
    let uri = String::from_utf8(STANDARD.decode(output.content).unwrap()).unwrap();
    let field = uri
        .split('&')
        .find_map(|p| p.strip_prefix("extra="))
        .unwrap()
        .split('#')
        .next()
        .unwrap();
    let actual: Value =
        serde_json::from_str(&percent_decode_str(field).decode_utf8().unwrap()).unwrap();
    assert_eq!(actual, crate::xhttp::normalize_extra(&extra).unwrap());
}

#[test]
fn xhttp_download_has_independent_tls_headers_and_xmux_defaults() {
    let mut fixture = input(Protocol::Vless, "xhttp", Format::Clash);
    fixture.nodes[0].transport.path = "/xhttp/".into();
    fixture.nodes[0].transport.extra = json!({"headers":{"X-Main":"main"}, "xmux":{"maxConcurrency":1},
        "downloadSettings":download_fixture()});
    let value = native(fixture);
    let download = &value["xhttp-opts"]["download-settings"];
    assert_eq!(download["headers"], json!({}));
    assert_eq!(download["host"], "");
    assert_eq!(download["tls"], true);
    assert_eq!(download["skip-cert-verify"], false);
    assert_eq!(download["client-fingerprint"], "chrome");
    assert_eq!(download["alpn"], json!([]));
    assert_eq!(download["ech-opts"]["enable"], false);
    assert_eq!(download["reuse-settings"]["max-connections"], "3");
    assert_eq!(download["reuse-settings"]["max-concurrency"], "0");

    let mut fixture = input(Protocol::Vless, "xhttp", Format::Clash);
    fixture.nodes[0].transport.path = "/xhttp/".into();
    let mut download = download_fixture();
    download["tlsSettings"]["alpn"] = json!(["http/1.1"]);
    download["tlsSettings"]["fingerprint"] = json!("unsafe");
    fixture.nodes[0].transport.extra = json!({"downloadSettings": download});
    let value = native(fixture);
    assert_eq!(
        value["xhttp-opts"]["download-settings"]["client-fingerprint"],
        "none"
    );
    assert_eq!(
        value["xhttp-opts"]["download-settings"]["alpn"],
        json!(["http/1.1"])
    );
}

#[test]
fn xhttp_unrepresentable_download_is_filtered_without_uri_changes() {
    for change in [
        json!({"xPaddingBytes":"32-64"}),
        json!({"noGRPCHeader":true}),
        json!({"path":"/down?a=b"}),
    ] {
        let mut download = download_fixture();
        for (key, value) in change.as_object().unwrap() {
            download["xhttpSettings"][key] = value.clone();
        }
        for format in [Format::Clash, Format::Base64, Format::SingBox] {
            let mut fixture = input(Protocol::Vless, "xhttp", format);
            fixture.nodes[0].transport.path = "/xhttp/".into();
            fixture.nodes[0].transport.extra = json!({"downloadSettings":download});
            let output = render(fixture).unwrap();
            assert_eq!(output.count, usize::from(format == Format::Base64));
            assert_eq!(output.warnings.len(), usize::from(format != Format::Base64));
        }
    }
    // Identical effective ranges are expressible even when their text differs.
    let mut fixture = input(Protocol::Vless, "xhttp", Format::Clash);
    fixture.nodes[0].transport.path = "/xhttp/".into();
    let mut download = download_fixture();
    download["xhttpSettings"]["xPaddingBytes"] = json!(100);
    fixture.nodes[0].transport.extra =
        json!({"xPaddingBytes":"100-100", "downloadSettings": download});
    assert_eq!(render(fixture).unwrap().count, 1);
}

#[test]
fn xhttp_download_rejects_private_recursive_and_ambiguous_security() {
    for (pointer, value) in [
        ("/tlsSettings/privateKey", json!("secret")),
        ("/tlsSettings/echConfigList", json!("secret")),
        ("/tlsSettings/alpn", json!(["h3"])),
        ("/tlsSettings/allowInsecure", json!(true)),
        ("/tlsSettings/alpn", json!(["http/1.1"])),
        ("/tlsSettings/serverName", json!("999.999.999.999")),
        ("/xhttpSettings/extra", json!({})),
        ("/xhttpSettings/downloadSettings", download_fixture()),
        ("/xhttpSettings/path", json!("/a#b")),
        ("/xhttpSettings/path", json!("/a\u{feff}")),
        ("/xhttpSettings/host", json!("a\u{feff}")),
        ("/network", json!("tcp")),
    ] {
        let mut download = download_fixture();
        let (parent, key) = pointer.rsplit_once('/').unwrap();
        if parent.is_empty() {
            download[key] = value;
        } else {
            download.pointer_mut(parent).unwrap()[key] = value;
        }
        let mut fixture = input(Protocol::Vless, "xhttp", Format::Base64);
        fixture.nodes[0].transport.extra = json!({"downloadSettings":download});
        assert!(render(fixture).is_err(), "{pointer}");
    }
    for kind in ["xhttp", "ws"] {
        let mut fixture = input(Protocol::Vless, kind, Format::Base64);
        fixture.nodes[0].transport.extra = json!({"downloadSettings":download_fixture()});
        fixture.nodes[0].transport.mode = "stream-one".into();
        assert!(render(fixture).is_err());
    }
}
#[test]
fn httpupgrade_is_native_and_never_plain_websocket() {
    for protocol in [Protocol::Vmess, Protocol::Vless, Protocol::Trojan] {
        let clash = native(input(protocol, "httpupgrade", Format::Clash));
        assert_eq!(clash["network"], "ws");
        assert_eq!(clash["ws-opts"]["v2ray-http-upgrade"], true);
        assert_eq!(clash["ws-opts"]["path"], "/upgrade");
        assert_eq!(clash["ws-opts"]["headers"]["Host"], "cdn.example.test");
        let sing = native(input(protocol, "httpupgrade", Format::SingBox));
        assert_eq!(
            sing["transport"],
            json!({"type":"httpupgrade","path":"/upgrade","host":"cdn.example.test"})
        );
        let output = render(input(protocol, "httpupgrade", Format::Base64)).unwrap();
        let uri = String::from_utf8(STANDARD.decode(output.content).unwrap()).unwrap();
        if protocol == Protocol::Vmess {
            let value: Value = serde_json::from_slice(
                &STANDARD.decode(uri.trim_start_matches("vmess://")).unwrap(),
            )
            .unwrap();
            assert_eq!(value["net"], "httpupgrade");
            assert_eq!(value["type"], "httpupgrade");
        } else {
            assert!(uri.contains("type=httpupgrade&path=%2Fupgrade&host=cdn%2Eexample%2Etest"));
        }
        for format in [
            Format::Stash,
            Format::Surge,
            Format::QuantumultX,
            Format::Loon,
            Format::Surfboard,
            Format::Shadowrocket,
        ] {
            let output = render(input(protocol, "httpupgrade", format)).unwrap();
            assert_eq!(output.count, 0);
            assert_eq!(output.warnings.len(), 1);
        }
    }
}
#[test]
fn xhttp_modes_and_unsupported_profiles_preserve_capabilities() {
    for mode in ["auto", "packet-up", "stream-up", "stream-one"] {
        let mut fixture = input(Protocol::Vless, "xhttp", Format::Clash);
        fixture.nodes[0].transport.path = "/xhttp/".into();
        fixture.nodes[0].transport.mode = mode.into();
        let value = native(fixture);
        assert_eq!(value["network"], "xhttp");
        assert_eq!(value["xhttp-opts"]["mode"], mode);
        assert_eq!(value["xhttp-opts"]["host"], "cdn.example.test");
        let mut fixture = input(Protocol::Vless, "xhttp", Format::Base64);
        fixture.nodes[0].transport.mode = mode.into();
        let output = render(fixture).unwrap();
        let uri = String::from_utf8(STANDARD.decode(output.content).unwrap()).unwrap();
        assert!(uri.contains("type=xhttp"));
        assert!(uri.contains(&format!("&mode={mode}")));
    }
    for format in [
        Format::SingBox,
        Format::Stash,
        Format::Surge,
        Format::QuantumultX,
        Format::Loon,
        Format::Surfboard,
        Format::Shadowrocket,
    ] {
        let out = render(input(Protocol::Vless, "xhttp", format)).unwrap();
        assert_eq!(out.count, 0);
        assert_eq!(out.warnings.len(), 1);
    }
    for protocol in [Protocol::Vmess, Protocol::Trojan] {
        assert_eq!(
            render(input(protocol, "xhttp", Format::Clash))
                .unwrap()
                .count,
            0
        );
        let out = render(input(protocol, "xhttp", Format::Base64)).unwrap();
        assert_eq!(out.count, 1);
    }
    let mut reality = input(Protocol::Vless, "xhttp", Format::Clash);
    reality.nodes[0].tls.reality_public_key = "public-key".into();
    reality.nodes[0].tls.server_name = "reality.example.test".into();
    reality.nodes[0].transport.path = "/xhttp/".into();
    assert_eq!(render(reality).unwrap().count, 1);
}

#[test]
fn xhttp_protocol_uri_and_reality_preserve_transport_and_security() {
    let render_copy = |f: &SubscriptionInput| {
        render(serde_json::from_value(serde_json::to_value(f).unwrap()).unwrap())
    };
    let mut vmess = input(Protocol::Vmess, "xhttp", Format::Base64);
    vmess.nodes[0].transport.mode = "stream-up".into();
    vmess.nodes[0].transport.extra = json!({"headers":{"X-Route":"main"},"xPaddingBytes":128});
    vmess.nodes[0].tls.alpn = vec!["h2".into()];
    let output = render(vmess).unwrap();
    let uri = String::from_utf8(STANDARD.decode(output.content).unwrap()).unwrap();
    let payload: Value = serde_json::from_slice(
        &STANDARD
            .decode(uri.trim().strip_prefix("vmess://").unwrap())
            .unwrap(),
    )
    .unwrap();
    assert_eq!(payload["net"], "xhttp");
    assert_eq!(payload["type"], "xhttp");
    assert_eq!(payload["mode"], "stream-up");
    assert_eq!(payload["alpn"], "h2");
    let extra: Value = serde_json::from_str(payload["extra"].as_str().unwrap()).unwrap();
    assert_eq!(extra["headers"]["X-Route"], "main");
    assert_eq!(extra["xPaddingBytes"], "128");
    for protocol in [Protocol::Vless, Protocol::Trojan] {
        let mut f = input(protocol, "xhttp", Format::Base64);
        f.nodes[0].tls.server_name = "reality.example.test".into();
        f.nodes[0].tls.reality_public_key = "public-key".into();
        f.nodes[0].tls.reality_short_id = "1234".into();
        let text =
            String::from_utf8(STANDARD.decode(render_copy(&f).unwrap().content).unwrap()).unwrap();
        assert!(text.contains("security=reality"));
        assert!(text.contains("fp=chrome"));
        assert!(text.contains("type=xhttp"));
        assert!(text.contains("sid=1234"));
        for transport in ["tcp", "xhttp"] {
            let mut clash: SubscriptionInput =
                serde_json::from_value(serde_json::to_value(&f).unwrap()).unwrap();
            clash.format = Format::Clash;
            clash.nodes[0].transport.kind = transport.into();
            clash.nodes[0].transport.path = "/proxy/".into();
            let result = render(clash).unwrap();
            if protocol == Protocol::Trojan && transport == "xhttp" {
                assert_eq!(result.count, 0);
            } else {
                let config: Value = serde_json::from_str(&result.content).unwrap();
                assert_eq!(
                    config["proxies"][0]["reality-opts"]["support-x25519mlkem768"],
                    true
                );
            }
        }
        f.nodes[0].flow = "xtls-rprx-vision".into();
        assert!(render_copy(&f).is_err());
        f.nodes[0].flow.clear();
        f.nodes[0].transport.extra = json!({"downloadSettings":download_fixture()});
        assert!(render_copy(&f).is_err());
        f.nodes[0].transport.extra = json!({});
        f.nodes[0].tls.alpn = vec!["h3".into()];
        assert!(render_copy(&f).is_err());
        f.nodes[0].tls.alpn.clear();
        f.nodes[0].tls.insecure = true;
        assert!(render_copy(&f).is_err());
        f.nodes[0].tls.insecure = false;
        f.nodes[0].protocol = Protocol::Vmess;
        assert!(render(f).is_err());
    }
}
#[test]
fn xhttp_query_is_preserved_only_in_formats_that_can_express_it() {
    let fixture = input(Protocol::Vless, "xhttp", Format::Clash);
    let out = render(fixture).unwrap();
    assert_eq!(out.count, 0);
    assert_eq!(out.warnings.len(), 1);
    let out = render(input(Protocol::Vless, "xhttp", Format::Base64)).unwrap();
    assert_eq!(out.count, 1);
    let uri = String::from_utf8(STANDARD.decode(out.content).unwrap()).unwrap();
    assert!(uri.contains("path=%2Fproxy%3Ftoken%3Done%2526two"));
}
#[test]
fn websocket_early_data_is_explicit_and_portable_uri_retains_path() {
    for protocol in [Protocol::Vmess, Protocol::Vless, Protocol::Trojan] {
        for format in [
            Format::Clash,
            Format::SingBox,
            Format::Base64,
            Format::Stash,
            Format::Surge,
            Format::QuantumultX,
            Format::Loon,
            Format::Surfboard,
            Format::Shadowrocket,
        ] {
            let mut fixture = input(protocol, "ws", format);
            if format == Format::SingBox {
                fixture.nodes[0].transport.path = "/proxy".into();
            }
            fixture.nodes[0].transport.max_early_data = 2048;
            fixture.nodes[0].transport.early_data_header_name = "Sec-WebSocket-Protocol".into();
            if matches!(format, Format::Clash | Format::SingBox) {
                let value = native(fixture);
                let opts = &value[if format == Format::Clash {
                    "ws-opts"
                } else {
                    "transport"
                }];
                assert_eq!(
                    opts[if format == Format::Clash {
                        "max-early-data"
                    } else {
                        "max_early_data"
                    }],
                    2048
                );
                assert_eq!(
                    opts[if format == Format::Clash {
                        "early-data-header-name"
                    } else {
                        "early_data_header_name"
                    }],
                    "Sec-WebSocket-Protocol"
                );
                assert_eq!(
                    opts["path"],
                    if format == Format::SingBox {
                        "/proxy"
                    } else {
                        "/proxy?token=one%26two"
                    }
                );
            } else {
                let output = render(fixture).unwrap();
                if format == Format::Base64 {
                    assert_eq!(output.count, 1);
                    let uri = String::from_utf8(STANDARD.decode(output.content).unwrap()).unwrap();
                    if protocol == Protocol::Vmess {
                        let value: Value = serde_json::from_slice(
                            &STANDARD.decode(uri.trim_start_matches("vmess://")).unwrap(),
                        )
                        .unwrap();
                        assert_eq!(value["path"], "/proxy?token=one%26two&ed=2048");
                    } else {
                        assert!(uri.contains("path=%2Fproxy%3Ftoken%3Done%2526two%26ed%3D2048"));
                    }
                } else {
                    assert_eq!(output.count, 0);
                    assert_eq!(output.warnings.len(), 1);
                }
            }
        }
    }
}
#[test]
fn websocket_query_is_not_encoded_as_path_in_singbox() {
    for early_data in [0, 2048] {
        let mut fixture = input(Protocol::Vless, "ws", Format::SingBox);
        fixture.nodes[0].transport.max_early_data = early_data;
        if early_data > 0 {
            fixture.nodes[0].transport.early_data_header_name = "Sec-WebSocket-Protocol".into();
        }
        let out = render(fixture).unwrap();
        assert_eq!(out.count, 0);
        assert_eq!(out.warnings.len(), 1);
    }
}
#[test]
fn incompatible_or_ambiguous_transport_fields_are_rejected() {
    for path in [
        "/upgrade?token=value",
        "/up%67rade",
        "/upgrade%2fpath",
        "/bad%",
    ] {
        let mut upgrade = input(Protocol::Vless, "httpupgrade", Format::Clash);
        upgrade.nodes[0].transport.path = path.into();
        assert!(render(upgrade).is_err());
    }
    let original = serde_json::to_value(input(Protocol::Vless, "ws", Format::Clash)).unwrap();
    for (field, patch) in [
        ("path", json!("/ws?%65d=2048")),
        ("path", json!("/ws?a=?b&ed=1")),
        ("path", json!("ws")),
        ("path", json!("/ws#fragment")),
        ("path", json!("/a b")),
        ("path", json!(format!("/{}", "界".repeat(800)))),
        ("host", json!("host.test:80/override")),
        ("host", json!("user@host.test")),
        ("mode", json!("stream-up")),
        ("mode", json!("")),
        ("service_name", json!("grpc-only")),
        ("max_early_data", json!(4097)),
        ("max_early_data", json!(-1)),
        ("max_early_data", json!(1.5)),
        ("max_early_data", json!(2048)),
        ("early_data_header_name", json!("Sec-WebSocket-Protocol")),
        ("extra", json!({"downloadSettings":{}})),
    ] {
        let mut value = original.clone();
        value["nodes"][0]["transport"][field] = patch;
        let result = serde_json::from_value::<SubscriptionInput>(value)
            .map_err(|e| e.to_string())
            .and_then(render);
        assert!(result.is_err(), "{field}");
    }
    for kind in ["tcp", "grpc", "httpupgrade", "xhttp"] {
        let mut fixture = input(Protocol::Vless, kind, Format::Clash);
        fixture.nodes[0].transport.max_early_data = 2048;
        fixture.nodes[0].transport.early_data_header_name = "Sec-WebSocket-Protocol".into();
        assert!(render(fixture).is_err());
    }
}
