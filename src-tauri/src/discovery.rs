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
    #[test]
    fn announces_only_to_reachable_client_overlay_addresses() {
        let client = json!({"Self":{"DNSName":"studio.example.ts.net.","TailscaleIPs":["100.64.0.1"]}, "Peer":{
            "phone":{"OS":"iOS","Online":true,"DNSName":"phone.example.ts.net.","TailscaleIPs":["192.168.1.3","100.64.0.5"]},
            "laptop":{"OS":"macOS","Online":true,"DNSName":"book.example.ts.net.","TailscaleIPs":["100.64.0.6"]},
            "pixel":{"OS":"android","Online":true,"DNSName":"pixel.example.ts.net.","TailscaleIPs":["100.64.0.8"]},
            "offline":{"OS":"iOS","Online":false,"DNSName":"away.example.ts.net.","TailscaleIPs":["100.64.0.2"]},
            "expired":{"OS":"macOS","Online":true,"Expired":true,"DNSName":"old.example.ts.net.","TailscaleIPs":["100.64.0.9"]},
            "shared":{"OS":"android","Online":true,"ShareeNode":true,"DNSName":"guest.example.ts.net.","TailscaleIPs":["100.64.0.10"]},
            "blocked":{"OS":"iOS","Online":true,"DNSName":"closed.example.ts.net.","ShieldsUp":true,"TailscaleIPs":["100.64.0.3"]},
            "other":{"OS":"linux","Online":true,"DNSName":"server.example.ts.net.","TailscaleIPs":["100.64.0.4"]},
            "windows":{"OS":"windows","Online":true,"DNSName":"pc.example.ts.net.","TailscaleIPs":["100.64.0.11"]},
            "foreign":{"OS":"macOS","Online":true,"DNSName":"book.elsewhere.ts.net.","TailscaleIPs":["100.64.0.7"]},
            "outside":{"OS":"iOS","Online":true,"DNSName":"phone.example.ts.net.","TailscaleIPs":["198.51.100.2"]}
        }});
        let ad = Announcement::from_peers("https://studio.example.ts.net:8444", &client).unwrap();
        assert_eq!(
            ad.peers,
            vec![
                "100.64.0.5".parse::<IpAddr>().unwrap(),
                "100.64.0.6".parse::<IpAddr>().unwrap(),
                "100.64.0.8".parse::<IpAddr>().unwrap(),
            ]
        );
        assert_eq!(ad.payload, "fn-internet/1 https://studio.example.ts.net:8444");
    }
}
