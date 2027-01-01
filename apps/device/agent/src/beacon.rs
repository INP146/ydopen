use crate::ssh;
use crate::system::read_wifi_ips;
use serde::Serialize;
use std::fs;
use std::net::{Ipv4Addr, SocketAddrV4, UdpSocket};

pub const BEACON_UDP_PORT: u16 = 19462;
pub const BEACON_SERVICE_TAG: &str = "ydopen-ssh";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WirelessBeaconPayload {
    v: u8,
    service: &'static str,
    ssh_port: u16,
    host_key_public: String,
    model: Option<String>,
    os_version: Option<String>,
}

fn read_device_model() -> Option<String> {
    let raw = fs::read_to_string("/proc/device-tree/model").ok()?;
    let cleaned = raw.trim_matches('\0').trim().to_string();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn read_os_version() -> Option<String> {
    let raw = fs::read_to_string("/Version").ok()?;
    for line in raw.lines() {
        if let Some(rest) = line.trim().strip_prefix("Version:") {
            let v = rest.trim().to_string();
            if !v.is_empty() {
                return Some(v);
            }
        }
    }
    None
}

/// Derives candidate LAN broadcast targets from detected IPv4 addresses
/// (subnet `/24` directed broadcast plus limited broadcast `255.255.255.255`).
pub(crate) fn collect_broadcast_targets(ips: &[String], port: u16) -> Vec<SocketAddrV4> {
    let mut targets: Vec<SocketAddrV4> = Vec::new();
    for ip_str in ips {
        if let Ok(ip) = ip_str.parse::<Ipv4Addr>() {
            let [a, b, c, _] = ip.octets();
            let directed = SocketAddrV4::new(Ipv4Addr::new(a, b, c, 255), port);
            if !targets.contains(&directed) {
                targets.push(directed);
            }
        }
    }
    let global = SocketAddrV4::new(Ipv4Addr::BROADCAST, port);
    if !targets.contains(&global) {
        targets.push(global);
    }
    targets
}

fn build_beacon_json(
    ssh_port: u16,
    host_key_public: String,
    model: Option<String>,
    os_version: Option<String>,
) -> Option<Vec<u8>> {
    let payload = WirelessBeaconPayload {
        v: 1,
        service: BEACON_SERVICE_TAG,
        ssh_port,
        host_key_public,
        model,
        os_version,
    };
    serde_json::to_vec(&payload).ok()
}

/// Sends a lightweight UDP discovery beacon when OpenSSH is actively listening on a Wi-Fi IP.
/// Exposes zero control surface (only public SSH port and host public key) and doubles as a
/// gentle outbound frame to keep the Wi-Fi radio and LAN ARP table fresh for incoming SSH.
pub fn maybe_broadcast_ssh_beacon() {
    let Some((ssh_port, host_key_public)) = ssh::read_beacon_ssh_info() else {
        return;
    };
    let ips = read_wifi_ips();
    if ips.is_empty() {
        return;
    }
    let Some(bytes) = build_beacon_json(
        ssh_port,
        host_key_public,
        read_device_model(),
        read_os_version(),
    ) else {
        return;
    };
    let Ok(sock) = UdpSocket::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0)) else {
        return;
    };
    if sock.set_broadcast(true).is_err() {
        return;
    }
    for target in collect_broadcast_targets(&ips, BEACON_UDP_PORT) {
        let _ = sock.send_to(&bytes, target);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collects_directed_and_global_broadcast_targets_without_duplicates() {
        let ips = vec![
            String::from("192.0.2.10"),
            String::from("192.0.2.25"),
            String::from("not-an-ip"),
        ];
        let targets = collect_broadcast_targets(&ips, BEACON_UDP_PORT);
        assert_eq!(
            targets,
            vec![
                SocketAddrV4::new(Ipv4Addr::new(192, 0, 2, 255), BEACON_UDP_PORT),
                SocketAddrV4::new(Ipv4Addr::BROADCAST, BEACON_UDP_PORT),
            ]
        );
    }

    #[test]
    fn serializes_compact_discovery_beacon_payload() {
        let bytes = build_beacon_json(
            22,
            String::from("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAISyntheticTestHostKey000001"),
            Some(String::from("cvitek,cv181x")),
            Some(String::from("4.61.0")),
        )
        .expect("beacon json");
        let text = String::from_utf8(bytes).expect("utf8");
        assert!(text.contains("\"service\":\"ydopen-ssh\""));
        assert!(text.contains("\"sshPort\":22"));
        assert!(text.contains("\"hostKeyPublic\":\"ssh-ed25519 "));
        assert!(text.len() < 512);
    }
}
