use crate::CoreResult;
use serde::{
    Deserialize, Deserializer, Serialize,
    de::{self, MapAccess, Visitor, value::MapAccessDeserializer},
};
use std::{collections::BTreeMap, fmt, marker::PhantomData};

pub const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
const MAX_RATE: u32 = 1_000_000;
const MAX_TIMESTAMP: u64 = 253_402_300_799;
const MAX_INPUT_BYTES: usize = 256 * 1024;

/// Fixed point, 10_000 = 1x. Round each direction up to a byte, never use f64.
pub fn bill_bytes(bytes: &str, rate: u32) -> CoreResult<String> {
    let bytes: u64 = bytes.parse().map_err(|_| "Invalid unsigned byte counter")?;
    billed_bytes(bytes, rate).map(|value| value.to_string())
}

fn billed_bytes(bytes: u64, rate: u32) -> CoreResult<u64> {
    if bytes > MAX_SAFE_INTEGER {
        return Err("Byte counter exceeds D1 safe integer range".into());
    }
    if rate > MAX_RATE {
        return Err("Rate exceeds 100x".into());
    }
    let billed = (u128::from(bytes) * u128::from(rate)).div_ceil(10_000);
    if billed > u128::from(MAX_SAFE_INTEGER) {
        return Err("D1 safe integer overflow".into());
    }
    Ok(billed as u64)
}

// Derived struct deserializers accept sequences as well as maps. Require JSON
// objects without parsing through Value, which would silently collapse duplicate
// keys before serde can reject them.
struct Object<T>(T);
impl<'de, T: Deserialize<'de>> Deserialize<'de> for Object<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ObjectVisitor<T>(PhantomData<T>);
        impl<'de, T: Deserialize<'de>> Visitor<'de> for ObjectVisitor<T> {
            type Value = Object<T>;
            fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
                formatter.write_str("a JSON object")
            }
            fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Self::Value, A::Error> {
                T::deserialize(MapAccessDeserializer::new(map)).map(Object)
            }
        }
        deserializer.deserialize_map(ObjectVisitor(PhantomData))
    }
}

