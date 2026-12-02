//! Restricted Surge profiles: templates never provide proxy credentials, scripts or MITM.
//! Native syntax: https://manual.nssurge.com/profile/format.html
//! Testing semantics: https://manual.nssurge.com/policy-groups/parameters.html
use super::*;
use std::net::{IpAddr, SocketAddr};

const GROUP_OPTIONS: &[&str] = &[
    "interval",
    "tolerance",
    "timeout",
    "evaluate-before-use",
    "no-alert",
    "hidden",
];
const GENERAL_OPTIONS: &[&str] = &[
    "loglevel",
    "dns-server",
    "encrypted-dns-server",
    "encrypted-dns-follow-outbound-mode",
    "ipv6",
    "proxy-test-url",
    "internet-test-url",
    "test-timeout",
];

fn bounded(value: &Value) -> CoreResult<()> {
    if serde_json::to_vec(value).map_err(|e| e.to_string())?.len() > MAX_BYTES {
        return Err("Template exceeds 64 KiB".into());
    }
    bounds(value, 0, &mut 0)
}

// A strict, unquoted INI subset avoids discrepancies between JSON and native input.
fn policy_atom(value: &str) -> CoreResult<()> {
    if value.is_empty()
        || value.trim() != value
        || value
            .chars()
            .any(|c| c.is_control() || ",=[];#\"\\".contains(c))
        || value.contains("//")
    {
        return Err("Invalid Surge policy name".into());
    }
    Ok(())
}

fn safe_url(value: &Value) -> CoreResult<()> {
    https(value)?;
    if text(value, "HTTPS URL")?.contains([',', ';', '"']) {
        return Err("Surge URLs cannot contain INI delimiters".into());
    }
    Ok(())
}

fn domain(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 253
        && value.split('.').all(|part| {
            !part.is_empty()
                && part.len() <= 63
                && !part.starts_with('-')
                && !part.ends_with('-')
                && part.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        })
}

fn general(format: Format, value: &Value) -> CoreResult<()> {
    let o = object(value, "Surge General")?;
    if format == Format::Surge && o.contains_key("loglevel") {
        return Err(
            "Surge loglevel is a device setting and is no longer supported in profiles".into(),
        );
    }
    keys(o, GENERAL_OPTIONS, "Surge General")?;
    if let Some(level) = o.get("loglevel")
        && !matches!(
            level.as_str(),
            Some("notify" | "warning" | "info" | "verbose")
        )
    {
        return Err("Invalid Surfboard log level".into());
    }
    for k in ["ipv6", "encrypted-dns-follow-outbound-mode"] {
        optional_bool(o, k)?;
    }
    optional_uint(o, "test-timeout", 1, 60)?;
    for k in ["proxy-test-url", "internet-test-url"] {
        if let Some(v) = o.get(k) {
            safe_url(v)?;
        }
    }
    for k in ["dns-server", "encrypted-dns-server"] {
        if let Some(v) = o.get(k) {
            let servers = strings(v, 16, k)?;
            if servers.is_empty() || servers.iter().collect::<BTreeSet<_>>().len() != servers.len()
            {
                return Err("Surge DNS servers must be nonempty and unique".into());
            }
            for server in servers {
                if k == "encrypted-dns-server" {
                    safe_url(&json!(server))?;
                } else if server != "system"
                    && server.parse::<IpAddr>().is_err()
                    && !server.parse::<SocketAddr>().is_ok_and(|a| a.port() > 0)
                {
                    return Err(
                        "Surge DNS servers require system or IP literals with optional ports"
                            .into(),
                    );
                }
            }
        }
    }
    if o.contains_key("encrypted-dns-follow-outbound-mode")
        && !o.contains_key("encrypted-dns-server")
    {
        return Err("encrypted-dns-follow-outbound-mode requires encrypted-dns-server".into());
    }
    Ok(())
}

