// Shared RPC doubles for the management calls with sessions switched on; no external service.
import * as pickup from "../js/pickup.js";
import { pickupSessionDataTests } from "./pickup.sessions.data.test.js";
import { testAsync } from "./runner.js";

pickupSessionDataTests(pickup, { testAsync });
