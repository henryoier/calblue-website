// Shared pure logic, with no external service dependencies.
import * as device from "../js/device.js";
import { deviceLogicTests } from "./device.logic.js";
import { test, assert, equal } from "./runner.js";

deviceLogicTests(device, { test, assert, equal });
