// Preloaded into the API process by test/helpers/server.ts.
// When the test harness closes the IPC channel, exit normally instead of being killed, so that V8
// writes its coverage data (NODE_V8_COVERAGE) and NeDB is not interrupted mid-write.
if (typeof process.send === 'function') {
  process.on('disconnect', () => process.exit(0));
}
