import { describe, it, expect } from "vitest";
import en from "@/messages/en.json";
import ar from "@/messages/ar.json";
import {
  ALL_REQUEST_STATUS_ERROR_KEYS,
  ALL_SIGN_UP_ERROR_KEYS,
  mapRequestStatusErrorKey,
  mapSignInErrorKey,
  mapSignUpErrorKey,
  mapSignUpFieldErrorKey,
  mapTenantEmailConflictKey,
} from "../auth-errors";
import {
  createCheckRequestStatusSchema,
  createTenantRequestSchema,
  DEFAULT_CHECK_REQUEST_STATUS_VALIDATION_MESSAGES,
  DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES,
  type TenantEmailConflictCode,
} from "@/types/tenant-request.types";

function getNestedValue(
  obj: Record<string, unknown>,
  keyPath: string,
): unknown {
  return keyPath.split(".").reduce<unknown>((acc, segment) => {
    if (
      acc &&
      typeof acc === "object" &&
      segment in (acc as Record<string, unknown>)
    ) {
      return (acc as Record<string, unknown>)[segment];
    }
    return undefined;
  }, obj);
}

describe("mapSignInErrorKey", () => {
  it("maps Supabase invalid_credentials code to invalidCredentials", () => {
    expect(
      mapSignInErrorKey({
        code: "invalid_credentials",
        message: "Invalid login credentials",
        status: 400,
      }),
    ).toBe("invalidCredentials");
  });

  it("maps invalid login credentials message fallback to invalidCredentials", () => {
    expect(mapSignInErrorKey(new Error("Invalid login credentials"))).toBe(
      "invalidCredentials",
    );
  });

  it("maps email_not_confirmed to emailNotConfirmed", () => {
    expect(
      mapSignInErrorKey({
        code: "email_not_confirmed",
        message: "Email not confirmed",
        status: 400,
      }),
    ).toBe("emailNotConfirmed");
  });

  it("maps rate limit errors to rateLimited", () => {
    expect(
      mapSignInErrorKey({
        code: "over_request_rate_limit",
        message: "Request rate limit reached",
        status: 429,
      }),
    ).toBe("rateLimited");
    expect(mapSignInErrorKey({ status: 429, message: "Too many requests" })).toBe(
      "rateLimited",
    );
  });

  it("falls back to genericError for unknown errors", () => {
    expect(mapSignInErrorKey(new Error("Network error"))).toBe("genericError");
    expect(mapSignInErrorKey(null)).toBe("genericError");
    expect(mapSignInErrorKey("unexpected")).toBe("genericError");
  });
});

describe("mapTenantEmailConflictKey", () => {
  it("maps all TenantEmailConflictCode values to localized error keys", () => {
    const expected: Record<TenantEmailConflictCode, string> = {
      pending_approval: "errors.emailConflictPending",
      provisioning: "errors.emailConflictPending",
      rejected: "errors.emailConflictRejected",
      suspended: "errors.emailConflictInactive",
      archived: "errors.emailConflictInactive",
      active_account: "errors.emailConflictExists",
      platform_admin: "errors.emailConflictExists",
    };

    for (const [code, key] of Object.entries(expected)) {
      expect(mapTenantEmailConflictKey(code as TenantEmailConflictCode)).toBe(
        key,
      );
    }
  });
});

describe("mapSignUpErrorKey & mapSignUpFieldErrorKey", () => {
  it("prioritizes conflictCode when provided", () => {
    expect(mapSignUpErrorKey("raw error", "pending_approval")).toBe(
      "errors.emailConflictPending",
    );
    expect(mapSignUpErrorKey("raw error", "rejected")).toBe(
      "errors.emailConflictRejected",
    );
    expect(mapSignUpErrorKey("raw error", "suspended")).toBe(
      "errors.emailConflictInactive",
    );
    expect(mapSignUpErrorKey("raw error", "active_account")).toBe(
      "errors.emailConflictExists",
    );
  });

  it("maps known server action errors", () => {
    expect(
      mapSignUpErrorKey("Selected subscription plan is not available."),
    ).toBe("errors.planUnavailable");
    expect(
      mapSignUpErrorKey("Selected clinic specialty is not available."),
    ).toBe("errors.specialtyUnavailable");
    expect(
      mapSignUpErrorKey("Selected country is not available."),
    ).toBe("errors.countryUnavailable");
    expect(
      mapSignUpErrorKey("Selected currency is not available."),
    ).toBe("errors.currencyUnavailable");
    expect(
      mapSignUpErrorKey(
        "An account with this email already exists. Please sign in or track your existing request.",
      ),
    ).toBe("errors.emailConflictExists");
    expect(
      mapSignUpErrorKey("User already been registered in auth"),
    ).toBe("errors.emailConflictExists");
    expect(
      mapSignUpErrorKey(
        "Unable to create your account right now due to an authentication service error. Please try again.",
      ),
    ).toBe("errors.authServiceError");
    expect(mapSignUpErrorKey("Failed to create account request.")).toBe(
      "errors.createAccountFailed",
    );
    expect(
      mapSignUpErrorKey("Failed to submit account request. Please try again."),
    ).toBe("errors.submitFailed");
    expect(mapSignUpErrorKey("Validation error")).toBe(
      "errors.validationFailed",
    );
  });

  it("maps all default validation messages to validation.* keys", () => {
    for (const [key, message] of Object.entries(
      DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES,
    )) {
      expect(mapSignUpErrorKey(message)).toBe(`validation.${key}`);
      expect(mapSignUpFieldErrorKey("someField", message)).toBe(
        `validation.${key}`,
      );
    }
  });

  it("maps field errors with email conflictCode cleanly", () => {
    expect(
      mapSignUpFieldErrorKey(
        "email",
        "Raw English conflict text",
        "pending_approval",
      ),
    ).toBe("errors.emailConflictPending");
    expect(
      mapSignUpFieldErrorKey(
        "planId",
        "Selected subscription plan is not available.",
        "pending_approval",
      ),
    ).toBe("errors.planUnavailable");
  });

  it("falls back to errors.unexpected for opaque or unknown errors", () => {
    expect(mapSignUpErrorKey("{}")).toBe("errors.unexpected");
    expect(mapSignUpErrorKey("[object Object]")).toBe("errors.unexpected");
    expect(mapSignUpErrorKey("")).toBe("errors.unexpected");
    expect(mapSignUpErrorKey(null)).toBe("errors.unexpected");
    expect(mapSignUpErrorKey(new Error("{}"))).toBe("errors.unexpected");
    expect(
      mapSignUpErrorKey(new Error("Some unexpected database error")),
    ).toBe("errors.unexpected");
  });
});

