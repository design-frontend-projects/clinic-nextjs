import { describe, expect, it } from "vitest";
import {
  arePhonesEquivalent,
  buildPhoneValueFromNational,
  DEFAULT_PHONE_COUNTRY,
  getCountryOptions,
  getPhonePlaceholder,
  isValidInternationalPhone,
  normalizeInternationalPhone,
  nullableOptionalPhoneSchema,
  optionalPhoneSchema,
  optionalPhoneStringSchema,
  parsePhoneSmart,
  PINNED_PHONE_COUNTRIES,
  requiredPhoneSchema,
  upgradeLegacyPhone,
} from "../phone";

describe("phone validation and E.164 normalization", () => {
  it("validates international mobile and landline numbers via libphonenumber-js/max", () => {
    expect(isValidInternationalPhone("+201001234567")).toBe(true);
    expect(isValidInternationalPhone("+20 100 123 4567")).toBe(true);
    expect(isValidInternationalPhone("00201001234567")).toBe(true);
    // Egypt Cairo landline
    expect(isValidInternationalPhone("+20223456789")).toBe(true);
    // Saudi Arabia, UAE, US, UK
    expect(isValidInternationalPhone("+966501234567")).toBe(true);
    expect(isValidInternationalPhone("+971501234567")).toBe(true);
    expect(isValidInternationalPhone("+12025550123")).toBe(true);
    expect(isValidInternationalPhone("+447911123456")).toBe(true);

    // Rejects local numbers without country code, short numbers, non-numeric, and /max invalid prefixes
    expect(isValidInternationalPhone("01001234567")).toBe(false);
    expect(isValidInternationalPhone("+20123")).toBe(false);
    expect(isValidInternationalPhone("abc")).toBe(false);
    expect(isValidInternationalPhone("")).toBe(false);
    // Unassigned/invalid prefixes rejected by /max metadata (e.g. EG +20 13x and US +1 222)
    expect(isValidInternationalPhone("+201301234567")).toBe(false);
    expect(isValidInternationalPhone("+12223334444")).toBe(false);
  });

  it("normalizes valid international numbers to canonical E.164", () => {
    expect(normalizeInternationalPhone("+20 100 123 4567")).toBe(
      "+201001234567",
    );
    expect(normalizeInternationalPhone("0020 100 123 4567")).toBe(
      "+201001234567",
    );
    expect(normalizeInternationalPhone("+1 (202) 555-0123")).toBe(
      "+12025550123",
    );
    expect(normalizeInternationalPhone("01001234567")).toBeNull();
    expect(normalizeInternationalPhone("+20123")).toBeNull();
  });

  it("smart-parses empty, E.164, legacy local, and unparseable values", () => {
    expect(parsePhoneSmart("")).toEqual({
      status: "empty",
      country: DEFAULT_PHONE_COUNTRY,
      nationalInput: "",
      e164: "",
    });

    const intl = parsePhoneSmart("+966501234567");
    expect(intl.status).toBe("valid");
    expect(intl.country).toBe("SA");
    expect(intl.e164).toBe("+966501234567");

    // Legacy local Egyptian number upgrades under default EG country
    const legacy = parsePhoneSmart("01001234567");
    expect(legacy.status).toBe("valid");
    expect(legacy.country).toBe("EG");
    expect(legacy.e164).toBe("+201001234567");
    expect(upgradeLegacyPhone("01001234567")).toBe("+201001234567");

    // Unparseable legacy text is preserved visibly as invalid
    const bad = parsePhoneSmart("ext-123");
    expect(bad.status).toBe("invalid");
    expect(bad.country).toBe("EG");
    expect(bad.nationalInput).toBe("ext-123");
    expect(upgradeLegacyPhone("ext-123")).toBe("ext-123");
  });

  it("builds formatted national display and E.164 value on typing or paste", () => {
    // Typing Egyptian local number under EG strips trunk 0 into +201001234567
    const egTyped = buildPhoneValueFromNational("01001234567", "EG");
    expect(egTyped.country).toBe("EG");
    expect(egTyped.value).toBe("+201001234567");

    // Pasting international number switches country automatically
    const pasted = buildPhoneValueFromNational("+966 50 123 4567", "EG");
    expect(pasted.country).toBe("SA");
    expect(pasted.value).toBe("+966501234567");

    // Clearing input emits empty string
    expect(buildPhoneValueFromNational("", "SA")).toEqual({
      country: "SA",
      display: "",
      value: "",
    });
  });

  it("compares phone equivalence across formatting and legacy local variants", () => {
    expect(arePhonesEquivalent("+20 100 123 4567", "+201001234567")).toBe(
      true,
    );
    expect(arePhonesEquivalent("01001234567", "+201001234567")).toBe(true);
    expect(arePhonesEquivalent("", null)).toBe(true);
    expect(arePhonesEquivalent("+201001234567", "+201009998877")).toBe(false);
  });
});

describe("country options and placeholders", () => {
  it("lists Egypt first among pinned countries and localizes names for en and ar", () => {
    const enOptions = getCountryOptions("en");
    const arOptions = getCountryOptions("ar");

    expect(enOptions.length).toBeGreaterThan(200);
    expect(enOptions[0]?.code).toBe("EG");
    expect(enOptions[0]?.callingCode).toBe("20");
    expect(enOptions[0]?.isPinned).toBe(true);

    const pinnedCount = enOptions.filter((c) => c.isPinned).length;
    expect(pinnedCount).toBe(PINNED_PHONE_COUNTRIES.length);

    const arEgypt = arOptions.find((c) => c.code === "EG");
    expect(arEgypt?.searchText).toContain("egypt");
    expect(arEgypt?.searchText).toContain("+20");
    expect(arEgypt?.name).toBe("مصر");
  });

  it("provides national example placeholders", () => {
    expect(getPhonePlaceholder("EG").length).toBeGreaterThan(0);
    expect(getPhonePlaceholder("US").length).toBeGreaterThan(0);
  });
});

describe("Zod phone schema builders", () => {
  it("validates and transforms requiredPhoneSchema", () => {
    const schema = requiredPhoneSchema("Invalid phone");
    expect(schema.parse("+20 100 123 4567")).toBe("+201001234567");
    expect(schema.safeParse("").success).toBe(false);
    expect(schema.safeParse("01001234567").success).toBe(false);
  });

  it("validates optionalPhoneSchema, optionalPhoneStringSchema, and nullableOptionalPhoneSchema", () => {
    const opt = optionalPhoneSchema();
    expect(opt.parse(undefined)).toBeUndefined();
    expect(opt.parse("")).toBe("");
    expect(opt.parse("00201001234567")).toBe("+201001234567");
    expect(opt.safeParse("+20123").success).toBe(false);

    const optStr = optionalPhoneStringSchema();
    expect(optStr.parse("")).toBe("");
    expect(optStr.parse("+966 50 123 4567")).toBe("+966501234567");
    expect(optStr.safeParse("bad").success).toBe(false);

    const nullable = nullableOptionalPhoneSchema();
    expect(nullable.parse(null)).toBeNull();
    expect(nullable.parse(undefined)).toBeUndefined();
    expect(nullable.parse("")).toBe("");
    expect(nullable.parse("+201001234567")).toBe("+201001234567");
  });
});