/// Preserve only graph and filtering data. Native health-check settings are not
/// translated into Clash settings, whose URL-test semantics differ from Surge.
fn graph_template(root: &Object) -> CoreResult<Value> {
    let mut proxy_groups = Vec::new();
    for group in array(
        root.get("proxy-groups").unwrap_or(&Value::Null),
        32,
        "Surge groups",
    )? {
        let o = object(group, "Surge group")?;
        let mut mapped = Object::new();
        for k in ["name", "proxies", "xboard-filter", "xboard-fallback"] {
            if let Some(v) = o.get(k) {
                mapped.insert(k.into(), v.clone());
            }
        }
        mapped.insert("type".into(), json!("select"));
        proxy_groups.push(Value::Object(mapped));
    }
    Ok(json!({"proxy-groups":proxy_groups,"rules":["MATCH,PROXY"]}))
}

fn validate_group(value: &Value) -> CoreResult<bool> {
    let o = object(value, "Surge group")?;
    if o.contains_key("url") {
        return Err(
            "Surge group url is ignored; use General proxy-test-url and internet-test-url".into(),
        );
    }
    keys(
        o,
        &[
            "name",
            "type",
            "proxies",
            "interval",
            "tolerance",
            "timeout",
            "evaluate-before-use",
            "no-alert",
            "hidden",
            "xboard-filter",
            "xboard-fallback",
        ],
        "Surge group",
    )?;
    let group_name = field(o, "name")?;
    name(group_name)?;
    policy_atom(group_name)?;
    if [
        "DIRECT",
        "REJECT",
        "REJECT-DROP",
        "REJECT-NO-DROP",
        "REJECT-TINYGIF",
        "REJECT-DICT",
        "REJECT-ARRAY",
        "RECOVER",
        "COMPATIBLE",
    ]
    .contains(&group_name.to_ascii_uppercase().as_str())
    {
        return Err("Reserved Surge policy name".into());
    }
    let kind = field(o, "type")?;
    if !["select", "url-test", "fallback"].contains(&kind) {
        return Err("Surge supports only select, url-test and fallback template groups".into());
    }
    for key in ["proxies", "xboard-fallback"] {
        if let Some(v) = o.get(key) {
            for reference in strings(v, 64, "Surge group choices")? {
                policy_atom(&reference)?;
            }
        }
    }
    for key in ["hidden", "no-alert", "evaluate-before-use"] {
        optional_bool(o, key)?;
    }
    optional_uint(o, "interval", 60, 86400)?;
    optional_uint(o, "tolerance", 0, 5000)?;
    optional_uint(o, "timeout", 1, 60)?;
    if kind != "url-test" && o.contains_key("tolerance") {
        return Err("Surge tolerance requires url-test".into());
    }
    if kind == "select"
        && GROUP_OPTIONS
            .iter()
            .any(|k| *k != "hidden" && o.contains_key(*k))
    {
        return Err("Surge testing options require url-test or fallback".into());
    }
    Ok(kind != "select")
}

fn rule(value: &Value, targets: &BTreeSet<String>, last: bool) -> CoreResult<()> {
    let s = text(value, "Surge rule")?;
    let parts: Vec<_> = s.split(',').map(str::trim).collect();
    if parts
        .iter()
        .any(|p| p.is_empty() || p.contains(['"', '\\', '#', ';']))
    {
        return Err("Invalid Surge rule token".into());
    }
    if parts[0] == "FINAL" {
        if !last || parts.as_slice() != ["FINAL", "PROXY"] {
            return Err("Surge rules must end with FINAL,PROXY".into());
        }
        return Ok(());
    }
    if last {
        return Err("Surge rules must end with FINAL,PROXY".into());
    }
    if parts.len() < 3 || parts.len() > 4 {
        return Err("Invalid Surge rule fields".into());
    }
    target(parts[2], targets)?;
    policy_atom(parts[2])?;
    match parts[0] {
        "DOMAIN" | "DOMAIN-SUFFIX" => {
            if parts.len() != 3 || !domain(parts[1]) {
                return Err("Invalid Surge domain rule".into());
            }
        }
        "IP-CIDR" | "IP-CIDR6" => {
            let (ip, _) = parts[1]
                .split_once('/')
                .ok_or("Surge IP rules require an explicit prefix")?;
            if !cidr(parts[1])
                || !ip
                    .parse::<IpAddr>()
                    .is_ok_and(|ip| ip.is_ipv6() == (parts[0] == "IP-CIDR6"))
            {
                return Err("Invalid Surge IP prefix family".into());
            }
        }
        "RULE-SET" => safe_url(&json!(parts[1]))?,
        _ => return Err("Unsupported Surge rule type".into()),
    }
    if parts.len() == 4 && parts[3] != "no-resolve" {
        return Err("Unsupported Surge rule option".into());
    }
    Ok(())
}

