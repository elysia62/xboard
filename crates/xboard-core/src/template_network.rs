//! Explicit native DNS and TUN subsets; nothing here opens sockets or fetches URLs.
use super::*;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

fn host(value: &str) -> bool {
    value.parse::<IpAddr>().is_ok()
        || (value.len() <= 253
            && value.split('.').all(|part| {
                !part.is_empty()
                    && part.len() <= 63
                    && !part.starts_with('-')
                    && !part.ends_with('-')
                    && part.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
            }))
}
pub(super) fn pattern(value: &str) -> CoreResult<()> {
    let suffix = value
        .strip_prefix("+.")
        .or_else(|| value.strip_prefix("*."))
        .or_else(|| value.strip_prefix('.'))
        .unwrap_or(value);
    if !host(suffix) {
        return Err("DNS domain patterns must be hostnames or *. / +. suffixes".into());
    }
    Ok(())
}
fn ip_prefix(value: &str, family: Option<bool>) -> CoreResult<()> {
    let (ip, prefix) = value
        .split_once('/')
        .ok_or("An explicit IP prefix is required")?;
    let address = ip.parse::<IpAddr>().map_err(|_| "Invalid IP prefix")?;
    if !cidr(value) || family.is_some_and(|v6| v6 != address.is_ipv6()) || prefix.is_empty() {
        return Err("Invalid IP prefix family".into());
    }
    Ok(())
}
fn prefix_list(value: &Value, key: &str) -> CoreResult<()> {
    let list = strings(value, 64, key)?;
    if list.is_empty() {
        return Err(format!("{key} requires at least one prefix"));
    }
    for item in list {
        ip_prefix(&item, None)?;
    }
    Ok(())
}
fn interface(value: &Value) -> CoreResult<()> {
    let value = text(value, "TUN interface")?;
    if value.len() > 15
        || !value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_-".contains(c))
    {
        return Err("Invalid TUN interface name".into());
    }
    Ok(())
}
pub(super) fn endpoint(value: &str, bootstrap: bool) -> CoreResult<()> {
    if value.parse::<IpAddr>().is_ok() {
        return Ok(());
    }
    if bootstrap {
        return Err("Bootstrap DNS servers must use IP literals".into());
    }
    if let Some(rest) = value
        .strip_prefix("tls://")
        .or_else(|| value.strip_prefix("udp://"))
        .or_else(|| value.strip_prefix("tcp://"))
    {
        if rest.contains(['/', '?', '#', '@']) {
            return Err("Invalid DNS server authority".into());
        }
        return https(&json!(format!("https://{rest}")));
    }
    if value.starts_with("https://") {
        return https(&json!(value));
    }
    Err("DNS server must be an IP literal or UDP/TCP/TLS/HTTPS URL".into())
}
fn servers(value: &Value, bootstrap: bool) -> CoreResult<()> {
    let list = if value.is_string() {
        vec![text(value, "DNS server")?.to_owned()]
    } else {
        strings(value, 16, "DNS servers")?
    };
    if list.is_empty() {
        return Err("DNS server list must not be empty".into());
    }
    for server in list {
        endpoint(&server, bootstrap)?;
    }
    Ok(())
}
fn bools(o: &Object, fields: &[&str]) -> CoreResult<()> {
    for field in fields {
        optional_bool(o, field)?;
    }
    Ok(())
}
fn fake_range(value: &Value, v6: bool) -> CoreResult<()> {
    let range = text(value, "fake IP range")?;
    ip_prefix(range, Some(v6))?;
    let (ip, prefix) = range.split_once('/').expect("validated prefix");
    let valid = if v6 {
        ip.parse::<Ipv6Addr>()
            .is_ok_and(|ip| ip.segments()[0] & 0xfe00 == 0xfc00)
            && prefix.parse::<u8>().is_ok_and(|v| v >= 7)
    } else {
        ip.parse::<Ipv4Addr>()
            .is_ok_and(|ip| ip.octets()[0] == 198 && (18..=19).contains(&ip.octets()[1]))
            && prefix.parse::<u8>().is_ok_and(|v| v >= 15)
    };
    if !valid {
        return Err("Fake IP ranges must stay in 198.18.0.0/15 or fc00::/7".into());
    }
    Ok(())
}
pub(super) fn clash_dns(root: &Object, providers: &BTreeSet<String>) -> CoreResult<()> {
    let Some(value) = root.get("dns") else {
        return Ok(());
    };
    let d = object(value, "DNS")?;
    keys(
        d,
        &[
            "enable",
            "listen",
            "ipv6",
            "enhanced-mode",
            "fake-ip-range",
            "fake-ip-filter",
            "fake-ip-filter-mode",
            "use-hosts",
            "use-system-hosts",
            "respect-rules",
            "default-nameserver",
            "nameserver",
            "nameserver-policy",
            "proxy-server-nameserver",
            "direct-nameserver",
            "fallback",
            "fallback-filter",
            "cache-algorithm",
            "prefer-h3",
        ],
        "Clash DNS",
    )?;
    bools(
        d,
        &[
            "enable",
            "ipv6",
            "use-hosts",
            "use-system-hosts",
            "respect-rules",
            "prefer-h3",
        ],
    )?;
    optional_enum(d, "enhanced-mode", &["fake-ip", "redir-host"])?;
    optional_enum(d, "fake-ip-filter-mode", &["blacklist", "whitelist"])?;
    optional_enum(d, "cache-algorithm", &["lru", "arc"])?;
    if let Some(value) = d.get("listen") {
        let address = text(value, "DNS listener")?
            .parse::<SocketAddr>()
            .map_err(|_| "DNS listener requires IP:port")?;
        if !address.ip().is_loopback() || address.port() == 0 {
            return Err("DNS listeners must bind loopback with a nonzero port".into());
        }
    }
    if d.get("enable") == Some(&json!(true)) && !d.contains_key("nameserver") {
        return Err("Enabled DNS requires nameserver".into());
    }
    for key in [
        "default-nameserver",
        "nameserver",
        "proxy-server-nameserver",
        "direct-nameserver",
        "fallback",
    ] {
        if let Some(value) = d.get(key) {
            if !value.is_array() {
                return Err(format!("{key} must be a list"));
            }
            servers(value, key == "default-nameserver")?;
        }
    }
    if d.get("respect-rules") == Some(&json!(true)) && !d.contains_key("proxy-server-nameserver") {
        return Err(
            "respect-rules requires proxy-server-nameserver to avoid resolver recursion".into(),
        );
    }
    if let Some(value) = d.get("nameserver-policy") {
        for (key, value) in object(value, "nameserver-policy")? {
            if let Some(set) = key.strip_prefix("rule-set:") {
                target(set, providers)?;
                if root
                    .get("rule-providers")
                    .and_then(|v| v.get(set))
                    .and_then(|v| v.get("behavior"))
                    == Some(&json!("ipcidr"))
                {
                    return Err(
                        "DNS nameserver-policy requires a domain or classical rule provider".into(),
                    );
                }
            } else {
                pattern(key)?;
            }
            servers(value, false)?;
        }
    }
    if let Some(value) = d.get("fake-ip-range") {
        fake_range(value, false)?;
    }
    if let Some(value) = d.get("fake-ip-filter") {
        for item in strings(value, 200, "fake-ip-filter")? {
            pattern(&item)?;
        }
    }
    if ["fake-ip-range", "fake-ip-filter", "fake-ip-filter-mode"]
        .iter()
        .any(|key| d.contains_key(*key))
        && d.get("enhanced-mode") != Some(&json!("fake-ip"))
    {
        return Err("Fake IP options require enhanced-mode fake-ip".into());
    }
    if let Some(value) = d.get("fallback-filter") {
        if !d.contains_key("fallback") {
            return Err("fallback-filter requires fallback servers".into());
        }
        let f = object(value, "fallback-filter")?;
        keys(f, &["geoip", "ipcidr", "domain"], "fallback-filter")?;
        if f.get("geoip") != Some(&json!(false)) {
            return Err("This template subset requires explicit geoip: false; geodata downloads are not configured".into());
        }
        if let Some(value) = f.get("ipcidr") {
            prefix_list(value, "fallback IP filters")?;
        }
        if let Some(value) = f.get("domain") {
            for item in strings(value, 200, "fallback domain filters")? {
                pattern(&item)?;
            }
        }
    } else if d.contains_key("fallback") {
        return Err("Fallback DNS requires an explicit filter with geoip: false".into());
    }
    Ok(())
}
pub(super) fn clash_tun(root: &Object) -> CoreResult<()> {
    let Some(value) = root.get("tun") else {
        return Ok(());
    };
    let t = object(value, "TUN")?;
    keys(
        t,
        &[
            "enable",
            "stack",
            "device",
            "auto-route",
            "auto-redirect",
            "auto-detect-interface",
            "strict-route",
            "mtu",
            "dns-hijack",
            "route-address",
            "route-exclude-address",
            "udp-timeout",
        ],
        "Clash TUN",
    )?;
    bools(
        t,
        &[
            "enable",
            "auto-route",
            "auto-redirect",
            "auto-detect-interface",
            "strict-route",
        ],
    )?;
    if !t.contains_key("enable") {
        return Err("TUN requires an explicit enable boolean".into());
    }
    optional_enum(t, "stack", &["system", "gvisor", "mixed"])?;
    optional_uint(t, "mtu", 1280, 9000)?;
    optional_uint(t, "udp-timeout", 1, 600)?;
    if let Some(value) = t.get("device") {
        interface(value)?;
    }
    if t.get("auto-route") == Some(&json!(true))
        && t.get("auto-detect-interface") != Some(&json!(true))
    {
        return Err("TUN auto-route requires auto-detect-interface".into());
    }
    if t.get("auto-redirect") == Some(&json!(true)) && t.get("auto-route") != Some(&json!(true)) {
        return Err("TUN auto-redirect requires auto-route".into());
    }
    for key in ["route-address", "route-exclude-address"] {
        if let Some(value) = t.get(key) {
            prefix_list(value, key)?;
        }
    }
    if let Some(value) = t.get("dns-hijack") {
        if root.get("dns").and_then(|d| d.get("enable")) != Some(&json!(true)) {
            return Err("TUN DNS hijacking requires enabled DNS".into());
        }
        for item in strings(value, 8, "dns-hijack")? {
            let address = item
                .strip_prefix("tcp://")
                .or_else(|| item.strip_prefix("udp://"))
                .unwrap_or(&item);
            if address != "any:53" && !address.parse::<SocketAddr>().is_ok_and(|v| v.port() == 53) {
                return Err("DNS hijack targets must be any:53 or an IP address on port 53".into());
            }
        }
    }
    Ok(())
}

