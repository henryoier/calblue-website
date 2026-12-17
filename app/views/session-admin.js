// Admin screens for sessions: the fee list, and the attendance report.
// All wording here is new copy.
import { html, mount } from "../js/dom.js";
import { createNotice } from "../js/notice.js";
import { FEE_TYPES, feeAmount, feeDate, feeDateText, feeInForce, feeText, feeUpcoming } from "../js/fees.js";
import { sessionAmountDue, sessionAmountText, sessionClubToday, sessionDate, sessionPlayedTotal, sessionProblemText,
  sessionQuarter, sessionReportCsv, sessionReportState, sessionTypeLabel } from "../js/sessions.js";

function adminScreen(mainEl, section, context) {
  let disposed = false;
  const notice = createNotice(section.querySelector("[data-sessions-status]"), section.querySelector("[data-sessions-error]"));
  const routeCurrent = () => !disposed && !context.signal?.aborted
    && (typeof context.isCurrent !== "function" || context.isCurrent());
  return {
    current: () => routeCurrent() && mainEl.contains(section),
    dispose: () => { disposed = true; notice.dispose(); },
    say: notice.say,
  };
}

function feeProblem(code) {
  switch (code) {
    case "stale_request": return "";
    case "access_denied": return "Only admins can set fees.";
    case "invalid_fee": return "Type the fee in dollars, such as 5 or 5.50 (0 for no fee), and choose the date it starts.";
    case "busy": return "A change is already in progress. Wait for its result.";
    case "unconfirmed": return "We could not confirm that the fee was saved. Reload to see the fee list before setting it again.";
    default: return "Fees could not be loaded. Check your connection and reload.";
  }
}

/** What pickup and training cost, and a form to change either from a date. */
export function feesView(mainEl, { service, context = {}, today = sessionClubToday() } = {}) {
  mount(mainEl, html`
    <section class="app-sessions app-sessions-admin" aria-labelledby="fees-title">
      <header class="app-state">
        <p class="app-eyebrow">Money</p><h1 id="fees-title">Fees</h1>
        <p>What a session costs each player who played. A change applies to sessions dated from the day you choose.
          Charges already written never change.</p>
      </header>
      <div class="app-sessions-actions">
        <button type="button" class="app-button" data-sessions-action="reload">Reload</button>
      </div>
      <p data-sessions-status role="status" aria-live="polite" tabindex="-1"></p>
      <div data-sessions-error class="app-error" role="alert" tabindex="-1" hidden></div>
      <div data-fees-list aria-busy="true"></div>
    </section>
  `);
  const section = mainEl.querySelector(".app-sessions");
  const list = section.querySelector("[data-fees-list]");
  const view = adminScreen(mainEl, section, context);
  const available = typeof service?.list === "function" && typeof service?.set === "function";
  const controllers = new Set();
  let rows = null;
  let generation = 0;
  let busy = false;
  const signal = () => { const controller = new AbortController(); controllers.add(controller); return controller.signal; };

  function controls() {
    for (const control of section.querySelectorAll("button, input")) control.disabled = busy || !available;
    list.setAttribute("aria-busy", busy ? "true" : "false");
  }

  function render() {
    if (!rows) { mount(list, null); return; }
    mount(list, FEE_TYPES.map((type) => {
      const label = sessionTypeLabel(type);
      const current = feeInForce(rows, type, today);
      const upcoming = feeUpcoming(rows, type, today);
      return html`
        <section class="app-state" data-fee-type="${type}" aria-labelledby="fee-${type}-title">
          <h2 id="fee-${type}-title">${label}</h2>
          <p data-fee-current>${current && current.amount > 0
            ? `${feeText(current.amount)} for each player who played, since ${feeDateText(current.effective_from)}.`
            : "No fee is set."}</p>
          ${upcoming.map((row) => html`<p data-fee-upcoming>From ${feeDateText(row.effective_from)}: ${feeText(row.amount).toLowerCase() === "no fee"
            ? "no fee" : feeText(row.amount)}.</p>`)}
          <form data-fee-form="${type}" class="app-sessions-fields">
            <div class="app-sessions-field"><label for="fee-${type}-amount">New fee, in dollars</label>
              <input id="fee-${type}-amount" name="amount" type="text" inputmode="decimal" autocomplete="off" maxlength="8"></div>
            <div class="app-sessions-field"><label for="fee-${type}-from">From</label>
              <input id="fee-${type}-from" name="from" type="date" value="${today}"></div>
            <button type="submit" class="app-button">Set the ${label.toLowerCase()} fee</button>
          </form>
        </section>`;
    }));
    controls();
  }

  async function load(message = "", failed = false) {
    if (!view.current() || !available) return;
    const ticket = ++generation;
    busy = true; controls();
    if (!message) view.say("Loading fees…");
    try {
      const loaded = await service.list({ signal: signal() });
      if (ticket !== generation || !view.current()) return;
      rows = loaded;
      busy = false; render();
      view.say(message, failed, Boolean(message));
    } catch (error) {
      if (ticket !== generation || !view.current()) return;
      rows = null; busy = false; render(); controls();
      view.say(feeProblem(error?.code), true);
    }
  }

  section.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (button?.dataset.sessionsAction === "reload" && !button.disabled && view.current()) void load();
  });
  section.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target;
    const type = form.dataset.feeForm;
    if (busy || !rows || !view.current() || !FEE_TYPES.includes(type)) return;
    const amount = form.elements.namedItem("amount").value;
    const from = form.elements.namedItem("from").value;
    busy = true; controls();
    view.say("Saving…");
    service.set(type, amount, from, { signal: signal() }).then((row) => {
      if (!view.current()) return;
      busy = false;
      return load(`The ${sessionTypeLabel(type).toLowerCase()} fee is ${row.amount > 0 ? feeText(row.amount) : "no fee"} from ${
        feeDateText(row.effective_from)}.`);
    }, (error) => {
      if (!view.current()) return;
      busy = false;
      // A fee that was typed wrongly changes nothing: keep the form as it is.
      if (error?.code === "invalid_fee" || error?.code === "busy") { controls(); view.say(feeProblem(error.code), true, true); return; }
      return load(feeProblem(error?.code), true);
    });
  });

  if (!available) view.say(feeProblem("load_failed"), true);
  else void load();
  return () => { view.dispose(); generation += 1; for (const controller of controllers) controller.abort(); };
}

