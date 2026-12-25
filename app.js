"use strict";
/* «Бюджет» для одного человека. Своего сервера нет: страница обращается к скрипту таблицы сама (transport.js). */
{
  const TIME_ZONE = "Europe/Berlin";
  const PENDING_KEY = "budget-pending"; // после двоеточия — ID операции
  const CACHE_KEY = "budget-last"; // последние данные из таблицы: с ними форма открывается сразу
  const ERRORS = {
    no_answer: "Нет ответа от таблицы. Повторите: второй записи не появится",
    offline: "Связь прервалась. Повторите, не меняя данных: второй записи не появится",
    unauthorized: "Ключ не подходит, или на телефоне неверные дата и время",
    forbidden: "Для этого действия нет разрешения",
    not_found: "Операция не найдена. Возможно, её удалили из таблицы",
    busy: "Таблица занята. Повторите через несколько секунд",
    unverified: "Операция записана, но сверить её с таблицей не удалось. Нажмите «Сохранить» ещё раз: второй записи не появится",
    conflict: "Операцию уже изменили. Показана новая версия, проверьте её",
    not_configured: "Приложение не настроено",
  };
  const TYPES = ["Расход", "Доход"], BUDGETS = ["Семейный", "Бизнес"];
  const user = { name: OWNER.name };
  let CATEGORIES = {}, ACCOUNTS = [];
  let ready = false; // данные показаны, формой можно пользоваться

  const $ = (id) => document.getElementById(id);

  /* ---------- Даты: строки ГГГГ-ММ-ДД по времени Германии ---------- */
  const berlinDay = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
  const berlinTime = new Intl.DateTimeFormat("ru-RU", { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit" });
  function todayBerlin(now = new Date()) {
    const parts = berlinDay.formatToParts(now);
    const get = (type) => parts.find((p) => p.type === type).value;
    return `${get("year")}-${get("month")}-${get("day")}`;
  }
  const asUtc = (date) => new Date(`${date}T00:00:00Z`);
  function shiftDay(date, days) {
    const d = asUtc(date);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }
  function longDate(date) {
    return new Intl.DateTimeFormat("ru-RU", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" })
      .format(asUtc(date)).replace(/\s*г\.$/, "");
  }
  const TO_MONTH = ["январю", "февралю", "марту", "апрелю", "маю", "июню", "июлю", "августу", "сентябрю", "октябрю", "ноябрю", "декабрю"];
  const monthName = (month) => new Intl.DateTimeFormat("ru-RU", { timeZone: "UTC", month: "long" }).format(asUtc(`${month}-01`));
  const capital = (text) => text[0].toUpperCase() + text.slice(1);
  function shiftMonth(month, by) {
    const d = asUtc(`${month}-01`);
    d.setUTCMonth(d.getUTCMonth() + by);
    return d.toISOString().slice(0, 7);
  }
  const lastDay = (month) => shiftDay(`${shiftMonth(month, 1)}-01`, -1); // дата последнего дня месяца
  const shortDate = (date) => longDate(date).replace(/\s\d{4}$/, "");
  function dayTitle(date, today) {
    if (date === today) return `Сегодня, ${shortDate(date)}`;
    if (date === shiftDay(today, -1)) return `Вчера, ${shortDate(date)}`;
    return date.slice(0, 4) === today.slice(0, 4) ? shortDate(date) : longDate(date);
  }

  /* ---------- Деньги: целые центы, без ошибок округления ---------- */
  function money(cents) {
    const [whole, rest] = (cents / 100).toFixed(2).split(".");
    return `${whole.replace(/\B(?=(\d{3})+$)/g, "\u00a0")},${rest}\u00a0€`;
  }
  const euros = (cents) => money(Math.round(cents / 100) * 100).replace(",00", "");
  const signed = (cents, format) => `${cents > 0 ? "+" : cents < 0 ? "−" : ""}${format(Math.abs(cents))}`;
  function parseAmount(text) {
    const clean = text.replace(/[\s€]/g, "").replace(".", ",");
    const match = /^(\d{1,7})(?:,(\d{0,2}))?$/.exec(clean);
    if (!match) return null;
    return Number(match[1]) * 100 + Number((match[2] || "").padEnd(2, "0"));
  }

  /* ---------- Данные из таблицы ---------- */
  let operations = [];
  let loadedAt = 0;
  let stale = ""; // почему показанные данные могут не совпадать с таблицей
  let revision = 0; // растёт при каждом изменении списка: ответ, запрошенный раньше, уже устарел
  const explain = (error) => ERRORS[error.code] || "Не получилось. Повторите ещё раз";
  async function reload() {
    let data, asked;
    try {
      do { asked = revision; data = await api({ action: "list" }); } while (asked !== revision);
    } catch (error) { markStale(error); throw error; }
    revision++;
    stale = "";
    apply(data);
    loadedAt = Date.now();
    reconcile();
  }
  function apply(data) {
    operations = data.operations;
    CATEGORIES = data.categories;
    ACCOUNTS = data.accounts;
  }
  function remember() {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ operations, categories: CATEGORIES, accounts: ACCOUNTS })); } catch { /* в следующий раз откроется медленнее */ }
  }
  function recall() {
    try {
      const data = JSON.parse(localStorage.getItem(CACHE_KEY));
      if (!Array.isArray(data.operations) || !data.accounts.length || !data.categories["Расход|Семейный"]) return false;
      apply(data);
      return true;
    } catch { return false; }
  }
  function markStale(error) {
    stale = error.code === "unauthorized" ? ERRORS.unauthorized
      : `${error.code === "offline" ? "Нет связи" : "Таблица не ответила"}. Данные могут быть устаревшими`;
  }
  // Сервер точно отказал: такая отправка ничего не записала.
  const isRejected = (error) => ["forbidden", "bad_request"].includes(error.code) || /^invalid_/.test(error.code);
  /* ---------- Неподтверждённые операции ----------
     У каждой свой ключ в хранилище, поэтому вкладки не затирают операции друг друга.
     Запись исчезает, только когда операция найдена в таблице или пользователь от неё отказался. */
  const outbox = {
    items: new Map(),
    load() {
      try {
        const old = JSON.parse(localStorage.getItem(PENDING_KEY)); // формат предыдущей версии
        if (old) { this.put({ at: Date.now(), unknown: true, user: user.name, ...old }); localStorage.removeItem(PENDING_KEY); }
        for (const key of Object.keys(localStorage)) if (key.startsWith(`${PENDING_KEY}:`)) this.take(localStorage.getItem(key));
      } catch { /* хранилище недоступно: остаётся память */ }
    },
    take(text) {
      const item = JSON.parse(text);
      if (item.user === user.name) this.items.set(item.id, item);
    },
    list() { return [...this.items.values()].sort((a, b) => a.at - b.at); },
    put(item) {
      this.items.set(item.id, item);
      try { localStorage.setItem(`${PENDING_KEY}:${item.id}`, JSON.stringify(item)); } catch { /* останется в памяти */ }
    },
    remove(id) {
      this.items.delete(id);
      try { localStorage.removeItem(`${PENDING_KEY}:${id}`); } catch { /* нечего очищать */ }
    },
  };
  const sending = new Set(); // ID, по которым эта вкладка ждёт ответа
  let draftId = null; // неподтверждённая операция, которая сейчас в форме
  const sameOperation = (a, b) =>
    ["date", "type", "budget", "cents", "category", "account", "comment"].every((k) => a[k] === b[k]);

  function spentToday(budget) {
    const today = todayBerlin();
    return operations
      .filter((o) => o.type === "Расход" && o.budget === budget && o.date === today)
      .reduce((sum, o) => sum + o.cents, 0);
  }

  /* ---------- Сравнение с прошлым месяцем ----------
     Незаконченный месяц сравнивается с теми же числами прошлого, законченный — с целым.
     Операции с будущей датой в текущий месяц ещё не входят. */
  function compareMonth(month, budget, today = todayBerlin()) {
    const before = shiftMonth(month, -1), end = lastDay(month);
    const partial = month === today.slice(0, 7) && today < end;
    const to = partial ? today : end;
    const beforeEnd = lastDay(before);
    const beforeTo = partial && `${before}${today.slice(7)}` < beforeEnd ? `${before}${today.slice(7)}` : beforeEnd;
    const first = operations.reduce((min, o) => (o.date < min ? o.date : min), today);
    const rows = new Map();
    let now = 0, was = 0;
    for (const o of operations) {
      if (o.type !== "Расход" || o.budget !== budget) continue;
      const current = o.date >= `${month}-01` && o.date <= to;
      if (!current && !(o.date >= `${before}-01` && o.date <= beforeTo)) continue;
      if (!rows.has(o.category)) rows.set(o.category, { category: o.category, now: 0, was: 0, items: [] });
      const row = rows.get(o.category);
      if (current) { row.now += o.cents; row.items.push(o); now += o.cents; } else { row.was += o.cents; was += o.cents; }
    }
    const list = [...rows.values()];
    for (const row of list) {
      row.diff = row.now - row.was;
      // Заметный рост: больше 10 € и больше 20 %. Заметное снижение: больше 10 €.
      row.mark = row.diff > 1000 && row.diff * 5 > row.was ? "up" : row.diff < -1000 ? "down" : "";
      row.items.sort((a, b) => b.cents - a.cents || b.date.localeCompare(a.date));
    }
    const known = first <= beforeTo; // были ли тогда вообще записи
    list.sort((a, b) => (known ? b.diff - a.diff : 0) || b.now - a.now || a.category.localeCompare(b.category));
    return { month, before, to, beforeTo, partial, now, was, diff: now - was, known, first, list };
  }

  /* ---------- Форма (общая для внесения и редактирования) ---------- */
  function fillSelect(select, values, selected) {
    select.replaceChildren(...values.map((v) => new Option(v, v, false, v === selected)));
  }
  function createForm(formId) {
    const form = $(formId);
    form.querySelector("[data-fields]").append($("fields").content.cloneNode(true));
    const f = {};
    form.querySelectorAll("[data-name]").forEach((el) => {
      f[el.dataset.name] = el;
      el.id = `${formId}-${el.dataset.name}`;
      form.querySelector(`[data-for="${el.dataset.name}"]`).htmlFor = el.id;
    });
    const error = form.querySelector("[data-error]");
    const dateText = form.querySelector(".date-view span");
    error.id = `${formId}-error`;
    f.amount.setAttribute("aria-describedby", error.id);
    const status = form.querySelector("[data-status]");
    const submit = form.querySelector("[type=submit]");
    const submitText = submit.textContent;

    let date = "";
    function setDate(value) {
      date = value;
      f.date.value = value;
      dateText.textContent = longDate(value);
    }
    function refreshCategories(selected = f.category.value) {
      fillSelect(f.category, CATEGORIES[`${f.type.value}|${f.budget.value}`] || [], selected);
    }
    function setError(text) {
      error.textContent = text;
      f.amount.classList.toggle("bad", !!text);
      f.amount.setAttribute("aria-invalid", String(!!text));
    }

    f.type.addEventListener("change", () => refreshCategories());
    f.budget.addEventListener("change", () => refreshCategories());
    f.amount.addEventListener("input", () => setError(""));
    // «Сбросить» в календаре iOS очищает поле, а дата обязательна: вернуть прежнюю.
    f.date.addEventListener("change", () => setDate(f.date.value || date));
    f.date.addEventListener("click", () => {
      try { f.date.showPicker(); } catch { /* iOS откроет календарь сам */ }
    });

    return {
      form, f, setDate, setError,
      setLists() {
        const keep = [f.type.value, f.budget.value, f.category.value, f.account.value];
        fillSelect(f.type, TYPES, keep[0]);
        fillSelect(f.budget, BUDGETS, keep[1]);
        refreshCategories(keep[2]);
        fillSelect(f.account, ACCOUNTS, keep[3]);
        submit.disabled = !TYPES.length || !BUDGETS.length;
      },
      setStatus(text) {
        status.textContent = text;
        if (text) status.scrollIntoView({ block: "center" });
      },
      busy(on) {
        submit.disabled = on;
        submit.textContent = on ? "Сохраняю…" : submitText;
      },
      get date() { return date; },
      set(op) {
        setDate(op.date);
        f.type.value = op.type;
        f.budget.value = op.budget;
        refreshCategories(op.category);
        f.account.value = op.account;
        f.amount.value = (op.cents / 100).toFixed(2).replace(".", ",");
        f.comment.value = op.comment;
        setError("");
      },
      peek() {
        return {
          date, type: f.type.value, budget: f.budget.value, cents: parseAmount(f.amount.value),
          category: f.category.value, account: f.account.value, comment: f.comment.value.trim(),
        };
      },
      read() {
        const values = this.peek();
        if (!values.cents) {
          setError(f.amount.value.trim() ? "Проверьте сумму. Например: 25,50" : "Укажите сумму больше нуля");
          if (matchMedia("(pointer: coarse)").matches) f.amount.scrollIntoView({ block: "center" });
          else f.amount.focus();
          return null;
        }
        return values;
      },
    };
  }
  const add = createForm("addForm");
  const edit = createForm("editForm");
  function redraw() {
    add.setLists();
    edit.setLists();
    renderToday();
    renderHistory();
    renderNotice();
    renderMonth();
    remember();
  }

  /* ---------- Отрисовка ---------- */
  function renderToday(animate) {
    const budget = add.f.budget.value;
    const text = money(spentToday(budget));
    const sum = $("todaySum");
    const changed = sum.textContent !== text;
    sum.textContent = text;
    sum.classList.toggle("long", text.length > 11);
    const month = compareMonth(todayBerlin().slice(0, 7), budget);
    $("monthNow").textContent = `${capital(monthName(month.month))}: ${euros(month.now)}`;
    $("monthDiff").textContent = !month.known ? "" : Math.round(month.diff / 100)
      ? `${signed(month.diff, euros)} к ${TO_MONTH[Number(month.before.slice(5)) - 1]}` : "как в прошлом";
    $("monthDiff").classList.toggle("up", month.diff > 0);
    $("todayBudget").textContent = refreshing ? `${budget} · обновляю…` : budget;
    if (animate && changed) {
      sum.classList.remove("bump");
      void sum.offsetWidth;
      sum.classList.add("bump");
    }
  }
  function node(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
  }
  function renderRow(op) {
    const income = op.type === "Доход";
    const row = node(op.waiting ? "div" : "button", op.waiting ? "op waiting" : "op");
    row.dataset.id = op.id;
    if (!op.waiting) { row.type = "button"; row.disabled = !op.editable; }
    const time = node("span", "at", op.created ? berlinTime.format(op.created) : "—");
    if (!op.created) time.setAttribute("aria-label", "Время неизвестно");
    row.append(
      time,
      node("b", "", op.category),
      node("span", income ? "money in" : "money", `${income ? "+" : "−"}\u00a0${money(op.cents)}`),
      node("small", "", `${op.budget} · ${op.account}`),
    );
    if (op.comment) row.append(node("small", "note", op.comment));
    // Время относится к дню внесения. Если операция датирована другим днём, это видно.
    const entered = op.created && todayBerlin(op.created);
    if (entered && entered !== op.date) row.append(node("small", "note", `Внесено ${shortDate(entered)}`));
    if (op.waiting) {
      const busy = sending.has(op.id);
      row.append(node("small", "state", busy ? "Сохраняется…" : "Не подтверждено"));
      if (!busy) {
        const acts = node("div", "acts");
        for (const [action, text] of [["retry", "Повторить"], ["discard", "Не сохранять"]]) {
          const button = node("button", "", text);
          button.type = "button";
          button.dataset.action = action;
          button.dataset.id = op.id;
          acts.append(button);
        }
        row.append(acts);
      }
    }
    return row;
  }
  let futureOpen = false;
  function renderHistory() {
    const today = todayBerlin();
    const known = new Set(operations.map((o) => o.id));
    const waiting = outbox.list().filter((o) => !known.has(o.id)).map((o) => ({ ...o.values, id: o.id, created: o.at, waiting: true }));
    // Последняя внесённая сверху; без известного времени — ниже, в постоянном порядке по ID.
    const all = [...waiting, ...operations].sort((a, b) => !!b.waiting - !!a.waiting
      || (b.created || 0) - (a.created || 0) || String(a.id).localeCompare(String(b.id)));
    const days = new Map([[today, []]]);
    for (const op of all) {
      if (!days.has(op.date)) days.set(op.date, []);
      days.get(op.date).push(op);
    }
    const section = (date) => {
      const group = node("div", "day");
      group.append(...days.get(date).map(renderRow));
      if (!days.get(date).length) group.append(node("p", "none", "Сегодня операций пока нет"));
      return [node("h2", "", dayTitle(date, today)), group];
    };
    const dates = [...days.keys()].sort().reverse();
    const out = section(today);
    const future = dates.filter((d) => d > today).reverse();
    if (future.length) {
      const box = node("details", "future");
      box.open = futureOpen;
      box.addEventListener("toggle", () => { futureOpen = box.open; });
      const count = future.reduce((sum, d) => sum + days.get(d).length, 0);
      box.append(node("summary", "", `Будущие операции: ${count}`), ...future.flatMap(section));
      out.push(box);
    }
    out.push(...dates.filter((d) => d < today).flatMap(section));
    const top = $("history").scrollTop;
    $("historyList").replaceChildren(...out);
    $("history").scrollTop = top;
  }
  let shownMonth = "", shownBudget = ""; // пусто, пока экран «Месяц» закрыт
  const openCategories = new Set();
  function renderMonth() {
    if (!shownMonth) return;
    const today = todayBerlin(), m = compareMonth(shownMonth, shownBudget, today);
    const period = (to) => (to === lastDay(to.slice(0, 7)) ? `Весь ${monthName(to.slice(0, 7))}` : `1–${shortDate(to)}`).replace("1–1 ", "1 ");
    const then = period(m.beforeTo);
    $("monthName").textContent = `${capital(monthName(m.month))} ${m.month.slice(0, 4)}`;
    $("monthPrev").disabled = m.month <= m.first.slice(0, 7);
    $("monthNext").disabled = m.month >= today.slice(0, 7);
    $("monthBudgets").replaceChildren(...BUDGETS.map((budget) => {
      const button = node("button", "", budget);
      button.type = "button";
      button.dataset.budget = budget;
      button.setAttribute("aria-pressed", String(budget === shownBudget));
      return button;
    }));
    $("monthPeriod").textContent = period(m.to);
    $("monthSum").textContent = money(m.now);
    $("monthWas").textContent = m.known ? `${then}: ${money(m.was)}, разница ${signed(m.diff, money)}` : "Раньше записей нет, сравнивать не с чем";
    $("monthList").replaceChildren(...(m.list.length ? m.list.map((row) => {
      const box = node("details", "cat"), head = node("summary");
      box.open = openCategories.has(row.category);
      box.addEventListener("toggle", () => { openCategories[box.open ? "add" : "delete"](row.category); });
      head.append(node("b", "", row.category), node("span", "money", money(row.now)));
      if (m.known) head.append(node("small", "", `было ${money(row.was)}`),
        node("small", `diff ${row.mark}`, `${{ up: "▲ ", down: "▼ " }[row.mark] || ""}${row.diff ? signed(row.diff, money) : "без изменений"}`));
      box.append(head, ...row.items.map((o) => {
        const item = node("p", "item");
        item.append(node("span", "", [shortDate(o.date), o.comment || o.account].join(" · ")), node("span", "money", money(o.cents)));
        return item;
      }));
      if (!row.items.length) box.append(node("p", "item", "В этом месяце трат нет"));
      return box;
    }) : [node("p", "none", "Расходов нет")]));
    const late = m.known && m.first > `${m.before}-01` ? `Записи начались ${shortDate(m.first)}, поэтому сравнение неполное. ` : "";
    $("monthNote").textContent = !m.known ? "" : late + (m.partial
      ? "Сравниваются одинаковые дни двух месяцев. Платёж, прошедший в другой день, может временно исказить разницу." : "Сравниваются целые месяцы.");
  }
  function renderNotice() {
    const count = outbox.list().filter((o) => !sending.has(o.id)).length;
    const text = [stale, count && `Не подтверждено операций: ${count}`].filter(Boolean).join(". ");
    for (const place of ["home", "history"]) {
      $(`${place}Notice`).hidden = !text;
      $(`${place}NoticeText`).textContent = text;
      const button = $(`${place}NoticeRetry`);
      button.disabled = syncing;
      button.textContent = syncing ? "Проверяю…" : stale === ERRORS.unauthorized ? "Ключ" : count ? "Повторить" : "Обновить";
    }
  }

  let toastTimer;
  function toast(text, low) {
    // На главном экране то же сообщение видно в верхнем блоке, чтобы не закрывать поля и кнопку.
    const places = [$("toast"), $("said")];
    for (const el of places) {
      el.textContent = text;
      el.classList.toggle("low", !!low);
      el.classList.add("show");
    }
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => places.forEach((el) => el.classList.remove("show")), 2600);
  }

  /* ---------- Переходы ---------- */
  const OPEN = { home: [], history: ["history"], edit: ["history", "edit"], month: ["month"] };
  function show(name) {
    document.activeElement?.blur();
    for (const id of Object.keys(OPEN)) {
      $(id).inert = id !== name;
      if (id !== "home") $(id).classList.toggle("open", OPEN[name].includes(id));
    }
  }

  /* ---------- События ---------- */
  let editing = null; // { id, version }: версия тех данных, которые показаны в форме
  let saving = false;
  let syncing = false;
  let refreshing = null;

  add.f.budget.addEventListener("change", () => renderToday(true));

  // Отправляет операцию под её постоянным ID: повтор не создаёт вторую запись.
  async function send(item) {
    sending.add(item.id);
    outbox.put(item);
    renderHistory();
    renderNotice();
    try {
      const { version, duplicate, created } = await api({ action: "add", id: item.id, operation: item.values });
      if (duplicate) {
        // Запись уже была в таблице, и её могли исправить: показываем то, что там сейчас.
        try { await reload(); } catch { throw new ApiError("unverified"); }
      } else {
        operations = [...operations.filter((o) => o.id !== item.id),
          { id: item.id, ...item.values, version, created, author: user.name, editable: true }];
        revision++;
      }
      outbox.remove(item.id);
      return operations.find((o) => o.id === item.id);
    } catch (error) {
      if (isRejected(error) && !item.unknown) outbox.remove(item.id);
      else {
        outbox.put({ ...item, unknown: true });
        if (error.code !== "unverified") markStale(error);
      }
      throw error;
    } finally {
      sending.delete(item.id);
      redraw();
    }
  }
  // Операция из формы подтверждена. Введённое поверх неё не стирается.
  function settleDraft(values, saved, resetDate) {
    const untouched = sameOperation(add.peek(), values);
    draftId = null;
    if (resetDate && add.date === values.date) add.setDate(todayBerlin());
    if (untouched) {
      add.f.amount.value = "";
      add.f.comment.value = "";
    }
    add.setStatus(saved ? "" : "Операция была записана, но сейчас её нет в списке. Проверьте таблицу");
    if (saved) {
      if (!sameOperation(saved, values)) toast(`Уже сохранено и позже изменено: ${money(saved.cents)}`);
      else toast(saved.date === todayBerlin() ? "Сохранено" : `Сохранено за ${longDate(saved.date)}`);
    }
    return untouched;
  }
  // После каждого чтения таблицы: найденные в ней операции больше не ждут подтверждения.
  function reconcile() {
    for (const { id, values } of outbox.list()) {
      const saved = !sending.has(id) && operations.find((o) => o.id === id);
      if (!saved) continue;
      outbox.remove(id);
      if (id !== draftId || settleDraft(values, saved, true)) continue;
      const form = add.peek();
      add.setStatus(`Прошлая операция уже записана: ${money(saved.cents)}, ${longDate(saved.date)}. `
        + `В форме сейчас ${money(form.cents || 0)}, ${longDate(form.date)}: это не сохранено. Если это ещё одна операция, нажмите «Сохранить»`);
    }
  }
  // Кнопка «Повторить»: сверка с таблицей, затем отправка того, чего в ней нет.
  async function sync(only) {
    if (syncing || saving) return;
    syncing = true;
    renderNotice();
    try {
      await reload();
      redraw();
      for (const item of outbox.list()) {
        if (sending.has(item.id) || (only && item.id !== only)) continue;
        try {
          const saved = await send(item);
          if (item.id === draftId) settleDraft(item.values, saved, true);
        } catch (error) {
          if (!isRejected(error)) throw error;
          toast(explain(error), true);
        }
      }
      if (!stale && !outbox.items.size) toast("Данные обновлены", true);
    } catch (error) {
      toast(explain(error), true);
    } finally {
      syncing = false;
      redraw();
    }
  }
  async function discard(id) {
    const item = outbox.items.get(id);
    if (!item || syncing || !confirm(`Не сохранять операцию ${money(item.values.cents)}, ${longDate(item.values.date)}?`)) return;
    syncing = true;
    renderNotice();
    try {
      await reload(); // вдруг она уже записана
      if (!outbox.items.has(id)) toast("Операция уже записана в таблицу", true);
      else if (!sending.has(id)) {
        outbox.remove(id);
        if (id === draftId) {
          draftId = null;
          if (sameOperation(add.peek(), item.values)) { add.f.amount.value = ""; add.f.comment.value = ""; }
          if (add.date === item.values.date) add.setDate(todayBerlin());
          add.setStatus("");
        }
        toast("Операция убрана и не записана", true);
      }
    } catch { toast("Проверить не удалось, операция оставлена", true); } finally {
      syncing = false;
      redraw();
    }
  }
  for (const place of ["home", "history"]) $(`${place}NoticeRetry`).addEventListener("click", () => (stale === ERRORS.unauthorized ? askKey(stale) : sync()));

  add.form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (saving || sending.has(draftId)) return;
    const values = add.read();
    if (!values) return;
    let item = outbox.items.get(draftId);
    const day = currentDay;
    saving = true;
    add.busy(true);
    add.setStatus("");
    document.activeElement?.blur();
    try {
      if (item && !sameOperation(item.values, values)) {
        // В форме уже другое, а судьба прошлой операции неизвестна: сначала сверка.
        try { await reload(); redraw(); } catch { /* новая операция ниже тоже останется неподтверждённой */ }
        if (draftId === null) return; // прошлая записана, пользователь видит пояснение
        item = null; // прошлая остаётся в списке неподтверждённых со своим ID
      }
      const retry = !!item;
      item ??= { id: crypto.randomUUID(), values, at: Date.now(), user: user.name };
      draftId = item.id;
      const saved = await send(item);
      if (settleDraft(values, saved, retry || currentDay !== day)) $("home").scrollTo({ top: 0, behavior: "smooth" });
      renderToday(true);
    } catch (error) {
      if (!outbox.items.has(draftId)) draftId = null;
      add.setStatus(explain(error));
    } finally {
      saving = false;
      add.busy(false);
    }
  });

  $("openHistory").addEventListener("click", () => {
    futureOpen = false;
    renderHistory();
    $("history").scrollTop = 0;
    show("history");
    $("historyTitle").focus({ preventScroll: true });
  });
  $("closeHistory").addEventListener("click", () => {
    show("home");
    $("openHistory").focus({ preventScroll: true });
  });

  $("openMonth").addEventListener("click", () => {
    shownMonth = todayBerlin().slice(0, 7);
    shownBudget = add.f.budget.value;
    openCategories.clear();
    renderMonth();
    $("month").scrollTop = 0;
    show("month");
    $("monthTitle").focus({ preventScroll: true });
  });
  $("closeMonth").addEventListener("click", () => {
    shownMonth = "";
    show("home");
    $("openMonth").focus({ preventScroll: true });
  });
  for (const [id, by] of [["monthPrev", -1], ["monthNext", 1]]) $(id).addEventListener("click", () => {
    shownMonth = shiftMonth(shownMonth, by);
    renderMonth();
  });
  $("monthBudgets").addEventListener("click", (event) => {
    const button = event.target.closest("[data-budget]");
    if (!button) return;
    shownBudget = button.dataset.budget;
    renderMonth();
  });

  $("historyList").addEventListener("click", (event) => {
    const row = event.target.closest("[data-action], .op");
    if (!row) return;
    if (row.dataset.action === "retry") return sync(row.dataset.id);
    if (row.dataset.action === "discard") return discard(row.dataset.id);
    const op = operations.find((o) => o.id === row.dataset.id);
    if (!op) return;
    editing = { id: op.id, version: op.version };
    edit.setStatus("");
    edit.set(op);
    $("edit").scrollTop = 0;
    show("edit");
    $("editTitle").focus({ preventScroll: true });
  });

  function leaveEdit() {
    const { id } = editing;
    editing = null;
    // Пока форма была открыта, список мог обновиться.
    redraw();
    show("history");
    document.querySelector(`.op[data-id="${id}"]`)?.focus({ preventScroll: true });
  }
  function refresh() {
    if (!refreshing) {
      refreshing = reload().catch(() => { /* останутся прежние данные с предупреждением */ })
        .finally(() => { refreshing = null; if (editing) { renderToday(); renderNotice(); } else redraw(); });
      renderToday();
    }
    return refreshing;
  }
  $("cancelEdit").addEventListener("click", () => {
    if (saving) return;
    leaveEdit();
    if (stale) refresh(); // ответ на исправление потерян: узнать, что в таблице
  });
  edit.form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!editing || saving) return;
    const values = edit.read();
    if (!values) return;
    const { id } = editing;
    const replace = (next) => {
      operations = operations.map((o) => (o.id === id ? { ...o, ...next } : o));
      revision++;
    };
    saving = true;
    edit.busy(true);
    edit.setStatus("");
    try {
      const { version } = await api({ action: "update", id, version: editing.version, operation: values });
      replace({ ...values, version });
      leaveEdit();
      toast("Изменения сохранены", true);
    } catch (error) {
      if (error.code === "conflict" && error.data.current) {
        replace(error.data.current);
        edit.set(error.data.current);
        editing.version = error.data.current.version;
      } else if (!isRejected(error)) markStale(error);
      edit.setStatus(explain(error));
    } finally {
      saving = false;
      edit.busy(false);
      redraw();
    }
  });

  // На телефоне панель кнопок прячется на время набора, чтобы не выглядывать из-под
  // клавиатуры и не закрывать поле. Раскладка при этом не сдвигается.
  if (matchMedia("(pointer: coarse)").matches) {
    let typingTimer;
    document.addEventListener("focusin", (e) => {
      clearTimeout(typingTimer);
      document.body.classList.toggle("typing", e.target.matches("input:not([type=date])"));
    });
    document.addEventListener("focusout", () => {
      typingTimer = setTimeout(() => document.body.classList.remove("typing"), 100);
    });
  }

  // После полуночи по Берлину показатель и дата новой операции обновляются сами.
  let currentDay = todayBerlin();
  function checkDay() {
    const today = todayBerlin();
    if (today === currentDay) return;
    // Дата неподтверждённой операции не меняется: возможно, она уже записана.
    if (add.date === currentDay && !draftId) add.setDate(today);
    currentDay = today;
    renderToday();
    renderHistory();
    renderMonth();
  }
  setInterval(() => {
    checkDay();
    if (ready && !document.hidden && !saving && !syncing && !editing && (stale || outbox.items.size)) refresh();
  }, 30000);
  globalThis.addEventListener?.("online", () => {
    if (!ready) { if (!$("retry").hidden) start(); } else if (!saving && !syncing && !editing) refresh();
  });
  // Другая вкладка внесла, подтвердила или убрала операцию.
  globalThis.addEventListener?.("storage", (event) => {
    if (!ready || !event.key?.startsWith(`${PENDING_KEY}:`)) return;
    const id = event.key.slice(PENDING_KEY.length + 1);
    if (event.newValue) { outbox.take(event.newValue); renderHistory(); renderNotice(); }
    else if (outbox.items.has(id) && !sending.has(id)) refresh().then(() => {
      if (stale || !outbox.items.has(id)) return;
      outbox.items.delete(id); // в таблице её нет: в той вкладке от неё отказались
      if (id === draftId) draftId = null;
      redraw();
    });
  });
  document.addEventListener("visibilitychange", async () => {
    if (document.hidden || !ready) return;
    checkDay();
    // Правки, сделанные прямо в таблице, появляются при возвращении в приложение.
    if (saving || syncing || editing || (!stale && Date.now() - loadedAt < 30000)) return;
    await refresh();
  });

  /* ---------- Запуск ---------- */
  add.setDate(currentDay);
  async function start() {
    $("retry").hidden = true;
    $("splashText").textContent = "Загрузка…";
    if (!(await connection.ready())) return askKey("");
    if (recall()) { // форма сразу, свежие данные следом
      open();
      return refresh();
    }
    try {
      await reload();
    } catch (error) {
      if (error.code === "unauthorized") return askKey(ERRORS.unauthorized);
      $("splashText").textContent = error.code === "offline" ? "Нет связи" : explain(error);
      $("retry").hidden = false;
      return;
    }
    open();
  }
  function open() {
    outbox.load();
    reconcile();
    ready = true;
    redraw();
    const [first] = outbox.list();
    if (first) {
      draftId = first.id;
      add.set(first.values);
      add.setStatus("Прошлая операция не подтверждена. Проверьте и сохраните ещё раз");
      renderToday();
    }
    $("home").inert = false;
    $("splash").classList.add("done");
  }

  /* ---------- Ключ ---------- */
  function askKey(text) {
    $("setupError").textContent = text;
    $("setupKey").value = "";
    $("setup").hidden = false;
    $("setupTitle").focus({ preventScroll: true });
  }
  $("setupForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = $("setupSubmit");
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = "Проверяю…";
    $("setupError").textContent = "";
    try {
      await connection.connect($("setupKey").value);
      $("setupKey").value = "";
      $("setup").hidden = true;
      if (ready) await sync(); else await start();
    } catch (error) {
      $("setupError").textContent = error.code === "short_key" ? "Ключ скопирован не полностью"
        : error.code === "no_storage" ? "Телефон не дал сохранить ключ. Выключите «Частный доступ» и повторите" : explain(error);
    } finally {
      button.disabled = false;
      button.textContent = "Подключить";
    }
  });
  $("retry").addEventListener("click", start);
  start();
  // Файлы приложения хранятся на телефоне: оно открывается сразу и без связи.
  globalThis.navigator?.serviceWorker?.register("sw.js").catch(() => { /* будет открываться из сети */ });
}
