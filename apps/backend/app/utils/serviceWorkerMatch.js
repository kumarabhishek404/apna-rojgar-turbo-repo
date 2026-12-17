/**
 * Deep match of active workers to one service.
 *
 * A worker is scored on three signals the work actually asks for:
 *   skill    50%  exact slug, then English-label overlap
 *   location 30%  distance, same district, shared address words
 *   pay      20%  how close the worker's daily rate is to the offered rate
 *
 * Workers with no real skill overlap are left out. Everyone else is ranked
 * so the closest overall fit comes first.
 */
import { getSkillLabel } from "./skillLabels.js";

const SKILL_WEIGHT = 0.5;
const LOCATION_WEIGHT = 0.3;
const PAY_WEIGHT = 0.2;
const MIN_SKILL_SIMILARITY = 0.55;
const MATCH_LIMIT = 40;

const LABEL_STOP = new Set([
  "work",
  "works",
  "worker",
  "workers",
  "labour",
  "labor",
  "the",
  "and",
  "for",
  "job",
  "jobs",
]);

const ADDRESS_STOP = new Set([
  "india",
  "bharat",
  "road",
  "rd",
  "nagar",
  "colony",
  "street",
  "district",
  "state",
  "near",
  "village",
  "city",
  "pin",
  "dist",
]);

