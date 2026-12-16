import { lessonTime, elapsed, readTimers, timerKey, storageKey } from "../lesson.mjs";
const DATA_URL = "manifest.enc.json?v=20260913-1";
const VIDEO_DATA_URL = "../data/videos.json?v=20260915-2";
const DEFAULT_AAD = "xinghua-chemistry-forms-v1";
const SESSION_KEY = "xinghua-chemistry-session-v1";
const SESSION_TTL_MS = 60 * 60 * 1000;
const params = new URLSearchParams(location.search);
const requestedFormKey = params.get("key");
const requestedEpisode = params.get("ep");

const episodePicker = document.querySelector("#episode-picker");
const episodeButtons = document.querySelector("#episode-buttons");
const episodeDetail = document.querySelector("#episode-detail");
const episodeTitle = document.querySelector("#episode-title");
document.querySelector("#back").addEventListener("click", () => {
  clearInterval(clockInterval);
  videoFrameWrap.replaceChildren();
  episodeDetail.hidden = true;
  document.body.classList.remove("playing");
  episodeButtons.querySelector('[aria-pressed="true"]')?.focus();
});
const episodeQrControls = document.querySelector("#episode-qr-controls");
const episodeForms = document.querySelector("#episode-forms");
const videoFrameWrap = document.querySelector("#video-frame-wrap");
const videoCaption = document.querySelector("#video-caption");
const videoOpenLink = document.querySelector("#video-open-link");
const status = document.querySelector("#status");
const gate = document.querySelector("#access-gate");
const gateForm = document.querySelector("#gate-form");
const passwordInput = document.querySelector("#password-input");
const gateStatus = document.querySelector("#gate-status");

let formManifest;
let videos = [];
let formsByEpisode = new Map();
let currentEpisode = null;
let showPrevious = false;
let previousFormIndex = 0;

function readSessionPassword() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null");
    if (saved && typeof saved.password === "string" && saved.password && Number(saved.expiresAt) > Date.now()) return saved.password;
    clearSessionPassword();
  } catch {
    clearSessionPassword();
  }
  return null;
}

function saveSessionPassword(password) {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ password, expiresAt: Date.now() + SESSION_TTL_MS }));
  } catch {
    // Private browsing can deny sessionStorage; manual login still works for this page load.
  }
}

function clearSessionPassword() {
  try { sessionStorage.removeItem(SESSION_KEY); } catch {}
}

function decodeBase64(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function decryptManifest(password) {
  const response = await fetch(DATA_URL, { cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const envelope = await response.json();
  if (envelope.version !== 1 || envelope.kdf !== "PBKDF2-SHA-256" || envelope.cipher !== "AES-256-GCM") {
    throw new Error("Unsupported encrypted form manifest");
  }

  const textEncoder = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey("raw", textEncoder.encode(password), "PBKDF2", false, ["deriveKey"]);
  const cryptoKey = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: decodeBase64(envelope.salt), iterations: envelope.iterations, hash: "SHA-256" },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );
  const ciphertext = decodeBase64(envelope.ciphertext);
  const tag = decodeBase64(envelope.tag);
  const encrypted = new Uint8Array(ciphertext.length + tag.length);
  encrypted.set(ciphertext);
  encrypted.set(tag, ciphertext.length);
  const plainBytes = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: decodeBase64(envelope.iv), additionalData: textEncoder.encode(envelope.aad || DEFAULT_AAD), tagLength: 128 },
    cryptoKey,
    encrypted
  );
  const manifest = JSON.parse(new TextDecoder().decode(plainBytes));
  if (manifest.schema_version !== 1 || !Array.isArray(manifest.forms)) throw new Error("Invalid form manifest");
  return manifest;
}

function safeFormUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "docs.google.com" && url.pathname.startsWith("/forms/") ? url.href : null;
  } catch {
    return null;
  }
}

function safeQrPath(value) {
  const path = String(value ?? "");
  return /^assets\/qr\/[a-z0-9-]+\.png$/u.test(path) ? path : null;
}

function addText(parent, tag, value, className) {
  const node = document.createElement(tag);
  node.textContent = value;
  if (className) node.className = className;
  parent.append(node);
  return node;
}

