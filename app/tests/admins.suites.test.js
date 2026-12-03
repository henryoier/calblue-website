// Shared query doubles for the admin service, with no external service dependencies.
import * as admins from "../js/admins.js";
import { adminDataTests } from "./admins.data.test.js";
import { testAsync } from "./runner.js";

adminDataTests(admins, { testAsync });
