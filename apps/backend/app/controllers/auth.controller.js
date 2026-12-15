import jwt from "jsonwebtoken";
import nodemailer from "nodemailer";
import bcrypt from "bcryptjs";
import logError from "../utils/addErrorLog.js";
import { notifyAdminsOfNewUser } from "../utils/notifyAdmins.js";
import { performance } from "perf_hooks";
import axios from "axios";

import User from "../models/user.model.js";
import {
  rememberOtpSession,
  getOtpSession,
  clearOtpSession,
} from "../utils/otpSessionCache.js";
import { isDevOtpBypassEnabled } from "../utils/runtimeMode.js";
import { userHasAdminAccess } from "../utils/functions.js";
import {
  findAdminCredential,
  storeAdminPasswordHash,
} from "../utils/appMetadata.service.js";

function looksLikeBcryptHash(value) {
  return /^\$2[aby]?\$\d{2}\$/.test(String(value || ""));
}

async function verifyStoredPassword(plain, stored) {
  if (!plain || !stored) return false;
  if (looksLikeBcryptHash(stored)) {
    return bcrypt.compare(String(plain), String(stored));
  }
  // A password typed into an appmetadatas document by hand.
  return String(plain) === String(stored);
}

const generateToken = (user) => {
  return jwt.sign({ _id: user._id }, process.env.JWT_SECRET, {
    expiresIn: "60d",
  });
};

function generateVerificationCode() {
  return Math.floor(1000 + Math.random() * 9000).toString();
}

/** Strip zero-width / bidi chars that paste from phones into email fields. */
function normalizeEmailAddress(value) {
  return String(value || "")
    .replace(/[\u200B-\u200D\uFEFF\u2060\u00AD]/g, "")
    .trim()
    .toLowerCase();
}

function isSmtpAuthError(error) {
  const msg = String(error?.message || error?.response || "");
  return (
    /535-?5\.7\.8/i.test(msg) ||
    /Username and Password not accepted/i.test(msg) ||
    /Invalid login/i.test(msg) ||
    /EAUTH/i.test(String(error?.code || ""))
  );
}

function normalizeRegistrationSource(value) {
  if (!value) return null;
  const v = String(value).toLowerCase().trim();
  if (v === "android" || v === "ios" || v === "web") return v;
  return null;
}

/** Body `source` wins over `X-Client-Platform` (same rules as register). */
function getRegistrationSourceFromRequest(req) {
  const headerSource = normalizeRegistrationSource(
    req.get?.("x-client-platform") ?? req.headers["x-client-platform"],
  );
  const bodySource = normalizeRegistrationSource(req.body?.source);
  return bodySource ?? headerSource ?? null;
}

function getTwoFactorApiKey() {
  const key = process.env.TWOFACTOR_API_KEY;
  if (key != null && String(key).trim()) return String(key).trim();
  return null;
}

function getTwoFactorTemplateName() {
  const t = process.env.TWOFACTOR_TEMPLATE_NAME;
  if (t != null && String(t).trim()) return String(t).trim();
  // Empty = use 2factor default AUTOGEN (no custom template).
  return "";
}

/**
 * 2factor.in expects the number with country code (e.g. 91XXXXXXXXXX for India).
 * Clients often send a 10-digit local number.
 */
function normalizePhoneForTwoFactor(mobile) {
  const raw = String(mobile ?? "").replace(/\D/g, "");
  if (raw.length === 10) return `91${raw}`;
  if (raw.length === 12 && raw.startsWith("91")) return raw;
  if (raw.length === 11 && raw.startsWith("0")) return `91${raw.slice(1)}`;
  return raw;
}

function twoFactorResponseOk(data) {
  return data && String(data.Status).toLowerCase() === "success";
}

const DEV_OTP_PATTERN = /^\d{6}$/;

export const handleRegister = async (req, res) => {
  try {
    const { mobile, locale, countryCode } = req.body;
    console.log("API HIT: Register Endpoint", req.body);

    if (!mobile || !countryCode || !locale) {
      return res.status(400).json({
        success: false,
        message: "Please provide all required fields",
      });
    }

    // Check with mobile + countryCode combo
    const existingUser = await User.findOne({ mobile, countryCode });
    if (existingUser) {
      return res.status(400).json({
        success: false,
        message: "User already exists with this mobile number",
      });
    }

    const registrationSource = getRegistrationSourceFromRequest(req);

    const user = new User({
      locale,
      countryCode,
      mobile,
      registrationSource,
      status: "ACTIVE",
    });

    await user.save();

    // Fire-and-forget admin alert — do not delay registration response.
    void notifyAdminsOfNewUser(user).catch((notifyError) => {
      console.error("[Register] Admin new-user notify failed:", notifyError);
    });

    const token = generateToken(user);

    return res.status(201).json({
      success: true,
      message: "User registered successfully",
      data: {
        userId: user._id,
        name: user.name || "", // fallback
        token,
      },
    });
  } catch (error) {
    console.error("Error in handleRegister:", error);
    logError(error, req, 500);
    return res.status(500).json({
      success: false,
      message: error?.message || "Server error",
    });
  }
};