function normalizeVideoEntry(entry) {
  const episode = Number(entry?.episode);
  const label = String(entry?.label ?? `EP${String(episode).padStart(2, "0")}`).trim();
  const fileId = String(entry?.file_id ?? "");
  const title = String(entry?.title ?? "").trim();
  const embedUrl = new URL(String(entry?.embed_url ?? ""));
  if (!Number.isInteger(episode) || episode < 1 || !/^EP\d{2}$/u.test(label) || !fileId || !title) throw new Error("Invalid video entry");
  if (!/^[A-Za-z0-9_-]+$/u.test(fileId)) throw new Error("Invalid Drive file id");
  if (embedUrl.protocol !== "https:" || embedUrl.hostname !== "drive.google.com" || embedUrl.pathname !== `/file/d/${fileId}/preview` || embedUrl.search || embedUrl.hash) {
    throw new Error("Invalid Drive preview URL");
  }
  return { episode, label, fileId, title, embedUrl: embedUrl.href };
}

async function loadVideos() {
  const response = await fetch(VIDEO_DATA_URL, { cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const payload = await response.json();
  const entries = Array.isArray(payload) ? payload : payload.videos;
  const loaded = entries.map(normalizeVideoEntry).sort((a, b) => a.episode - b.episode);
  if (loaded.length !== 54 || loaded.some((video, index) => video.episode !== index + 1)) throw new Error("Expected EP01-EP54");
  return loaded;
}

function getEpisodeLabel(form) {
  const match = String(form?.episode ?? form?.form_key ?? "").match(/EP\d{2}/u);
  return match?.[0] ?? null;
}

function episodeNumber(label) {
  return Number(String(label).replace(/^EP/u, ""));
}

function getEpisodeTitle(label, video, forms) {
  const title = video?.title ?? forms[0]?.display_name ?? label;
  return title.startsWith(`${label}-`) ? title.slice(label.length + 1) : title;
}

function updateEpisodeButtonState() {
  for (const button of episodeButtons.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.episode === currentEpisode));
  }
}

function renderForm(form, episodeLabel) {
  const card = document.createElement("article");
  card.className = "form-card";
  card.dataset.episode = episodeLabel;


  const actions = document.createElement("div");
  actions.className = "form-card-actions";
  const link = safeFormUrl(form.fill_url);
  if (link) {
    const open = document.createElement("a");
    open.className = "form-button";
    open.href = link;
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    open.textContent = (form.form_key ?? episodeLabel) + " ↗";
    open.setAttribute("aria-label", `開啟 ${form.form_key ?? episodeLabel} 表單`);
    actions.append(open);
  } else {
    addText(card, "p", "此表單入口無效。", "error");
  }
  card.append(actions);

  const qrPath = safeQrPath(form.qr_path);
  if (!qrPath) {
    addText(card, "p", "此表單沒有可顯示的 QR code。", "error");
    return card;
  }


  const qr = document.createElement("img");
  qr.className = "form-card-qr";
  qr.src = `../${qrPath}`;
  qr.alt = `${form.form_key ?? form.label ?? "課堂表單"} 填寫表單 QR code`;
  card.append(qr);

  return card;
}

function renderVideo(video, label) {
  videoFrameWrap.replaceChildren();
  if (!video) {
    videoFrameWrap.hidden = true;
    videoOpenLink.hidden = true;
    videoCaption.textContent = `${label} 尚未設定影片。`;
    return;
  }

  const iframe = document.createElement("iframe");
  iframe.src = video.embedUrl;
  iframe.title = `${video.label}｜${video.title}`;
  iframe.allow = "autoplay; fullscreen; picture-in-picture";
  iframe.allowFullscreen = true;
  iframe.setAttribute("webkitallowfullscreen", "");
  iframe.referrerPolicy = "strict-origin-when-cross-origin";
  videoFrameWrap.append(iframe);
  videoFrameWrap.hidden = false;
  videoCaption.textContent = "";
  videoOpenLink.href = `https://drive.google.com/file/d/${video.fileId}/view`;
  videoOpenLink.hidden = false;
}

function renderEpisodeButtons(episodes) {
  episodeButtons.replaceChildren();
  for (const label of episodes) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "episode-button";
    button.dataset.episode = label;
    button.textContent = label;
    button.title = videos.find((video) => video.label === label)?.title ?? label;
    button.setAttribute("aria-pressed", String(label === currentEpisode));
    button.addEventListener("click", () => selectEpisode(label));
    episodeButtons.append(button);
  }
}

