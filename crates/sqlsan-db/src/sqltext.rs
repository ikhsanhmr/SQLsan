//! Utilitas teks SQL: pemisah statement, pembuangan komentar/literal,
//! dan pengutipan identifier/nilai.

#[derive(Clone, Copy, PartialEq)]
enum St {
    Normal,
    Single,
    Double,
    Backtick,
    Line,
    Block,
}

/// MySQL menganggap "--" sebagai komentar hanya bila diikuti spasi, TAB, newline,
/// atau akhir teks. Tanpa aturan ini, "SELECT 1--2; DROP TABLE t" diperiksa
/// sebagai satu pernyataan SELECT tetapi dieksekusi server sebagai dua.
fn mysql_line_comment(b: &[char], idx: usize) -> bool {
    match b.get(idx) {
        None => true,
        Some(c) => c.is_whitespace() || c.is_control(),
    }
}

/// Ganti isi literal string dan komentar dengan spasi, panjang tetap.
/// Identifier backtick dipertahankan karena bukan literal.
pub fn strip_literals(sql: &str) -> String {
    let b: Vec<char> = sql.chars().collect();
    let mut out = String::with_capacity(sql.len());
    let mut st = St::Normal;
    let mut i = 0usize;
    while i < b.len() {
        let c = b[i];
        match st {
            St::Normal => {
                if c == '\'' {
                    st = St::Single;
                    out.push('\'');
                } else if c == '"' {
                    st = St::Double;
                    out.push('"');
                } else if c == '`' {
                    st = St::Backtick;
                    out.push('`');
                } else if c == '#'
                    || (c == '-'
                        && i + 1 < b.len()
                        && b[i + 1] == '-'
                        && mysql_line_comment(&b, i + 2))
                {
                    st = St::Line;
                    out.push(' ');
                } else if c == '/'
                    && i + 1 < b.len()
                    && b[i + 1] == '*'
                    && i + 2 < b.len()
                    && b[i + 2] == '!'
                {
                    // Komentar eksekusi MySQL: isinya DIJALANKAN server, jadi jangan dibuang.
                    out.push(' ');
                    out.push(' ');
                    out.push(' ');
                    i += 2;
                    // lewati nomor versi opsional (mis. 50000)
                    while i + 1 < b.len() && b[i + 1].is_ascii_digit() {
                        i += 1;
                        out.push(' ');
                    }
                } else if c == '/' && i + 1 < b.len() && b[i + 1] == '*' {
                    st = St::Block;
                    out.push(' ');
                    out.push(' ');
                    i += 1;
                } else {
                    out.push(c);
                }
            }
            St::Single => {
                if c == '\\' && i + 1 < b.len() {
                    out.push(' ');
                    out.push(' ');
                    i += 1;
                } else if c == '\'' {
                    if i + 1 < b.len() && b[i + 1] == '\'' {
                        out.push(' ');
                        out.push(' ');
                        i += 1;
                    } else {
                        st = St::Normal;
                        out.push('\'');
                    }
                } else {
                    out.push(' ');
                }
            }
            St::Double => {
                if c == '\\' && i + 1 < b.len() {
                    out.push(' ');
                    out.push(' ');
                    i += 1;
                } else if c == '"' {
                    if i + 1 < b.len() && b[i + 1] == '"' {
                        out.push(' ');
                        out.push(' ');
                        i += 1;
                    } else {
                        st = St::Normal;
                        out.push('"');
                    }
                } else {
                    out.push(' ');
                }
            }
            St::Backtick => {
                if c == '`' {
                    if i + 1 < b.len() && b[i + 1] == '`' {
                        out.push('`');
                        out.push('`');
                        i += 1;
                    } else {
                        st = St::Normal;
                        out.push('`');
                    }
                } else {
                    out.push(c);
                }
            }
            St::Line => {
                if c == '\n' {
                    st = St::Normal;
                    out.push('\n');
                } else {
                    out.push(' ');
                }
            }
            St::Block => {
                if c == '*' && i + 1 < b.len() && b[i + 1] == '/' {
                    st = St::Normal;
                    out.push(' ');
                    out.push(' ');
                    i += 1;
                } else {
                    out.push(' ');
                }
            }
        }
        i += 1;
    }
    out
}

