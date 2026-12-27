use crate::error::{AppError, AppResult};

/// Abre o seletor nativo de arquivos do Windows (`GetOpenFileNameW` via `comdlg32.dll`)
/// sem dependências externas e sem alterar o diretório atual do processo.
#[cfg(target_os = "windows")]
pub async fn pick_local_file(
    title: String,
    filter_name: String,
    extensions: Vec<String>,
) -> AppResult<Option<String>> {
    tokio::task::spawn_blocking(move || pick_file_win32(&title, &filter_name, &extensions))
        .await
        .map_err(|e| AppError::Validation(format!("Falha ao abrir seletor de arquivos: {e}")))?
}

#[cfg(not(target_os = "windows"))]
pub async fn pick_local_file(
    _title: String,
    _filter_name: String,
    _extensions: Vec<String>,
) -> AppResult<Option<String>> {
    Err(AppError::Unsupported(
        "Seletor nativo disponível apenas no Windows nesta compilação.".into(),
    ))
}

#[cfg(target_os = "windows")]
fn pick_file_win32(
    title: &str,
    filter_name: &str,
    extensions: &[String],
) -> AppResult<Option<String>> {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;

    #[repr(C)]
    struct OpenFileNameW {
        l_struct_size: u32,
        hwnd_owner: *mut std::ffi::c_void,
        h_instance: *mut std::ffi::c_void,
        lpstr_filter: *const u16,
        lpstr_custom_filter: *mut u16,
        n_max_cust_filter: u32,
        n_filter_index: u32,
        lpstr_file: *mut u16,
        n_max_file: u32,
        lpstr_file_title: *mut u16,
        n_max_file_title: u32,
        lpstr_initial_dir: *const u16,
        lpstr_title: *const u16,
        flags: u32,
        n_file_offset: u16,
        n_file_extension: u16,
        lpstr_def_ext: *const u16,
        l_cust_data: isize,
        lpfn_hook: *const std::ffi::c_void,
        lp_template_name: *const u16,
        pv_reserved: *mut std::ffi::c_void,
        dw_reserved: u32,
        flags_ex: u32,
    }

    #[link(name = "comdlg32")]
    extern "system" {
        fn GetOpenFileNameW(lpofn: *mut OpenFileNameW) -> i32;
    }

    const OFN_PATHMUSTEXIST: u32 = 0x0000_0800;
    const OFN_FILEMUSTEXIST: u32 = 0x0000_1000;
    const OFN_NOCHANGEDIR: u32 = 0x0000_0008;
    const OFN_EXPLORER: u32 = 0x0008_0000;

    let pattern = if extensions.is_empty() {
        "*.*".to_string()
    } else {
        extensions
            .iter()
            .map(|ext| format!("*.{}", ext.trim_start_matches('.')))
            .collect::<Vec<_>>()
            .join(";")
    };

    let filter_display = format!("{filter_name} ({pattern})");
    let mut filter_utf16: Vec<u16> = Vec::new();
    filter_utf16.extend(filter_display.encode_utf16());
    filter_utf16.push(0);
    filter_utf16.extend(pattern.encode_utf16());
    filter_utf16.push(0);
    filter_utf16.extend("Todos os arquivos (*.*)".encode_utf16());
    filter_utf16.push(0);
    filter_utf16.extend("*.*".encode_utf16());
    filter_utf16.push(0);
    filter_utf16.push(0);

    let mut title_utf16: Vec<u16> = title.encode_utf16().collect();
    title_utf16.push(0);

    let mut file_buf = vec![0u16; 4096];

    let mut ofn = OpenFileNameW {
        l_struct_size: std::mem::size_of::<OpenFileNameW>() as u32,
        hwnd_owner: std::ptr::null_mut(),
        h_instance: std::ptr::null_mut(),
        lpstr_filter: filter_utf16.as_ptr(),
        lpstr_custom_filter: std::ptr::null_mut(),
        n_max_cust_filter: 0,
        n_filter_index: 1,
        lpstr_file: file_buf.as_mut_ptr(),
        n_max_file: file_buf.len() as u32,
        lpstr_file_title: std::ptr::null_mut(),
        n_max_file_title: 0,
        lpstr_initial_dir: std::ptr::null(),
        lpstr_title: title_utf16.as_ptr(),
        flags: OFN_EXPLORER | OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR,
        n_file_offset: 0,
        n_file_extension: 0,
        lpstr_def_ext: std::ptr::null(),
        l_cust_data: 0,
        lpfn_hook: std::ptr::null(),
        lp_template_name: std::ptr::null(),
        pv_reserved: std::ptr::null_mut(),
        dw_reserved: 0,
        flags_ex: 0,
    };

    let ok = unsafe { GetOpenFileNameW(&mut ofn) };
    if ok == 0 {
        return Ok(None);
    }

    let len = file_buf
        .iter()
        .position(|&c| c == 0)
        .unwrap_or(file_buf.len());
    let path = OsString::from_wide(&file_buf[..len])
        .to_string_lossy()
        .into_owned();

    if path.is_empty() {
        Ok(None)
    } else {
        Ok(Some(path))
    }
}
