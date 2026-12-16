import { classAt, applyTiming, readTimers, timerKey } from "./lesson.mjs";
const DATA_URL = "data/grades.enc.json?v=20261123-qr-workbench-1";
const DEFAULT_AAD = "xinghua-chemistry-grades-v1";
const SESSION_KEY = "xinghua-chemistry-session-v1";
const SESSION_TTL_MS = 60 * 60 * 1000;
let REVIEW_MODE = new URLSearchParams(window.location.search).get("view") === "review";
const REVIEW_DECISION_STORAGE_KEY = "xinghua-chemistry-review-decisions-v1";
const REVIEW_DECISION_SCHEMA_VERSION = "review-decisions-v1";

const el = {
  title: document.querySelector("#page-title"),
  subtitle: document.querySelector("#page-subtitle"),
  gate: document.querySelector("#access-gate"),
  gateForm: document.querySelector("#gate-form"),
  passwordInput: document.querySelector("#password-input"),
  gateStatus: document.querySelector("#gate-status"),
  protectedContent: document.querySelector("#protected-content"),
  classPicker: document.querySelector("#class-picker"),
  classForm: document.querySelector("#class-form"),
  classInput: document.querySelector("#class-input"),
  classStatus: document.querySelector("#class-status"),
  reviewReminder: document.querySelector("#review-reminder"),
  reviewReminderCount: document.querySelector("#review-reminder-count"),
  studentPicker: document.querySelector("#student-picker"),
  studentForm: document.querySelector("#student-form"),
  studentClassInput: document.querySelector("#student-class-input"),
  studentSeatInput: document.querySelector("#student-seat-input"),
  studentStatus: document.querySelector("#student-status"),
  studentPanel: document.querySelector("#student-panel"),
  studentTitle: document.querySelector("#student-title"),
  studentSummary: document.querySelector("#student-summary"),
  studentBody: document.querySelector("#student-body"),
  status: document.querySelector("#data-status"),
  panel: document.querySelector("#class-panel"),
  classTitle: document.querySelector("#class-title"),
  classSummary: document.querySelector("#class-summary"),
  episodeViewRecent: document.querySelector("#episode-view-recent"),
  episodeViewAll: document.querySelector("#episode-view-all"),
  tableCaption: document.querySelector("#table-caption"),
  scoreHead: document.querySelector("#score-head"),
  scoreBody: document.querySelector("#score-body"),
  issuePanel: document.querySelector("#issue-panel"),
  issueSummary: document.querySelector("#issue-summary"),
  issueBody: document.querySelector("#issue-body"),
  reviewPanel: document.querySelector("#review-panel"),
  reviewAlert: document.querySelector("#review-alert"),
  reviewAlertCount: document.querySelector("#review-alert-count"),
  reviewAlertList: document.querySelector("#review-alert-list"),
  reviewDecisionCount: document.querySelector("#review-decision-count"),
  reviewStorageStatus: document.querySelector("#review-storage-status"),
  reviewFeedback: document.querySelector("#review-feedback"),
  reviewCopyJson: document.querySelector("#review-copy-json"),
  reviewDownloadJson: document.querySelector("#review-download-json"),
  reviewCards: document.querySelector("#review-cards"),
  reviewSummary: document.querySelector("#review-summary"),
  reviewBody: document.querySelector("#review-body"),
  responseDialog: document.querySelector("#response-dialog"),
  responseDialogClose: document.querySelector("#response-dialog-close"),
  responseDialogTitle: document.querySelector("#response-dialog-title"),
  responseDialogSummary: document.querySelector("#response-dialog-summary"),
  responseDialogReview: document.querySelector("#response-dialog-review"),
  responseDialogAnswers: document.querySelector("#response-dialog-answers"),
  responseDialogAttempts: document.querySelector("#response-dialog-attempts"),
  updatedAt: document.querySelector("#updated-at")
};

let data;
let currentClassName = null;
let displayedStudent = null;
let episodeView = "recent";
let activating = false;
let reviewDecisionStore = {
  schema_version: REVIEW_DECISION_SCHEMA_VERSION,
  project: "xinghua-chemistry-grades",
  source_updated_at: null,
  decisions: {}
};
let reviewDecisionStoreLoaded = false;
let reviewByStudentEpisode = new Map();
let responseDialogState = null;
let responseAnswersVisible = false;

const RECENT_EPISODE_COUNT = 6;

function appendText(parent, tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  parent.append(node);
  return node;
}

function decodeBase64(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function decryptEnvelope(url, password, defaultAad) {
  el.gateStatus.textContent = "讀取加密資料…";
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const envelope = await response.json();
  el.gateStatus.textContent = "建立解密金鑰…";
  if (envelope.version !== 1 || envelope.kdf !== "PBKDF2-SHA-256" || envelope.cipher !== "AES-256-GCM") {
    throw new Error("Unsupported encrypted data format");
  }

  const textEncoder = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(password),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  const key = await crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: decodeBase64(envelope.salt),
      iterations: envelope.iterations,
      hash: "SHA-256"
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );
  el.gateStatus.textContent = "解密成績資料…";

  const ciphertext = decodeBase64(envelope.ciphertext);
  const tag = decodeBase64(envelope.tag);
  const encrypted = new Uint8Array(ciphertext.length + tag.length);
  encrypted.set(ciphertext);
  encrypted.set(tag, ciphertext.length);
  const plainBytes = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: decodeBase64(envelope.iv),
      additionalData: textEncoder.encode(envelope.aad || defaultAad),
      tagLength: 128
    },
    key,
    encrypted
  );
  el.gateStatus.textContent = "解密完成，整理資料…";
  return JSON.parse(new TextDecoder().decode(plainBytes));
}

async function decryptPayload(password) {
  const payload = await decryptEnvelope(DATA_URL, password, DEFAULT_AAD);
  if (!Array.isArray(payload.classes) || !Array.isArray(payload.episodes) || !Array.isArray(payload.students)) {
    throw new Error("Invalid grade payload");
  }
  return payload;
}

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

function getCounts(className, episodeId) {
  const counts = { published: 0, pending: 0, missing: 0 };
  for (const student of data.students) {
    if (student.class !== className) continue;
    const status = getEntryStatus(student.scores?.[episodeId]);
    if (status === "published") counts.published += 1;
    else if (status === "pending_review") counts.pending += 1;
    else counts.missing += 1;
  }
  return counts;
}

function hasAnySubmission(entry) {
  if (!entry) return false;
  if (Number(entry.attempt_count) > 0) return true;
  if (Array.isArray(entry.attempts) && entry.attempts.length > 0) return true;
  if (parseScore(entry.value) !== null) return true;
  return entry.status && entry.status !== "no_response";
}

function getAvailableEpisodes(className = null) {
  const students = className ? data.students.filter((student) => student.class === className) : data.students;
  return data.episodes.filter((episode) => students.some((student) => hasAnySubmission(student.scores?.[episode.id])));
}

function getVisibleEpisodes(className = currentClassName) {
  if (episodeView === "all") return data.episodes;
  const availableEpisodes = getAvailableEpisodes(className);
  return availableEpisodes.slice(-Math.min(RECENT_EPISODE_COUNT, availableEpisodes.length));
}

function formatEpisodeRange(episodes) {
  if (!episodes.length) return "目前沒有 EP";
  if (episodes.length === 1) return episodes[0].label;
  return `${episodes[0].label}–${episodes.at(-1).label}`;
}