/// Pecah script menjadi statement, sadar string/komentar/delimiter.
pub fn split_statements(sql: &str) -> Vec<String> {
    let b: Vec<char> = sql.chars().collect();
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut st = St::Normal;
    let mut i = 0usize;
    while i < b.len() {
        let c = b[i];
        match st {
            St::Normal => {
                if c == '\'' {
                    st = St::Single;
                    cur.push(c);
                } else if c == '"' {
                    st = St::Double;
                    cur.push(c);
                } else if c == '`' {
                    st = St::Backtick;
                    cur.push(c);
                } else if c == '#' {
                    st = St::Line;
                } else if c == '-'
                    && i + 1 < b.len()
                    && b[i + 1] == '-'
                    && mysql_line_comment(&b, i + 2)
                {
                    // MySQL: "--" hanya komentar kalau diikuti spasi/kontrol.
                    st = St::Line;
                    cur.push(' ');
                    i += 1;
                } else if c == '/'
                    && i + 1 < b.len()
                    && b[i + 1] == '*'
                    && i + 2 < b.len()
                    && b[i + 2] == '!'
                {
                    // Komentar eksekusi MySQL: isinya dijalankan server, jadi ikut diperiksa.
                    let mut j = i + 3;
                    while j < b.len() && b[j].is_ascii_digit() {
                        j += 1;
                    }
                    while j < b.len() && !(b[j] == '*' && j + 1 < b.len() && b[j + 1] == '/') {
                        cur.push(b[j]);
                        j += 1;
                    }
                    cur.push(' ');
                    i = j + 1;
                } else if c == '/' && i + 1 < b.len() && b[i + 1] == '*' {
                    st = St::Block;
                    i += 1;
                } else if c == ';' {
                    let t = cur.trim();
                    if !t.is_empty() {
                        out.push(t.to_string());
                    }
                    cur.clear();
                } else {
                    cur.push(c);
                }
            }
            St::Single => {
                cur.push(c);
                if c == '\\' && i + 1 < b.len() {
                    cur.push(b[i + 1]);
                    i += 1;
                } else if c == '\'' {
                    if i + 1 < b.len() && b[i + 1] == '\'' {
                        cur.push('\'');
                        i += 1;
                    } else {
                        st = St::Normal;
                    }
                }
            }
            St::Double => {
                cur.push(c);
                if c == '\\' && i + 1 < b.len() {
                    cur.push(b[i + 1]);
                    i += 1;
                } else if c == '"' {
                    st = St::Normal;
                }
            }
            St::Backtick => {
                cur.push(c);
                if c == '`' {
                    st = St::Normal;
                }
            }
            St::Line => {
                if c == '\n' {
                    st = St::Normal;
                    cur.push('\n');
                }
            }
            St::Block => {
                if c == '*' && i + 1 < b.len() && b[i + 1] == '/' {
                    st = St::Normal;
                    i += 1;
                }
            }
        }
        i += 1;
    }
    let t = cur.trim();
    if !t.is_empty() {
        out.push(t.to_string());
    }
    out
}

/// Kata pertama statement dalam huruf besar, setelah komentar dibuang.
pub fn first_keyword(sql: &str) -> String {
    let s = strip_literals(sql);
    s.split_whitespace()
        .next()
        .unwrap_or("")
        .trim_matches(|c: char| !c.is_alphanumeric() && c != '_')
        .to_uppercase()
}

/// Hasil pemindaian teks SQL: versi tersamarkan (literal, identifier backtick,
/// dan komentar diganti spasi) plus posisi komentar di ujung teks.
pub struct Scan {
    /// Panjang sama dengan masukan; semua isi literal/identifier/komentar jadi spasi.
    pub masked: String,
    /// Indeks byte awal komentar baris yang berjalan sampai akhir teks.
    pub trailing_line_comment: Option<usize>,
    /// Teks berakhir di dalam komentar blok yang tidak ditutup.
    pub unterminated_block_comment: bool,
}

