//! Bounded Xray-compatible XHTTP extra. Unknown fields are errors, never dropped.
use crate::CoreResult;
use serde_json::{Map, Value, json};
use std::{collections::HashSet, net::IpAddr};

type Object = Map<String, Value>;

fn object(value: &Value, fields: &[&str]) -> CoreResult<Object> {
    let value = value.as_object().ok_or("XHTTP settings must be objects")?;
    if value.keys().any(|key| !fields.contains(&key.as_str())) {
        return Err("Unsupported XHTTP setting".into());
    }
    Ok(value.clone())
}

fn range(value: &Value, minimum: u64, maximum: u64) -> CoreResult<(String, u64, u64)> {
    let value = if let Some(value) = value.as_u64() {
        value.to_string()
    } else {
        value.as_str().ok_or("Invalid XHTTP range")?.to_owned()
    };
    if value.len() > 24 {
        return Err("Invalid XHTTP range".into());
    }
    let mut parts = value.split('-');
    let first = parts.next().unwrap_or_default();
    let second = parts.next().unwrap_or(first);
    let parse = |part: &str| -> CoreResult<u64> {
        if part.is_empty()
            || !part.bytes().all(|c| c.is_ascii_digit())
            || (part.len() > 1 && part.starts_with('0'))
        {
            return Err("Invalid XHTTP range".into());
        }
        part.parse().map_err(|_| "Invalid XHTTP range".into())
    };
    let (start, end) = (parse(first)?, parse(second)?);
    if parts.next().is_some() || start < minimum || end < start || end > maximum {
        return Err("XHTTP range is outside its allowed bounds".into());
    }
    Ok((value, start, end))
}

fn ranges(value: &mut Object, fields: &[(&str, u64, u64)]) -> CoreResult<()> {
    for &(key, minimum, maximum) in fields {
        if let Some(input) = value.get(key) {
            let (normalized, start, end) = range(input, minimum, maximum)?;
            // Xray accepts zero as its default, but rejects a half-disabled range.
            if key == "xPaddingBytes" && start == 0 && end != 0 {
                return Err("XHTTP padding cannot contain zero and positive values".into());
            }
            value.insert(key.into(), json!(normalized));
        }
    }
    Ok(())
}

fn boolean(value: &Object, key: &str) -> CoreResult<()> {
    if value.get(key).is_some_and(|v| !v.is_boolean()) {
        return Err("XHTTP boolean setting requires true or false".into());
    }
    Ok(())
}

fn integer(value: &Object, key: &str, minimum: i64, maximum: i64) -> CoreResult<()> {
    if let Some(input) = value.get(key)
        && !input
            .as_i64()
            .is_some_and(|v| (minimum..=maximum).contains(&v))
    {
        return Err("XHTTP integer setting is outside its allowed bounds".into());
    }
    Ok(())
}

fn headers(value: &Value) -> CoreResult<()> {
    let value = value.as_object().ok_or("XHTTP headers must be an object")?;
    let reserved = [
        "host",
        "connection",
        "proxy-connection",
        "keep-alive",
        "content-length",
        "transfer-encoding",
        "upgrade",
        "te",
        "trailer",
        "cookie",
        "content-type",
        "accept-encoding",
        "x-padding",
        "x-session",
        "x-seq",
        "referer",
        "__proto__",
    ];
    let mut seen = HashSet::new();
    let mut bytes = 0;
    if value.len() > 16 {
        return Err("Too many XHTTP headers".into());
    }
    for (name, value) in value {
        let value = value
            .as_str()
            .ok_or("XHTTP header values must be strings")?;
        let lower = name.to_ascii_lowercase();
        if name.is_empty()
            || name.len() > 64
            || !name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"!#$%&'*+.^_`|~-".contains(&c))
            || reserved.contains(&lower.as_str())
            || !seen.insert(lower)
            || value.len() > 512
            || !value.bytes().all(|c| (0x20..=0x7e).contains(&c))
        {
            return Err("Invalid, reserved or repeated XHTTP header".into());
        }
        bytes += name.len() + value.len();
    }
    if bytes > 4096 {
        return Err("XHTTP headers exceed 4096 bytes".into());
    }
    Ok(())
}

const XMUX_RANGES: &[(&str, u64, u64)] = &[
    ("maxConcurrency", 0, 1024),
    ("maxConnections", 0, 1024),
    ("cMaxReuseTimes", 0, 1_000_000),
    ("hMaxRequestTimes", 0, 1_000_000),
    ("hMaxReusableSecs", 0, 86400),
];

