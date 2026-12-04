// Shared pure logic, with no external service dependencies.
import * as qr from "../js/qr.js";
import { qrLogicTests } from "./qr.logic.js";
import { test, assert, equal } from "./runner.js";

qrLogicTests(qr, { test, assert, equal });
