use crate::{CoreResult, model::Hysteria2Settings};

pub fn ranges(settings: &Hysteria2Settings) -> CoreResult<Vec<(u16, u16)>> {
    if !(5..=86_400).contains(&settings.hop_interval) {
        return Err("Hysteria 2 hopping interval must be 5–86400 seconds".into());
    }
    if settings.ports.is_empty() {
        return if settings.hop_interval == 30 {
            Ok(vec![])
        } else {
            Err("Hysteria 2 hopping interval requires public hopping ports".into())
        };
    }
    if settings.ports.len() > 383 || settings.ports.split(',').count() > 32 {
        return Err("Hysteria 2 hopping ports allow at most 32 segments".into());
    }
    let port = |value: &str| -> CoreResult<u16> {
        if value.is_empty() || value.starts_with('0') || !value.bytes().all(|b| b.is_ascii_digit())
        {
            return Err("Invalid Hysteria 2 hopping port".into());
        }
        value
            .parse::<u16>()
            .map_err(|_| "Hysteria 2 hopping ports must be 1–65535".into())
    };
    let mut result = Vec::new();
    for piece in settings.ports.split(',') {
        let (first, last) = piece.split_once('-').unwrap_or((piece, piece));
        let (first, last) = (port(first)?, port(last)?);
        if first > last {
            return Err("Hysteria 2 hopping ranges must be ascending".into());
        }
        result.push((first, last));
    }
    result.sort_unstable();
    if result.windows(2).any(|pair| pair[1].0 <= pair[0].1) {
        return Err("Hysteria 2 hopping ports must not repeat or overlap".into());
    }
    if result
        .iter()
        .map(|(a, b)| u32::from(*b) - u32::from(*a) + 1)
        .sum::<u32>()
        < 2
    {
        return Err("Hysteria 2 hopping requires at least two distinct ports".into());
    }
    Ok(result)
}

pub fn ports(settings: &Hysteria2Settings, separator: char) -> Vec<String> {
    ranges(settings)
        .expect("validated Hysteria 2 hopping ports")
        .into_iter()
        .map(|(a, b)| {
            // Sing-box requires two boundaries even for a single port.
            if a == b && separator != ':' {
                a.to_string()
            } else {
                format!("{a}{separator}{b}")
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{model::SubscriptionInput, subscription::render};
    use base64::{Engine, engine::general_purpose::STANDARD};
    use serde_json::{Value, json};

    fn output(ports: &str, interval: u32, format: &str) -> crate::model::SubscriptionOutput {
        let input: SubscriptionInput = serde_json::from_value(json!({
            "credential":"550e8400-e29b-41d4-a716-446655440000", "format":format,
            "nodes":[{"id":1,"name":"跳跃","protocol":"hysteria2","host":"2001:db8::1","port":443,
                "tls":{"enabled":true,"server_name":"hy.example.test"},
                "hysteria2":{"ports":ports,"hop_interval":interval}}]
        }))
        .unwrap();
        render(input).unwrap()
    }
    #[test]
    fn hopping_ranges_are_bounded_unique_and_canonical() {
        let make = |ports: &str| Hysteria2Settings {
            ports: ports.into(),
            ..Default::default()
        };
        assert_eq!(
            ports(&make("65535,20000-21000,1"), ':'),
            ["1:1", "20000:21000", "65535:65535"]
        );
        assert!(ranges(&make("1-65535")).is_ok());
        let thirty_two = (1..=32)
            .map(|p| p.to_string())
            .collect::<Vec<_>>()
            .join(",");
        assert!(ranges(&make(&thirty_two)).is_ok());
        assert!(ranges(&make(&format!("{thirty_two},33"))).is_err());
        for value in [
            "0,2", "01,2", "65536,1", "1,1", "1-5,5-9", "9-5", "1", "1-1", "1,", ",1", "1, 2",
            "1:2", "1-2-3", "1,2\n",
        ] {
            assert!(ranges(&make(value)).is_err(), "{value:?}");
        }
        for interval in [0, 4, 86401, u32::MAX] {
            assert!(
                ranges(&Hysteria2Settings {
                    hop_interval: interval,
                    ..make("1,2")
                })
                .is_err()
            );
        }
        for interval in [5, 30, 86400] {
            assert!(
                ranges(&Hysteria2Settings {
                    hop_interval: interval,
                    ..make("1,2")
                })
                .is_ok()
            );
        }
        assert!(
            ranges(&Hysteria2Settings {
                hop_interval: 5,
                ..Default::default()
            })
            .is_err()
        );
    }
    #[test]
    fn hopping_native_and_uri_outputs_preserve_endpoint_semantics() {
        let clash: Value =
            serde_json::from_str(&output("20000-21000,443", 5, "clash").content).unwrap();
        assert_eq!(clash["proxies"][0]["ports"], "443,20000-21000");
        assert_eq!(clash["proxies"][0]["hop-interval"], 5);
        let sing: Value =
            serde_json::from_str(&output("20000-21000,443", 86400, "sing_box").content).unwrap();
        let outbound = &sing["outbounds"][2];
        assert_eq!(outbound["server_ports"], json!(["443:443", "20000:21000"]));
        assert_eq!(outbound["hop_interval"], "86400s");
        assert!(outbound.get("server_port").is_none());
        let uri = String::from_utf8(
            STANDARD
                .decode(output("20000-21000,443", 30, "base64").content)
                .unwrap(),
        )
        .unwrap();
        assert!(uri.contains("@[2001:db8::1]:443,20000-21000?"));
        assert!(!uri.contains("hop"));
        let plain: Value = serde_json::from_str(&output("", 30, "sing_box").content).unwrap();
        assert_eq!(plain["outbounds"][2]["server_port"], 443);
        assert!(plain["outbounds"][2].get("server_ports").is_none());
    }
    #[test]
    fn hopping_filters_formats_that_cannot_preserve_settings() {
        for format in [
            "stash",
            "shadowrocket",
            "surge",
            "surfboard",
            "quantumult_x",
            "loon",
            "shadowsocks",
        ] {
            let result = output("443,8443", 30, format);
            assert_eq!(result.count, 0, "{format}");
            assert_eq!(result.warnings.len(), 1);
        }
        assert_eq!(output("443,8443", 5, "base64").count, 0);
        for value in [
            json!([]),
            json!(null),
            json!({"ports":false}),
            json!({"hop_interval":5.1}),
            json!({"ports":"1,2","extra":true}),
        ] {
            assert!(serde_json::from_value::<Hysteria2Settings>(value).is_err());
        }
    }
}
