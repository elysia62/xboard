use crate::protocol::{ss2022_key_length, ss2022_user_key, validate_ss2022_server_key};
use crate::{CoreResult, model::*};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use percent_encoding::{NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};
use serde_json::{Value, json};

fn encode(value: &str) -> String {
    utf8_percent_encode(value, NON_ALPHANUMERIC).to_string()
}
fn label(n: &Node) -> String {
    // INI formats cannot quote arbitrary separators. IDs keep duplicate names unique.
    let sanitized = n
        .name
        .chars()
        .map(|c| {
            if c.is_control() || ",=[];#\"\\".contains(c) {
                ' '
            } else {
                c
            }
        })
        .collect::<String>()
        .replace("//", " ");
    let name = match sanitized.trim() {
        "" => "Node",
        name => name,
    };
    if n.information_row {
        return format!("{}{name}", n.display_prefix);
    }
    format!("{}{name} ({})", n.display_prefix, n.id)
}
fn authority(n: &Node) -> String {
    if n.host.contains(':') {
        format!("[{}]:{}", n.host.trim_matches(['[', ']']), n.port)
    } else {
        format!("{}:{}", n.host, n.port)
    }
}

fn duration_seconds(value: &str) -> CoreResult<u32> {
    let digits = value
        .strip_suffix('s')
        .ok_or("Duration requires whole seconds with an s suffix")?;
    if digits.is_empty() || digits.starts_with('0') || !digits.bytes().all(|v| v.is_ascii_digit()) {
        return Err("Duration must be a canonical integer between 1s and 86400s".into());
    }
    let seconds = digits
        .parse::<u32>()
        .map_err(|_| "Duration exceeds its limit")?;
    if seconds > 86400 {
        return Err("Duration must be between 1s and 86400s".into());
    }
    Ok(seconds)
}

fn validate(n: &Node) -> CoreResult<()> {
    crate::basic_proxies::validate(n)?;
    crate::hysteria2::ranges(&n.hysteria2)?;
    crate::multiplex::validate(n)?;
    crate::sip003::validate(&n.sip003)?;
    if n.sip003.enabled && n.protocol != Protocol::Shadowsocks {
        return Err("SIP003 requires Shadowsocks".into());
    }
    if n.sip003.enabled && n.cipher == "aes-192-gcm" {
        return Err(
            "AES-192-GCM requires a Sing-box node, whose inbound does not support SIP003".into(),
        );
    }
    crate::advanced_tls::validate_vless_encryption(&n.encryption)?;
    if n.encryption != "none" && n.protocol != Protocol::Vless {
        return Err("VLESS Encryption requires a VLESS node".into());
    }
    if n.tls.ech.enabled {
        if !n.tls.enabled
            || n.tls.insecure
            || !n.tls.reality_public_key.is_empty()
            || !matches!(
                n.protocol,
                Protocol::Vmess
                    | Protocol::Vless
                    | Protocol::Trojan
                    | Protocol::Anytls
                    | Protocol::Hysteria2
                    | Protocol::Tuic
                    | Protocol::Http
            )
            || !crate::advanced_tls::domain_name(&n.tls.server_name)
        {
            return Err("ECH requires a supported protocol, verified TLS, an explicit SNI DNS name and no Reality".into());
        }
        if !n.tls.ech.query_server_name.is_empty()
            && !crate::advanced_tls::domain_name(&n.tls.ech.query_server_name)
        {
            return Err("ECH query_server_name must be an ASCII DNS name".into());
        }
        if !n.tls.ech.config.is_empty() {
            crate::advanced_tls::normalize_ech_config(&n.tls.ech.config)?;
        }
    } else if n.tls.ech != Ech::default() {
        return Err("Disabled ECH must not retain configuration".into());
    }
    if n.tls.alpn.len() > 3
        || n.tls
            .alpn
            .iter()
            .any(|v| !["h2", "http/1.1", "h3"].contains(&v.as_str()))
    {
        return Err("Unsupported ALPN value".into());
    }
    if ![
        "", "chrome", "firefox", "safari", "edge", "random", "ios", "qq",
    ]
    .contains(&n.tls.fingerprint.as_str())
    {
        return Err("Unsupported TLS fingerprint".into());
    }
    if !n.tls.fingerprint.is_empty()
        && (!n.tls.enabled
            || !matches!(
                n.protocol,
                Protocol::Vmess | Protocol::Vless | Protocol::Trojan | Protocol::Anytls
            ))
    {
        return Err("TLS fingerprints require TLS on VMess, VLESS, Trojan or AnyTLS".into());
    }
    if n.tls.fingerprint == "qq" && (n.tls.ech.enabled || !n.tls.reality_public_key.is_empty()) {
        return Err("The QQ TLS fingerprint is incompatible with ECH and Reality".into());
    }
    if n.host.is_empty()
        || n.host.len() > 253
        || n.port == 0
        || n.host
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || ",/=?#@;".contains(c))
    {
        return Err(format!("Invalid host/port for node {}", n.id));
    }
    validate_transport(n)?;
    for s in [
        &n.tls.server_name,
        &n.transport.host,
        &n.transport.path,
        &n.transport.service_name,
        &n.flow,
        &n.tls.reality_public_key,
        &n.tls.reality_short_id,
    ] {
        if s.len() > 2048 || s.chars().any(char::is_control) {
            return Err("Invalid protocol field".into());
        }
    }
    if n.protocol == Protocol::Shadowsocks
        && ![
            "aes-128-gcm",
            "aes-192-gcm",
            "aes-256-gcm",
            "chacha20-ietf-poly1305",
            "2022-blake3-aes-128-gcm",
            "2022-blake3-aes-256-gcm",
        ]
        .contains(&n.cipher.as_str())
    {
        return Err("Unsupported Shadowsocks cipher".into());
    }
    if n.protocol == Protocol::Shadowsocks && n.tls.enabled {
        return Err("Native Shadowsocks does not support TLS".into());
    }
    if n.protocol == Protocol::Shadowsocks && ss2022_key_length(&n.cipher).is_some() {
        validate_ss2022_server_key(&n.cipher, &n.ss2022.server_key)?;
    } else if n.ss2022 != Ss2022::default() {
        return Err("SS2022 settings require an SS2022 AES Shadowsocks node".into());
    }
    if n.protocol != Protocol::Hysteria2 && n.hysteria2 != Hysteria2Settings::default() {
        return Err("Hysteria 2 settings require a Hysteria 2 node".into());
    }
    if n.hysteria2.up_mbps > 100_000 || n.hysteria2.down_mbps > 100_000 {
        return Err("Hysteria 2 bandwidth exceeds 100000 Mbps".into());
    }
    if n.hysteria2.obfs.enabled {
        if n.hysteria2.obfs.password.trim().is_empty()
            || n.hysteria2.obfs.password.len() > 256
            || n.hysteria2.obfs.password.chars().any(char::is_control)
        {
            return Err("Hysteria 2 obfuscation password must be nonblank, at most 256 UTF-8 bytes, without control characters".into());
        }
    } else if !n.hysteria2.obfs.password.is_empty() {
        return Err("Disabled Hysteria 2 obfuscation must not contain a password".into());
    }
    if !["bbr", "cubic", "new_reno"].contains(&n.tuic.congestion_control.as_str())
        || !["native", "quic"].contains(&n.tuic.udp_relay_mode.as_str())
    {
        return Err("Unsupported TUIC congestion control or UDP relay mode".into());
    }
    if n.protocol != Protocol::Tuic && n.tuic != TuicSettings::default() {
        return Err("TUIC settings require a TUIC node".into());
    }
    duration_seconds(&n.tuic.heartbeat)?;
    duration_seconds(&n.anytls.idle_session_check_interval)?;
    duration_seconds(&n.anytls.idle_session_timeout)?;
    if n.anytls.min_idle_session > 1024 {
        return Err("AnyTLS min_idle_session must not exceed 1024".into());
    }
    if n.protocol != Protocol::Anytls && n.anytls != AnytlsSettings::default() {
        return Err("AnyTLS settings require an AnyTLS node".into());
    }
    if matches!(
        n.protocol,
        Protocol::Shadowsocks
            | Protocol::Hysteria2
            | Protocol::Tuic
            | Protocol::Anytls
            | Protocol::Naive
    ) && !["", "tcp"].contains(&n.transport.kind.as_str())
    {
        return Err("Protocol does not support this transport".into());
    }
    if !n.flow.is_empty()
        && (!n.tls.enabled
            || n.protocol != Protocol::Vless
            || !["", "tcp"].contains(&n.transport.kind.as_str()))
    {
        return Err("Vision requires VLESS with TCP and TLS".into());
    }
    if !n.tls.reality_public_key.is_empty()
        && (!n.tls.enabled
            || n.tls.insecure
            || !matches!(n.protocol, Protocol::Vless | Protocol::Trojan)
            || !["", "tcp", "xhttp"].contains(&n.transport.kind.as_str())
            || !crate::advanced_tls::domain_name(&n.tls.server_name))
    {
        return Err(
            "Reality requires VLESS/Trojan, TCP/XHTTP, verified TLS and an explicit SNI domain"
                .into(),
        );
    }
    if matches!(
        n.protocol,
        Protocol::Trojan
            | Protocol::Hysteria2
            | Protocol::Tuic
            | Protocol::Anytls
            | Protocol::Naive
    ) && !n.tls.enabled
    {
        return Err("Protocol requires TLS".into());
    }
    if n.protocol == Protocol::Naive
        && (n.tls.insecure || !n.tls.alpn.is_empty() || !n.tls.fingerprint.is_empty())
    {
        return Err(
            "Naive uses Chromium TLS; insecure, custom ALPN and uTLS fingerprint are unsupported"
                .into(),
        );
    }
    Ok(())
}