struct Traffic(BTreeMap<u32, [u64; 2]>);
impl<'de> Deserialize<'de> for Traffic {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct TrafficVisitor;
        impl<'de> Visitor<'de> for TrafficVisitor {
            type Value = Traffic;
            fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
                formatter.write_str("a map of user IDs to two unsigned integer counters")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Traffic, A::Error> {
                let mut rows = BTreeMap::new();
                while let Some(key) = map.next_key::<String>()? {
                    if rows.len() >= 500 {
                        return Err(de::Error::custom("Maximum 500 users per traffic report"));
                    }
                    if key.is_empty()
                        || key.len() > 10
                        || key.starts_with('0')
                        || !key.bytes().all(|byte| byte.is_ascii_digit())
                    {
                        return Err(de::Error::custom(
                            "User ID must be canonical decimal in 1..2147483647",
                        ));
                    }
                    let uid: u32 = key
                        .parse()
                        .map_err(|_| de::Error::custom("User ID exceeds 2147483647"))?;
                    if uid > i32::MAX as u32 {
                        return Err(de::Error::custom("User ID exceeds 2147483647"));
                    }
                    if rows.contains_key(&uid) {
                        return Err(de::Error::custom("Duplicate traffic user ID"));
                    }
                    // Deserialize from the original JSON: strings, fractions,
                    // exponent notation and tuple lengths other than two fail.
                    let counters: [u64; 2] = map.next_value()?;
                    if counters.iter().any(|&value| value > MAX_SAFE_INTEGER) {
                        return Err(de::Error::custom(
                            "Byte counter exceeds D1 safe integer range",
                        ));
                    }
                    rows.insert(uid, counters);
                }
                Ok(Traffic(rows))
            }
        }
        deserializer.deserialize_map(TrafficVisitor)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RateWindow {
    start: String,
    end: String,
    rate_bps: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReportInput {
    traffic: Traffic,
    rate_bps: u32,
    rate_time_enable: bool,
    rate_time_ranges: Vec<Object<RateWindow>>,
    timestamp: u64,
}

/// A fully validated, deterministic batch. Database authorization and aggregation
/// of accepted events stay in the surrounding transaction.
#[derive(Debug, Serialize)]
pub struct PreparedTrafficReport {
    pub rows_json: String,
    pub identity_json: String,
    pub has_nonzero: bool,
    pub rate_bps: u32,
}

fn minute(value: &str, end: bool) -> CoreResult<u16> {
    if end && value == "24:00" {
        return Ok(1440);
    }
    let bytes = value.as_bytes();
    if bytes.len() != 5
        || bytes[2] != b':'
        || ![bytes[0], bytes[1], bytes[3], bytes[4]]
            .iter()
            .all(u8::is_ascii_digit)
    {
        return Err("Rate window times must use HH:mm".into());
    }
    let hour = (bytes[0] - b'0') * 10 + bytes[1] - b'0';
    let minute = (bytes[3] - b'0') * 10 + bytes[4] - b'0';
    if hour > 23 || minute > 59 {
        return Err("Rate window time is outside 00:00..23:59 (24:00 allowed only as end)".into());
    }
    Ok(u16::from(hour) * 60 + u16::from(minute))
}

pub fn prepare_traffic_report(input: &str) -> CoreResult<PreparedTrafficReport> {
    if input.len() > MAX_INPUT_BYTES {
        return Err("Traffic report input exceeds 256 KiB".into());
    }
    let Object(input): Object<ReportInput> =
        serde_json::from_str(input).map_err(|e| e.to_string())?;
    if input.rate_bps > MAX_RATE {
        return Err("Rate exceeds 100x".into());
    }
    if input.timestamp > MAX_TIMESTAMP {
        return Err("Timestamp exceeds year 9999".into());
    }
    if input.rate_time_ranges.len() > 24 {
        return Err("Maximum 24 rate windows".into());
    }
    let mut windows = Vec::with_capacity(input.rate_time_ranges.len());
    for Object(window) in input.rate_time_ranges {
        let start = minute(&window.start, false)?;
        let end = minute(&window.end, true)?;
        if start >= end {
            return Err(
                "Rate window end must follow start; split windows crossing midnight".into(),
            );
        }
        if window.rate_bps > MAX_RATE {
            return Err("Rate window exceeds 100x".into());
        }
        windows.push((start, end, window.rate_bps));
    }
    windows.sort_unstable_by_key(|window| window.0);
    if windows.windows(2).any(|pair| pair[1].0 < pair[0].1) {
        return Err("Rate windows must not overlap".into());
    }
    let utc_minute = ((input.timestamp % 86400) / 60) as u16;
    let rate = if input.rate_time_enable {
        windows
            .iter()
            .find(|&&(start, end, _)| start <= utc_minute && utc_minute < end)
            .map_or(input.rate_bps, |window| window.2)
    } else {
        input.rate_bps
    };
    let mut rows = Vec::with_capacity(input.traffic.0.len());
    let mut identity = Vec::with_capacity(input.traffic.0.len());
    let mut has_nonzero = false;
    for (uid, [up, down]) in input.traffic.0 {
        has_nonzero |= up > 0 || down > 0;
        rows.push([
            u64::from(uid),
            up,
            down,
            billed_bytes(up, rate)?,
            billed_bytes(down, rate)?,
        ]);
        identity.push([u64::from(uid), up, down]);
    }
    Ok(PreparedTrafficReport {
        rows_json: serde_json::to_string(&rows).map_err(|e| e.to_string())?,
        identity_json: serde_json::to_string(&identity).map_err(|e| e.to_string())?,
        has_nonzero,
        rate_bps: rate,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn input(traffic: Value) -> Value {
        json!({"traffic": traffic, "rate_bps": 10000, "rate_time_enable": false,
            "rate_time_ranges": [], "timestamp": 0})
    }
    fn prepare(value: Value) -> PreparedTrafficReport {
        prepare_traffic_report(&value.to_string()).unwrap()
    }
    fn rejected(value: Value) {
        assert!(
            prepare_traffic_report(&value.to_string()).is_err(),
            "accepted {value}"
        );
    }
    #[test]
    fn fixed_point_and_overflow() {
        assert_eq!(bill_bytes("101", 15000).unwrap(), "152");
        assert_eq!(bill_bytes("0", 10000).unwrap(), "0");
        assert!(bill_bytes("-1", 10000).is_err());
        assert!(bill_bytes("9007199254740991", 20000).is_err());
        assert_eq!(
            bill_bytes("9007199254740991", 10000).unwrap(),
            "9007199254740991"
        );
        assert!(bill_bytes("9007199254740992", 0).is_err());
    }

    #[test]
    fn numeric_sort_identity_zero_rows_and_directional_rounding() {
        let mut value = input(json!({"10": [101, 1], "2": [0, 0], "1": [11, 2]}));
        value["rate_bps"] = json!(15000);
        let billed = prepare(value.clone());
        assert_eq!(
            billed.rows_json,
            "[[1,11,2,17,3],[2,0,0,0,0],[10,101,1,152,2]]"
        );
        assert_eq!(billed.identity_json, "[[1,11,2],[2,0,0],[10,101,1]]");
        assert!(billed.has_nonzero);
        value["rate_bps"] = json!(0);
        let free = prepare(value);
        assert_eq!(free.rows_json, "[[1,11,2,0,0],[2,0,0,0,0],[10,101,1,0,0]]");
        assert_eq!(free.identity_json, billed.identity_json);
        assert!(free.has_nonzero);
        let zero = prepare(input(json!({"1": [0, 0]})));
        assert!(!zero.has_nonzero);
        assert_eq!(zero.identity_json, "[[1,0,0]]");
        let empty = prepare(input(json!({})));
        assert!(!empty.has_nonzero);
        assert_eq!(empty.rows_json, "[]");
        assert_eq!(empty.identity_json, "[]");
    }

    #[test]
    fn supports_500_users_and_safe_integer_limits_without_unsafe_aggregation() {
        let mut users = serde_json::Map::new();
        for id in (1..=500).rev() {
            users.insert(id.to_string(), json!([MAX_SAFE_INTEGER, MAX_SAFE_INTEGER]));
        }
        let output = prepare(input(Value::Object(users.clone())));
        let rows: Vec<[u64; 5]> = serde_json::from_str(&output.rows_json).unwrap();
        assert_eq!(rows.len(), 500);
        for (index, row) in rows.iter().enumerate() {
            assert_eq!(
                *row,
                [
                    index as u64 + 1,
                    MAX_SAFE_INTEGER,
                    MAX_SAFE_INTEGER,
                    MAX_SAFE_INTEGER,
                    MAX_SAFE_INTEGER
                ]
            );
        }
        users.insert("501".into(), json!([0, 0]));
        rejected(input(Value::Object(users)));
        assert_eq!(
            prepare(input(json!({"2147483647": [0, 1]}))).identity_json,
            "[[2147483647,0,1]]"
        );
        let mut too_large = input(json!({"1": [MAX_SAFE_INTEGER, 0]}));
        too_large["rate_bps"] = json!(10001);
        rejected(too_large);
        let mut highest_rate = input(json!({"1": [1, 2]}));
        highest_rate["rate_bps"] = json!(MAX_RATE);
        assert_eq!(prepare(highest_rate).rows_json, "[[1,1,2,100,200]]");
        let mut raw_overflow = input(json!({"1": [MAX_SAFE_INTEGER + 1, 0]}));
        raw_overflow["rate_bps"] = json!(0);
        rejected(raw_overflow);
    }

    #[test]
    fn utc_half_open_windows_include_midnight_and_year_9999() {
        let mut value = input(json!({"1": [1, 1]}));
        value["rate_time_enable"] = json!(true);
        value["rate_time_ranges"] = json!([
            {"start": "23:00", "end": "24:00", "rate_bps": 0},
            {"start": "02:00", "end": "03:00", "rate_bps": 30000},
            {"start": "01:00", "end": "02:00", "rate_bps": 20000}
        ]);
        for (timestamp, expected) in [
            (0, 10000),
            (3599, 10000),
            (3600, 20000),
            (7199, 20000),
            (7200, 30000),
            (10799, 30000),
            (10800, 10000),
            (82800, 0),
            (86399, 0),
            (86400, 10000),
            (MAX_TIMESTAMP, 0),
        ] {
            value["timestamp"] = json!(timestamp);
            assert_eq!(
                prepare(value.clone()).rate_bps,
                expected,
                "timestamp {timestamp}"
            );
        }
        value["rate_time_enable"] = json!(false);
        assert_eq!(prepare(value).rate_bps, 10000);
        let mut every_hour = input(json!({}));
        every_hour["rate_time_ranges"] = Value::Array(
            (0..24)
                .map(|hour| {
                    json!({
                        "start": format!("{hour:02}:00"), "end": format!("{:02}:00", hour + 1),
                        "rate_bps": MAX_RATE
                    })
                })
                .collect(),
        );
        prepare(every_hour.clone());
        every_hour["rate_time_ranges"]
            .as_array_mut()
            .unwrap()
            .push(json!({"start":"00:00","end":"00:01","rate_bps":0}));
        rejected(every_hour);
    }

    #[test]
    fn validates_all_windows_even_when_disabled() {
        for (start, end) in [
            ("24:00", "24:00"),
            ("01:00", "01:00"),
            ("23:00", "00:00"),
            ("00:00", "24:01"),
            ("00:00", "23:60"),
            ("1:00", "02:00"),
            (" 01:00", "02:00"),
            ("０1:00", "02:00"),
            ("01:00:00", "02:00"),
            ("-1:00", "02:00"),
        ] {
            let mut value = input(json!({}));
            value["rate_time_ranges"] = json!([{"start":start, "end":end, "rate_bps":10000}]);
            rejected(value);
        }
        for ranges in [
            json!([{"start":"01:00","end":"03:00","rate_bps":0}, {"start":"00:00","end":"02:00","rate_bps":0}]),
            json!([{"start":"00:00","end":"24:00","rate_bps":0}, {"start":"01:00","end":"02:00","rate_bps":0}]),
            json!([{"start":"01:00","end":"02:00","rate_bps":MAX_RATE+1}]),
            json!([{"start":"01:00","end":"02:00","rate_bps":0,"ignored":true}]),
            json!([["01:00", "02:00", 0]]),
            json!([{"start":"01:00","end":"02:00"}]),
            json!([null]),
            json!(null),
            json!({}),
        ] {
            let mut value = input(json!({}));
            value["rate_time_ranges"] = ranges;
            rejected(value);
        }
    }

    #[test]
    fn rejects_invalid_counters_ids_and_report_shapes() {
        for id in [
            "0",
            "01",
            "-1",
            "+1",
            "1.0",
            "1e0",
            " 1",
            "1 ",
            "",
            "１２",
            "2147483648",
            "9999999999",
            "10000000000",
        ] {
            let mut users = serde_json::Map::new();
            users.insert(id.into(), json!([0, 0]));
            rejected(input(Value::Object(users)));
        }
        for counters in [
            json!([0]),
            json!([0, 0, 0]),
            json!([]),
            json!(null),
            json!({"0":0,"1":0}),
            json!([-1, 0]),
            json!([0, -1]),
            json!(["1", 0]),
            json!([0, "1"]),
            json!([true, 0]),
            json!([null, 0]),
            json!([1.5, 0]),
            json!([1.0, 0]),
            json!([0, MAX_SAFE_INTEGER + 1]),
        ] {
            rejected(input(json!({"1":counters})));
        }
        for traffic in [
            json!([]),
            json!([[]]),
            json!("{}"),
            json!(null),
            json!(false),
        ] {
            rejected(input(traffic));
        }
        for (field, value) in [
            ("rate_bps", json!(MAX_RATE + 1)),
            ("rate_bps", json!(-1)),
            ("rate_bps", json!(1.0)),
            ("rate_bps", json!("10000")),
            ("timestamp", json!(MAX_TIMESTAMP + 1)),
            ("timestamp", json!(-1)),
            ("timestamp", json!(0.5)),
            ("timestamp", json!("0")),
            ("rate_time_enable", json!(1)),
            ("rate_time_enable", json!("false")),
            ("unknown", json!(0)),
        ] {
            let mut report = input(json!({}));
            report[field] = value;
            rejected(report);
        }
        for field in [
            "traffic",
            "rate_bps",
            "rate_time_enable",
            "rate_time_ranges",
            "timestamp",
        ] {
            let mut report = input(json!({}));
            report.as_object_mut().unwrap().remove(field);
            rejected(report);
        }
        rejected(json!([{}, 10000, false, [], 0]));
    }

    #[test]
    fn rejects_duplicate_json_keys_and_enforces_wire_size() {
        let tail =
            r#", "rate_bps":10000,"rate_time_enable":false,"rate_time_ranges":[],"timestamp":0}"#;
        for traffic in [
            r#"{"1":[1,2],"1":[3,4]}"#,
            r#"{"1":[0,0],"\u0031":[0,0]}"#,
            r#"{"1":[1e0,0]}"#,
            r#"{"1":[18446744073709551616,0]}"#,
        ] {
            let raw = format!("{{\"traffic\":{traffic}{tail}");
            assert!(prepare_traffic_report(&raw).is_err(), "accepted {raw}");
        }
        let valid = input(json!({"1":[1,2]})).to_string();
        for duplicate in [
            r#""traffic":{},"#,
            r#""rate_bps":10000,"#,
            r#""rate_time_enable":false,"#,
            r#""rate_time_ranges":[],"#,
            r#""timestamp":0,"#,
        ] {
            let raw = format!("{{{duplicate}{}", &valid[1..]);
            assert!(prepare_traffic_report(&raw).is_err(), "accepted {raw}");
        }
        for window in [
            r#"{"start":"00:00","start":"01:00","end":"02:00","rate_bps":0}"#,
            r#"{"start":"00:00","end":"01:00","end":"02:00","rate_bps":0}"#,
            r#"{"start":"00:00","end":"01:00","rate_bps":0,"rate_bps":1}"#,
        ] {
            let raw = valid.replace(
                "\"rate_time_ranges\":[]",
                &format!("\"rate_time_ranges\":[{window}]"),
            );
            assert!(prepare_traffic_report(&raw).is_err(), "accepted {raw}");
        }
        let limit = format!("{valid}{}", " ".repeat(MAX_INPUT_BYTES - valid.len()));
        prepare_traffic_report(&limit).unwrap();
        assert!(
            prepare_traffic_report(&(limit + " "))
                .unwrap_err()
                .contains("256 KiB")
        );
        assert!(prepare_traffic_report(&(valid + " {}")).is_err());
    }
}
