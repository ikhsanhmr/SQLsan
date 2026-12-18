//! EXPLAIN dan pengukuran waktu query.

use std::time::Instant;

use serde::{Deserialize, Serialize};

use crate::error::DbResult;
use crate::session::Session;
use crate::sqltext::trim_trailing_semicolon;
use crate::value::ResultSet;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ExplainResult {
    pub kind: String,
    pub body: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct QueryTiming {
    pub first_row_ms: u64,
    pub total_ms: u64,
    pub rows: u64,
}

/// Rencana eksekusi dalam JSON (didukung MySQL 8 dan MariaDB 10.x).
pub async fn explain(session: &Session, sql: &str) -> DbResult<ExplainResult> {
    // #38: EXPLAIN pun harus tunduk guard. Tanpa ini, "SELECT 1; DROP TABLE t"
    // dikirim ke server lewat pool admin tanpa read-only, tanpa konfirmasi.
    let body = trim_trailing_semicolon(sql);
    crate::guard::enforce_read_only(&session.cfg, body)?;
    crate::guard::enforce_confirmation(body, false)?;
    if !crate::guard::is_read_statement(body) {
        return Err(crate::error::DbError::Denied(
            "EXPLAIN only accepts read statements (SELECT/SHOW/...)".to_string(),
        ));
    }
    if crate::sqltext::split_statements(body).len() > 1 || body.contains(';') {
        return Err(crate::error::DbError::Denied(
            "EXPLAIN accepts a single statement only".to_string(),
        ));
    }
    let rs = session
        .fetch_admin(&format!("EXPLAIN FORMAT=JSON {}", body), 50)
        .await?;
    let text = rs
        .rows
        .iter()
        .map(|r| r.first().map(|c| c.to_display()).unwrap_or_default())
        .collect::<Vec<_>>()
        .join("\n");
    Ok(ExplainResult {
        kind: "json".into(),
        body: text,
    })
}

/// EXPLAIN ANALYZE: MySQL 8.0.18+ mengembalikan teks, MariaDB memakai
/// `ANALYZE FORMAT=JSON`.
pub async fn analyze(session: &Session, sql: &str, confirmed: bool) -> DbResult<ExplainResult> {
    let body = trim_trailing_semicolon(sql);
    // ANALYZE/EXPLAIN ANALYZE menjalankan pernyataannya, jadi guard yang sama
    // dengan jalur eksekusi wajib berlaku di sini.
    crate::guard::enforce_read_only(&session.cfg, body)?;
    crate::guard::enforce_confirmation(body, confirmed)?;
    if !crate::guard::is_read_statement(body) {
        return Err(crate::error::DbError::Denied(
            "ANALYZE/EXPLAIN ANALYZE can execute the statement (MariaDB runs it, MySQL runs it for supported statements), so only read statements (SELECT/SHOW/...) are allowed here. Run the statement in the editor with confirmation instead."
                .to_string(),
        ));
    }
    if session.is_mariadb() {
        let rs = session
            .fetch_admin(&format!("ANALYZE FORMAT=JSON {}", body), 50)
            .await?;
        Ok(ExplainResult {
            kind: "json".into(),
            body: rs
                .rows
                .iter()
                .map(|r| r.first().map(|c| c.to_display()).unwrap_or_default())
                .collect::<Vec<_>>()
                .join("\n"),
        })
    } else {
        let rs = session
            .fetch_admin(&format!("EXPLAIN ANALYZE {}", body), 500)
            .await?;
        Ok(ExplainResult {
            kind: "text".into(),
            body: rs
                .rows
                .iter()
                .map(|r| r.first().map(|c| c.to_display()).unwrap_or_default())
                .collect::<Vec<_>>()
                .join("\n"),
        })
    }
}

/// Jalankan query sambil mengukur waktu baris pertama dan total.
pub async fn profile(
    session: &Session,
    sql: &str,
    max_rows: u32,
    confirmed: bool,
) -> DbResult<(ResultSet, QueryTiming)> {
    // profile menjalankan SQL apa adanya; guard wajib sama seperti run biasa.
    crate::guard::enforce_read_only(&session.cfg, sql)?;
    crate::guard::enforce_confirmation(sql, confirmed)?;
    let start = Instant::now();
    let mut first: Option<u64> = None;
    let mut timing = QueryTiming::default();
    let rs = crate::query::run(
        session,
        sql,
        &crate::query::QueryOptions {
            key: String::new(),
            page: 1,
            page_size: 0,
            max_rows,
        },
        true,
    )
    .await?;
    if !rs.rows.is_empty() {
        first = Some(start.elapsed().as_millis() as u64);
    }
    timing.first_row_ms = first.unwrap_or(rs.elapsed_ms);
    timing.total_ms = start.elapsed().as_millis() as u64;
    timing.rows = rs.rows.len() as u64;
    Ok((rs, timing))
}
