//! SQLsan — lapisan database.
//!
//! Semua logika MySQL/MariaDB ada di crate ini supaya bisa diuji tanpa UI.
//! Crate UI (Tauri) hanya memanggil fungsi di sini.

pub mod admin;
pub mod builder;
pub mod cfg_parity;
pub mod config;
pub mod ddl;
pub mod dump;
pub mod edit;
pub mod error;
pub mod explain;
pub mod export;
pub mod guard;
pub mod introspect;
pub mod output;
pub mod query;
pub mod schedule;
pub mod session;
pub mod sqltext;
pub mod store;
pub mod sync;
pub mod tunnel;
pub mod value;
pub mod version;

pub use config::{ConnectionConfig, SslMode};
pub use error::{DbError, DbResult};
pub use session::Session;
pub use value::{Cell, ColumnMeta, ResultSet};
