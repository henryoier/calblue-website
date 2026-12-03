// Shared logic, with no external service dependencies.
import * as presets from "../js/presets.js";
import { presetLogicTests } from "./presets.logic.js";
import { test, assert, equal, testAsync } from "./runner.js";

presetLogicTests(presets, { test, assert, equal, testAsync });
