export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { ensureBackgroundWorkerStarted } = await import("./lib/background-worker");
    ensureBackgroundWorkerStarted();
  }
}
