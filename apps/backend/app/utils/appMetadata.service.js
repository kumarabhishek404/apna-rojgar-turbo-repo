import AppMetadata from "../models/appMetadata.model.js";

export const APP_METADATA_KEYS = {
  SERVICE_PROMOTION_AMOUNT: "payments.service_promotion_amount",
};

/** One document per admin: key `admin.login.<10-digit mobile>`. */
export const ADMIN_LOGIN_KEY_PREFIX = "admin.login.";

export function adminLoginKey(mobile) {
  const digits = String(mobile || "").replace(/\D/g, "").slice(-10);
  return digits.length === 10 ? `${ADMIN_LOGIN_KEY_PREFIX}${digits}` : "";
}

const APP_METADATA_DEFAULTS = {
  [APP_METADATA_KEYS.SERVICE_PROMOTION_AMOUNT]: {
    value: 500,
    valueType: "number",
    description: "Amount in INR charged for social media service promotion",
  },
};

const coerceMetadataValue = (raw, valueType) => {
  if (raw === undefined || raw === null) return raw;

  switch (valueType) {
    case "number": {
      const num = Number(raw);
      return Number.isFinite(num) ? num : raw;
    }
    case "boolean":
      if (typeof raw === "boolean") return raw;
      return ["1", "true", "yes"].includes(String(raw).toLowerCase());
    case "json":
      if (typeof raw === "object") return raw;
      try {
        return JSON.parse(String(raw));
      } catch {
        return raw;
      }
    default:
      return String(raw);
  }
};

export const seedAppMetadataDefaults = async () => {
  for (const [key, config] of Object.entries(APP_METADATA_DEFAULTS)) {
    await AppMetadata.updateOne(
      { key },
      {
        $setOnInsert: {
          key,
          value: config.value,
          valueType: config.valueType,
          description: config.description || "",
        },
      },
      { upsert: true },
    );
  }
};

export const getMetadataEntry = async (key) => {
  return AppMetadata.findOne({ key }).lean();
};

export const getMetadataValue = async (key, fallback = null) => {
  const entry = await getMetadataEntry(key);
  if (!entry) return fallback;

  const coerced = coerceMetadataValue(entry.value, entry.valueType || "string");
  return coerced ?? fallback;
};

export const setMetadataValue = async (key, value, extras = {}) => {
  const defaults = APP_METADATA_DEFAULTS[key] || {};
  const doc = await AppMetadata.findOneAndUpdate(
    { key },
    {
      $set: {
        value,
        valueType: extras.valueType || defaults.valueType || "string",
        description: extras.description ?? defaults.description ?? "",
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  return doc;
};

/**
 * Password stored on an `appmetadatas` document. Two shapes are accepted so a
 * document can be inserted by hand in MongoDB:
 *   { key: "admin.login.9876543210", valueType: "json",
 *     value: { mobile: "9876543210", password: "..." } }
 *   { key: "admin.login.9876543210", valueType: "string", value: "..." }
 */
export function parseAdminCredential(entry, fallbackMobile = "") {
  if (!entry) return null;
  const fallback = String(fallbackMobile || "").replace(/\D/g, "").slice(-10);
  const value = coerceMetadataValue(entry.value, entry.valueType || "string");

  if (typeof value === "string") {
    const password = value.trim();
    if (!fallback || !password) return null;
    return { mobile: fallback, password, shape: "string" };
  }

  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const mobile = String(value.mobile || fallback || "")
    .replace(/\D/g, "")
    .slice(-10);
  const password = String(value.password || "");
  if (mobile.length !== 10 || !password) return null;
  return { mobile, password, shape: "json" };
}

export async function findAdminCredential(mobile) {
  const key = adminLoginKey(mobile);
  if (!key) return null;
  const entry = await getMetadataEntry(key);
  const parsed = parseAdminCredential(entry, mobile);
  if (!parsed || parsed.mobile !== String(mobile).replace(/\D/g, "").slice(-10)) {
    return null;
  }
  return parsed;
}

/** Replace a hand-entered plain password with a bcrypt hash in the same document. */
export async function storeAdminPasswordHash(mobile, hash, shape) {
  const key = adminLoginKey(mobile);
  if (!key || !hash) return;
  if (shape === "json") {
    await AppMetadata.updateOne(
      { key },
      {
        $set: {
          "value.password": hash,
          valueType: "json",
        },
      },
    );
    return;
  }
  await AppMetadata.updateOne(
    { key },
    { $set: { value: hash, valueType: "string" } },
  );
}

export const getPromotionAmount = async () => {
  const amount = await getMetadataValue(
    APP_METADATA_KEYS.SERVICE_PROMOTION_AMOUNT,
    APP_METADATA_DEFAULTS[APP_METADATA_KEYS.SERVICE_PROMOTION_AMOUNT].value,
  );
  const normalized = Number(amount);
  const fallback =
    APP_METADATA_DEFAULTS[APP_METADATA_KEYS.SERVICE_PROMOTION_AMOUNT].value;
  return Number.isFinite(normalized) && normalized > 0 ? normalized : fallback;
};
