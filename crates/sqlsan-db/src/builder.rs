//! Query builder visual: susun SQL dari pilihan kolom, filter, urutan.

use serde::{Deserialize, Serialize};

use crate::error::{DbError, DbResult};
use crate::sqltext::{is_quotable_ident, qualify, quote_ident, quote_string};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FilterOp {
    Eq,
    Ne,
    Gt,
    Gte,
    Lt,
    Lte,
    Like,
    NotLike,
    In,
    NotIn,
    IsNull,
    IsNotNull,
    Between,
}

impl FilterOp {
    pub fn sql(&self) -> &'static str {
        match self {
            FilterOp::Eq => "=",
            FilterOp::Ne => "<>",
            FilterOp::Gt => ">",
            FilterOp::Gte => ">=",
            FilterOp::Lt => "<",
            FilterOp::Lte => "<=",
            FilterOp::Like => "LIKE",
            FilterOp::NotLike => "NOT LIKE",
            FilterOp::In => "IN",
            FilterOp::NotIn => "NOT IN",
            FilterOp::IsNull => "IS NULL",
            FilterOp::IsNotNull => "IS NOT NULL",
            FilterOp::Between => "BETWEEN",
        }
    }

    pub fn needs_value(&self) -> bool {
        !matches!(self, FilterOp::IsNull | FilterOp::IsNotNull)
    }

    pub fn label(&self) -> &'static str {
        match self {
            FilterOp::Eq => "equals",
            FilterOp::Ne => "not equal",
            FilterOp::Gt => "greater than",
            FilterOp::Gte => "greater or equal",
            FilterOp::Lt => "less than",
            FilterOp::Lte => "less or equal",
            FilterOp::Like => "contains (LIKE)",
            FilterOp::NotLike => "does not contain",
            FilterOp::In => "one of",
            FilterOp::NotIn => "not one of",
            FilterOp::IsNull => "empty (NULL)",
            FilterOp::IsNotNull => "not empty",
            FilterOp::Between => "di antara",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Filter {
    pub column: String,
    pub op: FilterOp,
    pub value: String,
    #[serde(default)]
    pub value2: String,
    /// True: nilai dimasukkan apa adanya (angka, NOW(), dsb).
    #[serde(default)]
    pub raw: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct OrderTerm {
    pub column: String,
    pub descending: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JoinKind {
    Inner,
    Left,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct JoinSpec {
    pub table: String,
    pub left_column: String,
    pub right_column: String,
    pub kind: JoinKind,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct QuerySpec {
    pub database: String,
    pub table: String,
    pub columns: Vec<String>,
    #[serde(default)]
    pub distinct: bool,
    #[serde(default)]
    pub filters: Vec<Filter>,
    #[serde(default)]
    pub joins: Vec<JoinSpec>,
    #[serde(default)]
    pub order: Vec<OrderTerm>,
    pub limit: Option<u32>,
    pub offset: Option<u32>,
}

fn check_ident(name: &str, what: &str) -> DbResult<()> {
    if !is_quotable_ident(name) {
        return Err(DbError::Msg(format!(
            "{} is not valid: it is empty or contains control characters",
            what
        )));
    }
    Ok(())
}

fn literal_value(f: &Filter) -> String {
    if f.raw {
        f.value.clone()
    } else {
        quote_string(&f.value)
    }
}

pub fn build(spec: &QuerySpec) -> DbResult<String> {
    check_ident(&spec.table, "Table name")?;
    let cols = if spec.columns.is_empty() {
        "*".to_string()
    } else {
        for c in &spec.columns {
            check_ident(c, "Column name")?;
        }
        spec.columns
            .iter()
            .map(|c| quote_ident(c))
            .collect::<Vec<_>>()
            .join(", ")
    };
    let mut sql = format!(
        "SELECT {}{} FROM {}",
        if spec.distinct { "DISTINCT " } else { "" },
        cols,
        qualify(&spec.database, &spec.table)
    );
    for j in &spec.joins {
        check_ident(&j.table, "Join table name")?;
        check_ident(&j.left_column, "Left column")?;
        check_ident(&j.right_column, "Right column")?;
        sql.push_str(&format!(
            " {} JOIN {} ON {}.{} = {}.{}",
            match j.kind {
                JoinKind::Inner => "INNER",
                JoinKind::Left => "LEFT",
            },
            qualify(&spec.database, &j.table),
            quote_ident(&spec.table),
            quote_ident(&j.left_column),
            quote_ident(&j.table),
            quote_ident(&j.right_column)
        ));
    }
    if !spec.filters.is_empty() {
        let mut parts = Vec::new();
        for f in &spec.filters {
            check_ident(&f.column, "Filter column name")?;
            let col = quote_ident(&f.column);
            let part = match f.op {
                FilterOp::IsNull | FilterOp::IsNotNull => format!("{} {}", col, f.op.sql()),
                FilterOp::Between => {
                    if f.value2.trim().is_empty() {
                        return Err(DbError::Msg(format!(
                            "BETWEEN on {} needs two values",
                            f.column
                        )));
                    }
                    let v2 = if f.raw {
                        f.value2.clone()
                    } else {
                        quote_string(&f.value2)
                    };
                    format!("{} BETWEEN {} AND {}", col, literal_value(f), v2)
                }
                FilterOp::In | FilterOp::NotIn => {
                    let items: Vec<String> = f
                        .value
                        .split(',')
                        .map(|s| s.trim())
                        .filter(|s| !s.is_empty())
                        .map(|s| {
                            if f.raw {
                                s.to_string()
                            } else {
                                quote_string(s)
                            }
                        })
                        .collect();
                    if items.is_empty() {
                        return Err(DbError::Msg(format!(
                            "{} needs at least one value",
                            f.op.label()
                        )));
                    }
                    format!("{} {} ({})", col, f.op.sql(), items.join(", "))
                }
                _ => {
                    if f.value.trim().is_empty() {
                        return Err(DbError::Msg(format!("Filter on {} has no value", f.column)));
                    }
                    format!("{} {} {}", col, f.op.sql(), literal_value(f))
                }
            };
            parts.push(part);
        }
        sql.push_str(&format!(" WHERE {}", parts.join(" AND ")));
    }
    if !spec.order.is_empty() {
        let mut parts = Vec::new();
        for o in &spec.order {
            check_ident(&o.column, "Order column name")?;
            parts.push(format!(
                "{} {}",
                quote_ident(&o.column),
                if o.descending { "DESC" } else { "ASC" }
            ));
        }
        sql.push_str(&format!(" ORDER BY {}", parts.join(", ")));
    }
    if let Some(l) = spec.limit {
        sql.push_str(&format!(" LIMIT {}", l));
    }
    if let Some(o) = spec.offset {
        sql.push_str(&format!(" OFFSET {}", o));
    }
    sql.push(';');
    Ok(sql)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec() -> QuerySpec {
        QuerySpec {
            database: "toko".into(),
            table: "barang".into(),
            columns: vec!["id".into(), "nama".into()],
            distinct: false,
            filters: Vec::new(),
            joins: Vec::new(),
            order: Vec::new(),
            limit: Some(10),
            offset: None,
        }
    }

    #[test]
    fn basic_select() {
        let sql = build(&spec()).unwrap();
        assert_eq!(sql, "SELECT `id`, `nama` FROM `toko`.`barang` LIMIT 10;");
    }

    #[test]
    fn filters_and_order() {
        let mut s = spec();
        s.filters.push(Filter {
            column: "nama".into(),
            op: FilterOp::Like,
            value: "meja%".into(),
            value2: String::new(),
            raw: false,
        });
        s.filters.push(Filter {
            column: "harga".into(),
            op: FilterOp::Gte,
            value: "1000".into(),
            value2: String::new(),
            raw: true,
        });
        s.order.push(OrderTerm {
            column: "harga".into(),
            descending: true,
        });
        let sql = build(&s).unwrap();
        assert!(sql.contains("WHERE `nama` LIKE 'meja%' AND `harga` >= 1000"));
        assert!(sql.contains("ORDER BY `harga` DESC"));
    }

    #[test]
    fn in_and_between() {
        let mut s = spec();
        s.filters.push(Filter {
            column: "id".into(),
            op: FilterOp::In,
            value: "1, 2,3".into(),
            value2: String::new(),
            raw: true,
        });
        s.filters.push(Filter {
            column: "harga".into(),
            op: FilterOp::Between,
            value: "10".into(),
            value2: "20".into(),
            raw: true,
        });
        let sql = build(&s).unwrap();
        assert!(sql.contains("`id` IN (1, 2, 3)"));
        assert!(sql.contains("`harga` BETWEEN 10 AND 20"));
    }

    #[test]
    fn identifier_berbahaya_tetap_di_dalam_kutip() {
        // Nama seperti ini identifier sah, jadi diterima. Keamanannya dari
        // quote_ident: backtick digandakan sehingga tidak bisa keluar dari kutipan.
        let mut s = spec();
        s.columns = vec!["id; DROP TABLE x".into()];
        let sql = build(&s).unwrap();
        assert!(sql.contains("SELECT `id; DROP TABLE x` FROM"), "sql: {sql}");
        // titik koma di dalam identifier tetap di dalam backtick; pernyataan hanya
        // berakhir dengan satu titik koma di ujung
        assert!(sql.trim_end().ends_with("LIMIT 10;"), "sql: {sql}");
        assert!(!sql.contains("DROP TABLE x` FROM `toko`;"), "sql: {sql}");

        let mut s2 = spec();
        s2.table = "barang` --".into();
        let sql2 = build(&s2).unwrap();
        assert!(sql2.contains("`barang`` --`"), "sql: {sql2}");
        // tidak ada komentar SQL yang terbentuk di luar kutipan
        assert!(
            !sql2.replace("`barang`` --`", "").contains("--"),
            "sql: {sql2}"
        );

        // nama kosong dan berisi karakter kendali tetap ditolak
        let mut s3 = spec();
        s3.table = "  ".into();
        assert!(build(&s3).is_err());
        let mut s4 = spec();
        s4.table = "a\nb".into();
        assert!(build(&s4).is_err());
    }

    #[test]
    fn value_is_quoted_so_injection_is_text() {
        let mut s = spec();
        s.filters.push(Filter {
            column: "nama".into(),
            op: FilterOp::Eq,
            value: "x' OR '1'='1".into(),
            value2: String::new(),
            raw: false,
        });
        let sql = build(&s).unwrap();
        assert!(sql.contains("`nama` = 'x'' OR ''1''=''1'"));
    }

    #[test]
    fn join_and_distinct() {
        let mut s = spec();
        s.distinct = true;
        s.joins.push(JoinSpec {
            table: "kategori".into(),
            left_column: "kategori_id".into(),
            right_column: "id".into(),
            kind: JoinKind::Left,
        });
        let sql = build(&s).unwrap();
        assert!(sql.starts_with("SELECT DISTINCT"));
        assert!(
            sql.contains("LEFT JOIN `toko`.`kategori` ON `barang`.`kategori_id` = `kategori`.`id`")
        );
    }

    #[test]
    fn banyak_filter_banyak_order_dan_offset() {
        // Isian dialog builder mengirim banyak filter, banyak kolom order, dan
        // OFFSET sekaligus; susunan SQL-nya diuji di sini supaya UI hanya perlu
        // membuktikan spec-nya benar.
        let mut s = spec();
        s.filters.push(Filter {
            column: "nama".into(),
            op: FilterOp::Like,
            value: "an".into(),
            value2: String::new(),
            raw: false,
        });
        s.filters.push(Filter {
            column: "harga".into(),
            op: FilterOp::Gte,
            value: "1000".into(),
            value2: String::new(),
            raw: true,
        });
        s.order.push(OrderTerm {
            column: "harga".into(),
            descending: true,
        });
        s.order.push(OrderTerm {
            column: "nama".into(),
            descending: false,
        });
        s.limit = Some(50);
        s.offset = Some(100);
        let sql = build(&s).unwrap();
        assert!(
            sql.contains("WHERE `nama` LIKE 'an' AND `harga` >= 1000"),
            "sql: {sql}"
        );
        assert!(
            sql.contains("ORDER BY `harga` DESC, `nama` ASC"),
            "sql: {sql}"
        );
        assert!(sql.ends_with("LIMIT 50 OFFSET 100;"), "sql: {sql}");
    }
}
