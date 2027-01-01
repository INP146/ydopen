use serde::{Deserialize, Serialize};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

const ALLOWED_KEY_TYPES: &[&str] = &[
    "ssh-ed25519",
    "ssh-rsa",
    "ecdsa-sha2-nistp256",
    "ecdsa-sha2-nistp384",
    "ecdsa-sha2-nistp521",
    "sk-ssh-ed25519@openssh.com",
    "sk-ecdsa-sha2-nistp256@openssh.com",
];

pub const TUNNEL_ONLY_KEY_OPTIONS: &str =
    r#"restrict,port-forwarding,permitopen="127.0.0.1:19461",command="/bin/false""#;
pub const LEGACY_TUNNEL_ONLY_KEY_OPTIONS: &str =
    r#"restrict,port-forwarding,permitopen="127.0.0.1:19461""#;

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AuthorizedKeyEntry {
    pub key_id: String,
    pub key_type: String,
    pub key_preview: String,
    pub comment: String,
    pub raw_line: String,
    pub tunnel_only: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SshKeysResponse {
    pub keys: Vec<AuthorizedKeyEntry>,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SshKeysActionRequest {
    pub action: String,
    pub public_key: Option<String>,
    pub key_id: Option<String>,
}

fn format_key_preview(blob: &str) -> String {
    if blob.len() <= 24 {
        return blob.to_string();
    }
    format!("{}…{}", &blob[..12], &blob[blob.len() - 10..])
}

fn is_valid_base64_blob(blob: &str) -> bool {
    blob.len() >= 32
        && blob
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=')
}

pub fn parse_ssh_public_key_line(raw: &str) -> Result<AuthorizedKeyEntry, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(String::from("SSH 公钥不能为空"));
    }
    if trimmed.contains('\n') || trimmed.contains('\r') {
        return Err(String::from("每次仅支持添加单行 SSH 公钥"));
    }

    let (tunnel_only, key_body) = if let Some(rest) = trimmed
        .strip_prefix(TUNNEL_ONLY_KEY_OPTIONS)
        .or_else(|| trimmed.strip_prefix(LEGACY_TUNNEL_ONLY_KEY_OPTIONS))
    {
        if rest.starts_with(char::is_whitespace) {
            (true, rest.trim_start())
        } else {
            return Err(String::from("受限 SSH 隧道公钥选项后缺少空格"));
        }
    } else {
        (false, trimmed)
    };

    let mut parts = key_body.split_whitespace();
    let key_type = parts
        .next()
        .ok_or_else(|| String::from("SSH 公钥缺少算法类型"))?;
    if !ALLOWED_KEY_TYPES.contains(&key_type) {
        return Err(format!(
            "不支持的 SSH 公钥类型：{key_type}（支持 ssh-ed25519 / ecdsa / ssh-rsa）"
        ));
    }

    let blob = parts
        .next()
        .ok_or_else(|| String::from("SSH 公钥缺少 Base64 主体"))?;
    if !is_valid_base64_blob(blob) {
        return Err(String::from("SSH 公钥 Base64 主体格式无效"));
    }

    let comment_parts: Vec<&str> = parts.collect();
    let comment = comment_parts.join(" ");
    let key_id = format!("{key_type} {blob}");
    let core_line = if comment.is_empty() {
        key_id.clone()
    } else {
        format!("{key_id} {comment}")
    };
    let normalized_line = if tunnel_only {
        format!("{TUNNEL_ONLY_KEY_OPTIONS} {core_line}")
    } else {
        core_line
    };

    Ok(AuthorizedKeyEntry {
        key_id,
        key_type: key_type.to_string(),
        key_preview: format_key_preview(blob),
        comment,
        raw_line: normalized_line,
        tunnel_only,
    })
}

fn parse_authorized_keys_content(content: &str) -> Vec<AuthorizedKeyEntry> {
    let mut entries = Vec::new();
    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Ok(parsed) = parse_ssh_public_key_line(line) {
            if !entries.iter().any(|e: &AuthorizedKeyEntry| e.key_id == parsed.key_id) {
                entries.push(parsed);
            }
        } else {
            // Preserve custom lines (e.g., lines with authorized_keys options) without crashing
            entries.push(AuthorizedKeyEntry {
                key_id: line.to_string(),
                key_type: String::from("custom"),
                key_preview: format_key_preview(line),
                comment: String::new(),
                raw_line: line.to_string(),
                tunnel_only: false,
            });
        }
    }
    entries
}