// Hands a file to the browser's download. Tests replace it.
function saveFile(name, text) {
  const link = document.createElement("a");
  const address = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  link.href = address; link.download = name;
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(address), 0);
}

// The report calls games "friendly" in the fee list, but "games" in a player's counts.
const appearances = (player, type) => type === "friendly" ? player.games : player[type];
const shortPrice = (price) => sessionAmountText(price).replace(/\.00$/, "");
const shortDate = (date) => `${date.slice(5, 7)}/${date.slice(8)}/${date.slice(2, 4)}`;

function playerLine(player) {
  const outside = player.outside || 0;
  const counted = sessionPlayedTotal(player) - outside;
  if (outside) return counted ? `${counted} counted · ${outside} outside` : `${outside} outside · Other club collects`;
  const types = FEE_TYPES.filter((type) => appearances(player, type));
  return types.length === 1 ? `${sessionTypeLabel(types[0])} × ${counted}` : `${counted} counted`;
}

function playerName(player) {
  return player.display_name.trim() ? html`<span translate="no">${player.display_name.trim()}</span>` : "Unnamed player";
}

function reportPlayerCard(player) {
  return html`<details data-report-player="${player.player_id}">
    <summary><strong>${playerName(player)}</strong><span>${playerLine(player)}</span>
      <strong data-report-card-amount></strong></summary>
    <dl>
      <div><dt>Total played</dt><dd>${sessionPlayedTotal(player)}</dd></div>
      <div><dt>Pickup</dt><dd>${player.pickup}</dd></div>
      <div><dt>Training</dt><dd>${player.training}</dd></div>
      <div><dt>Games</dt><dd>${player.games}</dd></div>
      <div><dt>Other clubs' teams</dt><dd>${player.outside || 0}</dd></div>
      ${reportMarks(player)}
      <div><dt>Account</dt><dd>${player.has_account ? "Yes" : "No"}</dd></div>
    </dl>
  </details>`;
}

