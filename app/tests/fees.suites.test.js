// Shared pure logic and query doubles, with no external service dependencies.
import * as fees from "../js/fees.js";
import { feeLogicTests } from "./fees.logic.js";
import { feeDataTests } from "./fees.data.test.js";
import { test, assert, equal, testAsync } from "./runner.js";

feeLogicTests(fees, { test, assert, equal });
feeDataTests(fees, { testAsync });