function previousEpisodeLabel(label, offset) {
  const episode = episodeNumber(label) - offset;
  return episode > 0 ? `EP${String(episode).padStart(2, "0")}` : null;
}

function renderEpisodeQrControls(label) {
  episodeQrControls.replaceChildren();
  const previous = formsByEpisode.get(previousEpisodeLabel(label, 1)) ?? [];
  if (previous.length) {
    const field = document.createElement("label");
    field.className = "qr-variant";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = showPrevious;
    checkbox.addEventListener("change", () => {
      showPrevious = checkbox.checked;
      const variant = episodeQrControls.querySelector(".previous-variant");
      if (variant) variant.hidden = !showPrevious;
      renderEpisodeForms();
    });
    field.append(checkbox, document.createTextNode(` 同時顯示 ${previousEpisodeLabel(label, 1)}`));
    episodeQrControls.append(field);
  }
  if (previous.length > 1) {
    const field = addText(episodeQrControls, "label", "前一集表單 ", "qr-variant previous-variant");
    field.hidden = !showPrevious;
    const select = document.createElement("select");
    previous.forEach((form, index) => select.add(new Option(form.form_key, index)));
    select.value = String(previousFormIndex);
    select.addEventListener("change", () => {
      previousFormIndex = Number(select.value);
      renderEpisodeForms();
    });
    field.append(select);
  }
}

function renderEpisodeForms() {
  episodeForms.replaceChildren();
  if (!currentEpisode) return;
  const current = (formsByEpisode.get(currentEpisode) ?? []).map((form) => ({ label: currentEpisode, form }));
  const previousLabel = previousEpisodeLabel(currentEpisode, 1);
  const previous = (formsByEpisode.get(previousLabel) ?? []).map((form) => ({ label: previousLabel, form }));
  const forms = showPrevious ? [...current, ...previous.slice(previousFormIndex, previousFormIndex + 1)] : current;
  if (!forms.length) {
    addText(episodeForms, "p", "此 EP 尚無表單。", "data-status");
    return;
  }
  for (const { label, form } of forms) episodeForms.append(renderForm(form, label));
}

const group = document.querySelector("#lesson-group");
const clock = document.querySelector("#start-clock");
const next = document.querySelector("#next-video");
const help = document.querySelector("#clock-dialog");
let clockInterval, clockRecord;

function updateClock() {
  if (clockRecord && clockRecord.start.slice(0,10) !== lessonTime().slice(0,10)) {
    loadClock();
    return;
  }
  const seconds = clockRecord ? elapsed(clockRecord.start) : 0;
  clock.disabled = Boolean(clockRecord);
  clock.dataset.state = !clockRecord ? "idle" : seconds >= 480 ? "done" : "running";
  clock.textContent = !clockRecord ? "開始計時" : seconds < 0 ? "請核對時間" : seconds >= 480 ? "✓ 已滿 8 分鐘" :
    "● 計時中 " + String(Math.floor(seconds / 60)).padStart(2,"0") + ":" + String(seconds % 60).padStart(2,"0");
}

function loadClock() {
  clearInterval(clockInterval);
  try {
    clockRecord = readTimers().get(timerKey(group.value,currentEpisode,lessonTime()));
    updateClock();
    if (clockRecord) clockInterval = setInterval(updateClock, 1000);
  } catch {
    clockRecord = null;
    clock.disabled = true;
    clock.textContent = "計時儲存異常";
  }
}

group.addEventListener("input", () => {
  group.value = group.value.normalize("NFKC").replace(/\D/g,"");
  loadClock();
});
clock.addEventListener("click", () => {
  if (!/^\d{3}$/.test(group.value)) {
    group.focus();
    group.setCustomValidity("請先輸入三位數班級");
    group.reportValidity();
    group.setCustomValidity("");
    return;
  }
  try {
    const start = lessonTime();
    const records = readTimers();
    const key = timerKey(group.value,currentEpisode,start);
    if (!records.has(key)) {
      records.set(key,{group:group.value,ep:currentEpisode,start});
      localStorage.setItem(storageKey, JSON.stringify([...records.values()]));
    }
    loadClock();
    if (!clockRecord) throw Error();
  } catch { alert("無法儲存計時，這次未開始。請檢查瀏覽器儲存空間。"); }
});
window.addEventListener("storage", e => { if (e.key === storageKey && !episodeDetail.hidden) loadClock(); });
window.addEventListener("pageshow", () => { if (!episodeDetail.hidden) loadClock(); });
document.querySelector("#clock-help").onclick = () => {
  document.querySelector("#timer-detail").textContent = clockRecord ?
    clockRecord.group + " 班 " + currentEpisode + " 開始於 " + clockRecord.start : "本集尚無可用起點。";
  help.showModal();
};
document.querySelector("#export-clock").onclick = () => {
  try {
    const records = [...readTimers().values()];
    if (!records.length) return alert("目前沒有計時紀錄。");
    const a = document.createElement("a");
    a.download = "lesson-timers.json";
    a.href = URL.createObjectURL(new Blob([JSON.stringify(records,null,2)],{type:"application/json"}));
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  } catch { alert("計時紀錄無法讀取。"); }
};

