//! Siapa yang boleh membaca berkas sandi (Windows).
//!
//! Memakai API Windows, bukan teks `icacls`: icacls mencetak nama grup yang
//! dilokalkan ("Semua Orang"), jadi berkas yang terbuka untuk semua pengguna
//! tidak akan pernah terdeteksi. Security descriptor dibaca lalu diubah menjadi
//! SDDL, dan SDDL memakai SID, bukan nama.
//!
//! Tiga keadaan, dan ketiganya dibedakan dengan sengaja:
//! - ada principal luas -> peringatan yang menyebut principal-nya,
//! - hanya pemilik, SYSTEM, dan Administrators -> tanpa peringatan,
//! - pemeriksaan gagal -> peringatan bahwa izinnya tidak bisa dipastikan.
//! Keadaan aman tidak pernah disimpulkan dari pemeriksaan yang gagal.

/// SID yang membuat berkas sandi tidak layak, dalam bentuk alias SDDL.
const BROAD: [(&str, &str); 6] = [
    ("WD", "Everyone"),
    ("S-1-1-0", "Everyone"),
    ("BU", "Users"),
    ("S-1-5-32-545", "Users"),
    ("AU", "Authenticated Users"),
    ("S-1-5-11", "Authenticated Users"),
];

/// Principal luas yang punya izin (allow) pada SDDL ini.
pub fn broad_principals(sddl: &str) -> Vec<&'static str> {
    let mut out: Vec<&'static str> = Vec::new();
    // DACL kosong berarti semua orang punya akses penuh.
    if sddl.contains("NO_ACCESS_CONTROL") {
        out.push("Everyone");
        return out;
    }
    for ace in sddl.split('(').skip(1) {
        let body = ace.split(')').next().unwrap_or("");
        let parts: Vec<&str> = body.split(';').collect();
        if parts.len() < 6 {
            continue;
        }
        // hanya ACE yang mengizinkan; ACE deny tidak membuka akses
        if !parts[0].starts_with('A') {
            continue;
        }
        let sid = parts[parts.len() - 1];
        if let Some((_, name)) = BROAD.iter().find(|(alias, _)| *alias == sid) {
            if !out.contains(name) {
                out.push(name);
            }
        }
    }
    out
}

#[cfg(windows)]
pub fn check(path: &str) -> Result<Vec<&'static str>, String> {
    use std::os::windows::ffi::OsStrExt;

    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{LocalFree, ERROR_SUCCESS};
    use windows::Win32::Security::Authorization::{
        ConvertSecurityDescriptorToStringSecurityDescriptorW, GetNamedSecurityInfoW, SE_FILE_OBJECT,
    };
    use windows::Win32::Security::{ACL, DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR};

    let wide: Vec<u16> = std::ffi::OsStr::new(path)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut dacl: *mut ACL = std::ptr::null_mut();
    let mut sd = PSECURITY_DESCRIPTOR(std::ptr::null_mut());
    let rc = unsafe {
        GetNamedSecurityInfoW(
            PCWSTR(wide.as_ptr()),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            None,
            None,
            Some(&mut dacl),
            None,
            &mut sd,
        )
    };
    if rc != ERROR_SUCCESS {
        return Err(format!("GetNamedSecurityInfoW failed with code {}", rc.0));
    }
    let mut sddl = windows::core::PWSTR::null();
    let conv = unsafe {
        ConvertSecurityDescriptorToStringSecurityDescriptorW(
            sd,
            1,
            DACL_SECURITY_INFORMATION,
            &mut sddl,
            None,
        )
    };
    let text = if conv.is_ok() {
        unsafe { sddl.to_string().unwrap_or_default() }
    } else {
        String::new()
    };
    unsafe {
        let _ = LocalFree(Some(windows::Win32::Foundation::HLOCAL(sd.0)));
        if !sddl.is_null() {
            let _ = LocalFree(Some(windows::Win32::Foundation::HLOCAL(
                sddl.0 as *mut core::ffi::c_void,
            )));
        }
    }
    if text.is_empty() {
        return Err("the security descriptor could not be read as SDDL".to_string());
    }
    Ok(broad_principals(&text))
}

#[cfg(not(windows))]
pub fn check(_path: &str) -> Result<Vec<&'static str>, String> {
    Ok(Vec::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dacl_tertutup_tanpa_peringatan() {
        // hanya pemilik (SID panjang), SYSTEM, dan Administrators
        let sddl = "D:PAI(A;;FA;;;SY)(A;;FA;;;BA)(A;;FR;;;S-1-5-21-1-2-3-1001)";
        assert!(broad_principals(sddl).is_empty(), "{:?}", broad_principals(sddl));
    }

    #[test]
    fn everyone_terdeteksi_lewat_alias_dan_sid() {
        assert_eq!(broad_principals("D:AI(A;;FA;;;WD)"), vec!["Everyone"]);
        assert_eq!(broad_principals("D:AI(A;;FA;;;S-1-1-0)"), vec!["Everyone"]);
    }

    #[test]
    fn users_dan_authenticated_users_terdeteksi() {
        assert_eq!(
            broad_principals("D:AI(A;;0x1200a9;;;BU)(A;;FR;;;AU)"),
            vec!["Users", "Authenticated Users"]
        );
        assert_eq!(
            broad_principals("D:AI(A;;FR;;;S-1-5-32-545)(A;;FR;;;S-1-5-11)"),
            vec!["Users", "Authenticated Users"]
        );
    }

    #[test]
    fn ace_deny_tidak_dihitung_sebagai_buka_akses() {
        // D = deny untuk Everyone; izin hanya untuk pemilik
        let sddl = "D:AI(D;;FR;;;WD)(A;;FA;;;S-1-5-21-9-9-9-1001)";
        assert!(broad_principals(sddl).is_empty());
    }

    #[test]
    fn dacl_kosong_berarti_semua_orang() {
        assert_eq!(broad_principals("D:NO_ACCESS_CONTROL"), vec!["Everyone"]);
    }

    #[test]
    fn principal_ganda_hanya_disebut_sekali() {
        let sddl = "D:AI(A;;FA;;;WD)(A;;FR;;;WD)(A;;FR;;;S-1-1-0)";
        assert_eq!(broad_principals(sddl), vec!["Everyone"]);
    }
}
