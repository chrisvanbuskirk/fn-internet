import Foundation

struct HTTPReply: Sendable {
    let status: Int
    let body: Data
    let etag: String?
    init(status: Int, body: Data, etag: String? = nil) {
        self.status = status
        self.body = body
        self.etag = etag
    }
    func decoded<T: Decodable>(_ type: T.Type) throws -> T {
        guard (200..<300).contains(status) else { throw ReaderError.unavailable }
        do { return try JSONDecoder().decode(type, from: body) }
        catch { throw ReaderError.response }
    }
}

protocol HTTPClient: Sendable {
    func send(_ request: URLRequest, limit: Int) async throws -> HTTPReply
    func streamLines(_ request: URLRequest, onLine: @Sendable (String) async -> Void) async throws -> HTTPReply
}

extension HTTPClient {
    func streamLines(_ request: URLRequest, onLine: @Sendable (String) async -> Void) async throws -> HTTPReply {
        let reply = try await send(request, limit: 8 * 1024 * 1024)
        if reply.status == 200, let text = String(data: reply.body, encoding: .utf8) {
            for line in text.split(separator: "\n", omittingEmptySubsequences: true) {
                await onLine(String(line))
            }
            return HTTPReply(status: 200, body: Data(), etag: reply.etag)
        }
        return reply
    }
}

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

final class PrivateHTTP: HTTPClient {
    private let session: URLSession
    private let streamSession: URLSession

    init() {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 20
        config.timeoutIntervalForResource = 45
        session = URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)

        let streamConfig = URLSessionConfiguration.ephemeral
        streamConfig.urlCache = nil
        streamConfig.urlCredentialStorage = nil
        streamConfig.httpCookieStorage = nil
        streamConfig.httpShouldSetCookies = false
        streamConfig.requestCachePolicy = .reloadIgnoringLocalCacheData
        streamConfig.timeoutIntervalForRequest = 300
        streamConfig.timeoutIntervalForResource = 600
        streamSession = URLSession(configuration: streamConfig, delegate: NoRedirects(), delegateQueue: nil)
    }

    func invalidate() {
        session.finishTasksAndInvalidate()
        streamSession.finishTasksAndInvalidate()
    }

    deinit {
        session.finishTasksAndInvalidate()
        streamSession.finishTasksAndInvalidate()
    }

    func send(_ request: URLRequest, limit: Int) async throws -> HTTPReply {
        let (stream, response) = try await session.bytes(for: request)
        defer { stream.task.cancel() }
        guard let http = response as? HTTPURLResponse, http.url == request.url,
              response.expectedContentLength <= Int64(limit) else { throw ReaderError.response }
        var data = Data()
        for try await byte in stream {
            guard data.count < limit else { throw ReaderError.response }
            data.append(byte)
        }
        return HTTPReply(status: http.statusCode, body: data, etag: http.value(forHTTPHeaderField: "ETag"))
    }

    func streamLines(_ request: URLRequest, onLine: @Sendable (String) async -> Void) async throws -> HTTPReply {
        let (stream, response) = try await streamSession.bytes(for: request)
        defer { stream.task.cancel() }
        guard let http = response as? HTTPURLResponse, http.url == request.url else { throw ReaderError.response }
        if http.statusCode != 200 {
            var data = Data()
            for try await byte in stream {
                guard data.count < 64 * 1024 else { break }
                data.append(byte)
            }
            return HTTPReply(status: http.statusCode, body: data, etag: http.value(forHTTPHeaderField: "ETag"))
        }
        var lineBuffer = Data()
        for try await byte in stream {
            if byte == 0x0A { // '\n'
                if !lineBuffer.isEmpty, let line = String(data: lineBuffer, encoding: .utf8) {
                    await onLine(line)
                }
                lineBuffer.removeAll(keepingCapacity: true)
            } else {
                guard lineBuffer.count < 2 * 1024 * 1024 else { throw ReaderError.response }
                lineBuffer.append(byte)
            }
        }
        if !lineBuffer.isEmpty, let line = String(data: lineBuffer, encoding: .utf8) {
            await onLine(line)
        }
        return HTTPReply(status: 200, body: Data(), etag: http.value(forHTTPHeaderField: "ETag"))
    }
}
