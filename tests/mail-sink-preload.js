// Test process only: outbound fetch is forced to a loopback mail sink.
const originalFetch = globalThis.fetch;
const sink = new URL(process.env.SNA_TEST_MAIL_SINK);
if (sink.hostname !== '127.0.0.1') throw Error('Local mail sink required');
globalThis.fetch = (_url, options) => originalFetch(sink, options);