function createAuthError(
  message,
  statusCode = 500,
  code = "AUTH_ERROR",
  providerDetail = null,
) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  if (providerDetail != null) {
    err.providerDetail = String(providerDetail).slice(0, 300);
  }
  return err;
}

function isOtpErrorCode(code) {
  return typeof code === "string" && code.startsWith("OTP_");
}

function extractTwoFactorDetail(data, httpStatus) {
  if (data == null) {
    return httpStatus >= 400 ? `SMS provider HTTP ${httpStatus}` : "SMS send failed";
  }
  if (typeof data === "string") {
    const trimmed = data.trim();
    if (!trimmed) return httpStatus >= 400 ? `SMS provider HTTP ${httpStatus}` : "SMS send failed";
    try {
      const parsed = JSON.parse(trimmed);
      return extractTwoFactorDetail(parsed, httpStatus);
    } catch {
      return trimmed.slice(0, 300);
    }
  }
  if (typeof data === "object") {
    const detail = data.Details || data.Message || data.message || data.error;
    if (detail != null && String(detail).trim()) return String(detail).trim();
  }
  return httpStatus >= 400 ? `SMS provider HTTP ${httpStatus}` : "SMS send failed";
}

function isTwoFactorTemplateFailure(detail) {
  const lower = String(detail || "").toLowerCase();
  return (
    lower.includes("template") ||
    lower.includes("sender") ||
    lower.includes("dlt")
  );
}

function isTwoFactorNonRetryable(detail) {
  const lower = String(detail || "").toLowerCase();
  return (
    lower.includes("insufficient") ||
    lower.includes("balance") ||
    lower.includes("credit") ||
    lower.includes("limit") ||
    lower.includes("many") ||
    lower.includes("rate") ||
    lower.includes("invalid api") ||
    lower.includes("api key") ||
    lower.includes("apikey")
  );
}

function mapTwoFactorSendFailure(detail) {
  const text = String(detail || "").trim();
  const lower = text.toLowerCase();

  if (!text) {
    return createAuthError(
      "Unable to send OTP right now. Please try again.",
      502,
      "OTP_SEND_FAILED",
      detail,
    );
  }

  if (
    lower.includes("insufficient") ||
    lower.includes("balance") ||
    lower.includes("credit")
  ) {
    return createAuthError(
      "OTP service is temporarily unavailable. Please try again later.",
      503,
      "OTP_PROVIDER_CREDITS",
      detail,
    );
  }

  if (
    lower.includes("invalid api") ||
    lower.includes("api key") ||
    lower.includes("apikey") ||
    lower.includes("unauthorized")
  ) {
    return createAuthError(
      "OTP service is not configured. Please try again later.",
      503,
      "OTP_NOT_CONFIGURED",
      detail,
    );
  }

  if (
    lower.includes("invalid") &&
    (lower.includes("number") || lower.includes("mobile") || lower.includes("phone"))
  ) {
    return createAuthError(
      "Please enter a valid mobile number.",
      400,
      "OTP_INVALID_MOBILE",
      detail,
    );
  }

  if (
    lower.includes("limit") ||
    lower.includes("many") ||
    lower.includes("rate") ||
    lower.includes("wait")
  ) {
    return createAuthError(
      "Too many OTP requests. Please wait a minute and try again.",
      429,
      "OTP_RATE_LIMIT",
      detail,
    );
  }

  // Avoid leaking raw provider payloads to clients when possible.
  if (text.length > 120 || lower.includes("api key") || lower.includes("apikey")) {
    return createAuthError(
      "Unable to send OTP right now. Please try again.",
      502,
      "OTP_SEND_FAILED",
      detail,
    );
  }

  return createAuthError(
    "Unable to send OTP right now. Please try again.",
    502,
    "OTP_SEND_FAILED",
    detail,
  );
}

