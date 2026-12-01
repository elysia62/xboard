use crate::{
    CoreResult,
    model::{Format, Node, Protocol},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Brutal {
    pub enabled: bool,
    pub up_mbps: u32,
    pub down_mbps: u32,
}
impl<'de> Deserialize<'de> for Brutal {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let object = serde_json::Map::<String, Value>::deserialize(deserializer)?;
        #[derive(Default, Deserialize)]
        #[serde(default, deny_unknown_fields)]
        struct Fields {
            enabled: bool,
            up_mbps: u32,
            down_mbps: u32,
        }
        let f: Fields =
            serde_json::from_value(Value::Object(object)).map_err(serde::de::Error::custom)?;
        Ok(Self {
            enabled: f.enabled,
            up_mbps: f.up_mbps,
            down_mbps: f.down_mbps,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Multiplex {
    pub enabled: bool,
    pub protocol: String,
    pub max_connections: u32,
    pub min_streams: u32,
    pub max_streams: u32,
    pub padding: bool,
    pub brutal: Brutal,
}
impl Default for Multiplex {
    fn default() -> Self {
        Self {
            enabled: false,
            protocol: "yamux".into(),
            max_connections: 0,
            min_streams: 0,
            max_streams: 0,
            padding: false,
            brutal: Brutal::default(),
        }
    }
}
impl<'de> Deserialize<'de> for Multiplex {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let object = serde_json::Map::<String, Value>::deserialize(deserializer)?;
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Fields {
            #[serde(default)]
            enabled: bool,
            #[serde(default = "default_protocol")]
            protocol: String,
            #[serde(default)]
            max_connections: u32,
            #[serde(default)]
            min_streams: u32,
            #[serde(default)]
            max_streams: u32,
            #[serde(default)]
            padding: bool,
            #[serde(default)]
            brutal: Brutal,
        }
        fn default_protocol() -> String {
            "yamux".into()
        }
        let f: Fields =
            serde_json::from_value(Value::Object(object)).map_err(serde::de::Error::custom)?;
        Ok(Self {
            enabled: f.enabled,
            protocol: f.protocol,
            max_connections: f.max_connections,
            min_streams: f.min_streams,
            max_streams: f.max_streams,
            padding: f.padding,
            brutal: f.brutal,
        })
    }
}

pub fn validate(n: &Node) -> CoreResult<()> {
    let m = &n.multiplex;
    if !["smux", "yamux", "h2mux"].contains(&m.protocol.as_str())
        || m.max_connections > 1024
        || m.min_streams > 65535
        || m.max_streams > 65535
        || m.brutal.up_mbps > 100_000
        || m.brutal.down_mbps > 100_000
    {
        return Err("Invalid multiplex protocol or limits".into());
    }
    if !m.enabled && m != &Multiplex::default() {
        return Err("Disabled multiplex must use default settings".into());
    }
    if m.max_streams > 0 && (m.max_connections > 0 || m.min_streams > 0) {
        return Err("Multiplex max_streams conflicts with max_connections/min_streams".into());
    }
    if m.min_streams > 0 && m.max_connections == 0 {
        return Err("Multiplex min_streams requires max_connections".into());
    }
    if m.brutal.enabled && (m.max_connections > 0 || m.min_streams > 0 || m.max_streams > 0) {
        return Err(
            "Brutal uses one multiplex connection; connection/stream limits cannot be set".into(),
        );
    }
    if (m.brutal.enabled && (m.brutal.up_mbps == 0 || m.brutal.down_mbps == 0))
        || (!m.brutal.enabled && (m.brutal.up_mbps > 0 || m.brutal.down_mbps > 0))
    {
        return Err(
            "Brutal requires positive upload/download bandwidth when enabled, zero when disabled"
                .into(),
        );
    }
    if !m.enabled {
        return Ok(());
    }
    if !matches!(
        n.protocol,
        Protocol::Vmess | Protocol::Vless | Protocol::Trojan
    ) {
        return Err("Multiplex requires VMess, VLESS or Trojan".into());
    }
    if n.transport.kind == "xhttp" || !n.flow.is_empty() || n.encryption != "none" {
        return Err("Multiplex cannot be combined with XHTTP, Vision or VLESS encryption".into());
    }
    if m.brutal.enabled && n.transport.kind != "tcp" {
        return Err("Brutal requires TCP transport".into());
    }
    Ok(())
}

pub fn supported(n: &Node, format: Format) -> bool {
    !n.multiplex.enabled || matches!(format, Format::Clash | Format::SingBox)
}

pub fn outbound(m: &Multiplex, clash: bool) -> Value {
    let mut v = json!({ "enabled": true, "protocol": m.protocol, "padding": m.padding });
    for (sing, meta, value) in [
        ("max_connections", "max-connections", m.max_connections),
        ("min_streams", "min-streams", m.min_streams),
        ("max_streams", "max-streams", m.max_streams),
    ] {
        if value > 0 {
            v[if clash { meta } else { sing }] = json!(value);
        }
    }
    if m.brutal.enabled {
        v[if clash { "brutal-opts" } else { "brutal" }] = if clash {
            json!({ "enabled": true, "up": m.brutal.up_mbps, "down": m.brutal.down_mbps })
        } else {
            json!({ "enabled": true, "up_mbps": m.brutal.up_mbps, "down_mbps": m.brutal.down_mbps })
        };
    }
    v
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{model::SubscriptionInput, subscription::render};

    fn input(mux: Value, format: &str) -> SubscriptionInput {
        serde_json::from_value(json!({
            "format":format,"credential":"550e8400-e29b-41d4-a716-446655440000",
            "nodes":[{"id":1,"name":"mux","protocol":"vmess","host":"node.test","port":443,"multiplex":mux}]
        })).unwrap()
    }

    #[test]
    fn native_outputs_preserve_limits_padding_and_asymmetric_brutal() {
        for protocol in ["smux", "yamux", "h2mux"] {
            for (format, field) in [("clash", "smux"), ("sing_box", "multiplex")] {
                let result = render(input(json!({"enabled":true,"protocol":protocol,"max_connections":4,"min_streams":8,"padding":true}), format)).unwrap();
                let value: Value = serde_json::from_str(&result.content).unwrap();
                let node = if format == "clash" {
                    &value["proxies"][0]
                } else {
                    &value["outbounds"][2]
                };
                let multiplex = &node[field];
                assert_eq!(multiplex["protocol"], protocol);
                assert_eq!(multiplex["padding"], true);
                assert_eq!(
                    multiplex[if format == "clash" {
                        "max-connections"
                    } else {
                        "max_connections"
                    }],
                    4
                );
                assert_eq!(
                    multiplex[if format == "clash" {
                        "min-streams"
                    } else {
                        "min_streams"
                    }],
                    8
                );
                assert!(
                    multiplex.get("max_streams").is_none()
                        && multiplex.get("max-streams").is_none()
                );
                let result = render(input(json!({"enabled":true,"protocol":protocol,"brutal":{"enabled":true,"up_mbps":20,"down_mbps":80}}), format)).unwrap();
                let value: Value = serde_json::from_str(&result.content).unwrap();
                let b = if format == "clash" {
                    &value["proxies"][0]["smux"]["brutal-opts"]
                } else {
                    &value["outbounds"][2]["multiplex"]["brutal"]
                };
                assert_eq!(b[if format == "clash" { "up" } else { "up_mbps" }], 20);
                assert_eq!(
                    b[if format == "clash" {
                        "down"
                    } else {
                        "down_mbps"
                    }],
                    80
                );
            }
        }
        for format in [
            "base64",
            "surge",
            "quantumult_x",
            "loon",
            "stash",
            "surfboard",
            "shadowrocket",
            "shadowsocks",
        ] {
            let result = render(input(json!({"enabled":true,"padding":true}), format)).unwrap();
            assert_eq!(result.count, 0, "{format}");
            assert_eq!(result.warnings.len(), 1);
        }
        let value: Value =
            serde_json::from_str(&render(input(json!({}), "sing_box")).unwrap().content).unwrap();
        assert!(value["outbounds"][2].get("multiplex").is_none());
    }

    #[test]
    fn invalid_ignored_limits_and_unverified_combinations_are_rejected() {
        for invalid in [
            json!({"enabled":true,"protocol":"mux.cool"}),
            json!({"protocol":"smux"}),
            json!({"enabled":true,"max_connections":1025}),
            json!({"enabled":true,"max_streams":65536}),
            json!({"enabled":true,"min_streams":1}),
            json!({"enabled":true,"max_streams":8,"max_connections":2}),
            json!({"enabled":true,"max_streams":8,"min_streams":2}),
            json!({"enabled":true,"brutal":{"enabled":true,"up_mbps":0,"down_mbps":10}}),
            json!({"enabled":true,"brutal":{"up_mbps":10}}),
            json!({"enabled":true,"brutal":{"enabled":true,"up_mbps":100001,"down_mbps":10}}),
            json!({"enabled":true,"max_connections":1,"brutal":{"enabled":true,"up_mbps":10,"down_mbps":10}}),
        ] {
            assert!(
                render(input(invalid.clone(), "sing_box")).is_err(),
                "{invalid}"
            );
        }
        let mut value = input(json!({"enabled":true}), "sing_box");
        for protocol in [
            Protocol::Shadowsocks,
            Protocol::Hysteria2,
            Protocol::Tuic,
            Protocol::Anytls,
            Protocol::Naive,
            Protocol::Socks,
            Protocol::Http,
        ] {
            value.nodes[0].protocol = protocol;
            assert!(validate(&value.nodes[0]).is_err());
        }
        value.nodes[0].protocol = Protocol::Vless;
        value.nodes[0].flow = "xtls-rprx-vision".into();
        assert!(validate(&value.nodes[0]).is_err());
        value.nodes[0].flow.clear();
        value.nodes[0].transport.kind = "xhttp".into();
        assert!(validate(&value.nodes[0]).is_err());
        value.nodes[0].transport.kind = "tcp".into();
        value.nodes[0].encryption = "mlkem768x25519plus.native.0rtt.fixture".into();
        assert!(validate(&value.nodes[0]).is_err());
    }

    #[test]
    fn objects_reject_unknown_fields_arrays_nulls_and_nonintegers() {
        for value in [
            json!([]),
            json!(null),
            json!(true),
            json!({"unknown":true}),
            json!({"max_streams":1.5}),
            json!({"max_connections":-1}),
            json!({"brutal":[]}),
            json!({"brutal":null}),
            json!({"brutal":{"upload":10}}),
        ] {
            assert!(serde_json::from_value::<Multiplex>(value).is_err());
        }
    }
}