/// Pindai SQL sekali jalan. Satu-satunya tempat aturan "apa itu literal, apa itu
/// identifier, apa itu komentar" ditulis, supaya deteksi kata kunci dan
/// penempatan klausa tidak pernah berbeda pendapat.
pub fn scan(sql: &str) -> Scan {
    let chars: Vec<char> = sql.chars().collect();
    let mut byte_at: Vec<usize> = Vec::with_capacity(chars.len() + 1);
    let mut acc = 0usize;
    for c in &chars {
        byte_at.push(acc);
        acc += c.len_utf8();
    }
    byte_at.push(acc);

    let mut masked = String::with_capacity(sql.len());
    let mut i = 0usize;
    let mut st = 0u8; // 0 normal, 1 string ', 2 string ", 3 backtick, 4 komentar baris, 5 komentar blok
    let mut line_start: Option<usize> = None;
    while i < chars.len() {
        let c = chars[i];
        match st {
            0 => {
                if c == '\'' {
                    st = 1;
                    masked.push(' ');
                } else if c == '"' {
                    st = 2;
                    masked.push(' ');
                } else if c == '`' {
                    st = 3;
                    masked.push(' ');
                } else if c == '-'
                    && i + 1 < chars.len()
                    && chars[i + 1] == '-'
                    && (i + 2 >= chars.len() || chars[i + 2].is_whitespace())
                {
                    // MySQL: "--" baru komentar kalau diikuti spasi/akhir teks.
                    // "5--3" adalah pengurangan, bukan komentar.
                    st = 4;
                    line_start = Some(i);
                    masked.push_str("  ");
                    i += 1;
                } else if c == '#' {
                    st = 4;
                    line_start = Some(i);
                    masked.push(' ');
                } else if c == '/' && i + 1 < chars.len() && chars[i + 1] == '*' {
                    st = 5;
                    masked.push_str("  ");
                    i += 1;
                } else {
                    masked.push(c);
                }
            }
            1 => {
                if c == '\\' && i + 1 < chars.len() {
                    masked.push_str("  ");
                    i += 1;
                } else {
                    if c == '\'' {
                        st = 0;
                    }
                    masked.push(' ');
                }
            }
            2 => {
                if c == '"' {
                    st = 0;
                }
                masked.push(' ');
            }
            3 => {
                if c == '`' {
                    st = 0;
                }
                masked.push(' ');
            }
            4 => {
                if c == '\n' {
                    st = 0;
                    line_start = None;
                    masked.push('\n');
                } else {
                    masked.push(' ');
                }
            }
            _ => {
                if c == '*' && i + 1 < chars.len() && chars[i + 1] == '/' {
                    st = 0;
                    masked.push_str("  ");
                    i += 1;
                } else {
                    masked.push(' ');
                }
            }
        }
        i += 1;
    }
    Scan {
        masked,
        trailing_line_comment: if st == 4 {
            line_start.map(|ci| byte_at[ci])
        } else {
            None
        },
        unterminated_block_comment: st == 5,
    }
}

/// Klausa tidak bisa ditempatkan dengan benar (komentar blok tidak ditutup).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ClauseNotPlaced;

/// Tambahkan potongan klausa di ujung kode, BUKAN setelah komentar di ujung teks.
pub fn append_clause(sql: &str, clause: &str) -> Result<String, ClauseNotPlaced> {
    let scan = scan(sql);
    if scan.unterminated_block_comment {
        return Err(ClauseNotPlaced);
    }
    match scan.trailing_line_comment {
        Some(pos) => {
            let (head, comment) = sql.split_at(pos);
            Ok(format!("{}{} {}", head.trim_end(), clause, comment))
        }
        None => Ok(format!("{}{}", sql.trim_end(), clause)),
    }
}

pub fn has_top_level_keyword(sql: &str, kw: &str) -> bool {
    // S11: literal, identifier backtick, dan komentar disamarkan lebih dulu, jadi
    // `where` sebagai nama kolom atau teks "LIMIT" di dalam string tidak dianggap
    // klausa. Satu pemindai dipakai bersama append_clause.
    let s = scan(sql).masked.to_uppercase();
    let kw = kw.to_uppercase();
    let chars: Vec<char> = s.chars().collect();
    let mut depth = 0i32;
    let mut i = 0usize;
    while i < chars.len() {
        let c = chars[i];
        if c == '(' {
            depth += 1;
        } else if c == ')' {
            depth -= 1;
        } else if depth == 0 && (c.is_alphabetic() || c == '_') {
            let start = i;
            while i < chars.len() && (chars[i].is_alphanumeric() || chars[i] == '_') {
                i += 1;
            }
            let word: String = chars[start..i].iter().collect();
            if word == kw {
                return true;
            }
            continue;
        }
        i += 1;
    }
    false
}

