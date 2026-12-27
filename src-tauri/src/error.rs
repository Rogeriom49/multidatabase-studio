use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FriendlyDbError {
    pub code: Option<String>,
    pub raw_message: String,
    pub explanation: String,
    pub suggestion: Option<String>,
}

#[derive(Debug, Error)]
pub enum AppError {
    #[error("Erro de banco de dados: {0}")]
    Database(String),

    #[error("Erro de conexão: {0}")]
    Connection(String),

    #[error("Erro de armazenamento local: {0}")]
    Storage(String),

    #[error("Erro no cofre de credenciais: {0}")]
    Vault(String),

    #[error("Ação bloqueada por segurança: {0}")]
    SecurityBlocked(String),

    #[error("Entrada inválida: {0}")]
    Validation(String),

    #[error("Recurso não encontrado: {0}")]
    NotFound(String),

    #[error("Operação não suportada por este SGBD: {0}")]
    Unsupported(String),
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;

/// Traduz códigos e mensagens nativas dos 4 SGBDs para diagnósticos acionáveis.
pub fn explain_native_error(engine: &str, raw_message: &str, code: Option<&str>) -> FriendlyDbError {
    let lower = raw_message.to_lowercase();
    let code_upper = code.map(|c| c.to_uppercase());

    let (explanation, suggestion) = match (engine, code_upper.as_deref()) {
        // PostgreSQL SQLSTATEs
        ("postgres", Some("42P01")) => (
            "A tabela ou view referenciada não existe no schema atual.".into(),
            Some("Verifique o nome da tabela ou qualifique com o schema (ex.: public.minha_tabela).".into()),
        ),
        ("postgres", Some("42703")) => (
            "Uma das colunas citadas na consulta não existe na tabela.".into(),
            Some("Confira a grafia da coluna e lembre-se de que nomes com maiúsculas exigem aspas duplas no PostgreSQL.".into()),
        ),
        ("postgres", Some("42601")) => (
            "Erro de sintaxe SQL detectado pelo parser do PostgreSQL.".into(),
            Some("Verifique vírgulas sobrando, parênteses não fechados ou palavras-chave de outro dialeto (ex.: TOP em vez de LIMIT).".into()),
        ),
        ("postgres", Some("23505")) => (
            "Violação de chave única (UNIQUE / PRIMARY KEY).".into(),
            Some("O valor inserido/atualizado já existe. Considere usar ON CONFLICT (...) DO UPDATE/NOTHING.".into()),
        ),
        ("postgres", Some("22P02")) => (
            "Tipo de dado incompatível na conversão de texto para tipo forte (ex.: UUID, INTEGER ou DATE).".into(),
            Some("Valide o formato do literal ou aplique cast explícito (::integer, ::date).".into()),
        ),
        ("postgres", Some("42501")) => (
            "Permissão insuficiente para executar a operação no PostgreSQL.".into(),
            Some("Solicite GRANT adequado ou role pg_read_all_stats / pg_signal_backend para monitoramento e kill.".into()),
        ),

        // MySQL / MariaDB error codes
        ("mysql", Some("1146")) => (
            "Tabela não encontrada no banco de dados selecionado.".into(),
            Some("Confirme o nome da tabela e se o banco padrão (schema) está selecionado corretamente.".into()),
        ),
        ("mysql", Some("1054")) => (
            "Coluna desconhecida na lista de campos ou cláusula WHERE/ON.".into(),
            Some("Verifique o nome da coluna e os aliases utilizados nos JOINs.".into()),
        ),
        ("mysql", Some("1064")) => (
            "Erro de sintaxe SQL reportado pelo MySQL/MariaDB.".into(),
            Some("Verifique palavras reservadas (use crases `nome` se necessário) ou sintaxe incompatível de outro SGBD.".into()),
        ),
        ("mysql", Some("1227")) => (
            "Privilégio insuficiente no MySQL/MariaDB (PROCESS, CONNECTION_ADMIN ou SUPER).".into(),
            Some("Conceda o privilégio PROCESS para visualizar sessões e CONNECTION_ADMIN/SUPER para encerrá-las.".into()),
        ),

        // SQL Server error numbers
        ("mssql", Some("208")) => (
            "Nome de objeto (tabela/view) inválido no SQL Server.".into(),
            Some("Verifique o banco selecionado e o schema (geralmente dbo.Tabela).".into()),
        ),
        ("mssql", Some("207")) => (
            "Nome de coluna inválido no SQL Server.".into(),
            Some("Confirme se a coluna existe na tabela ou se o alias de tabela está correto.".into()),
        ),
        ("mssql", Some("102")) => (
            "Sintaxe incorreta no T-SQL.".into(),
            Some("No SQL Server, use SELECT TOP N ... ou ORDER BY ... OFFSET M ROWS FETCH NEXT N ROWS ONLY em vez de LIMIT.".into()),
        ),
        ("mssql", Some("297")) | ("mssql", Some("300")) => (
            "Permissão VIEW SERVER STATE ou ALTER ANY CONNECTION ausente no SQL Server.".into(),
            Some("Solicite GRANT VIEW SERVER STATE para monitoramento e ALTER ANY CONNECTION para usar KILL.".into()),
        ),

        // Firebird heuristics / GDSCODE
        ("firebird", _) if lower.contains("table unknown") => (
            "Tabela ou view desconhecida no banco Firebird.".into(),
            Some("Verifique a grafia da tabela. Identificadores criados entre aspas duplas no Firebird são case-sensitive.".into()),
        ),
        ("firebird", _) if lower.contains("column unknown") => (
            "Coluna não encontrada nas tabelas da consulta Firebird.".into(),
            Some("Confira o nome da coluna e o alias de tabela no JOIN.".into()),
        ),
        ("firebird", _) if lower.contains("token unknown") => (
            "Token SQL desconhecido pelo parser do Firebird.".into(),
            Some("No Firebird use FIRST N SKIP M ou ROWS M TO N em vez de LIMIT/TOP.".into()),
        ),
        ("firebird", _) if lower.contains("no permission") || lower.contains("not authorized") => (
            "Usuário sem permissão para a operação no Firebird.".into(),
            Some("Para monitorar/encerrar sessões de outros usuários no Firebird 3+, conecte como SYSDBA, owner ou role RDB$ADMIN.".into()),
        ),
        ("firebird", _) if lower.contains("fbclient") || lower.contains("library") => (
            "Falha ao carregar a biblioteca cliente fbclient.dll do Firebird.".into(),
            Some("Configure o caminho da fbclient.dll (5.0 x64 recomendada) nas opções da conexão ou instale o cliente Firebird x64.".into()),
        ),

        // Generic fallbacks
        _ if lower.contains("connection refused") || lower.contains("timed out") => (
            "Não foi possível alcançar o servidor de banco de dados na rede.".into(),
            Some("Verifique host, porta (PG 5432, MySQL 3306, MSSQL 1433, Firebird 3050), firewall e se o serviço está ativo.".into()),
        ),
        _ if lower.contains("authentication") || lower.contains("password") || lower.contains("login failed") => (
            "Falha de autenticação no banco de dados.".into(),
            Some("Confira usuário, senha e política de autenticação/TLS (no Firebird 3+, verifique AuthClient/WireCrypt).".into()),
        ),
        _ => (
            "O SGBD rejeitou a operação solicitada.".into(),
            Some("Revise a mensagem original do banco abaixo e valide nomes de objetos, tipos e permissões.".into()),
        ),
    };

    FriendlyDbError {
        code: code_upper,
        raw_message: raw_message.to_string(),
        explanation,
        suggestion,
    }
}
