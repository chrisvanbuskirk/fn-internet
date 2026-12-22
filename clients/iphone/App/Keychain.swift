import Foundation
import Security

protocol GrantStore {
    func load() throws -> Grant?
    func save(_ grant: Grant) throws
    func remove() throws
}

protocol KeychainBackend {
    func copyMatching(_ query: [String: Any]) -> (OSStatus, Any?)
    func add(_ query: [String: Any]) -> (OSStatus, Any?)
    func update(_ query: [String: Any], attributes: [String: Any]) -> OSStatus
    func delete(_ query: [String: Any]) -> OSStatus
}

struct SystemKeychainBackend: KeychainBackend {
    func copyMatching(_ query: [String: Any]) -> (OSStatus, Any?) {
        var value: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &value)
        return (status, value)
    }

    func add(_ query: [String: Any]) -> (OSStatus, Any?) {
        var value: CFTypeRef?
        let status = SecItemAdd(query as CFDictionary, &value)
        return (status, value)
    }

    func update(_ query: [String: Any], attributes: [String: Any]) -> OSStatus {
        SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
    }

    func delete(_ query: [String: Any]) -> OSStatus {
        SecItemDelete(query as CFDictionary)
    }
}

struct PhoneKeychain: GrantStore {
    static let sharedAccessGroupSuffix = ".com.fninternet.reader.shared"
    private let backend: any KeychainBackend

    init(backend: any KeychainBackend = SystemKeychainBackend()) {
        self.backend = backend
    }

    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "com.fninternet.reader.library",
         kSecAttrAccount as String: "device", kSecAttrSynchronizable as String: false]
    }

    func load() throws -> Grant? {
        var lookup = query
        lookup[kSecReturnData as String] = true
        lookup[kSecReturnAttributes as String] = true
        let (result, value) = backend.copyMatching(lookup)
        if result == errSecItemNotFound { return nil }
        guard result == errSecSuccess,
              let dict = value as? [String: Any],
              let data = dict[kSecValueData as String] as? Data,
              let grant = try? JSONDecoder().decode(Grant.self, from: data),
              ServerOrigin(grant.origin) != nil else { throw ReaderError.storage }
        // Migrate legacy app-private Keychain items into the shared access group (the first group in entitlements)
        // so the iOS Share Extension can read the paired grant without requiring a new sign-in.
        if let group = dict[kSecAttrAccessGroup as String] as? String,
           !group.hasSuffix(Self.sharedAccessGroupSuffix) {
            try? migrateToDefaultGroup(data: data, legacyGroup: group)
        }
        return grant
    }

    func save(_ grant: Grant) throws {
        let data = try JSONEncoder().encode(grant)
        let values: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]

        // Add into the default (shared) access group first so a Keychain write failure never deletes an existing grant.
        var addQuery = query.merging(values) { _, new in new }
        addQuery[kSecReturnAttributes as String] = true
        let (added, addedValue) = backend.add(addQuery)
        if added == errSecSuccess {
            let addedGroup = (addedValue as? [String: Any])?[kSecAttrAccessGroup as String] as? String
            removeLegacyCopies(keepingGroup: addedGroup)
            return
        }
        guard added == errSecDuplicateItem else { throw ReaderError.storage }

        // An item already exists in the default group: update it in place, then clean up any legacy copies only after success.
        var updateQuery = query
        var legacyGroups: [String] = []
        let existingGroups = matchingAccessGroups()
        if let sharedGroup = existingGroups.first(where: { $0.hasSuffix(Self.sharedAccessGroupSuffix) }) {
            updateQuery[kSecAttrAccessGroup as String] = sharedGroup
            legacyGroups = existingGroups.filter { $0 != sharedGroup }
        }
        let updated = backend.update(updateQuery, attributes: values)
        guard updated == errSecSuccess else { throw ReaderError.storage }
        for legacyGroup in legacyGroups {
            var deleteLegacy = query
            deleteLegacy[kSecAttrAccessGroup as String] = legacyGroup
            _ = backend.delete(deleteLegacy)
        }
    }

    func remove() throws {
        let result = backend.delete(query)
        guard result == errSecSuccess || result == errSecItemNotFound else { throw ReaderError.storage }
    }

    private func matchingAccessGroups() -> [String] {
        var lookup = query
        lookup[kSecReturnAttributes as String] = true
        lookup[kSecMatchLimit as String] = kSecMatchLimitAll
        let (status, result) = backend.copyMatching(lookup)
        guard status == errSecSuccess else { return [] }
        if let entries = result as? [[String: Any]] {
            return entries.compactMap { $0[kSecAttrAccessGroup as String] as? String }
        }
        if let entry = result as? [String: Any], let group = entry[kSecAttrAccessGroup as String] as? String {
            return [group]
        }
        return []
    }

    private func removeLegacyCopies(keepingGroup: String?) {
        let groups = matchingAccessGroups()
        let toDelete: [String]
        if let keepingGroup {
            toDelete = groups.filter { $0 != keepingGroup }
        } else if groups.contains(where: { $0.hasSuffix(Self.sharedAccessGroupSuffix) }) {
            toDelete = groups.filter { !$0.hasSuffix(Self.sharedAccessGroupSuffix) }
        } else {
            return
        }
        for legacyGroup in toDelete {
            var deleteLegacy = query
            deleteLegacy[kSecAttrAccessGroup as String] = legacyGroup
            _ = backend.delete(deleteLegacy)
        }
    }

    private func migrateToDefaultGroup(data: Data, legacyGroup: String) throws {
        var deleteLegacy = query
        deleteLegacy[kSecAttrAccessGroup as String] = legacyGroup
        let values: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        let (added, _) = backend.add(query.merging(values) { _, new in new })
        if added == errSecSuccess || added == errSecDuplicateItem {
            _ = backend.delete(deleteLegacy)
        }
    }
}