/// Returns DNS tags, while validating bootstrap dependency edges and outbound references.
pub(super) fn sing_dns(
    root: &Object,
    targets: &BTreeSet<String>,
    sets: &BTreeSet<String>,
) -> CoreResult<BTreeSet<String>> {
    let Some(value) = root.get("dns") else {
        return Ok(BTreeSet::new());
    };
    let d = object(value, "DNS")?;
    keys(
        d,
        &[
            "servers",
            "rules",
            "final",
            "strategy",
            "disable_cache",
            "disable_expire",
            "cache_capacity",
            "reverse_mapping",
        ],
        "Sing-box DNS",
    )?;
    bools(d, &["disable_cache", "disable_expire", "reverse_mapping"])?;
    optional_enum(
        d,
        "strategy",
        &["prefer_ipv4", "prefer_ipv6", "ipv4_only", "ipv6_only"],
    )?;
    optional_uint(d, "cache_capacity", 1024, 1_000_000)?;
    let list = array(d.get("servers").unwrap_or(&Value::Null), 16, "DNS servers")?;
    if list.is_empty() {
        return Err("DNS requires at least one server".into());
    }
    let mut tags = BTreeSet::new();
    let mut fake = BTreeSet::new();
    let mut deps = BTreeMap::<String, String>::new();
    for value in list {
        let server = object(value, "DNS server")?;
        let tag = field(server, "tag")?;
        name(tag)?;
        if !tags.insert(tag.to_owned()) {
            return Err("Duplicate DNS server tag".into());
        }
        if field(server, "type")? == "fakeip" {
            fake.insert(tag.to_owned());
        }
    }
    for value in list {
        let s = object(value, "DNS server")?;
        let tag = field(s, "tag")?;
        let kind = field(s, "type")?;
        match kind {
            "local" => keys(s, &["type", "tag"], "local DNS")?,
            "fakeip" => {
                keys(
                    s,
                    &["type", "tag", "inet4_range", "inet6_range"],
                    "fake IP DNS",
                )?;
                if !s.contains_key("inet4_range") && !s.contains_key("inet6_range") {
                    return Err("Fake IP DNS requires a range".into());
                }
                if let Some(value) = s.get("inet4_range") {
                    fake_range(value, false)?;
                }
                if let Some(value) = s.get("inet6_range") {
                    fake_range(value, true)?;
                }
            }
            "udp" | "tcp" | "tls" | "https" => {
                let mut allowed = vec![
                    "type",
                    "tag",
                    "server",
                    "server_port",
                    "detour",
                    "domain_resolver",
                ];
                if kind == "tls" || kind == "https" {
                    allowed.push("tls");
                }
                if kind == "https" {
                    allowed.push("path");
                }
                keys(s, &allowed, "DNS server")?;
                let server = field(s, "server")?;
                if !host(server) {
                    return Err("Invalid DNS server hostname".into());
                }
                optional_uint(s, "server_port", 1, 65535)?;
                if let Some(value) = s.get("detour") {
                    target(text(value, "DNS detour")?, targets)?;
                }
                if let Some(value) = s.get("domain_resolver") {
                    let resolver = text(value, "domain_resolver")?;
                    target(resolver, &tags)?;
                    if fake.contains(resolver) {
                        return Err("Fake IP servers cannot bootstrap a DNS server".into());
                    }
                    deps.insert(tag.to_owned(), resolver.to_owned());
                } else if server.parse::<IpAddr>().is_err() {
                    return Err("DNS server hostnames require an explicit domain_resolver".into());
                }
                if let Some(value) = s.get("path") {
                    let path = text(value, "DNS HTTPS path")?;
                    if !path.starts_with('/') || path.contains(['?', '#', '\\']) {
                        return Err("Invalid DNS HTTPS path".into());
                    }
                }
                if let Some(value) = s.get("tls") {
                    let tls = object(value, "DNS TLS")?;
                    keys(tls, &["enabled", "server_name"], "DNS TLS")?;
                    if tls.get("enabled") != Some(&json!(true)) {
                        return Err("DNS TLS must be explicitly enabled".into());
                    }
                    if let Some(value) = tls.get("server_name")
                        && !host(text(value, "DNS TLS name")?)
                    {
                        return Err("Invalid DNS TLS name".into());
                    }
                }
            }
            _ => return Err("Unsupported DNS server type".into()),
        }
    }
    for key in deps.keys() {
        let mut seen = BTreeSet::new();
        let mut item = key;
        while let Some(next) = deps.get(item) {
            if !seen.insert(item) {
                return Err("DNS bootstrap references contain a cycle".into());
            }
            item = next;
        }
    }
    if let Some(value) = d.get("final") {
        let tag = text(value, "DNS final")?;
        target(tag, &tags)?;
        if fake.contains(tag) {
            return Err(
                "DNS final must resolve real addresses; use a matching rule for Fake IP".into(),
            );
        }
    } else if field(object(&list[0], "DNS server")?, "type")? == "fakeip" {
        return Err("Default DNS server cannot be Fake IP".into());
    }
    if let Some(value) = d.get("rules") {
        for value in array(value, 200, "DNS rules")? {
            let r = object(value, "DNS rule")?;
            keys(
                r,
                &[
                    "domain",
                    "domain_suffix",
                    "domain_keyword",
                    "rule_set",
                    "query_type",
                    "invert",
                    "action",
                    "server",
                    "disable_cache",
                    "rewrite_ttl",
                ],
                "DNS rule",
            )?;
            bools(r, &["invert", "disable_cache"])?;
            optional_uint(r, "rewrite_ttl", 0, 86400)?;
            let mut condition = false;
            for key in ["domain", "domain_suffix", "domain_keyword", "rule_set"] {
                if let Some(value) = r.get(key) {
                    let list = strings(value, 200, key)?;
                    if list.is_empty() {
                        return Err("Empty DNS condition".into());
                    }
                    condition = true;
                    for item in list {
                        if key == "rule_set" {
                            target(&item, sets)?;
                        } else if key != "domain_keyword" {
                            let domain = if key == "domain_suffix" {
                                item.strip_prefix('.').unwrap_or(&item)
                            } else {
                                &item
                            };
                            if !host(domain) {
                                return Err("Sing-box DNS domain conditions require hostnames or plain suffixes, not Clash wildcards".into());
                            }
                        }
                    }
                }
            }
            if let Some(value) = r.get("query_type") {
                let list = strings(value, 8, "query_type")?;
                if list.is_empty()
                    || list.iter().any(|v| {
                        !["A", "AAAA", "HTTPS", "SVCB", "TXT", "MX", "PTR", "SRV"]
                            .contains(&v.as_str())
                    })
                {
                    return Err("Invalid DNS query type".into());
                }
                condition = true;
            }
            if !condition {
                return Err("DNS rules require a matching condition".into());
            }
            match field(r, "action")? {
                "route" => target(field(r, "server")?, &tags)?,
                "reject" => {
                    if ["server", "disable_cache", "rewrite_ttl"]
                        .iter()
                        .any(|k| r.contains_key(*k))
                    {
                        return Err("Reject DNS action cannot contain route settings".into());
                    }
                }
                _ => return Err("Unsupported DNS rule action".into()),
            }
        }
    }
    Ok(tags)
}
pub(super) fn sing_tun(t: &Object, root: &Object) -> CoreResult<()> {
    keys(
        t,
        &[
            "type",
            "tag",
            "interface_name",
            "address",
            "mtu",
            "auto_route",
            "auto_redirect",
            "strict_route",
            "stack",
            "route_address",
            "route_exclude_address",
            "dns_mode",
        ],
        "Sing-box TUN",
    )?;
    if let Some(value) = t.get("interface_name") {
        interface(value)?;
    }
    let addresses = t
        .get("address")
        .ok_or("TUN inbound requires explicit addresses")?;
    prefix_list(addresses, "TUN addresses")?;
    if array(addresses, 2, "TUN addresses")?.is_empty() {
        return Err("TUN needs one or two addresses".into());
    }
    let families = strings(addresses, 2, "TUN addresses")?
        .into_iter()
        .map(|s| s.contains(':'))
        .collect::<Vec<_>>();
    if families.len() == 2 && families[0] == families[1] {
        return Err("TUN addresses must have different IP families".into());
    }
    bools(t, &["auto_route", "auto_redirect", "strict_route"])?;
    optional_enum(t, "stack", &["system", "gvisor", "mixed"])?;
    optional_enum(t, "dns_mode", &["disabled", "native", "hijack"])?;
    optional_uint(t, "mtu", 1280, 9000)?;
    let auto = t.get("auto_route") == Some(&json!(true));
    if auto
        && root
            .get("route")
            .and_then(|v| v.get("auto_detect_interface"))
            != Some(&json!(true))
    {
        return Err("TUN auto_route requires route.auto_detect_interface".into());
    }
    if t.get("auto_redirect") == Some(&json!(true)) && !auto {
        return Err("TUN auto_redirect requires auto_route".into());
    }
    for key in ["route_address", "route_exclude_address"] {
        if let Some(value) = t.get(key) {
            prefix_list(value, key)?;
        }
    }
    if ((auto && t.get("dns_mode") != Some(&json!("disabled")))
        || t.get("dns_mode").is_some_and(|v| v != &json!("disabled")))
        && !root.contains_key("dns")
    {
        return Err("TUN DNS handling requires a DNS configuration".into());
    }
    Ok(())
}
pub(super) fn sing_default_resolver(root: &Object, tags: &BTreeSet<String>) -> CoreResult<()> {
    let route = object(root.get("route").unwrap_or(&Value::Null), "route")?;
    let servers = root
        .get("dns")
        .and_then(|v| v.get("servers"))
        .and_then(Value::as_array);
    let needs_bootstrap = servers.is_some_and(|servers| {
        servers.iter().any(|server| {
            server.get("type") == Some(&json!("fakeip"))
                || server.get("detour").is_some_and(|v| v != &json!("direct"))
        })
    });
    let Some(value) = route.get("default_domain_resolver") else {
        return if needs_bootstrap {
            Err("Fake IP or proxied DNS requires a direct default_domain_resolver for proxy hostnames".into())
        } else {
            Ok(())
        };
    };
    let tag = text(value, "default_domain_resolver")?;
    target(tag, tags)?;
    let servers = servers.ok_or("DNS servers required")?;
    let mut current = tag;
    loop {
        let resolver = servers
            .iter()
            .find(|s| s.get("tag").and_then(Value::as_str) == Some(current))
            .ok_or("Unknown bootstrap DNS server")?;
        if resolver.get("type") == Some(&json!("fakeip"))
            || resolver
                .get("detour")
                .is_some_and(|v| v != &json!("direct"))
        {
            return Err("Default outbound resolver and its bootstrap chain must use real-address direct DNS servers".into());
        }
        // sing_dns already rejected cycles and unknown dependency targets.
        match resolver.get("domain_resolver").and_then(Value::as_str) {
            Some(next) => current = next,
            None => break,
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn clash() -> Value {
        json!({"dns":{"enable":true,"listen":"127.0.0.1:1053","nameserver":["https://1.1.1.1/dns-query"],"default-nameserver":["1.1.1.1"],"enhanced-mode":"fake-ip","fake-ip-range":"198.18.0.1/16","fake-ip-filter":["*.lan"],"nameserver-policy":{"+.example.test":"tls://1.1.1.1:853"}},"tun":{"enable":false,"stack":"system","auto-route":true,"auto-detect-interface":true,"dns-hijack":["any:53"],"mtu":1500},"proxy-groups":[{"name":"PROXY","type":"select","proxies":["Balanced","Failover"]},{"name":"Balanced","type":"load-balance","proxies":["$nodes"],"url":"https://example.test/check","interval":300,"strategy":"consistent-hashing"},{"name":"Failover","type":"fallback","proxies":["$nodes"],"url":"https://example.test/check","interval":300}],"rules":["MATCH,PROXY"]})
    }
    fn sing() -> Value {
        json!({"dns":{"servers":[{"type":"udp","tag":"bootstrap","server":"1.1.1.1"},{"type":"https","tag":"secure","server":"dns.example.test","domain_resolver":"bootstrap","detour":"PROXY","path":"/dns-query","tls":{"enabled":true,"server_name":"dns.example.test"}},{"type":"fakeip","tag":"fake","inet4_range":"198.18.0.0/15"}],"final":"secure","rules":[{"domain_suffix":["example.test"],"query_type":["A","AAAA"],"action":"route","server":"fake"}]},"inbounds":[{"type":"tun","tag":"tun-in","address":["172.19.0.1/30"],"auto_route":true,"dns_mode":"hijack","mtu":1500}],"outbounds":[{"type":"selector","tag":"PROXY","outbounds":["$nodes"]},{"type":"direct","tag":"direct"}],"route":{"auto_detect_interface":true,"default_domain_resolver":"bootstrap","final":"PROXY"}})
    }
    #[test]
    fn native_network_subsets_preserve_options_and_validate_references() {
        for (format, t) in [(Format::Clash, clash()), (Format::SingBox, sing())] {
            validate_template(format, &t).unwrap();
            let names = vec![("Test (1)".into(), "test".into())];
            let out = assemble(
                format,
                Some(&t),
                vec![json!({"name":"Test (1)","tag":"Test (1)","password":"generated"})],
                &names,
            )
            .unwrap();
            assert_eq!(out["dns"], t["dns"]);
            if format == Format::Clash {
                assert_eq!(out["tun"], t["tun"]);
                assert_eq!(out["proxy-groups"][1]["strategy"], "consistent-hashing");
            } else {
                assert_eq!(out["inbounds"], t["inbounds"]);
            }
        }
        let cases = [
            ("/dns/listen", json!("0.0.0.0:53")),
            (
                "/dns/nameserver",
                json!(["https://user:password@dns.test/query"]),
            ),
            ("/dns/fake-ip-range", json!("10.0.0.0/8")),
            ("/dns/default-nameserver", json!(["dns.test"])),
            ("/tun/auto-detect-interface", json!(false)),
            ("/tun/mtu", json!(1)),
            ("/proxy-groups/1/strategy", json!("invented")),
        ];
        for (path, value) in cases {
            let mut t = clash();
            *t.pointer_mut(path).unwrap() = value;
            assert!(validate_template(Format::Clash, &t).is_err(), "{path}");
        }
        let cases = [
            ("/dns/final", json!("missing")),
            ("/dns/servers/1/domain_resolver", json!("secure")),
            ("/dns/servers/1/detour", json!("missing")),
            ("/dns/rules/0/server", json!("missing")),
            ("/route/default_domain_resolver", json!("fake")),
            ("/route/auto_detect_interface", json!(false)),
            ("/inbounds/0/dns_mode", json!("invented")),
        ];
        for (path, value) in cases {
            let mut t = sing();
            *t.pointer_mut(path).unwrap() = value;
            assert!(validate_template(Format::SingBox, &t).is_err(), "{path}");
        }
        let mut wrong_provider = clash();
        wrong_provider["rule-providers"] =
            json!({"ip-only":{"type":"inline","behavior":"ipcidr","payload":["192.0.2.0/24"]}});
        wrong_provider["dns"]["nameserver-policy"] = json!({"rule-set:ip-only":"1.1.1.1"});
        assert!(validate_template(Format::Clash, &wrong_provider).is_err());
        let mut wildcard = sing();
        wildcard["dns"]["rules"][0]["domain_suffix"] = json!(["*.example.test"]);
        assert!(validate_template(Format::SingBox, &wildcard).is_err());
        let mut missing = sing();
        missing["route"]
            .as_object_mut()
            .unwrap()
            .remove("default_domain_resolver");
        assert!(validate_template(Format::SingBox, &missing).is_err());
        let mut indirect = sing();
        indirect["dns"]["servers"][0]["domain_resolver"] = json!("secure");
        indirect["dns"]["servers"][1]["domain_resolver"] = json!("direct-bootstrap");
        indirect["dns"]["servers"]
            .as_array_mut()
            .unwrap()
            .push(json!({"type":"udp","tag":"direct-bootstrap","server":"1.0.0.1"}));
        assert!(validate_template(Format::SingBox, &indirect).is_err());
        let mut t = sing();
        t["dns"]["servers"][1]["tls"]["insecure"] = json!(true);
        assert!(validate_template(Format::SingBox, &t).is_err());
    }
}
