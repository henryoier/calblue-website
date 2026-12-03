// Shared pure logic, with no external service dependencies.
import * as drafts from "../js/drafts.js";
import { draftLogicTests } from "./drafts.logic.js";
import { test, assert, equal, testAsync } from "./runner.js";

draftLogicTests(drafts, { test, assert, equal, testAsync });
