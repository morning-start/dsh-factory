// Preload for npm's own CLI. npm's otplease() refuses web-2FA when stdin/stdout
// are pipes, even though the registry flow only needs a URL and polling. This
// shim makes npm take that path; --browser=false makes it print the URL instead
// of trying to launch a browser. The human still opens the URL and approves.
for (const stream of [process.stdin, process.stdout, process.stderr]) {
  if (stream.isTTY) continue
  try {
    Object.defineProperty(stream, 'isTTY', { value: true, configurable: true })
  } catch {
    stream.isTTY = true
  }
}