function renderClassSummary(className, episodes) {
  el.classSummary.replaceChildren();
  for (const episode of episodes) {
    const counts = getCounts(className, episode.id);
    const item = document.createElement("span");
    item.className = "class-summary__item";
    appendText(item, "strong", episode.label);
    const details = [`${counts.published} 筆已確認`];
    if (counts.pending) details.push(`${counts.pending} 筆待確認`);
    if (counts.missing) details.push(`${counts.missing} 人尚無回覆`);
    appendText(item, "span", details.join("、"));
    el.classSummary.append(item);
  }
}

function updateEpisodeViewControls(className = currentClassName) {
  const availableEpisodes = getAvailableEpisodes(className);
  const recentEpisodes = availableEpisodes.slice(-Math.min(RECENT_EPISODE_COUNT, availableEpisodes.length));
  const scope = className ? `${className} 班` : "目前資料";
  el.episodeViewRecent.textContent = recentEpisodes.length ? `${scope}最新 ${recentEpisodes.length} 次（${formatEpisodeRange(recentEpisodes)}）` : `${scope}尚無已導入成績`;
  el.episodeViewAll.textContent = `查看全部（${formatEpisodeRange(data.episodes)}）`;
  el.episodeViewRecent.setAttribute("aria-pressed", String(episodeView === "recent"));
  el.episodeViewAll.setAttribute("aria-pressed", String(episodeView === "all"));
}

function renderClassView() {
  if (!currentClassName) return;
  const episodes = getVisibleEpisodes(currentClassName);
  el.classTitle.textContent = `${currentClassName} 班`;
  const nextLink = document.querySelector("#next-class-video");
  const latest = data.episodes.reduce((highest, episode) => {
    const match = /^EP(\d{2})$/u.exec(episode.label);
    return match && getCounts(currentClassName, episode.id).published
      ? Math.max(highest, Number(match[1])) : highest;
  }, 0);
  nextLink.hidden = latest >= 54;
  if (latest < 54) {
    const label = `EP${String(latest + 1).padStart(2, "0")}`;
    nextLink.href = `forms/?ep=${label}`;
    nextLink.textContent = `觀看下一集 ${label}`;
  } else {
    nextLink.removeAttribute("href");
  }
  renderClassSummary(currentClassName, episodes);
  el.tableCaption.textContent = `${currentClassName} 班｜${formatEpisodeRange(episodes)} 成績`;
  renderScoreHead(episodes);
  renderRows(currentClassName, episodes);
}

function renderHeader() {
  el.title.textContent = REVIEW_MODE ? "回覆核對紀錄" : data.title;
  el.subtitle.textContent = REVIEW_MODE ? "查看需要核對的表單回覆。" : "輸入班級號碼，查看本班各 EP 成績。";
  const availableEpisodes = getAvailableEpisodes();
  const allReviewCount = Array.isArray(data.review_submissions) ? data.review_submissions.length : 0;
  const reviewCount = getPendingReviewSubmissions().length;
  const handledCount = Math.max(0, allReviewCount - reviewCount);
  el.status.textContent = REVIEW_MODE
    ? `${reviewCount} 筆待教師判斷 · ${handledCount} 筆已自動歸入或已處理`
    : `${availableEpisodes.length} 個 EP 已有成績 · 請輸入班級號碼查看成績`;
  el.reviewReminder.hidden = REVIEW_MODE || reviewCount === 0;
  el.reviewReminderCount.textContent = String(reviewCount);
  el.updatedAt.textContent = `更新日期：${data.updated_at}`;
}

const reviewCategoryLabels = {
  class_or_seat_mismatch: "班級或座號與名單不同",
  name_field_mismatch: "姓名欄誤填座號或其他資料",
  manual_score_correction: "人工核訂發布分數",
  name_mismatch: "⚠️ 姓名填寫錯誤：無法對上名單，未列入正式成績",
  possible_name_seat_swap: "疑似姓名欄與座號欄互填",
  invalid_response: "回覆資料不完整",
  duplicate_submission: "同一 EP 重複送出",
  outside_class_window: "送出時間超出允許時段",
  date_mismatch: "送出日期與班上多數日期不同"
};

function getReviewCategories(item) {
  const categories = item.categories ?? item.category;
  if (!Array.isArray(categories)) return categories ? [categories] : [];
  return categories.filter(Boolean);
}

function reviewStudentEpisodeKey(className, seat, episode) {
  return [episode, className, normalizeSeatInput(seat)].join("|");
}

function rebuildReviewIndex() {
  reviewByStudentEpisode = new Map();
  for (const submission of data.review_submissions ?? []) {
    if (!submission.roster_class || !submission.roster_seat || !submission.episode) continue;
    const key = reviewStudentEpisodeKey(submission.roster_class, submission.roster_seat, submission.episode);
    const items = reviewByStudentEpisode.get(key) ?? [];
    items.push(submission);
    reviewByStudentEpisode.set(key, items);
  }
}

function getReviewItemsForStudent(student, episodeId) {
  return reviewByStudentEpisode.get(reviewStudentEpisodeKey(student.class, student.seat, episodeId)) ?? [];
}

function getResolvedGradeCell(student, episodeId) {
  return (data.resolved_grade_cells ?? []).find((cell) => (
    cell.status === "resolved"
    && String(cell.episode ?? "") === String(episodeId ?? "")
    && String(cell.class ?? "") === String(student?.class ?? "")
    && normalizeSeatInput(cell.seat) === normalizeSeatInput(student?.seat)
  )) ?? null;
}

function getResolvedGradeCellForSubmission(submission) {
  return (data.resolved_grade_cells ?? []).find((cell) => (
    cell.status === "resolved"
    && String(cell.episode ?? "") === String(submission?.episode ?? "")
    && String(cell.class ?? "") === String(submission?.roster_class ?? "")
    && normalizeSeatInput(cell.seat) === normalizeSeatInput(submission?.roster_seat)
  )) ?? null;
}

const HARD_REVIEW_CATEGORIES = new Set(["outside_class_window", "date_mismatch", "name_mismatch", "possible_name_seat_swap", "invalid_response"]);
const AUTO_RESOLVED_REVIEW_CATEGORIES = new Set(["class_or_seat_mismatch", "name_field_mismatch", "manual_score_correction", "duplicate_submission"]);

function getReviewDisposition(submission) {
  const resolvedCell = getResolvedGradeCellForSubmission(submission);
  if (resolvedCell) return { status: "resolved", reason: resolvedCell.reason };
  const storedDecision = getReviewDecision(submission);
  if (storedDecision?.verdict === "unresolved" && !storedDecision.grade_action && !submission.teacher_decision && !isTemporalMismatch(submission)) return { status: "pending" };
  if (storedDecision) return { status: "resolved", reason: storedDecision.note || "教師已保存判斷。" };
  if (submission.teacher_approved === true) return { status: "resolved", reason: submission.teacher_approval_reason || "教師已核准此筆回覆。" };
  const categories = getReviewCategories(submission);
  if (categories.some((category) => HARD_REVIEW_CATEGORIES.has(category))) return { status: "pending" };
  if (categories.length && categories.every((category) => AUTO_RESOLVED_REVIEW_CATEGORIES.has(category))) {
    if (categories.includes("class_or_seat_mismatch") && submission.matched_name) {
      return { status: "resolved", reason: `姓名已唯一對上 ${submission.roster_class} 班 ${submission.roster_seat} 號 ${submission.matched_name}；請核對自填資料。` };
    }
    return { status: "resolved", reason: formatReviewReason(submission) };
  }
  return { status: "pending" };
}