describe("mapRequestStatusErrorKey", () => {
  it("maps known server and validation error messages", () => {
    expect(
      mapRequestStatusErrorKey(
        "No matching request found for that reference number and email.",
      ),
    ).toBe("errors.notFound");
    expect(
      mapRequestStatusErrorKey(
        DEFAULT_CHECK_REQUEST_STATUS_VALIDATION_MESSAGES.refRequired,
      ),
    ).toBe("validation.refRequired");
    expect(
      mapRequestStatusErrorKey(
        DEFAULT_CHECK_REQUEST_STATUS_VALIDATION_MESSAGES.emailInvalid,
      ),
    ).toBe("validation.emailInvalid");
    expect(mapRequestStatusErrorKey("Invalid input")).toBe(
      "errors.invalidInput",
    );
    expect(
      mapRequestStatusErrorKey("Unable to check request status right now."),
    ).toBe("errors.checkFailed");
  });

  it("falls back to errors.checkFailed for opaque or unknown errors", () => {
    expect(mapRequestStatusErrorKey("{}")).toBe("errors.checkFailed");
    expect(mapRequestStatusErrorKey(null)).toBe("errors.checkFailed");
    expect(mapRequestStatusErrorKey(new Error("Connection reset"))).toBe(
      "errors.checkFailed",
    );
  });
});

describe("auth error translation key coverage in en.json & ar.json", () => {
  it("has non-empty EN and AR strings for every SignUpErrorKey", () => {
    for (const key of ALL_SIGN_UP_ERROR_KEYS) {
      const enVal = getNestedValue(
        en.auth.signUp as unknown as Record<string, unknown>,
        key,
      );
      const arVal = getNestedValue(
        ar.auth.signUp as unknown as Record<string, unknown>,
        key,
      );
      expect(typeof enVal, `Missing EN auth.signUp.${key}`).toBe("string");
      expect((enVal as string).trim().length, `Empty EN auth.signUp.${key}`).toBeGreaterThan(0);
      expect(typeof arVal, `Missing AR auth.signUp.${key}`).toBe("string");
      expect((arVal as string).trim().length, `Empty AR auth.signUp.${key}`).toBeGreaterThan(0);
    }
  });

  it("has non-empty EN and AR strings for every RequestStatusErrorKey", () => {
    for (const key of ALL_REQUEST_STATUS_ERROR_KEYS) {
      const enVal = getNestedValue(
        en.auth.requestStatus as unknown as Record<string, unknown>,
        key,
      );
      const arVal = getNestedValue(
        ar.auth.requestStatus as unknown as Record<string, unknown>,
        key,
      );
      expect(typeof enVal, `Missing EN auth.requestStatus.${key}`).toBe("string");
      expect((enVal as string).trim().length, `Empty EN auth.requestStatus.${key}`).toBeGreaterThan(0);
      expect(typeof arVal, `Missing AR auth.requestStatus.${key}`).toBe("string");
      expect((arVal as string).trim().length, `Empty AR auth.requestStatus.${key}`).toBeGreaterThan(0);
    }
  });
});