export function normalizeSkillKey(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function skillKeyOf(entry) {
  if (typeof entry === "string") return entry.trim();
  if (entry && typeof entry === "object") {
    return String(entry.skill || entry.name || "").trim();
  }
  return "";
}

function priceOf(entry) {
  if (!entry || typeof entry !== "object") return null;
  const value = Number(entry.pricePerDay);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function labelTokens(skillKey) {
  const label = `${getSkillLabel(skillKey)} ${skillKey}`;
  return [
    ...new Set(
      label
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((token) => token.length >= 3 && !LABEL_STOP.has(token)),
    ),
  ];
}

/** 1 = same skill, ~0.55 = related label, 0 = unrelated. */
export function skillSimilarity(requiredKey, workerKey) {
  const required = normalizeSkillKey(requiredKey);
  const worker = normalizeSkillKey(workerKey);
  if (!required || !worker) return 0;
  if (required === worker) return 1;

  const shorter = Math.min(required.length, worker.length);
  const longer = Math.max(required.length, worker.length);
  if (
    shorter >= 4 &&
    longer - shorter <= 3 &&
    (required.startsWith(worker) || worker.startsWith(required))
  ) {
    return 0.92;
  }

  const requiredTokens = labelTokens(requiredKey);
  const workerTokens = labelTokens(workerKey);
  if (!requiredTokens.length || !workerTokens.length) return 0;

  const workerSet = new Set(workerTokens);
  let shared = 0;
  for (const token of requiredTokens) {
    if (workerSet.has(token)) shared += 1;
  }
  if (!shared) return 0;

  const union = new Set([...requiredTokens, ...workerTokens]).size;
  const jaccard = shared / union;
  const contained =
    shared === requiredTokens.length || shared === workerTokens.length;
  if (
    contained &&
    (requiredTokens.length === 1 || workerTokens.length === 1 || jaccard >= 0.5)
  ) {
    return Math.max(0.74, Math.min(0.9, jaccard));
  }
  if (jaccard >= 0.5) return Math.min(0.9, 0.55 + jaccard * 0.3);
  return 0;
}

export function normalizeRequirements(requirements) {
  if (!Array.isArray(requirements)) return [];
  return requirements
    .map((req) => ({
      name: String(req?.name || req?.skill || "").trim(),
      payPerDay: Number(req?.payPerDay) || 0,
      count: Math.max(1, Number(req?.count) || 1),
    }))
    .filter((req) => req.name);
}

/** Stored skill slugs that are the same as, or closely related to, a requirement. */
export function relatedSkillSlugs(knownSlugs, requirements, min = MIN_SKILL_SIMILARITY) {
  const names = normalizeRequirements(requirements).map((req) => req.name);
  const pool = [
    ...new Set(
      [...names, ...(Array.isArray(knownSlugs) ? knownSlugs : [])]
        .map((slug) => String(slug || "").trim())
        .filter(Boolean),
    ),
  ];
  const related = [];
  for (const slug of pool) {
    if (names.some((name) => skillSimilarity(name, slug) >= min)) {
      related.push(slug);
    }
  }
  return related;
}

function coordinatesOf(geo) {
  const raw = geo?.coordinates;
  if (!Array.isArray(raw) || raw.length < 2) return null;
  const lng = Number(raw[0]);
  const lat = Number(raw[1]);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  if (Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

export function distanceKm(geoA, geoB) {
  const a = coordinatesOf(geoA);
  const b = coordinatesOf(geoB);
  if (!a || !b) return null;

  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function geoScore(km) {
  if (km == null) return null;
  if (km <= 5) return 100;
  if (km <= 15) return 92;
  if (km <= 30) return 80;
  if (km <= 50) return 66;
  if (km <= 100) return 46;
  if (km <= 200) return 24;
  if (km <= 400) return 12;
  return 6;
}

function addressTokens(address) {
  return [
    ...new Set(
      String(address || "")
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((token) => token.length >= 4 && !ADDRESS_STOP.has(token) && !/^\d+$/.test(token)),
    ),
  ];
}

export function locationFit({
  serviceDistrict,
  workerDistrict,
  serviceGeo,
  workerGeo,
  serviceAddress,
  workerAddress,
}) {
  const km = distanceKm(serviceGeo, workerGeo);
  const fromGeo = geoScore(km);
  const servicePlace = String(serviceDistrict || "").trim().toLowerCase();
  const workerPlace = String(workerDistrict || "").trim().toLowerCase();
  const sameDistrict = Boolean(servicePlace && workerPlace && servicePlace === workerPlace);
  const fromDistrict =
    servicePlace && workerPlace ? (sameDistrict ? 90 : 18) : null;

  let score = 28;
  if (fromGeo != null && fromDistrict != null) {
    score = Math.max(fromGeo, fromDistrict) * 0.8 + Math.min(fromGeo, fromDistrict) * 0.2;
  } else if (fromGeo != null) {
    score = fromGeo;
  } else if (fromDistrict != null) {
    score = fromDistrict;
  }

  const serviceWords = addressTokens(serviceAddress);
  const workerWords = new Set(addressTokens(workerAddress));
  const shared = serviceWords.filter((token) => workerWords.has(token)).length;
  const overlap =
    serviceWords.length && workerWords.size
      ? shared / new Set([...serviceWords, ...workerWords]).size
      : 0;
  if (overlap >= 0.34) score += 8;

  return {
    score: clamp(Math.round(score), 0, 100),
    distanceKm: km == null ? null : Math.round(km * 10) / 10,
    sameDistrict,
  };
}

/** 100 when the worker's rate sits next to the offered daily pay. */
export function payFitScore(workerPay, offeredPay) {
  const offered = Number(offeredPay);
  const asked = Number(workerPay);
  if (!Number.isFinite(offered) || offered <= 0) return 55;
  if (!Number.isFinite(asked) || asked <= 0) return 50;

  const ratio = asked / offered;
  if (ratio >= 0.85 && ratio <= 1.1) return 100;
  if (ratio >= 0.65 && ratio < 0.85) return 82;
  if (ratio >= 0.4 && ratio < 0.65) return 64;
  if (ratio < 0.4) return 48;
  if (ratio <= 1.25) return 58;
  if (ratio <= 1.5) return 32;
  return 12;
}

function weightedAverage(values, weights) {
  let sum = 0;
  let weight = 0;
  values.forEach((value, index) => {
    const itemWeight = Number(weights[index]) > 0 ? Number(weights[index]) : 0;
    sum += value * itemWeight;
    weight += itemWeight;
  });
  return weight > 0 ? sum / weight : 0;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function publicWorker(worker, district) {
  return {
    _id: worker?._id,
    name: worker?.name || "",
    mobile: worker?.mobile || "",
    countryCode: worker?.countryCode || "91",
    role: worker?.role || "WORKER",
    gender: worker?.gender || "",
    address: worker?.address || "",
    district: district || "",
    profilePicture: worker?.profilePicture || "",
    status: worker?.status || "",
    rating: {
      average: Number(worker?.rating?.average) || 0,
      count: Number(worker?.rating?.count) || 0,
    },
  };
}

/**
 * @returns {{ matches: object[], total: number }}
 * `total` is everyone who cleared the skill bar, before the top-N cut.
 */
export function rankWorkersForService({
  service,
  workers,
  appliedIds = [],
  districtsByWorkerId = {},
}) {
  const requirements = normalizeRequirements(service?.requirements);
  if (!requirements.length || !Array.isArray(workers) || !workers.length) {
    return { matches: [], total: 0 };
  }

  const applied = new Set((appliedIds || []).map((id) => String(id)));
  const serviceDistrict = service?.district || "";
  const ranked = [];

  for (const worker of workers) {
    const skills = Array.isArray(worker?.skills) ? worker.skills : [];
    const perRequirement = requirements.map((req) => {
      let best = { similarity: 0, workerSkill: "", workerPay: null };
      for (const entry of skills) {
        const key = skillKeyOf(entry);
        const similarity = skillSimilarity(req.name, key);
        if (similarity > best.similarity) {
          best = { similarity, workerSkill: key, workerPay: priceOf(entry) };
        }
      }
      return { ...req, ...best };
    });

    const matched = perRequirement.filter(
      (row) => row.similarity >= MIN_SKILL_SIMILARITY,
    );
    if (!matched.length) continue;

    const bestSimilarity = Math.max(...perRequirement.map((row) => row.similarity));
    const coverage = matched.length / perRequirement.length;
    const skillScore = clamp(
      Math.round(bestSimilarity * 100 * 0.82 + coverage * 100 * 0.18),
      0,
      100,
    );

    const workerId = String(worker?._id || "");
    const location = locationFit({
      serviceDistrict,
      workerDistrict: districtsByWorkerId[workerId] || worker?.district || "",
      serviceGeo: service?.geoLocation,
      workerGeo: worker?.geoLocation,
      serviceAddress: service?.address,
      workerAddress: worker?.address,
    });

    const payScore = weightedAverage(
      matched.map((row) => payFitScore(row.workerPay, row.payPerDay)),
      matched.map((row) => row.similarity),
    );

    const score = clamp(
      Math.round(
        skillScore * SKILL_WEIGHT +
          location.score * LOCATION_WEIGHT +
          payScore * PAY_WEIGHT,
      ),
      0,
      100,
    );

    ranked.push({
      score,
      skillScore,
      locationScore: location.score,
      payScore: Math.round(payScore),
      distanceKm: location.distanceKm,
      sameDistrict: location.sameDistrict,
      alreadyApplied: applied.has(workerId),
      matchedSkills: matched
        .map((row) => ({
          requirement: row.name,
          requirementLabel: getSkillLabel(row.name),
          workerSkill: row.workerSkill,
          workerSkillLabel: getSkillLabel(row.workerSkill),
          similarity: Math.round(row.similarity * 100) / 100,
          workerPay: row.workerPay,
          offeredPay: row.payPerDay || null,
          count: row.count,
        }))
        .sort((a, b) => b.similarity - a.similarity),
      worker: publicWorker(
        worker,
        districtsByWorkerId[workerId] || worker?.district || "",
      ),
    });
  }

  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const distanceA = a.distanceKm ?? Number.POSITIVE_INFINITY;
    const distanceB = b.distanceKm ?? Number.POSITIVE_INFINITY;
    if (distanceA !== distanceB) return distanceA - distanceB;
    const ratingA = a.worker.rating?.average || 0;
    const ratingB = b.worker.rating?.average || 0;
    if (ratingB !== ratingA) return ratingB - ratingA;
    return String(a.worker.name).localeCompare(String(b.worker.name));
  });

  return { matches: ranked.slice(0, MATCH_LIMIT), total: ranked.length };
}
