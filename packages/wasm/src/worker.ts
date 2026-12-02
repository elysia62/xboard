import {
  initSync,
  generate_subscription,
  prepare_traffic_report,
  hash_password,
  hash_initial_password,
  verify_password,
  verify_hmac,
  ss2022_user_key,
  validate_subscription_template,
  normalize_subscription_template,
  normalize_ech_config,
  generate_ech_keypair,
  validate_ech_keypair,
  validate_vless_encryption,
  validate_vless_keypair,
  vless_mlkem_public_key,
} from "../generated/xboard_wasm.js";
import module from "../generated/xboard_wasm_bg.wasm";
// Instantiate the precompiled module once per isolate; no fetch or dynamic compilation.
initSync({ module });
export {
  generate_subscription,
  prepare_traffic_report,
  hash_password,
  hash_initial_password,
  verify_password,
  verify_hmac,
  ss2022_user_key,
  validate_subscription_template,
  normalize_subscription_template,
  normalize_ech_config,
  generate_ech_keypair,
  validate_ech_keypair,
  validate_vless_encryption,
  validate_vless_keypair,
  vless_mlkem_public_key,
};
