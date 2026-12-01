//! Parse a restricted YAML data model without ever resolving tags, anchors or aliases.
use crate::{CoreResult, model::Format};
use saphyr_parser::{Event, Parser, ScalarStyle};
use serde_json::{Map, Value};

enum Frame {
    Sequence(Vec<Value>),
    Mapping(Map<String, Value>, Option<String>),
}
fn attach(value: Value, frames: &mut [Frame], root: &mut Option<Value>) -> CoreResult<()> {
    match frames.last_mut() {
        Some(Frame::Sequence(values)) => {
            if values.len() >= 2000 {
                return Err("Template array limit exceeded".into());
            }
            values.push(value);
        }
        Some(Frame::Mapping(values, pending)) => {
            if let Some(key) = pending.take() {
                if values.insert(key, value).is_some() {
                    return Err("Duplicate template mapping key".into());
                }
            } else {
                let Value::String(key) = value else {
                    return Err("Template mapping keys must be strings".into());
                };
                if key.len() > 100
                    || ["<<", "__proto__", "prototype", "constructor"].contains(&key.as_str())
                {
                    return Err("Unsupported template mapping key".into());
                }
                if values.len() >= 100 {
                    return Err("Too many template object fields".into());
                }
                if values.contains_key(&key) {
                    return Err("Duplicate template mapping key".into());
                }
                *pending = Some(key);
            }
        }
        None => {
            if root.replace(value).is_some() {
                return Err("Exactly one template document is required".into());
            }
        }
    }
    Ok(())
}
fn scalar(value: &str, style: ScalarStyle) -> CoreResult<Value> {
    if value.len() > 4096 || value.chars().any(char::is_control) {
        return Err("Invalid template scalar".into());
    }
    if style != ScalarStyle::Plain {
        return Ok(Value::String(value.into()));
    }
    match value {
        "null" | "Null" | "NULL" | "~" | "" => Ok(Value::Null),
        "true" | "True" | "TRUE" => Ok(Value::Bool(true)),
        "false" | "False" | "FALSE" => Ok(Value::Bool(false)),
        _ => {
            if let Ok(Value::Number(n)) = serde_json::from_str::<Value>(value) {
                return Ok(Value::Number(n));
            }
            Ok(Value::String(value.into()))
        }
    }
}
pub fn parse(format: Format, syntax: &str, input: &str) -> CoreResult<Value> {
    if input.len() > 65_536 {
        return Err("Template exceeds 64 KiB".into());
    }
    if !matches!(syntax, "json" | "yaml")
        || (syntax == "yaml" && !matches!(format, Format::Clash | Format::Stash))
    {
        return Err("YAML input is supported only for Clash/Mihomo and Stash".into());
    }
    // JSON mode must not accidentally accept YAML syntax. The event pass below
    // additionally catches duplicate keys before a map could overwrite them.
    if syntax == "json" {
        serde_json::from_str::<Value>(input)
            .map_err(|e| format!("Invalid JSON at line {}, column {}", e.line(), e.column()))?;
    }
    let mut frames = Vec::new();
    let mut root = None;
    let mut documents = 0;
    let mut nodes = 0;
    for event in Parser::new_from_str(input) {
        let (event, _) = event.map_err(|e| {
            format!(
                "Invalid YAML at line {}, column {}",
                e.marker().line(),
                e.marker().col()
            )
        })?;
        let mapping_start = matches!(event, Event::MappingStart(..));
        match event {
            Event::DocumentStart(_) => {
                documents += 1;
                if documents > 1 {
                    return Err("Exactly one template document is required".into());
                }
            }
            Event::Alias(_) => return Err("YAML anchors and aliases are not supported".into()),
            Event::MappingStart(anchor, tag) | Event::SequenceStart(anchor, tag) => {
                if anchor != 0 || tag.is_some() {
                    return Err("YAML tags, anchors and aliases are not supported".into());
                }
                if matches!(frames.last(), Some(Frame::Mapping(_, None))) {
                    return Err("Complex YAML mapping keys are not supported".into());
                }
                if frames.len() > 12 {
                    return Err("Template depth/item limit exceeded".into());
                }
                nodes += 1;
                frames.push(if mapping_start {
                    Frame::Mapping(Map::new(), None)
                } else {
                    Frame::Sequence(Vec::new())
                });
            }
            Event::MappingEnd | Event::SequenceEnd => {
                let frame = frames.pop().ok_or("Invalid template container")?;
                let value = match frame {
                    Frame::Mapping(values, None) => Value::Object(values),
                    Frame::Mapping(_, Some(_)) => return Err("Missing YAML mapping value".into()),
                    Frame::Sequence(values) => Value::Array(values),
                };
                attach(value, &mut frames, &mut root)?;
            }
            Event::Scalar(value, style, anchor, tag) => {
                if anchor != 0 || tag.is_some() {
                    return Err("YAML tags, anchors and aliases are not supported".into());
                }
                if frames.len() > 12 {
                    return Err("Template depth/item limit exceeded".into());
                }
                nodes += 1;
                attach(scalar(&value, style)?, &mut frames, &mut root)?;
            }
            _ => {}
        }
        if nodes > 12_000 {
            return Err("Template depth/item limit exceeded".into());
        }
    }
    if !frames.is_empty() || documents != 1 {
        return Err("Exactly one template document is required".into());
    }
    root.ok_or_else(|| "Template must be a mapping".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn yaml_subset_preserves_data_and_rejects_ambiguous_graphs() {
        let yaml = "# comment\na: [true, 123, '001', false]\nb: {name: 東京, ip: 1.1.1.1}\n";
        assert_eq!(
            parse(Format::Clash, "yaml", yaml).unwrap(),
            serde_json::json!({"a":[true,123,"001",false],"b":{"name":"東京","ip":"1.1.1.1"}})
        );
        let ordered = parse(
            Format::Clash,
            "yaml",
            "z.example.test: 1\na.example.test: 2",
        )
        .unwrap();
        assert_eq!(
            ordered
                .as_object()
                .unwrap()
                .keys()
                .cloned()
                .collect::<Vec<_>>(),
            vec!["z.example.test", "a.example.test"]
        );
        for input in [
            "a: 1\na: 2",
            "a: &x [1]\nb: *x",
            "a: !Secret password",
            "a: !!str abc",
            "a: 1\n---\na: 2",
            "? [a,b]\n: value",
            "a: {<<: {b: 1}}",
            "__proto__: {}",
            r#"a: "line\nvalue""#,
        ] {
            assert!(parse(Format::Clash, "yaml", input).is_err(), "{input}");
        }
        assert!(parse(Format::Clash, "json", r#"{"a":1,"a":2}"#).is_err());
        assert!(parse(Format::Clash, "json", "a: 1").is_err());
        assert!(parse(Format::SingBox, "yaml", yaml).is_err());
        let bomb = format!("a: {}1{}", "[".repeat(20_000), "]".repeat(20_000));
        assert!(parse(Format::Clash, "yaml", &bomb).is_err());
        assert!(parse(Format::Clash, "yaml", &" ".repeat(65_537)).is_err());
        assert!(
            parse(
                Format::Clash,
                "yaml",
                &format!("a: [{}]", vec!["0"; 2001].join(","))
            )
            .is_err()
        );
    }
}
