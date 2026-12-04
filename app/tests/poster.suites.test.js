// Shared pure logic, with no external service dependencies.
import * as poster from "../js/poster.js";
import { posterLogicTests } from "./poster.logic.js";
import { test, assert, equal } from "./runner.js";

posterLogicTests(poster, { test, assert, equal });