function resolveAuthErrorResponse(error) {
  const statusCode = Number(error?.statusCode) || 500;
  const code = error?.code;
  const rawMessage =
    typeof error?.message === "string" ? error.message.trim() : "";

  if (rawMessage && (statusCode < 500 || isOtpErrorCode(code))) {
    return {
      statusCode,
      message: rawMessage,
      ...(code ? { errorCode: code } : {}),
    };
  }

  return {
    statusCode,
    message: "Something went wrong, please try again",
    ...(code ? { errorCode: code } : {}),
  };
}

const TRANSIENT_PROVIDER_STATUS = new Set([
  502, 503, 504, 520, 521, 522, 523, 524, 525, 526,
]);

function isTransientNetworkCode(code) {
  return [
    "ECONNABORTED",
    "ETIMEDOUT",
    "ECONNRESET",
    "EAI_AGAIN",
    "ENOTFOUND",
    "ECONNREFUSED",
  ].includes(code);
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 2factor sits behind Cloudflare. HTTP 525 and similar codes are often brief. */
async function getTwoFactor(url) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await axios.get(url, {
        timeout: 15000,
        validateStatus: () => true,
      });
      const status = response?.status || 0;
      if (TRANSIENT_PROVIDER_STATUS.has(status) && attempt < 2) {
        await wait(500 * (attempt + 1));
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
      if (!isTransientNetworkCode(error?.code) || attempt === 2) throw error;
      await wait(500 * (attempt + 1));
    }
  }
  throw lastError;
}

async function requestTwoFactorAutogen(apiKey, phoneKey, template) {
  const pathSuffix = template
    ? `SMS/${phoneKey}/AUTOGEN/${encodeURIComponent(template)}`
    : `SMS/${phoneKey}/AUTOGEN`;
  const url = `https://2factor.in/API/V1/${apiKey}/${pathSuffix}`;

  const response = await getTwoFactor(url);
  const data = response?.data;
  console.log("[auth] 2factor send response:", {
    httpStatus: response?.status,
    template: template || "(default)",
    data,
  });

  if (twoFactorResponseOk(data)) {
    return { ok: true, data };
  }

  return {
    ok: false,
    detail: extractTwoFactorDetail(data, response?.status || 0),
  };
}

const sendOTP = async (mobile) => {
  const phoneKey = normalizePhoneForTwoFactor(mobile);
  console.log("[auth] OTP send raw mobile:", mobile, "→ 2factor phone key:", phoneKey);

  if (isDevOtpBypassEnabled()) {
    console.warn(
      "[auth] DEV_BYPASS_OTP: skipping SMS send (2factor). Use any 6-digit code to verify.",
    );
    clearOtpSession(phoneKey);
    return { Status: "Success", Details: "dev-bypass-no-sms" };
  }

  if (!phoneKey || phoneKey.length < 10) {
    throw createAuthError(
      "Please enter a valid mobile number.",
      400,
      "OTP_INVALID_MOBILE",
    );
  }

  const apiKey = getTwoFactorApiKey();
  if (!apiKey) {
    throw createAuthError(
      "OTP service is not configured. Please try again later.",
      503,
      "OTP_NOT_CONFIGURED",
    );
  }

  const template = getTwoFactorTemplateName();

  try {
    /** Prefer custom template when configured; fall back to default AUTOGEN. */
    const attempts = template ? [template, ""] : [""];
    let lastDetail = "SMS send failed";

    for (let i = 0; i < attempts.length; i += 1) {
      const attemptTemplate = attempts[i];
      const result = await requestTwoFactorAutogen(apiKey, phoneKey, attemptTemplate);

      if (result.ok) {
        const data = result.data;
        if (data?.Details && String(data.Details) !== "dev-bypass-no-sms") {
          rememberOtpSession(phoneKey, data.Details);
        }
        return data;
      }

      lastDetail = result.detail || lastDetail;

      // Custom templates are a common break point (unapproved/DLT/name mismatch).
      // Retry once with default AUTOGEN unless the failure is clearly non-retryable.
      const canFallback =
        i < attempts.length - 1 &&
        Boolean(attemptTemplate) &&
        !isTwoFactorNonRetryable(lastDetail);

      if (canFallback) {
        console.warn(
          "[auth] 2factor templated send failed; retrying without template:",
          {
            detail: lastDetail,
            templateFailed: isTwoFactorTemplateFailure(lastDetail),
          },
        );
        continue;
      }

      throw mapTwoFactorSendFailure(lastDetail);
    }

    throw mapTwoFactorSendFailure(lastDetail);
  } catch (error) {
    console.error("Error during mobile number authentication:", {
      message: error?.message,
      code: error?.code,
      statusCode: error?.statusCode,
      providerDetail: error?.providerDetail,
    });

    if (error?.statusCode && isOtpErrorCode(error?.code)) {
      throw error;
    }

    if (error?.code === "ECONNABORTED" || error?.code === "ETIMEDOUT") {
      throw createAuthError(
        "OTP service timed out. Please try again.",
        504,
        "OTP_TIMEOUT",
      );
    }

    if (
      error?.code === "ENOTFOUND" ||
      error?.code === "ECONNREFUSED" ||
      error?.code === "EAI_AGAIN"
    ) {
      throw createAuthError(
        "Unable to reach OTP service. Please try again.",
        502,
        "OTP_NETWORK",
      );
    }

    if (axios.isAxiosError?.(error) || error?.isAxiosError) {
      const detail =
        error.response?.data?.Details ||
        error.response?.data?.Message ||
        error.message;
      throw mapTwoFactorSendFailure(detail);
    }

    throw createAuthError(
      "Unable to send OTP right now. Please try again.",
      502,
      "OTP_SEND_FAILED",
      error?.message,
    );
  }
};