fn validate_transport(n: &Node) -> CoreResult<()> {
    let t = &n.transport;
    if !["", "tcp", "ws", "grpc", "httpupgrade", "xhttp", "h2"].contains(&t.kind.as_str()) {
        return Err("Unsupported transport".into());
    }
    if t.path.encode_utf16().count() > 1024
        || t.path.len() > 2048
        || t.host.encode_utf16().count() > 253
        || t.service_name.encode_utf16().count() > 128
    {
        return Err("Transport field exceeds its size limit".into());
    }
    if ["ws", "httpupgrade", "xhttp", "h2"].contains(&t.kind.as_str()) {
        if !t.path.starts_with('/')
            || t.path
                .chars()
                .any(|c| c.is_whitespace() || c == '\u{feff}' || c == '#')
        {
            return Err(
                "HTTP transport path must start with / and exclude whitespace or fragments".into(),
            );
        }
        if t.host.len() > 253
            || t.host
                .chars()
                .any(|c| c.is_whitespace() || c == '\u{feff}' || ",\\/=?#@;".contains(c))
        {
            return Err("Invalid HTTP transport Host".into());
        }
    }
    if t.kind == "h2" {
        if !matches!(
            n.protocol,
            Protocol::Vmess | Protocol::Vless | Protocol::Trojan
        ) || !n.tls.enabled
            || !n.flow.is_empty()
            || n.encryption != "none"
            || !n.tls.reality_public_key.is_empty()
            || !n.tls.reality_short_id.is_empty()
            || (!n.tls.alpn.is_empty() && n.tls.alpn != ["h2"])
        {
            return Err(
                "H2 requires VMess/VLESS/Trojan with TLS, default or h2 ALPN, no Reality, Vision or VLESS Encryption"
                    .into(),
            );
        }
        if !t.host.is_empty() || t.path.contains(['?', '%']) {
            return Err(
                "H2 uses hosts instead of host; its path cannot contain a query or percent escapes"
                    .into(),
            );
        }
        if t.hosts.len() > 16 {
            return Err("H2 accepts at most 16 Hosts".into());
        }
        let mut hosts = std::collections::HashSet::new();
        for host in &t.hosts {
            if host.is_empty()
                || host.len() > 253
                || host.chars().any(|c| {
                    c.is_control()
                        || c.is_whitespace()
                        || c == '\u{feff}'
                        || ",\\/=?#@;".contains(c)
                })
                || !hosts.insert(host.to_ascii_lowercase())
            {
                return Err("H2 Hosts must be valid, unique HTTP host names".into());
            }
        }
    } else if !t.hosts.is_empty() {
        return Err("Transport hosts is valid only for H2".into());
    }
    if t.kind == "ws"
        && t.path.split_once('?').is_some_and(|(_, query)| {
            query.split('&').any(|pair| {
                let key = pair.split_once('=').map_or(pair, |(key, _)| key);
                percent_decode_str(key).decode_utf8_lossy() == "ed"
            })
        })
    {
        return Err("Use explicit early data fields instead of an ed path query".into());
    }
    if t.kind == "httpupgrade" && t.path.contains(['?', '%']) {
        return Err("HTTPUpgrade path cannot contain a query or percent escapes: supported client/server cores disagree on their semantics".into());
    }
    if t.max_early_data > 4096
        || (t.max_early_data > 0
            && (t.kind != "ws" || t.early_data_header_name != "Sec-WebSocket-Protocol"))
        || (t.max_early_data == 0 && !t.early_data_header_name.is_empty())
    {
        return Err("WebSocket early data requires 1..4096 bytes and Sec-WebSocket-Protocol; disabled uses 0 and no header".into());
    }
    if !["auto", "packet-up", "stream-up", "stream-one"].contains(&t.mode.as_str())
        || (t.kind != "xhttp" && t.mode != "auto")
    {
        return Err("XHTTP mode is valid only for XHTTP".into());
    }
    if t.kind != "grpc" && !t.service_name.is_empty() {
        return Err("gRPC service_name is valid only for gRPC".into());
    }
    if t.kind == "xhttp"
        && !matches!(
            n.protocol,
            Protocol::Vless | Protocol::Vmess | Protocol::Trojan
        )
    {
        return Err("XHTTP is supported only for VMess, VLESS and Trojan".into());
    }
    if t.kind == "xhttp" {
        let reality = !n.tls.reality_public_key.is_empty();
        if reality && t.extra.get("downloadSettings").is_some() {
            return Err("Reality XHTTP does not support independent download settings".into());
        }
        if (reality || n.protocol != Protocol::Vless)
            && (n.tls.insecure || n.tls.alpn.iter().any(|value| value != "h2"))
        {
            return Err(
                "VMess/Trojan or Reality XHTTP requires verified TLS and h2 or default ALPN".into(),
            );
        }
        if n.protocol != Protocol::Vless && n.tls.ech.enabled {
            return Err("VMess/Trojan XHTTP URI cannot express ECH".into());
        }
    }
    if t.kind != "xhttp" && t.extra != json!({}) {
        return Err("XHTTP extra is valid only for XHTTP".into());
    }
    if t.mode == "stream-one" && t.extra.get("downloadSettings").is_some() {
        return Err("XHTTP stream-one cannot use an independent download connection".into());
    }
    Ok(())
}

/// The portable URI representation uses Xray's path convention for header early data.
fn uri_transport_path(n: &Node) -> String {
    if n.transport.max_early_data == 0 {
        return n.transport.path.clone();
    }
    let separator = if n.transport.path.contains('?') {
        if n.transport.path.ends_with(['?', '&']) {
            ""
        } else {
            "&"
        }
    } else {
        "?"
    };
    format!(
        "{}{separator}ed={}",
        n.transport.path, n.transport.max_early_data
    )
}

fn extended_supported(format: Format, n: &Node) -> bool {
    if n.protocol == Protocol::Naive {
        return false;
    }
    if format == Format::Shadowrocket {
        // Shadowrocket consumes standard URI subscriptions; keep the same capability checks.
        return supported(Format::Base64, n);
    }
    if format == Format::Stash {
        return true;
    }
    if [
        &n.tls.server_name,
        &n.transport.host,
        &n.transport.path,
        &n.transport.service_name,
        &n.hysteria2.obfs.password,
        &n.host,
        &n.flow,
        &n.tls.reality_public_key,
        &n.tls.reality_short_id,
    ]
    .iter()
    .any(|s| s.contains([',', ';', '[', ']', '"', '\'', '#']))
    {
        return false;
    }
    if format == Format::Surfboard {
        return matches!(
            n.protocol,
            Protocol::Shadowsocks | Protocol::Vmess | Protocol::Trojan | Protocol::Anytls
        ) && n.tls.reality_public_key.is_empty()
            && n.tls.fingerprint.is_empty()
            && n.tls.alpn.is_empty()
            && (matches!(n.transport.kind.as_str(), "" | "tcp")
                || (n.protocol == Protocol::Vmess && n.transport.kind == "ws"));
    }
    // Loon INI has no documented upload-bandwidth or TUIC options in this contract.
    if n.protocol == Protocol::Tuic
        || (n.protocol == Protocol::Hysteria2 && n.hysteria2.up_mbps != 0)
    {
        return false;
    }
    if !n.tls.fingerprint.is_empty()
        && ![
            "chrome",
            "safari",
            "safari-ios18",
            "safari-ios-26",
            "chrome147",
        ]
        .contains(&n.tls.fingerprint.as_str())
    {
        return false;
    }
    true
}

