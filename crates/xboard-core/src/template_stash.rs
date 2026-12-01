//! Stash's native YAML subset, independent of Mihomo-only listener/TUN/test settings.
use super::*;

fn dns_servers(value: &Value, bootstrap: bool, list: bool) -> CoreResult<()> {
    let entries = if !list && value.is_string() {
        vec![text(value, "DNS server")?.to_owned()]
    } else {
        strings(value, 16, "DNS servers")?
    };
    if entries.is_empty() {
        return Err("DNS servers must not be empty".into());
    }
    for entry in entries {
        if entry != "system" {
            network::endpoint(&entry, bootstrap)?;
        }
    }
    Ok(())
}
fn dns(root: &Object) -> CoreResult<()> {
    let Some(value) = root.get("dns") else {
        return Ok(());
    };
    let d = object(value, "Stash DNS")?;
    keys(
        d,
        &[
            "nameserver",
            "default-nameserver",
            "proxy-server-nameserver",
            "nameserver-policy",
            "ipv6",
            "follow-rule",
            "skip-cert-verify",
        ],
        "Stash DNS",
    )?;
    for key in ["ipv6", "follow-rule", "skip-cert-verify"] {
        optional_bool(d, key)?;
    }
    if d.get("skip-cert-verify") == Some(&json!(true)) {
        return Err("Stash DNS certificate verification must remain enabled".into());
    }
    for key in [
        "nameserver",
        "default-nameserver",
        "proxy-server-nameserver",
    ] {
        if let Some(v) = d.get(key) {
            dns_servers(v, key == "default-nameserver", true)?;
        }
    }
    if d.get("follow-rule") == Some(&json!(true)) && !d.contains_key("proxy-server-nameserver") {
        return Err("Stash follow-rule requires independent proxy-server-nameserver".into());
    }
    if let Some(v) = d.get("nameserver-policy") {
        for (pattern, servers) in object(v, "nameserver-policy")? {
            network::pattern(pattern)?;
            dns_servers(servers, false, false)?;
        }
    }
    Ok(())
}
fn rule(
    line: &str,
    targets: &BTreeSet<String>,
    providers: &BTreeSet<String>,
    headless: bool,
) -> CoreResult<()> {
    // Stash calls source-address rules SRC-IP. PROCESS-NAME is macOS-only;
    // keep this subset portable across supported Apple platforms.
    let kind = line.split(',').next().unwrap_or("");
    if ["SRC-IP-CIDR", "PROCESS-NAME"].contains(&kind) {
        return Err(format!("Unsupported portable Stash rule: {kind}"));
    }
    if ["IP-CIDR", "IP-CIDR6"].contains(&kind) {
        let address = line
            .split(',')
            .nth(1)
            .unwrap_or("")
            .split('/')
            .next()
            .unwrap_or("");
        if !address
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_ipv6() == (kind == "IP-CIDR6"))
        {
            return Err("Invalid Stash IP rule address family".into());
        }
    }
    if let Some(rest) = line.strip_prefix("SRC-IP,") {
        return clash_rule(&format!("SRC-IP-CIDR,{rest}"), targets, providers, headless);
    }
    clash_rule(line, targets, providers, headless)
}
pub(super) fn validate(root: &Object, targets: &BTreeSet<String>) -> CoreResult<()> {
    keys(
        root,
        &[
            "mode",
            "log-level",
            "ipv6",
            "proxy-groups",
            "rules",
            "rule-providers",
            "dns",
        ],
        "Stash template",
    )?;
    optional_enum(root, "mode", &["rule"])?;
    optional_enum(
        root,
        "log-level",
        &["silent", "error", "warning", "info", "debug"],
    )?;
    optional_bool(root, "ipv6")?;
    for group in array(
        root.get("proxy-groups").unwrap_or(&Value::Null),
        32,
        "Stash groups",
    )? {
        let group_name = field(object(group, "Stash group")?, "name")?;
        if [
            "DIRECT",
            "REJECT",
            "REJECT-DROP",
            "REJECT-NO-DROP",
            "REJECT-TINYGIF",
        ]
        .contains(&group_name.to_ascii_uppercase().as_str())
        {
            return Err("Reserved Stash policy name".into());
        }
    }
    dns(root)?;
    let mut names = BTreeSet::new();
    let mut paths = BTreeSet::new();
    if let Some(v) = root.get("rule-providers") {
        let providers = object(v, "Stash rule-providers")?;
        if providers.len() > 32 {
            return Err("Maximum 32 rule providers".into());
        }
        for (key, value) in providers {
            name(key)?;
            names.insert(key.clone());
            let p = object(value, "Stash rule provider")?;
            let behavior = field(p, "behavior")?;
            if !["domain", "ipcidr", "classical"].contains(&behavior) {
                return Err("Invalid Stash provider behavior".into());
            }
            if p.get("type") == Some(&json!("inline")) {
                keys(p, &["type", "behavior", "payload"], "Stash inline provider")?;
                for line in strings(
                    p.get("payload").unwrap_or(&Value::Null),
                    1000,
                    "provider payload",
                )? {
                    match behavior {
                        "classical" => rule(&line, targets, &BTreeSet::new(), true)?,
                        "ipcidr" if !cidr(&line) => return Err("Invalid provider IP CIDR".into()),
                        "domain" => network::pattern(&line)?,
                        _ => {}
                    }
                }
            } else {
                keys(
                    p,
                    &["behavior", "format", "url", "path", "interval"],
                    "Stash remote provider",
                )?;
                optional_enum(p, "format", &["yaml", "text"])?;
                optional_uint(p, "interval", 60, 604800)?;
                https(p.get("url").unwrap_or(&Value::Null))?;
                if let Some(v) = p.get("path") {
                    let path = text(v, "provider path")?;
                    if !path.starts_with("./rules/")
                        || path.contains("..")
                        || !path
                            .chars()
                            .all(|c| c.is_ascii_alphanumeric() || "./_-".contains(c))
                        || !paths.insert(path)
                    {
                        return Err("Provider paths must be unique and stay under ./rules/".into());
                    }
                }
            }
        }
    }
    let rules = strings(
        root.get("rules").unwrap_or(&Value::Null),
        1000,
        "Stash rules",
    )?;
    if rules.last().is_none_or(|s| s != "MATCH,PROXY") {
        return Err("Stash rules must end with MATCH,PROXY".into());
    }
    for (i, line) in rules.iter().enumerate() {
        rule(line, targets, &names, false)?;
        if line.starts_with("MATCH,") && i + 1 != rules.len() {
            return Err("MATCH must be the last rule".into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_groups_providers_and_dns_survive_assembly() {
        let t = json!({"proxy-groups":[{"name":"PROXY","type":"select","proxies":["Auto"],"lazy":true},{"name":"Auto","type":"url-test","proxies":["$nodes"],"interval":600,"tolerance":50,"xboard-filter":{"include":["premium"]}}],"rule-providers":{"local":{"type":"inline","behavior":"domain","payload":["+.example.test"]},"remote":{"behavior":"ipcidr","url":"https://example.test/rules.txt","format":"text"}},"rules":["RULE-SET,local,DIRECT","RULE-SET,remote,DIRECT,no-resolve","SRC-IP,192.0.2.0/24,DIRECT","MATCH,PROXY"],"dns":{"nameserver":["https://1.1.1.1/dns-query"],"default-nameserver":["system"],"proxy-server-nameserver":["1.1.1.1"],"follow-rule":true,"nameserver-policy":{"+.example.test":"system"}}});
        let output = assemble(
            Format::Stash,
            Some(&t),
            vec![json!({"name":"Tokyo (1)","type":"trojan"})],
            &[
                ("Tokyo (1)".into(), "tokyo premium".into()),
                ("Other (2)".into(), "other".into()),
            ],
        )
        .unwrap();
        assert_eq!(output["proxy-groups"][1]["proxies"], json!(["Tokyo (1)"]));
        assert_eq!(output["rules"], t["rules"]);
        assert_eq!(output["dns"], t["dns"]);
        assert!(output.get("mixed-port").is_none());
        assert!(output.get("bind-address").is_none());
        assert!(!output.to_string().contains("xboard-filter"));
    }
    #[test]
    fn rejects_mihomo_fields_credentials_cycles_and_dns_recursion() {
        let base = default_template(Format::Stash);
        for (key, value) in [
            ("mixed-port", json!(7890)),
            ("tun", json!({"enable":true})),
            ("proxies", json!([])),
            ("script", json!({})),
            ("dns", json!({"follow-rule":true})),
            ("dns", json!({"default-nameserver":["dns.example.test"]})),
            ("dns", json!({"skip-cert-verify":true})),
            (
                "rule-providers",
                json!({"r":{"behavior":"domain","url":"https://example.test/r","format":"mrs"}}),
            ),
        ] {
            let mut t = base.clone();
            t[key] = value;
            assert!(validate_template(Format::Stash, &t).is_err(), "{t}");
        }
        for group in [
            json!({"name":"PROXY","type":"url-test","proxies":["$nodes"],"url":"https://example.test/test"}),
            json!({"name":"PROXY","type":"load-balance","proxies":["$nodes"],"strategy":"sticky-sessions"}),
            json!({"name":"PROXY","type":"select","proxies":["PROXY","$nodes"]}),
        ] {
            let mut t = base.clone();
            t["proxy-groups"] = json!([group]);
            assert!(validate_template(Format::Stash, &t).is_err());
        }
        assert!(normalize_template(Format::Stash, "yaml", "proxy-groups:\n  - name: PROXY\n    type: select\n    proxies: ['$nodes']\nrules: [MATCH,PROXY]").is_err());
        assert!(normalize_template(Format::Stash, "yaml", "proxy-groups:\n  - name: PROXY\n    type: select\n    proxies: ['$nodes']\nrules: ['MATCH,PROXY']").is_ok());
    }
}
