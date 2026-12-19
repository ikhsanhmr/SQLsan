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

/// Apakah teks ini tanggal nol, mis. "0000-00-00" atau "0000-00-00 00:00:00"?
///
/// MariaDB menerimanya, MySQL 8 menolaknya kecuali NO_ZERO_DATE dimatikan, jadi
/// nilai seperti ini perlu diberitahukan ke pengguna saat menyimpan dan saat
/// mem-dump.
pub fn is_zero_date(v: &str) -> bool {
    let v = v.trim();
    if !v.starts_with("0000-00-00") {
        return false;
    }
    match v[10..].chars().next() {
        None => true,
        Some(c) => c == ' ' || c == 'T',
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ColumnMeta {
    pub name: String,
    /// Label yang ditampilkan. Untuk kolom tabel ini tipe persis dari server;
    /// untuk hasil ekspresi (COUNT(*), SUM(...), literal) ini keluarga tipenya,
    /// karena server menjawab dengan tipe internal yang berbeda-beda untuk hasil
    /// yang sama (MySQL: BIGINT, MariaDB: INT).
    pub type_name: String,
    /// Tipe persis yang dikirim server, dipakai sebagai keterangan tambahan
    /// (tooltip) supaya informasinya tidak hilang.
    #[serde(default)]
    pub server_type: String,
    pub nullable: bool,
    pub table: String,
    pub org_table: String,
}

/// Satu peringatan dari server (SHOW WARNINGS), misalnya GROUP_CONCAT yang
/// dipotong di group_concat_max_len atau data yang dipotong pada mode non-strict.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServerWarning {
    pub level: String,
    pub code: u32,
    pub message: String,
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
    /// True bila backend benar-benar bisa memaginasi kueri ini (SELECT/WITH/TABLE
    /// tanpa LIMIT tingkat atas dan tanpa penguncian baris). Diisi dari tempat yang
    /// sama yang memutuskan menempelkan LIMIT/OFFSET; UI hanya membaca medan ini.
    #[serde(default)]
    pub pageable: bool,
    pub sql: String,
    /// Nama database yang dipakai saat query (untuk tabel tanpa kualifikasi).
    pub database: String,
    /// Peringatan server untuk pernyataan ini. Tanpa ini GROUP_CONCAT yang
    /// dipotong senyap di 1.024 byte pada MySQL tidak pernah terlihat pengguna.
    #[serde(default)]
    pub warnings: Vec<ServerWarning>,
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

#[cfg(test)]
mod serde_result {
    use super::*;

    /// Bentuk hasil kueri di kabel: nama medan persis seperti yang dibaca UI.
    /// Perubahan nama/penghapusan medan harus terlihat di sini.
    #[test]
    fn bentuk_json_hasil_kueri() {
        let json = serde_json::to_value(ResultSet::default()).unwrap();
        let mut keys: Vec<&str> = json
            .as_object()
            .expect("ResultSet adalah objek JSON")
            .keys()
            .map(|k| k.as_str())
            .collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            vec![
                "columns",
                "database",
                "elapsed_ms",
                "last_insert_id",
                "pageable",
                "rows",
                "rows_affected",
                "sql",
                "truncated",
                "warnings",
            ]
        );
    }

    #[test]
    fn pageable_ikut_terserialisasi_dan_kompatibel_dengan_payload_lama() {
        let rs = ResultSet {
            truncated: true,
            pageable: true,
            ..Default::default()
        };
        let json = serde_json::to_value(&rs).unwrap();
        assert_eq!(json.get("pageable"), Some(&serde_json::Value::Bool(true)));
        assert!(
            json.get("own_limit").is_none(),
            "medan lama own_limit tidak boleh muncul lagi"
        );
        let back: ResultSet = serde_json::from_value(json).unwrap();
        assert!(back.pageable);

        // payload lama tanpa pageable tetap terbaca dan berarti "tidak bisa dipaginasi"
        let mut old = serde_json::to_value(ResultSet::default()).unwrap();
        old.as_object_mut().unwrap().remove("pageable");
        let parsed: ResultSet = serde_json::from_value(old).unwrap();
        assert!(!parsed.pageable);
    }
}
