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

/**
 * Attendance between two dates: how often each player played, and what each owes at a price for
 * one session of each type. The prices start from the fee list (the fee in force on the last day
 * shown) and can be typed over on the page, to see what another price comes to: nothing typed
 * here is saved. The amount is the column beside the name: on a phone it is on the screen without
 * scrolling the table sideways. The sessions of those dates are a second table, folded away.
 * `finishing` false: sessions are not finished one by one, so the page says nothing of it.
 */
export function attendanceView(mainEl, { service, fees = null, finishing = true, context = {}, today = sessionClubToday(), save = saveFile } = {}) {
  const quarter = sessionQuarter(today) || { from: today, to: today };
  mount(mainEl, html`
    <section class="app-sessions app-sessions-admin" aria-labelledby="attendance-title">
      <header class="app-sessions-head">
        <h1 id="attendance-title">Attendance</h1>
        <p class="app-muted">Who played between two dates, and what each player owes. The club does not take roll:
          everyone on a session's list at kick-off counts as having played.</p>
      </header>
      <form data-report-form class="app-sessions-fields">
        <div class="app-sessions-field"><label for="report-from">From</label>
          <input id="report-from" name="from" type="date" value="${quarter.from}"></div>
        <div class="app-sessions-field"><label for="report-to">To</label>
          <input id="report-to" name="to" type="date" value="${quarter.to}"></div>
        <button type="submit" class="app-button">Show</button>
      </form>
      <p data-sessions-status role="status" aria-live="polite" tabindex="-1"></p>
      <div data-sessions-error class="app-error" role="alert" tabindex="-1" hidden></div>
      <div data-report-body aria-busy="true"></div>
    </section>
  `);
  const section = mainEl.querySelector(".app-sessions");
  const body = section.querySelector("[data-report-body]");
  const form = section.querySelector("[data-report-form]");
  const view = adminScreen(mainEl, section, context);
  const available = typeof service?.report === "function";
  let controller = null;
  let report = null;
  let generation = 0;
  // What stands in each price field. A price the admin typed is kept when other dates are shown;
  // the others start from the fee list, which is read once.
  const typed = Object.fromEntries(FEE_TYPES.map((type) => [type, ""]));
  const touched = new Set();
  let feeRows = null;

  /** The prices as numbers of dollars; null for a field that is empty or does not hold a price. */
  const prices = () => Object.fromEntries(FEE_TYPES.map((type) => [type, typed[type].trim() === "" ? null : feeAmount(typed[type])]));

  /**
   * Writes what each player owes into the cells that are on the page. Typing a price changes
   * the numbers without drawing the table, or the field being typed in, again.
   */
  function amounts() {
    if (!report) return;
    const now = prices();
    let cents = 0; let known = true;
    for (const player of report.players) {
      const amount = sessionAmountDue(player, now);
      const cell = body.querySelector(`[data-report-amount="${player.player_id}"]`);
      if (cell) cell.textContent = sessionAmountText(amount);
      if (amount === null) known = false; else cents += Math.round(amount * 100);
    }
    const sum = body.querySelector("[data-report-amount-total]");
    if (sum) sum.textContent = sessionAmountText(known ? cents / 100 : null);
    for (const type of FEE_TYPES) {
      const input = body.querySelector(`[data-report-price="${type}"]`);
      if (input) input.setAttribute("aria-invalid", typed[type].trim() !== "" && now[type] === null ? "true" : "false");
    }
  }

  function render() {
    if (!report) { mount(body, null); return; }
    const open = report.sessions.filter((session) => session.status !== "locked").length;
    // The club does not take roll. An absence or an excuse recorded in the database is shown when there is one.
    const marks = [...report.sessions, ...report.players].some((row) => row.absent > 0 || row.excused > 0);
    // Sessions played in another club's team have a column of their own when there are any.
    const others = [...report.sessions, ...report.players].some((row) => row.outside > 0);
    const sum = (read) => report.players.reduce((total, player) => total + read(player), 0);
    mount(body, html`
      <p data-report-summary>${feeDateText(report.from)} to ${feeDateText(report.to)}: ${report.sessions.length} ${
        report.sessions.length === 1 ? "session" : "sessions"}${open && finishing === true ? `, ${open} not finished yet` : ""}.</p>
      <form data-report-prices class="app-report-prices" autocomplete="off" novalidate>
        <fieldset><legend>Price for one session</legend>
          <div class="app-sessions-fields">${FEE_TYPES.map((type) => html`<div class="app-sessions-field">
            <label for="report-price-${type}">${sessionTypeLabel(type)}</label>
            <input id="report-price-${type}" name="${type}" type="text" inputmode="decimal" maxlength="8" placeholder="$"
              data-report-price="${type}" value="${typed[type]}"></div>`)}</div>
        </fieldset>
        <p class="app-muted" data-report-prices-note>Amount due is the sessions played times these prices. They start from the Fees page. A price typed here is for this page only: it is not saved.</p>
        ${others ? html`<p class="app-muted" data-report-outside-note>Sessions played in another club's team are counted under “Other clubs' teams” and are in no amount due: that club collects for them.</p>` : null}
      </form>
      <h2>By player</h2>
      ${report.players.length ? html`<div class="app-sessions-scroll"><table class="app-sessions-table" data-report-players>
        <thead><tr><th scope="col">Player</th><th scope="col">Amount due</th><th scope="col">Total played</th><th scope="col">Pickup</th>
          <th scope="col">Training</th><th scope="col">Games</th>${others ? html`<th scope="col" data-report-outside-head>Other clubs' teams</th>` : null}${
            marks ? html`<th scope="col">Absent</th><th scope="col">Excused</th>` : null}
          <th scope="col">Late cancels</th></tr></thead>
        <tbody>${report.players.map((player) => html`<tr><th scope="row">${player.display_name.trim() || "Unnamed player"}${
          player.has_account ? null : html` <span class="app-muted" data-report-no-account>(no account)</span>`}</th>
          <td data-report-amount="${player.player_id}"></td>
          <td data-report-total>${sessionPlayedTotal(player)}</td>
          <td>${player.pickup}</td><td>${player.training}</td><td>${player.games}</td>${
            others ? html`<td data-report-outside>${player.outside}</td>` : null}${
            marks ? html`<td>${player.absent}</td><td>${player.excused}</td>` : null}
          <td>${player.late_cancels}</td></tr>`)}</tbody>
        <tfoot><tr data-report-sum><th scope="row">Total</th><td data-report-amount-total></td><td>${sum(sessionPlayedTotal)}</td>
          <td>${sum((player) => player.pickup)}</td><td>${sum((player) => player.training)}</td><td>${sum((player) => player.games)}</td>${
            others ? html`<td>${sum((player) => player.outside)}</td>` : null}${
            marks ? html`<td>${sum((player) => player.absent)}</td><td>${sum((player) => player.excused)}</td>` : null}
          <td>${sum((player) => player.late_cancels)}</td></tr></tfoot>
        </table></div>
        <div class="app-sessions-actions">
          <button type="button" class="app-button" data-report-download="players">Download players (CSV)</button>
        </div>` : html`<p>Nobody attended or missed a session in these dates.</p>`}
      <details class="app-sessions-more" data-report-by-session>
        <summary>By session (${report.sessions.length})</summary>
        ${report.sessions.length ? html`<div class="app-sessions-scroll"><table class="app-sessions-table" data-report-sessions>
          <thead><tr><th scope="col">Date</th><th scope="col">Session</th><th scope="col">Signed up</th><th scope="col">Played</th>
            ${others ? html`<th scope="col">Other clubs' teams</th>` : null}${marks ? html`<th scope="col">Absent</th><th scope="col">Excused</th>` : null}</tr></thead>
          <tbody>${report.sessions.map((session) => html`<tr><td>${feeDateText(session.game_date)}</td>
            <th scope="row">${session.title.trim() || "Untitled session"} (${sessionTypeLabel(session.game_type).toLowerCase()}${
              // Where sessions are not finished one by one, only a session still to come is marked.
              session.status === "locked" || (finishing !== true && session.started) ? "" : `, ${sessionReportState(session, finishing).toLowerCase()}`})</th>
            <td>${session.signed_up}</td><td>${session.played}</td>${
              others ? html`<td data-report-session-outside>${session.outside}</td>` : null}${
              marks ? html`<td>${session.absent}</td><td>${session.excused}</td>` : null}
            </tr>`)}</tbody></table></div>
          <div class="app-sessions-actions">
            <button type="button" class="app-button" data-report-download="sessions">Download sessions (CSV)</button>
          </div>` : html`<p>No sessions in these dates.</p>`}
      </details>`);
    amounts();
  }

  async function load() {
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
    } catch (error) {
      if (ticket !== generation || !view.current()) return;
      report = null; render();
      view.say(error?.code === "access_denied" ? "Only admins can read attendance." : sessionProblemText(error?.code, true)
        .replace("Sessions could not be loaded.", "Attendance could not be loaded."), true, true);
    } finally {
      if (ticket === generation && view.current()) {
        for (const control of section.querySelectorAll("button, input")) control.disabled = false;
        body.setAttribute("aria-busy", "false");
      }
    }
  }

  form.addEventListener("submit", (event) => { event.preventDefault(); if (view.current()) void load(); });
  // The price fields are a form so that a phone shows its number keys; pressing Enter in one must not leave the page.
  body.addEventListener("submit", (event) => { event.preventDefault(); });
  body.addEventListener("input", (event) => {
    const type = event.target.dataset?.reportPrice;
    if (!type || !FEE_TYPES.includes(type) || !report || !view.current()) return;
    typed[type] = event.target.value; touched.add(type);
    amounts();
  });
  body.addEventListener("click", (event) => {
    const table = event.target.closest("button")?.dataset.reportDownload;
    if (!table || !report || !view.current()) return;
    save(`calblue-attendance-${table}-${report.from}-to-${report.to}.csv`, sessionReportCsv(report, table, table === "players" ? prices() : null, finishing === true));
    view.say(`The ${table} table was downloaded.`);
  });

  if (!available) view.say("Attendance could not be loaded. Check your connection and reload.", true);
  else void load();
  return () => { view.dispose(); generation += 1; controller?.abort(); };
}
