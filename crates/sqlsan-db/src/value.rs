use serde::{Deserialize, Serialize};

use crate::sqltext::{quote_ident, quote_string};

/// Satu sel hasil query. BLOB dikirim sebagai hex supaya aman di JSON.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", content = "v", rename_all = "snake_case")]
pub enum Cell {
    Null,
    Int(i64),
    UInt(u64),
    Float(f64),
    Text(String),
    Blob(String),
    Unsupported(String),
}

impl Cell {
    pub fn is_null(&self) -> bool {
        matches!(self, Cell::Null)
    }

    pub fn as_text(&self) -> Option<String> {
        match self {
            Cell::Null => None,
            Cell::Int(v) => Some(v.to_string()),
            Cell::UInt(v) => Some(v.to_string()),
            Cell::Float(v) => Some(format_float(*v)),
            Cell::Text(s) => Some(s.clone()),
            Cell::Blob(h) => Some(h.clone()),
            Cell::Unsupported(s) => Some(s.clone()),
        }
    }

    /// Representasi untuk pratinjau SQL (literal siap tempel).
    pub fn to_sql_literal(&self) -> String {
        match self {
            Cell::Null => "NULL".to_string(),
            Cell::Int(v) => v.to_string(),
            Cell::UInt(v) => v.to_string(),
            Cell::Float(v) => format_float(*v),
            Cell::Text(s) => quote_string(s),
            Cell::Blob(h) => format!("X'{}'", h),
            Cell::Unsupported(s) => quote_string(s),
        }
    }

    /// Representasi untuk CSV/teks.
    pub fn to_display(&self) -> String {
        match self {
            Cell::Null => String::new(),
            Cell::Blob(h) => h.clone(),
            other => other.as_text().unwrap_or_default(),
        }
    }
}

pub fn format_float(v: f64) -> String {
    if v.is_finite() && v == v.trunc() && v.abs() < 1e15 {
        format!("{:.1}", v)
    } else {
        let s = format!("{}", v);
        s
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ColumnMeta {
    pub name: String,
    pub type_name: String,
    pub nullable: bool,
    pub table: String,
    pub org_table: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ResultSet {
    pub columns: Vec<ColumnMeta>,
    pub rows: Vec<Vec<Cell>>,
    /// Baris terpengaruh untuk INSERT/UPDATE/DELETE.
    pub rows_affected: u64,
    pub last_insert_id: u64,
    pub elapsed_ms: u64,
    /// True bila hasil dipotong karena melewati batas baris.
    pub truncated: bool,
    /// True bila SQL pengguna sendiri sudah membatasi baris (LIMIT di tingkat atas),
    /// sehingga paging tidak bisa dipakai untuk mengambil sisa hasil.
    #[serde(default)]
    pub own_limit: bool,
    pub sql: String,
    /// Nama database yang dipakai saat query (untuk tabel tanpa kualifikasi).
    pub database: String,
}

impl ResultSet {
    pub fn column_names(&self) -> Vec<String> {
        self.columns.iter().map(|c| c.name.clone()).collect()
    }

    pub fn header_line(&self) -> String {
        self.columns
            .iter()
            .map(|c| quote_ident(&c.name))
            .collect::<Vec<_>>()
            .join(", ")
    }
}
