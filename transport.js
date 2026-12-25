"use strict";
/* Связь со скриптом таблицы. Каждый запрос подписан ключом владельца.
   Ключ хранится в телефоне как неизвлекаемый: подписать им можно, прочитать обратно нельзя. */
const OWNER = { name: "Я", can: { addExpense: true, addIncome: true, viewFamily: true, viewBusiness: true, editOwn: true, editOthers: true } };
class ApiError extends Error {
  constructor(code, data) { super(code); this.code = code; this.data = data; }
}
const connection = (() => {
  const KNOWN = /^(unauthorized|forbidden|not_found|conflict|duplicate_id|busy|bad_request|not_configured|invalid_\w+)$/;
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  let key = null;

  function keyStore(mode, action) {
    return new Promise((resolve, reject) => {
      const opening = indexedDB.open("budget", 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore("keys");
      opening.onerror = () => reject(opening.error);
      opening.onsuccess = () => {
        const db = opening.result;
        const tx = db.transaction("keys", mode);
        const request = action(tx.objectStore("keys"));
        tx.oncomplete = () => { db.close(); resolve(request.result); };
        tx.onabort = tx.onerror = () => { db.close(); reject(tx.error); };
      };
    });
  }
  const configured = () => /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(CONFIG.scriptUrl) && !!CONFIG.sheetId;

  async function request(body, signKey) {
    if (!configured()) throw new ApiError("not_configured");
    const payload = JSON.stringify({ ...body, spreadsheetId: CONFIG.sheetId, actor: OWNER });
    const ts = Date.now(), nonce = crypto.randomUUID();
    const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", signKey, new TextEncoder().encode(`${ts}.${nonce}.${payload}`)));
    const sig = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    let response, data;
    try {
      // text/plain: Google не отвечает на предварительный запрос браузера, а такой отправляется без него.
      response = await fetch(CONFIG.scriptUrl, {
        method: "POST", headers: { "content-type": "text/plain;charset=utf-8" }, cache: "no-store", credentials: "omit",
        body: JSON.stringify({ ts, nonce, payload, sig }), signal: AbortSignal.timeout(30000),
      });
    } catch (error) { throw new ApiError(error?.name === "TimeoutError" ? "no_answer" : "offline"); }
    try { data = await response.json(); } catch (error) { throw new ApiError(error?.name === "SyntaxError" ? "service" : "no_answer"); }
    if (data?.ok === true) return data;
    throw new ApiError(KNOWN.test(data?.code) ? data.code : "service", data);
  }

  return {
    async ready() {
      try { key ??= (await keyStore("readonly", (s) => s.get("key"))) || null; } catch { /* хранилище недоступно */ }
      return !!key;
    },
    // Сначала проверка у скрипта, потом сохранение: неверный ключ не заменит рабочий.
    async connect(text) {
      const secret = text.trim();
      if (secret.length < 32) throw new ApiError("short_key");
      const next = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), algorithm, false, ["sign"]);
      await request({ action: "list" }, next);
      try { await keyStore("readwrite", (s) => s.put(next, "key")); } catch { throw new ApiError("no_storage"); }
      key = next;
      globalThis.navigator?.storage?.persist?.().catch(() => {});
    },
    send(body) { return key ? request(body, key) : Promise.reject(new ApiError("unauthorized")); },
  };
})();
const api = (body) => connection.send(body);
