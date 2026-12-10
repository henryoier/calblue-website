export function identityLogicTests(identity, t) {
  const validate = (values, options = {}) => identity.validateIdentity(values, { today: "2026-09-17", ...options });
  const creation = (values = {}, options = {}) => validate({ display_name: "Member", ...values }, { creating: true, ...options });

  t.test("identity date helper returns a UTC calendar date", () => {
    t.equal(identity.identityToday(), new Date().toISOString().slice(0, 10));
    t.assert(/^\d{4}-\d{2}-\d{2}$/.test(identity.identityToday()));
  });

  t.test("identity creation supplies conservative defaults and trims names", () => {
    const result = creation({ display_name: "  Member 中文  ", legal_name: "  Legal name  " });
    t.equal(Object.keys(result.errors).length, 0);
    t.equal(result.data.display_name, "Member 中文");
    t.equal(result.data.legal_name, "Legal name");
    t.equal(result.data.is_public, false);
    t.equal(result.data.preferred_number, null);
    t.equal(result.data.date_of_birth, null);
    t.equal(result.data.medical_notes, null);
    t.equal(result.data.default_positions.length, 0);
  });

  t.test("identity display names are required text with a documented length bound", () => {
    for (const display_name of [undefined, null, "", "  ", 0, {}, "x".repeat(101), "A\nB"]) {
      t.assert(Boolean(creation({ display_name }).errors.display_name));
    }
    t.equal(Object.keys(creation({ display_name: "x".repeat(100) }).errors).length, 0);
    t.equal(identity.IDENTITY_LIMITS.display_name, 100);
  });

  t.test("identity optional text clears to null but omitted edit fields are preserved", () => {
    const result = validate({ display_name: "Member", legal_name: " ", medical_notes: null });
    t.equal(result.data.legal_name, null);
    t.equal(result.data.medical_notes, null);
    for (const field of ["jersey_size", "emergency_contact_name", "emergency_contact_phone",
      "date_of_birth", "default_positions", "preferred_number", "is_public"]) {
      t.assert(!Object.prototype.hasOwnProperty.call(result.data, field));
    }
  });

  t.test("identity text limits and multiline medical notes are validated without echoing input", () => {
    for (const field of ["legal_name", "jersey_size", "emergency_contact_name", "emergency_contact_phone", "medical_notes"]) {
      const value = "SENSITIVE".repeat(identity.IDENTITY_LIMITS[field]);
      const result = creation({ [field]: value });
      t.assert(Boolean(result.errors[field]));
      t.assert(!JSON.stringify(result.errors).includes("SENSITIVE"));
      t.assert(Boolean(creation({ [field]: {} }).errors[field]));
      t.assert(Boolean(creation({ [field]: "a\u0000b" }).errors[field]));
    }
    t.equal(creation({ medical_notes: "First line\nSecond\tline" }).data.medical_notes, "First line\nSecond\tline");
  });

  t.test("identity preferred number preserves zero, accepts 99 and clears blanks", () => {
    for (const preferred_number of [0, "0", "00", " 0 "]) t.equal(creation({ preferred_number }).data.preferred_number, 0);
    for (const preferred_number of [99, "99"]) t.equal(creation({ preferred_number }).data.preferred_number, 99);
    for (const preferred_number of [null, undefined, "", "  "]) t.equal(creation({ preferred_number }).data.preferred_number, null);
  });

  t.test("identity preferred number rejects fractions, coercion and out-of-range values", () => {
    for (const preferred_number of [-1, 100, 1.5, NaN, Infinity, "1.5", "99.0", "1e1", "0x10", "+1", "-1", "100", true, []]) {
      t.assert(Boolean(creation({ preferred_number }).errors.preferred_number), "invalid preferred number accepted");
    }
  });

  t.test("identity positions accept comma input or strings and trim/deduplicate without guessing vocabulary", () => {
    const array = [" CM ", "GK", "CM", "", "Custom position"];
    const result = creation({ default_positions: array });
    t.equal(JSON.stringify(result.data.default_positions), JSON.stringify(["CM", "GK", "Custom position"]));
    t.equal(array[0], " CM ");
    t.equal(JSON.stringify(creation({ default_positions: " CM, GK, , CM " }).data.default_positions), '["CM","GK"]');
    t.equal(creation({ default_positions: " , " }).data.default_positions.length, 0);
  });

  t.test("identity positions reject mixed types, excessive counts and overlong entries", () => {
    for (const default_positions of [true, {}, ["CM", 1], [null], ["x".repeat(21)], ["C\nM"],
      Array.from({ length: 13 }, (_, index) => "P" + index)]) {
      t.assert(Boolean(creation({ default_positions }).errors.default_positions));
    }
  });

  t.test("identity public opt-in accepts only literal booleans", () => {
    t.equal(creation({ is_public: true }).data.is_public, true);
    t.equal(creation({ is_public: false }).data.is_public, false);
    for (const is_public of ["true", "false", 1, 0, null, undefined, [], {}]) {
      t.assert(Boolean(creation({ is_public }).errors.is_public));
    }
  });

  t.test("identity dates reject invalid calendars, invalid year zero and future days", () => {
    for (const date_of_birth of ["2026-02-29", "2026-04-31", "2026-13-01", "2026-00-01", "2026-01-00",
      "0000-01-01", "2026-9-17", "2026-09-18", "2026-09-17T00:00:00Z", {}, 20000101]) {
      t.assert(Boolean(creation({ date_of_birth }, { kind: "child" }).errors.date_of_birth));
    }
    t.equal(creation({ date_of_birth: "2024-02-29" }, { kind: "child" }).data.date_of_birth, "2024-02-29");
    t.equal(creation({ date_of_birth: "2026-09-17" }, { kind: "child" }).data.date_of_birth, "2026-09-17");
    t.assert(Boolean(creation({ date_of_birth: "2000-01-01" }, { today: "invalid" }).errors.date_of_birth));
  });

  t.test("identity known minors cannot self-create but guardians can create their identity", () => {
    t.assert(Boolean(creation({ date_of_birth: "2008-09-18" }).errors.date_of_birth));
    t.equal(creation({ date_of_birth: "2008-09-17" }).data.date_of_birth, "2008-09-17");
    t.equal(creation({ date_of_birth: "2016-09-17" }, { kind: "child" }).data.date_of_birth, "2016-09-17");
    t.equal(creation({ date_of_birth: "2000-01-01" }, { kind: "child" }).data.date_of_birth, "2000-01-01");
  });

  t.test("identity leap-day adulthood matches calendar cutoff rather than Date rollover", () => {
    t.assert(Boolean(creation({ date_of_birth: "2008-02-29" }, { today: "2026-02-28" }).errors.date_of_birth));
    t.equal(creation({ date_of_birth: "2008-02-29" }, { today: "2026-03-01" }).data.date_of_birth, "2008-02-29");
    t.equal(creation({ date_of_birth: "2006-02-28" }, { today: "2024-02-29" }).data.date_of_birth, "2006-02-28");
  });

  t.test("identity DOB can be corrected on an update: checked when it is sent, left alone when it is not", () => {
    const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
    const untouched = validate({ display_name: "Member" });
    t.equal(Object.keys(untouched.errors).length, 0);
    t.assert(!has(untouched.data, "date_of_birth"), "a date that is not sent is not changed");
    t.equal(validate({ display_name: "Member", date_of_birth: "2000-01-01" }).data.date_of_birth, "2000-01-01");
    t.equal(validate({ display_name: "Member", date_of_birth: " 2000-01-01 " }).data.date_of_birth, "2000-01-01");
    // A date can be taken away, and one can be filled in where there was none.
    for (const blank of [null, ""]) {
      const result = validate({ display_name: "Member", date_of_birth: blank });
      t.equal(Object.keys(result.errors).length, 0);
      t.equal(result.data.date_of_birth, null);
    }
    // The same checks as when an identity is created.
    for (const date_of_birth of ["2026-02-29", "2026-09-18", "2026-9-17", {}, 20000101]) {
      const result = validate({ display_name: "Member", date_of_birth }, { kind: "child" });
      t.assert(Boolean(result.errors.date_of_birth), String(date_of_birth));
      t.assert(!has(result.data, "date_of_birth"));
    }
    t.assert(Boolean(validate({ display_name: "Member", date_of_birth: "2000-01-01" }, { today: "invalid" }).errors.date_of_birth));
  });

  t.test("identity DOB on an update: one's own identity stays an adult's, a child's may be a minor's", () => {
    const update = (date_of_birth, options) => validate({ display_name: "Member", date_of_birth }, options);
    t.assert(Boolean(update("2008-09-18").errors.date_of_birth), "one day short of eighteen");
    t.assert(Boolean(update("2008-09-18", { kind: "self" }).errors.date_of_birth));
    t.equal(update("2008-09-17").data.date_of_birth, "2008-09-17", "eighteen today");
    t.equal(update("2016-09-17", { kind: "child" }).data.date_of_birth, "2016-09-17");
    t.equal(update("2000-01-01", { kind: "child" }).data.date_of_birth, "2000-01-01");
    // Whose identity it is must be said to get the child's rule.
    t.assert(Boolean(update("2016-09-17", { kind: "somebody" }).errors.date_of_birth));
  });

  // A picture as the page makes one: a JPEG as a data address. The letters stand for its bytes.
  const picture = (length = 400, letter = "A") => "data:image/jpeg;base64," + letter.repeat(length - 23);

  t.test("identity picture: a small JPEG as a data address, and nothing else", () => {
    t.equal(identity.identityPicture(picture()), picture());
    t.equal(identity.identityPicture(picture(12000)), picture(12000), "as long as the club's records allow");
    t.equal(identity.identityPicture("data:image/jpeg;base64,/9j/4AAQSkZJRg=="), "data:image/jpeg;base64,/9j/4AAQSkZJRg==");
    t.equal(identity.IDENTITY_LIMITS.avatar, 12000);
    for (const other of [picture(12001), "data:image/png;base64,AAAA", "data:image/svg+xml;base64,AAAA", "data:image/jpeg;base64,",
      "data:image/jpeg;base64,AA AA", "data:image/jpeg;base64,AA\nAA", "data:image/jpeg;base64,AA===", "data:image/jpeg,AAAA",
      "DATA:image/jpeg;base64,AAAA", " data:image/jpeg;base64,AAAA", "data:image/jpeg;base64,AAAA\n", "data:text/html;base64,AAAA",
      "javascript:alert(1)", "https://photos.example.invalid/custom.jpg", "", null, undefined, 7, {}, ["data:image/jpeg;base64,AAAA"]]) {
      t.equal(identity.identityPicture(other), null, String(other).slice(0, 40));
    }
  });

  t.test("identity picture on a form: kept when it is one, cleared when empty, refused otherwise, left alone when not sent", () => {
    t.equal(creation({ avatar: picture() }).data.avatar, picture());
    t.equal(creation().data.avatar, null, "a new identity has none unless one was chosen");
    t.equal(creation({ avatar: "" }).data.avatar, null);
    t.equal(creation({ avatar: null }).data.avatar, null);
    for (const other of [picture(12001), "data:image/png;base64,AAAA", "https://photos.example.invalid/custom.jpg", 7, {}]) {
      const result = creation({ avatar: other });
      t.assert(Boolean(result.errors.avatar), String(other).slice(0, 40));
      t.assert(!Object.prototype.hasOwnProperty.call(result.data, "avatar"));
    }
    const untouched = validate({ display_name: "Member" });
    t.assert(!Object.prototype.hasOwnProperty.call(untouched.data, "avatar"), "an update that does not send it leaves it alone");
    t.equal(validate({ display_name: "Member", avatar: picture(500, "B") }).data.avatar, picture(500, "B"));
    t.equal(validate({ display_name: "Member", avatar: null }).data.avatar, null, "sent as nothing, it is taken away");
  });

  t.test("identity Chinese name and WeChat ID: optional, trimmed, one line, 40 characters", () => {
    for (const field of ["chinese_name", "wechat_id"]) {
      t.equal(creation({ [field]: "  示例  " }).data[field], "示例");
      t.equal(creation().data[field], null);
      t.equal(creation({ [field]: "   " }).data[field], null, "only spaces is nothing");
      t.equal(creation({ [field]: "名".repeat(40) }).data[field], "名".repeat(40));
      // Counted in characters: a character stored as two halves is one.
      t.equal(creation({ [field]: "𠮷".repeat(40) }).data[field], "𠮷".repeat(40));
      for (const bad of ["名".repeat(41), "𠮷".repeat(41), "two\nlines", "tab\tbed", "bell\u0007", "next\u0085line", 7, {}, ["示例"]]) {
        t.assert(Boolean(creation({ [field]: bad }).errors[field]), `${field}: ${String(bad).slice(0, 12)}`);
      }
      t.assert(!Object.prototype.hasOwnProperty.call(validate({ display_name: "Member" }).data, field));
      t.equal(validate({ display_name: "Member", [field]: "" }).data[field], null, "an update clears it");
      t.equal(identity.IDENTITY_LIMITS[field], 40);
    }
  });

  t.test("identity phone number: optional, 5 to 40 digits with spaces and + ( ) . -", () => {
    for (const phone of ["12345", "+1 (650) 555-0100", "650.555.0100", "650 555 0100", "1".repeat(40)]) {
      t.equal(creation({ phone }).data.phone, phone);
    }
    t.equal(creation({ phone: "  650 555 0100  " }).data.phone, "650 555 0100");
    t.equal(creation().data.phone, null);
    t.equal(creation({ phone: "" }).data.phone, null);
    for (const bad of ["1234", "call me", "650-555-0100 ext 2", "６５０５５５０１００", "1".repeat(41), "555\n0100", "<650>5550100", 6505550100, {}]) {
      t.assert(Boolean(creation({ phone: bad }).errors.phone), String(bad).slice(0, 20));
    }
    t.assert(!Object.prototype.hasOwnProperty.call(validate({ display_name: "Member" }).data, "phone"));
    t.equal(identity.IDENTITY_LIMITS.phone, 40);
  });

  t.test("identity validation whitelists writes and ignores inherited optional input", () => {
    const result = creation({ account_id: "forged", guardian_account_id: "forged", id: "forged",
      roles: ["admin"], verification_status: "verified", verification_note: "forged", claim_code: "SECRET",
      payer_account_id: "forged", created_at: "forged", photo_url: "https://example.invalid/photo", home_club_id: "forged" });
    for (const field of ["account_id", "guardian_account_id", "id", "roles", "verification_status", "verification_note",
      "claim_code", "payer_account_id", "created_at", "photo_url", "home_club_id"]) {
      t.assert(!Object.prototype.hasOwnProperty.call(result.data, field));
    }
    const inherited = Object.create({ is_public: true, medical_notes: "INHERITED", date_of_birth: "2026-09-17" });
    inherited.display_name = "Member";
    const safe = validate(inherited, { creating: true });
    t.equal(safe.data.is_public, false);
    t.equal(safe.data.medical_notes, null);
    t.equal(safe.data.date_of_birth, null);
  });

  t.test("identity: what a record still lacks of the five things every registered player is asked for", () => {
    t.equal(identity.IDENTITY_REQUIRED.join(","), "display_name,avatar,date_of_birth,phone,preferred_number");
    const picture = "data:image/jpeg;base64," + "A".repeat(377);
    const whole = { display_name: "Member", avatar: picture, date_of_birth: "1990-01-01", phone: "650 555 0100", preferred_number: 0 };
    t.equal(identity.identityMissing(whole).join(","), "", "0 is a shirt number");
    t.equal(identity.identityMissing({ ...whole, avatar: null }).join(","), "avatar");
    t.equal(identity.identityMissing({ ...whole, avatar: null }, { leaguePhoto: true }).join(","), "", "the league's photo stands in for a picture");
    t.equal(identity.identityMissing({ ...whole, avatar: "https://example.invalid/a.jpg" }).join(","), "avatar", "only a picture as the page makes one counts");
    t.equal(identity.identityMissing({ display_name: "Member" }).join(","), "avatar,date_of_birth,phone,preferred_number", "in the order the form asks");
    t.equal(identity.identityMissing({ ...whole, display_name: "   ", phone: "  ", date_of_birth: "1990-02-30", preferred_number: "7" }).join(","),
      "display_name,date_of_birth,phone,preferred_number", "blank text, a date that does not exist and a number as text do not count");
    for (const nothing of [null, undefined, [], "Member", 7]) {
      t.equal(identity.identityMissing(nothing).join(","), identity.IDENTITY_REQUIRED.join(","));
    }
    t.equal(identity.identityMissing(null, { leaguePhoto: true }).join(","), "display_name,date_of_birth,phone,preferred_number");
    t.equal(identity.identityMissing(whole, { leaguePhoto: "yes" }).join(","), "");
    t.equal(identity.identityMissing({ ...whole, avatar: null }, { leaguePhoto: "yes" }).join(","), "avatar", "only true says the league's photo is there");
  });

  t.test("identity validation rejects malformed forms and unknown creation modes", () => {
    for (const value of [null, undefined, [], "Member", 12]) t.assert(Boolean(validate(value).errors._form));
    t.assert(Boolean(creation({}, { kind: "admin" }).errors._form));
  });
}
