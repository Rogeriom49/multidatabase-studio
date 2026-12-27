# MultiDatabase Studio

Conector Universal de Banco de Dados Desktop desenvolvido com **Rust + Tauri v2** e **Angular 19 + Angular Material (M3) + CodeMirror 6 + Font Awesome 7**.

Projetado para ser leve, rápido e autônomo em Windows 10/11 (x64), com suporte nativo para:

- **Firebird (3.0 a 5.0)** — cliente Firebird 4.0 x64 embutido (zero dependências externas) + suporte a caminho customizado de `fbclient.dll`
- **PostgreSQL** (`tokio-postgres`)
- **MySQL / MariaDB** (`mysql_async`)
- **SQL Server** (`tiberius`)

---

## Principais Funcionalidades

### 1. Conexões Hierárquicas & Segurança Local
- **Agrupamentos/Pastas aninhadas** com cores personalizadas, busca rápida, tags de ambiente (`DEV`, `HML`, `PROD`) e **controle de Conectar/Desconectar** com indicador visual de estado em cada banco.
- **Armazenamento seguro:** SQLite local com *Envelope Encryption* (`AES-256-GCM` + chave mestra no **OS Keyring** + limpeza de memória com `zeroize`) para senhas de banco e segredos SSH.
- **Conexões Remotas & Cloud:** suporte a **Túnel SSH** nativo em Rust (`russh` — senha ou chave privada com passphrase), **SSL/TLS** com certificado CA customizado (`.pem`/`.crt`), TCP keepalive e reconexão automática.
- **Descoberta Inteligente:** botão **Detectar SGBD** (sonda portas padrão `3050`, `5432`, `3306`, `1433` + porta informada com *fingerprinting*), **Buscar Bancos** no servidor e seletor nativo de arquivos `.fdb`/`.dll`/chaves.
- **Explorador de Objetos na Sidebar:** tabelas/views (com `SELECT` rápido), campos com indicador de chave primária, stored procedures, triggers (com visualizador de código-fonte) e dependências de tabela.

### 2. Editor SQL Produtivo, Analisador Híbrido & Estimador de Impacto
- **CodeMirror 6** com destaque de sintaxe colorido em temas claros e escuros, `Tab`/`Shift+Tab` no padrão VS Code, **autocomplete inteligente em tempo real**, **Formatador SQL** (`Shift+Alt+F`) e abertura controlada de novos editores sempre em branco.
- **Execução segura com múltiplas queries:** executa/valida apenas o trecho selecionado e bloqueia com aviso claro caso haja múltiplas queries no editor sem seleção.
- **Cópia formatada para linguagens de programação:** converte a query com um clique para **Delphi (`SQL.Text` e `String`, com alinhamento vertical de aspas/concatenação/`)**, **C#**, **Java**, **JavaScript/TypeScript**, **Python**, **PHP**, **Go**, **Rust** e **SQL minificado**.
- **Parâmetros Nomeados (`:parametro`):** detecta parâmetros no SQL e abre modal interativo com preenchimento tipado (`Auto`, `Texto`, `Número`, `NULL`, `SQL livre`) e prévia do SQL resolvido.
- **Analisador / Validador Híbrido + Plano de Execução + Estimador de Impacto:**
  - *Offline em tempo real:* alerta `UPDATE`/`DELETE` sem `WHERE`, tautologias (`WHERE 1=1`), `DROP`/`TRUNCATE`, parênteses/aspas abertos e divergências entre dialetos (`LIMIT`, `TOP`, `FIRST/SKIP`, `ILIKE`, `IFNULL`, `ISNULL`).
  - *Online via SGBD (`PREPARE` / `EXPLAIN`):* valida sintaxe, objetos e tipos sem executar, extrai o **Plano de Execução real nos 4 SGBDs** (incluindo **Firebird Explained Plan + Plano Clássico** via `isc_dsql_sql_info`) e calcula o **Estimador de Impacto (`Baixo` a `Crítico`)** com custo/linhas/porte das tabelas e referência histórica local.
- **Grade de Resultados:** paginação de 200 registros no backend, redimensionamento e autoajuste de colunas, seleção múltipla (`Ctrl`/`Shift`), inspeção de célula completa e exportação rápida para **Normal (TSV)**, **CSV**, **SQL INSERT** e **SQL UPDATE** (com seletor visual de colunas chave do `WHERE` e campos do `SET`).

### 3. Monitoramento de Saúde & Kill Seguro
- Conexão administrativa isolada das abas de editor (uma query longa não trava o monitor).
- Exibe sessões ativas, banco conectado (com filtro por banco), usuário, origem/aplicação, tempo de execução e query atual.
- **Cancelar Query** (suave) e **Encerrar Sessão (Kill)** com travas rígidas no backend contra auto-kill, processos de sistema e SQL Injection, além de histórico de auditoria (`audit_kill_log`).

### 4. Personalização
- **Configurações** no rodapé da barra lateral com 4 abas: **Temas** (6 temas — 4 escuros e 2 claros), **Fonte** (escala global da aplicação de `85%` a `135%` + fonte independente do editor SQL), **Atalhos** configuráveis e **Sobre**.

---

## Instalação / Download

Baixe os binários prontos na página de **[Releases](../../releases)**:
- **`MultiDatabaseStudio-1.0.2-x64-pt-BR.msi`** — Instalador Windows (x64, em português, com bootstrapper WebView2 e cliente Firebird embutidos).
- **`MultiDatabaseStudio-1.0.2-standalone-x64.exe`** — Executável portátil de arquivo único, pronto para rodar em Windows 10/11 sem precisar instalar dependências.

---

## Desenvolvimento e Build

### Pré-requisitos
- **Node.js 22+** e **npm**
- **Rust (stable)** + **Visual Studio 2022 Build Tools** (C++ Desktop / MSVC x64) no Windows

### Comandos
```powershell
# Instalar dependências do frontend
npm install

# Executar em modo desenvolvimento (Angular + Tauri)
npm run tauri dev

# Rodar testes unitários do backend Rust
cargo test --manifest-path src-tauri/Cargo.toml

# Build de produção (instalador MSI + executável standalone)
npx tauri build --bundles msi
```

---

## Licença

Distribuído sob a licença **MIT**. Consulte o arquivo [LICENSE](LICENSE) para mais detalhes.
