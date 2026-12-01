export function deviceLogicTests(device, t) {
  function storage(initial = {}) {
    const values = new Map(Object.entries(initial));
    return { values, getItem: (key) => (values.has(key) ? values.get(key) : null),
      setItem: (key, value) => { values.set(key, String(value)); } };
  }
  const counting = (bytes) => { for (let index = 0; index < bytes.length; index += 1) bytes[index] = index; };

  t.test("a phone has no secret until it adds a name, then keeps the same one", () => {
    const browser = storage();
    const phone = device.createSessionDevice({ storage: browser, random: counting });
    t.equal(phone.get(), null);
    t.equal(browser.values.size, 0, "reading makes nothing");
    const secret = phone.ensure();
    t.equal(secret.length, 64);
    t.assert(/^[0-9a-f]{64}$/.test(secret), secret);
    t.assert(secret.startsWith("000102030405"), secret);
    t.equal(browser.values.get("calblue.sessions.device"), secret);
    t.equal(phone.ensure(), secret);
    t.equal(device.createSessionDevice({ storage: browser, random: () => { throw new Error("not needed"); } }).get(), secret);
    t.equal(device.DEVICE_KEY, "calblue.sessions.device");
  });

  t.test("a stored value that is not a secret is ignored and replaced", () => {
    for (const bad of ["", "short", "has spaces " + "a".repeat(50), "a".repeat(200)]) {
      const browser = storage({ "calblue.sessions.device": bad });
      const phone = device.createSessionDevice({ storage: browser, random: counting });
      t.equal(phone.get(), null, bad.slice(0, 12));
      t.equal(phone.ensure().length, 64);
    }
    t.equal(device.deviceSecretOk("a".repeat(43)), true);
    t.equal(device.deviceSecretOk("a".repeat(42)), false);
    t.equal(device.deviceSecretOk(null), false);
  });

  t.test("a browser that refuses storage keeps the secret for this page only", () => {
    const refusing = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); } };
    const phone = device.createSessionDevice({ storage: refusing, random: counting });
    t.equal(phone.get(), null);
    const secret = phone.ensure();
    t.equal(phone.get(), secret);
    t.equal(device.createSessionDevice({ storage: null, random: counting }).ensure(), secret);
    const hostile = { get localStorage() { throw new Error("denied"); } };
    t.equal(device.sessionDeviceFromPage(hostile).get(), null);
  });
}
