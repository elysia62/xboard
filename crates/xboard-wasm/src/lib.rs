use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn normalize_ech_config(input: &str) -> Result<String, JsError> {
    xboard_core::advanced_tls::normalize_ech_config(input).map_err(|e| JsError::new(&e))
}

#[wasm_bindgen]
pub fn validate_vless_encryption(input: &str) -> Result<(), JsError> {
    xboard_core::advanced_tls::validate_vless_encryption(input).map_err(|e| JsError::new(&e))
}

#[wasm_bindgen]
pub fn vless_mlkem_public_key(seed: &[u8]) -> Result<String, JsError> {
    xboard_core::advanced_tls::vless_mlkem_public_key(seed).map_err(|e| JsError::new(&e))
}

#[wasm_bindgen]
pub fn generate_ech_keypair(
    public_name: &str,
    seed: &[u8],
    config_id: u8,
) -> Result<String, JsError> {
    let value = xboard_core::advanced_tls::generate_ech_keypair(public_name, seed, config_id)
        .map_err(|e| JsError::new(&e))?;
    serde_json::to_string(&value).map_err(|e| JsError::new(&e.to_string()))
}

#[wasm_bindgen]
pub fn validate_ech_keypair(config: &str, key: &str) -> Result<(), JsError> {
    xboard_core::advanced_tls::validate_ech_keypair(config, key).map_err(|e| JsError::new(&e))
}

#[wasm_bindgen]
pub fn validate_vless_keypair(encryption: &str, decryption: &str) -> Result<(), JsError> {
    xboard_core::advanced_tls::validate_vless_keypair(encryption, decryption)
        .map_err(|e| JsError::new(&e))
}

#[wasm_bindgen]
pub fn generate_subscription(input: &str) -> Result<String, JsError> {
    if input.len() > 2_000_000 {
        return Err(JsError::new("Input exceeds 2 MB"));
    }
    let value = serde_json::from_str(input).map_err(|e| JsError::new(&e.to_string()))?;
    let result = xboard_core::subscription::render(value).map_err(|e| JsError::new(&e))?;
    serde_json::to_string(&result).map_err(|e| JsError::new(&e.to_string()))
}

#[wasm_bindgen]
pub fn prepare_traffic_report(input: &str) -> Result<String, JsError> {
    let report =
        xboard_core::traffic::prepare_traffic_report(input).map_err(|e| JsError::new(&e))?;
    serde_json::to_string(&report).map_err(|e| JsError::new(&e.to_string()))
}

#[wasm_bindgen]
pub fn ss2022_user_key(cipher: &str, uuid: &str) -> Result<String, JsError> {
    xboard_core::protocol::ss2022_user_key(cipher, uuid).map_err(|e| JsError::new(&e))
}

#[wasm_bindgen]
pub fn hash_password(password: &str, salt: &[u8]) -> Result<String, JsError> {
    xboard_core::crypto::hash_password(password, salt).map_err(|e| JsError::new(&e))
}
#[wasm_bindgen]
pub fn hash_initial_password(password: &str, salt: &[u8]) -> Result<String, JsError> {
    xboard_core::crypto::hash_initial_password(password, salt).map_err(|e| JsError::new(&e))
}
#[wasm_bindgen]
pub fn verify_password(password: &str, hash: &str) -> bool {
    xboard_core::crypto::verify_password(password, hash)
}
#[wasm_bindgen]
pub fn verify_hmac(secret: &str, payload: &str, signature: &str) -> bool {
    xboard_core::crypto::verify_hmac(secret, payload, signature)
}

fn template_format(name: &str) -> Result<xboard_core::model::Format, JsError> {
    use xboard_core::model::Format;
    match name {
        "sing_box" => Ok(Format::SingBox),
        "clash" => Ok(Format::Clash),
        "clashmeta" => Ok(Format::ClashMeta),
        "stash" => Ok(Format::Stash),
        "surge" => Ok(Format::Surge),
        "surfboard" => Ok(Format::Surfboard),
        _ => Err(JsError::new("Unsupported template client")),
    }
}

#[wasm_bindgen]
pub fn validate_subscription_template(format: &str, input: &str) -> Result<(), JsError> {
    if input.len() > 65_536 {
        return Err(JsError::new("Template exceeds 64 KiB"));
    }
    let format = template_format(format)?;
    xboard_core::template::normalize_template(format, "json", input)
        .map(|_| ())
        .map_err(|e| JsError::new(&e))
}

#[wasm_bindgen]
pub fn normalize_subscription_template(
    format: &str,
    syntax: &str,
    input: &str,
) -> Result<String, JsError> {
    let format = template_format(format)?;
    let value = xboard_core::template::normalize_template(format, syntax, input)
        .map_err(|e| JsError::new(&e))?;
    serde_json::to_string(&value).map_err(|e| JsError::new(&e.to_string()))
}
