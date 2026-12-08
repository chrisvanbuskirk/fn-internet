import { CredentialStore } from '../../dist/core/credentials.js';

/** Makes a temporary library keep its keys in plain files, so a test that saves one needs no credential store. */
export function plainLibrary(root) {
  new CredentialStore(root).usePrivateFiles();
  return root;
}
