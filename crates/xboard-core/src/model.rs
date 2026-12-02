use serde::{Deserialize, Serialize};

// Public nested settings are JSON objects, never positional arrays. Delegating
// the map directly also keeps serde's duplicate-field rejection intact.
macro_rules! object_deserializer {
    ($name:ident { $($field:ident: $kind:ty),+ $(,)? }) => {
        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                #[derive(Deserialize)]
                #[serde(default, deny_unknown_fields)]
                struct Fields { $($field: $kind),+ }
                impl Default for Fields {
                    fn default() -> Self {
                        let defaults = $name::default();
                        Self { $($field: defaults.$field),+ }
                    }
                }
                struct ObjectVisitor;
                impl<'de> serde::de::Visitor<'de> for ObjectVisitor {
                    type Value = $name;
                    fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                        formatter.write_str("a settings object")
                    }
                    fn visit_map<A: serde::de::MapAccess<'de>>(self, map: A) -> Result<Self::Value, A::Error> {
                        let fields = Fields::deserialize(serde::de::value::MapAccessDeserializer::new(map))?;
                        Ok($name { $($field: fields.$field),+ })
                    }
                }
                deserializer.deserialize_map(ObjectVisitor)
            }
        }
    };
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Protocol {
    Vmess,
    Vless,
    Trojan,
    Shadowsocks,
    Hysteria2,
    Tuic,
    Anytls,
    Naive,
    Socks,
    Http,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Format {
    Clash,
    #[serde(rename = "clashmeta")]
    ClashMeta,
    SingBox,
    Surge,
    QuantumultX,
    Base64,
    Loon,
    Stash,
    Surfboard,
    Shadowrocket,
    Shadowsocks,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Transport {
    pub kind: String,
    pub path: String,
    pub host: String,
    pub hosts: Vec<String>,
    pub service_name: String,
    pub max_early_data: u32,
    pub early_data_header_name: String,
    pub mode: String,
    pub extra: serde_json::Value,
}
impl Default for Transport {
    fn default() -> Self {
        Self {
            kind: "tcp".into(),
            path: "/".into(),
            host: String::new(),
            hosts: Vec::new(),
            service_name: String::new(),
            max_early_data: 0,
            early_data_header_name: String::new(),
            mode: "auto".into(),
            extra: serde_json::json!({}),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Tls {
    pub enabled: bool,
    pub server_name: String,
    pub insecure: bool,
    pub alpn: Vec<String>,
    pub fingerprint: String,
    pub reality_public_key: String,
    pub reality_short_id: String,
    pub ech: Ech,
}
object_deserializer!(Tls {
    enabled: bool,
    server_name: String,
    insecure: bool,
    alpn: Vec<String>,
    fingerprint: String,
    reality_public_key: String,
    reality_short_id: String,
    ech: Ech,
});

/// Private ECH keys never enter the subscription model.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Ech {
    pub enabled: bool,
    pub config: String,
    pub query_server_name: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Ss2022 {
    /// Shared identity key for this multi-user server; subscriber receives server:user keys.
    pub server_key: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Sip003 {
    pub enabled: bool,
    pub host: String,
    pub path: String,
    pub tls: bool,
    pub mux: bool,
}
impl<'de> Deserialize<'de> for Sip003 {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        // Derived struct deserializers also accept JSON sequences. This public
        // boundary must match the strict object accepted by the TypeScript API.
        let object = serde_json::Map::<String, serde_json::Value>::deserialize(deserializer)?;
        #[derive(Deserialize)]
        #[serde(default, deny_unknown_fields)]
        struct Fields {
            enabled: bool,
            host: String,
            path: String,
            tls: bool,
            mux: bool,
        }
        impl Default for Fields {
            fn default() -> Self {
                Self {
                    enabled: false,
                    host: String::new(),
                    path: "/".into(),
                    tls: false,
                    mux: true,
                }
            }
        }
        let fields: Fields = serde_json::from_value(serde_json::Value::Object(object))
            .map_err(serde::de::Error::custom)?;
        Ok(Self {
            enabled: fields.enabled,
            host: fields.host,
            path: fields.path,
            tls: fields.tls,
            mux: fields.mux,
        })
    }
}
impl Default for Sip003 {
    fn default() -> Self {
        Self {
            enabled: false,
            host: String::new(),
            path: "/".into(),
            tls: false,
            mux: true,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct HysteriaObfs {
    pub enabled: bool,
    pub password: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Hysteria2Settings {
    pub obfs: HysteriaObfs,
    pub up_mbps: u32,
    pub down_mbps: u32,
    pub ports: String,
    pub hop_interval: u32,
}
impl<'de> Deserialize<'de> for Hysteria2Settings {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let object = serde_json::Map::<String, serde_json::Value>::deserialize(deserializer)?;
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Fields {
            #[serde(default)]
            obfs: HysteriaObfs,
            #[serde(default)]
            up_mbps: u32,
            #[serde(default)]
            down_mbps: u32,
            #[serde(default)]
            ports: String,
            #[serde(default = "default_hop_interval")]
            hop_interval: u32,
        }
        fn default_hop_interval() -> u32 {
            30
        }
        let fields: Fields = serde_json::from_value(serde_json::Value::Object(object))
            .map_err(serde::de::Error::custom)?;
        Ok(Self {
            obfs: fields.obfs,
            up_mbps: fields.up_mbps,
            down_mbps: fields.down_mbps,
            ports: fields.ports,
            hop_interval: fields.hop_interval,
        })
    }
}
impl Default for Hysteria2Settings {
    fn default() -> Self {
        Self {
            obfs: HysteriaObfs::default(),
            up_mbps: 0,
            down_mbps: 0,
            ports: String::new(),
            hop_interval: 30,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TuicSettings {
    pub congestion_control: String,
    pub udp_relay_mode: String,
    pub heartbeat: String,
    pub zero_rtt_handshake: bool,
}
object_deserializer!(TuicSettings {
    congestion_control: String,
    udp_relay_mode: String,
    heartbeat: String,
    zero_rtt_handshake: bool,
});

impl Default for TuicSettings {
    fn default() -> Self {
        Self {
            congestion_control: "bbr".into(),
            udp_relay_mode: "native".into(),
            heartbeat: "10s".into(),
            zero_rtt_handshake: false,
        }
    }
}

/// Client session settings only; server padding rules never enter a subscription.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AnytlsSettings {
    pub idle_session_check_interval: String,
    pub idle_session_timeout: String,
    pub min_idle_session: u32,
}
object_deserializer!(AnytlsSettings {
    idle_session_check_interval: String,
    idle_session_timeout: String,
    min_idle_session: u32,
});

impl Default for AnytlsSettings {
    fn default() -> Self {
        Self {
            idle_session_check_interval: "30s".into(),
            idle_session_timeout: "30s".into(),
            min_idle_session: 0,
        }
    }
}

/// Only public TLS settings enter the renderer. Private node keys have no field here.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Node {
    #[serde(skip)]
    pub display_prefix: &'static str,
    #[serde(skip)]
    pub information_row: bool,
    #[serde(default)]
    pub multiplex: crate::multiplex::Multiplex,
    pub id: u32,
    /// Persistent server UUID used by SIP008; legacy formats do not require it.
    #[serde(default)]
    pub subscription_id: String,
    pub name: String,
    pub protocol: Protocol,
    pub host: String,
    pub port: u16,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub transport: Transport,
    #[serde(default)]
    pub tls: Tls,
    #[serde(default = "default_cipher")]
    pub cipher: String,
    #[serde(default)]
    pub flow: String,
    #[serde(default)]
    pub ss2022: Ss2022,
    #[serde(default)]
    pub sip003: Sip003,
    #[serde(default)]
    pub hysteria2: Hysteria2Settings,
    #[serde(default)]
    pub tuic: TuicSettings,
    #[serde(default)]
    pub anytls: AnytlsSettings,
    #[serde(default = "default_encryption")]
    pub encryption: String,
}

fn default_encryption() -> String {
    "none".into()
}

fn default_cipher() -> String {
    "aes-128-gcm".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubscriptionInput {
    pub format: Format,
    pub credential: String,
    #[serde(default)]
    pub user_id: u64,
    pub nodes: Vec<Node>,
    #[serde(default)]
    pub show_protocol: bool,
    #[serde(default)]
    pub information_labels: Vec<String>,
    #[serde(default)]
    pub include: Vec<String>,
    #[serde(default)]
    pub exclude: Vec<String>,
    #[serde(default)]
    pub types: Vec<Protocol>,
    #[serde(default)]
    pub template: Option<serde_json::Value>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SubscriptionOutput {
    pub content: String,
    pub content_type: String,
    pub count: usize,
    pub warnings: Vec<String>,
}
