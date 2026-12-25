// Loaded before the test runner, and inherited by everything it starts. Tests must never reach a real credential store
// or make unrequested outbound article fetches during synthetic feed syncs.
process.env.FN_INTERNET_NO_OS_STORE = '1';
process.env.FN_INTERNET_NO_AUTO_ARTICLE_FETCH = '1';