pub(crate) fn validate(format: Format, root: &Object) -> CoreResult<()> {
    bounded(&Value::Object(root.clone()))?;
    keys(
        root,
        &["general", "proxy-groups", "rules"],
        "Surge template",
    )?;
    let general_value = root.get("general").cloned().unwrap_or_else(|| json!({}));
    general(format, &general_value)?;
    let mut testing = false;
    for group in array(
        root.get("proxy-groups").unwrap_or(&Value::Null),
        32,
        "Surge groups",
    )? {
        testing |= validate_group(group)?;
    }
    if testing
        && ["proxy-test-url", "internet-test-url"]
            .iter()
            .any(|k| general_value.get(*k).is_none())
    {
        return Err("Surge testing groups require explicit HTTPS proxy-test-url and internet-test-url in General".into());
    }
    let graph = graph_template(root)?;
    let (_, targets) = groups(Format::Clash, object(&graph, "group graph")?)?;
    let rules = array(
        root.get("rules").unwrap_or(&Value::Null),
        1000,
        "Surge rules",
    )?;
    if rules.is_empty() {
        return Err("Surge rules must end with FINAL,PROXY".into());
    }
    for (index, value) in rules.iter().enumerate() {
        rule(value, &targets, index + 1 == rules.len())?;
    }
    Ok(())
}

fn native_scalar(key: &str, value: &str) -> CoreResult<Value> {
    match key {
        "ipv6"
        | "encrypted-dns-follow-outbound-mode"
        | "hidden"
        | "no-alert"
        | "evaluate-before-use" => match value {
            "true" => Ok(json!(true)),
            "false" => Ok(json!(false)),
            _ => Err("Surge Boolean values must be true or false".into()),
        },
        "interval" | "tolerance" | "timeout" | "test-timeout" => {
            if value.is_empty() || !value.bytes().all(|c| c.is_ascii_digit()) {
                return Err("Surge numeric options require unsigned decimal integers".into());
            }
            value
                .parse::<u64>()
                .map(|v| json!(v))
                .map_err(|_| "Surge numeric option exceeds limits".into())
        }
        "dns-server" | "encrypted-dns-server" => {
            Ok(json!(value.split(',').map(str::trim).collect::<Vec<_>>()))
        }
        _ => Ok(json!(value)),
    }
}

fn strip_comment(line: &str) -> CoreResult<&str> {
    // Surge directives resemble comments; rejecting them prevents managed profiles,
    // includes and conditional statements from being silently weakened on import.
    if line.contains("#!") {
        return Err("Surge profile directives and remote includes are not supported".into());
    }
    if line.starts_with(['#', ';']) || line.starts_with("//") {
        return Ok("");
    }
    let mut previous_space = false;
    for (index, c) in line.char_indices() {
        if previous_space && (c == '#' || c == ';' || line[index..].starts_with("//")) {
            return Ok(line[..index].trim_end());
        }
        previous_space = c.is_whitespace();
    }
    Ok(line)
}

