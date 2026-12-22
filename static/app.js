(() => {
  "use strict";

  const STORAGE_KEYS = {
    theme: "naqra_theme",
    instant: "naqra_instant_mode",
    history: "naqra_history",
  };

  const PLATFORM_RULES = [
    { key: "youtube", label: "يوتيوب", color: "#dc2626", match: /(youtube\.com|youtu\.be)/i },
    { key: "tiktok", label: "تيك توك", color: "#111827", match: /tiktok\.com/i },
    { key: "instagram", label: "إنستغرام", color: "#d946ef", match: /(instagram\.com|instagr\.am)/i },
    { key: "twitter", label: "إكس", color: "#0f172a", match: /(twitter\.com|x\.com|t\.co)/i },
    { key: "facebook", label: "فيسبوك", color: "#2563eb", match: /(facebook\.com|fb\.watch|fb\.com)/i },
    { key: "snapchat", label: "سناب شات", color: "#ca8a04", match: /snapchat\.com/i },
    { key: "reddit", label: "ريديت", color: "#ea580c", match: /(reddit\.com|redd\.it)/i },
    { key: "vimeo", label: "فيميو", color: "#0284c7", match: /vimeo\.com/i },
    { key: "pinterest", label: "بينترست", color: "#b91c1c", match: /(pinterest\.com|pin\.it)/i },
    { key: "dailymotion", label: "ديلي موشن", color: "#1d4ed8", match: /(dailymotion\.com|dai\.ly)/i },
    { key: "twitch", label: "تويتش", color: "#6d28d9", match: /twitch\.tv/i },
    { key: "soundcloud", label: "ساوند كلاود", color: "#f97316", match: /soundcloud\.com/i },
  ];

  // State
  const state = {
    mode: "video",
    quality: "best",
    instant: false,
    currentInfo: null,
    selectedFormat: null,
    activeJobId: null,
    pollTimer: null,
    isFetching: false,
    isDownloading: false,
  };

  // Elements
  const $ = (id) => document.getElementById(id);
  const el = {
    html: document.documentElement,
    themeToggle: $("theme-toggle"),
    form: $("download-form"),
    urlInput: $("url-input"),
    clearBtn: $("clear-btn"),
    pasteBtn: $("paste-btn"),
    submitBtn: $("submit-btn"),
    submitLabel: $("submit-btn-label"),
    detectedChip: $("detected-chip"),
    detectedDot: $("detected-dot"),
    detectedLabel: $("detected-label"),
    modeVideo: $("mode-video"),
    modeAudio: $("mode-audio"),
    qualityStrip: $("quality-strip"),
    instantCheckbox: $("instant-mode-checkbox"),
    alertBox: $("alert-box"),
    alertText: $("alert-text"),
    alertClose: $("alert-close"),
    skeletonCard: $("skeleton-card"),
    resultCard: $("result-card"),
    resultThumb: $("result-thumb"),
    resultThumbFallback: $("result-thumb-fallback"),
    resultDuration: $("result-duration"),
    resultPlatform: $("result-platform"),
    resultDate: $("result-date"),
    resultTitle: $("result-title"),
    resultUploader: $("result-uploader"),
    resultViews: $("result-views"),
    formatsList: $("formats-list"),
    formatsHint: $("formats-hint"),
    progressPanel: $("progress-panel"),
    progressStage: $("progress-stage"),
    progressPercent: $("progress-percent"),
    progressFill: $("progress-fill"),
    progressStats: $("progress-stats"),
    cancelBtn: $("cancel-btn"),
    doneBanner: $("done-banner"),
    doneFilename: $("done-filename"),
    startDownloadBtn: $("start-download-btn"),
    startDownloadLabel: $("start-download-label"),
    newLinkBtn: $("new-link-btn"),
    historySection: $("history-section"),
    historyList: $("history-list"),
    clearHistoryBtn: $("clear-history-btn"),
    statusDot: $("status-dot"),
    statusText: $("status-text"),
    platformsGrid: $("platforms-grid"),
  };

  // --- Utilities ---
  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return "حجم تقريبي غير متاح";
    const units = ["B", "KB", "MB", "GB"];
    let idx = 0;
    let val = bytes;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    return `${val.toFixed(val >= 10 || idx === 0 ? 0 : 1)} ${units[idx]}`;
  }

  function formatDuration(seconds) {
    if (!seconds || seconds <= 0) return "";
    const total = Math.floor(seconds);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }

  function formatViews(count) {
    if (!count || count <= 0) return "";
    if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}م مشاهدة`;
    if (count >= 1_000) return `${(count / 1_000).toFixed(1)}ألف مشاهدة`;
    return `${count} مشاهدة`;
  }

  function formatEta(seconds) {
    if (seconds == null || seconds < 0) return "";
    if (seconds < 60) return `المتبقي ${Math.ceil(seconds)}ث`;
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `المتبقي ${m}د ${s}ث`;
  }

  function detectClientPlatform(url) {
    if (!url) return null;
    return PLATFORM_RULES.find((rule) => rule.match.test(url)) || null;
  }

  function looksLikeUrl(str) {
    const s = (str || "").trim();
    if (!s) return false;
    return /^https?:\/\/[^\s.]+\.[^\s]+/i.test(s) || /^[a-z0-9-]+\.[a-z]{2,}\/[^\s]+/i.test(s);
  }

  function safeHttpUrl(raw) {
    if (!raw || typeof raw !== "string") return null;
    try {
      const u = new URL(raw);
      return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
    } catch {
      return null;
    }
  }

  // --- Alert Handling ---
  function showAlert(message, type = "error") {
    el.alertText.textContent = message;
    el.alertBox.classList.toggle("is-info", type === "info");
    el.alertBox.hidden = false;
  }

  function hideAlert() {
    el.alertBox.hidden = true;
    el.alertText.textContent = "";
  }

  // --- Theme ---
  function applyTheme(theme) {
    el.html.setAttribute("data-theme", theme);
    try {
      localStorage.setItem(STORAGE_KEYS.theme, theme);
    } catch {}
  }

  function initTheme() {
    let saved = null;
    try {
      saved = localStorage.getItem(STORAGE_KEYS.theme);
    } catch {}
    if (saved === "light" || saved === "dark") {
      applyTheme(saved);
      return;
    }
    const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    applyTheme(prefersDark ? "dark" : "light");
  }

  // --- Server Health ---
  async function checkHealth() {
    try {
      const res = await fetch("/api/health");
      if (!res.ok) throw new Error("offline");
      const data = await res.json();
      el.statusDot.className = "status-dot online";
      el.statusText.textContent = data.ffmpeg ? "متصل · MP4 / MP3 جاهز" : "متصل · الوضع السريع";
    } catch {
      el.statusDot.className = "status-dot offline";
      el.statusText.textContent = "الخادم غير متصل";
    }
  }

  // --- Input & Platform Chip ---
  function updateInputUI() {
    const val = el.urlInput.value.trim();
    el.clearBtn.hidden = val.length === 0;
    const plat = detectClientPlatform(val);
    if (plat) {
      el.detectedLabel.textContent = plat.label;
      el.detectedDot.style.backgroundColor = plat.color === "#111827" || plat.color === "#0f172a" ? "var(--accent)" : plat.color;
      el.detectedChip.hidden = false;
    } else {
      el.detectedChip.hidden = true;
    }
  }

  // --- Mode & Quality ---
  function setMode(mode) {
    state.mode = mode;
    const isVideo = mode === "video";
    el.modeVideo.classList.toggle("active", isVideo);
    el.modeVideo.setAttribute("aria-checked", String(isVideo));
    el.modeAudio.classList.toggle("active", !isVideo);
    el.modeAudio.setAttribute("aria-checked", String(!isVideo));
    el.qualityStrip.classList.toggle("is-disabled", !isVideo);
    el.qualityStrip.querySelectorAll(".q-chip").forEach((chip) => {
      chip.disabled = !isVideo;
      chip.setAttribute("aria-disabled", String(!isVideo));
    });
    el.submitLabel.textContent = isVideo ? "تحميل الفيديو" : "تحميل الصوت";

    if (state.currentInfo) {
      const preferred = pickDefaultFormat(state.currentInfo.formats || []);
      if (preferred) selectFormat(preferred);
    }
  }

  function setQuality(q) {
    state.quality = q;
    el.qualityStrip.querySelectorAll(".q-chip").forEach((chip) => {
      const active = chip.dataset.quality === q;
      chip.classList.toggle("active", active);
      chip.setAttribute("aria-checked", String(active));
    });

    if (state.currentInfo && state.mode === "video") {
      const preferred = pickDefaultFormat(state.currentInfo.formats || []);
      if (preferred) selectFormat(preferred);
    }
  }

  function pickDefaultFormat(formats) {
    if (!formats.length) return null;
    if (state.mode === "audio") {
      return formats.find((f) => f.mode === "audio") || formats[formats.length - 1];
    }
    const videoFormats = formats.filter((f) => f.mode === "video");
    if (!videoFormats.length) return formats[0];
    if (state.quality === "best") return videoFormats[0];
    const targetH = parseInt(state.quality, 10);
    return (
      videoFormats.find((f) => f.height === targetH) ||
      videoFormats.find((f) => f.height && f.height <= targetH) ||
      videoFormats[0]
    );
  }

  // --- History (localStorage, safe DOM rendering) ---
  function loadHistory() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.history);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.slice(0, 6) : [];
    } catch {
      return [];
    }
  }

  function saveHistoryItem(item) {
    const list = loadHistory().filter((h) => h.url !== item.url);
    list.unshift(item);
    try {
      localStorage.setItem(STORAGE_KEYS.history, JSON.stringify(list.slice(0, 6)));
    } catch {}
    renderHistory();
  }

  function renderHistory() {
    const list = loadHistory();
    el.historyList.textContent = "";
    if (!list.length) {
      el.historySection.hidden = true;
      return;
    }

    list.forEach((item) => {
      const row = document.createElement("div");
      row.className = "history-row";

      const info = document.createElement("div");
      info.className = "history-info";

      const title = document.createElement("span");
      title.className = "history-title";
      title.textContent = item.title || item.url;

      const meta = document.createElement("span");
      meta.className = "history-meta";
      meta.textContent = `${item.platformLabel || "فيديو"} · ${item.formatLabel || "MP4"}`;

      info.appendChild(title);
      info.appendChild(meta);

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "history-rebtn";
      btn.textContent = "تحميل مجدداً";
      btn.addEventListener("click", () => {
        el.urlInput.value = item.url;
        updateInputUI();
        fetchVideoInfo(item.url, false);
        window.scrollTo({ top: 0, behavior: "smooth" });
      });

      row.appendChild(info);
      row.appendChild(btn);
      el.historyList.appendChild(row);
    });

    el.historySection.hidden = false;
  }

  // --- Fetch Info ---
  function setFetchingUI(loading) {
    state.isFetching = loading;
    el.submitBtn.classList.toggle("is-loading", loading);
    el.submitBtn.disabled = loading;
    if (loading) {
      el.skeletonCard.hidden = false;
      el.resultCard.hidden = true;
    } else {
      el.skeletonCard.hidden = true;
    }
  }

  async function fetchVideoInfo(rawUrl, autoStartDownload = false) {
    const url = (rawUrl || "").trim();
    if (!url) {
      showAlert("يرجى لصق رابط الفيديو أولاً.");
      el.urlInput.focus();
      return;
    }
    if (!looksLikeUrl(url)) {
      showAlert("الرابط الذي أدخلته لا يبدو صحيحاً. تأكد من نسخ الرابط كاملاً.");
      return;
    }

    stopPolling();
    hideAlert();
    setFetchingUI(true);

    try {
      const res = await fetch("/api/info", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || "تعذّر تحليل الرابط. حاول مرة أخرى.");
      }

      state.currentInfo = data;
      renderResultCard(data);

      const preferred = pickDefaultFormat(data.formats || []);
      if (preferred) {
        selectFormat(preferred);
        if (autoStartDownload || state.instant) {
          startDownload();
        }
      }
    } catch (err) {
      state.currentInfo = null;
      el.resultCard.hidden = true;
      showAlert(err.message || "حدث خطأ غير متوقع أثناء الاتصال بالخادم.");
    } finally {
      setFetchingUI(false);
    }
  }

  function renderResultCard(info) {
    // Thumbnail with safe URL & fallback
    const thumbUrl = safeHttpUrl(info.thumbnail);
    el.resultThumbFallback.hidden = true;
    el.resultThumb.hidden = false;
    el.resultThumb.onerror = () => {
      el.resultThumb.hidden = true;
      el.resultThumbFallback.hidden = false;
    };
    if (thumbUrl) {
      el.resultThumb.src = thumbUrl;
    } else {
      el.resultThumb.hidden = true;
      el.resultThumbFallback.hidden = false;
    }

    const dur = formatDuration(info.duration);
    if (dur) {
      el.resultDuration.textContent = dur;
      el.resultDuration.hidden = false;
    } else {
      el.resultDuration.hidden = true;
    }

    el.resultPlatform.textContent = info.platform_label || "فيديو";
    el.resultTitle.textContent = info.title || "فيديو بدون عنوان";

    if (info.upload_date) {
      el.resultDate.textContent = info.upload_date;
      el.resultDate.hidden = false;
    } else {
      el.resultDate.hidden = true;
    }

    if (info.uploader) {
      el.resultUploader.textContent = info.uploader;
      el.resultUploader.hidden = false;
    } else {
      el.resultUploader.hidden = true;
    }

    const views = formatViews(info.view_count);
    if (views) {
      el.resultViews.textContent = views;
      el.resultViews.hidden = false;
    } else {
      el.resultViews.hidden = true;
    }

    // Build format cards safely
    el.formatsList.textContent = "";
    (info.formats || []).forEach((fmt) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "format-option";
      btn.dataset.formatId = fmt.id;
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-checked", "false");

      const top = document.createElement("div");
      top.className = "format-option-top";

      const label = document.createElement("span");
      label.className = "format-label";
      label.textContent = fmt.label;

      const ext = document.createElement("span");
      ext.className = "format-ext";
      ext.textContent = fmt.ext;

      top.appendChild(label);
      top.appendChild(ext);

      const size = document.createElement("span");
      size.className = "format-size";
      size.textContent = fmt.filesize ? `~ ${formatBytes(fmt.filesize)}` : (fmt.mode === "audio" ? "صوت نقي" : "جودة تلقائية");

      btn.appendChild(top);
      btn.appendChild(size);

      btn.addEventListener("click", () => {
        if (state.isDownloading) return;
        selectFormat(fmt);
      });

      el.formatsList.appendChild(btn);
    });

    el.progressPanel.hidden = true;
    el.doneBanner.hidden = true;
    el.startDownloadBtn.disabled = false;
    el.startDownloadBtn.classList.remove("is-loading");
    el.resultCard.hidden = false;
  }

  function selectFormat(fmt) {
    state.selectedFormat = fmt;
    el.formatsList.querySelectorAll(".format-option").forEach((btn) => {
      const active = btn.dataset.formatId === fmt.id;
      btn.classList.toggle("selected", active);
      btn.setAttribute("aria-checked", String(active));
    });
    const labelText = fmt.mode === "audio" ? `تحميل ${fmt.ext.toUpperCase()} الآن` : `تحميل ${fmt.label} الآن`;
    el.startDownloadLabel.textContent = labelText;
  }

  // --- Download Job & Progress Polling ---
  function stopPolling() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function resetDownloadUI() {
    state.isDownloading = false;
    state.activeJobId = null;
    el.startDownloadBtn.disabled = false;
    el.startDownloadBtn.classList.remove("is-loading");
    if (state.selectedFormat) {
      selectFormat(state.selectedFormat);
    }
  }

  async function startDownload() {
    if (!state.currentInfo || !state.selectedFormat || state.isDownloading) return;

    hideAlert();
    el.doneBanner.hidden = true;
    el.progressPanel.hidden = false;
    el.progressFill.style.width = "4%";
    el.progressPercent.textContent = "0%";
    el.progressStage.textContent = "جاري تجهيز الملف على الخادم...";
    el.progressStats.textContent = "";

    state.isDownloading = true;
    el.startDownloadBtn.disabled = true;
    el.startDownloadBtn.classList.add("is-loading");
    el.startDownloadLabel.textContent = "جاري التحميل...";

    try {
      const res = await fetch("/api/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: state.currentInfo.webpage_url || el.urlInput.value.trim(),
          mode: state.selectedFormat.mode,
          quality: state.selectedFormat.quality || "best",
          format_selector: state.selectedFormat.selector || null,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.job_id) {
        throw new Error(data.detail || "تعذّر بدء عملية التحميل.");
      }

      state.activeJobId = data.job_id;
      pollJobProgress(data.job_id);
    } catch (err) {
      el.progressPanel.hidden = true;
      resetDownloadUI();
      showAlert(err.message || "فشل بدء التحميل.");
    }
  }

  function pollJobProgress(jobId) {
    stopPolling();
    const tick = async () => {
      try {
        const res = await fetch(`/api/progress/${jobId}`);
        if (!res.ok) {
          throw new Error("انقطع الاتصال بمهمة التحميل.");
        }
        const job = await res.json();

        const pct = Math.min(100, Math.max(0, Number(job.percent) || 0));
        el.progressFill.style.width = `${pct}%`;
        el.progressPercent.textContent = `${Math.round(pct)}%`;

        if (job.status === "queued" || job.status === "starting") {
          el.progressStage.textContent = "جاري الاتصال بالمنصة...";
        } else if (job.status === "downloading") {
          el.progressStage.textContent = "جاري تنزيل الوسائط...";
          const parts = [];
          if (job.speed_bytes > 0) parts.push(`${formatBytes(job.speed_bytes)}/s`);
          if (job.total_bytes) parts.push(`${formatBytes(job.downloaded_bytes)} / ${formatBytes(job.total_bytes)}`);
          const eta = formatEta(job.eta_seconds);
          if (eta) parts.push(eta);
          el.progressStats.textContent = parts.join(" · ");
        } else if (job.status === "processing") {
          el.progressStage.textContent = state.selectedFormat?.mode === "audio" ? "جاري تحويل الصوت إلى MP3..." : "جاري دمج الصوت والصورة...";
          el.progressStats.textContent = "ثوانٍ قليلة وتكتمل المعالجة";
        } else if (job.status === "ready") {
          stopPolling();
          el.progressFill.style.width = "100%";
          el.progressPercent.textContent = "100%";
          el.progressPanel.hidden = true;

          // Trigger native browser download
          const link = document.createElement("a");
          link.href = `/api/file/${jobId}`;
          link.setAttribute("download", job.filename || "video");
          document.body.appendChild(link);
          link.click();
          link.remove();

          el.doneFilename.textContent = job.filename
            ? `${job.filename} (${formatBytes(job.filesize)})`
            : "تم إرسال الملف إلى المتصفح.";
          el.doneBanner.hidden = false;

          saveHistoryItem({
            url: state.currentInfo?.webpage_url || el.urlInput.value.trim(),
            title: state.currentInfo?.title || job.filename,
            platformLabel: state.currentInfo?.platform_label || "فيديو",
            formatLabel: state.selectedFormat?.label || "MP4",
          });

          resetDownloadUI();
        } else if (job.status === "cancelled") {
          stopPolling();
          el.progressPanel.hidden = true;
          resetDownloadUI();
          showAlert("تم إلغاء عملية التحميل.", "info");
        } else if (job.status === "error") {
          stopPolling();
          el.progressPanel.hidden = true;
          resetDownloadUI();
          showAlert(job.error || "تعذّر إكمال التحميل.");
        }
      } catch (err) {
        stopPolling();
        el.progressPanel.hidden = true;
        resetDownloadUI();
        showAlert(err.message || "فُقد الاتصال أثناء متابعة التحميل.");
      }
    };

    tick();
    state.pollTimer = setInterval(tick, 750);
  }

  async function cancelDownload() {
    if (!state.activeJobId) return;
    el.progressStage.textContent = "جاري الإلغاء...";
    try {
      await fetch(`/api/cancel/${state.activeJobId}`, { method: "POST" });
    } catch {}
  }

  // --- Event Listeners ---
  el.themeToggle.addEventListener("click", () => {
    const next = el.html.getAttribute("data-theme") === "dark" ? "light" : "dark";
    applyTheme(next);
  });

  el.urlInput.addEventListener("input", updateInputUI);

  el.urlInput.addEventListener("paste", () => {
    setTimeout(() => {
      updateInputUI();
      if (state.instant && looksLikeUrl(el.urlInput.value)) {
        fetchVideoInfo(el.urlInput.value, true);
      }
    }, 30);
  });

  el.clearBtn.addEventListener("click", () => {
    el.urlInput.value = "";
    updateInputUI();
    hideAlert();
    el.urlInput.focus();
  });

  el.pasteBtn.addEventListener("click", async () => {
    hideAlert();
    if (!navigator.clipboard || !navigator.clipboard.readText) {
      el.urlInput.focus();
      showAlert("المتصفح لا يدعم اللصق التلقائي هنا. اضغط Ctrl+V داخل الحقل.", "info");
      return;
    }
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) {
        showAlert("الحافظة فارغة حالياً.", "info");
        return;
      }
      el.urlInput.value = text;
      updateInputUI();
      if (looksLikeUrl(text)) {
        fetchVideoInfo(text, state.instant);
      } else {
        showAlert("النص الملصوق لا يبدو كرابط فيديو.", "info");
      }
    } catch {
      el.urlInput.focus();
      showAlert("يرجى السماح بالوصول إلى الحافظة أو استخدام Ctrl+V للصق الرابط.", "info");
    }
  });

  el.form.addEventListener("submit", (e) => {
    e.preventDefault();
    fetchVideoInfo(el.urlInput.value, false);
  });

  el.modeVideo.addEventListener("click", () => setMode("video"));
  el.modeAudio.addEventListener("click", () => setMode("audio"));

  el.qualityStrip.querySelectorAll(".q-chip").forEach((chip) => {
    chip.addEventListener("click", () => setQuality(chip.dataset.quality));
  });

  el.instantCheckbox.addEventListener("change", () => {
    state.instant = el.instantCheckbox.checked;
    try {
      localStorage.setItem(STORAGE_KEYS.instant, state.instant ? "1" : "0");
    } catch {}
  });

  el.alertClose.addEventListener("click", hideAlert);
  el.startDownloadBtn.addEventListener("click", startDownload);
  el.cancelBtn.addEventListener("click", cancelDownload);

  el.newLinkBtn.addEventListener("click", () => {
    stopPolling();
    resetDownloadUI();
    state.currentInfo = null;
    el.resultCard.hidden = true;
    el.urlInput.value = "";
    updateInputUI();
    hideAlert();
    el.urlInput.focus();
  });

  el.clearHistoryBtn.addEventListener("click", () => {
    try {
      localStorage.removeItem(STORAGE_KEYS.history);
    } catch {}
    renderHistory();
  });

  el.platformsGrid.querySelectorAll(".platform-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sample = btn.dataset.sample || "";
      el.urlInput.value = sample;
      updateInputUI();
      el.urlInput.focus();
      el.urlInput.setSelectionRange(sample.length, sample.length);
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });

  // --- Init ---
  initTheme();
  try {
    state.instant = localStorage.getItem(STORAGE_KEYS.instant) === "1";
    el.instantCheckbox.checked = state.instant;
  } catch {}
  updateInputUI();
  renderHistory();
  checkHealth();
})();
