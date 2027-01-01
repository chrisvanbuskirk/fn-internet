//! A client cannot list another app's VPN peers. The sharing host already knows its tailnet peers.
//! Send only its Serve origin, to the app's UDP port on online iOS, macOS, and Android peers. Never bind a new server.
use serde_json::Value;
use std::net::{IpAddr, SocketAddr, UdpSocket};

const PORT: u16 = 4318;
const BATCH: usize = 32;

fn overlay(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => ip.octets()[0] == 100 && (64..128).contains(&ip.octets()[1]),
        IpAddr::V6(ip) => ip.segments()[..3] == [0xfd7a, 0x115c, 0xa1e0],
    }
}

fn supported_peer_os(os: Option<&str>) -> bool {
    os.is_some_and(|os| {
        os.eq_ignore_ascii_case("iOS")
            || os.eq_ignore_ascii_case("macOS")
            || os.eq_ignore_ascii_case("android")
    })
}

fn addresses(node: &Value) -> impl Iterator<Item = IpAddr> + '_ {
    node["TailscaleIPs"].as_array().into_iter().flatten()
        .filter_map(|value| value.as_str()?.parse().ok()).filter(|ip| overlay(*ip))
}

pub struct Announcement {
    payload: String,
    local: Vec<IpAddr>,
    peers: Vec<IpAddr>,
}

impl Announcement {
    pub fn from_peers(origin: &str, client: &Value) -> Option<Self> {
        let (_, tailnet) = client["Self"]["DNSName"].as_str()?.trim_end_matches('.').split_once('.')?;
        let local: Vec<_> = addresses(&client["Self"]).collect();
        let mut peers: Vec<_> = client["Peer"].as_object()?.values()
            .filter(|peer| supported_peer_os(peer["OS"].as_str()) && peer["Online"] == true && peer["Expired"] != true && peer["ShieldsUp"] != true)
            .filter(|peer| peer["ShareeNode"] != true && peer["DNSName"].as_str()
                .and_then(|name| name.trim_end_matches('.').split_once('.'))
                .is_some_and(|(_, suffix)| suffix.eq_ignore_ascii_case(tailnet)))
            .filter_map(|peer| addresses(peer).filter(|ip| local.iter().any(|own| own.is_ipv4() == ip.is_ipv4()))
                .min_by_key(|ip| !ip.is_ipv4()))
            .collect();
        peers.sort_unstable();
        peers.dedup();
        if peers.is_empty() { return None; }
        Some(Self { payload: format!("fn-internet/1 {origin}"), local, peers })
    }

    pub fn send(&self, cursor: &mut usize) {
        let count = self.peers.len().min(BATCH);
        let targets = self.peers.iter().cycle().skip(*cursor % self.peers.len()).take(count);
        for local in &self.local {
            let Ok(socket) = UdpSocket::bind(SocketAddr::new(*local, 0)) else { continue };
            for target in targets.clone().filter(|target| target.is_ipv4() == local.is_ipv4()) {
                let _ = socket.send_to(self.payload.as_bytes(), SocketAddr::new(*target, PORT));
            }
        }
        *cursor = (*cursor + count) % self.peers.len();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// `src/core/tailnet.ts` does this for a server that runs by itself, and reads the same file, so the two can't come apart.
    #[test]
    fn announces_only_to_reachable_client_overlay_addresses() {
        let fixture: Value = serde_json::from_str(include_str!("../../test/fixtures/tailnet-announcements.json")).unwrap();
        for case in fixture["cases"].as_array().unwrap() {
            let mut client = fixture["status"].clone();
            for (key, value) in case["status"].as_object().unwrap() {
                client[key] = value.clone();
            }
            let origin = case["origin"].as_str().unwrap();
            let port = url::Url::parse(origin).unwrap().port_or_known_default().unwrap();
            let local_port = fixture["localPort"].as_u64().unwrap() as u16;
            let found = crate::tailscale::announcement(origin, port, local_port, &client, &case["serve"]);
            let peers = found.as_ref().map(|ad| ad.peers.iter().map(IpAddr::to_string).collect::<Vec<_>>());
            assert_eq!(json!(peers), case["peers"], "{}", case["name"]);
            if let Some(ad) = found {
                assert_eq!(ad.payload, format!("fn-internet/1 {origin}"));
            }
        }
    }
}
