import Darwin
import Foundation

/// Listen only on this phone's Tailscale tunnel addresses. No multicast or address-range probing.
@MainActor
final class TailnetDiscovery {
    static let port: UInt16 = 4318
    private var sockets: [String: DispatchSourceRead] = [:]
    private var onHint: (@MainActor (ServerOrigin, String) -> Void)?

    static func isOverlay(_ address: String) -> Bool {
        var v4 = in_addr()
        if inet_pton(AF_INET, address, &v4) == 1 {
            return UInt32(bigEndian: v4.s_addr) & 0xffc00000 == 0x64400000
        }
        var v6 = in6_addr()
        return inet_pton(AF_INET6, address, &v6) == 1 && withUnsafeBytes(of: &v6) { $0.starts(with: [0xfd,0x7a,0x11,0x5c,0xa1,0xe0]) }
    }

    nonisolated private static func numeric(_ ptr: UnsafePointer<sockaddr>) -> String? {
        var buffer = [CChar](repeating: 0, count: Int(NI_MAXHOST))
        guard getnameinfo(ptr, socklen_t(ptr.pointee.sa_len), &buffer, socklen_t(buffer.count), nil, 0, NI_NUMERICHOST) == 0 else { return nil }
        return buffer.withUnsafeBufferPointer { String(cString: $0.baseAddress!) }
    }

    private static func interfaces() -> [String: Data] {
        var head: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&head) == 0 else { return [:] }
        defer { freeifaddrs(head) }
        var found: [String: Data] = [:]
        var next = head
        while let ptr = next {
            let entry = ptr.pointee
            next = entry.ifa_next
            guard String(cString: entry.ifa_name).hasPrefix("utun"),
                  let sa = entry.ifa_addr, [AF_INET, AF_INET6].contains(Int32(sa.pointee.sa_family)),
                  let key = numeric(UnsafePointer(sa)), isOverlay(key) else { continue }
            found[key] = Data(bytes: sa, count: Int(sa.pointee.sa_len))
        }
        return found
    }

    /// Compare the advertised host's MagicDNS answers with the tailnet address the packet came from.
    nonisolated static func matchesDNS(_ server: ServerOrigin, peer: String) -> Bool {
        var results: UnsafeMutablePointer<addrinfo>?
        guard let host = server.url.host(), getaddrinfo(host, nil, nil, &results) == 0 else { return false }
        defer { freeaddrinfo(results) }
        var entry = results
        while let address = entry {
            if let ptr = address.pointee.ai_addr, numeric(UnsafePointer(ptr)) == peer { return true }
            entry = address.pointee.ai_next
        }
        return false
    }

    static func announcement(_ data: Data, from peer: String) -> ServerOrigin? {
        let prefix = "fn-internet/1 "
        guard isOverlay(peer), data.count <= 200, let text = String(data: data, encoding: .utf8), text.hasPrefix(prefix) else { return nil }
        return ServerOrigin(String(text.dropFirst(prefix.count)))
    }

    @discardableResult
    func update(onHint: @escaping @MainActor (ServerOrigin, String) -> Void) -> Bool {
        self.onHint = onHint
        let addresses = Self.interfaces()
        for key in sockets.keys.filter({ addresses[$0] == nil }) { sockets.removeValue(forKey: key)?.cancel() }
        for (key, data) in addresses where sockets[key] == nil {
            var storage = sockaddr_storage()
            _ = withUnsafeMutableBytes(of: &storage) { destination in data.copyBytes(to: destination) }
            let family = Int32(storage.ss_family)
            let fd = socket(family, SOCK_DGRAM, IPPROTO_UDP)
            guard fd >= 0 else { continue }
            let bound = withUnsafeMutablePointer(to: &storage) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { addr in
                    if family == AF_INET {
                        addr.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee.sin_port = Self.port.bigEndian }
                    } else {
                        addr.withMemoryRebound(to: sockaddr_in6.self, capacity: 1) { $0.pointee.sin6_port = Self.port.bigEndian }
                    }
                    return bind(fd, addr, socklen_t(addr.pointee.sa_len))
                }
            }
            guard bound == 0, fcntl(fd, F_SETFL, O_NONBLOCK) == 0 else { close(fd); continue }
            let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: .main)
            source.setEventHandler { [weak self] in
                var sender = sockaddr_storage()
                var size = socklen_t(MemoryLayout<sockaddr_storage>.size)
                var bytes = [UInt8](repeating: 0, count: 201)
                let peer: String? = withUnsafeMutablePointer(to: &sender) { ptr in
                    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { remote in
                        let count = recvfrom(fd, &bytes, bytes.count, 0, remote, &size)
                        guard count > 0 && count < bytes.count else { return nil }
                        bytes.removeSubrange(count...)
                        return Self.numeric(UnsafePointer(remote))
                    }
                }
                if let peer, let server = Self.announcement(Data(bytes), from: peer) {
                    self?.deliverHint(server, peer: peer)
                }
            }
            source.setCancelHandler { close(fd) }
            sockets[key] = source
            source.resume()
        }
        return !sockets.isEmpty
    }

    func deliverHint(_ server: ServerOrigin, peer: String) {
        onHint?(server, peer)
    }

    func stop() {
        onHint = nil
        for socket in sockets.values { socket.cancel() }
        sockets.removeAll()
    }
}