function getReviewNoticeForStudentEpisode(student, episodeId, items) {
  const resolvedCell = getResolvedGradeCell(student, episodeId);
  if (resolvedCell) return resolvedCell;
  if (!items.length) return null;
  const dispositions = items.map(getReviewDisposition);
  if (dispositions.every((disposition) => disposition.status === "resolved")) {
    return { status: "resolved", reason: [...new Set(dispositions.map((disposition) => disposition.reason).filter(Boolean))].join("；") };
  }
  return null;
}

function getPendingReviewSubmissions() {
  return (data.review_submissions ?? []).filter((submission) => getReviewDisposition(submission).status === "pending");
}

function getReviewState(student, episodeId, items) {
  if (items.some(i => getReviewDisposition(i).status === "pending")) return "pending";
  if (items.some(i => identityIssue(i) && !getReviewDecision(i) && !getResolvedGradeCellForSubmission(i) && !i.teacher_approved)) return "identity";
  return getReviewNoticeForStudentEpisode(student, episodeId, items) ? "confirmed" : null;
}

function isNameMismatch(item) {
  return getReviewCategories(item).includes("name_mismatch");
}

function isTemporalMismatch(item) {
  const categories = getReviewCategories(item);
  return categories.includes("outside_class_window") || categories.includes("date_mismatch");
}

function formatReviewReason(item) {
  const categories = getReviewCategories(item);
  return categories.map((category) => reviewCategoryLabels[category] ?? category).join("、");
}

function formatReviewMatch(item) {
  const candidate = item.suspected_name_seat_swap;
  if (candidate) return `疑似姓名欄與座號欄互填；候選：${candidate.class} 班 ${candidate.seat} 號 ${candidate.name}（待教師確認）`;
  if (!item.matched_name) return "姓名無法對上目前名單";
  return `名單：${item.roster_class} 班 ${item.roster_seat} 號 ${item.matched_name}`;
}

function reviewDecisionKey(submission) {
  return [submission.episode, submission.form_key, submission.source_row, submission.submitted_at]
    .map((value) => String(value ?? ""))
    .join("|");
}

function getReviewDecision(submission) {
  return reviewDecisionStore.decisions[reviewDecisionKey(submission)] ?? submission.teacher_decision ?? null;
}

function loadReviewDecisionStore() {
  if (reviewDecisionStoreLoaded) return;
  reviewDecisionStoreLoaded = true;
  try {
    const parsed = JSON.parse(localStorage.getItem(REVIEW_DECISION_STORAGE_KEY) || "null");
    if (parsed && (parsed.schema_version === REVIEW_DECISION_SCHEMA_VERSION || parsed.schema_version === 1) && parsed.decisions && typeof parsed.decisions === "object") {
      reviewDecisionStore = {
        schema_version: REVIEW_DECISION_SCHEMA_VERSION,
        project: "xinghua-chemistry-grades",
        source_updated_at: parsed.source_updated_at ?? null,
        decisions: parsed.decisions
      };
    }
    el.reviewStorageStatus.textContent = "判斷紀錄會保存在此瀏覽器；課堂結束後請複製或下載 JSON 傳回 Codex。";
  } catch {
    el.reviewStorageStatus.textContent = "此瀏覽器無法保存判斷紀錄；每筆判斷後請立即下載 JSON。";
  }
}

function saveReviewDecisionStore() {
  reviewDecisionStore.source_updated_at = data.updated_at ?? null;
  try {
    localStorage.setItem(REVIEW_DECISION_STORAGE_KEY, JSON.stringify(reviewDecisionStore));
    return true;
  } catch {
    return false;
  }
}

function validateReviewDecision(form) {
  const verdict = form.elements.verdict.value;
  if (verdict !== "confirmed" && verdict !== "unresolved") {
    return { ok: false, message: "請先選擇核對結果。" };
  }
  if (verdict === "unresolved") {
    return {
      ok: true,
      verdict,
      confirmed_class: null,
      confirmed_seat: null,
      confirmed_name: null,
      note: form.elements.note.value.trim()
    };
  }

  const confirmedClass = form.elements.confirmed_class.value.trim();
  const confirmedSeat = form.elements.confirmed_seat.value.trim();
  const confirmedName = form.elements.confirmed_name.value.trim();
  if (!/^\d{3}$/u.test(confirmedClass)) {
    return { ok: false, message: "確認後班級必須是 3 位數字。" };
  }
  if (!/^\d{1,2}$/u.test(confirmedSeat)) {
    return { ok: false, message: "確認後座號只能是 1～2 位數字。" };
  }
  if (!confirmedName) {
    return { ok: false, message: "請填寫確認後姓名。" };
  }
  if (/\p{N}/u.test(confirmedName)) {
    return { ok: false, message: "確認後姓名不可含數字，請輸入中文姓名。" };
  }
  return {
    ok: true,
    verdict,
    confirmed_class: confirmedClass,
    confirmed_seat: confirmedSeat.padStart(2, "0"),
    confirmed_name: confirmedName,
    note: form.elements.note.value.trim()
  };
}

function makeReviewDecision(submission, fields) {
  return {
    decision_id: reviewDecisionKey(submission),
    verdict: fields.verdict,
    episode: submission.episode ?? null,
    form_key: submission.form_key ?? null,
    source_row: submission.source_row ?? null,
    submitted_at: submission.submitted_at ?? null,
    input_class: submission.input_class ?? null,
    input_seat: submission.input_seat ?? null,
    input_name: submission.input_name ?? null,
    score: submission.score ?? null,
    score_max: submission.score_max ?? null,
    category: submission.category ?? null,
    categories: Array.isArray(submission.categories) ? [...submission.categories] : getReviewCategories(submission),
    confirmed_class: fields.confirmed_class,
    confirmed_seat: fields.confirmed_seat,
    confirmed_name: fields.confirmed_name,
    note: fields.note,
    judged_at: new Date().toISOString()
  };
}

function buildReviewDecisionExport(submissions) {
  const currentKeys = new Set(submissions.map(reviewDecisionKey));
  const decisions = Object.values(reviewDecisionStore.decisions)
    .filter((decision) => currentKeys.has(decision.decision_id))
    .sort((a, b) => String(a.decision_id).localeCompare(String(b.decision_id)));
  return {
    schema_version: REVIEW_DECISION_SCHEMA_VERSION,
    project: "xinghua-chemistry-grades",
    exported_at: new Date().toISOString(),
    source_updated_at: data.updated_at ?? null,
    decisions
  };
}

function setReviewFeedback(message, kind = "") {
  el.reviewFeedback.textContent = message;
  el.reviewFeedback.className = `review-feedback${kind ? ` review-feedback--${kind}` : ""}`;
}

function createReviewField(labelText, name, value, type = "text") {
  const label = document.createElement("label");
  label.className = "review-field";
  appendText(label, "span", labelText, "review-field__label");
  const input = document.createElement("input");
  input.type = type;
  input.name = name;
  input.value = value ?? "";
  input.autocomplete = "off";
  if (name === "confirmed_class" || name === "confirmed_seat") {
    input.inputMode = "numeric";
    input.pattern = "[0-9]*";
  }
  label.append(input);
  return label;
}

function syncReviewCardFields(form) {
  const confirmedFields = form.querySelector("[data-confirmed-fields]");
  const confirmed = form.elements.verdict.value === "confirmed";
  confirmedFields.hidden = !confirmed;
  for (const field of confirmedFields.querySelectorAll("input")) field.disabled = !confirmed;
}