fn supported(format: Format, n: &Node) -> bool {
    // Mihomo 1.19.34 VLESS H2 fails UDP against Sing-box 1.14.6 with both
    // XUDP and packetaddr. Trojan has no H2 implementation in that client.
    if n.transport.kind == "h2"
        && !(format == Format::SingBox
            || (format == Format::Clash && n.protocol == Protocol::Vmess))
    {
        return false;
    }
    if n.cipher == "aes-192-gcm"
        && n.protocol == Protocol::Shadowsocks
        && !matches!(
            format,
            Format::Clash | Format::SingBox | Format::Base64 | Format::Shadowsocks
        )
    {
        return false;
    }
    if matches!(n.tls.fingerprint.as_str(), "ios" | "qq")
        && !matches!(format, Format::Clash | Format::SingBox | Format::Base64)
    {
        return false;
    }
    if ((n.protocol == Protocol::Tuic && (n.tuic.heartbeat != "10s" || n.tuic.zero_rtt_handshake))
        || (n.protocol == Protocol::Anytls && n.anytls != AnytlsSettings::default()))
        && !matches!(format, Format::Clash | Format::SingBox)
    {
        return false;
    }
    if !crate::multiplex::supported(n, format) {
        return false;
    }
    if n.protocol == Protocol::Hysteria2
        && !n.hysteria2.ports.is_empty()
        && !matches!(format, Format::Clash | Format::SingBox)
        && !(format == Format::Base64 && n.hysteria2.hop_interval == 30)
    {
        return false;
    }
    if format == Format::Shadowsocks {
        return crate::sip008::supported(n);
    }
    if n.tls.ech.enabled {
        // Mihomo's HTTP outbound has no ECH option. Its TUIC outbound parses
        // ech-opts without applying them to the QUIC dialer's TLS configuration.
        if matches!(n.protocol, Protocol::Http | Protocol::Tuic) && format != Format::SingBox {
            return false;
        }
        if !matches!(format, Format::Clash | Format::SingBox) {
            return false;
        }
    }
    if matches!(n.protocol, Protocol::Socks | Protocol::Http) {
        let independent_sni =
            !n.tls.server_name.is_empty() && !n.tls.server_name.eq_ignore_ascii_case(&n.host);
        if matches!(format, Format::Loon | Format::Surfboard) {
            return false;
        }
        if n.protocol == Protocol::Socks {
            return match format {
                Format::SingBox | Format::Base64 | Format::Shadowrocket => !n.tls.enabled,
                Format::Clash | Format::Stash => !n.tls.enabled || !independent_sni,
                Format::Surge | Format::QuantumultX => {
                    !n.tls.server_name.contains([',', ';', '[', ']', '"', '\''])
                }
                _ => false,
            };
        }
        return match format {
            Format::Clash | Format::SingBox | Format::Base64 => true,
            Format::Stash => !n.tls.enabled || !independent_sni,
            Format::Surge | Format::QuantumultX => {
                !n.tls.server_name.contains([',', ';', '[', ']', '"', '\''])
            }
            _ => false,
        };
    }
    // Mihomo only implements XHTTP on its VLESS outbound; other protocols
    // otherwise silently become raw TCP. Preserve them only in the Xray URI.
    if n.transport.kind == "xhttp" && n.protocol != Protocol::Vless && format != Format::Base64 {
        return false;
    }
    if n.protocol == Protocol::Trojan
        && !n.tls.reality_public_key.is_empty()
        && !matches!(format, Format::Clash | Format::Base64)
    {
        return false;
    }
    if n.sip003.enabled && !matches!(format, Format::Clash | Format::SingBox | Format::Base64) {
        return false;
    }
    if n.encryption != "none" && !matches!(format, Format::Clash | Format::Base64) {
        return false;
    }
    // These clients have no verified equivalent for the new transport settings.
    // Reject before generic profile support can accidentally emit a plain TCP/WS proxy.
    if n.transport.kind == "xhttp" && !matches!(format, Format::Clash | Format::Base64) {
        return false;
    }
    // Mihomo 1.19's XHTTP treats '?' as a literal path character; Xray splits
    // path/query. Its JSON has no equivalent field for the Xray query string.
    if n.transport.kind == "xhttp"
        && format == Format::Clash
        && (n.transport.path.contains('?') || !crate::xhttp::clash_supported(&n.transport.extra))
    {
        return false;
    }
    // sing-box URLSetPath does not split queries: '/ws?a=b' is sent as
    // '/ws%3Fa=b'. Its WebSocket transport exposes no separate RawQuery field.
    if n.transport.kind == "ws" && format == Format::SingBox && n.transport.path.contains('?') {
        return false;
    }
    if n.transport.kind == "httpupgrade"
        && !matches!(format, Format::Clash | Format::SingBox | Format::Base64)
    {
        return false;
    }
    if n.transport.max_early_data > 0
        && !matches!(format, Format::Clash | Format::SingBox | Format::Base64)
    {
        return false;
    }
    if matches!(
        format,
        Format::Loon | Format::Surfboard | Format::Stash | Format::Shadowrocket
    ) {
        return extended_supported(format, n);
    }
    if n.protocol == Protocol::Naive {
        // Share URI has no standardized independent SNI field. Native JSON retains it.
        return format == Format::SingBox
            || (format == Format::Base64
                && (n.tls.server_name.is_empty()
                    || n.tls.server_name.eq_ignore_ascii_case(&n.host)));
    }
    if n.protocol == Protocol::Anytls
        && ((matches!(format, Format::Base64 | Format::QuantumultX | Format::Surge)
            && !n.tls.fingerprint.is_empty())
            || (matches!(format, Format::Base64 | Format::QuantumultX) && !n.tls.alpn.is_empty()))
    {
        return false;
    }

    if matches!(format, Format::Surge | Format::QuantumultX)
        && n.protocol == Protocol::Shadowsocks
        && ss2022_key_length(&n.cipher).is_some()
    {
        return false;
    }
    // INI resources have no portable escape for a comma in a field value.
    if matches!(format, Format::Surge | Format::QuantumultX)
        && [&n.tls.server_name, &n.transport.host, &n.transport.path]
            .iter()
            .any(|s| s.contains([',', ';', '[', ']']))
    {
        return false;
    }
    match format {
        Format::Clash | Format::SingBox | Format::Base64 => true,
        // Conservative baseline: never silently downgrade Reality or unsupported transports.
        Format::Surge => {
            matches!(
                n.protocol,
                Protocol::Shadowsocks | Protocol::Trojan | Protocol::Anytls
            ) && ["", "tcp"].contains(&n.transport.kind.as_str())
                && n.tls.reality_public_key.is_empty()
        }
        Format::QuantumultX => {
            matches!(
                n.protocol,
                Protocol::Shadowsocks | Protocol::Trojan | Protocol::Vmess | Protocol::Anytls
            ) && n.transport.kind != "grpc"
                && n.tls.reality_public_key.is_empty()
        }
        _ => unreachable!(),
    }
}

pub fn render(mut input: SubscriptionInput) -> CoreResult<SubscriptionOutput> {
    // Each client selects its own template before rendering the shared Clash wire format.
    if input.format == Format::ClashMeta {
        input.format = Format::Clash;
    }
    if input.nodes.len() > 2000 || input.include.len() > 20 || input.exclude.len() > 20 {
        return Err("Subscription limit exceeded".into());
    }
    if input.credential.is_empty()
        || input.credential.len() > 128
        || !input
            .credential
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Err("Invalid user credential".into());
    }
    if let Some(template) = &input.template {
        crate::template::validate_template(input.format, template)?;
    }
    let mut selected = Vec::new();
    let mut warnings = Vec::new();
    let mut filtered = 0;
    for node in &mut input.nodes {
        node.transport.extra = crate::xhttp::normalize_extra(&node.transport.extra)?;
    }
    for n in &input.nodes {
        validate(n)?;
        if n.protocol == Protocol::Shadowsocks && ss2022_key_length(&n.cipher).is_some() {
            ss2022_user_key(&n.cipher, &input.credential)?;
        }
        let haystack = format!("{} {}", n.name, n.tags.join(" ")).to_lowercase();
        if (!input.types.is_empty() && !input.types.contains(&n.protocol))
            || (!input.include.is_empty()
                && !input
                    .include
                    .iter()
                    .any(|v| haystack.contains(&v.to_lowercase())))
            || input
                .exclude
                .iter()
                .any(|v| haystack.contains(&v.to_lowercase()))
        {
            filtered += 1;
            continue;
        }
        let ech_dns_supported = !n.tls.ech.enabled
            || !n.tls.ech.config.is_empty()
            || match input.format {
                Format::SingBox => input.template.as_ref().is_some_and(|t| {
                    let tag = t
                        .pointer("/route/default_domain_resolver")
                        .and_then(Value::as_str);
                    t.pointer("/dns/servers")
                        .and_then(Value::as_array)
                        .is_some_and(|servers| {
                            servers.iter().any(|s| {
                                tag.is_some()
                                    && s.get("tag").and_then(Value::as_str) == tag
                                    && matches!(
                                        s.get("type").and_then(Value::as_str),
                                        Some("udp" | "tcp" | "tls" | "https")
                                    )
                            })
                        })
                }),
                Format::Clash => input.template.as_ref().is_some_and(|t| {
                    t.pointer("/dns/enable") == Some(&json!(true))
                        && t.pointer("/dns/nameserver").is_some()
                }),
                _ => false,
            };
        if supported(input.format, n) && ech_dns_supported {
            if n.protocol == Protocol::Naive
                && !(1..=9_007_199_254_740_991).contains(&input.user_id)
            {
                return Err("Naive authentication requires a positive user ID".into());
            }
            selected.push(n);
        } else {
            warnings.push(if n.transport.kind == "h2" && input.format == Format::Clash && n.protocol == Protocol::Vless {
                format!("Node {}: Mihomo VLESS H2 is excluded because UDP interoperability with the supported Sing-box server failed; use Sing-box", n.id)
            } else {
                format!("Node {} is unsupported by this client profile", n.id)
            });
        }
    }
    let c = &input.credential;
    // An empty result is not a usable proxy configuration. Never synthesize a
    // DIRECT-only profile when filters or client capabilities remove all nodes.
    if selected.is_empty() {
        return Ok(SubscriptionOutput {
            content: String::new(),
            content_type: "text/plain".into(),
            count: 0,
            warnings,
        });
    }
    let real_count = selected.len();
    if input.information_labels.len() > 3
        || input
            .information_labels
            .iter()
            .any(|s| s.len() > 192 || s.chars().any(char::is_control))
    {
        return Err("Invalid subscription information".into());
    }
    // SIP008 exposes usage in the envelope and requires a unique persistent
    // UUID for every real server. Other formats can display informational rows.
    if filtered > 0 && input.format != Format::Shadowsocks {
        input
            .information_labels
            .push(format!("过滤掉{filtered}条线路"));
    }
    let mut presented = Vec::new();
    if input.show_protocol
        || (!input.information_labels.is_empty() && input.format != Format::Shadowsocks)
    {
        if input.format != Format::Shadowsocks {
            for title in &input.information_labels {
                let mut node = (*selected[0]).clone();
                node.name.clone_from(title);
                node.information_row = true;
                presented.push(node);
            }
        }
        presented.extend(selected.iter().map(|node| (**node).clone()));
        if input.show_protocol {
            for node in &mut presented {
                node.display_prefix = match node.protocol {
                    Protocol::Vless => "[vless]",
                    Protocol::Vmess => "[vmess]",
                    Protocol::Trojan => "[trojan]",
                    Protocol::Shadowsocks => "[ss]",
                    Protocol::Tuic => "[tuic]",
                    Protocol::Socks => "[socks]",
                    Protocol::Anytls => "[anytls]",
                    Protocol::Hysteria2 => "[Hy2]",
                    Protocol::Http | Protocol::Naive => "",
                };
            }
        }
        selected = presented.iter().collect();
    }
    let content = match input.format {
        Format::Shadowsocks => crate::sip008::render(&selected, c)?,
        Format::Clash | Format::SingBox | Format::Stash => {
            let names = selected
                .iter()
                .map(|n| {
                    (
                        label(n),
                        format!("{} {}", n.name, n.tags.join(" ")).to_lowercase(),
                    )
                })
                .collect::<Vec<_>>();
            let nodes = selected
                .iter()
                .map(|n| {
                    if input.format == Format::Stash {
                        let mut proxy = clash(n, c);
                        if n.protocol == Protocol::Tuic {
                            proxy["version"] = json!(5);
                            proxy.as_object_mut().unwrap().remove("heartbeat-interval");
                            proxy.as_object_mut().unwrap().remove("reduce-rtt");
                        }
                        if n.protocol == Protocol::Anytls {
                            for field in [
                                "idle-session-check-interval",
                                "idle-session-timeout",
                                "min-idle-session",
                            ] {
                                proxy.as_object_mut().unwrap().remove(field);
                            }
                        }
                        if n.protocol == Protocol::Vless {
                            proxy.as_object_mut().unwrap().remove("servername");
                            proxy["sni"] = json!(n.tls.server_name);
                        }
                        proxy
                    } else if input.format == Format::Clash {
                        clash(n, c)
                    } else {
                        singbox(n, c, input.user_id)
                    }
                })
                .collect();
            // JSON is a YAML 1.2 subset. The template never supplies generated proxies or credentials.
            let profile =
                crate::template::assemble(input.format, input.template.as_ref(), nodes, &names)?;
            serde_json::to_string_pretty(&profile).map_err(|e| e.to_string())?
        }
        Format::Surge | Format::Surfboard => {
            let names = selected
                .iter()
                .map(|n| {
                    (
                        label(n),
                        format!("{} {}", n.name, n.tags.join(" ")).to_lowercase(),
                    )
                })
                .collect::<Vec<_>>();
            crate::template::surge::assemble(
                input.format,
                input.template.as_ref(),
                selected
                    .iter()
                    .map(|n| {
                        if input.format == Format::Surfboard {
                            surfboard(n, c)
                        } else {
                            surge(n, c)
                        }
                    })
                    .collect(),
                &names,
            )?
        }
        Format::ClashMeta => unreachable!("normalized before rendering"),
        Format::QuantumultX => STANDARD.encode(
            selected
                .iter()
                .map(|n| quantumult(n, c))
                .collect::<Vec<_>>()
                .join("\n")
                + "\n",
        ),
        Format::Base64 | Format::Shadowrocket => STANDARD.encode(
            selected
                .iter()
                .map(|n| {
                    if input.format == Format::Shadowrocket {
                        shadowrocket(n, c, input.user_id)
                    } else {
                        uri(n, c, input.user_id)
                    }
                })
                .collect::<Vec<_>>()
                .join("\n"),
        ),
        Format::Loon => {
            selected
                .iter()
                .map(|n| loon(n, c))
                .collect::<Vec<_>>()
                .join("\n")
                + "\n"
        }
    };
    Ok(SubscriptionOutput {
        content,
        content_type: match input.format {
            Format::Clash | Format::Stash => "application/yaml",
            Format::SingBox | Format::Shadowsocks => "application/json",
            _ => "text/plain",
        }
        .into(),
        count: real_count,
        warnings,
    })
}

