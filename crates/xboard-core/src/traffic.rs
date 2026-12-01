use crate::CoreResult;

pub const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

/// Fixed point, 10_000 = 1x. Round each direction up to a byte, never use f64.
pub fn bill_bytes(bytes: &str, rate: u32) -> CoreResult<String> {
    let bytes: u64 = bytes.parse().map_err(|_| "Invalid unsigned byte counter")?;
    if rate > 1_000_000 {
        return Err("Rate exceeds 100x".into());
    }
    let billed = (u128::from(bytes) * u128::from(rate)).div_ceil(10_000);
    if billed > u128::from(MAX_SAFE_INTEGER) {
        return Err("D1 safe integer overflow".into());
    }
    Ok(billed.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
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
    }
}
