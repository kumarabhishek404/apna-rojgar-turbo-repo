import mongoose from "mongoose";
import User from "../../models/user.model.js";
import Service from "../../models/service.model.js";
import { uploadOnCloudinary } from "../../utils/cloudinary.js";
import { generateJobID } from "../../constants/functions.js";
import { updateUserStats } from "../../utils/updateState.js";
import logError from "../../utils/addErrorLog.js";
import { getEnglishTitles } from "../../utils/translations.js";
import { handleSendNotificationController } from "../notification.controller.js";
import Payment from "../../models/payment.model.js";
import { syncPromotionPaymentByOrderId, linkPaymentToService } from "../../utils/payment.service.js";
import { notifyMatchedUsersInBackground } from "../../utils/serviceNotificationHelpers.js";
import { notifyAdminsOfNewService } from "../../utils/notifyAdmins.js";

const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

function createHttpError(message, statusCode = 400, code = "BAD_REQUEST") {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

function getErrorStatusCode(error) {
  if (Number(error?.statusCode) >= 400) return Number(error.statusCode);
  if (error?.name === "ValidationError") return 400;
  if (error?.name === "CastError") return 400;
  return 500;
}

export const handleAddService = asyncHandler(async (req, res) => {
  try {
    console.log("Received request body:", req.body);

    const { _id } = req.user;

    const validateOnly =
      req.body?.validateOnly === "true" ||
      req.body?.validateOnly === true;

    const employer = await User.findById(_id);
    if (!employer) {
      throw createHttpError("Employer not found", 404, "EMPLOYER_NOT_FOUND");
    }

    const serviceData = await parseAndValidateRequest(req, employer);

    const promotionMeta = await resolveSocialMediaPromotion(req, _id);

    if (validateOnly) {
      return res.status(200).json({
        success: true,
        validated: true,
        message: "Service details verified. You can submit to publish.",
      });
    }

    const jobID = await generateJobID();

    const service = await createServiceEntry({
      ...serviceData,
      ...promotionMeta,
      employer: _id,
      jobID,
      images: [],
      uploadStatus: "PENDING",
    });

    if (promotionMeta?.socialMediaPromotion?.orderId) {
      await linkPaymentToService({
        orderId: promotionMeta.socialMediaPromotion.orderId,
        userId: _id,
        serviceId: service._id,
        serviceJobId: service.jobID,
      });
    }

    await updateUserStats(employer._id, "SERVICE_CREATED");

    // Fire-and-forget admin alert — keep create response fast.
    void notifyAdminsOfNewService(service, employer).catch((notifyError) => {
      console.error("[AddService] Admin new-service notify failed:", notifyError);
    });

    res.status(201).json({
      success: true,
      data: service,
      message: "Service created. Images are uploading in background.",
    });

    // Non-blocking side effects — response is already sent
    notifyMatchedUsersInBackground(service, _id, req);
    processImagesInBackground(service._id, req.files?.images || [], req);
  } catch (error) {
    const statusCode = getErrorStatusCode(error);
    if (statusCode >= 500) {
      await logError(error, req, statusCode, "employer.add-service", {
        skipAdminNotify: false,
      });
    }
    handleErrorResponse(res, error);
  }
});

export const handleUpdateService = async (req, res) => {
  const { _id } = req.user;
  const { serviceId } = req.body;

  if (!isValidObjectId(serviceId)) {
    await logError(new Error("Invalid service ID format"), req, 400);
    return res
      .status(400)
      .json({ success: false, message: "Invalid service ID format" });
  }

  try {
    const service = await getServiceById(serviceId, _id);
    if (!service) {
      await logError(new Error("Service not found or unauthorized"), req, 400);
      return res.status(404).json({
        success: false,
        message: "Service not found or unauthorized",
      });
    }

    console.log("Received request body:", JSON.stringify(req.body, null, 2));

    if (typeof req.body === "string") {
      req.body = JSON.parse(req.body);
    }

    const parsedData = await parseAndValidateRequest(req, null);

    if (!parsedData) {
      await logError(new Error("Invalid input data"), req, 400);
      return res.status(400).json({ message: "Invalid input data" });
    }

    console.log("req.files:", req.files);

    const savedImages = await resolveUpdatedServiceImages(req, service);

    const updatedService = await updateService(
      serviceId,
      parsedData,
      savedImages,
    );

    res.status(200).json({
      success: true,
      message: "Service updated successfully",
      data: updatedService,
    });
  } catch (error) {
    const statusCode = getErrorStatusCode(error);
    if (statusCode >= 500) {
      await logError(error, req, statusCode, "employer.update-service", {
        skipAdminNotify: false,
      });
    }
    handleErrorResponse(res, error);
  }
};

const parseAndValidateRequest = async (req, employerDoc = null) => {
  try {
    const {
      type,
      subType,
      description = "",
      geoLocation,
      startDate,
      address,
      requirements = "[]",
      facilities = "{}",
      duration,
      bookingType = "byService",
    } = req.body;

    if (
      !type ||
      !subType ||
      !address ||
      !startDate ||
      !duration ||
      !bookingType
    ) {
      throw createHttpError("Missing required fields", 400, "MISSING_FIELDS");
    }

    // ✅ Parse geoLocation
    let finalGeoLocation =
      typeof geoLocation === "string"
        ? safeParseJSON(geoLocation)
        : geoLocation;

    // ✅ Fallback to employer geoLocation when request doesn't include valid coordinates
    if (
      !finalGeoLocation ||
      !Array.isArray(finalGeoLocation.coordinates) ||
      finalGeoLocation.coordinates.length !== 2
    ) {
      const employer =
        employerDoc || (await User.findById(req.user._id));

      if (
        employer &&
        Array.isArray(employer.geoLocation?.coordinates) &&
        employer.geoLocation.coordinates.length === 2
      ) {
        finalGeoLocation = employer.geoLocation;
      }
    }

    // ✅ Keep service posting non-blocking even when geocoding/profile location is unavailable.
    if (
      !finalGeoLocation ||
      !Array.isArray(finalGeoLocation.coordinates) ||
      finalGeoLocation.coordinates.length !== 2
    ) {
      finalGeoLocation = {
        type: "Point",
        coordinates: [0, 0],
      };
    }

    const result = {
      type,
      subType,
      description,
      startDate: new Date(startDate),
      address,
      requirements: parseAndNormalizeRequirements(requirements),
      facilities: parseFacilities(facilities),
      duration: Number(duration),
      bookingType: String(bookingType),

      // ✅ ONLY geoLocation
      geoLocation: {
        type: "Point",
        coordinates: finalGeoLocation.coordinates, // [lng, lat]
      },
    };

    return result;
  } catch (error) {
    // Caller logs once — avoid double ErrorLog entries for the same request.
    throw error;
  }
};

/** Daily wage bounds for Indian blue-collar / skilled day rates (₹). */
const MIN_PAY_PER_DAY = 500;
/** Upper bound: already extreme for daily labour; rejects fake/spam amounts. */
const MAX_PAY_PER_DAY = 50_000;

/**
 * Parse requirements JSON and reject null/NaN/missing/fake payPerDay before Mongoose.
 * Empty pay was arriving as null (JSON.stringify(NaN)) and causing 500 ValidationError spam.
 */
const parseAndNormalizeRequirements = (requirements) => {
  let parsed;
  try {
    parsed = Array.isArray(requirements)
      ? requirements
      : JSON.parse(requirements);
  } catch (error) {
    console.error("Error parsing requirements:", error);
    throw createHttpError(
      "Invalid requirements format",
      400,
      "INVALID_REQUIREMENTS",
    );
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw createHttpError(
      "At least one worker requirement is required",
      400,
      "REQUIREMENTS_REQUIRED",
    );
  }

  return parsed.map((item, index) => {
    const name = String(item?.name || "").trim();
    const count = Number(item?.count);
    const rawPay = item?.payPerDay;
    const payPerDay =
      rawPay == null || rawPay === ""
        ? NaN
        : typeof rawPay === "number"
          ? rawPay
          : Number(String(rawPay).trim());

    if (!name) {
      throw createHttpError(
        `Requirement #${index + 1}: worker type is required`,
        400,
        "REQUIREMENT_NAME_REQUIRED",
      );
    }
    if (!Number.isFinite(count) || count < 1) {
      throw createHttpError(
        `Requirement #${index + 1}: worker count must be at least 1`,
        400,
        "REQUIREMENT_COUNT_INVALID",
      );
    }
    if (!Number.isFinite(payPerDay)) {
      throw createHttpError(
        `Requirement #${index + 1}: pay per day is required`,
        400,
        "PAY_PER_DAY_REQUIRED",
      );
    }
    if (!Number.isInteger(payPerDay) || !Number.isSafeInteger(payPerDay)) {
      throw createHttpError(
        `Requirement #${index + 1}: pay per day must be a whole rupee amount between ₹${MIN_PAY_PER_DAY} and ₹${MAX_PAY_PER_DAY}`,
        400,
        "PAY_PER_DAY_INVALID",
      );
    }
    if (payPerDay < MIN_PAY_PER_DAY) {
      throw createHttpError(
        `Requirement #${index + 1}: pay per day must be at least ₹${MIN_PAY_PER_DAY}`,
        400,
        "PAY_PER_DAY_TOO_LOW",
      );
    }
    if (payPerDay > MAX_PAY_PER_DAY) {
      throw createHttpError(
        `Requirement #${index + 1}: pay per day cannot exceed ₹${MAX_PAY_PER_DAY}`,
        400,
        "PAY_PER_DAY_TOO_HIGH",
      );
    }

    return {
      name,
      count,
      payPerDay,
      food: Boolean(item?.food),
      living: Boolean(item?.living),
      pf: Boolean(item?.pf),
      insurance: Boolean(item?.insurance),
    };
  });
};

const parseFacilities = (facilities) => {
  try {
    return typeof facilities === "string" ? JSON.parse(facilities) : facilities;
  } catch (error) {
    console.error("Error parsing facilities:", error);
    throw createHttpError(
      "Invalid facilities format",
      400,
      "INVALID_FACILITIES",
    );
  }
};

const parseBooleanField = (value) =>
  value === true || value === "true" || value === 1 || value === "1";

const resolveSocialMediaPromotion = async (req, employerId) => {
  const wantsPromotion = parseBooleanField(req.body?.promoteSocialMedia);
  const promotionOrderId = String(req.body?.promotionOrderId || "").trim();

  if (!wantsPromotion) {
    return {
      socialMediaPromotion: {
        enabled: false,
        orderId: "",
        amount: 0,
        status: "NONE",
      },
    };
  }

  if (!promotionOrderId) {
    throw new Error("Promotion payment order ID is required");
  }

  const payment = await Payment.findOne({
    orderId: promotionOrderId,
    user: employerId,
    purpose: "SERVICE_SOCIAL_PROMOTION",
  });

  if (!payment) {
    throw new Error("Promotion payment order not found");
  }

  if (payment.service) {
    throw new Error("This promotion payment is already linked to another service");
  }

  if (payment.status !== "PAID") {
    const syncedPayment = await syncPromotionPaymentByOrderId(promotionOrderId);
    if (!syncedPayment || syncedPayment.status !== "PAID") {
      throw new Error("Promotion payment is not completed");
    }
    payment.status = syncedPayment.status;
    payment.paidAt = syncedPayment.paidAt;
    payment.amount = syncedPayment.amount;
  }

  return {
    socialMediaPromotion: {
      enabled: true,
      orderId: payment.orderId,
      amount: payment.amount,
      status: "PAID",
      paidAt: payment.paidAt || new Date(),
    },
    promotionOrderId: payment.orderId,
  };
};

const processImages = async (images) => {
  if (!images || images.length === 0) {
    return [];
  }

  return await Promise.all(
    images.map(async (image) => {
      if (typeof image === "string") {
        return image;
      } else if (image?.path) {
        const uploadedImage = await uploadOnCloudinary(image.path);

        if (!uploadedImage) {
          throw new Error("Failed to upload image to cloudinary");
        }

        return uploadedImage;
      } else {
        throw new Error("Invalid image format");
      }
    }),
  );
};

const MAX_SERVICE_IMAGES = 3;

const parseExistingImages = (value) => {
  if (value == null || value === "") return null;
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(parsed)) return null;
  return parsed
    .map((item) => String(item || "").trim())
    .filter((item) => /^https?:\/\//i.test(item));
};

/**
 * Keep images the user still has selected, then append newly uploaded files.
 * Previous images must stay until the client explicitly drops them.
 */
const resolveUpdatedServiceImages = async (req, service) => {
  const currentImages = Array.isArray(service.images) ? service.images : [];
  const hasExistingImagesField = Object.prototype.hasOwnProperty.call(
    req.body || {},
    "existingImages",
  );
  const keptImages = hasExistingImagesField
    ? parseExistingImages(req.body.existingImages) || []
    : currentImages;

  const incomingFiles = req.files?.images || [];
  if (keptImages.length + incomingFiles.length > MAX_SERVICE_IMAGES) {
    throw createHttpError(
      `Maximum ${MAX_SERVICE_IMAGES} images allowed per service`,
      400,
      "TOO_MANY_IMAGES",
    );
  }

  const uploadedImages = incomingFiles.length
    ? await processImages(incomingFiles)
    : [];

  const merged = [];
  const seen = new Set();
  for (const url of [...keptImages, ...uploadedImages]) {
    const key = String(url || "").trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(key);
  }

  return merged;
};

const createServiceEntry = async (serviceData) => Service.create(serviceData);

const updateService = async (serviceId, parsedData, savedImages) => {
  return await Service.findByIdAndUpdate(
    serviceId,
    { ...parsedData, images: savedImages },
    { new: true }, // Ensures updated document is returned
  );
};


const isValidObjectId = (id) => mongoose.Types.ObjectId.isValid(id);
const getServiceById = async (serviceId, employerId) =>
  Service.findOne({ _id: serviceId, employer: employerId });

const handleErrorResponse = (res, error) => {
  const statusCode = getErrorStatusCode(error);
  const message =
    error?.name === "ValidationError"
      ? error.message || "Invalid service data"
      : error?.message || "Something went wrong";

  return res.status(statusCode).json({
    success: false,
    message,
    ...(error?.code ? { errorCode: error.code } : {}),
  });
};

const safeParseJSON = (data) => {
  try {
    return JSON.parse(data);
  } catch (err) {
    console.error("Invalid JSON format:", data, err);
    throw new Error("Invalid JSON format in request");
  }
};

const processImagesInBackground = async (serviceId, images, req) => {
  try {
    if (!images || images.length === 0) {
      await Service.findByIdAndUpdate(serviceId, {
        uploadStatus: "COMPLETED",
        uploadProgress: 100,
      });
      return;
    }

    await Service.findByIdAndUpdate(serviceId, {
      uploadStatus: "PROCESSING",
      uploadProgress: 0,
    });

    const total = images.length;
    const uploadedImages = new Array(total);

    const concurrency = 2;
    for (let i = 0; i < images.length; i += concurrency) {
      const batch = images.slice(i, i + concurrency);
      const results = await Promise.all(
        batch.map(async (image, batchIndex) => {
          const uploaded = await uploadOnCloudinary(image.path);
          if (!uploaded) throw new Error("Upload failed");
          uploadedImages[i + batchIndex] = uploaded;
          return uploaded;
        }),
      );

      const progress = Math.round(
        (uploadedImages.filter(Boolean).length / total) * 100,
      );
      await Service.findByIdAndUpdate(serviceId, { uploadProgress: progress });
    }

    await Service.findByIdAndUpdate(serviceId, {
      images: uploadedImages,
      uploadStatus: "COMPLETED",
      uploadProgress: 100,
    });
  } catch (error) {
    console.error("Background upload failed:", error);

    await Service.findByIdAndUpdate(serviceId, {
      uploadStatus: "FAILED",
    });

    await logError(error, req);
  }
};

/** Append images to an existing service (used by mobile two-phase upload). */
export const handleUploadServiceImages = asyncHandler(async (req, res) => {
  try {
    const { serviceId } = req.params;
    const { _id } = req.user;

    if (!isValidObjectId(serviceId)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid service ID" });
    }

    const service = await Service.findOne({
      _id: serviceId,
      employer: _id,
    });

    if (!service) {
      return res.status(404).json({
        success: false,
        message: "Service not found or unauthorized",
      });
    }

    const incoming = req.files?.images || [];
    const existingCount = Array.isArray(service.images)
      ? service.images.length
      : 0;

    if (existingCount + incoming.length > 3) {
      return res.status(400).json({
        success: false,
        message: "Maximum 3 images allowed per service",
      });
    }

    if (incoming.length === 0) {
      return res.status(400).json({
        success: false,
        message: "No images provided",
      });
    }

    res.status(202).json({
      success: true,
      message: "Images are uploading in background.",
      serviceId,
      accepted: incoming.length,
    });

    processImagesAppendInBackground(serviceId, incoming, existingCount, req);
  } catch (error) {
    await logError(error, req);
    handleErrorResponse(res, error);
  }
});

const processImagesAppendInBackground = async (
  serviceId,
  images,
  existingCount,
  req,
) => {
  try {
    await Service.findByIdAndUpdate(serviceId, {
      uploadStatus: "PROCESSING",
    });

    const total = existingCount + images.length;
    const newUrls = [];

    for (let i = 0; i < images.length; i++) {
      const uploaded = await uploadOnCloudinary(images[i].path);
      if (!uploaded) throw new Error("Upload failed");
      newUrls.push(uploaded);

      const progress = Math.round(((existingCount + i + 1) / total) * 100);
      await Service.findByIdAndUpdate(serviceId, { uploadProgress: progress });
    }

    await Service.findByIdAndUpdate(
      serviceId,
      {
        $push: { images: { $each: newUrls } },
        uploadStatus: "COMPLETED",
        uploadProgress: 100,
      },
      { new: true },
    );
  } catch (error) {
    console.error("Append upload failed:", error);
    await Service.findByIdAndUpdate(serviceId, { uploadStatus: "FAILED" });
    await logError(error, req);
  }
};

export const checkStatusOfImageUploading = async (req, res) => {
  try {
    const service = await Service.findById(req.params.id).select(
      "uploadStatus uploadProgress images",
    );

    if (!service) {
      return res.status(404).json({
        success: false,
        message: "Service not found",
      });
    }

    res.json({
      success: true,
      status: service.uploadStatus,
      progress: service.uploadProgress,
      images: service.images,
    });
  } catch (error) {
    console.error("Failed to check status:", error);
    res.status(500).json({ success: false });
  }
};
