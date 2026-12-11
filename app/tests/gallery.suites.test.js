// Shared function-call doubles for the gallery album service, with no external service dependencies.
import * as gallery from "../js/gallery.js";
import { galleryLogicTests } from "./gallery.logic.js";
import { testAsync } from "./runner.js";

galleryLogicTests(gallery, { testAsync });