fn authorized_keys_path_in(ssh_dir: &Path) -> PathBuf {
    ssh_dir.join("authorized_keys")
}

pub fn count_authorized_keys_in(ssh_dir: &Path) -> usize {
    let path = authorized_keys_path_in(ssh_dir);
    fs::read_to_string(path)
        .map(|text| parse_authorized_keys_content(&text).len())
        .unwrap_or(0)
}

pub fn list_authorized_keys_in(ssh_dir: &Path) -> SshKeysResponse {
    let path = authorized_keys_path_in(ssh_dir);
    let keys = fs::read_to_string(path)
        .map(|text| parse_authorized_keys_content(&text))
        .unwrap_or_default();
    SshKeysResponse { keys }
}

fn write_authorized_keys_atomic(ssh_dir: &Path, lines: &[String]) -> Result<(), String> {
    fs::create_dir_all(ssh_dir).map_err(|e| format!("创建 SSH 配置目录失败：{e}"))?;
    let _ = fs::set_permissions(ssh_dir, fs::Permissions::from_mode(0o700));

    let target = authorized_keys_path_in(ssh_dir);
    let tmp = ssh_dir.join(format!("authorized_keys.tmp.{}", std::process::id()));
    let mut payload = lines.join("\n");
    if !payload.is_empty() {
        payload.push('\n');
    }
    fs::write(&tmp, payload.as_bytes()).map_err(|e| format!("写入临时 authorized_keys 失败：{e}"))?;
    let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    fs::rename(&tmp, &target).map_err(|e| format!("替换 authorized_keys 失败：{e}"))?;
    let _ = fs::set_permissions(&target, fs::Permissions::from_mode(0o600));
    Ok(())
}

pub fn add_authorized_key_in(ssh_dir: &Path, raw_public_key: &str) -> Result<SshKeysResponse, String> {
    let parsed = parse_ssh_public_key_line(raw_public_key)?;
    let path = authorized_keys_path_in(ssh_dir);
    let existing_text = fs::read_to_string(&path).unwrap_or_default();

    let mut out_lines: Vec<String> = Vec::new();
    let mut replaced = false;

    for raw_line in existing_text.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with('#') {
            out_lines.push(raw_line.to_string());
            continue;
        }
        if let Ok(existing) = parse_ssh_public_key_line(trimmed) {
            if existing.key_id == parsed.key_id {
                if !replaced {
                    out_lines.push(parsed.raw_line.clone());
                    replaced = true;
                }
                continue;
            }
        }
        out_lines.push(trimmed.to_string());
    }

    if !replaced {
        out_lines.push(parsed.raw_line);
    }

    write_authorized_keys_atomic(ssh_dir, &out_lines)?;
    Ok(list_authorized_keys_in(ssh_dir))
}

pub fn remove_authorized_key_in(ssh_dir: &Path, target_key_id: &str) -> Result<SshKeysResponse, String> {
    let needle = target_key_id.trim();
    if needle.is_empty() {
        return Err(String::from("缺少待移除的 keyId"));
    }
    let normalized_needle = parse_ssh_public_key_line(needle)
        .map(|k| k.key_id)
        .unwrap_or_else(|_| needle.to_string());

    let path = authorized_keys_path_in(ssh_dir);
    if !path.exists() {
        return Ok(SshKeysResponse { keys: Vec::new() });
    }
    let existing_text = fs::read_to_string(&path).unwrap_or_default();
    let mut out_lines: Vec<String> = Vec::new();

    for raw_line in existing_text.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with('#') {
            out_lines.push(raw_line.to_string());
            continue;
        }
        let line_id = parse_ssh_public_key_line(trimmed)
            .map(|k| k.key_id)
            .unwrap_or_else(|_| trimmed.to_string());
        if line_id == normalized_needle || trimmed == needle {
            continue;
        }
        out_lines.push(trimmed.to_string());
    }

    write_authorized_keys_atomic(ssh_dir, &out_lines)?;
    Ok(list_authorized_keys_in(ssh_dir))
}