function selectEpisode(label) {
  if (label === currentEpisode && !episodeDetail.hidden) return;
  const forms = formsByEpisode.get(label) ?? [];
  const video = videos.find((candidate) => candidate.label === label);
  currentEpisode = label;
  previousFormIndex = 0;
  showPrevious = false;
  updateEpisodeButtonState();
  episodeTitle.textContent = `${label}｜${getEpisodeTitle(label, video, forms)}`;
  renderEpisodeQrControls(label);
  renderEpisodeForms();
  renderVideo(video, label);
  const following = videos.find(v => v.episode > episodeNumber(label));
  next.disabled = !following;
  next.textContent = following ? "下一集 " + following.label + " ›" : "最後一集";
  next.onclick = () => { if (following) selectEpisode(following.label); };
  loadClock();
  episodeDetail.hidden = false;
  document.body.classList.add("playing");
  document.querySelector("#back").focus({ preventScroll: true });
}

async function activate(password, restored = false) {
  gateStatus.textContent = restored ? "載入登入狀態…" : "驗證中…";
  passwordInput.disabled = true;
  const button = gateForm.querySelector("button");
  button.disabled = true;
  try {
    formManifest = await decryptManifest(password);
    if (!restored && !requestedFormKey) {
      saveSessionPassword(password);
      if (readSessionPassword()) { location.replace("../"); return; }
    }
    try { group.value = sessionStorage.getItem("lesson-class") || ""; } catch {}
    videos = await loadVideos().catch((error) => {
      console.error("Unable to load video manifest", error);
      return [];
    });
    const selected = requestedFormKey ? formManifest.forms.find((form) => form.form_key === requestedFormKey) : null;
    if (requestedFormKey && selected && safeFormUrl(selected.fill_url)) {
      if (!restored) saveSessionPassword(password);
      location.replace(safeFormUrl(selected.fill_url));
      return;
    }

    formsByEpisode = new Map();
    for (const form of formManifest.forms) {
      const label = getEpisodeLabel(form);
      if (!label) continue;
      const group = formsByEpisode.get(label) ?? [];
      group.push(form);
      formsByEpisode.set(label, group);
    }
    for (const forms of formsByEpisode.values()) forms.sort((a, b) => String(a.form_key).localeCompare(String(b.form_key)));

    const episodes = [...new Set([...formsByEpisode.keys(), ...videos.map((video) => video.label)])].sort((a, b) => episodeNumber(a) - episodeNumber(b));
    renderEpisodeButtons(episodes);
    if (!restored) saveSessionPassword(password);
    gate.hidden = true;
    passwordInput.value = "";
    status.textContent = `${episodes.length} 個 EP、${formManifest.forms.length} 份表單、${videos.length} 支影片；請點選對應 EP。`;
    episodePicker.hidden = false;
    episodeDetail.hidden = true;
    if (requestedEpisode && videos.some((video) => video.label === requestedEpisode)) selectEpisode(requestedEpisode);
  } catch {
    if (restored) clearSessionPassword();
    gateStatus.textContent = restored ? "登入狀態已失效，請重新輸入密碼。" : "密碼不正確或資料無法解密。";
    passwordInput.value = "";
    passwordInput.disabled = false;
    button.disabled = false;
    passwordInput.focus();
  }
}

async function unlock(event) {
  event.preventDefault();
  const password = passwordInput.value.normalize("NFKC").trim();
  if (password) await activate(password);
}

gateForm.addEventListener("submit", unlock);

const savedSessionPassword = readSessionPassword();
if (savedSessionPassword) void activate(savedSessionPassword, true);
