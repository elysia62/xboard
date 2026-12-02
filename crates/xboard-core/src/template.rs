//! Bounded, explicit client-template subset. Generated proxy credentials never enter templates.
use crate::{CoreResult, model::Format};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};
#[path = "template_network.rs"]
mod network;
#[path = "template_stash.rs"]
mod stash;
#[path = "template_surge.rs"]
pub(crate) mod surge;

const MAX_BYTES: usize = 65_536;
const NODE_SLOT: &str = "$nodes";
type Object = Map<String, Value>;
fn object<'a>(value: &'a Value, label: &str) -> CoreResult<&'a Object> {
    value
        .as_object()
        .ok_or_else(|| format!("{label} must be an object"))
}
fn keys(value: &Object, allowed: &[&str], label: &str) -> CoreResult<()> {
    for key in value.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(format!("Unsupported {label} field: {key}"));
        }
    }
    Ok(())
}
fn text<'a>(value: &'a Value, label: &str) -> CoreResult<&'a str> {
    value
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 2048 && !s.chars().any(char::is_control))
        .ok_or_else(|| format!("Invalid {label}"))
}
fn field<'a>(value: &'a Object, key: &str) -> CoreResult<&'a str> {
    text(value.get(key).unwrap_or(&Value::Null), key)
}
fn optional_enum(value: &Object, key: &str, choices: &[&str]) -> CoreResult<()> {
    if let Some(v) = value.get(key)
        && !choices.contains(&text(v, key)?)
    {
        return Err(format!("Invalid {key}"));
    }
    Ok(())
}
fn optional_bool(value: &Object, key: &str) -> CoreResult<()> {
    if value.get(key).is_some_and(|v| !v.is_boolean()) {
        return Err(format!("{key} must be boolean"));
    }
    Ok(())
}
fn optional_uint(value: &Object, key: &str, min: u64, max: u64) -> CoreResult<()> {
    if let Some(v) = value.get(key)
        && !v.as_u64().is_some_and(|n| n >= min && n <= max)
    {
        return Err(format!("Invalid {key}"));
    }
    Ok(())
}
fn array<'a>(value: &'a Value, max: usize, label: &str) -> CoreResult<&'a Vec<Value>> {
    value
        .as_array()
        .filter(|v| v.len() <= max)
        .ok_or_else(|| format!("{label} must be an array with at most {max} items"))
}
fn name(value: &str) -> CoreResult<()> {
    if value.is_empty()
        || value.len() > 80
        || value.trim() != value
        || value
            .chars()
            .any(|c| c.is_control() || ",=[];#()$".contains(c))
    {
        return Err("Invalid template group/provider name".into());
    }
    Ok(())
}
fn https(value: &Value) -> CoreResult<()> {
    let url = text(value, "HTTPS URL")?;
    let Some(rest) = url.strip_prefix("https://") else {
        return Err("Template URLs require HTTPS".into());
    };
    let authority = rest.split(['/', '?']).next().unwrap_or("");
    if authority.is_empty()
        || authority.contains(['@', '?', '#'])
        || url.contains(['#', '\\'])
        || !url.is_ascii()
        || url.chars().any(char::is_whitespace)
    {
        return Err("Invalid HTTPS URL".into());
    }
    let (host, port) = if let Some(bracketed) = authority.strip_prefix('[') {
        let Some((host, tail)) = bracketed.split_once(']') else {
            return Err("Invalid HTTPS IPv6 host".into());
        };
        if host.parse::<std::net::Ipv6Addr>().is_err() {
            return Err("Invalid HTTPS IPv6 host".into());
        }
        (
            host,
            if tail.is_empty() {
                None
            } else {
                Some(tail.strip_prefix(':').ok_or("Invalid HTTPS authority")?)
            },
        )
    } else {
        let (host, port) = authority
            .split_once(':')
            .map_or((authority, None), |(h, p)| (h, Some(p)));
        if host.len() > 253
            || host.split('.').any(|part| {
                part.is_empty()
                    || part.len() > 63
                    || part.starts_with('-')
                    || part.ends_with('-')
                    || !part.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
            })
        {
            return Err("Invalid HTTPS hostname".into());
        }
        (host, port)
    };
    if host.is_empty() || port.is_some_and(|p| !p.parse::<u16>().is_ok_and(|n| n > 0)) {
        return Err("Invalid HTTPS authority".into());
    }
    Ok(())
}
fn bounds(value: &Value, depth: usize, count: &mut usize) -> CoreResult<()> {
    *count += 1;
    if depth > 12 || *count > 12_000 {
        return Err("Template depth/item limit exceeded".into());
    }
    match value {
        Value::Object(v) => {
            if v.len() > 100 {
                return Err("Too many template object fields".into());
            }
            for (k, x) in v {
                if k.len() > 100 || ["__proto__", "constructor", "prototype"].contains(&k.as_str())
                {
                    return Err("Invalid template key".into());
                }
                bounds(x, depth + 1, count)?;
            }
        }
        Value::Array(v) => {
            if v.len() > 2000 {
                return Err("Template array limit exceeded".into());
            }
            for x in v {
                bounds(x, depth + 1, count)?;
            }
        }
        Value::String(s) if (s.len() > 4096 || s.chars().any(char::is_control)) => {
            return Err("Invalid template string".into());
        }
        _ => {}
    }
    Ok(())
}
fn strings(value: &Value, max: usize, label: &str) -> CoreResult<Vec<String>> {
    array(value, max, label)?
        .iter()
        .map(|v| text(v, label).map(str::to_owned))
        .collect()
}
fn target(value: &str, targets: &BTreeSet<String>) -> CoreResult<()> {
    if !targets.contains(value) {
        return Err(format!("Unknown template target: {value}"));
    }
    Ok(())
}
fn duration(value: &Value) -> CoreResult<()> {
    let s = text(value, "duration")?;
    if !s.is_ascii() {
        return Err("Invalid duration".into());
    }
    let (digits, unit) = s.split_at(s.len().saturating_sub(1));
    if !["s", "m", "h"].contains(&unit)
        || !digits
            .parse::<u32>()
            .is_ok_and(|n| (1..=86400).contains(&n))
    {
        return Err("Invalid duration (use positive s/m/h)".into());
    }
    Ok(())
}
fn cidr(s: &str) -> bool {
    let Some((ip, prefix)) = s.split_once('/') else {
        return s.parse::<std::net::IpAddr>().is_ok();
    };
    match (ip.parse::<std::net::IpAddr>(), prefix.parse::<u8>()) {
        (Ok(std::net::IpAddr::V4(_)), Ok(p)) => p <= 32,
        (Ok(std::net::IpAddr::V6(_)), Ok(p)) => p <= 128,
        _ => false,
    }
}
#[derive(Clone)]
struct Group {
    value: Value,
    name: String,
    refs: Vec<String>,
    fallback: Vec<String>,
}
fn groups(format: Format, root: &Object) -> CoreResult<(Vec<Group>, BTreeSet<String>)> {
    let stash = format == Format::Stash;
    let clash = matches!(format, Format::Clash | Format::Stash);
    let key = if clash { "proxy-groups" } else { "outbounds" };
    let list = array(root.get(key).unwrap_or(&Value::Null), 33, key)?;
    let mut output = Vec::new();
    let mut targets: BTreeSet<String> = if clash {
        ["DIRECT", "REJECT"].into_iter().map(String::from).collect()
    } else {
        BTreeSet::new()
    };
    for item in list {
        let o = object(item, key)?;
        let kind = field(o, "type")?;
        let group_name = field(o, if clash { "name" } else { "tag" })?;
        name(group_name)?;
        if !targets.insert(group_name.into()) {
            return Err("Duplicate or reserved group name".into());
        }
        if !clash && kind == "direct" {
            keys(o, &["type", "tag"], "direct outbound")?;
            if group_name != "direct" {
                return Err("Direct outbound must use tag direct".into());
            }
            continue;
        }
        if !clash && group_name == "direct" {
            return Err("The direct tag is reserved for the direct outbound".into());
        }
        if !(if clash {
            ["select", "url-test", "fallback", "load-balance"].contains(&kind)
        } else {
            ["selector", "urltest"].contains(&kind)
        }) {
            return Err("Unsupported native proxy group type".into());
        }
        let allowed = if clash {
            vec![
                "name",
                "type",
                "proxies",
                "url",
                "interval",
                "tolerance",
                "lazy",
                "hidden",
                "strategy",
                "xboard-filter",
                "xboard-fallback",
            ]
        } else {
            vec![
                "tag",
                "type",
                "outbounds",
                "url",
                "interval",
                "tolerance",
                "idle_timeout",
                "interrupt_exist_connections",
                "default",
                "xboard-filter",
                "xboard-fallback",
            ]
        };
        keys(o, &allowed, "group")?;
        if stash && o.contains_key("url") {
            return Err(
                "Stash groups do not support url; latency tests use proxy benchmark settings"
                    .into(),
            );
        }
        let refs = strings(
            o.get(if clash { "proxies" } else { "outbounds" })
                .unwrap_or(&Value::Null),
            64,
            "group choices",
        )?;
        if refs.iter().collect::<BTreeSet<_>>().len() != refs.len() {
            return Err("Duplicate group choices".into());
        }
        if refs.is_empty() {
            return Err("Template group requires explicit choices, such as $nodes".into());
        }
        let fallback = o
            .get("xboard-fallback")
            .map(|v| strings(v, 32, "group fallback"))
            .transpose()?
            .unwrap_or_default();
        if let Some(filter) = o.get("xboard-filter") {
            let f = object(filter, "xboard-filter")?;
            keys(f, &["include", "exclude"], "xboard-filter")?;
            if !refs.iter().any(|s| s == NODE_SLOT) {
                return Err("Group filter requires $nodes".into());
            }
            for k in ["include", "exclude"] {
                if let Some(v) = f.get(k) {
                    for s in strings(v, 20, k)? {
                        if s.len() > 100 {
                            return Err("Group filter exceeds 100 bytes".into());
                        }
                    }
                }
            }
        }
        optional_bool(o, "lazy")?;
        optional_bool(o, "hidden")?;
        optional_bool(o, "interrupt_exist_connections")?;
        optional_uint(o, "tolerance", 0, 5000)?;
        if clash {
            optional_uint(o, "interval", 60, 86400)?;
        } else {
            for k in ["interval", "idle_timeout"] {
                if let Some(v) = o.get(k) {
                    duration(v)?;
                }
            }
        }
        if let Some(v) = o.get("url") {
            https(v)?;
        }
        if o.contains_key("strategy") && kind != "load-balance" {
            return Err("strategy requires load-balance".into());
        }
        optional_enum(
            o,
            "strategy",
            if stash {
                &["consistent-hashing", "round-robin"]
            } else {
                &["consistent-hashing", "round-robin", "sticky-sessions"]
            },
        )?;
        if clash && o.contains_key("tolerance") && kind != "url-test" {
            return Err("tolerance requires url-test".into());
        }
        let testing = ["url-test", "urltest", "fallback", "load-balance"].contains(&kind);
        if testing && !stash && !o.contains_key("url") {
            return Err("Health-check groups require an explicit HTTPS url".into());
        }
        if !testing
            && !stash
            && ["url", "interval", "tolerance", "idle_timeout", "lazy"]
                .iter()
                .any(|k| o.contains_key(*k))
        {
            return Err("Health-test settings require a URL-test group".into());
        }
        if testing && o.contains_key("default") {
            return Err("default requires a selector".into());
        }
        output.push(Group {
            value: item.clone(),
            name: group_name.into(),
            refs,
            fallback,
        });
    }
    if output.len() > 32 || !output.iter().any(|g| g.name == "PROXY") {
        return Err("Template requires a PROXY group (maximum 32 groups)".into());
    }
    if !clash && !targets.contains("direct") {
        return Err("Sing-box template requires a direct outbound".into());
    }
    for g in &output {
        for r in g.refs.iter().chain(&g.fallback) {
            if r != NODE_SLOT {
                target(r, &targets)?;
            }
        }
        if g.fallback.iter().any(|s| s == NODE_SLOT) {
            return Err("Fallback cannot contain $nodes".into());
        }
        if let Some(v) = g.value.get("default") {
            let d = text(v, "default")?;
            if d == NODE_SLOT || !g.refs.iter().chain(&g.fallback).any(|s| s == d) {
                return Err("Selector default must name an explicit choice".into());
            }
        }
    }
    let graph: BTreeMap<_, _> = output
        .iter()
        .map(|g| {
            (
                g.name.clone(),
                g.refs
                    .iter()
                    .chain(&g.fallback)
                    .cloned()
                    .collect::<Vec<_>>(),
            )
        })
        .collect();
    fn visit(
        node: &str,
        graph: &BTreeMap<String, Vec<String>>,
        path: &mut BTreeSet<String>,
        done: &mut BTreeSet<String>,
    ) -> CoreResult<()> {
        if done.contains(node) {
            return Ok(());
        }
        if !path.insert(node.into()) {
            return Err("Template groups contain a cycle".into());
        }
        if let Some(refs) = graph.get(node) {
            for r in refs {
                if graph.contains_key(r) {
                    visit(r, graph, path, done)?;
                }
            }
        }
        path.remove(node);
        done.insert(node.into());
        Ok(())
    }
    for n in graph.keys() {
        visit(n, &graph, &mut BTreeSet::new(), &mut BTreeSet::new())?;
    }
    fn has_nodes(
        node: &str,
        graph: &BTreeMap<String, Vec<String>>,
        seen: &mut BTreeSet<String>,
    ) -> bool {
        if !seen.insert(node.into()) {
            return false;
        }
        graph.get(node).is_some_and(|refs| {
            refs.iter()
                .any(|r| r == NODE_SLOT || has_nodes(r, graph, seen))
        })
    }
    if !has_nodes("PROXY", &graph, &mut BTreeSet::new()) {
        return Err("PROXY must reach the generated $nodes choices".into());
    }
    Ok((output, targets))
}
fn clash_rule(
    rule: &str,
    targets: &BTreeSet<String>,
    providers: &BTreeSet<String>,
    headless: bool,
) -> CoreResult<()> {
    let p: Vec<_> = rule.split(',').collect();
    if p.iter().any(|s| s.is_empty() || s.trim() != *s) {
        return Err("Invalid Clash rule components".into());
    }
    if p[0] == "MATCH" {
        if headless || p.len() != 2 {
            return Err("Invalid MATCH rule".into());
        }
        return target(p[1], targets);
    }
    let kinds = [
        "DOMAIN",
        "DOMAIN-SUFFIX",
        "DOMAIN-KEYWORD",
        "IP-CIDR",
        "IP-CIDR6",
        "SRC-IP-CIDR",
        "DST-PORT",
        "SRC-PORT",
        "PROCESS-NAME",
        "NETWORK",
        "RULE-SET",
    ];
    if !kinds.contains(&p[0]) {
        return Err(format!("Unsupported Clash rule: {}", p[0]));
    }
    let expected = if headless { 2 } else { 3 };
    if p.len() != expected
        && !(p.len() == expected + 1
            && p.last() == Some(&"no-resolve")
            && ["IP-CIDR", "IP-CIDR6", "SRC-IP-CIDR", "RULE-SET"].contains(&p[0]))
    {
        return Err("Invalid Clash rule shape".into());
    }
    if ["IP-CIDR", "IP-CIDR6", "SRC-IP-CIDR"].contains(&p[0]) && !cidr(p[1]) {
        return Err("Invalid IP rule CIDR".into());
    }
    if ["DST-PORT", "SRC-PORT"].contains(&p[0]) && !p[1].parse::<u16>().is_ok_and(|n| n > 0) {
        return Err("Invalid rule port".into());
    }
    if p[0] == "NETWORK" && !["tcp", "udp"].contains(&p[1]) {
        return Err("Invalid rule network".into());
    }
    if p[0] == "RULE-SET" && (headless || !providers.contains(p[1])) {
        return Err("Unknown or nested rule provider".into());
    }
    if !headless {
        target(p[2], targets)?;
    }
    Ok(())
}
fn clash_template(root: &Object, targets: &BTreeSet<String>) -> CoreResult<()> {
    keys(
        root,
        &[
            "mixed-port",
            "allow-lan",
            "bind-address",
            "mode",
            "ipv6",
            "log-level",
            "proxy-groups",
            "rules",
            "rule-providers",
            "dns",
            "tun",
        ],
        "Clash template",
    )?;
    optional_uint(root, "mixed-port", 1, 65535)?;
    optional_bool(root, "ipv6")?;
    if root.get("allow-lan").is_some_and(|v| v != &json!(false)) {
        return Err("Templates may only bind client loopback listeners".into());
    }
    optional_enum(root, "bind-address", &["127.0.0.1", "::1"])?;
    optional_enum(root, "mode", &["rule"])?;
    optional_enum(
        root,
        "log-level",
        &["silent", "error", "warning", "info", "debug"],
    )?;
    let mut provider_names = BTreeSet::new();
    let mut provider_paths = BTreeSet::new();
    if let Some(providers) = root.get("rule-providers") {
        let map = object(providers, "rule-providers")?;
        if map.len() > 32 {
            return Err("Maximum 32 rule providers".into());
        }
        for (key, p) in map {
            name(key)?;
            provider_names.insert(key.clone());
            let p = object(p, "rule provider")?;
            keys(
                p,
                &[
                    "type",
                    "behavior",
                    "format",
                    "url",
                    "path",
                    "interval",
                    "proxy",
                    "size-limit",
                    "payload",
                ],
                "rule provider",
            )?;
            let kind = field(p, "type")?;
            let behavior = field(p, "behavior")?;
            if !["http", "inline"].contains(&kind)
                || !["domain", "ipcidr", "classical"].contains(&behavior)
            {
                return Err("Unsupported rule provider type/behavior".into());
            }
            optional_enum(p, "format", &["yaml", "text", "mrs"])?;
            if p.get("format") == Some(&json!("mrs")) && behavior == "classical" {
                return Err("MRS does not support classical providers".into());
            }
            optional_uint(p, "interval", 60, 604800)?;
            optional_uint(p, "size-limit", 1, 16_777_216)?;
            if let Some(proxy) = p.get("proxy") {
                target(text(proxy, "provider proxy")?, targets)?;
            }
            if kind == "http" {
                https(p.get("url").unwrap_or(&Value::Null))?;
                if p.contains_key("payload") {
                    return Err("HTTP provider cannot contain inline payload".into());
                }
                if let Some(path) = p.get("path") {
                    let s = text(path, "provider path")?;
                    if !provider_paths.insert(s) {
                        return Err("Duplicate provider path".into());
                    }
                    if !s.starts_with("./rules/")
                        || s.contains("..")
                        || s.contains('\\')
                        || !s
                            .chars()
                            .all(|c| c.is_ascii_alphanumeric() || "./_-".contains(c))
                    {
                        return Err("Provider paths must stay under ./rules/".into());
                    }
                }
            } else {
                if ["url", "path", "interval", "proxy", "size-limit"]
                    .iter()
                    .any(|k| p.contains_key(*k))
                {
                    return Err("Inline provider contains remote settings".into());
                }
                if p.get("format").is_some_and(|v| v != &json!("yaml")) {
                    return Err("Inline rule providers require YAML payload format".into());
                }
                for line in strings(
                    p.get("payload").unwrap_or(&Value::Null),
                    1000,
                    "provider payload",
                )? {
                    if behavior == "classical" {
                        clash_rule(&line, targets, &BTreeSet::new(), true)?;
                    }
                    if behavior == "ipcidr" && !cidr(&line) {
                        return Err("Invalid provider IP CIDR".into());
                    }
                }
            }
        }
    }
    network::clash_dns(root, &provider_names)?;
    network::clash_tun(root)?;
    let rules = strings(root.get("rules").unwrap_or(&Value::Null), 1000, "rules")?;
    if rules.last().is_none_or(|s| s != "MATCH,PROXY") {
        return Err("Clash rules must end with MATCH,PROXY".into());
    }
    for (i, r) in rules.iter().enumerate() {
        clash_rule(r, targets, &provider_names, false)?;
        if r.starts_with("MATCH,") && i + 1 != rules.len() {
            return Err("MATCH must be the last rule".into());
        }
    }
    Ok(())
}
fn sing_rule(
    value: &Value,
    targets: &BTreeSet<String>,
    sets: &BTreeSet<String>,
    headless: bool,
    depth: usize,
) -> CoreResult<()> {
    if depth > 6 {
        return Err("Rule nesting limit exceeded".into());
    }
    let r = object(value, "route rule")?;
    let mut allowed = vec![
        "domain",
        "domain_suffix",
        "domain_keyword",
        "ip_cidr",
        "source_ip_cidr",
        "port",
        "source_port",
        "network",
        "process_name",
        "rule_set",
        "ip_is_private",
        "source_ip_is_private",
        "invert",
        "type",
        "mode",
        "rules",
    ];
    if !headless {
        allowed.extend(["action", "outbound"]);
    }
    keys(r, &allowed, "route rule")?;
    if r.get("type") == Some(&json!("logical")) {
        keys(
            r,
            if headless {
                &["type", "mode", "rules", "invert"]
            } else {
                &["type", "mode", "rules", "invert", "action", "outbound"]
            },
            "logical rule",
        )?;
        let mode = field(r, "mode")?;
        if !["and", "or"].contains(&mode) {
            return Err("Invalid logical rule mode".into());
        }
        let children = array(r.get("rules").unwrap_or(&Value::Null), 64, "logical rules")?;
        if children.is_empty() {
            return Err("Empty logical rule".into());
        }
        for child in children {
            sing_rule(child, targets, sets, true, depth + 1)?;
        }
    } else {
        if r.contains_key("type") || r.contains_key("mode") || r.contains_key("rules") {
            return Err("Unsupported route rule type".into());
        }
        for k in [
            "domain",
            "domain_suffix",
            "domain_keyword",
            "ip_cidr",
            "source_ip_cidr",
            "process_name",
            "rule_set",
        ] {
            if let Some(v) = r.get(k) {
                let list = strings(v, 200, k)?;
                if list.is_empty() {
                    return Err("Empty rule condition".into());
                }
                for s in list {
                    if ["ip_cidr", "source_ip_cidr"].contains(&k) && !cidr(&s) {
                        return Err("Invalid rule CIDR".into());
                    }
                    if k == "rule_set" && (headless || !sets.contains(&s)) {
                        return Err("Unknown or nested rule set".into());
                    }
                }
            }
        }
        for k in ["port", "source_port"] {
            if let Some(v) = r.get(k) {
                let list = array(v, 200, k)?;
                if list.is_empty()
                    || list
                        .iter()
                        .any(|p| !p.as_u64().is_some_and(|n| (1..=65535).contains(&n)))
                {
                    return Err("Invalid rule port array".into());
                }
            }
        }
        if let Some(v) = r.get("network")
            && !["tcp", "udp"].contains(&text(v, "network")?)
        {
            return Err("Invalid rule network".into());
        }
        if ![
            "domain",
            "domain_suffix",
            "domain_keyword",
            "ip_cidr",
            "source_ip_cidr",
            "port",
            "source_port",
            "network",
            "process_name",
            "rule_set",
            "ip_is_private",
            "source_ip_is_private",
        ]
        .iter()
        .any(|k| r.contains_key(*k))
        {
            return Err("Route rule requires a matching condition".into());
        }
    }
    for k in ["ip_is_private", "source_ip_is_private", "invert"] {
        optional_bool(r, k)?;
    }
    if !headless {
        let action = r
            .get("action")
            .map(|v| text(v, "action"))
            .transpose()?
            .unwrap_or("route");
        match action {
            "route" => target(field(r, "outbound")?, targets)?,
            "reject" => {
                if r.contains_key("outbound") {
                    return Err("Reject action cannot name an outbound".into());
                }
            }
            _ => return Err("Only native route and reject actions are supported".into()),
        }
    }
    Ok(())
}
fn sing_template(root: &Object, targets: &BTreeSet<String>) -> CoreResult<()> {
    keys(
        root,
        &["log", "inbounds", "outbounds", "route", "dns"],
        "Sing-box template",
    )?;
    if let Some(log) = root.get("log") {
        let l = object(log, "log")?;
        keys(l, &["level", "disabled", "timestamp"], "log")?;
        optional_enum(
            l,
            "level",
            &["trace", "debug", "info", "warn", "error", "fatal", "panic"],
        )?;
        optional_bool(l, "disabled")?;
        optional_bool(l, "timestamp")?;
    }
    if let Some(inbounds) = root.get("inbounds") {
        let mut tags = BTreeSet::new();
        let mut tun = false;
        for v in array(inbounds, 4, "inbounds")? {
            let o = object(v, "inbound")?;
            name(field(o, "tag")?)?;
            if !tags.insert(field(o, "tag")?) {
                return Err("Duplicate inbound tag".into());
            }
            if field(o, "type")? == "tun" {
                if tun {
                    return Err("At most one TUN inbound is supported".into());
                }
                tun = true;
                network::sing_tun(o, root)?;
                continue;
            }
            keys(o, &["type", "tag", "listen", "listen_port"], "inbound")?;
            if !["mixed", "socks", "http"].contains(&field(o, "type")?) {
                return Err("Only local mixed/socks/http inbounds are supported".into());
            }
            if !["127.0.0.1", "::1"].contains(&field(o, "listen")?) {
                return Err("Templates may only bind client loopback listeners".into());
            }
            if !o.contains_key("listen_port") {
                return Err("Inbound requires listen_port".into());
            }
            optional_uint(o, "listen_port", 1, 65535)?;
        }
    }
    let route = object(root.get("route").unwrap_or(&Value::Null), "route")?;
    keys(
        route,
        &[
            "rules",
            "rule_set",
            "final",
            "auto_detect_interface",
            "default_domain_resolver",
        ],
        "route",
    )?;
    if field(route, "final")? != "PROXY" {
        return Err("Sing-box final must be PROXY".into());
    }
    optional_bool(route, "auto_detect_interface")?;
    let mut sets = BTreeSet::new();
    if let Some(v) = route.get("rule_set") {
        for s in array(v, 32, "rule_set")? {
            let r = object(s, "rule set")?;
            name(field(r, "tag")?)?;
            if !sets.insert(field(r, "tag")?.to_owned()) {
                return Err("Duplicate rule-set tag".into());
            }
        }
        for s in array(v, 32, "rule_set")? {
            let r = object(s, "rule set")?;
            match field(r, "type")? {
                "inline" => {
                    keys(r, &["type", "tag", "rules"], "inline rule set")?;
                    for x in array(
                        r.get("rules").unwrap_or(&Value::Null),
                        200,
                        "rule-set rules",
                    )? {
                        sing_rule(x, targets, &sets, true, 0)?;
                    }
                }
                "remote" => {
                    keys(
                        r,
                        &[
                            "type",
                            "tag",
                            "format",
                            "url",
                            "download_detour",
                            "update_interval",
                        ],
                        "remote rule set",
                    )?;
                    if !["source", "binary"].contains(&field(r, "format")?) {
                        return Err("Unsupported rule-set format".into());
                    }
                    https(r.get("url").unwrap_or(&Value::Null))?;
                    if let Some(d) = r.get("download_detour") {
                        target(text(d, "download_detour")?, targets)?;
                    }
                    if let Some(v) = r.get("update_interval") {
                        duration(v)?;
                    }
                }
                _ => return Err("Only inline and HTTPS remote rule sets are supported".into()),
            }
        }
    }
    let dns_tags = network::sing_dns(root, targets, &sets)?;
    network::sing_default_resolver(root, &dns_tags)?;
    if let Some(v) = route.get("rules") {
        for r in array(v, 1000, "route rules")? {
            sing_rule(r, targets, &sets, false, 0)?;
        }
    }
    Ok(())
}
// The settings editor accepts native Xboard insertion slots. The renderer consumes
// only the canonical $nodes representation and always supplies the authorized nodes.
pub fn normalize_editor(format: Format, source: &str) -> CoreResult<Value> {
    let format = if format == Format::ClashMeta {
        Format::Clash
    } else {
        format
    };
    if matches!(format, Format::Surge | Format::Surfboard) {
        return surge::parse(format, source);
    }
    let sing = format == Format::SingBox;
    let mut value =
        crate::template_input::parse(format, if sing { "json" } else { "yaml" }, source)?;
    let root = value.as_object_mut().ok_or("Template must be an object")?;
    if !sing
        && root
            .get("proxies")
            .is_some_and(|v| v.is_null() || v.as_array().is_some_and(Vec::is_empty))
    {
        root.shift_remove("proxies");
    }
    let groups_key = if sing { "outbounds" } else { "proxy-groups" };
    let choices_key = if sing { "outbounds" } else { "proxies" };
    if let Some(groups) = root.get_mut(groups_key).and_then(Value::as_array_mut) {
        for group in groups {
            if sing
                && !matches!(
                    group.get("type").and_then(Value::as_str),
                    Some("selector" | "urltest")
                )
            {
                continue;
            }
            if let Some(o) = group.as_object_mut() {
                let choices = o.entry(choices_key).or_insert_with(|| json!([]));
                if choices.is_null() {
                    *choices = json!([]);
                }
                if let Some(refs) = choices.as_array_mut()
                    && refs.is_empty()
                {
                    refs.push(json!(NODE_SLOT));
                }
            }
        }
    }
    validate_template(format, &value)?;
    Ok(value)
}