pub(crate) fn parse(format: Format, input: &str) -> CoreResult<Value> {
    if input.len() > MAX_BYTES {
        return Err("Template exceeds 64 KiB".into());
    }
    let mut section = "";
    let mut sections = BTreeSet::new();
    let mut general = Object::new();
    let mut proxy_groups = Vec::new();
    let mut rules = Vec::new();
    let mut direct = false;
    let mut proxy_slot = false;
    for raw in input.lines() {
        if raw.len() > 4096 || raw.chars().any(|c| c.is_control() && c != '\t') {
            return Err("Invalid Surge template line".into());
        }
        let line = strip_comment(raw.trim())?;
        if line.is_empty() {
            continue;
        }
        if line.contains(['"', '\\']) {
            return Err("Quoted or escaped Surge template values are not supported".into());
        }
        if line.starts_with('[') {
            if !["[General]", "[Proxy]", "[Proxy Group]", "[Rule]"].contains(&line) {
                return Err("Unsupported Surge template section".into());
            }
            if !sections.insert(line) {
                return Err("Duplicate Surge template section".into());
            }
            section = line;
            continue;
        }
        match section {
            "[General]" => {
                let (key, value) = line
                    .split_once('=')
                    .ok_or("Invalid Surge General assignment")?;
                let key = key.trim().to_ascii_lowercase();
                if general.contains_key(&key) {
                    return Err("Duplicate Surge General option".into());
                }
                general.insert(key.clone(), native_scalar(&key, value.trim())?);
            }
            "[Proxy]" => {
                if line == "$proxies" {
                    if proxy_slot {
                        return Err("Duplicate proxy insertion slot".into());
                    }
                    proxy_slot = true;
                    continue;
                }
                let (key, value) = line
                    .split_once('=')
                    .ok_or("Templates must not contain Surge proxies or credentials")?;
                if key.trim() != "DIRECT" || value.trim() != "direct" || direct {
                    return Err(
                        "Templates permit only a single built-in DIRECT = direct declaration"
                            .into(),
                    );
                }
                direct = true;
            }
            "[Proxy Group]" => {
                if proxy_groups.len() >= 32 {
                    return Err("Surge templates support at most 32 groups".into());
                }
                let (group_name, rest) = line
                    .split_once('=')
                    .ok_or("Invalid Surge group assignment")?;
                let mut fields = rest.split(',').map(str::trim);
                let kind = fields.next().ok_or("Missing Surge group type")?;
                let mut group = Object::new();
                group.insert("name".into(), json!(group_name.trim()));
                group.insert("type".into(), json!(kind));
                let mut proxies = Vec::new();
                let mut has_options = false;
                for value in fields {
                    if let Some((key, value)) = value.split_once('=') {
                        has_options = true;
                        let key = key.trim();
                        if !GROUP_OPTIONS.contains(&key) {
                            return Err(if key == "url" { "Surge group url is ignored; use General proxy-test-url and internet-test-url" } else { "Unsupported Surge group option" }.into());
                        }
                        if group.contains_key(key) {
                            return Err("Duplicate Surge group option".into());
                        }
                        group.insert(key.into(), native_scalar(key, value.trim())?);
                    } else {
                        if has_options || value.is_empty() {
                            return Err("Surge group members must precede all group options".into());
                        }
                        proxies.push(json!(if value == "$proxy_group" {
                            NODE_SLOT
                        } else {
                            value
                        }));
                    }
                }
                group.insert("proxies".into(), json!(proxies));
                proxy_groups.push(Value::Object(group));
            }
            "[Rule]" => {
                if rules.len() >= 1000 {
                    return Err("Surge templates support at most 1000 rules".into());
                }
                rules.push(json!(
                    line.split(',').map(str::trim).collect::<Vec<_>>().join(",")
                ));
            }
            _ => return Err("Surge template content requires an allowed section".into()),
        }
    }
    let value = json!({"general":general,"proxy-groups":proxy_groups,"rules":rules});
    validate(format, object(&value, "Surge template")?)?;
    Ok(value)
}

pub(crate) fn default_template(format: Format) -> Value {
    let general = if format == Format::Surfboard {
        json!({"loglevel":"notify"})
    } else {
        json!({})
    };
    json!({"general":general,"proxy-groups":[{"name":"PROXY","type":"select","proxies":[NODE_SLOT,"DIRECT"]}],"rules":["FINAL,PROXY"]})
}