function isInvalidOrExpiredOtpDetail(detail) {
  const lower = String(detail || "").toLowerCase();
  if (!lower) return false;
  return (
    lower.includes("otp") ||
    lower.includes("code") ||
    lower.includes("session") ||
    lower.includes("invalid") ||
    lower.includes("expire") ||
    lower.includes("mismatch") ||
    lower.includes("not match") ||
    lower.includes("incorrect") ||
    lower.includes("already verified") ||
    lower.includes("no session")
  );
}

/**
 * Verify OTP with 2factor. Expected failures (wrong/expired OTP) return
 * `{ Status: "Error" }` so login responds 400 — not OTP_VERIFY_FAILED 502.
 * Only network/timeouts/true provider outages throw.
 */
const verifyOTP = async (payload) => {
  const otp = payload?.otp != null ? String(payload.otp).trim() : "";
  const phoneKey = normalizePhoneForTwoFactor(payload?.mobile);
  console.log("[auth] OTP verify phone key:", phoneKey);

  if (isDevOtpBypassEnabled()) {
    clearOtpSession(phoneKey);
    if (DEV_OTP_PATTERN.test(otp)) {
      console.warn("[auth] DEV_BYPASS_OTP: accepting 6-digit code without 2factor verify.");
      return { Status: "Success", Details: "dev-bypass" };
    }
    return { Status: "Error", Details: "Dev mode: enter any 6-digit OTP" };
  }

  if (!phoneKey || !otp) {
    return { Status: "Error", Details: "Missing mobile or OTP" };
  }

  if (!DEV_OTP_PATTERN.test(otp)) {
    return { Status: "Error", Details: "OTP must be exactly 6 digits" };
  }

  const apiKey = getTwoFactorApiKey();
  if (!apiKey) {
    throw createAuthError(
      "OTP service is not configured. Please try again later.",
      503,
      "OTP_NOT_CONFIGURED",
    );
  }

  const explicitSession =
    payload?.otpSessionId != null && String(payload.otpSessionId).trim()
      ? String(payload.otpSessionId).trim()
      : null;
  const sessionId = explicitSession || getOtpSession(phoneKey);

  try {
    let data;
    let httpStatus = 0;

    if (sessionId) {
      /** Official 2factor flow after AUTOGEN (session id from send response Details) */
      const url = `https://2factor.in/API/V1/${apiKey}/SMS/VERIFY/${encodeURIComponent(sessionId)}/${encodeURIComponent(otp)}`;
      const response = await getTwoFactor(url);
      httpStatus = response?.status || 0;
      data = response?.data;
      console.log("[auth] 2factor VERIFY (session) response:", {
        httpStatus,
        data,
      });
    } else {
      /**
       * Legacy fallback: VERIFY3 with phone + OTP (older code path).
       * Uses same normalized key as AUTOGEN send when possible.
       */
      const url = `https://2factor.in/API/V1/${apiKey}/SMS/VERIFY3/${encodeURIComponent(phoneKey)}/${encodeURIComponent(otp)}`;
      const response = await getTwoFactor(url);
      httpStatus = response?.status || 0;
      data = response?.data;
      console.warn("[auth] 2factor VERIFY3 (legacy, no session) response:", {
        httpStatus,
        data,
      });
    }

    if (twoFactorResponseOk(data)) {
      clearOtpSession(phoneKey);
      return data;
    }

    const detail = extractTwoFactorDetail(data, httpStatus);

    // Wrong OTP / expired session / client mistakes → soft failure (HTTP 400 upstream).
    // Do NOT throw OTP_VERIFY_FAILED — that was flooding ErrorLog as 502.
    if (
      httpStatus < 500 ||
      isInvalidOrExpiredOtpDetail(detail) ||
      !detail ||
      detail.startsWith("SMS provider HTTP 4")
    ) {
      return {
        Status: "Error",
        Details: detail || "Invalid or expired OTP",
      };
    }

    throw createAuthError(
      "Unable to verify OTP right now. Please try again.",
      502,
      "OTP_VERIFY_FAILED",
      detail,
    );
  } catch (error) {
    if (error?.statusCode && isOtpErrorCode(error?.code)) {
      throw error;
    }

    console.error("Error verifying OTP code:", {
      message: error?.message,
      code: error?.code,
      statusCode: error?.statusCode,
    });

    if (error?.code === "ECONNABORTED" || error?.code === "ETIMEDOUT") {
      throw createAuthError(
        "OTP verification timed out. Please try again.",
        504,
        "OTP_TIMEOUT",
      );
    }

    if (
      error?.code === "ENOTFOUND" ||
      error?.code === "ECONNREFUSED" ||
      error?.code === "EAI_AGAIN"
    ) {
      throw createAuthError(
        "Unable to reach OTP service. Please try again.",
        502,
        "OTP_NETWORK",
      );
    }

    throw createAuthError(
      "Unable to verify OTP right now. Please try again.",
      502,
      "OTP_VERIFY_FAILED",
      error?.message,
    );
  }
};