fn xmux(input: &Value) -> CoreResult<Value> {
    let mut value = object(
        input,
        &[
            "maxConcurrency",
            "maxConnections",
            "cMaxReuseTimes",
            "hMaxRequestTimes",
            "hMaxReusableSecs",
            "hKeepAlivePeriod",
        ],
    )?;
    ranges(&mut value, XMUX_RANGES)?;
    integer(&value, "hKeepAlivePeriod", -1, 3600)?;
    let positive = |key| {
        value
            .get(key)
            .is_some_and(|v| range(v, 0, 1024).is_ok_and(|(_, _, upper)| upper > 0))
    };
    if positive("maxConcurrency") && positive("maxConnections") {
        return Err("XHTTP maxConcurrency and maxConnections are mutually exclusive".into());
    }
    Ok(Value::Object(value))
}

fn common(value: &mut Object) -> CoreResult<()> {
    if let Some(input) = value.get("headers") {
        headers(input)?;
    }
    ranges(value, &[("xPaddingBytes", 0, 8192)])?;
    boolean(value, "noGRPCHeader")?;
    if let Some(input) = value.get("xmux") {
        value.insert("xmux".into(), xmux(input)?);
    }
    Ok(())
}

fn address(value: &Value) -> CoreResult<()> {
    let value = value.as_str().ok_or("XHTTP address must be a string")?;
    if value.is_empty() || value.len() > 253 {
        return Err("Invalid XHTTP address".into());
    }
    if value.parse::<IpAddr>().is_ok() {
        return Ok(());
    }
    if value.bytes().all(|c| c.is_ascii_digit() || c == b'.')
        || !value.split('.').all(|part| {
            !part.is_empty()
                && part.len() <= 63
                && part.as_bytes()[0].is_ascii_alphanumeric()
                && part.as_bytes()[part.len() - 1].is_ascii_alphanumeric()
                && part.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
    {
        return Err("Invalid XHTTP ASCII domain or IP address".into());
    }
    Ok(())
}

fn download(input: &Value) -> CoreResult<Value> {
    let mut value = object(
        input,
        &[
            "address",
            "port",
            "network",
            "security",
            "tlsSettings",
            "xhttpSettings",
        ],
    )?;
    address(
        value
            .get("address")
            .ok_or("Missing XHTTP download address")?,
    )?;
    if !value
        .get("port")
        .and_then(Value::as_u64)
        .is_some_and(|p| (1..=65535).contains(&p))
        || value.get("network") != Some(&json!("xhttp"))
    {
        return Err("XHTTP download requires a valid port and network xhttp".into());
    }
    match value.get("security").and_then(Value::as_str) {
        Some("none") if !value.contains_key("tlsSettings") => {}
        Some("tls") => {
            let mut tls = object(
                value
                    .get("tlsSettings")
                    .ok_or("Missing XHTTP download TLS settings")?,
                &["serverName", "allowInsecure", "alpn", "fingerprint"],
            )?;
            address(tls.get("serverName").ok_or("Missing XHTTP download SNI")?)?;
            tls.entry("allowInsecure").or_insert(json!(false));
            tls.entry("alpn").or_insert(json!([]));
            tls.entry("fingerprint").or_insert(json!(""));
            boolean(&tls, "allowInsecure")?;
            if tls["allowInsecure"] != false {
                return Err("XHTTP download TLS must verify certificates; allowInsecure true is unsupported by current Xray".into());
            }
            let alpn = tls["alpn"]
                .as_array()
                .ok_or("Invalid XHTTP download ALPN")?;
            if alpn.len() > 2
                || alpn
                    .iter()
                    .any(|v| !matches!(v.as_str(), Some("h2" | "http/1.1")))
                || (alpn.len() == 2 && alpn[0] == alpn[1])
            {
                return Err("Invalid XHTTP download ALPN".into());
            }
            if !matches!(
                tls["fingerprint"].as_str(),
                Some(
                    "" | "chrome"
                        | "firefox"
                        | "safari"
                        | "edge"
                        | "random"
                        | "ios"
                        | "qq"
                        | "unsafe"
                )
            ) {
                return Err("Invalid XHTTP download TLS fingerprint".into());
            }
            // Xray's uTLS preset owns ALPN and can negotiate h2 even when its
            // XHTTP transport is configured for H1. Standard TLS honors H1.
            if alpn == &[json!("http/1.1")] && tls["fingerprint"] != "unsafe" {
                return Err(
                    "XHTTP download HTTP/1.1 over TLS requires fingerprint unsafe (standard TLS)"
                        .into(),
                );
            }
            value.insert("tlsSettings".into(), Value::Object(tls));
        }
        _ => {
            return Err(
                "XHTTP download security must be explicit none or tls with matching settings"
                    .into(),
            );
        }
    }
    let mut http = object(
        value
            .get("xhttpSettings")
            .ok_or("Missing XHTTP download transport")?,
        &[
            "path",
            "host",
            "headers",
            "xPaddingBytes",
            "noGRPCHeader",
            "xmux",
        ],
    )?;
    let path = http
        .get("path")
        .and_then(Value::as_str)
        .ok_or("Missing XHTTP download path")?;
    if !path.starts_with('/')
        || path.len() > 2048
        || path.encode_utf16().count() > 1024
        || path
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == '\u{feff}' || c == '#')
    {
        return Err("Invalid XHTTP download path".into());
    }
    http.entry("host").or_insert(json!(""));
    let host = http["host"].as_str().ok_or("Invalid XHTTP download Host")?;
    if host.len() > 253
        || host.chars().any(|c| {
            c.is_control() || c.is_whitespace() || c == '\u{feff}' || ",\\/=?#@;".contains(c)
        })
    {
        return Err("Invalid XHTTP download Host".into());
    }
    common(&mut http)?;
    value.insert("xhttpSettings".into(), Value::Object(http));
    Ok(Value::Object(value))
}

pub fn normalize_extra(input: &Value) -> CoreResult<Value> {
    if input.to_string().len() > 16384 {
        return Err("XHTTP extra exceeds 16 KiB".into());
    }
    let mut value = object(
        input,
        &[
            "headers",
            "xPaddingBytes",
            "noGRPCHeader",
            "noSSEHeader",
            "scMaxEachPostBytes",
            "scMinPostsIntervalMs",
            "scMaxBufferedPosts",
            "scStreamUpServerSecs",
            "xmux",
            "downloadSettings",
        ],
    )?;
    common(&mut value)?;
    boolean(&value, "noSSEHeader")?;
    ranges(
        &mut value,
        &[
            ("scMaxEachPostBytes", 1, 4 * 1024 * 1024),
            ("scMinPostsIntervalMs", 1, 60000),
            ("scStreamUpServerSecs", 1, 3600),
        ],
    )?;
    integer(&value, "scMaxBufferedPosts", 1, 1024)?;
    if let Some(input) = value.get("downloadSettings") {
        value.insert("downloadSettings".into(), download(input)?);
    }
    let value = Value::Object(value);
    if value.to_string().len() > 16384 {
        return Err("XHTTP extra exceeds 16 KiB".into());
    }
    Ok(value)
}

fn padding(value: &Value) -> (u64, u64) {
    let (_, start, end) = value
        .get("xPaddingBytes")
        .and_then(|v| range(v, 0, 8192).ok())
        .unwrap_or_default();
    if end == 0 { (100, 1000) } else { (start, end) }
}

pub fn clash_supported(extra: &Value) -> bool {
    let Some(download) = extra.get("downloadSettings") else {
        return true;
    };
    let http = &download["xhttpSettings"];
    // Mihomo shallow-copies padding and gRPC-header behavior from its upload.
    !http["path"].as_str().unwrap_or_default().contains('?')
        && padding(extra) == padding(http)
        && extra["noGRPCHeader"].as_bool().unwrap_or(false)
            == http["noGRPCHeader"].as_bool().unwrap_or(false)
}

fn clash_xmux(value: &Value) -> Value {
    let fields = [
        ("maxConcurrency", "max-concurrency"),
        ("maxConnections", "max-connections"),
        ("cMaxReuseTimes", "c-max-reuse-times"),
        ("hMaxRequestTimes", "h-max-request-times"),
        ("hMaxReusableSecs", "h-max-reusable-secs"),
    ];
    let mut result =
        json!({"h-keep-alive-period": value["hKeepAlivePeriod"].as_i64().unwrap_or(0)});
    let mut all_zero = result["h-keep-alive-period"] == 0;
    for (from, to) in fields {
        let v = value.get(from).cloned().unwrap_or(json!("0"));
        all_zero &= range(&v, 0, 1_000_000).is_ok_and(|(_, _, end)| end == 0);
        result[to] = v;
    }
    // Xray applies these defaults only when its entire XmuxConfig is zero.
    if all_zero {
        result["max-connections"] = json!("3");
        result["h-max-request-times"] = json!("600-900");
        result["h-max-reusable-secs"] = json!("1800-3000");
    }
    result
}

pub fn apply_clash(extra: &Value, options: &mut Value) {
    for (from, to) in [
        ("headers", "headers"),
        ("noGRPCHeader", "no-grpc-header"),
        ("scMaxEachPostBytes", "sc-max-each-post-bytes"),
        ("scMinPostsIntervalMs", "sc-min-posts-interval-ms"),
    ] {
        if let Some(value) = extra.get(from) {
            options[to] = value.clone();
        }
    }
    if extra.get("xPaddingBytes").is_some() {
        let (start, end) = padding(extra);
        options["x-padding-bytes"] = json!(format!("{start}-{end}"));
    }
    options["reuse-settings"] = clash_xmux(&extra["xmux"]);
    // noSSEHeader, scMaxBufferedPosts and scStreamUpServerSecs configure the
    // server response/buffering only. They remain in node config and URI extra.
    if let Some(download) = extra.get("downloadSettings") {
        let http = &download["xhttpSettings"];
        let tls = &download["tlsSettings"];
        let enabled = download["security"] == "tls";
        options["download-settings"] = json!({
            "server": download["address"], "port": download["port"], "tls": enabled,
            "path": http["path"], "host": http["host"],
            "headers": http.get("headers").cloned().unwrap_or(json!({})),
            "reuse-settings": clash_xmux(&http["xmux"]),
            "servername": if enabled { tls["serverName"].as_str().unwrap_or_default() } else { "" },
            "skip-cert-verify": enabled && tls["allowInsecure"].as_bool().unwrap_or(false),
            "alpn": if enabled { tls.get("alpn").cloned().unwrap_or(json!([])) } else { json!(["http/1.1"]) },
            "client-fingerprint": if enabled { match tls["fingerprint"].as_str().unwrap_or_default() {
                "" => "chrome", "unsafe" => "none", value => value,
            } } else { "none" },
            "ech-opts": {"enable": false},
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges_headers_and_recursive_settings_fail_closed() {
        for value in [
            json!({"extra": {}}),
            json!({"headers": {"Host": "a"}}),
            json!({"headers": {"Referer": "a"}}),
            json!({"headers": {"__proto__": "a"}}),
            json!({"headers": {"X-Test": "a", "x-test": "b"}}),
            json!({"headers": {"X-Test": "a\r\nInjected: true"}}),
            json!({"headers": {"X-Test": 1}}),
            json!({"xPaddingBytes": "0-5"}),
            json!({"xPaddingBytes": "01"}),
            json!({"xPaddingBytes": "32-16"}),
            json!({"xPaddingBytes": 8193}),
            json!({"scMaxEachPostBytes": 0}),
            json!({"scMaxBufferedPosts": "1"}),
            json!({"xmux": {"maxConcurrency": 1, "maxConnections": 1}}),
            json!({"xmux": {"hKeepAlivePeriod": -2}}),
            json!({"xmux": {"hKeepAlivePeriod": "1"}}),
            json!({"xmux": {"privateKey": "secret"}}),
        ] {
            assert!(normalize_extra(&value).is_err(), "{value}");
        }
        let value = normalize_extra(&json!({"xPaddingBytes": 0, "scMaxEachPostBytes": 1024,
            "scMaxBufferedPosts": 16, "xmux": {"maxConcurrency": "0-2", "hKeepAlivePeriod": -1}}))
        .unwrap();
        assert_eq!(value["xPaddingBytes"], "0");
        assert_eq!(value["scMaxEachPostBytes"], "1024");
        assert_eq!(value["scMaxBufferedPosts"], 16);
        assert_eq!(value["xmux"]["hKeepAlivePeriod"], -1);
    }

    #[test]
    fn xmux_defaults_and_zero_padding_follow_xray_semantics() {
        for value in [
            json!({}),
            json!({"maxConnections": "0-0", "hKeepAlivePeriod": 0}),
        ] {
            assert_eq!(clash_xmux(&value)["max-connections"], "3");
            assert_eq!(clash_xmux(&value)["h-max-request-times"], "600-900");
        }
        let explicit = clash_xmux(&json!({"hKeepAlivePeriod": -1}));
        assert_eq!(explicit["max-connections"], "0");
        assert_eq!(explicit["h-max-request-times"], "0");
        assert_eq!(explicit["h-keep-alive-period"], -1);
        assert_eq!(padding(&json!({"xPaddingBytes": "0-0"})), (100, 1000));
    }
}
