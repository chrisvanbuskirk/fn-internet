// Runs before anything else loads. Tauri's own freezePrototype setting would also reach other people's
// pages in the Browser view, where it breaks sites such as YouTube, so only this window does it.
Object.freeze(Object.prototype);