/**
 * SMS OTP for registration (not login). Uses same send/verify + dev bypass as /auth/login.
 * Mobile must call this instead of 2factor.in directly to avoid SMS cost in dev.
 */
export const handleSmsOtp = async (req, res) => {
  const { mobile, otp, otpSessionId } = req.body;

  if (!mobile) {
    return res.status(400).json({
      success: false,
      Status: "Error",
      message: "Mobile number is required",
    });
  }

  try {
    if (!otp) {
      const sent = await sendOTP(mobile);
      const bypass = isDevOtpBypassEnabled();
      return res.status(200).json({
        success: true,
        Status: "Success",
        message: bypass
          ? "Dev: SMS skipped — use any 6-digit code."
          : "OTP sent successfully",
        devOtpBypass: bypass,
        otpSessionId:
          bypass ||
          !sent?.Details ||
          String(sent.Details).includes("dev-bypass")
            ? undefined
            : sent.Details,
      });
    }

    const otpResponse = await verifyOTP({ mobile, otp, otpSessionId });
    if (otpResponse?.Status !== "Success") {
      return res.status(400).json({
        success: false,
        Status: "Error",
        errorCode: "OTP_INVALID",
        message: isDevOtpBypassEnabled()
          ? "Dev mode: OTP must be exactly 6 digits."
          : "Invalid or expired OTP. Please try again.",
      });
    }

    return res.status(200).json({
      success: true,
      Status: "Success",
      message: "OTP verified",
    });
  } catch (error) {
    console.error("handleSmsOtp:", {
      message: error?.message,
      code: error?.code,
      statusCode: error?.statusCode,
      providerDetail: error?.providerDetail,
    });

    const { statusCode, message, errorCode } = resolveAuthErrorResponse(error);
    const logMessage = error?.providerDetail
      ? `${message} | provider: ${error.providerDetail}`
      : message;
    const logErr = Object.assign(new Error(logMessage), {
      stack: error?.stack,
      code: error?.code,
      statusCode,
      providerDetail: error?.providerDetail,
    });

    // OTP provider noise — log for ops but don't page admin for every failed verify/send.
    logError(logErr, req, statusCode, "auth.controller - handleSmsOtp", {
      skipAdminNotify: statusCode < 500 || isOtpErrorCode(error?.code),
    });

    return res.status(statusCode).json({
      success: false,
      Status: "Error",
      message,
      ...(errorCode ? { errorCode } : {}),
    });
  }
};