fn password(n: &Node, credential: &str) -> String {
    if n.protocol == Protocol::Shadowsocks && ss2022_key_length(&n.cipher).is_some() {
        // render validates the cipher, server key and UUID before any formatter runs.
        format!(
            "{}:{}",
            n.ss2022.server_key,
            ss2022_user_key(&n.cipher, credential).expect("validated SS2022 credential")
        )
    } else {
        credential.into()
    }
}

fn clash(n: &Node, c: &str) -> Value {
    let kind = match n.protocol {
        Protocol::Shadowsocks => "ss",
        Protocol::Vmess => "vmess",
        Protocol::Vless => "vless",
        Protocol::Trojan => "trojan",
        Protocol::Hysteria2 => "hysteria2",
        Protocol::Tuic => "tuic",
        Protocol::Anytls => "anytls",
        Protocol::Socks => "socks5",
        Protocol::Http => "http",
        Protocol::Naive => unreachable!("Naive is unsupported by Clash"),
    };
    let mut v = json!({"name":label(n),"type":kind,"server":n.host,"port":n.port,"udp":true});
    if n.multiplex.enabled {
        v["smux"] = crate::multiplex::outbound(&n.multiplex, true);
    }
    if matches!(n.protocol, Protocol::Socks | Protocol::Http) {
        v["username"] = json!(c);
        v["password"] = json!(c);
    }
    if n.protocol == Protocol::Http {
        v.as_object_mut().unwrap().remove("udp");
    }
    if matches!(
        n.protocol,
        Protocol::Vmess | Protocol::Vless | Protocol::Tuic
    ) {
        v["uuid"] = json!(c);
    }
    if matches!(
        n.protocol,
        Protocol::Shadowsocks
            | Protocol::Trojan
            | Protocol::Hysteria2
            | Protocol::Tuic
            | Protocol::Anytls
            | Protocol::Naive
    ) {
        v["password"] = json!(password(n, c));
    }
    if n.protocol == Protocol::Vmess {
        v["alterId"] = json!(0);
        v["cipher"] = json!("auto");
    }
    if n.protocol == Protocol::Shadowsocks {
        v["cipher"] = json!(n.cipher);
        if n.sip003.enabled {
            v["plugin"] = json!("v2ray-plugin");
            v["plugin-opts"] = crate::sip003::clash(&n.sip003);
        }
    }
    if n.protocol == Protocol::Vless && !n.flow.is_empty() {
        v["flow"] = json!(n.flow);
    }
    if n.protocol == Protocol::Vless && n.encryption != "none" {
        v["encryption"] = json!(n.encryption);
    }
    if n.protocol == Protocol::Tuic {
        v["congestion-controller"] = json!(n.tuic.congestion_control);
        v["udp-relay-mode"] = json!(n.tuic.udp_relay_mode);
        v["heartbeat-interval"] =
            json!(duration_seconds(&n.tuic.heartbeat).expect("validated duration") * 1000);
        v["reduce-rtt"] = json!(n.tuic.zero_rtt_handshake);
        v["alpn"] = json!(["h3"]);
    }
    if n.protocol == Protocol::Anytls {
        v["idle-session-check-interval"] = json!(
            duration_seconds(&n.anytls.idle_session_check_interval).expect("validated duration")
        );
        v["idle-session-timeout"] =
            json!(duration_seconds(&n.anytls.idle_session_timeout).expect("validated duration"));
        v["min-idle-session"] = json!(n.anytls.min_idle_session);
    }
    if n.protocol == Protocol::Hysteria2 {
        if !n.hysteria2.ports.is_empty() {
            v["ports"] = json!(crate::hysteria2::ports(&n.hysteria2, '-').join(","));
            v["hop-interval"] = json!(n.hysteria2.hop_interval);
        }
        if n.hysteria2.obfs.enabled {
            v["obfs"] = json!("salamander");
            v["obfs-password"] = json!(n.hysteria2.obfs.password);
        }
        if n.hysteria2.up_mbps > 0 {
            v["up"] = json!(n.hysteria2.up_mbps);
        }
        if n.hysteria2.down_mbps > 0 {
            v["down"] = json!(n.hysteria2.down_mbps);
        }
    }
    if n.tls.enabled {
        if matches!(
            n.protocol,
            Protocol::Vmess | Protocol::Vless | Protocol::Socks | Protocol::Http
        ) {
            v["tls"] = json!(true);
        }
        v[if matches!(n.protocol, Protocol::Vmess | Protocol::Vless) {
            "servername"
        } else {
            "sni"
        }] = json!(n.tls.server_name);
        // SOCKS has no independent SNI field; capability checks require the
        // configured SNI to match Server, which is what Mihomo sends.
        if n.protocol == Protocol::Socks {
            v.as_object_mut().unwrap().remove("sni");
        }
        v["skip-cert-verify"] = json!(n.tls.insecure);
        if n.tls.ech.enabled {
            let mut ech = json!({"enable":true});
            if !n.tls.ech.config.is_empty() {
                ech["config"] = json!(
                    crate::advanced_tls::ech_config_base64(&n.tls.ech.config)
                        .expect("validated ECH config")
                );
            }
            if !n.tls.ech.query_server_name.is_empty() {
                ech["query-server-name"] = json!(n.tls.ech.query_server_name);
            }
            v["ech-opts"] = ech;
        }
        if !n.tls.alpn.is_empty() {
            v["alpn"] = json!(n.tls.alpn);
        }
        if (!n.tls.fingerprint.is_empty() || !n.tls.reality_public_key.is_empty())
            && matches!(
                n.protocol,
                Protocol::Vmess | Protocol::Vless | Protocol::Trojan | Protocol::Anytls
            )
        {
            v["client-fingerprint"] = json!(if n.tls.fingerprint.is_empty() {
                "chrome"
            } else {
                &n.tls.fingerprint
            });
        }
        if !n.tls.reality_public_key.is_empty() {
            // Latest Xray REALITY requires the ML-KEM key share. Mihomo otherwise
            // strips it for old server compatibility and authentication fails.
            v["reality-opts"] = json!({
                "public-key":n.tls.reality_public_key,
                "short-id":n.tls.reality_short_id,
                "support-x25519mlkem768":true
            });
        }
    }
    if matches!(n.transport.kind.as_str(), "ws" | "httpupgrade") {
        v["network"] = json!("ws");
        v["ws-opts"] = json!({"path":n.transport.path,"headers":{"Host":n.transport.host}});
        if n.transport.kind == "httpupgrade" {
            v["ws-opts"]["v2ray-http-upgrade"] = json!(true);
        }
        if n.transport.max_early_data > 0 {
            v["ws-opts"]["max-early-data"] = json!(n.transport.max_early_data);
            v["ws-opts"]["early-data-header-name"] = json!(n.transport.early_data_header_name);
        }
    }
    if n.transport.kind == "xhttp" {
        v["network"] = json!("xhttp");
        v["xhttp-opts"] =
            json!({"path":n.transport.path,"host":n.transport.host,"mode":n.transport.mode});
        crate::xhttp::apply_clash(&n.transport.extra, &mut v["xhttp-opts"]);
    }
    if n.transport.kind == "grpc" {
        v["network"] = json!("grpc");
        v["grpc-opts"] = json!({"grpc-service-name":n.transport.service_name});
    }
    if n.transport.kind == "h2" {
        v["network"] = json!("h2");
        let hosts = if n.transport.hosts.is_empty() {
            vec![n.host.clone()]
        } else {
            n.transport.hosts.clone()
        };
        v["h2-opts"] = json!({"host":hosts,"path":n.transport.path});
        v["alpn"] = json!(["h2"]);
    }
    v
}