function renderReviewDecisionCards(submissions, formLabels) {
  el.reviewCards.replaceChildren();
  if (!submissions.length) {
    appendText(el.reviewCards, "p", "目前沒有可核對的回覆。", "empty-state");
    el.reviewDecisionCount.textContent = "已判斷 0 / 0 筆";
    return;
  }
  let decidedCount = 0;
  const groups = new Map();
  for (const submission of submissions) {
    const episode = submission.episode ?? "未標示 EP";
    const group = groups.get(episode) ?? [];
    group.push(submission);
    groups.set(episode, group);
  }
  for (const [episode, group] of groups) {
    const details = document.createElement("details");
    details.className = "review-group";
    details.id = `review-ep-${episode}`;
    details.open = groups.size === 1;
    const summary = document.createElement("summary");
    appendText(summary, "strong", episode);
    const groupDecidedCount = group.filter((submission) => getReviewDecision(submission)).length;
    appendText(summary, "span", `${group.length} 筆待教師判斷${groupDecidedCount ? `｜本頁已判斷 ${groupDecidedCount} 筆` : ""}`);
    details.append(summary);
    const groupCards = document.createElement("div");
    groupCards.className = "review-group__cards";
    for (const submission of group) {
      const decision = getReviewDecision(submission);
      const temporalMismatch = isTemporalMismatch(submission);
      if (decision) decidedCount += 1;
      const card = document.createElement("article");
      card.className = `review-card${decision ? ` review-card--${decision.verdict}` : ""}${temporalMismatch ? " review-card--temporal-warning" : ""}`;
      const formLabel = formLabels.get(submission.form_key) ?? submission.form_key ?? "未標示表單";
      appendText(card, "h3", `${submission.episode ?? "未標示 EP"} · ${formLabel}`, "review-card__title");
      appendText(card, "p", `原始填答：班級 ${submission.input_class ?? "—"}｜座號 ${submission.input_seat ?? "—"}｜姓名 ${submission.input_name ?? "—"}｜分數 ${submission.score ?? "—"}｜送出 ${formatSubmittedAt(getSubmissionDisplayTime(submission)) || "—"}`, "review-card__original");
      appendText(card, "p", `錯誤原因：${formatReviewReason(submission) || "待確認"}`, "review-card__reason");
      appendText(card, "p", `名單對照：${formatReviewMatch(submission)}`, "review-card__match");
      const form = document.createElement("form");
      form.className = "review-card__form";
      form.noValidate = true;
      form.dataset.reviewKey = reviewDecisionKey(submission);

      const verdictLabel = document.createElement("label");
      verdictLabel.className = "review-field";
      appendText(verdictLabel, "span", "教師判斷", "review-field__label");
      const verdict = document.createElement("select");
      verdict.name = "verdict";
      verdict.required = true;
      const verdictOptions = temporalMismatch
        ? [["", "請選擇"], ["confirmed", "同意採計（確認身分）"], ["unresolved", "不予採計（時間／日期異常）"]]
        : [["", "請選擇"], ["confirmed", "確認身分，可補登"], ["unresolved", "暫不確認，維持待核對"]];
      for (const [value, text] of verdictOptions) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = text;
        verdict.append(option);
      }
      verdict.value = decision?.verdict ?? "";
      verdictLabel.append(verdict);
      form.append(verdictLabel);

      const confirmedFields = document.createElement("div");
      confirmedFields.className = "review-card__confirmed-fields";
      confirmedFields.dataset.confirmedFields = "true";
      confirmedFields.append(
        createReviewField("確認後班級（3 位數字）", "confirmed_class", decision?.confirmed_class ?? submission.roster_class),
        createReviewField("確認後座號（數字）", "confirmed_seat", decision?.confirmed_seat ?? submission.roster_seat),
        createReviewField("確認後姓名（不可含數字）", "confirmed_name", decision?.confirmed_name ?? submission.matched_name)
      );
      form.append(confirmedFields);

      const noteLabel = document.createElement("label");
      noteLabel.className = "review-field review-field--full";
      appendText(noteLabel, "span", "課堂備註（選填）", "review-field__label");
      const note = document.createElement("textarea");
      note.name = "note";
      note.rows = 2;
      note.value = decision?.note ?? "";
      note.placeholder = "例如：學生當場確認為 506 班 07 號。";
      noteLabel.append(note);
      form.append(noteLabel);

      const formActions = document.createElement("div");
      formActions.className = "review-card__actions";
      const responseButton = document.createElement("button");
      responseButton.type = "button";
      responseButton.className = "review-action-button review-action-button--secondary";
      responseButton.dataset.reviewResponseKey = reviewDecisionKey(submission);
      responseButton.textContent = "查看原始填答";
      formActions.append(responseButton);
      const saveButton = document.createElement("button");
      saveButton.type = "submit";
      saveButton.className = "review-action-button";
      saveButton.textContent = decision ? "更新判斷紀錄" : "保存此筆判斷";
      formActions.append(saveButton);
      const status = appendText(formActions, "span", decision ? `已${decision.verdict === "confirmed" ? "確認" : "暫不確認"}｜${decision.judged_at}` : "尚未判斷", "review-card__status");
      status.dataset.reviewStatus = "true";
      form.append(formActions);
      card.append(form);
      groupCards.append(card);
      syncReviewCardFields(form);
    }
    details.append(groupCards);
    el.reviewCards.append(details);
  }
  el.reviewDecisionCount.textContent = `已判斷 ${decidedCount} / ${submissions.length} 筆`;
}

function findReviewSubmission(key) {
  return (data.review_submissions ?? []).find((submission) => reviewDecisionKey(submission) === key) ?? null;
}

function handleReviewDecisionSubmit(event) {
  event.preventDefault();
  const form = event.target.closest("form[data-review-key]");
  if (!form) return;
  const submission = findReviewSubmission(form.dataset.reviewKey);
  if (!submission) {
    setReviewFeedback("找不到這筆原始回覆，請重新載入頁面。", "error");
    return;
  }
  const fields = validateReviewDecision(form);
  if (!fields.ok) {
    setReviewFeedback(fields.message, "error");
    form.querySelector("[data-review-status]").textContent = fields.message;
    return;
  }
  reviewDecisionStore.decisions[reviewDecisionKey(submission)] = {
    ...makeReviewDecision(submission, fields),
    ...(isTemporalMismatch(submission) ? {grade_action:fields.verdict === "confirmed" ? "accept" : "reject"} : {})
  };
  const persisted = saveReviewDecisionStore();
  renderReview();
  setReviewFeedback(persisted ? "判斷已保存；課堂結束後請複製或下載 JSON 傳回 Codex。" : "判斷已暫存在本頁，但瀏覽器未能保存；請立即下載 JSON。", persisted ? "success" : "error");
}

function handleReviewCardChange(event) {
  const select = event.target.closest("select[name=verdict]");
  if (select) syncReviewCardFields(select.form);
}

function getReviewDecisionText(submissions) {
  return JSON.stringify(buildReviewDecisionExport(submissions), null, 2);
}

async function copyReviewDecisions() {
  const json = getReviewDecisionText(data.review_submissions ?? []);
  try {
    if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
    await navigator.clipboard.writeText(json);
    setReviewFeedback("已複製待匯入 JSON，請直接貼回 Codex。", "success");
  } catch {
    const fallback = document.createElement("textarea");
    fallback.value = json;
    fallback.setAttribute("readonly", "true");
    fallback.style.position = "fixed";
    fallback.style.opacity = "0";
    document.body.append(fallback);
    fallback.select();
    let copied = false;
    try { copied = document.execCommand("copy"); } catch {}
    fallback.remove();
    setReviewFeedback(copied ? "已複製待匯入 JSON，請直接貼回 Codex。" : "無法直接複製；請改用下載待匯入 JSON。", copied ? "success" : "error");
  }
}

