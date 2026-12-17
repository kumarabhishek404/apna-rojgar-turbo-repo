import mongoose from "mongoose";
import User from "../models/user.model.js";
import Service from "../models/service.model.js";
import logError from "../utils/addErrorLog.js";
import { buildCityAddressFilter } from "../utils/cityFromAddress.js";
import { getDistrictIndex, resolveDistrict } from "../utils/districtIndex.js";
import {
  normalizeRequirements,
  rankWorkersForService,
  relatedSkillSlugs,
} from "../utils/serviceWorkerMatch.js";

const WORKER_ROLES = ["WORKER"];
const WORKER_FIELDS =
  "name mobile countryCode role gender address geoLocation profilePicture status skills rating";

function appliedUserIds(service) {
  const ids = [];
  for (const entry of service?.appliedUsers || []) {
    const user = entry?.user;
    const userId = user && typeof user === "object" ? user._id : user;
    if (userId) ids.push(String(userId));
    for (const row of entry?.workers || []) {
      const worker = row?.worker;
      const workerId = worker && typeof worker === "object" ? worker._id : worker;
      if (workerId) ids.push(String(workerId));
    }
  }
  return ids;
}

function validPoint(geo) {
  const coordinates = geo?.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length < 2) return null;
  const lng = Number(coordinates[0]);
  const lat = Number(coordinates[1]);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  if (Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01) return null;
  return { type: "Point", coordinates: [lng, lat] };
}

/**
 * Active workers who share a required skill.
 * Nearby and same-district people are always included, plus a recent
 * national sample so a strong remote fit is not dropped.
 */
async function loadCandidates(baseQuery, service) {
  const byId = new Map();
  const add = (rows) => {
    for (const row of rows || []) {
      if (!row?._id) continue;
      const id = String(row._id);
      if (!byId.has(id)) byId.set(id, row);
    }
  };

  const point = validPoint(service.geoLocation);
  if (point) {
    try {
      const nearby = await User.aggregate([
        {
          $geoNear: {
            key: "geoLocation",
            near: point,
            distanceField: "distanceMeters",
            spherical: true,
            maxDistance: 300_000,
            query: baseQuery,
          },
        },
        { $limit: 150 },
        { $project: { password: 0, emailVerificationCode: 0 } },
      ]);
      add(nearby);
    } catch (error) {
      console.error(
        "[service-matches] geo search failed:",
        error?.message || error,
      );
    }
  }

  if (service.district) {
    try {
      const cityFilter = await buildCityAddressFilter(
        User,
        { role: { $in: WORKER_ROLES }, status: "ACTIVE" },
        service.district,
      );
      if (cityFilter) {
        const local = await User.find({ ...baseQuery, address: cityFilter })
          .select(WORKER_FIELDS)
          .limit(150)
          .lean();
        add(local);
      }
    } catch (error) {
      console.error(
        "[service-matches] district search failed:",
        error?.message || error,
      );
    }
  }

  const recent = await User.find(baseQuery)
    .select(WORKER_FIELDS)
    .sort({ updatedAt: -1 })
    .limit(120)
    .lean();
  add(recent);

  return [...byId.values()];
}

/**
 * GET /admin/services/:id/matches
 * Admin-only. Ranks workers against this service's skills, address, and pay.
 */
export const getAdminServiceMatches = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({
      success: false,
      message: "Invalid service id",
    });
  }

  try {
    const service = await Service.findById(id)
      .select("requirements address geoLocation employer appliedUsers")
      .lean();
    if (!service) {
      return res.status(404).json({
        success: false,
        message: "Service not found",
      });
    }

    const requirements = normalizeRequirements(service.requirements);
    if (!requirements.length) {
      return res.status(200).json({
        success: true,
        message: "This service has no skill requirements to match",
        data: { matches: [], total: 0 },
      });
    }

    let knownSlugs = [];
    try {
      const distinct = await User.distinct("skills.skill", {
        role: { $in: WORKER_ROLES },
        status: "ACTIVE",
      });
      knownSlugs = (distinct || []).filter((slug) => typeof slug === "string");
    } catch (error) {
      console.error(
        "[service-matches] skill lookup failed:",
        error?.message || error,
      );
    }

    const slugs = relatedSkillSlugs(knownSlugs, requirements);
    if (!slugs.length) {
      return res.status(200).json({
        success: true,
        message: "No matching skills found",
        data: { matches: [], total: 0 },
      });
    }

    let district = "";
    let districtIndex = null;
    try {
      districtIndex = await getDistrictIndex();
      district = resolveDistrict(districtIndex, service.address) || "";
    } catch (error) {
      console.error(
        "[service-matches] district index failed:",
        error?.message || error,
      );
    }

    const employerId = service.employer?._id || service.employer;
    const baseQuery = {
      role: { $in: WORKER_ROLES },
      status: "ACTIVE",
      "skills.skill": { $in: slugs },
    };
    if (employerId && mongoose.Types.ObjectId.isValid(String(employerId))) {
      baseQuery._id = { $ne: employerId };
    }

    const candidates = await loadCandidates(
      baseQuery,
      { ...service, district },
    );

    const districtsByWorkerId = {};
    if (districtIndex) {
      for (const worker of candidates) {
        districtsByWorkerId[String(worker._id)] =
          resolveDistrict(districtIndex, worker.address) || "";
      }
    }

    const { matches, total } = rankWorkersForService({
      service: { ...service, district },
      workers: candidates,
      appliedIds: appliedUserIds(service),
      districtsByWorkerId,
    });

    return res.status(200).json({
      success: true,
      message: "Matching workers fetched successfully",
      data: { matches, total },
    });
  } catch (error) {
    logError(error, req, 500, "admin - service matches");
    return res.status(500).json({
      success: false,
      message: error?.message || "Failed to find matching workers",
    });
  }
};