export const handleLogin = async (req, res) => {
  const tStart = performance.now();
  const { mobile, otp, otpSessionId } = req.body;

  if (!mobile) {
    return res.status(400).json({
      success: false,
      message: "Mobile number is required",
    });
  }

  try {
    /**
     * =====================================================
     * STEP 1️⃣ → SEND OTP (NO OTP IN PAYLOAD)
     * =====================================================
     */
    if (!otp) {
      const sent = await sendOTP(mobile);
      const bypass = isDevOtpBypassEnabled();

      return res.status(200).json({
        success: true,
        step: "OTP_SENT",
        message: bypass
          ? "Dev: SMS skipped — use any 6-digit code as OTP."
          : "OTP sent successfully",
        devOtpBypass: bypass,
        otpSessionId:
          bypass ||
          !sent?.Details ||
          String(sent.Details).includes("dev-bypass")
            ? undefined
            : sent.Details,
      });
    }

    /**
     * =====================================================
     * STEP 2️⃣ → VERIFY OTP
     * =====================================================
     */
    const otpResponse = await verifyOTP({ mobile, otp, otpSessionId });

    if (otpResponse?.Status !== "Success") {
      // Expected client failure (wrong/expired OTP) — do not create ErrorLog spam.
      return res.status(400).json({
        success: false,
        errorCode: "OTP_INVALID",
        message: isDevOtpBypassEnabled()
          ? "Dev mode: OTP must be exactly 6 digits."
          : "Invalid or expired OTP. Please try again.",
      });
    }

    /**
     * =====================================================
     * STEP 3️⃣ → FETCH / CREATE USER
     * =====================================================
     */
    const t0 = performance.now();
    let user = await User.findOne({ mobile })
      .select(
        "_id name gender mobile address age geoLocation locale skills notificationConsent profilePicture status savedAddresses role",
      )
      .lean();
    const t1 = performance.now();
    console.log("User lookup time:", (t1 - t0).toFixed(2), "ms");

    // Auto-create user if not exists (login OTP flow — same client headers/body as register)
    if (!user) {
      const registrationSource = getRegistrationSourceFromRequest(req);
      user = await User.create({
        mobile,
        status: "ACTIVE",
        registrationSource,
      });

      void notifyAdminsOfNewUser(user).catch((notifyError) => {
        console.error("[Login] Admin new-user notify failed:", notifyError);
      });
    }

    /**
     * =====================================================
     * STEP 4️⃣ → ACCOUNT STATUS CHECKS
     * =====================================================
     */

    // If admin banned user
    if (user.status === "DISABLED") {
      return res.status(403).json({
        success: false,
        errorCode: "ACCOUNT_DISABLED",
        message: "Your account has been disabled. Please contact support.",
      });
    }

    // If user had deleted account earlier → Reactivate
    if (user.status === "DELETED") {
      console.log("Reactivating deleted account:", mobile);

      await User.updateOne({ _id: user._id }, { status: "ACTIVE" });

      user.status = "ACTIVE"; // update in response object
    }

    /**
     * =====================================================
     * STEP 5️⃣ → PROFILE COMPLETION FLOW
     * =====================================================
     */
    const token = generateToken(user);

    // if (!user.profilePicture?.trim()) {
    //   return res.status(403).json({
    //     success: false,
    //     errorCode: "SET_PROFILE_PICTURE_FIRST",
    //     message: "Please set your profile picture",
    //     userId: user._id,
    //     token,
    //   });
    // }

    /**
     * =====================================================
     * STEP 6️⃣ → SUCCESS LOGIN
     * =====================================================
     */
    const tEnd = performance.now();
    console.log("Total login time:", (tEnd - tStart).toFixed(2), "ms");

    const userPayload =
      user && typeof user.toObject === "function" ? user.toObject() : user;

    return res.status(200).json({
      success: true,
      message: "Login successful",
      user: {
        ...userPayload,
        isAdmin: userHasAdminAccess(userPayload),
      },
      token,
    });
  } catch (error) {
    console.error("Login Error:", {
      message: error?.message,
      code: error?.code,
      statusCode: error?.statusCode,
      providerDetail: error?.providerDetail,
      stack: error?.stack,
    });

    const { statusCode, message, errorCode } = resolveAuthErrorResponse(error);
    const logMessage = error?.providerDetail
      ? `${message} | provider: ${error.providerDetail}`
      : message;
    const logErr = Object.assign(new Error(logMessage), {
      stack: error?.stack,
      code: error?.code,
      statusCode,
      providerDetail: error?.providerDetail,
    });

    // A short or rejected number is a client mistake, not a server failure.
    if (statusCode >= 500) {
      logError(logErr, req, statusCode, "auth.controller - handleLogin", {
        skipAdminNotify: isOtpErrorCode(error?.code),
      });
    }

    return res.status(statusCode).json({
      success: false,
      message,
      ...(errorCode ? { errorCode } : {}),
    });
  }
};

