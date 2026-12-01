pub mod advanced_tls;
#[cfg(feature = "server")]
pub mod crypto;
pub mod model;
pub mod protocol;
pub mod proxy_protocols;
pub mod sip003;
pub mod sip008;
pub mod subscription;
pub mod template;
mod template_input;
pub mod traffic;
pub mod xhttp;

pub type CoreResult<T> = Result<T, String>;
