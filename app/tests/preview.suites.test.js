// Shared pure logic, with no external service dependencies.
import * as preview from "../js/preview.js";
import { previewLogicTests } from "./preview.logic.js";
import { test, assert, equal } from "./runner.js";

previewLogicTests(preview, { test, assert, equal });
