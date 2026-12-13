import { AuthApiError } from "./auth-api";

export type AuthFeedbackCode =
  | "usernameRequired"
  | "usernameTooLong"
  | "identifierTooLong"
  | "displayNameInvalid"
  | "displayNameTooLong"
  | "emailRequired"
  | "emailInvalid"
  | "emailTaken"
  | "emailCodeRequired"
  | "emailCodeInvalid"
  | "inviteCodeRequired"
  | "inviteCodeInvalid"
  | "registrationClosed"
  | "passwordRequired"
  | "passwordTooShort"
  | "passwordTooLong"
  | "passwordBytesTooLong"
  | "reservedUsername"
  | "usernameTaken"
  | "invalidCredentials"
  | "oauthCancelled"
  | "oauthStateInvalid"
  | "oauthProviderError"
  | "oauthMissingEmail"
  | "oauthEmailUnverifiedConflict"
  | "oauthCodeInvalid"
  | "oauthAlreadyLinked"
  | "currentPasswordRequired"
  | "currentPasswordInvalid"
  | "lastAuthMethod"
  | "resetLinkInvalid"
  | "setupAlreadyCompleted"
  | "serviceUnavailable";

export type FieldErrors<Field extends string> = Partial<Record<Field, AuthFeedbackCode>>;

type LoginValues = {
  username: string;
  password: string;
};

type RegistrationValues = LoginValues & {
  displayName: string;
  email?: string;
  emailCode?: string;
  inviteCode?: string;
  emailRequired?: boolean;
  inviteRequired?: boolean;
};

function codePointLength(value: string) {
  return Array.from(value).length;
}

export function isValidEmail(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

export function validateNewPassword(password: string): AuthFeedbackCode | undefined {
  if (!password) return "passwordRequired";
  if (codePointLength(password) < 8) return "passwordTooShort";
  if (codePointLength(password) > 256) return "passwordTooLong";
  if (new TextEncoder().encode(password).length > 72) return "passwordBytesTooLong";
  return undefined;
}

export function validateLogin(values: LoginValues): FieldErrors<"username" | "password"> {
  const errors: FieldErrors<"username" | "password"> = {};
  const username = values.username.trim();
  if (!username) errors.username = "usernameRequired";
  else if (codePointLength(username) > 254) errors.username = "identifierTooLong";
  if (!values.password) errors.password = "passwordRequired";
  else if (codePointLength(values.password) > 256) errors.password = "passwordTooLong";
  return errors;
}

export function validateRegistration(
  values: RegistrationValues
): FieldErrors<"username" | "email" | "emailCode" | "inviteCode" | "displayName" | "password"> {
  const errors: FieldErrors<"username" | "email" | "emailCode" | "inviteCode" | "displayName" | "password"> = {};
  if (values.inviteRequired && !values.inviteCode?.trim()) {
    errors.inviteCode = "inviteCodeRequired";
  }
  if (values.emailRequired) {
    const email = values.email?.trim() ?? "";
    if (!email) errors.email = "emailRequired";
    else if (!isValidEmail(email)) errors.email = "emailInvalid";
    if (!values.emailCode?.trim()) errors.emailCode = "emailCodeRequired";
  } else {
    const username = values.username.trim();
    if (!username) errors.username = "usernameRequired";
    else if (codePointLength(username) > 64) errors.username = "usernameTooLong";
    else if (username === "system" || username.startsWith("agent:") || username.startsWith("shadow:")) {
      errors.username = "reservedUsername";
    }
  }
  if (codePointLength(values.displayName.trim()) > 128) errors.displayName = "displayNameTooLong";
  const pwErr = validateNewPassword(values.password);
  if (pwErr) errors.password = pwErr;
  return errors;
}

export function registrationFeedbackForApiError(
  error: unknown
): { field: "username" | "email" | "emailCode" | "inviteCode" | "displayName" | "password"; code: AuthFeedbackCode } | null {
  if (!(error instanceof AuthApiError)) return null;
  if (error.code === "email_already_exists") return { field: "email", code: "emailTaken" };
  if (error.code === "invalid_email") return { field: "email", code: "emailInvalid" };
  if (error.code === "email_required") return { field: "email", code: "emailRequired" };
  if (error.code === "email_code_required") return { field: "emailCode", code: "emailCodeRequired" };
  if (error.code === "invalid_email_code") return { field: "emailCode", code: "emailCodeInvalid" };
  if (error.code === "invite_code_required") return { field: "inviteCode", code: "inviteCodeRequired" };
  if (error.code === "invite_code_invalid") return { field: "inviteCode", code: "inviteCodeInvalid" };
  if (error.code === "setup_already_completed") return null;
  if (error.status === 409) return { field: "username", code: "usernameTaken" };
  if (error.status !== 422) return null;
  if (error.detail === "username must be non-empty") return { field: "username", code: "usernameRequired" };
  if (error.detail === "username uses a reserved runtime identity") {
    return { field: "username", code: "reservedUsername" };
  }
  if (error.detail === "display_name must be non-empty") {
    return { field: "displayName", code: "displayNameInvalid" };
  }
  if (error.detail.startsWith("password must be at least")) {
    return { field: "password", code: "passwordTooShort" };
  }
  if (error.detail === "password must be at most 72 UTF-8 bytes") {
    return { field: "password", code: "passwordBytesTooLong" };
  }
  return null;
}

export function oauthErrorToFeedbackCode(errorCode: string | null | undefined): AuthFeedbackCode {
  switch (errorCode) {
    case "oauth_cancelled":
      return "oauthCancelled";
    case "oauth_state_invalid":
      return "oauthStateInvalid";
    case "missing_verified_email":
      return "oauthMissingEmail";
    case "email_unverified_conflict":
      return "oauthEmailUnverifiedConflict";
    case "registration_closed":
      return "registrationClosed";
    case "invite_required":
    case "invite_code_required":
      return "inviteCodeRequired";
    case "invite_invalid":
    case "invite_code_invalid":
      return "inviteCodeInvalid";
    case "oauth_code_invalid":
      return "oauthCodeInvalid";
    case "oauth_already_linked":
      return "oauthAlreadyLinked";
    default:
      return "oauthProviderError";
  }
}
