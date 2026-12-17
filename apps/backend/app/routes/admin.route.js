import express from "express";
import {
  getAllRequests,
  getAdminAllServices,
  getAdminDirectRequests,
  getAdminAnalyticsEvents,
  getAdminAnalyticsSummary,
  getAdminErrorLogs,
  getAdminNotifications,
  getAdminPromotionPayments,
  getAllUsers,
  getAdminUser,
  getAdminUserCities,
  getAdminUserSkills,
  handleActivateUser,
  handleSuspendUser,
  handleUpdateUserVerification,
  handleExportRegistrations,
  handleExportServices,
  updateServiceListingFeature,
  updateAdminServiceStatus,
  createAdminUser,
  createAdminService,
} from "../controllers/admin.controller.js";
import { getAdminServiceMatches } from "../controllers/adminServiceMatches.controller.js";
import { verifyToken } from "../middlewares/auth.middleware.js";
import checkAdmin from "../middlewares/checkRole.middleware.js";
import userStatus from "../middlewares/userStatus.middleware.js";
import validate from "../middlewares/validate.middleware.js";
import { updateUserVerificationSchema } from "../validations/admin.validation.js";
const router = express.Router();

router.post("/export-registrations", handleExportRegistrations);
router.post("/export-services", handleExportServices);

router.use(verifyToken, userStatus);
router.post("/activate-user", checkAdmin, handleActivateUser);
router.delete("/suspend-user/:userId", checkAdmin, handleSuspendUser);
router.patch(
  "/users/:userId/verification",
  checkAdmin,
  validate(updateUserVerificationSchema),
  handleUpdateUserVerification,
);

router.get("/all-users", verifyToken, userStatus, checkAdmin, getAllUsers);
router.get("/users/:userId", verifyToken, userStatus, checkAdmin, getAdminUser);
router.get("/user-cities", verifyToken, userStatus, checkAdmin, getAdminUserCities);
router.get("/user-skills", verifyToken, userStatus, checkAdmin, getAdminUserSkills);
router.get("/error-logs", verifyToken, userStatus, checkAdmin, getAdminErrorLogs);
router.get(
  "/analytics-events",
  verifyToken,
  userStatus,
  checkAdmin,
  getAdminAnalyticsEvents
);
router.get(
  "/analytics-summary",
  verifyToken,
  userStatus,
  checkAdmin,
  getAdminAnalyticsSummary
);
router.get(
  "/notifications",
  verifyToken,
  userStatus,
  checkAdmin,
  getAdminNotifications
);

router.get(
  "/all-requests",
  verifyToken,
  userStatus,
  checkAdmin,
  getAllRequests
);

router.get(
  "/direct-requests",
  verifyToken,
  userStatus,
  checkAdmin,
  getAdminDirectRequests
);

router.get(
  "/promotion-payments",
  verifyToken,
  userStatus,
  checkAdmin,
  getAdminPromotionPayments
);

router.get(
  "/all-services",
  verifyToken,
  userStatus,
  checkAdmin,
  getAdminAllServices
);

router.get(
  "/services/:id/matches",
  verifyToken,
  userStatus,
  checkAdmin,
  getAdminServiceMatches
);

router.patch(
  "/services/:id/listing-feature",
  verifyToken,
  userStatus,
  checkAdmin,
  updateServiceListingFeature
);

router.patch(
  "/services/:id/status",
  verifyToken,
  userStatus,
  checkAdmin,
  updateAdminServiceStatus
);

router.post("/users", verifyToken, userStatus, checkAdmin, createAdminUser);
router.post("/services", verifyToken, userStatus, checkAdmin, createAdminService);

export default router;
