use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use rand::RngCore;
use zeroize::Zeroizing;

use crate::error::{AppError, AppResult};

const KEYRING_SERVICE: &str = "com.multidatabase.studio.vault";
const KEYRING_USER: &str = "master_dek_v1";

/// Cofre baseado em Envelope Encryption:
/// - Uma Data Encryption Key (DEK) de 256 bits fica protegida no OS Keyring (Windows Credential Manager).
/// - Cada credencial no SQLite é cifrada com AES-256-GCM e nonce único de 96 bits.
#[derive(Clone)]
pub struct CredentialVault {
    dek: Zeroizing<[u8; 32]>,
}

impl CredentialVault {
    /// Inicializa o cofre carregando ou gerando a DEK no OS Keyring.
    pub fn init_from_os_keyring() -> AppResult<Self> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER)
            .map_err(|e| AppError::Vault(format!("Falha ao acessar OS Keyring: {e}")))?;

        match entry.get_password() {
            Ok(encoded) => {
                let raw = B64
                    .decode(encoded.trim())
                    .map_err(|e| AppError::Vault(format!("DEK corrompida no Keyring: {e}")))?;
                if raw.len() != 32 {
                    return Err(AppError::Vault(
                        "Tamanho inválido de DEK armazenada no OS Keyring.".into(),
                    ));
                }
                let mut key = Zeroizing::new([0u8; 32]);
                key.copy_from_slice(&raw);
                Ok(Self { dek: key })
            }
            Err(keyring::Error::NoEntry) => {
                let mut key = Zeroizing::new([0u8; 32]);
                rand::rngs::OsRng.fill_bytes(&mut *key);
                let encoded = Zeroizing::new(B64.encode(&*key));
                entry
                    .set_password(&encoded)
                    .map_err(|e| AppError::Vault(format!("Falha ao gravar DEK no OS Keyring: {e}")))?;
                Ok(Self { dek: key })
            }
            Err(e) => Err(AppError::Vault(format!(
                "Erro ao consultar OS Keyring: {e}"
            ))),
        }
    }

    /// Construtor determinístico/isolado para testes automatizados sem poluir o Keyring do SO.
    pub fn from_raw_key(raw_key: [u8; 32]) -> Self {
        Self {
            dek: Zeroizing::new(raw_key),
        }
    }

    /// Cifra um segredo em texto plano retornando (ciphertext_b64, nonce_b64).
    pub fn encrypt(&self, plaintext: &str) -> AppResult<(String, String)> {
        let cipher = Aes256Gcm::new_from_slice(&*self.dek)
            .map_err(|e| AppError::Vault(format!("Falha ao instanciar AES-256-GCM: {e}")))?;

        let mut nonce_bytes = [0u8; 12];
        rand::rngs::OsRng.fill_bytes(&mut nonce_bytes);
        let nonce = Nonce::from_slice(&nonce_bytes);

        let ciphertext = cipher
            .encrypt(nonce, plaintext.as_bytes())
            .map_err(|e| AppError::Vault(format!("Falha na cifragem da credencial: {e}")))?;

        Ok((B64.encode(ciphertext), B64.encode(nonce_bytes)))
    }

    /// Decifra um segredo retornando um buffer `Zeroizing<String>` que é limpo da RAM ao sair de escopo.
    pub fn decrypt(&self, ciphertext_b64: &str, nonce_b64: &str) -> AppResult<Zeroizing<String>> {
        let cipher = Aes256Gcm::new_from_slice(&*self.dek)
            .map_err(|e| AppError::Vault(format!("Falha ao instanciar AES-256-GCM: {e}")))?;

        let ciphertext = B64
            .decode(ciphertext_b64)
            .map_err(|e| AppError::Vault(format!("Ciphertext inválido: {e}")))?;
        let nonce_bytes = B64
            .decode(nonce_b64)
            .map_err(|e| AppError::Vault(format!("Nonce inválido: {e}")))?;

        if nonce_bytes.len() != 12 {
            return Err(AppError::Vault("Nonce AES-GCM deve ter 12 bytes.".into()));
        }

        let plaintext_bytes = cipher
            .decrypt(Nonce::from_slice(&nonce_bytes), ciphertext.as_ref())
            .map_err(|_| {
                AppError::Vault("Falha ao decifrar credencial (chave incorreta ou dado adulterado).".into())
            })?;

        let plaintext = String::from_utf8(plaintext_bytes)
            .map_err(|e| AppError::Vault(format!("Credencial decifrada não é UTF-8 válido: {e}")))?;

        Ok(Zeroizing::new(plaintext))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encrypt_and_decrypt_roundtrip() {
        let vault = CredentialVault::from_raw_key([42u8; 32]);
        let secret = "S3nh@SuperSecreta#2026!";

        let (ct1, nonce1) = vault.encrypt(secret).expect("encrypt 1");
        let (ct2, nonce2) = vault.encrypt(secret).expect("encrypt 2");

        // Nonces únicos garantem ciphertexts diferentes para o mesmo segredo
        assert_ne!(nonce1, nonce2);
        assert_ne!(ct1, ct2);

        let dec1 = vault.decrypt(&ct1, &nonce1).expect("decrypt 1");
        assert_eq!(dec1.as_str(), secret);
    }

    #[test]
    fn decrypt_fails_with_wrong_key_or_tampered_ciphertext() {
        let vault_a = CredentialVault::from_raw_key([1u8; 32]);
        let vault_b = CredentialVault::from_raw_key([2u8; 32]);

        let (ct, nonce) = vault_a.encrypt("masterkey").expect("encrypt");
        assert!(vault_b.decrypt(&ct, &nonce).is_err());

        let tampered = format!("{}AA", &ct[..ct.len().saturating_sub(2)]);
        assert!(vault_a.decrypt(&tampered, &nonce).is_err());
    }
}
