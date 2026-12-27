import { Component, OnInit, inject, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatSelectModule } from "@angular/material/select";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatButtonModule } from "@angular/material/button";
import { MatProgressSpinnerModule } from "@angular/material/progress-spinner";
import { MatTabsModule } from "@angular/material/tabs";
import {
  ENGINE_META,
  type ConnectionProfile,
  type ConnectionTestResult,
  type DetectedService,
  type EngineKind,
  type FirebirdClientDetection,
  type FolderRecord,
  type SaveConnectionInput,
} from "../../models/db.models";
import { TauriApiService } from "../../services/tauri-api.service";

export interface ConnectionDialogData {
  folders: FolderRecord[];
  editingConnection: ConnectionProfile | null;
  defaultFolderId: string | null;
}

@Component({
  selector: "app-connection-dialog",
  standalone: true,
  imports: [
    FormsModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatCheckboxModule,
    MatButtonModule,
    MatProgressSpinnerModule,
    MatTabsModule,
  ],
  template: `
    <div class="dialog-header">
      <div>
        <h2 mat-dialog-title>
          {{ data.editingConnection ? 'Editar Conexão' : 'Nova Conexão' }}
        </h2>
        <div class="vault-note">
          <i class="fa-solid fa-lock" aria-hidden="true"></i>
          Senhas de banco e SSH protegidas com AES-256-GCM + OS Keyring
        </div>
      </div>
      <button mat-icon-button mat-dialog-close aria-label="Fechar">
        <i class="fa-solid fa-xmark" aria-hidden="true"></i>
      </button>
    </div>

    <mat-dialog-content class="dialog-body">
      <mat-tab-group animationDuration="120ms" class="conn-tabs">
        <!-- ABA 1: GERAL -->
        <mat-tab label="Geral">
          <div class="tab-content">
            <div class="grid-2">
              <mat-form-field appearance="outline">
                <mat-label>Nome da Conexão</mat-label>
                <input matInput required [(ngModel)]="name" placeholder="Ex.: ERP Produção" />
              </mat-form-field>

              <mat-form-field appearance="outline">
                <mat-label>Agrupamento / Pasta</mat-label>
                <mat-select [(ngModel)]="folderId">
                  <mat-option value="">(Raiz)</mat-option>
                  @for (f of data.folders; track f.id) {
                    <mat-option [value]="f.id">{{ f.name }}</mat-option>
                  }
                </mat-select>
              </mat-form-field>
            </div>

            <div class="grid-2">
              <mat-form-field appearance="outline">
                <mat-label>SGBD</mat-label>
                <mat-select [ngModel]="engine" (ngModelChange)="onEngineChange($event)">
                  @for (k of engineKeys; track k) {
                    <mat-option [value]="k">{{ engineMeta[k].label }}</mat-option>
                  }
                </mat-select>
              </mat-form-field>

              <mat-form-field appearance="outline">
                <mat-label>Ambiente</mat-label>
                <mat-select [(ngModel)]="environmentTag">
                  @for (tag of envTags; track tag) {
                    <mat-option [value]="tag">{{ tag }}</mat-option>
                  }
                </mat-select>
              </mat-form-field>
            </div>

            <div class="grid-host-detect">
              <mat-form-field appearance="outline">
                <mat-label>Host / IP do Banco</mat-label>
                <input
                  matInput
                  required
                  [(ngModel)]="host"
                  placeholder="127.0.0.1 ou db.servidor.com"
                />
              </mat-form-field>

              <mat-form-field appearance="outline">
                <mat-label>Porta</mat-label>
                <input matInput type="number" required [(ngModel)]="port" />
              </mat-form-field>

              <button
                mat-stroked-button
                type="button"
                class="action-inline-btn"
                [disabled]="probingHost()"
                (click)="detectServicesOnHost()"
                title="Verifica portas padrão (3050, 5432, 3306, 1433) + porta informada para detectar SGBDs ativos neste IP"
              >
                @if (probingHost()) {
                  <mat-spinner diameter="15"></mat-spinner>
                } @else {
                  <i class="fa-solid fa-satellite-dish" aria-hidden="true"></i>
                }
                Detectar SGBD
              </button>
            </div>

            @if (detectedServices(); as services) {
              <div class="discovered-box">
                <div class="discovered-header">
                  <span>
                    {{
                      services.length > 0
                        ? services.length + ' serviço(s) de banco encontrado(s) em ' + host + ' — clique para preencher:'
                        : 'Nenhum SGBD respondeu em ' + host + ' (portas 3050, 5432, 3306, 1433' + (port ? ', ' + port : '') + ').'
                    }}
                  </span>
                  <button mat-button type="button" (click)="detectedServices.set(null)">
                    Fechar
                  </button>
                </div>
                @if (services.length > 0) {
                  <div class="discovered-chips">
                    @for (svc of services; track svc.port + '-' + svc.engine) {
                      <button
                        type="button"
                        class="db-chip"
                        [class.active]="engine === svc.engine && port === svc.port"
                        (click)="applyDetectedService(svc)"
                      >
                        <span class="engine-badge" [class]="engineMeta[svc.engine].badgeClass">
                          {{ engineMeta[svc.engine].short }}
                        </span>
                        <span>
                          :{{ svc.port }}
                          @if (svc.banner) {
                            · {{ svc.banner }}
                          }
                          ({{ svc.latency_ms }}ms)
                        </span>
                      </button>
                    }
                  </div>
                }
              </div>
            }

            <div class="db-row">
              <mat-form-field appearance="outline" class="flex-1">
                <mat-label>
                  {{
                    engine === 'firebird'
                      ? 'Caminho no Servidor ou Alias (.fdb)'
                      : 'Nome do Banco de Dados'
                  }}
                </mat-label>
                <input
                  matInput
                  required
                  [(ngModel)]="databaseName"
                  [placeholder]="
                    engine === 'firebird'
                      ? 'C:\\Dados\\ERP.FDB, /srv/erp.fdb ou alias em databases.conf'
                      : 'ex.: erp_producao'
                  "
                />
              </mat-form-field>

              @if (engine === 'firebird') {
                <button
                  mat-stroked-button
                  type="button"
                  class="action-inline-btn"
                  [disabled]="pickingFile()"
                  (click)="browseFirebirdDb()"
                >
                  <i class="fa-solid fa-folder-open" aria-hidden="true"></i>
                  Procurar .FDB
                </button>
              } @else {
                <button
                  mat-stroked-button
                  type="button"
                  class="action-inline-btn"
                  [disabled]="discoveringDbs()"
                  (click)="discoverDatabases()"
                >
                  @if (discoveringDbs()) {
                    <mat-spinner diameter="16"></mat-spinner>
                  } @else {
                    <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
                  }
                  Buscar Bancos
                </button>
              }
            </div>

            @if (discoveredDbs(); as dbs) {
              @if (dbs.length > 0) {
                <div class="discovered-box">
                  <div class="discovered-header">
                    <span>{{ dbs.length }} banco(s) encontrado(s) — clique para selecionar:</span>
                    <button mat-button type="button" (click)="discoveredDbs.set(null)">
                      Fechar
                    </button>
                  </div>
                  <div class="discovered-chips">
                    @for (db of dbs; track db) {
                      <button
                        type="button"
                        class="db-chip"
                        [class.active]="databaseName === db"
                        (click)="selectDiscoveredDb(db)"
                      >
                        <i class="fa-solid fa-database" aria-hidden="true"></i>
                        {{ db }}
                      </button>
                    }
                  </div>
                </div>
              }
            }

            <div class="grid-2">
              <mat-form-field appearance="outline">
                <mat-label>Usuário</mat-label>
                <input matInput required [(ngModel)]="username" />
              </mat-form-field>

              <mat-form-field appearance="outline">
                <mat-label>
                  Senha {{ data.editingConnection?.has_password ? '(vazio mantém atual)' : '' }}
                </mat-label>
                <input matInput type="password" [(ngModel)]="password" />
              </mat-form-field>
            </div>
          </div>
        </mat-tab>

        <!-- ABA 2: TÚNEL SSH -->
        <mat-tab>
          <ng-template mat-tab-label>
            <span>Túnel SSH</span>
            @if (sshEnabled) {
              <span class="tab-dot"></span>
            }
          </ng-template>
          <div class="tab-content">
            <mat-checkbox [(ngModel)]="sshEnabled">
              Conectar através de Túnel SSH (Bastion / Jump Host)
            </mat-checkbox>

            <p class="helper-note">
              Útil quando a porta do banco (3050, 5432, 3306, 1433) não está exposta na internet.
              O Host/Porta informados na aba <strong>Geral</strong> serão acessados a partir do
              servidor SSH (ex.: <code>127.0.0.1</code> se o banco rodar no próprio servidor SSH).
            </p>

            @if (sshEnabled) {
              <div class="grid-host">
                <mat-form-field appearance="outline">
                  <mat-label>Host SSH</mat-label>
                  <input
                    matInput
                    [(ngModel)]="sshHost"
                    placeholder="ssh.empresa.com.br ou IP do VPS"
                  />
                </mat-form-field>

                <mat-form-field appearance="outline">
                  <mat-label>Porta SSH</mat-label>
                  <input matInput type="number" [(ngModel)]="sshPort" />
                </mat-form-field>
              </div>

              <div class="grid-2">
                <mat-form-field appearance="outline">
                  <mat-label>Usuário SSH</mat-label>
                  <input matInput [(ngModel)]="sshUsername" placeholder="ubuntu / root / deploy" />
                </mat-form-field>

                <mat-form-field appearance="outline">
                  <mat-label>Autenticação SSH</mat-label>
                  <mat-select [(ngModel)]="sshAuthMethod">
                    <mat-option value="private_key">Chave Privada (.pem / id_ed25519 / id_rsa)</mat-option>
                    <mat-option value="password">Senha SSH</mat-option>
                  </mat-select>
                </mat-form-field>
              </div>

              @if (sshAuthMethod === 'private_key') {
                <div class="db-row">
                  <mat-form-field appearance="outline" class="flex-1">
                    <mat-label>Arquivo da Chave Privada SSH</mat-label>
                    <input
                      matInput
                      [(ngModel)]="sshPrivateKeyPath"
                      placeholder="C:\Users\...\chave.pem ou id_ed25519"
                    />
                  </mat-form-field>
                  <button
                    mat-stroked-button
                    type="button"
                    class="action-inline-btn"
                    [disabled]="pickingFile()"
                    (click)="browseSshKey()"
                  >
                    <i class="fa-solid fa-key" aria-hidden="true"></i>
                    Procurar Chave
                  </button>
                </div>
              }

              <mat-form-field appearance="outline" class="full-width">
                <mat-label>
                  {{
                    sshAuthMethod === 'private_key'
                      ? 'Passphrase da Chave (opcional)'
                      : 'Senha SSH'
                  }}
                  {{ data.editingConnection?.has_ssh_secret ? ' — vazio mantém atual' : '' }}
                </mat-label>
                <input matInput type="password" [(ngModel)]="sshSecret" />
              </mat-form-field>
            }
          </div>
        </mat-tab>

        <!-- ABA 3: AVANÇADO / TLS / FIREBIRD -->
        <mat-tab label="Avançado / TLS">
          <div class="tab-content">
            <mat-form-field appearance="outline" class="timeout-field">
              <mat-label>Timeout de Conexão (segundos)</mat-label>
              <input matInput type="number" min="3" max="120" [(ngModel)]="connectTimeoutSecs" />
            </mat-form-field>

            @if (engine === 'firebird') {
              <div class="panel-box">
                <div class="panel-header">
                  <span class="panel-title">Opções Firebird (3.0 a 5.0)</span>
                  @if (fbDetect(); as det) {
                    <span class="detect-pill" [class.ok]="det.exists_on_disk">
                      {{
                        det.exists_on_disk
                          ? 'Detectada: ' + det.detected_path
                          : 'fbclient.dll não encontrada automaticamente'
                      }}
                    </span>
                  }
                </div>

                <div class="db-row">
                  <mat-form-field appearance="outline" class="flex-1">
                    <mat-label>Caminho customizado da fbclient.dll (opcional)</mat-label>
                    <input
                      matInput
                      [(ngModel)]="fbclientPath"
                      (ngModelChange)="refreshFbDetect()"
                      placeholder="C:\Program Files\Firebird\Firebird_5_0\fbclient.dll"
                    />
                  </mat-form-field>
                  <button
                    mat-stroked-button
                    type="button"
                    class="action-inline-btn"
                    [disabled]="pickingFile()"
                    (click)="browseFbclientDll()"
                  >
                    <i class="fa-solid fa-folder-open" aria-hidden="true"></i>
                    Procurar
                  </button>
                </div>

                <div class="grid-2">
                  <mat-form-field appearance="outline">
                    <mat-label>Charset</mat-label>
                    <mat-select [(ngModel)]="charset">
                      <mat-option value="UTF8">UTF8</mat-option>
                      <mat-option value="WIN1252">WIN1252</mat-option>
                      <mat-option value="ISO8859_1">ISO8859_1</mat-option>
                      <mat-option value="ASCII">ASCII</mat-option>
                    </mat-select>
                  </mat-form-field>

                  <mat-form-field appearance="outline">
                    <mat-label>Role (opcional)</mat-label>
                    <input matInput [(ngModel)]="role" placeholder="Ex.: RDB$ADMIN" />
                  </mat-form-field>
                </div>

                <mat-checkbox [(ngModel)]="fbClassicMode">
                  Servidor em arquitetura Firebird Classic (proteção no intervalo de polling MON$)
                </mat-checkbox>
              </div>
            } @else {
              <div class="panel-box">
                <div class="grid-2">
                  <mat-form-field appearance="outline">
                    <mat-label>SSL / TLS</mat-label>
                    <mat-select [(ngModel)]="sslMode">
                      <mat-option value="prefer">Preferir TLS (fallback)</mat-option>
                      <mat-option value="require">Exigir TLS</mat-option>
                      <mat-option value="verify-full">Exigir TLS + Verificar Certificado</mat-option>
                      <mat-option value="disable">Desativado</mat-option>
                    </mat-select>
                  </mat-form-field>

                  <div class="check-align">
                    <mat-checkbox [(ngModel)]="trustCert">
                      Confiar em certificado autoassinado
                    </mat-checkbox>
                  </div>
                </div>

                <div class="db-row">
                  <mat-form-field appearance="outline" class="flex-1">
                    <mat-label>Certificado CA Root (.pem / .crt) — opcional (Cloud / RDS)</mat-label>
                    <input
                      matInput
                      [(ngModel)]="sslCaCertPath"
                      placeholder="Ex.: global-bundle.pem (AWS RDS / Cloud SQL)"
                    />
                  </mat-form-field>
                  <button
                    mat-stroked-button
                    type="button"
                    class="action-inline-btn"
                    [disabled]="pickingFile()"
                    (click)="browseCaCert()"
                  >
                    <i class="fa-solid fa-shield-halved" aria-hidden="true"></i>
                    Procurar CA
                  </button>
                </div>
              </div>
            }
          </div>
        </mat-tab>
      </mat-tab-group>

      @if (testResult(); as tr) {
        <div class="test-box" [class.ok]="tr.success" [class.err]="!tr.success">
          <i
            class="fa-solid test-ic"
            [class.fa-circle-check]="tr.success"
            [class.fa-circle-exclamation]="!tr.success"
            aria-hidden="true"
          ></i>
          <div class="test-content">
            @if (tr.success) {
              <strong>Conexão estabelecida ({{ tr.latency_ms ?? 0 }} ms)</strong>
              @if (tr.server_version) {
                <div class="small-note">{{ tr.server_version }}</div>
              }
            } @else {
              <strong>{{ tr.error?.explanation }}</strong>
              <div class="mono-err">{{ tr.error?.raw_message }}</div>
              @if (tr.error?.suggestion) {
                <div class="tip">Dica: {{ tr.error?.suggestion }}</div>
              }
            }
          </div>
        </div>
      }

      @if (error()) {
        <div class="error-box">{{ error() }}</div>
      }
    </mat-dialog-content>

    <mat-dialog-actions class="dialog-footer">
      <button mat-stroked-button type="button" [disabled]="testing()" (click)="testConnection()">
        @if (testing()) {
          <mat-spinner diameter="16"></mat-spinner>
        } @else {
          <i class="fa-solid fa-bolt" aria-hidden="true"></i>
        }
        Testar Conexão
      </button>

      <div class="footer-right">
        <button mat-button mat-dialog-close>Cancelar</button>
        <button mat-flat-button color="primary" [disabled]="saving()" (click)="save()">
          {{ saving() ? 'Salvando...' : 'Salvar Conexão' }}
        </button>
      </div>
    </mat-dialog-actions>
  `,
  styles: [`
    .dialog-header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      padding: 14px 16px 10px 22px;
      border-bottom: 1px solid var(--app-border);

      h2 {
        margin: 0;
        padding: 0;
        font-size: 15.5px;
        font-weight: 600;
      }

      .vault-note {
        display: flex;
        align-items: center;
        gap: 6px;
        margin-top: 3px;
        font-size: 11px;
        color: var(--app-text-muted);

        i {
          font-size: 11px;
          color: var(--app-success);
        }
      }
    }

    .dialog-body {
      padding: 8px 20px 14px !important;
      max-height: 70vh;
    }

    .tab-content {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding-top: 14px;
    }

    .tab-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--app-success);
      margin-left: 6px;
    }

    .helper-note {
      margin: 0 0 6px;
      font-size: 11.5px;
      line-height: 1.5;
      color: var(--app-text-muted);

      code {
        padding: 1px 5px;
        border-radius: 4px;
        background: var(--app-surface-2);
        font-family: 'JetBrains Mono', Consolas, monospace;
        font-size: 11px;
      }
    }

    .grid-2 {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
    }

    .grid-host {
      display: grid;
      grid-template-columns: 2fr 1fr;
      gap: 12px;
    }

    .grid-host-detect {
      display: grid;
      grid-template-columns: 1fr 110px auto;
      gap: 8px;
      align-items: start;
    }

    .db-row {
      display: flex;
      align-items: flex-start;
      gap: 8px;
    }

    .flex-1 { flex: 1; }
    .full-width { width: 100%; }
    .timeout-field { max-width: 240px; }

    .check-align {
      display: flex;
      align-items: center;
      padding-bottom: 16px;
    }

    .action-inline-btn {
      height: 44px;
      margin-top: 2px;
      white-space: nowrap;
      flex-shrink: 0;
    }

    .discovered-box {
      padding: 10px;
      border-radius: 8px;
      border: 1px solid var(--app-border-strong);
      background: var(--app-code-bg);
      margin-bottom: 8px;

      .discovered-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 11px;
        color: var(--app-text-muted);
        margin-bottom: 6px;
      }

      .discovered-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        max-height: 110px;
        overflow-y: auto;
      }

      .db-chip {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 4px 10px;
        border-radius: 6px;
        border: 1px solid var(--app-border-strong);
        background: var(--app-surface);
        color: var(--app-text);
        font-size: 11px;
        cursor: pointer;

        i {
          font-size: 11.5px;
          color: var(--app-accent);
        }

        &:hover,
        &.active {
          border-color: var(--app-accent);
          background: var(--app-accent-soft);
        }
      }
    }

    .panel-box {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 12px;
      border-radius: 8px;
      border: 1px solid var(--app-border);
      background: var(--app-bg);
    }

    .panel-header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;

      .panel-title {
        font-size: 12px;
        font-weight: 600;
        color: var(--app-text);
      }

      .detect-pill {
        font-size: 10.5px;
        padding: 2px 8px;
        border-radius: 99px;
        background: var(--app-warn-soft);
        color: var(--app-warn);

        &.ok {
          background: var(--app-success-soft);
          color: var(--app-success);
        }
      }
    }

    .test-box {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      padding: 10px 12px;
      border-radius: 8px;
      font-size: 12px;
      margin-top: 10px;

      .test-ic {
        font-size: 15px;
        margin-top: 2px;
      }

      &.ok {
        background: var(--app-success-soft);
        color: var(--app-success);
      }

      &.err {
        background: var(--app-danger-soft);
        color: var(--app-danger);
      }

      .test-content {
        display: flex;
        flex-direction: column;
        gap: 3px;
      }

      .small-note {
        font-size: 11px;
        opacity: 0.9;
      }

      .mono-err {
        font-family: 'JetBrains Mono', Consolas, monospace;
        font-size: 11px;
      }

      .tip {
        font-size: 11px;
        color: var(--app-warn);
      }
    }

    .error-box {
      margin-top: 8px;
      padding: 8px 12px;
      border-radius: 6px;
      background: var(--app-danger-soft);
      color: var(--app-danger);
      font-size: 12px;
    }

    .dialog-footer {
      display: flex;
      align-items: center;
      justify-content: space-between !important;
      padding: 10px 20px !important;
      border-top: 1px solid var(--app-border);
    }

    .footer-right {
      display: flex;
      gap: 8px;
    }
  `],
})
export class ConnectionDialogComponent implements OnInit {
  readonly data = inject<ConnectionDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<ConnectionDialogComponent>);
  private readonly api = inject(TauriApiService);

  readonly engineMeta = ENGINE_META;
  readonly engineKeys: EngineKind[] = ["firebird", "postgres", "mysql", "mssql"];
  readonly envTags = ["Desenvolvimento", "Homologação", "Produção"];

  name = this.data.editingConnection?.name ?? "";
  folderId = this.data.editingConnection?.folder_id ?? this.data.defaultFolderId ?? "";
  engine: EngineKind = this.data.editingConnection?.engine ?? "firebird";
  environmentTag = this.data.editingConnection?.environment_tag ?? "Desenvolvimento";
  host = this.data.editingConnection?.host ?? "127.0.0.1";
  port = this.data.editingConnection?.port ?? ENGINE_META[this.engine].defaultPort;
  databaseName = this.data.editingConnection?.database_name ?? "";
  username =
    this.data.editingConnection?.username ??
    (this.engine === "firebird" ? "SYSDBA" : "postgres");
  password = "";
  sslMode = this.data.editingConnection?.ssl_mode ?? "prefer";

  // Avançado / Firebird / TLS
  fbclientPath = this.data.editingConnection?.extra_options.fbclient_path ?? "";
  charset = this.data.editingConnection?.extra_options.charset ?? "UTF8";
  role = this.data.editingConnection?.extra_options.role ?? "";
  trustCert = this.data.editingConnection?.extra_options.trust_server_certificate ?? true;
  sslCaCertPath = this.data.editingConnection?.extra_options.ssl_ca_cert_path ?? "";
  connectTimeoutSecs = this.data.editingConnection?.extra_options.connect_timeout_secs ?? 12;
  fbClassicMode = this.data.editingConnection?.extra_options.firebird_classic_mode ?? false;

  // Túnel SSH
  sshEnabled = this.data.editingConnection?.extra_options.ssh_tunnel?.enabled ?? false;
  sshHost = this.data.editingConnection?.extra_options.ssh_tunnel?.host ?? "";
  sshPort = this.data.editingConnection?.extra_options.ssh_tunnel?.port ?? 22;
  sshUsername = this.data.editingConnection?.extra_options.ssh_tunnel?.username ?? "";
  sshAuthMethod =
    this.data.editingConnection?.extra_options.ssh_tunnel?.auth_method ?? "private_key";
  sshPrivateKeyPath =
    this.data.editingConnection?.extra_options.ssh_tunnel?.private_key_path ?? "";
  sshSecret = "";

  readonly fbDetect = signal<FirebirdClientDetection | null>(null);
  readonly pickingFile = signal(false);
  readonly probingHost = signal(false);
  readonly detectedServices = signal<DetectedService[] | null>(null);
  readonly discoveringDbs = signal(false);
  readonly discoveredDbs = signal<string[] | null>(null);
  readonly testing = signal(false);
  readonly testResult = signal<ConnectionTestResult | null>(null);
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);

  ngOnInit(): void {
    if (this.engine === "firebird") {
      void this.refreshFbDetect();
    }
  }

  async refreshFbDetect(): Promise<void> {
    if (this.engine !== "firebird") return;
    try {
      const det = await this.api.detectFirebirdClient(this.fbclientPath || null);
      this.fbDetect.set(det);
    } catch {
      this.fbDetect.set(null);
    }
  }

  onEngineChange(next: EngineKind): void {
    this.engine = next;
    if (!this.data.editingConnection) {
      this.port = ENGINE_META[next].defaultPort;
      if (next === "firebird") this.username = "SYSDBA";
      else if (next === "postgres") this.username = "postgres";
      else if (next === "mysql") this.username = "root";
      else if (next === "mssql") this.username = "sa";
    }
    this.testResult.set(null);
    this.discoveredDbs.set(null);
    if (next === "firebird") {
      void this.refreshFbDetect();
    }
  }

  buildPayload(): SaveConnectionInput {
    return {
      id: this.data.editingConnection?.id ?? null,
      folder_id: this.folderId || null,
      name: this.name.trim(),
      engine: this.engine,
      environment_tag: this.environmentTag,
      host: this.host.trim(),
      port: Number(this.port) || ENGINE_META[this.engine].defaultPort,
      database_name: this.databaseName.trim(),
      username: this.username.trim(),
      password: this.data.editingConnection && this.password === "" ? null : this.password,
      ssh_secret: this.data.editingConnection && this.sshSecret === "" ? null : this.sshSecret,
      ssl_mode: this.sslMode,
      extra_options: {
        fbclient_path: this.engine === "firebird" ? this.fbclientPath.trim() || null : null,
        charset: this.engine === "firebird" ? this.charset : null,
        role: this.engine === "firebird" ? this.role.trim() || null : null,
        trust_server_certificate: this.trustCert,
        ssl_ca_cert_path: this.engine !== "firebird" ? this.sslCaCertPath.trim() || null : null,
        connect_timeout_secs: Math.min(Math.max(Number(this.connectTimeoutSecs) || 12, 3), 120),
        firebird_classic_mode: this.engine === "firebird" ? this.fbClassicMode : false,
        ssh_tunnel: this.sshEnabled
          ? {
              enabled: true,
              host: this.sshHost.trim(),
              port: Number(this.sshPort) || 22,
              username: this.sshUsername.trim(),
              auth_method: this.sshAuthMethod,
              private_key_path:
                this.sshAuthMethod === "private_key"
                  ? this.sshPrivateKeyPath.trim() || null
                  : null,
            }
          : null,
      },
    };
  }

  async browseFirebirdDb(): Promise<void> {
    await this.pickAndAssign(
      "Selecionar arquivo de banco Firebird",
      "Bancos Firebird",
      ["fdb", "gdb"],
      (path) => (this.databaseName = path),
    );
  }

  async browseFbclientDll(): Promise<void> {
    await this.pickAndAssign(
      "Selecionar biblioteca fbclient.dll",
      "Bibliotecas DLL",
      ["dll"],
      (path) => {
        this.fbclientPath = path;
        void this.refreshFbDetect();
      },
    );
  }

  async browseSshKey(): Promise<void> {
    await this.pickAndAssign(
      "Selecionar Chave Privada SSH",
      "Chaves SSH",
      ["pem", "key", "pub"],
      (path) => (this.sshPrivateKeyPath = path),
    );
  }

  async browseCaCert(): Promise<void> {
    await this.pickAndAssign(
      "Selecionar Certificado CA Root",
      "Certificados PEM/CRT",
      ["pem", "crt", "cer"],
      (path) => (this.sslCaCertPath = path),
    );
  }

  private async pickAndAssign(
    title: string,
    filterName: string,
    extensions: string[],
    onSelected: (path: string) => void,
  ): Promise<void> {
    this.pickingFile.set(true);
    this.error.set(null);
    try {
      const selected = await this.api.pickLocalFile(title, filterName, extensions);
      if (selected) onSelected(selected);
    } catch (err) {
      this.error.set(String(err));
    } finally {
      this.pickingFile.set(false);
    }
  }

  async detectServicesOnHost(): Promise<void> {
    if (!this.host.trim()) {
      this.error.set("Informe um Host ou IP antes de detectar SGBDs.");
      return;
    }
    this.probingHost.set(true);
    this.error.set(null);
    this.detectedServices.set(null);
    try {
      const list = await this.api.detectHostDatabases(
        this.host.trim(),
        Number(this.port) || null,
      );
      this.detectedServices.set(list);
    } catch (err) {
      this.error.set(String(err));
    } finally {
      this.probingHost.set(false);
    }
  }

  applyDetectedService(svc: DetectedService): void {
    this.onEngineChange(svc.engine);
    this.port = svc.port;
    this.detectedServices.set(null);
  }

  async discoverDatabases(): Promise<void> {
    this.discoveringDbs.set(true);
    this.error.set(null);
    this.discoveredDbs.set(null);
    try {
      const list = await this.api.listServerDatabases(this.buildPayload());
      this.discoveredDbs.set(list);
      if (list.length === 0) {
        this.error.set("Nenhum banco de dados acessível foi encontrado neste servidor.");
      }
    } catch (err) {
      this.error.set(String(err));
    } finally {
      this.discoveringDbs.set(false);
    }
  }

  selectDiscoveredDb(db: string): void {
    this.databaseName = db;
    this.discoveredDbs.set(null);
  }

  async testConnection(): Promise<void> {
    this.testing.set(true);
    this.testResult.set(null);
    this.error.set(null);
    try {
      const res = await this.api.testConnectionInput(this.buildPayload());
      this.testResult.set(res);
    } catch (err) {
      this.error.set(String(err));
    } finally {
      this.testing.set(false);
    }
  }

  async save(): Promise<void> {
    this.saving.set(true);
    this.error.set(null);
    try {
      await this.api.saveConnection(this.buildPayload());
      this.dialogRef.close(true);
    } catch (err) {
      this.error.set(String(err));
    } finally {
      this.saving.set(false);
    }
  }
}
