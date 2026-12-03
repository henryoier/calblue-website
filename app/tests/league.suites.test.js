// Shared logic, with no external service dependencies.
import * as league from "../js/league.js";
import { leagueLogicTests } from "./league.logic.js";
import { test, assert, equal, testAsync } from "./runner.js";

leagueLogicTests(league, { test, assert, equal, testAsync });