pub fn trim_trailing_semicolon(sql: &str) -> &str {
    sql.trim().trim_end_matches(';').trim_end()
}

/// Kutip identifier MySQL: `nama` dengan backtick ganda.
pub fn quote_ident(name: &str) -> String {
    format!("`{}`", name.replace('`', "``"))
}

/// Identifier yang aman dipakai tanpa backtick (untuk validasi input builder).
/// Nama yang boleh dipakai TANPA tanda kutip (mis. nama variabel sistem MySQL).
/// Dipakai hanya di tempat identifier tidak bisa dikutip.
pub fn is_simple_ident(name: &str) -> bool {
    !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$')
        && !name.chars().next().unwrap().is_ascii_digit()
}

/// Nama yang boleh dipakai sebagai identifier KUTIPAN (query builder).
///
/// Yang menentukan keamanan adalah `quote_ident` (backtick digandakan), bukan
/// daftar karakter: identifier sah boleh mengandung tanda hubung, spasi, angka di
/// depan, atau huruf non-ASCII. Yang ditolak hanya nama kosong, nama yang
/// seluruhnya spasi, dan nama berisi karakter kendali (NUL, baris baru, tab).
pub fn is_quotable_ident(name: &str) -> bool {
    !name.trim().is_empty() && !name.chars().any(|c| c.is_control())
}

/// Kutip nilai string MySQL.
pub fn quote_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('\'');
    for c in s.chars() {
        match c {
            '\'' => out.push_str("''"),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\0' => out.push_str("\\0"),
            _ => out.push(c),
        }
    }
    out.push('\'');
    out
}

pub fn qualify(db: &str, table: &str) -> String {
    if db.is_empty() {
        quote_ident(table)
    } else {
        format!("{}.{}", quote_ident(db), quote_ident(table))
    }
}

/// Bentuk ternormalisasi untuk pencocokan kata kunci: komentar eksekusi
/// (`/*! ... */`) dibuka, komentar biasa dibuang, semua deret spasi/tab/newline
/// menjadi satu spasi, lalu dihuruf-besarkan.
///
/// Dipakai guard supaya "INTO\nOUTFILE", "INTO  OUTFILE", "INTO\tOUTFILE", dan
/// "INTO/**/OUTFILE" tidak lolos hanya karena beda spasi.
/// Apakah ada komentar eksekusi MySQL (`/*!`) DI LUAR literal string?
pub fn has_executable_comment(sql: &str) -> bool {
    let b: Vec<char> = sql.chars().collect();
    let mut i = 0usize;
    let mut st = St::Normal;
    while i < b.len() {
        let c = b[i];
        match st {
            St::Normal => {
                if c == '\'' {
                    st = St::Single;
                } else if c == '"' {
                    st = St::Double;
                } else if c == '`' {
                    st = St::Backtick;
                } else if c == '/' && i + 2 < b.len() && b[i + 1] == '*' && b[i + 2] == '!' {
                    return true;
                }
            }
            St::Single => {
                if c == '\\' && i + 1 < b.len() {
                    i += 1;
                } else if c == '\'' {
                    st = St::Normal;
                }
            }
            St::Double => {
                if c == '\\' && i + 1 < b.len() {
                    i += 1;
                } else if c == '"' {
                    st = St::Normal;
                }
            }
            St::Backtick if c == '`' => {
                st = St::Normal;
            }
            _ => {}
        }
        i += 1;
    }
    false
}

pub fn normalize_for_match(sql: &str) -> String {
    normalize_impl(sql, true)
}

/// Sama seperti `normalize_for_match`, tetapi ISI LITERAL STRING DIBUANG.
/// Dipakai untuk mencocokkan frasa berbahaya tanpa positif palsu pada
/// "WHERE aksi = 'FOR UPDATE'".
pub fn normalize_stripping_literals(sql: &str) -> String {
    normalize_impl(sql, false)
}

