// Shared pure logic and RPC doubles, with no external service dependencies.
import * as sessions from "../js/sessions.js";
import { sessionLogicTests } from "./sessions.logic.js";
import { sessionDataTests } from "./sessions.data.test.js";
import { test, assert, equal, testAsync } from "./runner.js";

sessionLogicTests(sessions, { test, assert, equal });
sessionDataTests(sessions, { testAsync });