fn singbox(n: &Node, c: &str, user_id: u64) -> Value {
    let mut v = json!({"tag":label(n),"type":n.protocol,"server":n.host,"server_port":n.port});
    if n.multiplex.enabled {
        v["multiplex"] = crate::multiplex::outbound(&n.multiplex, false);
    }
    if n.protocol == Protocol::Hysteria2 && !n.hysteria2.ports.is_empty() {
        v.as_object_mut().unwrap().remove("server_port");
        v["server_ports"] = json!(crate::hysteria2::ports(&n.hysteria2, ':'));
        v["hop_interval"] = json!(format!("{}s", n.hysteria2.hop_interval));
    }
    if matches!(n.protocol, Protocol::Socks | Protocol::Http) {
        v["username"] = json!(c);
        v["password"] = json!(c);
    }
    if n.protocol == Protocol::Socks {
        v["version"] = json!("5");
    }
    if matches!(
        n.protocol,
        Protocol::Vmess | Protocol::Vless | Protocol::Tuic
    ) {
        v["uuid"] = json!(c);
    }
    if matches!(
        n.protocol,
        Protocol::Shadowsocks
            | Protocol::Trojan
            | Protocol::Hysteria2
            | Protocol::Tuic
            | Protocol::Anytls
            | Protocol::Naive
    ) {
        v["password"] = json!(password(n, c));
    }
    if n.protocol == Protocol::Naive {
        v["username"] = json!(user_id.to_string());
    }
    if n.protocol == Protocol::Shadowsocks {
        v["method"] = json!(n.cipher);
        if n.sip003.enabled {
            v["plugin"] = json!("v2ray-plugin");
            v["plugin_opts"] = json!(crate::sip003::options(&n.sip003));
        }
    }
    if n.protocol == Protocol::Vmess {
        v["security"] = json!("auto");
        v["alter_id"] = json!(0);
    }
    if n.protocol == Protocol::Vless && !n.flow.is_empty() {
        v["flow"] = json!(n.flow);
    }
    if n.protocol == Protocol::Tuic {
        v["congestion_control"] = json!(n.tuic.congestion_control);
        v["udp_relay_mode"] = json!(n.tuic.udp_relay_mode);
        v["heartbeat"] = json!(n.tuic.heartbeat);
        v["zero_rtt_handshake"] = json!(n.tuic.zero_rtt_handshake);
    }
    if n.protocol == Protocol::Anytls {
        v["idle_session_check_interval"] = json!(n.anytls.idle_session_check_interval);
        v["idle_session_timeout"] = json!(n.anytls.idle_session_timeout);
        v["min_idle_session"] = json!(n.anytls.min_idle_session);
    }
    if n.protocol == Protocol::Hysteria2 {
        if n.hysteria2.obfs.enabled {
            v["obfs"] = json!({"type":"salamander","password":n.hysteria2.obfs.password});
        }
        if n.hysteria2.up_mbps > 0 {
            v["up_mbps"] = json!(n.hysteria2.up_mbps);
        }
        if n.hysteria2.down_mbps > 0 {
            v["down_mbps"] = json!(n.hysteria2.down_mbps);
        }
    }
    if n.tls.enabled {
        let mut tls =
            json!({"enabled":true,"server_name":n.tls.server_name,"insecure":n.tls.insecure});
        if n.tls.ech.enabled {
            let mut ech = json!({"enabled":true});
            if !n.tls.ech.config.is_empty() {
                ech["config"] = json!([crate::advanced_tls::normalize_ech_config(
                    &n.tls.ech.config
                )
                .expect("validated ECH config")]);
            }
            if !n.tls.ech.query_server_name.is_empty() {
                ech["query_server_name"] = json!(n.tls.ech.query_server_name);
            }
            tls["ech"] = ech;
        }
        if !n.tls.alpn.is_empty() {
            tls["alpn"] = json!(n.tls.alpn);
        } else if n.protocol == Protocol::Tuic {
            tls["alpn"] = json!(["h3"]);
        }
        if !n.tls.fingerprint.is_empty()
            && matches!(
                n.protocol,
                Protocol::Vmess | Protocol::Vless | Protocol::Trojan | Protocol::Anytls
            )
        {
            tls["utls"] = json!({"enabled":true,"fingerprint":n.tls.fingerprint});
        }
        if !n.tls.reality_public_key.is_empty() {
            tls["reality"] = json!({"enabled":true,"public_key":n.tls.reality_public_key,"short_id":n.tls.reality_short_id});
        }
        if n.protocol == Protocol::Naive {
            // sing-box Naive only accepts server_name/certificate/ECH TLS options.
            tls.as_object_mut().expect("TLS object").remove("insecure");
        }
        v["tls"] = tls;
    }
    if n.transport.kind == "ws" {
        v["transport"] =
            json!({"type":"ws","path":n.transport.path,"headers":{"Host":n.transport.host}});
        if n.transport.max_early_data > 0 {
            v["transport"]["max_early_data"] = json!(n.transport.max_early_data);
            v["transport"]["early_data_header_name"] = json!(n.transport.early_data_header_name);
        }
    }
    if n.transport.kind == "httpupgrade" {
        v["transport"] =
            json!({"type":"httpupgrade","path":n.transport.path,"host":n.transport.host});
    }
    if n.transport.kind == "grpc" {
        v["transport"] = json!({"type":"grpc","service_name":n.transport.service_name});
    }
    if n.transport.kind == "h2" {
        let hosts = if n.transport.hosts.is_empty() {
            vec![n.host.clone()]
        } else {
            n.transport.hosts.clone()
        };
        v["transport"] = json!({"type":"http","path":n.transport.path,"host":hosts});
        v["tls"]["alpn"] = json!(["h2"]);
    }
    v
}

fn safe_ini(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_control() && !",;[]".contains(*c))
        .collect()
}
fn loon(n: &Node, c: &str) -> String {
    let auth = password(n, c);
    let kind = match n.protocol {
        Protocol::Shadowsocks => format!(
            "Shadowsocks, {}, {}, {}, \"{}\"",
            n.host, n.port, n.cipher, auth
        ),
        Protocol::Vmess => format!("vmess, {}, {}, auto, \"{c}\", alterId=0", n.host, n.port),
        Protocol::Vless => format!("VLESS, {}, {}, \"{c}\"", n.host, n.port),
        Protocol::Trojan => format!("trojan, {}, {}, \"{c}\"", n.host, n.port),
        Protocol::Hysteria2 => format!("Hysteria2, {}, {}, \"{c}\"", n.host, n.port),
        Protocol::Anytls => format!("anytls, {}, {}, \"{c}\"", n.host, n.port),
        _ => unreachable!(),
    };
    let mut out = format!("{} = {kind}, udp=true", label(n));
    if n.tls.enabled {
        out += &format!(", over-tls=true, skip-cert-verify={}", n.tls.insecure);
        if !n.tls.server_name.is_empty() {
            out += &format!(", sni={}", n.tls.server_name);
        }
        if !n.tls.fingerprint.is_empty() {
            out += &format!(
                ", tls-profile={}",
                if n.tls.fingerprint == "safari" {
                    "safari-ios18"
                } else {
                    &n.tls.fingerprint
                }
            );
        }
        if !n.tls.alpn.is_empty() {
            out += &format!(", alpn=\"{}\"", n.tls.alpn.join(","));
        }
        if !n.tls.reality_public_key.is_empty() {
            out += &format!(
                ", public-key=\"{}\", short-id={}",
                n.tls.reality_public_key, n.tls.reality_short_id
            );
        }
    } else if matches!(n.protocol, Protocol::Vmess | Protocol::Vless) {
        out += ", over-tls=false";
    }
    if !n.flow.is_empty() {
        out += &format!(", flow={}", n.flow);
    }
    if matches!(
        n.protocol,
        Protocol::Vmess | Protocol::Vless | Protocol::Trojan
    ) {
        out += &format!(
            ", transport={}",
            if n.transport.kind.is_empty() {
                "tcp"
            } else {
                &n.transport.kind
            }
        );
        if n.transport.kind == "ws" {
            out += &format!(", path={}, host={}", n.transport.path, n.transport.host);
        } else if n.transport.kind == "grpc" {
            out += &format!(", grpc-service-name={}", n.transport.service_name);
        }
    }
    if n.protocol == Protocol::Hysteria2 {
        if n.hysteria2.obfs.enabled {
            out += &format!(", salamander-password=\"{}\"", n.hysteria2.obfs.password);
        }
        if n.hysteria2.down_mbps > 0 {
            out += &format!(", download-bandwidth={}", n.hysteria2.down_mbps);
        }
    }
    out
}
fn shadowrocket(n: &Node, c: &str, user_id: u64) -> String {
    if n.protocol == Protocol::Socks {
        return format!(
            "socks://{}?method=auto#{}",
            STANDARD.encode(format!("{c}:{c}@{}", authority(n))),
            encode(&label(n))
        );
    }
    if n.protocol == Protocol::Tuic {
        let alpn = if n.tls.alpn.is_empty() {
            "h3".to_owned()
        } else {
            n.tls.alpn.join(",")
        };
        return format!(
            "tuic://{}?uuid={c}&password={c}&sni={}&alpn={}&allow_insecure={}&congestion_control={}&udp_relay_mode={}#{}",
            authority(n),
            encode(&n.tls.server_name),
            encode(&alpn),
            u8::from(n.tls.insecure),
            n.tuic.congestion_control,
            n.tuic.udp_relay_mode,
            encode(&label(n))
        );
    }
    let mut value = uri(n, c, user_id);
    if n.protocol == Protocol::Hysteria2 {
        // Shadowrocket's native URI accepts bandwidth while the generic Hy2 specification does not.
        let suffix = format!(
            "&peer={}&upmbps={}&downmbps={}",
            encode(&n.tls.server_name),
            n.hysteria2.up_mbps,
            n.hysteria2.down_mbps
        );
        value = value.replacen('#', &(suffix + "#"), 1);
    }
    value
}
fn surfboard(n: &Node, c: &str) -> String {
    if n.protocol == Protocol::Shadowsocks {
        return format!(
            "{} = ss, {}, {}, encrypt-method={}, password={}, udp-relay=true",
            label(n),
            n.host,
            n.port,
            n.cipher,
            password(n, c)
        );
    }
    if n.protocol != Protocol::Vmess {
        return surge(n, c);
    }
    let mut out = format!(
        "{} = vmess, {}, {}, username={c}, vmess-aead=true, udp-relay=true",
        label(n),
        n.host,
        n.port
    );
    if n.tls.enabled {
        out += &format!(
            ", tls=true, sni={}, skip-cert-verify={}",
            n.tls.server_name, n.tls.insecure
        );
    }
    if n.transport.kind == "ws" {
        out += &format!(
            ", ws=true, ws-path={}, ws-headers=Host:{}",
            n.transport.path, n.transport.host
        );
    }
    out
}
fn surge(n: &Node, c: &str) -> String {
    if matches!(n.protocol, Protocol::Socks | Protocol::Http) {
        let kind = match (n.protocol, n.tls.enabled) {
            (Protocol::Socks, true) => "socks5-tls",
            (Protocol::Socks, false) => "socks5",
            (_, true) => "https",
            (_, false) => "http",
        };
        let mut line = format!("{} = {kind}, {}, {}, {c}, {c}", label(n), n.host, n.port);
        if n.protocol == Protocol::Socks {
            line += ", udp-relay=true";
        }
        if n.tls.enabled {
            line += &format!(", skip-cert-verify={}", n.tls.insecure);
            if !n.tls.server_name.is_empty() {
                line += &format!(", sni={}", n.tls.server_name);
            }
        }
        return line;
    }
    match n.protocol {
        Protocol::Shadowsocks => format!(
            "{} = ss, {}, {}, encrypt-method={}, password={}",
            label(n),
            n.host,
            n.port,
            n.cipher,
            c
        ),
        Protocol::Anytls => {
            let mut line = format!(
                "{} = anytls, {}, {}, password={}, sni={}, skip-cert-verify={}",
                label(n),
                n.host,
                n.port,
                c,
                safe_ini(&n.tls.server_name),
                n.tls.insecure
            );
            if !n.tls.alpn.is_empty() {
                line += &format!(", alpn=\"{}\"", n.tls.alpn.join(","));
            }
            line
        }
        _ => format!(
            "{} = trojan, {}, {}, password={}, sni={}, skip-cert-verify={}",
            label(n),
            n.host,
            n.port,
            c,
            safe_ini(&n.tls.server_name),
            n.tls.insecure
        ),
    }
}
fn quantumult(n: &Node, c: &str) -> String {
    let kind = match n.protocol {
        Protocol::Shadowsocks => "shadowsocks",
        Protocol::Vmess => "vmess",
        Protocol::Anytls => "anytls",
        Protocol::Socks => "socks5",
        Protocol::Http => "http",
        _ => "trojan",
    };
    let mut line = format!("{}={}, password={}", kind, authority(n), c);
    if matches!(n.protocol, Protocol::Socks | Protocol::Http) {
        line += &format!(", username={c}");
    }
    if matches!(n.protocol, Protocol::Shadowsocks | Protocol::Vmess) {
        line += &format!(
            ", method={}",
            if n.protocol == Protocol::Shadowsocks {
                &n.cipher
            } else {
                "chacha20-poly1305"
            }
        );
    }
    if n.transport.kind == "ws" {
        line += &format!(
            ", obfs={}, obfs-host={}, obfs-uri={}",
            if n.tls.enabled { "wss" } else { "ws" },
            safe_ini(if n.transport.host.is_empty() {
                &n.tls.server_name
            } else {
                &n.transport.host
            }),
            safe_ini(&n.transport.path)
        );
    } else if n.tls.enabled {
        if matches!(
            n.protocol,
            Protocol::Trojan | Protocol::Anytls | Protocol::Socks | Protocol::Http
        ) {
            line += &format!(", over-tls=true, tls-host={}", safe_ini(&n.tls.server_name));
        } else {
            line += &format!(
                ", obfs=over-tls, obfs-host={}",
                safe_ini(&n.tls.server_name)
            );
        }
    }
    if n.tls.enabled {
        line += &format!(", tls-verification={}", !n.tls.insecure);
    }
    line + &format!(
        ", udp-relay={}, tag={}",
        n.protocol != Protocol::Http,
        label(n)
    )
}