#[allow(clippy::collapsible_match)]
fn normalize_impl(sql: &str, keep_literals: bool) -> String {
    let b: Vec<char> = sql.chars().collect();
    let mut out = String::with_capacity(sql.len());
    let mut i = 0usize;
    let mut st = St::Normal;
    while i < b.len() {
        let c = b[i];
        match st {
            St::Normal => {
                if c == '\'' {
                    st = St::Single;
                    out.push(c);
                } else if c == '"' {
                    st = St::Double;
                    out.push(c);
                } else if c == '`' {
                    st = St::Backtick;
                    out.push(c);
                } else if c == '#'
                    || (c == '-'
                        && i + 1 < b.len()
                        && b[i + 1] == '-'
                        && mysql_line_comment(&b, i + 2))
                {
                    while i < b.len() && b[i] != '\n' {
                        i += 1;
                    }
                    out.push(' ');
                } else if c == '/'
                    && i + 1 < b.len()
                    && b[i + 1] == '*'
                    && i + 2 < b.len()
                    && b[i + 2] == '!'
                {
                    i += 3;
                    while i < b.len() && b[i].is_ascii_digit() {
                        i += 1;
                    }
                    while i < b.len() && !(b[i] == '*' && i + 1 < b.len() && b[i + 1] == '/') {
                        out.push(b[i]);
                        i += 1;
                    }
                    i += 1;
                    out.push(' ');
                } else if c == '/' && i + 1 < b.len() && b[i + 1] == '*' {
                    i += 2;
                    while i < b.len() && !(b[i] == '*' && i + 1 < b.len() && b[i + 1] == '/') {
                        i += 1;
                    }
                    i += 1;
                    out.push(' ');
                } else if c.is_whitespace() {
                    out.push(' ');
                } else {
                    out.push(c);
                }
            }
            St::Single => {
                out.push(if keep_literals { c } else { ' ' });
                if c == '\\' && i + 1 < b.len() {
                    out.push(b[i + 1]);
                    i += 1;
                } else if c == '\'' {
                    st = St::Normal;
                }
            }
            St::Double => {
                out.push(if keep_literals { c } else { ' ' });
                if c == '\\' && i + 1 < b.len() {
                    out.push(b[i + 1]);
                    i += 1;
                } else if c == '"' {
                    st = St::Normal;
                }
            }
            St::Backtick => {
                out.push(if keep_literals { c } else { ' ' });
                if c == '`' {
                    st = St::Normal;
                }
                // (clippy menyarankan menggabungkan; sengaja dipisah agar terbaca)
            }
            #[allow(clippy::collapsible_match)]
            _ => {}
        }
        i += 1;
    }
    let mut collapsed = String::with_capacity(out.len());
    let mut prev_space = false;
    for ch in out.chars() {
        if ch == ' ' {
            if !prev_space {
                collapsed.push(' ');
            }
            prev_space = true;
        } else {
            collapsed.push(ch);
            prev_space = false;
        }
    }
    collapsed.trim().to_uppercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_ignores_semicolon_in_string() {
        let s = "INSERT INTO t VALUES ('a;b'); SELECT 1;";
        let parts = split_statements(s);
        assert_eq!(parts.len(), 2);
        assert!(parts[0].contains("a;b"));
    }

    #[test]
    fn split_ignores_semicolon_in_comment() {
        let s = "-- a; b\nSELECT 1;\n/* x; y */ SELECT 2;";
        let parts = split_statements(s);
        assert_eq!(parts.len(), 2);
    }

    #[test]
    fn strip_keeps_backtick_ident() {
        let s = "SELECT `weird;name` FROM t WHERE a = 'x;y'";
        let st = strip_literals(s);
        assert!(st.contains("`weird;name`"));
        assert!(!st.contains("x;y"));
    }

    #[test]
    fn top_level_keyword_skips_subquery() {
        let s = "DELETE FROM t WHERE id IN (SELECT id FROM u)";
        assert!(has_top_level_keyword(s, "WHERE"));
        let s2 = "DELETE FROM t";
        assert!(!has_top_level_keyword(s2, "WHERE"));
    }

    #[test]
    fn quote_helpers() {
        assert_eq!(quote_ident("a`b"), "`a``b`");
        assert_eq!(quote_string("it's"), "'it''s'");
        // tanpa tanda kutip: ketat, karena dipakai di posisi yang tidak bisa dikutip
        assert!(is_simple_ident("kolom_1"));
        assert!(!is_simple_ident("1kolom"));
        assert!(!is_simple_ident("a b"));
        // dengan tanda kutip: identifier sah yang dulu ditolak sekarang diterima
        assert!(is_quotable_ident("kolom_1"));
        assert!(is_quotable_ident("1kolom"));
        assert!(is_quotable_ident("a b"));
        assert!(is_quotable_ident("data-lama"));
        assert!(is_quotable_ident("pelanggan_日本"));
        assert!(!is_quotable_ident(""));
        assert!(!is_quotable_ident("   "));
        assert!(!is_quotable_ident("a\nb"));
        assert!(!is_quotable_ident("a\u{0}b"));
    }
}

