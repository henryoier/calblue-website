// The byte-level checks of a photo's file, shared with the command line.
import * as files from "../js/photo-files.js";
import { photoFileLogicTests } from "./photo-files.logic.js";
import { testAsync } from "./runner.js";

photoFileLogicTests(files, { testAsync });