function downloadReviewDecisions() {
  try {
    const json = getReviewDecisionText(data.review_submissions ?? []);
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `xinghua-chemistry-review-decisions-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    setReviewFeedback("已下載待匯入 JSON，請將檔案提供給 Codex。", "success");
  } catch {
    setReviewFeedback("下載失敗；請改用複製待匯入 JSON。", "error");
  }
}

function renderReview() {
  const allSubmissions = Array.isArray(data.review_submissions) ? data.review_submissions : [];
  const submissions = getPendingReviewSubmissions();
  const handledCount = Math.max(0, allSubmissions.length - submissions.length);
  const formLabels = new Map((data.forms ?? []).map((form) => [form.form_key, form.label ?? form.form_key]));
  loadReviewDecisionStore();
  el.reviewPanel.hidden = false;
  el.reviewSummary.textContent = submissions.length
    ? `${submissions.length} 筆待教師判斷；另有 ${handledCount} 筆已自動歸入或已處理`
    : `目前沒有待教師判斷的回覆；已自動歸入或已處理 ${handledCount} 筆`;
  el.reviewAlert.hidden = submissions.length === 0;
  el.reviewAlertList.replaceChildren();
  if (submissions.length) {
    el.reviewAlertCount.textContent = `共 ${submissions.length} 筆待教師判斷回覆`;
    const grouped = new Map();
    for (const submission of submissions) {
      const group = grouped.get(submission.episode ?? "未標示 EP") ?? [];
      group.push(submission);
      grouped.set(submission.episode ?? "未標示 EP", group);
    }
    for (const [episode, group] of grouped) {
      const item = document.createElement("li");
      item.className = "review-alert__item";
      appendText(item, "strong", episode, "review-alert__item-title");
      appendText(item, "span", `${group.length} 筆待核對；請展開下方對應 EP 逐筆處理。`, "review-alert__item-detail");
      el.reviewAlertList.append(item);
    }
  }
  renderReviewDecisionCards(submissions, formLabels);
  el.reviewDecisionCount.textContent = "可匯出 " + buildReviewDecisionExport(allSubmissions).decisions.length + " 筆本機判斷";
  el.reviewBody.replaceChildren();
  if (!submissions.length) {
    const row = document.createElement("tr");
    const cell = appendText(row, "td", "目前沒有待教師判斷的回覆", "empty-state");
    cell.colSpan = 8;
    el.reviewBody.append(row);
    return;
  }
  for (const submission of submissions) {
    const row = document.createElement("tr");
    appendText(row, "td", `${submission.episode} · ${formLabels.get(submission.form_key) ?? submission.form_key}`);
    appendText(row, "td", formatSubmittedAt(getSubmissionDisplayTime(submission)));
    appendText(row, "td", submission.input_class ?? "—");
    appendText(row, "td", submission.input_seat ?? "—");
    appendText(row, "td", submission.input_name ?? "—", "student-name");
    appendText(row, "td", submission.score === null || submission.score === undefined ? "—" : `${submission.score}/${submission.score_max ?? 100}`);
    appendText(row, "td", formatReviewMatch(submission));
    const reasonCell = appendText(row, "td", formatReviewReason(submission));
    if (isNameMismatch(submission)) reasonCell.classList.add("review-reason--name-mismatch");
    if (isTemporalMismatch(submission)) reasonCell.classList.add("review-reason--temporal-warning");
    el.reviewBody.append(row);
  }
}

function renderScoreHead(episodes) {
  const row = document.createElement("tr");
  appendText(row, "th", "座號");
  appendText(row, "th", "姓名");
  for (const episode of episodes) appendText(row, "th", `${episode.label}（正式分數／送出時間）`);
  el.scoreHead.replaceChildren(row);
}

function parseScore(value) {
  if (value === null || value === undefined || value === "") return null;
  const score = Number(value);
  return Number.isFinite(score) ? score : null;
}

function getAttemptTime(attempt) {
  return attempt?.submitted_at_local ?? attempt?.submitted_at ?? attempt?.submittedAt ?? attempt?.time ?? null;
}

function formatSubmittedAt(value) {
  const text = String(value ?? "").trim();
  const local = text.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})$/u);
  if (local) return `${local[1]}/${local[2].padStart(2, "0")}/${local[3].padStart(2, "0")} ${local[4].padStart(2, "0")}:${local[5]}:${local[6]}`;
  const first = text.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(上午|下午)\s+(\d{1,2}):(\d{2}):(\d{2})(?:\s+GMT[+-]\d+)?$/u);
  const second = text.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})\s+(上午|下午)(?:\s+GMT[+-]\d+)?$/u);
  const match = first ?? second;
  if (!match) return text.replace(/\s+GMT[+-]\d+$/u, "");
  const period = first ? match[4] : match[7];
  const hourIndex = first ? 5 : 4;
  const minuteIndex = first ? 6 : 5;
  const secondIndex = first ? 7 : 6;
  let hour = Number(match[hourIndex]);
  if (period === "下午" && hour < 12) hour += 12;
  if (period === "上午" && hour === 12) hour = 0;
  return `${match[1]}/${match[2].padStart(2, "0")}/${match[3].padStart(2, "0")} ${String(hour).padStart(2, "0")}:${match[minuteIndex]}:${match[secondIndex]}`;
}

function getSubmissionDisplayTime(submission) {
  return submission?.submitted_at_local ?? submission?.submitted_at ?? null;
}

function parseAttemptTimestamp(value) {
  const text = String(value ?? "");
  const local = text.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})$/u);
  if (local) return Date.UTC(Number(local[1]), Number(local[2]) - 1, Number(local[3]), Number(local[4]), Number(local[5]), Number(local[6]));
  const first = text.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(上午|下午)\s+(\d{1,2}):(\d{2}):(\d{2})/u);
  const second = text.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})\s+(上午|下午)/u);
  const match = first ?? second;
  if (!match) return null;
  const period = first ? match[4] : match[7];
  const hourIndex = first ? 5 : 4;
  const minuteIndex = first ? 6 : 5;
  const secondIndex = first ? 7 : 6;
  let hour = Number(match[hourIndex]);
  if (period === "下午" && hour < 12) hour += 12;
  if (period === "上午" && hour === 12) hour = 0;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), hour, Number(match[minuteIndex]), Number(match[secondIndex]));
}

function getPublishedResult(entry) {
  const overrideScore = parseScore(entry?.published_override?.score);
  if (overrideScore !== null) {
    return {
      score: overrideScore,
      submittedAt: entry.published_override.submitted_at_local ?? entry.published_override.submitted_at ?? getAttemptTime(entry),
      submittedAtValue: parseAttemptTimestamp(entry.published_override.submitted_at_local ?? entry.published_override.submitted_at)
    };
  }
  const attempts = Array.isArray(entry?.attempts) ? entry.attempts : [];
  const storedScore = parseScore(entry?.value);
  if (!attempts.length && storedScore !== null) {
    const submittedAt = entry?.submitted_at_local ?? entry?.submitted_at ?? getAttemptTime(entry);
    return {
      score: storedScore,
      submittedAt,
      submittedAtValue: parseAttemptTimestamp(submittedAt)
    };
  }
  const selectedReference = entry?.selected_attempt;
  const referenced = attempts.find((attempt) => attempt?.eligible !== false && (
    String(attempt?.form_key ?? "") === String(selectedReference?.form_key ?? "")
    && String(attempt?.source_row ?? "") === String(selectedReference?.source_row ?? "")
    && String(attempt?.submitted_at ?? "") === String(selectedReference?.submitted_at ?? "")
  ));
  const selected = referenced ?? attempts
    .filter((attempt) => attempt?.eligible !== false && parseScore(attempt?.published_score ?? attempt?.score ?? attempt?.value) !== null)
    .sort((left, right) => {
      const leftTime = parseAttemptTimestamp(getAttemptTime(left));
      const rightTime = parseAttemptTimestamp(getAttemptTime(right));
      if (leftTime !== null && rightTime === null) return -1;
      if (leftTime === null && rightTime !== null) return 1;
      if (leftTime !== null && rightTime !== null && leftTime !== rightTime) return leftTime - rightTime;
      return Number(left?.source_row ?? left?.attempt ?? 0) - Number(right?.source_row ?? right?.attempt ?? 0);
    })[0];
  if (!selected) return null;
  const score = parseScore(selected.published_score ?? selected.score ?? selected.value);
  const submittedAt = getAttemptTime(selected);
  return score === null ? null : { score, preview: selected.timer_preview, submittedAt, submittedAtValue: parseAttemptTimestamp(submittedAt) };
}

function getEntryStatus(entry) {
  return getPublishedResult(entry) ? "published" : entry?.status ?? "no_response";
}

function responseText(value) {
  return value === null || value === undefined || value === "" ? "（未填答）" : String(value);
}

function renderResponseAttempt(container, attempt, index) {
  const article = document.createElement("article");
  article.className = "response-attempt";
  appendText(article, "h3", `第 ${index + 1} 次填寫｜${formatSubmittedAt(getAttemptTime(attempt)) || "時間不明"}`, "response-attempt__title");
  appendText(article, "p", `原始分數：${attempt.score ?? "—"}/${attempt.score_max ?? 100}｜填入班級：${attempt.input_class ?? "—"}｜座號：${attempt.input_seat ?? "—"}｜姓名：${attempt.input_name ?? "—"}${attempt.published_score !== undefined ? `｜${attempt.timer_preview ? "本機試算" : "正式分數"}：${attempt.published_score}/${attempt.published_score_max ?? attempt.score_max ?? 100}` : ""}`, "response-attempt__meta");
  if (attempt.timer_start) appendText(article, "p", (attempt.timer_preview ? "本機試算｜" : "計時扣分｜") + attempt.published_score_reason, "response-attempt__meta");
  if (attempt.eligible === false) appendText(article, "p", "⚠️ 此次回覆不符合採計時間／日期規則，未列入正式成績。", "response-attempt__warning");
  const responses = Array.isArray(attempt.responses) ? attempt.responses : [];
  if (!responses.length) {
    appendText(article, "p", "此筆資料沒有可顯示的逐題回答欄位。", "empty-state");
    container.append(article);
    return;
  }
  const list = document.createElement("ol");
  list.className = "response-question-list";
  for (const response of responses) {
    const item = document.createElement("li");
    item.className = "response-question";
    appendText(item, "strong", `${response.question}｜${response.prompt || "未標示題目"}`, "response-question__prompt");
    appendText(item, "span", `學生回答：${responseText(response.response)}`, "response-question__answer");
    const correctness = response.is_correct === true ? "正確" : response.is_correct === false ? "錯誤" : "未建答案鍵";
    appendText(item, "span", correctness, `response-question__correctness response-question__correctness--${response.is_correct === true ? "correct" : response.is_correct === false ? "wrong" : "unknown"}`);
    const answer = appendText(item, "span", response.correct_answer?.length ? `正確答案：${response.correct_answer.join("／")}` : "正確答案：目前未建檔", "response-question__key");
    answer.hidden = !responseAnswersVisible;
    list.append(item);
  }
  article.append(list);
  container.append(article);
}

function identityIssue(item) {
  return getReviewCategories(item).some(c => c === "class_or_seat_mismatch" || c === "name_field_mismatch");
}

function renderGradeDecision(item, attempts) {
  const box = el.responseDialogReview;
  const decision = getReviewDecision(item);
  const attempt = attempts.find(a => a.form_key === item.form_key && a.source_row === item.source_row);
  const mismatch = identityIssue(item);
  const temporal = isTemporalMismatch(item);
  if (!item.roster_class || (!mismatch && !temporal)) return;
  const form = document.createElement("form");
  form.className = "grade-decision";
  box.append(form);
  const differences = [];
  for (const [field, value, expected] of [["班級",item.input_class,item.roster_class],["座號",item.input_seat,item.roster_seat],["姓名",item.input_name,item.matched_name]]) {
    if (value !== expected && !(field === "座號" && normalizeSeatInput(value) === normalizeSeatInput(expected)))
      differences.push(field + (value ? "填「" + value + "」" : "空白") + "，名單為 " + expected);
  }
  appendText(form,"strong",formatSubmittedAt(getSubmissionDisplayTime(item)) + " · 原始 " + item.score + " 分");
  if (differences.length) appendText(form,"span",differences.join("。"));
  if (temporal) appendText(form,"span", "上課時段 " + (item.class_window || "待核對") + "，下課後另含 5 分鐘。班級主要日期 " + (item.expected_class_date || "待核對"));
  const penalty = attempt?.identity_penalty;
  if (mismatch) appendText(form,"span",penalty ? "預設扣 20 分，扣後 " + attempt.published_score + " 分" : "本筆未扣資料錯誤分。公告前回覆免扣。");
  const choice = appendText(form,"select","");
  choice.setAttribute("aria-label","採計方式");
  const options = temporal ? [["","請選擇採計方式"],["accept","同意採計"],["reject","不予採計"]] :
    penalty ? [["keep_penalty","維持扣分"],["waive","免扣資料錯誤分"]] : [["acknowledge","確認資料，保留原成績"]];
  for (const [value,label] of options) choice.add(new Option(label,value));
  if (decision?.grade_action && options.some(([value])=>value === decision.grade_action)) choice.value = decision.grade_action;
  const note = appendText(form,"textarea","");
  note.placeholder = "學生理由或教師備註（選填）";
  note.setAttribute("aria-label","學生理由或教師備註");
  note.value = decision?.note || "";
  const save = appendText(form,"button",decision?.grade_action ? "更新確認" : "標記為已確認","review-action-button");
  save.type = "submit";
  const local = reviewDecisionStore.decisions[reviewDecisionKey(item)];
  const status = appendText(form,"span",local?.grade_action ? "✓ 已確認 · 本機紀錄，待匯入" : "");
  status.setAttribute("role","status");
  form.onsubmit = event => {
    event.preventDefault();
    if (!choice.value) {status.textContent = "請先選擇採計方式"; return;}
    const fields = {verdict: choice.value === "reject" ? "unresolved" : "confirmed",
      confirmed_class:item.roster_class,confirmed_seat:item.roster_seat,confirmed_name:item.matched_name,note:note.value.trim()};
    reviewDecisionStore.decisions[reviewDecisionKey(item)] = {...makeReviewDecision(item,fields), grade_action:choice.value};
    const saved = saveReviewDecisionStore();
    status.textContent = saved ? "✓ 已確認 · 已存本機，待匯入" : "瀏覽器無法保存，請立即下載紀錄";
    save.textContent = "更新確認";
    renderHeader();
    renderClassView();
    if (displayedStudent) renderStudentResults(displayedStudent);
    if (REVIEW_MODE) renderReview();
    if (responseDialogState.reviewItems.every(x=>getReviewDisposition(x).status==="resolved")) {
      responseDialogState.reviewNotice = {reason:"已確認，正式成績以匯入後為準。"};
      box.querySelector("strong").textContent = "✓ 已確認";
      box.classList.add("response-dialog__review--resolved");
    }
  };
}

function renderResponseDialog() {
  if (!responseDialogState) return;
  const { title, summary, attempts, reviewItems, reviewNotice } = responseDialogState;
  el.responseDialogTitle.textContent = title;
  el.responseDialogSummary.textContent = summary;
  el.responseDialogAnswers.textContent = responseAnswersVisible ? "隱藏答案" : "一鍵顯示答案";
  el.responseDialogReview.replaceChildren();
  if (reviewItems.length || reviewNotice) {
    el.responseDialogReview.hidden = false;
    if (reviewNotice) {
      el.responseDialogReview.className = "response-dialog__review response-dialog__review--resolved";
      appendText(el.responseDialogReview, "strong", "教師判斷", "response-dialog__review-title");
      appendText(el.responseDialogReview, "span", reviewNotice.reason, "response-dialog__review-item");
    } else {
      el.responseDialogReview.className = "response-dialog__review";
      appendText(el.responseDialogReview, "strong", `待處理原因（${reviewItems.length} 筆）`, "response-dialog__review-title");
    }
    for (const item of reviewItems) {
      appendText(el.responseDialogReview, "span", formatReviewReason(item), "response-dialog__review-item");
      renderGradeDecision(item,attempts);
    }
    if (el.responseDialogReview.querySelector("form")) {
      appendText(el.responseDialogReview,"span","確認僅存此瀏覽器。下載後交給 Codex 核對並更新正式成績。");
      appendText(el.responseDialogReview,"button","下載本機判斷紀錄","review-action-button").onclick = downloadReviewDecisions;
    }
  } else {
    el.responseDialogReview.hidden = true;
  }
  el.responseDialogAttempts.replaceChildren();
  attempts.forEach((attempt, index) => renderResponseAttempt(el.responseDialogAttempts, attempt, index));
}

function openResponseDialog(title, summary, attempts, reviewItems = [], reviewNotice = null) {
  responseDialogState = { title, summary, attempts, reviewItems, reviewNotice };
  responseAnswersVisible = false;
  renderResponseDialog();
  if (typeof el.responseDialog.showModal === "function") el.responseDialog.showModal();
  else el.responseDialog.setAttribute("open", "true");
}

function openReviewResponse(submission) {
  openResponseDialog(
    `${submission.episode ?? "未標示 EP"} 原始填答`,
    `表單：${submission.form_key ?? "—"}｜送出：${formatSubmittedAt(getSubmissionDisplayTime(submission)) || "—"}`,
    [{ ...submission, eligible: !isTemporalMismatch(submission), responses: submission.responses ?? [] }],
    [submission]
  );
}

function handleResponseLookupClick(event) {
  const reviewButton = event.target.closest("[data-review-response-key]");
  if (reviewButton) {
    const submission = findReviewSubmission(reviewButton.dataset.reviewResponseKey);
    if (submission) openReviewResponse(submission);
    return;
  }
  const scoreButton = event.target.closest("[data-response-key]");
  if (!scoreButton) return;
  const [episode, className, seat] = scoreButton.dataset.responseKey.split("|");
  const student = data.students.find((candidate) => candidate.class === className && normalizeSeatInput(candidate.seat) === seat);
  if (!student) return;
  const entry = student.scores?.[episode];
  const attempts = Array.isArray(entry?.attempts) ? entry.attempts : [];
  if (!attempts.length) return;
  const reviewItems = getReviewItemsForStudent(student, episode);
  const reviewNotice = getReviewNoticeForStudentEpisode(student, episode, reviewItems);
  openResponseDialog(
    `${student.class} 班 ${student.seat} 號｜${student.name}｜${episode}`,
    `共 ${attempts.length} 次填寫；正式成績依目前選取規則顯示。`,
    attempts,
    reviewItems,
    reviewNotice
  );
}

function scoreCell(entry, context = {}) {
  const cell = document.createElement("td");
  const status = getEntryStatus(entry);
  const className = status === "published" ? "score-pill--published" : status === "pending_review" ? "score-pill--pending" : "score-pill--missing";
  const result = status === "published" ? getPublishedResult(entry) : null;
  const text = status === "published" ? `${result?.score ?? "—"}` : status === "pending_review" ? "待確認" : "—";
  const reviewItems = context.student ? getReviewItemsForStudent(context.student, context.episode) : [];
  const reviewState = context.student ? getReviewState(context.student, context.episode, reviewItems) : null;
  const attempts = Array.isArray(entry?.attempts) ? entry.attempts : [];
  const target = attempts.length ? document.createElement("button") : cell;
  if (target !== cell) {
    target.type = "button";
    target.className = "score-cell__button";
    target.dataset.responseKey = [context.episode, context.student.class, normalizeSeatInput(context.student.seat)].join("|");
    if (reviewState === "pending") target.classList.add("score-cell__button--review");
    if (reviewState === "identity") target.classList.add("score-cell__button--resolved");
    target.title = reviewState === "pending"
      ? "此 EP 尚未判斷；點擊查看原因與原始填答"
      : reviewState === "identity" ? "資料不符，點擊核對" : reviewState === "confirmed"
        ? "教師已判斷；點擊查看決定說明與原始填答"
        : "點擊查看原始填答";
    cell.append(target);
  }
  const pill = appendText(target, "span", text, `score-pill ${className}`);
  if (status === "pending_review") pill.title = "此 EP 有多次回覆，尚待確認正式分數";
  if (status === "no_response") pill.title = "目前沒有回覆資料";
  if (result?.preview) appendText(target, "span", "本機試算", "score-time");
  if (result?.submittedAt) {
    const time = appendText(target, "time", formatSubmittedAt(result.submittedAt), "score-time");
    time.title = "正式選取回覆送出時間";
  }
  if (reviewState === "identity") {
    appendText(target, "span", "⚠ 資料不符", "score-review-label");
  } else if (reviewState === "confirmed") {
    appendText(target, "span", reviewItems.some(i=>getReviewDecision(i)?.grade_action) ? "✓ 已確認" : "✓ 已處理", "score-review-label");
  } else if (reviewItems.length) {
    appendText(target, "span", `⚠ ${reviewItems.length} 筆待判斷`, "score-review-label");
  }
  return cell;
}

function renderRows(className, episodes) {
  const rows = data.students.filter((student) => student.class === className);
  el.scoreBody.replaceChildren();
  if (!rows.length) {
    const row = document.createElement("tr");
    const cell = appendText(row, "td", "目前沒有名單資料", "empty-state");
    cell.colSpan = episodes.length + 2;
    el.scoreBody.append(row);
    return;
  }
  for (const student of rows) {
    const row = document.createElement("tr");
    appendText(row, "td", student.seat);
    appendText(row, "td", student.name, "student-name");
    for (const episode of episodes) row.append(scoreCell(student.scores[episode.id], { student, episode: episode.id }));
    el.scoreBody.append(row);
  }
}

function normalizeSeatInput(value) {
  const text = String(value ?? "").normalize("NFKC").replace(/\s+/gu, "");
  const correction = text.match(/^(\d{1,2})打(\d{1,2})$/u);
  const digits = correction && Number(correction[1]) === Number(correction[2])
    ? correction[2]
    : text.match(/\d+/u)?.[0];
  return digits ? String(Number(digits)) : "";
}

function renderStudentResults(student) {
  displayedStudent = student;
  el.studentBody.replaceChildren();
  for (const episode of data.episodes) {
    const row = document.createElement("tr");
    appendText(row, "td", episode.label);
    row.append(scoreCell(student.scores?.[episode.id], { student, episode: episode.id }));
    el.studentBody.append(row);
  }
}

function lookupStudent(event) {
  event.preventDefault();
  const className = normalizeClassInput(el.studentClassInput.value);
  const seat = normalizeSeatInput(el.studentSeatInput.value);
  el.studentClassInput.value = className;
  if (!/^\d{3}$/u.test(className)) {
    el.studentPanel.hidden = true;
    el.studentStatus.textContent = "請輸入三位數班級號碼。";
    return;
  }
  if (!data.classes.includes(className)) {
    el.studentPanel.hidden = true;
    el.studentStatus.textContent = "查無此班級，請確認班級號碼。";
    return;
  }
  if (!/^\d{1,2}$/u.test(seat)) {
    el.studentPanel.hidden = true;
    el.studentStatus.textContent = "請輸入一至兩位數座號。";
    return;
  }

  const student = data.students.find((candidate) => candidate.class === className && normalizeSeatInput(candidate.seat) === seat);
  if (!student) {
    el.studentPanel.hidden = true;
    el.studentStatus.textContent = "查無此班級與座號，請確認輸入內容。";
    return;
  }

  el.studentTitle.textContent = `${student.class} 班 ${student.seat} 號｜${student.name}`;
  el.studentSummary.textContent = `共 ${data.episodes.length} 個 EP；每個 EP 顯示正式選取分數與該次送出時間。`;
  renderStudentResults(student);
  el.studentPanel.hidden = false;
  el.studentStatus.textContent = `已找到 ${student.name} 的成績。`;
}

function renderIssues() {
  const issues = data.issues;
  el.issuePanel.hidden = issues.length === 0;
  if (!issues.length) return;
  el.issueSummary.textContent = `待核對資料（${issues.length} 筆，未列入正式成績）`;
  el.issueBody.replaceChildren();
  for (const issue of issues) {
    const row = document.createElement("tr");
    appendText(row, "td", issue.class);
    appendText(row, "td", issue.seat);
    appendText(row, "td", issue.name, "student-name");
    appendText(row, "td", issue.message);
    el.issueBody.append(row);
  }
}

function selectClass(className) {
  currentClassName = className;
  try { sessionStorage.setItem("lesson-class",className); } catch {}
  updateEpisodeViewControls(currentClassName);
  renderClassView();
  el.panel.hidden = false;
}

function setEpisodeView(view) {
  episodeView = view === "all" ? "all" : "recent";
  updateEpisodeViewControls();
  renderClassView();
}

function normalizeClassInput(value) {
  return String(value ?? "").normalize("NFKC").replace(/\s+/gu, "").replace(/班$/u, "");
}

function lookupClass(event) {
  event.preventDefault();
  const className = normalizeClassInput(el.classInput.value);
  el.classInput.value = className;
  el.studentClassInput.value = "";
  try { sessionStorage.removeItem("lesson-class"); } catch {}
  if (!/^\d{3}$/u.test(className)) {
    el.panel.hidden = true;
    el.classStatus.textContent = "請輸入三位數班級號碼。";
    return;
  }
  if (!data.classes.includes(className)) {
    el.panel.hidden = true;
    el.classStatus.textContent = "查無此班級成績，請確認班級號碼。";
    return;
  }
  el.classStatus.textContent = `目前顯示 ${className} 班成績。`;
  el.studentClassInput.value = className;
  selectClass(className);
}

async function activate(password, restored = false) {
  if (activating) return;
  activating = true;
  const loginTime = Date.now();
  const button = el.gateForm.querySelector("button");
  el.gateStatus.textContent = restored ? "載入登入狀態…" : "驗證中…";
  el.passwordInput.disabled = true;
  button.disabled = true;
  try {
    data = await decryptPayload(password);
    if (!restored && REVIEW_MODE) {
      history.replaceState(null,"",location.pathname);
      REVIEW_MODE = false;
    }
    let timers;
    try { timers = readTimers(); } catch { timers = null; }
    if (timers?.size) {
      // 已匯入的正式起點優先，裝置不能覆蓋已結算的場次。
      for (const row of data.lesson_timers ?? []) timers.delete(timerKey(row.group,row.ep,row.start));
      for (const student of data.students) {
        for (const [ep,entry] of Object.entries(student.scores)) {
          for (const a of entry?.attempts ?? []) {
            if (a.timer_start) continue;
            applyTiming(a,student.class,ep,timers);
            if (a.timer_start) a.timer_preview = true;
          }
        }
      }
    }
    rebuildReviewIndex();
    loadReviewDecisionStore();
    if (!restored) saveSessionPassword(password);
    el.passwordInput.value = "";
    el.gate.hidden = true;
    el.protectedContent.hidden = false;
    renderHeader();
    if (REVIEW_MODE) {
      document.querySelector(".projection-badge").href = "./";
      document.querySelector(".projection-badge").textContent = "返回成績查詢";
      el.classPicker.hidden = true;
      el.studentPicker.hidden = true;
      el.studentPanel.hidden = true;
      el.panel.hidden = true;
      el.issuePanel.hidden = true;
      renderReview();
    } else {
      el.reviewPanel.hidden = true;
      updateEpisodeViewControls();
      const scheduled = classAt(data, loginTime);
      el.classInput.value = scheduled ?? "";
      try { sessionStorage.removeItem("lesson-class"); } catch {}
      if (scheduled) {
        selectClass(scheduled);
        el.studentClassInput.value = scheduled;
        el.classStatus.textContent = "依台北時間自動顯示 " + scheduled + " 班，可輸入其他班級切換。";
      } else {
        el.classStatus.textContent = "請輸入班級號碼查看成績。";
      }
      if (!timers) el.classStatus.textContent += " 無法讀取本機計時，僅顯示已發布分數。";
      el.issuePanel.hidden = true;
    }
  } catch {
    if (restored) clearSessionPassword();
    el.gateStatus.textContent = restored ? "登入狀態已失效，請重新輸入密碼。" : "密碼不正確或資料無法解密。";
    el.gate.hidden = false;
    el.protectedContent.hidden = true;
    el.passwordInput.value = "";
    el.passwordInput.disabled = false;
    button.disabled = false;
    el.passwordInput.focus();
  } finally {
    activating = false;
  }
}

async function unlock(event) {
  event.preventDefault();
  const password = el.passwordInput.value.normalize("NFKC").trim();
  if (password) await activate(password);
}

el.gateForm.addEventListener("submit", unlock);
el.classForm.addEventListener("submit", lookupClass);
el.studentForm.addEventListener("submit", lookupStudent);
el.episodeViewRecent.addEventListener("click", () => setEpisodeView("recent"));
el.episodeViewAll.addEventListener("click", () => setEpisodeView("all"));
el.scoreBody.addEventListener("click", handleResponseLookupClick);
el.studentBody.addEventListener("click", handleResponseLookupClick);
el.reviewCards.addEventListener("submit", handleReviewDecisionSubmit);
el.reviewCards.addEventListener("change", handleReviewCardChange);
el.reviewCards.addEventListener("click", handleResponseLookupClick);
el.reviewCopyJson.addEventListener("click", () => void copyReviewDecisions());
el.reviewDownloadJson.addEventListener("click", downloadReviewDecisions);
el.responseDialogClose.addEventListener("click", () => el.responseDialog.close());
el.responseDialogAnswers.addEventListener("click", () => {
  responseAnswersVisible = !responseAnswersVisible;
  renderResponseDialog();
});
el.responseDialog.addEventListener("click", (event) => {
  if (event.target === el.responseDialog) el.responseDialog.close();
});

const savedSessionPassword = readSessionPassword();
if (savedSessionPassword) void activate(savedSessionPassword, true);