#[cfg(test)]
mod clause_placement {
    use super::*;

    #[test]
    fn klausa_mendarat_sebelum_komentar_di_ujung() {
        assert_eq!(
            append_clause("SELECT 1 -- x", " LIMIT 5").unwrap(),
            "SELECT 1 LIMIT 5 -- x"
        );
        assert_eq!(
            append_clause("SELECT 1 # x", " LIMIT 5").unwrap(),
            "SELECT 1 LIMIT 5 # x"
        );
        assert_eq!(
            append_clause("SELECT 1 /* x */", " LIMIT 5").unwrap(),
            "SELECT 1 /* x */ LIMIT 5"
        );
        assert_eq!(
            append_clause("SELECT 1", " LIMIT 5").unwrap(),
            "SELECT 1 LIMIT 5"
        );
        // komentar blok tidak ditutup: klausa tidak bisa ditempatkan
        assert!(append_clause("SELECT 1 /* x", " LIMIT 5").is_err());
    }

    #[test]
    fn dua_min_tanpa_spasi_bukan_komentar() {
        // "5--3" adalah 5 - (-3); LIMIT tetap harus mendarat di ujung teks
        assert_eq!(
            append_clause("SELECT 5--3", " LIMIT 5").unwrap(),
            "SELECT 5--3 LIMIT 5"
        );
        assert_eq!(
            append_clause("SELECT 5 -- 3", " LIMIT 5").unwrap(),
            "SELECT 5 LIMIT 5 -- 3"
        );
    }

    #[test]
    fn limit_di_literal_atau_backtick_bukan_klausa() {
        assert!(!has_top_level_keyword("SELECT 'LIMIT' AS x", "LIMIT"));
        assert!(!has_top_level_keyword(
            "SELECT id AS `LIMIT` FROM t",
            "LIMIT"
        ));
        assert!(!has_top_level_keyword(
            "SELECT id FROM t /* LIMIT 5 */",
            "LIMIT"
        ));
        assert!(!has_top_level_keyword(
            "SELECT (SELECT 1 LIMIT 1) AS x",
            "LIMIT"
        ));
        assert!(has_top_level_keyword("SELECT id FROM t LIMIT 5", "LIMIT"));
        assert!(has_top_level_keyword("select id from t limit 5", "LIMIT"));
    }

    #[test]
    fn backtick_di_dalam_literal_tidak_mengacaukan_pemindaian() {
        // P2-3: literal berisi backtick dulu membuat LIMIT setelahnya tak terdeteksi
        assert!(has_top_level_keyword(
            "SELECT '`' AS x FROM t LIMIT 5",
            "LIMIT"
        ));
        assert!(!has_top_level_keyword(
            "SELECT '`' AS x FROM t WHERE a = 1",
            "LIMIT"
        ));
        // escape backslash di dalam literal
        assert!(!has_top_level_keyword(
            "SELECT 'a\\' LIMIT 5' AS x",
            "LIMIT"
        ));
        assert!(has_top_level_keyword(
            "SELECT 'a\\' LIMIT 5' AS x LIMIT 3",
            "LIMIT"
        ));
    }
}
