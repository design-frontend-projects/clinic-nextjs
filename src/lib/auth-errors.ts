import {
  DEFAULT_CHECK_REQUEST_STATUS_VALIDATION_MESSAGES,
  DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES,
  type TenantEmailConflictCode,
} from "@/types/tenant-request.types";

export type SignInErrorKey =
  | "invalidCredentials"
  | "emailNotConfirmed"
  | "rateLimited"
  | "genericError";

interface SupabaseAuthLikeError {
  code?: string;
  message?: string;
  status?: number;
}

/**
 * Map a Supabase Auth error from `signInWithPassword` to a localized
 * `auth.signIn.*` translation key.
 */
export function mapSignInErrorKey(error: unknown): SignInErrorKey {
  if (!error || typeof error !== "object") {
    return "genericError";
  }

  const { code, message, status } = error as SupabaseAuthLikeError;
  const normalizedCode = (code ?? "").toLowerCase();
  const normalizedMessage = (message ?? "").toLowerCase();

  if (
    normalizedCode === "invalid_credentials" ||
    normalizedCode === "invalid_grant" ||
    normalizedMessage.includes("invalid login credentials")
  ) {
    return "invalidCredentials";
  }

  if (
    normalizedCode === "email_not_confirmed" ||
    normalizedMessage.includes("email not confirmed")
  ) {
    return "emailNotConfirmed";
  }

  if (
    normalizedCode === "over_request_rate_limit" ||
    normalizedCode === "over_email_send_rate_limit" ||
    status === 429 ||
    normalizedMessage.includes("rate limit") ||
    normalizedMessage.includes("too many requests")
  ) {
    return "rateLimited";
  }

  return "genericError";
}

export type TenantEmailConflictErrorKey =
  | "errors.emailConflictPending"
  | "errors.emailConflictRejected"
  | "errors.emailConflictInactive"
  | "errors.emailConflictExists";

export type SignUpValidationErrorKey =
  `validation.${keyof typeof DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES}`;

export type SignUpActionErrorKey =
  | TenantEmailConflictErrorKey
  | "errors.planUnavailable"
  | "errors.specialtyUnavailable"
  | "errors.countryUnavailable"
  | "errors.currencyUnavailable"
  | "errors.createAccountFailed"
  | "errors.authServiceError"
  | "errors.submitFailed"
  | "errors.validationFailed"
  | "errors.copyRefFailed"
  | "errors.unexpected";

export type SignUpErrorKey = SignUpValidationErrorKey | SignUpActionErrorKey;

export type RequestStatusErrorKey =
  | "validation.refRequired"
  | "validation.emailInvalid"
  | "errors.notFound"
  | "errors.invalidInput"
  | "errors.checkFailed";

export const ALL_SIGN_UP_ERROR_KEYS: readonly SignUpErrorKey[] = [
  ...(
    Object.keys(
      DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES,
    ) as Array<keyof typeof DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES>
  ).map((k): SignUpValidationErrorKey => `validation.${k}`),
  "errors.emailConflictPending",
  "errors.emailConflictRejected",
  "errors.emailConflictInactive",
  "errors.emailConflictExists",
  "errors.planUnavailable",
  "errors.specialtyUnavailable",
  "errors.countryUnavailable",
  "errors.currencyUnavailable",
  "errors.createAccountFailed",
  "errors.authServiceError",
  "errors.submitFailed",
  "errors.validationFailed",
  "errors.copyRefFailed",
  "errors.unexpected",
] as const;

export const ALL_REQUEST_STATUS_ERROR_KEYS: readonly RequestStatusErrorKey[] = [
  "validation.refRequired",
  "validation.emailInvalid",
  "errors.notFound",
  "errors.invalidInput",
  "errors.checkFailed",
] as const;

function extractRawErrorMessage(raw: unknown): string {
  if (typeof raw === "string") return raw.trim();
  if (raw instanceof Error) return raw.message.trim();
  return "";
}

function isOpaqueMessage(trimmed: string): boolean {
  return !trimmed || trimmed === "{}" || trimmed === "[object Object]";
}

const VALIDATION_MESSAGE_TO_SIGN_UP_KEY = new Map<string, SignUpValidationErrorKey>(
  (
    Object.entries(DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES) as Array<
      [keyof typeof DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES, string]
    >
  ).map(([key, msg]) => [msg, `validation.${key}`]),
);