/**
 * Admin app only: mobile + password (no OTP).
 * Credentials live in `appmetadatas`, one document per admin, inserted by hand.
 */
export const handleAdminLogin = async (req, res) => {
  const mobile = String(req.body?.mobile || "")
    .replace(/\D/g, "")
    .slice(-10);
  const password = String(req.body?.password || "");

  if (mobile.length !== 10) {
    return res.status(400).json({
      success: false,
      message: "Enter a valid 10-digit mobile number",
    });
  }
  if (!password.trim()) {
    return res.status(400).json({
      success: false,
      message: "Password is required",
    });
  }

  try {
    const credential = await findAdminCredential(mobile);
    if (!credential) {
      return res.status(401).json({
        success: false,
        errorCode: "INVALID_CREDENTIALS",
        message: "Invalid mobile or password",
      });
    }

    const matched = await verifyStoredPassword(password, credential.password);
    if (!matched) {
      return res.status(401).json({
        success: false,
        errorCode: "INVALID_CREDENTIALS",
        message: "Invalid mobile or password",
      });
    }

    const user = await User.findOne({ mobile }).select(
      "_id name gender mobile address age geoLocation locale skills notificationConsent profilePicture status savedAddresses role",
    );

    if (!user) {
      return res.status(403).json({
        success: false,
        errorCode: "ADMIN_NOT_REGISTERED",
        message:
          "This mobile is not registered yet. Sign it up once in the app, then sign in here.",
      });
    }

    if (user.status === "DISABLED" || user.status === "SUSPENDED") {
      return res.status(403).json({
        success: false,
        errorCode: "ACCOUNT_DISABLED",
        message: "This admin account is not active. Please contact support.",
      });
    }

    if (!looksLikeBcryptHash(credential.password)) {
      const hashed = await bcrypt.hash(password, 10);
      await storeAdminPasswordHash(mobile, hashed, credential.shape);
    }

    // The appmetadatas document is the admin list. Mark the account so the
    // rest of the admin API accepts it, without a separate role edit.
    if (!userHasAdminAccess(user)) {
      await User.updateOne({ _id: user._id }, { role: "ADMIN" });
      user.role = "ADMIN";
    }

    const token = generateToken(user);
    const userPayload =
      user && typeof user.toObject === "function" ? user.toObject() : { ...user };

    return res.status(200).json({
      success: true,
      message: "Login successful",
      user: {
        ...userPayload,
        isAdmin: true,
      },
      token,
    });
  } catch (error) {
    console.error("Admin login error:", error?.message || error);
    logError(error, req, 500, "auth.controller - handleAdminLogin");
    return res.status(500).json({
      success: false,
      message: "Could not sign in. Please try again.",
    });
  }
};

export const handleSendEmailVerificationCode = async (req, res) => {
  const email = normalizeEmailAddress(req.body?.email);
  try {
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({
        success: false,
        message: "Invalid email address",
      });
    }

    const emailUser = String(process.env.EMAIL_USER || "").trim();
    const emailPass = String(process.env.EMAIL_PASS || "").trim();
    if (!emailUser || !emailPass) {
      const configError = new Error(
        "Email sending is not configured (EMAIL_USER / EMAIL_PASS missing)",
      );
      configError.code = "EMAIL_NOT_CONFIGURED";
      configError.statusCode = 503;
      throw configError;
    }

    const user = await User.findOne({ "email.value": email });

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }
    const generatedCode = generateVerificationCode();
    user.emailVerificationCode = generatedCode;
    user.emailVerificationCodeExpires = new Date(Date.now() + 60 * 60 * 1000);
    await user.save();

    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: emailUser,
        pass: emailPass,
      },
    });

    const emailBody = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Verify Your Email</title>
    <style>
        body {
            font-family: Arial, sans-serif;
            line-height: 1.6;
            color: #333333;
            max-width: 600px;
            margin: 0 auto;
            padding: 20px;
        }
        .container {
            background-color: #ffffff;
            border-radius: 8px;
            padding: 30px;
            box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
        }
        .verification-code {
            font-size: 32px;
            font-weight: bold;
            letter-spacing: 8px;
            color: #2b5eb3;
            text-align: center;
            padding: 20px;
            margin: 20px 0;
            background-color: #f5f7fa;
            border-radius: 4px;
        }
        .header {
            text-align: center;
            margin-bottom: 30px;
        }
        .logo {
            width: 120px;
            height: 40px;
            background-color: #f0f0f0;
            margin: 0 auto;
            display: flex;
            align-items: center;
            justify-content: center;
            font-weight: bold;
            color: #666;
        }
        .footer {
            margin-top: 30px;
            font-size: 12px;
            color: #666666;
            text-align: center;
        }
    </style>
