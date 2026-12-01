// This phone's secret for names added to a session without an account. The database stores only
// a hash of it; whoever holds the secret can take those names off a list again, so it never
// leaves this browser except in those calls.
// No imports: the command-line test runner loads this file on its own.
export const DEVICE_KEY = "calblue.sessions.device";

export function deviceSecretOk(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43,128}$/.test(value);
}

/**
 * get() returns the secret or null. ensure() returns it, making one first when there is none.
 * A browser that refuses storage still works: the names then last until the page is closed.
 */
export function createSessionDevice({ storage = null, random = null } = {}) {
  let memory = null;
  const read = () => {
    try { const stored = storage?.getItem(DEVICE_KEY); return deviceSecretOk(stored) ? stored : null; } catch { return null; }
  };
  return {
    get() { return read() || memory; },
    ensure() {
      const known = read() || memory;
      if (known) return known;
      const bytes = new Uint8Array(32);
      if (random) random(bytes); else globalThis.crypto.getRandomValues(bytes);
      memory = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      try { storage?.setItem(DEVICE_KEY, memory); } catch { /* this page only */ }
      return memory;
    },
  };
}

/** The device for the real page. Reading the page never throws. */
export function sessionDeviceFromPage(page = globalThis) {
  let storage = null;
  try { storage = page.localStorage || null; } catch { storage = null; }
  return createSessionDevice({ storage });
}