fn uri(n: &Node, c: &str, user_id: u64) -> String {
    if matches!(n.protocol, Protocol::Socks | Protocol::Http) {
        let kind = if n.protocol == Protocol::Socks {
            "socks"
        } else {
            "http"
        };
        let mut value = format!(
            "{kind}://{}@{}",
            STANDARD.encode(format!("{c}:{c}")),
            authority(n)
        );
        if n.tls.enabled {
            value += &format!(
                "?security=tls&sni={}&allowInsecure={}",
                encode(&n.tls.server_name),
                u8::from(n.tls.insecure)
            );
        }
        return value + &format!("#{}", encode(&label(n)));
    }
    if n.protocol == Protocol::Anytls {
        return format!(
            "anytls://{}@{}/?sni={}&insecure={}#{}",
            encode(c),
            authority(n),
            encode(&n.tls.server_name),
            u8::from(n.tls.insecure),
            encode(&label(n))
        );
    }
    if n.protocol == Protocol::Naive {
        return format!(
            "naive+https://{user_id}:{c}@{}#{}",
            authority(n),
            encode(&label(n))
        );
    }

    if n.protocol == Protocol::Vmess {
        let mut v = json!({"v":"2","ps":label(n),"add":n.host,"port":n.port.to_string(),"id":c,"aid":"0","scy":"auto","net":if n.transport.kind.is_empty(){"tcp"}else{&n.transport.kind},"type":"none","host":n.transport.host,"path":if n.transport.kind=="grpc"{&n.transport.service_name}else{&n.transport.path},"tls":if n.tls.enabled{"tls"}else{""},"sni":n.tls.server_name,"fp":n.tls.fingerprint});
        if n.transport.kind != "grpc" {
            v["path"] = json!(uri_transport_path(n));
        }
        if n.transport.kind == "httpupgrade" {
            v["type"] = json!("httpupgrade");
        }
        if n.transport.kind == "xhttp" {
            v["type"] = json!("xhttp");
            v["mode"] = json!(n.transport.mode);
            if n.transport.extra != json!({}) {
                v["extra"] = json!(n.transport.extra.to_string());
            }
        }
        if !n.tls.alpn.is_empty() {
            v["alpn"] = json!(n.tls.alpn.join(","));
        }
        if n.tls.insecure {
            v["allowInsecure"] = json!(true);
        }
        return "vmess://".to_owned() + &STANDARD.encode(v.to_string());
    }
    if n.protocol == Protocol::Shadowsocks {
        let plugin = if n.sip003.enabled {
            format!(
                "/?plugin={}",
                encode(&format!(
                    "v2ray-plugin;{}",
                    crate::sip003::options(&n.sip003)
                ))
            )
        } else {
            String::new()
        };
        if ss2022_key_length(&n.cipher).is_some() {
            // SIP002 AEAD-2022 userinfo is URL-escaped, not base64(method:password).
            return format!(
                "ss://{}:{}@{}{}#{}",
                encode(&n.cipher),
                encode(&password(n, c)),
                authority(n),
                plugin,
                encode(&label(n))
            );
        }
        return format!(
            "ss://{}@{}{}#{}",
            URL_SAFE_NO_PAD.encode(format!("{}:{}", n.cipher, c)),
            authority(n),
            plugin,
            encode(&label(n))
        );
    }
    let scheme = match n.protocol {
        Protocol::Vless => "vless",
        Protocol::Trojan => "trojan",
        Protocol::Hysteria2 => "hysteria2",
        _ => "tuic",
    };
    let auth = if n.protocol == Protocol::Tuic {
        format!("{}:{}", c, c)
    } else {
        c.into()
    };
    let security = if !n.tls.reality_public_key.is_empty() {
        "reality"
    } else if n.tls.enabled {
        "tls"
    } else {
        "none"
    };
    let mut query = vec![
        format!("security={security}"),
        format!("sni={}", encode(&n.tls.server_name)),
        format!("allowInsecure={}", u8::from(n.tls.insecure)),
    ];
    if n.protocol == Protocol::Hysteria2 {
        query.push(format!("insecure={}", u8::from(n.tls.insecure)));
        if n.hysteria2.obfs.enabled {
            query.push(format!(
                "obfs=salamander&obfs-password={}",
                encode(&n.hysteria2.obfs.password)
            ));
        }
        // The official Hysteria URI specification excludes bandwidth values.
        // Only the native Clash/Sing-box profiles carry configured rates.
    }
    if n.protocol == Protocol::Tuic {
        query.push(format!("allow_insecure={}", u8::from(n.tls.insecure)));
        query.push(format!("congestion_control={}", n.tuic.congestion_control));
        query.push(format!("udp_relay_mode={}", n.tuic.udp_relay_mode));
        if n.tls.alpn.is_empty() {
            query.push("alpn=h3".into());
        }
    }
    if !n.tls.alpn.is_empty() {
        query.push(format!("alpn={}", encode(&n.tls.alpn.join(","))));
    }
    if !n.tls.fingerprint.is_empty() || !n.tls.reality_public_key.is_empty() {
        query.push(format!(
            "fp={}",
            encode(if n.tls.fingerprint.is_empty() {
                "chrome"
            } else {
                &n.tls.fingerprint
            })
        ));
    }
    if !n.tls.reality_public_key.is_empty() {
        query.push(format!(
            "pbk={}&sid={}",
            encode(&n.tls.reality_public_key),
            encode(&n.tls.reality_short_id)
        ));
    }
    if !n.flow.is_empty() {
        query.push(format!("flow={}", encode(&n.flow)));
    }
    if n.protocol == Protocol::Vless {
        query.push(format!("encryption={}", encode(&n.encryption)));
    }
    if matches!(n.transport.kind.as_str(), "ws" | "httpupgrade" | "xhttp") {
        query.push(format!(
            "type={}&path={}&host={}",
            n.transport.kind,
            encode(&uri_transport_path(n)),
            encode(&n.transport.host)
        ));
        if n.transport.kind == "xhttp" {
            query.push(format!("mode={}", n.transport.mode));
            if n.transport.extra != json!({}) {
                query.push(format!("extra={}", encode(&n.transport.extra.to_string())));
            }
        }
    }
    if n.transport.kind == "grpc" {
        query.push(format!(
            "type=grpc&serviceName={}",
            encode(&n.transport.service_name)
        ));
    }
    let endpoint = if n.protocol == Protocol::Hysteria2 && !n.hysteria2.ports.is_empty() {
        let host = if n.host.contains(':') {
            format!("[{}]", n.host)
        } else {
            n.host.clone()
        };
        format!(
            "{host}:{}",
            crate::hysteria2::ports(&n.hysteria2, '-').join(",")
        )
    } else {
        authority(n)
    };
    format!(
        "{scheme}://{auth}@{}?{}#{}",
        endpoint,
        query.join("&"),
        encode(&label(n))
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture(format: Format) -> SubscriptionInput {
        SubscriptionInput {
            format,
            credential: "550e8400-e29b-41d4-a716-446655440000".into(),
            user_id: 47,
            nodes: vec![Node {
                display_prefix: "",
                information_row: false,
                multiplex: Default::default(),
                id: 1,
                subscription_id: String::new(),
                name: "HK\n[Rule],危险".into(),
                protocol: Protocol::Vless,
                host: "2001:db8::1".into(),
                port: 443,
                tags: vec!["premium".into()],
                transport: Transport::default(),
                tls: Tls {
                    enabled: true,
                    server_name: "reality.example.test".into(),
                    reality_public_key: "public_key".into(),
                    ..Default::default()
                },
                cipher: "aes-128-gcm".into(),
                encryption: "none".into(),
                flow: "xtls-rprx-vision".into(),
                ss2022: Ss2022::default(),
                sip003: Sip003::default(),
                hysteria2: Hysteria2Settings::default(),
                tuic: TuicSettings::default(),
                anytls: AnytlsSettings::default(),
            }],
            show_protocol: false,
            information_labels: vec![],
            include: vec![],
            exclude: vec![],
            types: vec![],
            template: None,
        }
    }
    #[test]
    fn ini_labels_remove_quotes_comments_and_keep_empty_names_usable() {
        let mut n = fixture(Format::Surge).nodes.remove(0);
        n.name = "  a\" \\ // b  ".into();
        assert_eq!(label(&n), "a      b (1)");
        n.name = " ;#[]=,\"\\// ".into();
        assert_eq!(label(&n), "Node (1)");
    }
    #[test]
    fn reality_and_filter() {
        let mut f = fixture(Format::Clash);
        f.include = vec!["premium".into()];
        let r = render(f).unwrap();
        assert_eq!(r.count, 1);
        let v: Value = serde_json::from_str(&r.content).unwrap();
        assert_eq!(v["proxies"][0]["reality-opts"]["public-key"], "public_key");
        assert_eq!(
            v["proxies"][0]["reality-opts"]["support-x25519mlkem768"],
            true
        );
        assert!(v["proxies"][0].get("private-key").is_none());
    }
    #[test]
    fn unsupported_not_downgraded() {
        let r = render(fixture(Format::Surge)).unwrap();
        assert_eq!(r.count, 0);
        assert_eq!(r.warnings.len(), 1);
        assert!(r.content.is_empty());
    }
    #[test]
    fn ipv6_link() {
        let r = render(fixture(Format::Base64)).unwrap();
        let s = String::from_utf8(STANDARD.decode(r.content).unwrap()).unwrap();
        assert!(s.contains("@[2001:db8::1]:443?"));
        assert!(s.contains("security=reality"));
    }
    #[test]
    fn no_config_injection() {
        let mut f = fixture(Format::SingBox);
        f.nodes[0].host = "example.com\n[Rule]".into();
        assert!(render(f).is_err());
    }

    #[test]
    fn additional_client_formats_preserve_native_protocols() {
        let loon = render(fixture(Format::Loon)).unwrap();
        assert_eq!(loon.count, 1);
        assert!(loon.content.contains("= VLESS,"));
        assert!(loon.content.contains("public-key=\"public_key\""));
        assert!(loon.content.contains("flow=xtls-rprx-vision"));
        let stash = render(fixture(Format::Stash)).unwrap();
        let parsed: Value = serde_json::from_str(&stash.content).unwrap();
        assert_eq!(parsed["proxies"][0]["type"], "vless");
        assert!(parsed["proxies"][0].get("sni").is_some());
        let mut f = fixture(Format::Surfboard);
        f.nodes[0].protocol = Protocol::Vmess;
        f.nodes[0].tls.reality_public_key.clear();
        f.nodes[0].flow.clear();
        f.nodes[0].transport.kind = "ws".into();
        f.nodes[0].transport.path = "/socket".into();
        let surf = render(f).unwrap();
        assert_eq!(surf.count, 1);
        assert!(surf.content.contains("[Proxy Group]"));
        assert!(surf.content.contains("vmess-aead=true"));
        assert!(surf.content.contains("ws-path=/socket"));
        let mut f = fixture(Format::Shadowrocket);
        f.nodes[0].protocol = Protocol::Tuic;
        f.nodes[0].tls.reality_public_key.clear();
        f.nodes[0].flow.clear();
        let text = String::from_utf8(STANDARD.decode(render(f).unwrap().content).unwrap()).unwrap();
        assert!(text.starts_with("tuic://[2001:db8::1]:443?uuid="));
        assert!(text.contains("&password="));
    }

    #[test]
    fn additional_clients_skip_unsafe_or_unrepresentable_parameters() {
        assert_eq!(render(fixture(Format::Surfboard)).unwrap().count, 0);
        let mut f = fixture(Format::Loon);
        f.nodes[0].transport.path = "x,udp=false".into();
        assert_eq!(render(f).unwrap().count, 0);
        let mut f = fixture(Format::Loon);
        f.nodes[0].tls.alpn = vec!["h2\",udp=false".into()];
        assert!(render(f).is_err());
        let mut f = fixture(Format::Loon);
        f.nodes[0].protocol = Protocol::Hysteria2;
        f.nodes[0].tls.reality_public_key.clear();
        f.nodes[0].flow.clear();
        f.nodes[0].hysteria2.up_mbps = 20;
        assert_eq!(render(f).unwrap().count, 0);
        for format in [
            Format::Loon,
            Format::Stash,
            Format::Surfboard,
            Format::Shadowrocket,
        ] {
            let mut f = fixture(format);
            f.nodes[0].protocol = Protocol::Naive;
            f.nodes[0].tls.reality_public_key.clear();
            f.nodes[0].flow.clear();
            assert_eq!(render(f).unwrap().count, 0);
        }
    }

    #[test]
    fn quantumult_tls_and_websocket_are_distinct() {
        let mut f = fixture(Format::QuantumultX);
        f.nodes[0].protocol = Protocol::Vmess;
        f.nodes[0].tls.reality_public_key.clear();
        f.nodes[0].tls.server_name = "cdn.example.com".into();
        f.nodes[0].flow.clear();
        let result = render(f).unwrap();
        let text = String::from_utf8(STANDARD.decode(result.content).unwrap()).unwrap();
        assert!(text.contains("obfs=over-tls, obfs-host=cdn.example.com"));
        assert!(!text.contains("over-tls=true"));
        assert!(!text.contains("[server_local]"));
        let mut f = fixture(Format::QuantumultX);
        f.nodes[0].protocol = Protocol::Trojan;
        f.nodes[0].tls.reality_public_key.clear();
        f.nodes[0].flow.clear();
        f.nodes[0].transport = Transport {
            kind: "ws".into(),
            path: "/ws?token=value".into(),
            host: "cdn.example.com".into(),
            ..Default::default()
        };
        let result = render(f).unwrap();
        let text = String::from_utf8(STANDARD.decode(result.content).unwrap()).unwrap();
        assert!(text.contains("obfs=wss"));
        assert!(text.contains("obfs-uri=/ws?token=value"));
        assert!(!text.contains("over-tls=true"));
        assert!(!text.contains("method="));
    }

    #[test]
    fn unrepresentable_ini_fields_are_skipped() {
        let mut f = fixture(Format::Surge);
        f.nodes[0].protocol = Protocol::Trojan;
        f.nodes[0].tls.reality_public_key.clear();
        f.nodes[0].flow.clear();
        f.nodes[0].tls.server_name = "example.com, password=other".into();
        let result = render(f).unwrap();
        assert_eq!(result.count, 0);
        assert_eq!(result.warnings.len(), 1);
    }

    #[test]
    fn six_protocols_have_native_json_fields() {
        let mut f = fixture(Format::SingBox);
        let template = f.nodes.remove(0);
        for (i, protocol) in [
            Protocol::Vmess,
            Protocol::Vless,
            Protocol::Trojan,
            Protocol::Shadowsocks,
            Protocol::Hysteria2,
            Protocol::Tuic,
        ]
        .into_iter()
        .enumerate()
        {
            let mut n = template.clone();
            n.id = i as u32 + 1;
            n.protocol = protocol;
            n.tls.reality_public_key.clear();
            n.flow.clear();
            if protocol == Protocol::Shadowsocks {
                n.tls.enabled = false;
            }
            f.nodes.push(n);
        }
        let result = render(f).unwrap();
        let value: Value = serde_json::from_str(&result.content).unwrap();
        let outbounds = value["outbounds"].as_array().unwrap();
        assert_eq!(result.count, 6);
        assert_eq!(outbounds.len(), 8);
        assert_eq!(outbounds[5]["method"], "aes-128-gcm");
        assert_eq!(outbounds[7]["tls"]["alpn"], json!(["h3"]));
        assert_eq!(outbounds[7]["password"], outbounds[7]["uuid"]);
        assert!(outbounds[6]["tls"].get("utls").is_none());
        assert!(outbounds[7]["tls"].get("utls").is_none());
    }

    fn extended_fixture(format: Format, protocol: Protocol) -> SubscriptionInput {
        let mut f = fixture(format);
        let n = &mut f.nodes[0];
        n.protocol = protocol;
        n.flow.clear();
        n.tls.reality_public_key.clear();
        n.tls.enabled = protocol != Protocol::Shadowsocks;
        f
    }

    #[test]
    fn ss2022_multiuser_keys_and_sip002() {
        for (cipher, bytes) in [
            ("2022-blake3-aes-128-gcm", 16usize),
            ("2022-blake3-aes-256-gcm", 32usize),
        ] {
            for format in [
                Format::Clash,
                Format::SingBox,
                Format::Base64,
                Format::Surge,
                Format::QuantumultX,
            ] {
                let mut f = extended_fixture(format, Protocol::Shadowsocks);
                f.nodes[0].cipher = cipher.into();
                f.nodes[0].ss2022.server_key = STANDARD.encode(vec![7u8; bytes]);
                let expected = format!(
                    "{}:{}",
                    f.nodes[0].ss2022.server_key,
                    ss2022_user_key(cipher, &f.credential).unwrap()
                );
                let result = render(f).unwrap();
                if matches!(format, Format::Surge | Format::QuantumultX) {
                    assert_eq!(result.count, 0);
                    assert_eq!(result.warnings.len(), 1);
                } else if matches!(format, Format::Base64) {
                    let uri = String::from_utf8(STANDARD.decode(result.content).unwrap()).unwrap();
                    assert!(uri.starts_with(&format!(
                        "ss://{}:{}@",
                        encode(cipher),
                        encode(&expected)
                    )));
                } else {
                    let value: Value = serde_json::from_str(&result.content).unwrap();
                    let password = if matches!(format, Format::Clash) {
                        &value["proxies"][0]["password"]
                    } else {
                        &value["outbounds"][2]["password"]
                    };
                    assert_eq!(password, &json!(expected));
                }
            }
        }
    }

    #[test]
    fn hysteria_and_tuic_options_are_preserved() {
        for format in [Format::Clash, Format::SingBox, Format::Base64] {
            let mut f = extended_fixture(format, Protocol::Hysteria2);
            f.nodes[0].hysteria2 = Hysteria2Settings {
                obfs: HysteriaObfs {
                    enabled: true,
                    password: "safe+obfs&=secret".into(),
                },
                up_mbps: 25,
                down_mbps: 100,
                ..Default::default()
            };
            let result = render(f).unwrap();
            if matches!(format, Format::Base64) {
                let uri = String::from_utf8(STANDARD.decode(result.content).unwrap()).unwrap();
                assert!(uri.contains("obfs=salamander&obfs-password=safe%2Bobfs%26%3Dsecret"));
                assert!(!uri.contains("upmbps="));
                assert!(!uri.contains("downmbps="));
            } else {
                let value: Value = serde_json::from_str(&result.content).unwrap();
                if matches!(format, Format::Clash) {
                    assert_eq!(value["proxies"][0]["obfs"], "salamander");
                    assert_eq!(value["proxies"][0]["up"], 25);
                } else {
                    assert_eq!(
                        value["outbounds"][2]["obfs"]["password"],
                        "safe+obfs&=secret"
                    );
                    assert_eq!(value["outbounds"][2]["down_mbps"], 100);
                }
            }
            let mut f = extended_fixture(format, Protocol::Tuic);
            f.nodes[0].tuic = TuicSettings {
                congestion_control: "new_reno".into(),
                udp_relay_mode: "quic".into(),
                ..Default::default()
            };
            let result = render(f).unwrap();
            if matches!(format, Format::Base64) {
                let uri = String::from_utf8(STANDARD.decode(result.content).unwrap()).unwrap();
                assert!(uri.contains("congestion_control=new_reno"));
                assert!(uri.contains("udp_relay_mode=quic"));
            } else {
                let value: Value = serde_json::from_str(&result.content).unwrap();
                if matches!(format, Format::Clash) {
                    assert_eq!(value["proxies"][0]["congestion-controller"], "new_reno");
                    assert_eq!(value["proxies"][0]["udp-relay-mode"], "quic");
                } else {
                    assert_eq!(value["outbounds"][2]["congestion_control"], "new_reno");
                    assert_eq!(value["outbounds"][2]["udp_relay_mode"], "quic");
                }
            }
        }
    }

    #[test]
    fn protocol_specific_fields_cannot_be_silently_ignored() {
        let mut f = extended_fixture(Format::Clash, Protocol::Vless);
        f.nodes[0].ss2022.server_key = STANDARD.encode([0u8; 16]);
        assert!(render(f).is_err());
        let mut f = extended_fixture(Format::Clash, Protocol::Vmess);
        f.nodes[0].hysteria2.up_mbps = 100;
        assert!(render(f).is_err());
        let mut f = extended_fixture(Format::Clash, Protocol::Trojan);
        f.nodes[0].tuic.udp_relay_mode = "quic".into();
        assert!(render(f).is_err());
        let mut f = extended_fixture(Format::Clash, Protocol::Hysteria2);
        f.nodes[0].hysteria2.obfs = HysteriaObfs {
            enabled: true,
            password: "new\nline".into(),
        };
        assert!(render(f).is_err());
        let mut f = extended_fixture(Format::Clash, Protocol::Shadowsocks);
        f.nodes[0].cipher = "2022-blake3-chacha20-poly1305".into();
        assert!(render(f).is_err());
        let mut f = extended_fixture(Format::Clash, Protocol::Tuic);
        f.nodes[0].tuic.congestion_control = "unsupported".into();
        assert!(render(f).is_err());
    }
    #[test]
    fn extended_protocols_use_native_types_and_capability_filters() {
        for format in [
            Format::Clash,
            Format::SingBox,
            Format::Surge,
            Format::QuantumultX,
            Format::Base64,
        ] {
            let mut input = fixture(format);
            let node = &mut input.nodes[0];
            node.protocol = Protocol::Anytls;
            node.tls = Tls {
                enabled: true,
                server_name: "edge.example.test".into(),
                ..Default::default()
            };
            node.flow.clear();
            let output = render(input).unwrap();
            assert_eq!(output.count, 1);
            assert!(!output.content.contains("trojan"));
            match format {
                Format::Clash => {
                    let v: Value = serde_json::from_str(&output.content).unwrap();
                    assert_eq!(v["proxies"][0]["type"], "anytls");
                    assert!(v["proxies"][0]["password"].is_string());
                }
                Format::SingBox => {
                    let v: Value = serde_json::from_str(&output.content).unwrap();
                    assert_eq!(v["outbounds"][2]["type"], "anytls");
                }
                Format::Surge => assert!(output.content.contains(" = anytls,")),
                Format::QuantumultX => assert!(
                    String::from_utf8(STANDARD.decode(output.content).unwrap())
                        .unwrap()
                        .starts_with("anytls=")
                ),
                Format::Base64 => assert!(
                    String::from_utf8(STANDARD.decode(output.content).unwrap())
                        .unwrap()
                        .starts_with("anytls://")
                ),
                _ => unreachable!("This matrix tests the original client formats"),
            }
        }
        for format in [
            Format::Clash,
            Format::SingBox,
            Format::Surge,
            Format::QuantumultX,
            Format::Base64,
        ] {
            let mut input = fixture(format);
            let node = &mut input.nodes[0];
            node.protocol = Protocol::Naive;
            node.tls = Tls {
                enabled: true,
                ..Default::default()
            };
            node.flow.clear();
            let output = render(input).unwrap();
            if format == Format::SingBox {
                let v: Value = serde_json::from_str(&output.content).unwrap();
                assert_eq!(v["outbounds"][2]["type"], "naive");
                assert_eq!(v["outbounds"][2]["username"], "47");
                assert_eq!(
                    v["outbounds"][2]["password"],
                    "550e8400-e29b-41d4-a716-446655440000"
                );
                assert!(v["outbounds"][2]["tls"].get("insecure").is_none());
            } else if format == Format::Base64 {
                assert!(
                    String::from_utf8(STANDARD.decode(output.content).unwrap())
                        .unwrap()
                        .starts_with("naive+https://47:550e8400-e29b-41d4-a716-446655440000@")
                );
            } else {
                assert_eq!(output.count, 0);
                assert_eq!(output.warnings.len(), 1);
            }
        }
    }
    #[test]
    fn naive_requires_the_node_agent_user_id() {
        for format in [Format::SingBox, Format::Base64] {
            let mut test = extended_fixture(format, Protocol::Naive);
            test.nodes[0].tls = Tls {
                enabled: true,
                ..Default::default()
            };
            for id in [0, 9_007_199_254_740_992] {
                test.user_id = id;
                let error = render(test.clone()).unwrap_err();
                assert!(error.contains("user ID"));
                assert!(!error.contains(&test.credential));
            }
        }
    }
    #[test]
    fn naive_and_anytls_do_not_ignore_unrepresentable_tls() {
        let mut input = fixture(Format::SingBox);
        input.nodes[0].protocol = Protocol::Naive;
        input.nodes[0].flow.clear();
        input.nodes[0].tls = Tls {
            enabled: true,
            insecure: true,
            ..Default::default()
        };
        assert!(render(input).is_err());
        let mut input = fixture(Format::Base64);
        input.nodes[0].protocol = Protocol::Naive;
        input.nodes[0].flow.clear();
        input.nodes[0].tls = Tls {
            enabled: true,
            server_name: "different.example.test".into(),
            ..Default::default()
        };
        assert_eq!(render(input).unwrap().count, 0);
        let mut input = fixture(Format::QuantumultX);
        input.nodes[0].protocol = Protocol::Anytls;
        input.nodes[0].flow.clear();
        input.nodes[0].tls = Tls {
            enabled: true,
            alpn: vec!["h2".into()],
            ..Default::default()
        };
        assert_eq!(render(input).unwrap().count, 0);
    }
}

#[cfg(test)]
#[path = "transport_tests.rs"]
mod transport_tests;

#[cfg(test)]
#[path = "advanced_tls_tests.rs"]
mod advanced_tls_tests;