/// Proxy lines and names must come from the authorized subscription node renderer.
/// Only group references are expanded; the template cannot replace these lines.
pub(crate) fn assemble(
    format: Format,
    template: Option<&Value>,
    nodes: Vec<String>,
    names: &[(String, String)],
) -> CoreResult<String> {
    let value = template
        .cloned()
        .unwrap_or_else(|| default_template(format));
    let root = object(&value, "Surge template")?;
    validate(format, root)?;
    if nodes.len() != names.len()
        || names.iter().map(|(n, _)| n).collect::<BTreeSet<_>>().len() != names.len()
    {
        return Err("Invalid generated Surge node names".into());
    }
    for (line, (name, _)) in nodes.iter().zip(names) {
        policy_atom(name)?;
        if line.chars().any(char::is_control) || !line.starts_with(&format!("{name} = ")) {
            return Err("Invalid generated Surge proxy line".into());
        }
    }
    let graph = graph_template(root)?;
    let expanded = super::assemble(Format::Clash, Some(&graph), vec![], names)?;
    let expanded_groups = array(&expanded["proxy-groups"], 32, "expanded Surge groups")?;
    let mut lines = vec!["[General]".to_owned()];
    if let Some(general) = root.get("general") {
        for (key, value) in object(general, "Surge General")? {
            let value = if value.is_array() {
                strings(value, 16, "Surge DNS servers")?.join(", ")
            } else if let Some(value) = value.as_str() {
                value.to_owned()
            } else {
                value.to_string()
            };
            lines.push(format!("{key} = {value}"));
        }
    }
    lines.extend([String::new(), "[Proxy]".into(), "DIRECT = direct".into()]);
    lines.extend(nodes);
    lines.extend([String::new(), "[Proxy Group]".into()]);
    for (native, expanded) in array(&root["proxy-groups"], 32, "Surge groups")?
        .iter()
        .zip(expanded_groups)
    {
        let native = object(native, "Surge group")?;
        let mut fields = vec![field(native, "type")?.to_owned()];
        fields.extend(strings(
            &expanded["proxies"],
            names.len() + 64,
            "expanded Surge members",
        )?);
        for key in GROUP_OPTIONS {
            if let Some(value) = native.get(*key) {
                fields.push(format!("{key}={value}"));
            }
        }
        lines.push(format!(
            "{} = {}",
            field(native, "name")?,
            fields.join(", ")
        ));
    }
    lines.extend([String::new(), "[Rule]".into()]);
    for rule in strings(&root["rules"], 1000, "Surge rules")? {
        lines.push(rule.split(',').map(str::trim).collect::<Vec<_>>().join(","));
    }
    Ok(lines.join("\n") + "\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    const INPUT: &str = "# ordinary comment\n[General]\nDNS-Server = system, 1.1.1.1, [2001:db8::1]:5353\nipv6 = true\nproxy-test-url = https://test.example/generate_204\ninternet-test-url = https://test.example/direct\nencrypted-dns-server = https://dns.example/dns-query\nencrypted-dns-follow-outbound-mode = true\ntest-timeout = 5\n[Proxy]\nDIRECT = direct\n[Proxy Group]\nPROXY = select, 自动, DIRECT # choose a group\n自动 = url-test, $nodes, interval=600, tolerance=0, timeout=5, evaluate-before-use=true, no-alert=true, hidden=false\n备用 = fallback, $nodes, DIRECT, interval=600\n[Rule]\nDOMAIN,example.test,DIRECT\nDOMAIN-SUFFIX,ads.example.test,REJECT\nIP-CIDR,192.0.2.0/24,DIRECT,no-resolve\nIP-CIDR6,2001:db8::/32,DIRECT\nRULE-SET,https://rules.example/a?version=2,自动,no-resolve\nFINAL,PROXY\n";
    fn valid(value: &Value) -> CoreResult<()> {
        validate(Format::Surge, object(value, "test template")?)
    }
    fn nodes() -> (Vec<String>, Vec<(String, String)>) {
        (
            vec!["香港 (1) = trojan, server.example, 443, password=generated-secret".into()],
            vec![("香港 (1)".into(), "香港 premium".into())],
        )
    }

    #[test]
    fn native_parser_preserves_types_order_unicode_and_https_query() {
        let parsed = parse(Format::Surge, INPUT).unwrap();
        assert_eq!(
            parsed["general"]["dns-server"],
            json!(["system", "1.1.1.1", "[2001:db8::1]:5353"])
        );
        assert_eq!(parsed["general"]["ipv6"], true);
        assert_eq!(parsed["proxy-groups"][1]["tolerance"], 0);
        assert_eq!(parsed["proxy-groups"][1]["evaluate-before-use"], true);
        let (nodes, names) = nodes();
        let output = assemble(Format::Surge, Some(&parsed), nodes, &names).unwrap();
        assert!(output.contains("自动 = url-test, 香港 (1), interval=600, tolerance=0, timeout=5, evaluate-before-use=true, no-alert=true, hidden=false"));
        assert!(output.contains("备用 = fallback, 香港 (1), DIRECT, interval=600"));
        assert!(output.contains("RULE-SET,https://rules.example/a?version=2,自动,no-resolve"));
        assert!(output.contains("password=generated-secret"));
        assert!(output.ends_with("FINAL,PROXY\n"));
        assert!(!output.contains("$nodes"));
        assert!(!output.contains("loglevel"));
        assert!(!output.contains("MATCH,"));
    }

    #[test]
    fn graph_filter_fallback_and_empty_group_are_shared() {
        let mut value = parse(Format::Surge, INPUT).unwrap();
        value["proxy-groups"][1]["xboard-filter"] = json!({"include":["absent"]});
        value["proxy-groups"][1]["xboard-fallback"] = json!(["DIRECT"]);
        let (nodes, names) = nodes();
        let output = assemble(Format::Surge, Some(&value), nodes.clone(), &names).unwrap();
        assert!(output.contains("自动 = url-test, DIRECT, interval=600"));
        assert!(!output.contains("xboard-"));
        value["proxy-groups"][1]
            .as_object_mut()
            .unwrap()
            .remove("xboard-fallback");
        assert!(
            assemble(Format::Surge, Some(&value), nodes, &names)
                .unwrap_err()
                .contains("no matching")
        );
        value["proxy-groups"][1]["xboard-fallback"] = json!(["PROXY"]);
        assert!(valid(&value).is_err());
        value["proxy-groups"][1]["xboard-fallback"] = json!(["Missing"]);
        assert!(valid(&value).is_err());
    }

    #[test]
    fn forbidden_sections_directives_credentials_and_duplicates_fail_closed() {
        for extra in [
            "[MITM]\n",
            "[Script]\n",
            "[Host]\n",
            "[Unknown]\n",
            "#!include https://example.test/a\n",
            "#!MANAGED-CONFIG https://example.test/a\n",
            "#!REQUIREMENT CORE_VERSION>=1\n",
            "[General]\n",
        ] {
            assert!(
                parse(Format::Surge, &format!("{INPUT}{extra}")).is_err(),
                "{extra}"
            );
        }
        for replacement in [
            "A = trojan, server.example, 443, password=secret",
            "DIRECT = direct\nDIRECT = direct",
            "DIRECT = direct, interface=eth0",
        ] {
            assert!(
                parse(
                    Format::Surge,
                    &INPUT.replace("DIRECT = direct", replacement)
                )
                .is_err()
            );
        }
        for replacement in [
            "DNS-Server = system\ndns-server = system",
            "dns-server = system\nhttp-api = secret@0.0.0.0:8080",
            "dns-server = system\nloglevel = notify",
        ] {
            assert!(
                parse(
                    Format::Surge,
                    &INPUT.replace(
                        "DNS-Server = system, 1.1.1.1, [2001:db8::1]:5353",
                        replacement
                    )
                )
                .is_err()
            );
        }
        for replacement in [
            "interval=600, interval=60",
            "interval=600, $nodes",
            "policy-path=https://example.test/a",
            "url=https://example.test",
            "interval=NaN",
            "interval=1e3",
        ] {
            assert!(parse(Format::Surge, &INPUT.replace("interval=600", replacement)).is_err());
        }
    }

    #[test]
    fn json_cannot_bypass_ini_validation_or_native_type_limits() {
        let base = parse(Format::Surge, INPUT).unwrap();
        for (key, value) in [
            ("url", json!("https://test.example")),
            ("interval", json!(59)),
            ("interval", json!(86401)),
            ("tolerance", json!(5001)),
            ("timeout", json!(0)),
            ("timeout", json!(61)),
            ("hidden", json!("true")),
            ("no-alert", Value::Null),
            ("type", json!("smart")),
            ("name", json!("x // comment")),
            ("name", json!("\"quoted\"")),
        ] {
            let mut t = base.clone();
            t["proxy-groups"][1][key] = value;
            assert!(valid(&t).is_err(), "{key}");
        }
        for (key, value) in [
            ("loglevel", json!("notify")),
            ("dns-server", json!([])),
            ("dns-server", json!(["1.1.1.1", "1.1.1.1"])),
            ("dns-server", json!(["dns.example"])),
            ("dns-server", json!(["127.0.0.1:0"])),
            ("encrypted-dns-server", json!(["http://dns.example"])),
            ("proxy-test-url", json!("https://test.example/a,b")),
            ("proxy-test-url", json!("https://user:pass@test.example/a")),
            ("proxy-test-url", json!("https://test.example/a#fragment")),
            ("ipv6", json!(1)),
        ] {
            let mut t = base.clone();
            t["general"][key] = value;
            assert!(valid(&t).is_err(), "{key}");
        }
        let mut t = base.clone();
        t["general"]
            .as_object_mut()
            .unwrap()
            .remove("internet-test-url");
        assert!(valid(&t).is_err());
        for key in ["interval", "no-alert", "evaluate-before-use"] {
            let mut t = default_template(Format::Surge);
            t["proxy-groups"][0][key] = json!(false);
            assert!(valid(&t).is_err());
        }
        let mut t = base;
        t["proxy-groups"][2]["tolerance"] = json!(0);
        assert!(valid(&t).is_err());
    }

    #[test]
    fn rules_reject_dangling_targets_early_final_and_remote_injection() {
        let base = default_template(Format::Surge);
        for rule in [
            "DOMAIN,example.test,Missing",
            "DOMAIN,*.example.test,PROXY",
            "DOMAIN,example.test,PROXY,no-resolve",
            "IP-CIDR,2001:db8::/32,DIRECT",
            "IP-CIDR6,192.0.2.0/24,DIRECT",
            "IP-CIDR,192.0.2.0/33,DIRECT",
            "RULE-SET,http://example.test/a,PROXY",
            "RULE-SET,/etc/config,PROXY",
            "RULE-SET,https://example.test/a,PROXY,update-interval=60",
            "FINAL,DIRECT",
            "FINAL,PROXY",
            "SCRIPT,example,PROXY",
            "MATCH,PROXY",
        ] {
            let mut t = base.clone();
            t["rules"] = json!([rule, "FINAL,PROXY"]);
            assert!(valid(&t).is_err(), "{rule}");
        }
        let mut t = base;
        t["rules"] = json!(["DOMAIN,example.test,PROXY"]);
        assert!(valid(&t).is_err());
    }

    #[test]
    fn bounds_comments_crlf_and_generated_line_boundary() {
        assert!(parse(Format::Surge, &INPUT.replace('\n', "\r\n")).is_ok());
        assert!(parse(Format::Surge, &format!("; comment\n// comment\n{INPUT}")).is_ok());
        assert!(parse(Format::Surge, &" ".repeat(MAX_BYTES + 1)).is_err());
        assert!(
            parse(
                Format::Surge,
                &INPUT.replace("ipv6 = true", "ipv6 = true\0")
            )
            .is_err()
        );
        assert!(
            parse(
                Format::Surge,
                &INPUT.replace("ipv6 = true", "ipv6 = \"true\"")
            )
            .is_err()
        );
        let mut value = default_template(Format::Surge);
        value["rules"] = json!(vec!["FINAL,PROXY"; 1001]);
        assert!(valid(&value).is_err());
        let (nodes, names) = nodes();
        assert!(assemble(Format::Surge, None, nodes.clone(), &[]).is_err());
        assert!(
            assemble(
                Format::Surge,
                None,
                vec![format!("{}\n[Script]", nodes[0])],
                &names
            )
            .is_err()
        );
        assert!(assemble(Format::Surge, None, vec!["other = direct".into()], &names).is_err());
        let output = assemble(Format::Surge, None, nodes, &names).unwrap();
        assert!(output.contains("PROXY = select, 香港 (1), DIRECT"));
        assert!(!output.contains("loglevel"));
        assert!(
            parse(
                Format::Surge,
                "[Proxy]\n[Proxy Group]\nPROXY = select, $nodes\n[Rule]\nFINAL,PROXY"
            )
            .is_ok()
        );
    }
}
