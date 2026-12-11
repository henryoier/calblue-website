// Shared function-call doubles for the photographer service, with no external service dependencies.
import * as photographers from "../js/photographers.js";
import { photographerLogicTests } from "./photographers.logic.js";
import { testAsync } from "./runner.js";

photographerLogicTests(photographers, { testAsync });