function reportMarks(row) {
  return html`<div><dt>Absent</dt><dd>${row.absent}</dd></div>
    <div><dt>Excused</dt><dd>${row.excused}</dd></div>
    <div><dt>Late cancels</dt><dd>${row.late_cancels}</dd></div>`;
}

function reportSessionCard(session, finishing) {
  const outside = session.outside || 0;
  return html`<details data-report-session="${session.id}">
    <summary><strong>${session.title.trim() ? html`<span translate="no">${session.title.trim()}</span>` : "Untitled session"}</strong>
      <time datetime="${session.game_date}">${shortDate(session.game_date)}</time><strong>Played ${session.played}</strong></summary>
    <dl>
      <div><dt>${sessionTypeLabel(session.game_type)}</dt><dd>${sessionReportState(session, finishing)}</dd></div>
      <div><dt>Signed up</dt><dd>${session.signed_up}</dd></div>
      <div><dt>CalBlue</dt><dd>${session.played - outside}</dd></div>
      <div><dt>Other clubs' teams</dt><dd>${outside}</dd></div>
      ${reportMarks(session)}
    </dl>
  </details>`;
}

/** Attendance and estimates for two dates. Both layouts and the download use the same prices. */
export function attendanceView(mainEl, { service, fees = null, finishing = true, context = {}, today = sessionClubToday(), save = saveFile } = {}) {
  const quarter = sessionQuarter(today) || { from: today, to: today };
  mount(mainEl, html`
    <section class="app-sessions app-sessions-admin app-report" aria-labelledby="attendance-title">
      <header class="app-sessions-head">
        <h1 id="attendance-title">Attendance &amp; dues</h1>
        <button type="button" data-report-download hidden>Export CSV</button>
      </header>
      <details class="app-report-fold" data-report-dates>
        <summary><strong data-report-range></strong><span>Date range</span></summary>
        <form data-report-form class="app-sessions-fields">
          <div class="app-sessions-field"><label for="report-from">From</label>
            <input id="report-from" name="from" type="date" value="${quarter.from}"></div>
          <div class="app-sessions-field"><label for="report-to">To</label>
            <input id="report-to" name="to" type="date" value="${quarter.to}"></div>
          <button type="submit" class="app-button">Show</button>
        </form>
        <p class="app-muted">The club does not take roll: everyone on a session's list at kick-off counts as having played.</p>
      </details>
      <p data-sessions-status role="status" aria-live="polite" tabindex="-1"></p>
      <div data-sessions-error class="app-error" role="alert" tabindex="-1" hidden></div>
      <div data-report-body aria-busy="true"></div>
    </section>
  `);
  const section = mainEl.querySelector(".app-sessions");
  const body = section.querySelector("[data-report-body]");
  const form = section.querySelector("[data-report-form]");
  const dates = section.querySelector("[data-report-dates]");
  const range = dates.querySelector("[data-report-range]");
  const download = section.querySelector("[data-report-download]");
  const view = adminScreen(mainEl, section, context);
  const available = typeof service?.report === "function";
  let controller = null;
  let report = null;
  let totals = null;
  let selected = "players";
  let generation = 0;
  // What stands in each price field. A price the admin typed is kept when other dates are shown;
  // the others start from the fee list, which is read once.
  const typed = Object.fromEntries(FEE_TYPES.map((type) => [type, ""]));
  const touched = new Set();
  let feeRows = null;

  /** The prices as numbers of dollars; null for a field that is empty or does not hold a price. */
  const prices = () => Object.fromEntries(FEE_TYPES.map((type) => [type, typed[type].trim() === "" ? null : feeAmount(typed[type])]));

  function showTable(table) {
    selected = table;
    for (const button of body.querySelectorAll("[data-report-view]")) {
      const active = button.dataset.reportView === selected;
      button.setAttribute("aria-pressed", String(active));
      body.querySelector(`#${button.getAttribute("aria-controls")}`).hidden = !active;
    }
    download.hidden = !report[selected].length;
    download.dataset.reportDownload = selected;
    download.setAttribute("aria-label", selected === "players" ? "Export CSV by player" : "Export CSV by session");
  }

  // Both sets of rows follow the CSV's player order. Change only the numbers while typing:
  // the input keeps focus and open cards stay open.
  function amounts() {
    const now = prices();
    const cells = body.querySelectorAll("[data-report-amount]");
    const cards = body.querySelectorAll("[data-report-card-amount]");
    let cents = 0; let known = true;
    report.players.forEach((player, i) => {
      const amount = sessionAmountDue(player, now);
      const text = sessionAmountText(amount);
      if (cells[i].textContent !== text) cells[i].textContent = cards[i].textContent = text;
      if (amount === null) known = false; else cents += Math.round(amount * 100);
    });
    const total = sessionAmountText(known ? cents / 100 : null);
    if (cells.length) body.querySelector("[data-report-amount-total]").textContent = total;
    body.querySelector("[data-report-estimate]").textContent = total;
    body.querySelector("[data-report-missing]").hidden = known;
    body.querySelector("[data-report-override]").hidden = !touched.size;

    // A single multiplier is truthful only if every type actually played has the same price.
    const used = FEE_TYPES.filter((type) => appearances(totals, type));
    const rates = new Set(used.map((type) => now[type]));
    const counted = sessionPlayedTotal(totals) - totals.outside;
    const multiplier = known && rates.size === 1 ? ` × ${shortPrice(now[used[0]])}` : "";
    body.querySelector("[data-report-counted]").textContent = `${counted} counted${multiplier}`;
    for (const type of FEE_TYPES) {
      const input = body.querySelector(`[data-report-price="${type}"]`);
      const invalid = typed[type].trim() !== "" && now[type] === null;
      input.setAttribute("aria-invalid", String(invalid));
      body.querySelector(`[data-report-invalid="${type}"]`).hidden = !invalid;
      const rate = body.querySelector(`[data-report-rate="${type}"]`);
      rate.hidden = now[type] === null && !invalid && !used.includes(type);
      rate.textContent = `${sessionTypeLabel(type)} ${shortPrice(now[type])}`;
    }
  }

  function render() {
    download.hidden = true;
    if (!report) { mount(body, null); return; }
    range.textContent = `${shortDate(report.from)} to ${shortDate(report.to)}`;
    const open = report.sessions.filter((session) => session.status !== "locked").length;
    // The club does not take roll. An absence or an excuse recorded in the database is shown when there is one.
    const marks = [...report.sessions, ...report.players].some((row) => row.absent > 0 || row.excused > 0);
    // Sessions played in another club's team have a column of their own when there are any.
    const others = [...report.sessions, ...report.players].some((row) => row.outside > 0);
    const columns = ["pickup", "training", "games", "outside", "absent", "excused", "late_cancels"];
    totals = Object.fromEntries(columns.map((key) => [key, report.players.reduce((sum, player) => sum + (player[key] || 0), 0)]));
    const played = sessionPlayedTotal(totals);
    const count = report.sessions.length;
    mount(body, html`
      <div class="app-report-summary" data-report-summary>
        <div><strong>Estimated for CalBlue</strong>
          <span data-report-session-count>${count} ${count === 1 ? "session" : "sessions"}${open && finishing === true ? ` · ${open} not finished yet` : ""}</span></div>
        <div aria-live="polite" aria-atomic="true">
          <strong data-report-estimate></strong><strong data-report-counted></strong>
          <span data-report-missing hidden>Enter a valid price for each type played.</span>
        </div>
        <div><span data-report-played>${played} ${played === 1 ? "appearance" : "appearances"}</span> ·
          <span data-report-outside-note>${totals.outside} outside${totals.outside ? ", collected by other clubs" : ""}</span></div>
      </div>
      <details class="app-report-fold" data-report-pricing>
        <summary><strong>Prices<span data-report-override hidden>This page only</span></strong>
          <span class="app-report-rates">${FEE_TYPES.map((type) => html`<span data-report-rate="${type}"></span>`)}</span></summary>
        <form data-report-prices class="app-report-prices" autocomplete="off" novalidate>
          <p class="app-muted" id="report-prices-note" data-report-prices-note>Prices start from Fees. Changes apply only to this page and its CSV. They are not saved.</p>
          <fieldset aria-describedby="report-prices-note"><legend>Price for one session</legend>
            <div class="app-sessions-fields">${FEE_TYPES.map((type) => html`<div class="app-sessions-field">
              <label for="report-price-${type}">${sessionTypeLabel(type)}</label>
              <input id="report-price-${type}" name="${type}" type="text" inputmode="decimal" maxlength="8" placeholder="$"
                data-report-price="${type}" value="${typed[type]}" aria-errormessage="report-invalid-${type}">
              <span id="report-invalid-${type}" data-report-invalid="${type}" hidden>Use 0 to 9999.99.</span></div>`)}</div>
          </fieldset>
          ${others ? html`<p class="app-muted">Sessions played in another club's team are counted under “Other clubs' teams” and are in no amount due: that club collects for them.</p>` : null}
        </form>
      </details>
      <div class="app-report-switch" role="group" aria-label="View attendance">
        <button type="button" id="report-by-player" data-report-view="players" aria-controls="report-players">By player</button>
        <button type="button" id="report-by-session" data-report-view="sessions" aria-controls="report-sessions">By session</button>
      </div>
      <section id="report-players" data-report-by-player aria-labelledby="report-by-player">
      ${report.players.length ? html`<div class="app-report-cards">${report.players.map(reportPlayerCard)}</div>
        <table class="app-sessions-table" data-report-players aria-labelledby="report-by-player">
        <thead><tr><th scope="col">Player</th><th scope="col">Amount due</th><th scope="col">Total played</th><th scope="col">Pickup</th>
          <th scope="col">Training</th><th scope="col">Games</th>${others ? html`<th scope="col" data-report-outside-head>Other clubs' teams</th>` : null}${
            marks ? html`<th scope="col">Absent</th><th scope="col">Excused</th>` : null}
          <th scope="col">Late cancels</th></tr></thead>
        <tbody>${report.players.map((player) => html`<tr><th scope="row">${playerName(player)}${
          player.has_account ? null : html` <span class="app-muted" data-report-no-account>(no account)</span>`}</th>
          <td data-report-amount="${player.player_id}"></td>
          <td data-report-total>${sessionPlayedTotal(player)}</td>
          <td>${player.pickup}</td><td>${player.training}</td><td>${player.games}</td>${
            others ? html`<td data-report-outside>${player.outside || 0}</td>` : null}${
            marks ? html`<td>${player.absent}</td><td>${player.excused}</td>` : null}
          <td>${player.late_cancels}</td></tr>`)}</tbody>
        <tfoot><tr data-report-sum><th scope="row">Total</th><td data-report-amount-total></td><td>${played}</td>
          <td>${totals.pickup}</td><td>${totals.training}</td><td>${totals.games}</td>${
            others ? html`<td>${totals.outside}</td>` : null}${
            marks ? html`<td>${totals.absent}</td><td>${totals.excused}</td>` : null}
          <td>${totals.late_cancels}</td></tr></tfoot>
        </table>` : html`<p>Nobody attended or missed a session in these dates.</p>`}
      </section>
      <section id="report-sessions" data-report-by-session aria-labelledby="report-by-session">
        ${count ? html`<div class="app-report-cards">${report.sessions.map((session) => reportSessionCard(session, finishing))}</div>
          <table class="app-sessions-table" data-report-sessions aria-labelledby="report-by-session">
          <thead><tr><th scope="col">Date</th><th scope="col">Session</th><th scope="col">Signed up</th><th scope="col">Played</th>
            ${others ? html`<th scope="col">Other clubs' teams</th>` : null}${marks ? html`<th scope="col">Absent</th><th scope="col">Excused</th>` : null}</tr></thead>
          <tbody>${report.sessions.map((session) => html`<tr><td>${feeDateText(session.game_date)}</td>
            <th scope="row">${session.title.trim() || "Untitled session"} (${sessionTypeLabel(session.game_type).toLowerCase()}${
              // Where sessions are not finished one by one, only a session still to come is marked.
              session.status === "locked" || (finishing !== true && session.started) ? "" : `, ${sessionReportState(session, finishing).toLowerCase()}`})</th>
            <td>${session.signed_up}</td><td>${session.played}</td>${
              others ? html`<td data-report-session-outside>${session.outside || 0}</td>` : null}${
              marks ? html`<td>${session.absent}</td><td>${session.excused}</td>` : null}
            </tr>`)}</tbody></table>` : html`<p>No sessions in these dates.</p>`}
      </section>
      <p class="app-muted" data-report-disclaimer>These are estimates, not payments received.</p>`);
    amounts();
    showTable(selected);
  }

  async function load(applyingDates = false) {
    if (!view.current() || !available) return;
    const from = form.elements.namedItem("from").value;
    const to = form.elements.namedItem("to").value;
    if (!sessionDate(from) || !sessionDate(to)) { view.say(sessionProblemText("invalid_range"), true, true); return; }
    const ticket = ++generation;
    controller?.abort();
    controller = new AbortController();
    for (const control of section.querySelectorAll("button, input")) control.disabled = true;
    body.setAttribute("aria-busy", "true");
    view.say("Loading attendance…");
    try {
      const loaded = await service.report(from, to, { signal: controller.signal });
      if (ticket !== generation || !view.current()) return;
      // The fee list gives the prices to start from. Without it the fields start empty: the
      // attendance is shown all the same.
      if (feeRows === null) {
        try { feeRows = typeof fees?.list === "function" ? await fees.list({ signal: controller.signal }) : []; }
        catch { feeRows = []; }
        if (ticket !== generation || !view.current()) return;
      }
      report = loaded;
      for (const type of FEE_TYPES) {
        if (touched.has(type)) continue;
        const fee = Array.isArray(feeRows) ? feeInForce(feeRows, type, report.to) : null;
        typed[type] = fee && Number.isFinite(fee.amount) ? fee.amount.toFixed(2) : "";
      }
      render();
      view.say("");
      if (applyingDates) {
        dates.open = false;
        dates.querySelector("summary").focus();
      }
    } catch (error) {
      if (ticket !== generation || !view.current()) return;
      report = null; render();
      range.textContent = "";
      dates.open = true;
      view.say(error?.code === "access_denied" ? "Only admins can read attendance." : sessionProblemText(error?.code, true)
        .replace("Sessions could not be loaded.", "Attendance could not be loaded."), true, true);
    } finally {
      if (ticket === generation && view.current()) {
        for (const control of section.querySelectorAll("button, input")) control.disabled = false;
        body.setAttribute("aria-busy", "false");
      }
    }
  }

  form.addEventListener("submit", (event) => { event.preventDefault(); if (view.current()) void load(true); });
  // The price fields are a form so that a phone shows its number keys; pressing Enter in one must not leave the page.
  body.addEventListener("submit", (event) => { event.preventDefault(); });
  body.addEventListener("input", (event) => {
    const type = event.target.dataset?.reportPrice;
    if (!type || !FEE_TYPES.includes(type) || !report || !view.current()) return;
    typed[type] = event.target.value; touched.add(type);
    amounts();
  });
  body.addEventListener("click", (event) => {
    const button = event.target.closest("[data-report-view]");
    if (button && !button.disabled && report && view.current()) showTable(button.dataset.reportView);
  });
  download.addEventListener("click", () => {
    if (download.disabled || download.hidden || !report || !view.current()) return;
    save(`calblue-attendance-${selected}-${report.from}-to-${report.to}.csv`,
      sessionReportCsv(report, selected, selected === "players" ? prices() : null, finishing === true));
    view.say(`The ${selected} table was downloaded.`);
  });

  if (!available) view.say("Attendance could not be loaded. Check your connection and reload.", true);
  else void load();
  return () => { view.dispose(); generation += 1; controller?.abort(); };
}