/**
 * Map a `TenantEmailConflictCode` to its localized `auth.signUp.errors.*` key.
 */
export function mapTenantEmailConflictKey(
  code: TenantEmailConflictCode,
): TenantEmailConflictErrorKey {
  switch (code) {
    case "pending_approval":
    case "provisioning":
      return "errors.emailConflictPending";
    case "rejected":
      return "errors.emailConflictRejected";
    case "suspended":
    case "archived":
      return "errors.emailConflictInactive";
    case "platform_admin":
    case "active_account":
      return "errors.emailConflictExists";
  }
}

/**
 * Map a server error message (and optional conflict code) from the tenant
 * sign-up flow to a localized `auth.signUp.*` translation key.
 */
export function mapSignUpErrorKey(
  rawError: unknown,
  conflictCode?: TenantEmailConflictCode,
): SignUpErrorKey {
  if (conflictCode) {
    return mapTenantEmailConflictKey(conflictCode);
  }

  const trimmed = extractRawErrorMessage(rawError);
  if (isOpaqueMessage(trimmed)) {
    return "errors.unexpected";
  }

  const validationKey = VALIDATION_MESSAGE_TO_SIGN_UP_KEY.get(trimmed);
  if (validationKey) {
    return validationKey;
  }

  const lower = trimmed.toLowerCase();

  if (lower.includes("selected subscription plan is not available")) {
    return "errors.planUnavailable";
  }
  if (lower.includes("selected clinic specialty is not available")) {
    return "errors.specialtyUnavailable";
  }
  if (lower.includes("selected country is not available")) {
    return "errors.countryUnavailable";
  }
  if (lower.includes("selected currency is not available")) {
    return "errors.currencyUnavailable";
  }
  if (lower.includes("already pending review")) {
    return "errors.emailConflictPending";
  }
  if (lower.includes("was declined")) {
    return "errors.emailConflictRejected";
  }
  if (lower.includes("currently inactive")) {
    return "errors.emailConflictInactive";
  }
  if (
    lower.includes("already exists") ||
    lower.includes("already been registered")
  ) {
    return "errors.emailConflictExists";
  }
  if (lower.includes("authentication service error")) {
    return "errors.authServiceError";
  }
  if (lower.includes("failed to create account request")) {
    return "errors.createAccountFailed";
  }
  if (lower.includes("failed to submit account request")) {
    return "errors.submitFailed";
  }
  if (lower === "validation error" || lower.includes("validation error")) {
    return "errors.validationFailed";
  }

  return "errors.unexpected";
}

/**
 * Map a server-returned field error on `/sign-up` to a localized
 * `auth.signUp.*` translation key.
 */
export function mapSignUpFieldErrorKey(
  field: string,
  rawMessage: unknown,
  conflictCode?: TenantEmailConflictCode,
): SignUpErrorKey {
  if (field === "email" && conflictCode) {
    return mapTenantEmailConflictKey(conflictCode);
  }
  return mapSignUpErrorKey(rawMessage);
}

/**
 * Map a server error message from `checkTenantRequestStatusAction` to a
 * localized `auth.requestStatus.*` translation key.
 */
export function mapRequestStatusErrorKey(
  rawError: unknown,
): RequestStatusErrorKey {
  const trimmed = extractRawErrorMessage(rawError);
  if (isOpaqueMessage(trimmed)) {
    return "errors.checkFailed";
  }

  if (trimmed === DEFAULT_CHECK_REQUEST_STATUS_VALIDATION_MESSAGES.refRequired) {
    return "validation.refRequired";
  }
  if (trimmed === DEFAULT_CHECK_REQUEST_STATUS_VALIDATION_MESSAGES.emailInvalid) {
    return "validation.emailInvalid";
  }

  const lower = trimmed.toLowerCase();

  if (lower.includes("no matching request found")) {
    return "errors.notFound";
  }
  if (lower === "invalid input" || lower.includes("invalid input")) {
    return "errors.invalidInput";
  }
  if (lower.includes("unable to check request status")) {
    return "errors.checkFailed";
  }

  return "errors.checkFailed";
}