describe("localized Zod schema factories", () => {
  it("uses default English messages when createTenantRequestSchema is called with no arguments", () => {
    const schema = createTenantRequestSchema();
    const res = schema.safeParse({
      fullName: "",
      email: "bad",
      phone: "",
      password: "123",
      confirmPassword: "456",
      clinicName: "",
      registrationNumber: "",
      clinicEmail: "bad-clinic",
      clinicPhone: "invalid",
      countryId: "bad",
      currencyId: "bad",
      specialtyId: "bad",
      planId: "bad",
    });

    expect(res.success).toBe(false);
    if (!res.success) {
      const messagesByField = new Map<string, string[]>();
      for (const issue of res.error.issues) {
        const key = String(issue.path[0]);
        messagesByField.set(key, [
          ...(messagesByField.get(key) ?? []),
          issue.message,
        ]);
      }

      expect(messagesByField.get("fullName")).toContain(
        DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES.fullNameMin,
      );
      expect(messagesByField.get("email")).toContain(
        DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES.emailInvalid,
      );
      expect(messagesByField.get("phone")).toContain(
        DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES.phoneInvalid,
      );
      expect(messagesByField.get("password")).toContain(
        DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES.passwordMin,
      );
      expect(messagesByField.get("password")).toContain(
        DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES.passwordComplexity,
      );
      expect(messagesByField.get("clinicName")).toContain(
        DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES.clinicNameMin,
      );
      expect(messagesByField.get("clinicEmail")).toContain(
        DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES.clinicEmailInvalid,
      );
      expect(messagesByField.get("clinicPhone")).toContain(
        DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES.clinicPhoneInvalid,
      );
      expect(messagesByField.get("countryId")).toContain(
        DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES.countryRequired,
      );
      expect(messagesByField.get("currencyId")).toContain(
        DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES.currencyRequired,
      );
      expect(messagesByField.get("specialtyId")).toContain(
        DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES.specialtyRequired,
      );
      expect(messagesByField.get("planId")).toContain(
        DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES.planRequired,
      );
    }
  });

  it("emits custom Arabic validation messages when provided to createTenantRequestSchema", () => {
    const arValidation = ar.auth.signUp.validation;
    const schema = createTenantRequestSchema(arValidation);
    const res = schema.safeParse({
      fullName: "",
      email: "bad",
      phone: "123",
      password: "onlyletters",
      confirmPassword: "different",
      clinicName: "",
      registrationNumber: "",
      clinicEmail: "bad",
      clinicPhone: "123",
      countryId: "bad",
      currencyId: "bad",
      specialtyId: "bad",
      planId: "bad",
    });

    expect(res.success).toBe(false);
    if (!res.success) {
      const messagesByField = new Map<string, string[]>();
      for (const issue of res.error.issues) {
        const key = String(issue.path[0]);
        messagesByField.set(key, [
          ...(messagesByField.get(key) ?? []),
          issue.message,
        ]);
      }

      expect(messagesByField.get("fullName")).toContain(arValidation.fullNameMin);
      expect(messagesByField.get("email")).toContain(arValidation.emailInvalid);
      expect(messagesByField.get("phone")).toContain(arValidation.phoneInvalid);
      expect(messagesByField.get("password")).toContain(
        arValidation.passwordComplexity,
      );
      expect(messagesByField.get("confirmPassword")).toContain(
        arValidation.passwordsMismatch,
      );
      expect(messagesByField.get("clinicName")).toContain(
        arValidation.clinicNameMin,
      );
      expect(messagesByField.get("clinicEmail")).toContain(
        arValidation.clinicEmailInvalid,
      );
      expect(messagesByField.get("clinicPhone")).toContain(
        arValidation.clinicPhoneInvalid,
      );
      expect(messagesByField.get("countryId")).toContain(
        arValidation.countryRequired,
      );
      expect(messagesByField.get("currencyId")).toContain(
        arValidation.currencyRequired,
      );
      expect(messagesByField.get("specialtyId")).toContain(
        arValidation.specialtyRequired,
      );
      expect(messagesByField.get("planId")).toContain(arValidation.planRequired);
    }
  });

  it("emits default English and custom Arabic errors for createCheckRequestStatusSchema", () => {
    const defaultSchema = createCheckRequestStatusSchema();
    const defaultRes = defaultSchema.safeParse({ requestRef: "", email: "x" });
    expect(defaultRes.success).toBe(false);
    if (!defaultRes.success) {
      const byField = Object.fromEntries(
        defaultRes.error.issues.map((i) => [String(i.path[0]), i.message]),
      );
      expect(byField.requestRef).toBe(
        DEFAULT_CHECK_REQUEST_STATUS_VALIDATION_MESSAGES.refRequired,
      );
      expect(byField.email).toBe(
        DEFAULT_CHECK_REQUEST_STATUS_VALIDATION_MESSAGES.emailInvalid,
      );
    }

    const arSchema = createCheckRequestStatusSchema(
      ar.auth.requestStatus.validation,
    );
    const arRes = arSchema.safeParse({ requestRef: "", email: "x" });
    expect(arRes.success).toBe(false);
    if (!arRes.success) {
      const byField = Object.fromEntries(
        arRes.error.issues.map((i) => [String(i.path[0]), i.message]),
      );
      expect(byField.requestRef).toBe(
        ar.auth.requestStatus.validation.refRequired,
      );
      expect(byField.email).toBe(ar.auth.requestStatus.validation.emailInvalid);
    }
  });
});
