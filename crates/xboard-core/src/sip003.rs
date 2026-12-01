//! Portable v2ray-plugin WebSocket/WSS subset. SIP003 wraps TCP only.
use crate::{CoreResult, model::Sip003};
use serde_json::{Value, json};
use std::net::IpAddr;

fn host_valid(value: &str) -> bool {
    if value.parse::<IpAddr>().is_ok() {
        return true;
    }
    value.is_ascii()
        && !value.bytes().all(|c| c.is_ascii_digit() || c == b'.')
        && value.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && label.as_bytes()[0].is_ascii_alphanumeric()
                && label.as_bytes()[label.len() - 1].is_ascii_alphanumeric()
                && label
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
}
pub fn validate(value: &Sip003) -> CoreResult<()> {
    if value.host.len() > 253 || (!value.host.is_empty() && !host_valid(&value.host)) {
        return Err("SIP003 host must be an ASCII domain or IP without port or brackets".into());
    }
    if !value.path.starts_with('/')
        || value.path.len() > 1024
        || !value
            .path
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"/_.~!$&'()*+,;=:@-".contains(&c))
    {
        return Err(
            "SIP003 path must be a plain ASCII absolute path without query or percent encoding"
                .into(),
        );
    }
    if value.enabled && value.host.is_empty() {
        return Err("Enabled SIP003 requires an explicit host".into());
    }
    if !value.enabled && *value != Sip003::default() {
        return Err("Disabled SIP003 must use default settings".into());
    }
    Ok(())
}
fn escape(value: &str) -> String {
    let mut result = String::with_capacity(value.len());
    for c in value.chars() {
        if matches!(c, '\\' | ';' | '=') {
            result.push('\\');
        }
        result.push(c);
    }
    result
}
pub fn options(value: &Sip003) -> String {
    format!(
        "mode=websocket;host={};path={};mux={}{}",
        escape(&value.host),
        escape(&value.path),
        u8::from(value.mux),
        if value.tls { ";tls" } else { "" }
    )
}
pub fn clash(value: &Sip003) -> Value {
    json!({"mode":"websocket", "host":value.host, "path":value.path,
        "tls":value.tls, "mux":value.mux, "skip-cert-verify":false})
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn strict_public_settings_and_options() {
        let mut value = Sip003 {
            enabled: true,
            host: "ws.example.test".into(),
            path: "/ws;a=b".into(),
            tls: true,
            mux: false,
        };
        validate(&value).unwrap();
        assert_eq!(
            options(&value),
            "mode=websocket;host=ws.example.test;path=/ws\\;a\\=b;mux=0;tls"
        );
        for bad in [
            "",
            "999.999.999.999",
            "a..b",
            "-host.test",
            "a.test:443",
            "[::1]",
            "é.test",
        ] {
            value.host = bad.into();
            assert!(validate(&value).is_err(), "host: {bad}");
        }
        value.host = "::1".into();
        validate(&value).unwrap();
        for bad in [
            "",
            "relative",
            "/a?b",
            "/a%20b",
            "/a#b",
            "/a\\b",
            "/é",
            "/a\u{feff}",
            "/a\r\n",
        ] {
            value.path = bad.into();
            assert!(validate(&value).is_err(), "path: {bad}");
        }
        value.path = "/".into();
        value.enabled = false;
        assert!(validate(&value).is_err());
        validate(&Sip003::default()).unwrap();
        assert!(serde_json::from_value::<Sip003>(json!({"plugin":"v2ray-plugin"})).is_err());
        assert!(serde_json::from_value::<Sip003>(json!([])).is_err());
        assert!(serde_json::from_value::<Sip003>(json!([false, "", "/", false, true])).is_err());
    }
}