pub fn handle_ssh_keys_action_in(
    ssh_dir: &Path,
    req: SshKeysActionRequest,
) -> Result<SshKeysResponse, String> {
    match req.action.as_str() {
        "add" => {
            let key = req
                .public_key
                .as_deref()
                .ok_or_else(|| String::from("缺少 publicKey 字段"))?;
            add_authorized_key_in(ssh_dir, key)
        }
        "remove" => {
            let target = req
                .key_id
                .as_deref()
                .or(req.public_key.as_deref())
                .ok_or_else(|| String::from("缺少 keyId 字段"))?;
            remove_authorized_key_in(ssh_dir, target)
        }
        other => Err(format!("不支持的 SSH 公钥操作：{other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_ED25519_A: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILM+syntheticKeyMaterialForUnitTestOnly00001 dev@macbook";
    const SAMPLE_ED25519_A_NEW_COMMENT: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILM+syntheticKeyMaterialForUnitTestOnly00001 work-laptop";
    const SAMPLE_RSA_B: &str =
        "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQDSyntheticRsaKeyMaterialForUnitTestOnly00002 user@desk";

    #[test]
    fn parses_valid_keys_and_rejects_malformed_inputs() {
        let parsed = parse_ssh_public_key_line(SAMPLE_ED25519_A).expect("valid ed25519");
        assert_eq!(parsed.key_type, "ssh-ed25519");
        assert_eq!(parsed.comment, "dev@macbook");
        assert!(parsed.key_preview.contains('…'));

        assert!(parse_ssh_public_key_line("").is_err());
        assert!(parse_ssh_public_key_line("ssh-dss AAAA1234").is_err());
        assert!(parse_ssh_public_key_line("ssh-ed25519 short").is_err());
        assert!(parse_ssh_public_key_line(&format!("{SAMPLE_ED25519_A}\n{SAMPLE_RSA_B}")).is_err());

        let tunnel_line = format!("{TUNNEL_ONLY_KEY_OPTIONS} {SAMPLE_ED25519_A}");
        let parsed_tunnel = parse_ssh_public_key_line(&tunnel_line).expect("valid tunnel key");
        assert!(parsed_tunnel.tunnel_only);
        assert_eq!(parsed_tunnel.key_type, "ssh-ed25519");
        assert_eq!(parsed_tunnel.raw_line, tunnel_line);
        assert_eq!(parsed_tunnel.key_id, parsed.key_id);

        // Legacy tunnel option without command="/bin/false" is normalized to the hardened form.
        let legacy_tunnel = format!("{LEGACY_TUNNEL_ONLY_KEY_OPTIONS} {SAMPLE_ED25519_A}");
        let parsed_legacy = parse_ssh_public_key_line(&legacy_tunnel).expect("legacy tunnel key");
        assert!(parsed_legacy.tunnel_only);
        assert_eq!(parsed_legacy.raw_line, tunnel_line);

        // Arbitrary options such as command="..." must be rejected.
        let bad_opts = format!(r#"command="/bin/sh" {SAMPLE_ED25519_A}"#);
        assert!(parse_ssh_public_key_line(&bad_opts).is_err());
    }

    #[test]
    fn deduplicates_adds_and_removes_keys_cleanly() {
        let temp = std::env::temp_dir().join(format!(
            "ydopen-ssh-keys-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&temp).unwrap();

        let added1 = add_authorized_key_in(&temp, SAMPLE_ED25519_A).unwrap();
        assert_eq!(added1.keys.len(), 1);
        assert_eq!(added1.keys[0].comment, "dev@macbook");

        // Re-adding the same key material updates comment without duplicating
        let added_dup = add_authorized_key_in(&temp, SAMPLE_ED25519_A_NEW_COMMENT).unwrap();
        assert_eq!(added_dup.keys.len(), 1);
        assert_eq!(added_dup.keys[0].comment, "work-laptop");

        let added2 = add_authorized_key_in(&temp, SAMPLE_RSA_B).unwrap();
        assert_eq!(added2.keys.len(), 2);
        assert_eq!(count_authorized_keys_in(&temp), 2);

        let mode = fs::metadata(temp.join("authorized_keys"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600);

        let after_remove = remove_authorized_key_in(&temp, &added1.keys[0].key_id).unwrap();
        assert_eq!(after_remove.keys.len(), 1);
        assert_eq!(after_remove.keys[0].key_type, "ssh-rsa");

        let _ = fs::remove_dir_all(&temp);
    }
}