pub fn normalize_template(format: Format, syntax: &str, input: &str) -> CoreResult<Value> {
    let format = if format == Format::ClashMeta {
        Format::Clash
    } else {
        format
    };
    if syntax == "editor" {
        return normalize_editor(format, input);
    }
    let value = if syntax == "ini" && matches!(format, Format::Surge | Format::Surfboard) {
        surge::parse(format, input)?
    } else {
        crate::template_input::parse(format, syntax, input)?
    };
    validate_template(format, &value)?;
    Ok(value)
}
pub fn validate_template(format: Format, template: &Value) -> CoreResult<()> {
    let format = if format == Format::ClashMeta {
        Format::Clash
    } else {
        format
    };
    if !matches!(
        format,
        Format::Clash | Format::SingBox | Format::Stash | Format::Surge | Format::Surfboard
    ) {
        return Err("Unsupported template client".into());
    }
    if serde_json::to_vec(template)
        .map_err(|e| e.to_string())?
        .len()
        > MAX_BYTES
    {
        return Err("Template exceeds 64 KiB".into());
    }
    bounds(template, 0, &mut 0)?;
    let root = object(template, "template")?;
    if matches!(format, Format::Surge | Format::Surfboard) {
        return surge::validate(format, root);
    }
    let (_, targets) = groups(format, root)?;
    match format {
        Format::Clash => clash_template(root, &targets),
        Format::SingBox => sing_template(root, &targets),
        Format::Stash => stash::validate(root, &targets),
        _ => unreachable!(),
    }
}
pub fn default_template(format: Format) -> Value {
    match format {
        Format::Surge | Format::Surfboard => surge::default_template(format),
        Format::Stash => {
            json!({"mode":"rule","proxy-groups":[{"name":"PROXY","type":"select","proxies":[NODE_SLOT]}],"rules":["MATCH,PROXY"]})
        }
        Format::Clash => {
            json!({"mixed-port":7890,"allow-lan":false,"bind-address":"127.0.0.1","mode":"rule","proxy-groups":[{"name":"PROXY","type":"select","proxies":[NODE_SLOT]}],"rules":["MATCH,PROXY"]})
        }
        Format::SingBox => {
            json!({"log":{"level":"warn"},"inbounds":[{"type":"mixed","tag":"mixed-in","listen":"127.0.0.1","listen_port":7890}],"outbounds":[{"type":"selector","tag":"PROXY","outbounds":[NODE_SLOT]},{"type":"direct","tag":"direct"}],"route":{"final":"PROXY"}})
        }
        _ => Value::Null,
    }
}
/// `names` pairs contain generated names and the authorized node's searchable name/tags.
pub fn assemble(
    format: Format,
    template: Option<&Value>,
    nodes: Vec<Value>,
    names: &[(String, String)],
) -> CoreResult<Value> {
    let mut output = template
        .cloned()
        .unwrap_or_else(|| default_template(format));
    validate_template(format, &output)?;
    let root = object(&output, "template")?;
    let (groups, _) = groups(format, root)?;
    let clash = matches!(format, Format::Clash | Format::Stash);
    let mut rendered = Vec::new();
    for group in groups {
        let filter = group.value.get("xboard-filter").and_then(Value::as_object);
        let includes = filter
            .and_then(|v| v.get("include"))
            .map(|v| strings(v, 20, "include"))
            .transpose()?
            .unwrap_or_default();
        let excludes = filter
            .and_then(|v| v.get("exclude"))
            .map(|v| strings(v, 20, "exclude"))
            .transpose()?
            .unwrap_or_default();
        let matched: Vec<String> = names
            .iter()
            .filter(|(_, haystack)| {
                (includes.is_empty()
                    || includes
                        .iter()
                        .any(|s| haystack.contains(&s.to_lowercase())))
                    && !excludes
                        .iter()
                        .any(|s| haystack.contains(&s.to_lowercase()))
            })
            .map(|(n, _)| n.clone())
            .collect();
        let mut refs = Vec::new();
        for r in &group.refs {
            if r == NODE_SLOT {
                refs.extend(matched.clone());
            } else {
                refs.push(r.clone());
            }
        }
        if refs.is_empty() {
            refs = group.fallback.clone();
        }
        let mut seen = BTreeSet::new();
        refs.retain(|s| seen.insert(s.clone()));
        if refs.is_empty() {
            return Err(format!(
                "Template group {} has no matching nodes or explicit fallback",
                group.name
            ));
        }
        let mut value = group.value;
        let o = value.as_object_mut().expect("validated group");
        o.remove("xboard-filter");
        o.remove("xboard-fallback");
        if let Some(v) = o.get("default")
            && !refs.iter().any(|r| Some(r.as_str()) == v.as_str())
        {
            return Err("Selector default is not present after filtering".into());
        }
        o.insert(
            if clash { "proxies" } else { "outbounds" }.into(),
            json!(refs),
        );
        rendered.push(value);
    }
    let o = output.as_object_mut().expect("validated root");
    if clash {
        if format == Format::Clash {
            o.entry("mixed-port").or_insert(json!(7890));
            o.entry("allow-lan").or_insert(json!(false));
            o.entry("bind-address").or_insert(json!("127.0.0.1"));
        }
        o.entry("mode").or_insert(json!("rule"));
        o.insert("proxy-groups".into(), json!(rendered));
        o.insert("proxies".into(), json!(nodes));
    } else {
        rendered.push(json!({"type":"direct","tag":"direct"}));
        rendered.extend(nodes);
        o.insert("outbounds".into(), json!(rendered));
        o.entry("log").or_insert(json!({"level":"warn"}));
        o.entry("inbounds").or_insert(
            json!([{"type":"mixed","tag":"mixed-in","listen":"127.0.0.1","listen_port":7890}]),
        );
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn names() -> Vec<(String, String)> {
        vec![
            ("Hong Kong (1)".into(), "hong kong premium".into()),
            ("Tokyo (2)".into(), "tokyo standard".into()),
        ]
    }
    #[test]
    fn safe_assembly_preserves_rules_and_filters() {
        let t = json!({"proxy-groups":[{"name":"PROXY","type":"select","proxies":["Asia","$nodes"]},{"name":"Asia","type":"select","proxies":["$nodes"],"xboard-filter":{"include":["premium"]},"xboard-fallback":["DIRECT"]}],"rule-providers":{"local":{"type":"inline","behavior":"domain","payload":["+.example.test"]}},"rules":["RULE-SET,local,DIRECT","MATCH,PROXY"]});
        let out = assemble(
            Format::Clash,
            Some(&t),
            vec![json!({"name":"Hong Kong (1)","password":"generated-only"})],
            &names(),
        )
        .unwrap();
        assert_eq!(out["proxy-groups"][1]["proxies"], json!(["Hong Kong (1)"]));
        assert_eq!(out["rules"], t["rules"]);
        assert_eq!(out["proxies"][0]["password"], "generated-only");
        assert!(!out.to_string().contains("xboard-filter"));
        let mut filtered = t.clone();
        filtered["proxy-groups"][1]["xboard-filter"]["include"] = json!(["absent"]);
        assert_eq!(
            assemble(Format::Clash, Some(&filtered), vec![], &names()).unwrap()["proxy-groups"][1]
                ["proxies"],
            json!(["DIRECT"])
        );
        filtered["proxy-groups"][1]
            .as_object_mut()
            .unwrap()
            .remove("xboard-fallback");
        assert!(
            assemble(Format::Clash, Some(&filtered), vec![], &names())
                .unwrap_err()
                .contains("no matching")
        );
    }
    #[test]
    fn reject_credentials_cycles_dangling_and_unsupported_fields() {
        let base = default_template(Format::Clash);
        let mut t = base.clone();
        t["proxies"] = json!([{ "password":"injected" }]);
        assert!(validate_template(Format::Clash, &t).is_err());
        let mut t = base.clone();
        t["proxy-groups"][0]["proxies"] = json!(["$nodes", "Missing"]);
        assert!(validate_template(Format::Clash, &t).is_err());
        let mut t = base.clone();
        t["proxy-groups"][0]["proxies"] = json!(["PROXY", "$nodes"]);
        assert!(validate_template(Format::Clash, &t).is_err());
        let mut t = base.clone();
        t["proxy-groups"][0]["proxies"] = json!(["$nodes", "$nodes"]);
        assert!(validate_template(Format::Clash, &t).is_err());
        let mut t = base.clone();
        t["external-controller"] = json!("0.0.0.0:9090");
        assert!(validate_template(Format::Clash, &t).is_err());
        let mut t = base.clone();
        t["allow-lan"] = json!(true);
        assert!(validate_template(Format::Clash, &t).is_err());
        let mut t = base.clone();
        t["rules"] = json!(["DOMAIN,example.test,Unknown", "MATCH,PROXY"]);
        assert!(validate_template(Format::Clash, &t).is_err());
        assert!(validate_template(Format::Surge, &base).is_err());
        let mut t = default_template(Format::SingBox);
        t["outbounds"][1] = json!({"type":"selector","tag":"direct","outbounds":["$nodes"]});
        assert!(validate_template(Format::SingBox, &t).is_err());
        t["outbounds"][1] = json!({"type":"socks","tag":"direct","server":"127.0.0.1"});
        assert!(validate_template(Format::SingBox, &t).is_err());
    }
    #[test]
    fn native_singbox_rulesets_and_urls() {
        let mut t = default_template(Format::SingBox);
        t["route"]["rules"] = json!([{"rule_set":["local"],"action":"route","outbound":"direct"},{"domain":["ads.example.test"],"action":"reject"}]);
        t["route"]["rule_set"] =
            json!([{"type":"inline","tag":"local","rules":[{"domain_suffix":["example.test"]}]}]);
        assert!(validate_template(Format::SingBox, &t).is_ok());
        t["route"]["rule_set"] = json!([{"type":"remote","tag":"local","format":"source","url":"https://rules.example.test/source.json","download_detour":"PROXY","update_interval":"24h"}]);
        assert!(validate_template(Format::SingBox, &t).is_ok());
        for url in [
            "http://rules.example.test/a",
            "file:///tmp/a",
            "https://user:pass@example.test/a",
            "https://example.test/a#b",
        ] {
            t["route"]["rule_set"][0]["url"] = json!(url);
            assert!(validate_template(Format::SingBox, &t).is_err());
        }
        assert!(duration(&json!("中文")).is_err());
    }
    #[test]
    fn bounds_and_reserved_names_fail_closed() {
        let mut t = default_template(Format::Clash);
        t["proxy-groups"][0]["name"] = json!("PROXY (1)");
        assert!(validate_template(Format::Clash, &t).is_err());
        let mut t = default_template(Format::Clash);
        t["rules"] = json!(vec!["DOMAIN,example.test,PROXY"; 1001]);
        assert!(validate_template(Format::Clash, &t).is_err());
        let mut t = default_template(Format::Clash);
        t["__proto__"] = json!({});
        assert!(validate_template(Format::Clash, &t).is_err());
        let mut nested = json!({});
        for _ in 0..14 {
            nested = json!([nested]);
        }
        assert!(bounds(&nested, 0, &mut 0).is_err());
    }
}