</head>
<body>
    <div class="container">
        <div class="header">
            <div class="logo">Labour App</div>
        </div>

        <h2>Verify Your Email Address</h2>

        <p>Hello,</p>

        <p>Thanks for signing up! Please use the verification code below to verify your email address:</p>

        <div class="verification-code">
           ${generatedCode}
        </div>

        <p>This code will expire in 60 minutes. If you didn't request this verification, please ignore this email.</p>

        <p>Best regards,<br>Labour App</p>

        <div class="footer">
            <p>This is an automated message, please do not reply to this email.</p>
            <p>© 2024 Your Company. All rights reserved.</p>
            <p>123 Business Street, City, Country</p>
        </div>
    </div>
</body>
</html>`;

    const fromAddress =
      String(process.env.EMAIL_FROM || "").trim() ||
      `"Apna Rojgar" <${emailUser}>`;

    const mailOptions = {
      from: fromAddress,
      to: user?.email?.value || email,
      subject: "Your Email Verification Code",
      html: emailBody,
    };

    await transporter.sendMail(mailOptions);

    res.status(200).json({
      success: true,
      message: "Verification code sent successfully",
    });
  } catch (error) {
    console.error(error);

    if (isSmtpAuthError(error)) {
      const authError = new Error(
        "Email service login failed. Update EMAIL_USER / EMAIL_PASS (Gmail App Password) on the server.",
      );
      authError.code = "EMAIL_SMTP_AUTH_FAILED";
      logError(authError, req, 503);
      return res.status(503).json({
        success: false,
        message:
          "Unable to send email right now. Please try again later or contact support.",
        errorCode: "EMAIL_SMTP_AUTH_FAILED",
      });
    }

    const statusCode = Number(error?.statusCode) || 500;
    logError(error, req, statusCode);
    res.status(statusCode).json({
      success: false,
      message:
        statusCode === 503
          ? error.message
          : "An error occurred while sending the verification code",
      ...(error?.code ? { errorCode: error.code } : {}),
    });
  }
};

export const handleVerifyEmailVerificationCode = async (req, res) => {
  const { _id } = req.user;
  const { code } = req.body;

  try {
    const user = await User.findOne({
      _id,
      emailVerificationCode: code,
      emailVerificationCodeExpires: { $gt: Date.now() },
    });

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "Invalid or expired verification code",
      });
    }

    user.email.isVerified = true;
    user.emailVerificationCode = null;
    user.emailVerificationCodeExpires = null;

    await user.save();

    res.status(200).json({
      success: true,
      message: "Email verified successfully",
    });
  } catch (error) {
    console.error(error);
    logError(error, req, 500);
    res.status(500).json({
      success: false,
      message: "An error occurred while verifying the email",
    });
  }
};

export const handleValidateToken = async (req, res) => {
  const authHeader = req.headers.authorization;

  if (!authHeader) {
    return res.status(200).json({
      errorCode: "TOKEN_NOT_VALID",
      message: "Token is missing",
    });
  }

  const token = authHeader.split(" ")[1];

  if (!token) {
    return res.status(200).json({
      errorCode: "TOKEN_NOT_VALID",
      message: "Token is missing",
    });
  }

  try {
    // Synchronous verification is faster than async version
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    // Only return essential data
    return res.status(200).json({
      errorCode: "TOKEN_VALID",
      message: "Token is valid",
      user: decoded,
    });
  } catch (error) {
    // Only check the error once
    const isInvalid =
      typeof error === "object" &&
      error !== null &&
      "name" in error &&
      ["TokenExpiredError", "JsonWebTokenError"].includes(error.name);

    if (isInvalid) {
      return res.status(200).json({
        errorCode: "TOKEN_NOT_VALID",
        message: "Invalid or expired token",
      });
    }

    console.error("Token validation failed:", error.message);

    return res.status(500).json({
      errorCode: "SERVER_ERROR",
      message: "Server error while validating token",
    });
  }
};
