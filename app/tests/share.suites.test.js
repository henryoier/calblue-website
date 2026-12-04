// Shared pure logic, with no external service dependencies.
import * as share from "../js/share.js";
import { shareLogicTests } from "./share.logic.js";
import { test, assert, equal } from "./runner.js";

shareLogicTests(share, { test, assert, equal });
