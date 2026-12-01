pub mod advanced_tls;
pub mod basic_proxies;
pub mod crypto;
pub mod hysteria2;
pub mod model;
pub mod multiplex;
pub mod protocol;
pub mod sip003;
pub mod sip008;
pub mod subscription;
pub mod template;
mod template_input;
pub mod traffic;
pub mod xhttp;

pub type CoreResult<T> = Result<T, String>;
