// Loaded before the test runner, and inherited by everything it starts. Tests must never reach a real credential store.
process.env.FN_INTERNET_NO_OS_STORE = '1';
