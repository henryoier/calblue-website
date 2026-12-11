// The upload queue's checks, shared with the command line.
import * as upload from "../js/photo-upload.js";
import { photoUploadLogicTests } from "./photo-upload.logic.js";
import { testAsync } from "./runner.js";

photoUploadLogicTests(upload, { testAsync });
