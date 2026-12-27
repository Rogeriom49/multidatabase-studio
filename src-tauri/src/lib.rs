pub mod analyzer;
pub mod commands;
pub mod core;
pub mod drivers;
pub mod error;
pub mod file_dialog;
pub mod port_probe;
pub mod session;
pub mod ssh_tunnel;
pub mod storage;

use tauri::{Manager, RunEvent};

use crate::commands::AppState;
use crate::session::manager::SessionManager;
use crate::storage::sqlite::LocalStorage;
use crate::storage::vault::CredentialVault;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter("multidatabase_studio=info,warn")
        .try_init();

    let app = tauri::Builder::default()
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("Falha ao resolver diretório de dados do aplicativo");
            let db_path = data_dir.join("multidatabase_studio.db");

            let vault = CredentialVault::init_from_os_keyring().unwrap_or_else(|err| {
                tracing::warn!(
                    "OS Keyring indisponível ({err}); usando fallback local derivado do diretório do aplicativo."
                );
                // Fallback seguro local apenas se o Keyring do SO estiver desabilitado
                let fallback_key_path = data_dir.join(".vault.key");
                load_or_create_local_fallback_key(&fallback_key_path)
            });

            let storage = LocalStorage::open(&db_path, vault)
                .expect("Falha ao inicializar banco SQLite local");

            app.manage(AppState {
                storage,
                sessions: SessionManager::new(),
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_workspace_tree,
            commands::create_folder,
            commands::update_folder,
            commands::delete_folder,
            commands::save_connection,
            commands::delete_connection,
            commands::get_engine_capabilities,
            commands::detect_firebird_client,
            commands::pick_local_file,
            commands::detect_host_databases,
            commands::list_server_databases,
            commands::test_connection_by_id,
            commands::test_connection_input,
            commands::connect_database,
            commands::disconnect_database,
            commands::set_app_zoom,
            commands::open_tab_session,
            commands::close_tab_session,
            commands::execute_tab_query,
            commands::fetch_result_page,
            commands::list_query_history,
            commands::list_tables,
            commands::list_columns,
            commands::list_procedures,
            commands::list_triggers,
            commands::list_table_dependencies,
            commands::analyze_sql_offline,
            commands::analyze_sql_online,
            commands::fetch_health_snapshot,
            commands::kill_database_session,
            commands::list_kill_audit,
        ])
        .build(tauri::generate_context!())
        .expect("Erro ao construir aplicação Tauri");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<AppState>() {
                tauri::async_runtime::block_on(state.sessions.close_all());
            }
        }
    });
}

fn load_or_create_local_fallback_key(path: &std::path::Path) -> CredentialVault {
    use rand::RngCore;
    if let Ok(bytes) = std::fs::read(path) {
        if bytes.len() == 32 {
            let mut key = [0u8; 32];
            key.copy_from_slice(&bytes);
            return CredentialVault::from_raw_key(key);
        }
    }
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let mut key = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut key);
    let _ = std::fs::write(path, key);
    CredentialVault::from_raw_key(key)
}
