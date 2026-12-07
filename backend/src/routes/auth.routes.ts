import { Router } from "express";
import { AuthController } from "../controllers/auth.controller";
import { authenticate } from "../middleware/auth.middleware";

const router = Router();
const controller = new AuthController();

router.post("/login", controller.login);
router.post("/logout", controller.logout);
router.get("/me", authenticate(), controller.me);
router.post("/change-password", authenticate(), controller.changePassword);
router.post("/elevate", authenticate(), controller.elevate);
router.get("/pin", authenticate(), controller.pinStatus);
router.get("/switch-targets", authenticate(), controller.switchTargets);
router.post("/switch-to-cashier", authenticate(), controller.switchToCashier);
router.post("/pin", authenticate(), controller.setupPin);
router.post("/pin/reset", authenticate(), controller.resetPin);

export default router;
