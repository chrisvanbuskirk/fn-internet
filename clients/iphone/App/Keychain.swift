import Foundation
import Security

protocol GrantStore {
    func load() throws -> Grant?
    func save(_ grant: Grant) throws
    func remove() throws
}

struct PhoneKeychain: GrantStore {
    static let sharedAccessGroupSuffix = ".com.fninternet.reader.shared"

    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "com.fninternet.reader.library",
         kSecAttrAccount as String: "device", kSecAttrSynchronizable as String: false]
    }

    func load() throws -> Grant? {
        var lookup = query
        lookup[kSecReturnData as String] = true
        lookup[kSecReturnAttributes as String] = true
        var value: CFTypeRef?
        let result = SecItemCopyMatching(lookup as CFDictionary, &value)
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
        let values: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        // Write into the default (shared) access group by replacing any prior copy across groups.
        SecItemDelete(query as CFDictionary)
        let result = SecItemAdd(query.merging(values) { _, new in new } as CFDictionary, nil)
        guard result == errSecSuccess else { throw ReaderError.storage }
    }

    func remove() throws {
        let result = SecItemDelete(query as CFDictionary)
        guard result == errSecSuccess || result == errSecItemNotFound else { throw ReaderError.storage }
    }

    private func migrateToDefaultGroup(data: Data, legacyGroup: String) throws {
        var deleteLegacy = query
        deleteLegacy[kSecAttrAccessGroup as String] = legacyGroup
        let values: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        let added = SecItemAdd(query.merging(values) { _, new in new } as CFDictionary, nil)
        if added == errSecSuccess || added == errSecDuplicateItem {
            SecItemDelete(deleteLegacy as CFDictionary)
        }
    }
}
