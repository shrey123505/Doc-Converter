/* ==========================================================================
   DocConvert.ai — Operational Document Infrastructure & 3D Studio
   Interactive 3D Engine, Converters, Organizer, Live PDF Editor & Studio Tools
   ========================================================================== */

(function () {
  "use strict";

  const API = {
    "image-to-pdf": "/api/convert/image-to-pdf",
    "pdf-to-images": "/api/convert/pdf-to-images",
    "pdf-to-ppt": "/api/convert/pdf-to-ppt",
    "ppt-to-pdf": "/api/convert/ppt-to-pdf",
    "word-to-pdf": "/api/convert/word-to-pdf",
    "image-to-ppt": "/api/convert/image-to-ppt",
    "pdf-to-docx": "/api/convert/pdf-to-docx",
    "merge-pdf": "/api/convert/merge-pdf",
    "split-pdf": "/api/convert/split-pdf",
    "compress-pdf": "/api/convert/compress-pdf",
    "pdf-ocr": "/api/convert/pdf-ocr",
    "image-ocr": "/api/convert/image-ocr",
    "watermark-pdf": "/api/tools/watermark-pdf",
    "smart-redact": "/api/tools/smart-redact",
    "protect-pdf": "/api/tools/protect-pdf",
  };

  const DOWNLOAD_NAMES = {
    "image-to-pdf": "converted.pdf",
    "pdf-to-images": "pages.zip",
    "pdf-to-ppt": "converted.pptx",
    "ppt-to-pdf": "converted.pdf",
    "word-to-pdf": "converted.pdf",
    "image-to-ppt": "converted.pptx",
    "pdf-to-docx": "converted.docx",
    "merge-pdf": "merged.pdf",
    "split-pdf": "split_pages.zip",
    "compress-pdf": "compressed.pdf",
    "pdf-ocr": "searchable.pdf",
    "image-ocr": "ocr_text.txt",
    "watermark-pdf": "watermarked.pdf",
    "smart-redact": "redacted.pdf",
    "protect-pdf": "protected.pdf",
  };

  const MULTI_FILE_TOOLS = new Set(["image-to-pdf", "image-to-ppt", "merge-pdf"]);
  const IMAGE_QUEUE_TOOLS = new Set(["image-to-pdf", "image-to-ppt"]);
  const MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB Limit

  // Shared editor loader reference for Global Drag & Drop context awareness
  let editorLoaderRef = null;

  // Utility: HTML Escaping
  function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[char]);
  }

  // Utility: Format File Sizes
  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB"];
    const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    const value = bytes / (1024 ** index);
    return `${value.toFixed(value >= 10 || index === 0 ? 0 : 1)} ${units[index]}`;
  }

  // Utility: User Friendly Errors
  function friendlyError(message, fallback = "Something went wrong. Please try again.") {
    if (!message) return fallback;
    const normalized = String(message).trim();
    const lower = normalized.toLowerCase();

    if (lower.includes("invalid pdf")) return "Invalid PDF file. Please upload a valid PDF.";
    if (lower.includes("no file")) return "Please choose a file before continuing.";
    if (lower.includes("at least 2")) return "Please add at least two PDF files for this tool.";
    if (lower.includes("session expired")) return "This editing session expired. Please upload the PDF again.";
    if (lower.includes("incorrect password")) return "Incorrect password for this PDF.";
    return normalized;
  }

  // Utility: Status UI helper
  function setStatus(el, type, msg, progress = null) {
    if (!el) return;
    el.className = `status ${type || ""}`.trim();
    const text = type === "loading"
      ? `<span class="spinner" aria-hidden="true"></span>${escapeHTML(msg)}`
      : escapeHTML(msg || "");
    const progressMarkup = Number.isFinite(progress)
      ? `<div class="progress-track" aria-hidden="true"><div class="progress-bar" style="width:${Math.max(0, Math.min(100, progress))}%"></div></div>`
      : "";
    el.innerHTML = `${text}${progressMarkup}`;
  }

  function setStatusHTML(el, type, html) {
    if (!el) return;
    el.className = `status ${type || ""}`.trim();
    el.innerHTML = html;
  }

  // Utility: Trigger Browser Download
  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2500);
  }

  async function downloadBlob(res, filename) {
    const blob = await res.blob();
    triggerDownload(blob, filename);
    return blob;
  }

  // Asynchronous Upload with Percentage Progress + Response Headers
  function requestBlobWithProgress(url, formData, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", url);
      xhr.responseType = "blob";

      xhr.upload.addEventListener("progress", (event) => {
        if (event.lengthComputable) {
          onProgress?.(Math.round((event.loaded / event.total) * 100));
        }
      });

      xhr.addEventListener("load", async () => {
        const contentType = xhr.getResponseHeader("Content-Type") || "";
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve({
            blob: xhr.response,
            headers: {
              originalSize: Number(xhr.getResponseHeader("X-Original-Size") || 0),
              compressedSize: Number(xhr.getResponseHeader("X-Compressed-Size") || 0),
              redactionsCount: Number(xhr.getResponseHeader("X-Redactions-Count") || 0),
              pagesRedacted: Number(xhr.getResponseHeader("X-Pages-Redacted") || 0),
              contentType,
            },
          });
          return;
        }

        if (contentType.includes("application/json")) {
          try {
            const text = await xhr.response.text();
            reject(new Error(JSON.parse(text).error || "Conversion failed"));
          } catch {
            reject(new Error("Conversion failed"));
          }
        } else {
          reject(new Error("Conversion failed"));
        }
      });

      xhr.addEventListener("error", () => reject(new Error("Network connection error. Please try again.")));
      xhr.send(formData);
    });
  }

  // Bounding box scale mapper for PDF preview
  function pdfToDisplayRect(bbox, pageW, pageH, imgW, imgH) {
    const sx = imgW / pageW;
    const sy = imgH / pageH;
    return {
      left: bbox[0] * sx,
      top: bbox[1] * sy,
      width: (bbox[2] - bbox[0]) * sx,
      height: (bbox[3] - bbox[1]) * sy,
    };
  }

  function getAcceptedExtensions(input) {
    return (input.getAttribute("accept") || "")
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item.startsWith("."));
  }

  function acceptsFile(file, input) {
    const accept = input.getAttribute("accept") || "";
    if (!accept || accept === "*") return true;
    if (accept.includes("image/*") && file.type.startsWith("image/")) return true;
    const allowedExtensions = getAcceptedExtensions(input);
    if (!allowedExtensions.length) return true;
    const name = file.name.toLowerCase();
    return allowedExtensions.some((ext) => name.endsWith(ext));
  }

  function validateFiles(files, input) {
    if (!files.length) return "Please choose a file before continuing.";
    const unsupported = files.find((file) => !acceptsFile(file, input));
    if (unsupported) return `${unsupported.name} is not a supported file format for this engine.`;
    const tooLarge = files.find((file) => file.size > MAX_UPLOAD_BYTES);
    if (tooLarge) return `${tooLarge.name} exceeds the ${formatBytes(MAX_UPLOAD_BYTES)} maximum size.`;
    return "";
  }

  function bindDropZone(dropZone, input, onFiles, onInvalid) {
    const openPicker = () => input.click();
    dropZone.addEventListener("click", (event) => {
      if (event.target === input) return;
      openPicker();
    });
    dropZone.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openPicker();
      }
    });

    ["dragenter", "dragover"].forEach((eventName) => {
      dropZone.addEventListener(eventName, (event) => {
        event.preventDefault();
        dropZone.classList.add("dragover");
      });
    });

    ["dragleave", "drop"].forEach((eventName) => {
      dropZone.addEventListener(eventName, (event) => {
        event.preventDefault();
        if (eventName !== "drop") dropZone.classList.remove("dragover");
      });
    });

    dropZone.addEventListener("drop", (event) => {
      event.preventDefault();
      dropZone.classList.remove("dragover");
      const incoming = [...event.dataTransfer.files];
      const validation = validateFiles(incoming, input);
      if (validation) {
        onInvalid?.(validation);
        return;
      }
      onFiles(incoming, "drop");
    });

    input.addEventListener("change", () => {
      const selected = [...input.files];
      const validation = validateFiles(selected, input);
      if (validation && selected.length) {
        onInvalid?.(validation);
        input.value = "";
        return;
      }
      if (selected.length) onFiles(selected, "input");
    });
  }

  function closeRemoteSession(sessionId, useBeacon = false) {
    if (!sessionId) return;
    const payload = JSON.stringify({ session_id: sessionId });
    if (useBeacon && navigator.sendBeacon) {
      const blob = new Blob([payload], { type: "application/json" });
      navigator.sendBeacon("/api/editor/close", blob);
      return;
    }
    fetch("/api/editor/close", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  }

  /* ==========================================================================
     1. Entrance Motion Fallback & Lifecycle
     ========================================================================== */
  function initializeEntranceAnimations() {
    const appears = document.querySelectorAll(".appear");
    appears.forEach((el) => {
      el.addEventListener("animationend", () => {
        el.classList.add("is-in");
      }, { once: true });
    });

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        let hasActive = false;
        if (document.getAnimations) {
          const activeAnims = document.getAnimations();
          if (activeAnims && activeAnims.length > 0) {
            hasActive = true;
          }
        }
        if (!hasActive) {
          appears.forEach((el) => el.classList.add("is-in"));
        }
      });
    });
  }

  /* ==========================================================================
     2. Calm 3D Card Tilt & Interactive Spotlight Sheen
     ========================================================================== */
  function initialize3DCardTilt() {
    if (window.matchMedia && !window.matchMedia("(hover: hover)").matches) {
      return;
    }

    const cards = document.querySelectorAll(".tool-card");
    const maxTilt = 2; // subtle, rock-solid degrees

    cards.forEach((card) => {
      card.addEventListener("mousemove", (e) => {
        const rect = card.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;

        // Always keep cursor spotlight sheen
        card.style.setProperty("--mouse-x", `${x}px`);
        card.style.setProperty("--mouse-y", `${y}px`);

        // Flatten tilt when files are queued or hovering interactive controls
        const hasFiles = Boolean(card.querySelector(".drop-zone.has-files"));
        const overInteractive = Boolean(
          e.target.closest("input, button, label, select, textarea, .drop-zone, .file-list, .tool-options"),
        );
        if (hasFiles || overInteractive) {
          card.style.transform = "perspective(1000px) rotateX(0deg) rotateY(0deg)";
          return;
        }

        const centerX = rect.width / 2;
        const centerY = rect.height / 2;
        const rotX = -((y - centerY) / centerY) * maxTilt;
        const rotY = ((x - centerX) / centerX) * maxTilt;

        card.style.transform = `perspective(1000px) rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg)`;
      });

      card.addEventListener("mouseleave", () => {
        card.style.transform = "perspective(1000px) rotateX(0deg) rotateY(0deg)";
      });
    });
  }

  /* ==========================================================================
     3. Navigation & Mobile Drawer
     ========================================================================== */
  function initializeNavigation() {
    const menuToggle = document.getElementById("menu-toggle");
    const drawer = document.getElementById("mobile-drawer");
    const drawerClose = document.getElementById("drawer-close");
    const drawerBackdrop = document.getElementById("drawer-backdrop");
    let lastFocusedElement = null;

    const toggleMenu = (open, returnFocus = false) => {
      const isOpen = document.body.classList.contains("menu-open");
      const state = typeof open === "boolean" ? open : !isOpen;

      if (state && window.innerWidth > 900) return;

      if (state) {
        lastFocusedElement = document.activeElement;
        document.body.classList.add("menu-open");
        menuToggle?.setAttribute("aria-expanded", "true");
        menuToggle?.setAttribute("aria-label", "Close navigation menu");
        drawer?.setAttribute("aria-hidden", "false");
        window.requestAnimationFrame(() => {
          drawer?.querySelector("button, a[href]")?.focus({ preventScroll: true });
        });
      } else {
        document.body.classList.remove("menu-open");
        menuToggle?.setAttribute("aria-expanded", "false");
        menuToggle?.setAttribute("aria-label", "Open navigation menu");
        drawer?.setAttribute("aria-hidden", "true");
        if (returnFocus) {
          (lastFocusedElement || menuToggle)?.focus({ preventScroll: true });
        }
      }
    };

    menuToggle?.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleMenu();
    });

    drawerClose?.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleMenu(false, true);
    });

    drawerBackdrop?.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleMenu(false, true);
    });

    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && document.body.classList.contains("menu-open")) {
        toggleMenu(false, true);
        return;
      }

      if (e.key === "Tab" && document.body.classList.contains("menu-open") && drawer) {
        const items = [...drawer.querySelectorAll('a[href], button:not([disabled])')];
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];

        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    });

    window.addEventListener("resize", () => {
      if (window.innerWidth > 900 && document.body.classList.contains("menu-open")) {
        toggleMenu(false);
      }
    });

    const switchPanel = (target) => {
      if (!target) return;
      document.querySelectorAll(".nav-pill[data-panel]").forEach((pill) => {
        pill.classList.toggle("active", pill.dataset.panel === target);
      });
      document.querySelectorAll(".panel").forEach((panel) => {
        panel.classList.toggle("active", panel.id === `panel-${target}`);
      });
      toggleMenu(false);

      if (target === "editor") {
        document.getElementById("panel-editor")?.scrollIntoView({ behavior: "smooth", block: "start" });
      } else if (target === "convert") {
        document.getElementById("tools")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    };

    document.querySelectorAll("[data-panel]").forEach((el) => {
      el.addEventListener("click", (e) => {
        const panel = el.dataset.panel;
        if (panel) {
          e.preventDefault();
          switchPanel(panel);
        }
      });
    });

    // Clicking anywhere on the Live PDF Editor launcher card launches #panel-editor
    document.querySelectorAll(".tool-card[data-launcher]").forEach((card) => {
      card.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        switchPanel(card.dataset.launcher);
      });
    });

    drawer?.querySelectorAll('a[href]').forEach((link) => {
      link.addEventListener("click", () => {
        const href = link.getAttribute("href") || "";
        if (href.startsWith("#")) {
          const targetEl = document.querySelector(href);
          if (targetEl && targetEl.closest("#panel-convert")) {
            switchPanel("convert");
          }
        }
        toggleMenu(false);
      });
    });
  }

  /* ==========================================================================
     4. Tool Search & Category Filter
     ========================================================================== */
  function initializeToolFilters() {
    const search = document.getElementById("tool-search");
    const buttons = document.querySelectorAll(".category-btn");
    const cards = document.querySelectorAll(".tool-card");
    const wideTool = document.getElementById("delete-pages-tool");
    const empty = document.getElementById("empty-tools");
    let activeFilter = "all";

    const matchesFilter = (el) => {
      if (activeFilter === "all") return true;
      return (el.dataset.category || el.dataset.categorySection || "").split(" ").includes(activeFilter);
    };

    const apply = () => {
      const query = (search?.value || "").trim().toLowerCase();
      let visible = 0;

      cards.forEach((card) => {
        const haystack = `${card.textContent} ${card.dataset.keywords || ""}`.toLowerCase();
        const show = matchesFilter(card) && (!query || haystack.includes(query));
        card.style.display = show ? "flex" : "none";
        if (show) visible += 1;
      });

      if (wideTool) {
        const haystack = `${wideTool.textContent} ${wideTool.dataset.keywords || ""}`.toLowerCase();
        const show = matchesFilter(wideTool) && (!query || haystack.includes(query));
        wideTool.style.display = show ? "block" : "none";
        if (show) visible += 1;
      }

      if (empty) empty.hidden = visible !== 0;
    };

    buttons.forEach((button) => {
      button.addEventListener("click", () => {
        activeFilter = button.dataset.filter || "all";
        buttons.forEach((item) => item.classList.toggle("active", item === button));
        apply();
      });
    });

    search?.addEventListener("input", apply);
  }

  /* ==========================================================================
     5. Converters & Studio Tools Pipeline
     ========================================================================== */
  function initializeTools() {
    document.querySelectorAll(".tool-card").forEach((card) => {
      if (card.dataset.launcher) return; // Launcher cards navigate instead of uploading

      const tool = card.dataset.tool;
      const dropZone = card.querySelector(".drop-zone");
      const input = dropZone?.querySelector("input");
      const fileList = card.querySelector(".file-list");
      const convertBtn = card.querySelector(".convert-btn");
      const status = card.querySelector(".status");
      if (!dropZone || !input || !convertBtn) return;

      let files = [];
      let thumbURLs = [];
      let lastResult = null;
      let dragSrcIndex = null;

      const isMulti = MULTI_FILE_TOOLS.has(tool);
      const isImageQueue = IMAGE_QUEUE_TOOLS.has(tool);
      const requiredCount = () => (tool === "merge-pdf" ? 2 : 1);

      const revokeThumbs = () => {
        thumbURLs.forEach((url) => URL.revokeObjectURL(url));
        thumbURLs = [];
      };

      // Update Protect/Unlock button label dynamically
      if (tool === "protect-pdf") {
        card.querySelectorAll('input[name="protect-action"]').forEach((radio) => {
          radio.addEventListener("change", () => {
            convertBtn.textContent = radio.value === "unlock" ? "Unlock PDF" : "Protect PDF";
          });
        });
      }

      const resetTool = () => {
        revokeThumbs();
        files = [];
        lastResult = null;
        input.value = "";
        setStatus(status, "", "");
        updateUI();
      };

      const renderSuccess = (blob, filename, meta = {}) => {
        lastResult = { blob, filename };

        let extraInfoHTML = "";
        if (tool === "compress-pdf" && meta.originalSize > 0 && meta.compressedSize > 0) {
          const orig = meta.originalSize;
          const comp = meta.compressedSize;
          const pct = Math.round(((orig - comp) / orig) * 100);
          const summary = pct >= 1
            ? `${formatBytes(orig)} &rarr; ${formatBytes(comp)} (${pct}% saved)`
            : `${formatBytes(orig)} &rarr; ${formatBytes(comp)} (Already optimal — minimal further reduction)`;
          extraInfoHTML = `<div class="compress-stats-line">${summary}</div>`;
        } else if (tool === "smart-redact") {
          const count = meta.redactionsCount || 0;
          const pages = meta.pagesRedacted || 0;
          extraInfoHTML = `<div class="compress-stats-line">${count > 0
            ? `Permanently redacted ${count} match${count === 1 ? "" : "es"} across ${pages} page${pages === 1 ? "" : "s"}.`
            : "No matching PII or terms were detected in this PDF."}</div>`;
        }

        const ocrPreviewHTML = typeof meta.ocrText === "string"
          ? `
            <div class="ocr-preview-box">
              <pre class="ocr-preview-text">${escapeHTML(meta.ocrText.trim() || "(No text detected)")}</pre>
            </div>
          `
          : "";

        const copyBtnHTML = typeof meta.ocrText === "string"
          ? `<button type="button" class="btn-sm copy-ocr-text">Copy Text</button>`
          : "";

        setStatusHTML(status, "success", `
          <div style="font-weight: 500; margin-bottom: 6px;">Done! Your download has started.</div>
          ${extraInfoHTML}
          ${ocrPreviewHTML}
          <div class="ocr-preview-actions">
            ${copyBtnHTML}
            <button type="button" class="btn-sm download-again">Download Again</button>
            <button type="button" class="btn-sm convert-another">Convert Another</button>
          </div>
        `);

        status.querySelector(".copy-ocr-text")?.addEventListener("click", async (e) => {
          const btn = e.currentTarget;
          try {
            await navigator.clipboard.writeText(meta.ocrText || "");
            btn.textContent = "Copied!";
            window.setTimeout(() => { btn.textContent = "Copy Text"; }, 1800);
          } catch {
            btn.textContent = "Copy failed";
          }
        });

        status.querySelector(".download-again")?.addEventListener("click", () => {
          if (lastResult) triggerDownload(lastResult.blob, lastResult.filename);
        });
        status.querySelector(".convert-another")?.addEventListener("click", resetTool);
      };

      const moveFile = (fromIndex, toIndex) => {
        if (toIndex < 0 || toIndex >= files.length || fromIndex === toIndex) return;
        const [moved] = files.splice(fromIndex, 1);
        files.splice(toIndex, 0, moved);
        updateUI();
      };

      const updateUI = () => {
        revokeThumbs();
        dropZone.classList.toggle("has-files", files.length > 0);
        if (files.length > 0) {
          card.style.transform = "perspective(1000px) rotateX(0deg) rotateY(0deg)";
        }

        fileList.innerHTML = files.map((file, index) => {
          let thumbHTML = "";
          if (isImageQueue && file.type.startsWith("image/")) {
            const url = URL.createObjectURL(file);
            thumbURLs.push(url);
            thumbHTML = `<img class="file-thumb" src="${url}" alt="" />`;
          }
          const reorderHTML = isMulti && files.length > 1
            ? `
              <button type="button" data-i="${index}" class="file-move-btn file-move-up" aria-label="Move ${escapeHTML(file.name)} up" ${index === 0 ? "disabled" : ""}>&#8593;</button>
              <button type="button" data-i="${index}" class="file-move-btn file-move-down" aria-label="Move ${escapeHTML(file.name)} down" ${index === files.length - 1 ? "disabled" : ""}>&#8595;</button>
            `
            : "";

          return `
            <li class="file-item" ${isMulti ? 'draggable="true"' : ""} data-index="${index}">
              <div class="file-item-meta">
                ${thumbHTML}
                <span class="file-name" title="${escapeHTML(file.name)}">
                  ${escapeHTML(file.name)}
                  <small style="display:block; color: var(--muted);">${formatBytes(file.size)}</small>
                </span>
              </div>
              <div class="file-actions">
                ${reorderHTML}
                <button type="button" data-i="${index}" class="file-remove" aria-label="Remove ${escapeHTML(file.name)}">&#x2715;</button>
              </div>
            </li>
          `;
        }).join("");

        fileList.querySelectorAll(".file-remove").forEach((button) => {
          button.addEventListener("click", (event) => {
            event.stopPropagation();
            files.splice(Number(button.dataset.i), 1);
            if (!files.length) input.value = "";
            updateUI();
          });
        });

        fileList.querySelectorAll(".file-move-up").forEach((button) => {
          button.addEventListener("click", (event) => {
            event.stopPropagation();
            const idx = Number(button.dataset.i);
            moveFile(idx, idx - 1);
          });
        });

        fileList.querySelectorAll(".file-move-down").forEach((button) => {
          button.addEventListener("click", (event) => {
            event.stopPropagation();
            const idx = Number(button.dataset.i);
            moveFile(idx, idx + 1);
          });
        });

        if (isMulti) {
          fileList.querySelectorAll(".file-item").forEach((item) => {
            item.addEventListener("dragstart", (event) => {
              dragSrcIndex = Number(item.dataset.index);
              item.classList.add("dragging");
              event.dataTransfer.effectAllowed = "move";
            });
            item.addEventListener("dragend", () => {
              item.classList.remove("dragging");
              fileList.querySelectorAll(".file-item").forEach((el) => el.classList.remove("drag-over"));
              dragSrcIndex = null;
            });
            item.addEventListener("dragover", (event) => {
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              item.classList.add("drag-over");
            });
            item.addEventListener("dragleave", () => {
              item.classList.remove("drag-over");
            });
            item.addEventListener("drop", (event) => {
              event.preventDefault();
              event.stopPropagation();
              item.classList.remove("drag-over");
              const targetIndex = Number(item.dataset.index);
              if (dragSrcIndex !== null && dragSrcIndex !== targetIndex) {
                moveFile(dragSrcIndex, targetIndex);
              }
            });
          });
        }

        convertBtn.disabled = files.length < requiredCount();
      };

      bindDropZone(
        dropZone,
        input,
        (incomingFiles, source) => {
          if (dropZone.dataset.multiple === "true") {
            files = source === "drop" ? [...files, ...incomingFiles] : incomingFiles;
          } else {
            files = incomingFiles.slice(0, 1);
          }
          lastResult = null;
          setStatus(status, "", "");
          updateUI();
        },
        (message) => setStatus(status, "error", message),
      );

      convertBtn.addEventListener("click", async () => {
        if (files.length < requiredCount()) {
          setStatus(status, "error", tool === "merge-pdf"
            ? "Please add at least two PDF files to merge."
            : "Please select a file to convert.");
          return;
        }

        const validation = validateFiles(files, input);
        if (validation) {
          setStatus(status, "error", validation);
          return;
        }

        const formData = new FormData();
        files.forEach((file) => formData.append(isMulti ? "files" : "file", file));

        let downloadName = DOWNLOAD_NAMES[tool];
        let expectOcrText = tool === "image-ocr";

        if (tool === "pdf-ocr") {
          const mode = card.querySelector('input[name="pdf-ocr-mode"]:checked')?.value || "pdf";
          formData.append("mode", mode);
          downloadName = mode === "text" ? "ocr_text.txt" : "searchable.pdf";
          expectOcrText = mode === "text";
        } else if (tool === "compress-pdf") {
          const preset = card.querySelector(".compress-preset")?.value || "balanced";
          formData.append("preset", preset);
        } else if (tool === "split-pdf") {
          const rangeVal = (card.querySelector(".split-range-input")?.value || "").trim();
          const outMode = card.querySelector('input[name="split-output-mode"]:checked')?.value || "pdf";
          if (rangeVal) {
            formData.append("page_range", rangeVal);
            formData.append("output_mode", outMode);
            downloadName = outMode === "zip" ? "split_pages.zip" : "extracted_pages.pdf";
          } else {
            downloadName = "split_pages.zip";
          }
        } else if (tool === "watermark-pdf") {
          const wmText = (card.querySelector(".wm-text")?.value || "").trim();
          if (!wmText) {
            setStatus(status, "error", "Please enter watermark text.");
            return;
          }
          formData.append("text", wmText);
          formData.append("opacity", card.querySelector(".wm-opacity")?.value || "0.25");
          formData.append("angle", card.querySelector(".wm-angle")?.value || "45");
          formData.append("font_size", card.querySelector(".wm-size")?.value || "48");
          formData.append("color", card.querySelector(".wm-color")?.value || "#888888");
        } else if (tool === "smart-redact") {
          const emails = card.querySelector(".redact-emails")?.checked ?? true;
          const phones = card.querySelector(".redact-phones")?.checked ?? true;
          const cards = card.querySelector(".redact-cards")?.checked ?? true;
          const terms = (card.querySelector(".redact-terms")?.value || "").trim();
          if (!emails && !phones && !cards && !terms) {
            setStatus(status, "error", "Select at least one PII detector or enter custom terms.");
            return;
          }
          formData.append("redact_emails", emails ? "true" : "false");
          formData.append("redact_phones", phones ? "true" : "false");
          formData.append("redact_cards", cards ? "true" : "false");
          formData.append("custom_terms", terms);
        } else if (tool === "protect-pdf") {
          const action = card.querySelector('input[name="protect-action"]:checked')?.value || "protect";
          const password = card.querySelector(".protect-password")?.value || "";
          if (!password) {
            setStatus(status, "error", "Please enter a password.");
            return;
          }
          formData.append("action", action);
          formData.append("password", password);
          downloadName = action === "unlock" ? "unlocked.pdf" : "protected.pdf";
        }

        setStatus(status, "loading", "Uploading file...", 0);
        convertBtn.disabled = true;

        try {
          const { blob, headers } = await requestBlobWithProgress(API[tool], formData, (progress) => {
            setStatus(status, "loading", progress < 100 ? `Uploading (${progress}%)...` : "Processing document...", progress);
          });

          const meta = { ...headers };
          if (expectOcrText) {
            meta.ocrText = await blob.text();
          }

          triggerDownload(blob, downloadName);
          renderSuccess(blob, downloadName, meta);
        } catch (err) {
          setStatus(status, "error", friendlyError(err.message, "Engine processing failed. Please check your document."));
        } finally {
          convertBtn.disabled = files.length < requiredCount();
        }
      });
    });
  }

  /* ==========================================================================
     6. Full Page Organizer & Delete PDF Pages Studio
     ========================================================================== */
  function initializeDeletePages() {
    let deleteSession = null;
    let pageOrder = []; // Ordered list of original 1-based page numbers
    let pageRotations = {}; // Map of original page number -> degrees (0, 90, 180, 270)
    let deleteSelected = new Set(); // Selected original 1-based page numbers
    let dragSrcPage = null;

    const deleteDrop = document.getElementById("delete-drop");
    const deleteInput = document.getElementById("delete-input");
    const deleteUpload = document.getElementById("delete-upload");
    const deleteWorkspace = document.getElementById("delete-workspace");
    const deleteGrid = document.getElementById("delete-thumb-grid");
    const deleteUploadStatus = document.getElementById("delete-upload-status");
    const deleteStatus = document.getElementById("delete-status");
    const deleteRunBtn = document.getElementById("delete-run-btn");
    const extractBtn = document.getElementById("organize-extract-btn");
    const saveOrgBtn = document.getElementById("organize-save-btn");
    const deleteCountLabel = document.getElementById("delete-count-label");

    function updateDeleteUI() {
      deleteCountLabel.textContent = `${deleteSelected.size} page${deleteSelected.size !== 1 ? "s" : ""} selected`;
      deleteRunBtn.disabled = deleteSelected.size === 0 || deleteSelected.size >= pageOrder.length;
      if (extractBtn) extractBtn.disabled = deleteSelected.size === 0;

      deleteGrid.querySelectorAll(".page-thumb").forEach((el) => {
        const page = Number(el.dataset.page);
        el.classList.toggle("selected", deleteSelected.has(page));
      });
    }

    function renderOrganizerGrid(cacheBust) {
      deleteGrid.innerHTML = "";
      pageOrder.forEach((origPage, idx) => {
        const rot = pageRotations[origPage] || 0;
        const div = document.createElement("div");
        div.className = "page-thumb is-loading";
        div.dataset.page = String(origPage);
        div.draggable = true;
        div.tabIndex = 0;
        div.setAttribute("role", "button");
        div.setAttribute("aria-label", `Select page ${origPage}`);

        const rotBadge = rot ? `<span class="thumb-rot-badge">${rot}&deg;</span>` : "";

        div.innerHTML = `
          <div class="thumb-img-wrap">
            <img src="/api/preview/${deleteSession}/${origPage}?t=${cacheBust}" alt="Page ${origPage}" loading="lazy" style="transform: rotate(${rot}deg);">
            <span class="thumb-label">Page ${origPage}</span>
            ${rotBadge}
          </div>
          <div class="thumb-controls">
            <button type="button" class="thumb-btn thumb-left" aria-label="Move page ${origPage} left" ${idx === 0 ? "disabled" : ""}>&larr;</button>
            <button type="button" class="thumb-btn thumb-rotate" aria-label="Rotate page ${origPage} 90 degrees">&#x21bb;</button>
            <button type="button" class="thumb-btn thumb-right" aria-label="Move page ${origPage} right" ${idx === pageOrder.length - 1 ? "disabled" : ""}>&rarr;</button>
          </div>
        `;

        const img = div.querySelector("img");
        const markLoaded = () => {
          div.classList.remove("is-loading");
          div.classList.add("is-loaded");
        };
        if (img.complete && img.naturalWidth > 0) {
          markLoaded();
        } else {
          img.addEventListener("load", markLoaded, { once: true });
          img.addEventListener("error", markLoaded, { once: true });
        }

        const toggle = () => {
          if (deleteSelected.has(origPage)) deleteSelected.delete(origPage);
          else deleteSelected.add(origPage);
          updateDeleteUI();
        };

        div.querySelector(".thumb-img-wrap")?.addEventListener("click", toggle);
        div.addEventListener("keydown", (event) => {
          if (event.target !== div) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            toggle();
          }
        });

        div.querySelector(".thumb-rotate")?.addEventListener("click", (event) => {
          event.stopPropagation();
          pageRotations[origPage] = ((pageRotations[origPage] || 0) + 90) % 360;
          renderOrganizerGrid(cacheBust);
        });

        div.querySelector(".thumb-left")?.addEventListener("click", (event) => {
          event.stopPropagation();
          if (idx > 0) {
            [pageOrder[idx - 1], pageOrder[idx]] = [pageOrder[idx], pageOrder[idx - 1]];
            renderOrganizerGrid(cacheBust);
          }
        });

        div.querySelector(".thumb-right")?.addEventListener("click", (event) => {
          event.stopPropagation();
          if (idx < pageOrder.length - 1) {
            [pageOrder[idx + 1], pageOrder[idx]] = [pageOrder[idx], pageOrder[idx + 1]];
            renderOrganizerGrid(cacheBust);
          }
        });

        // Drag-and-drop reorder
        div.addEventListener("dragstart", (event) => {
          dragSrcPage = origPage;
          event.dataTransfer.effectAllowed = "move";
        });
        div.addEventListener("dragover", (event) => {
          event.preventDefault();
          div.classList.add("drag-over");
        });
        div.addEventListener("dragleave", () => {
          div.classList.remove("drag-over");
        });
        div.addEventListener("drop", (event) => {
          event.preventDefault();
          event.stopPropagation();
          div.classList.remove("drag-over");
          if (dragSrcPage === null || dragSrcPage === origPage) return;
          const fromIdx = pageOrder.indexOf(dragSrcPage);
          const toIdx = pageOrder.indexOf(origPage);
          if (fromIdx !== -1 && toIdx !== -1) {
            const [moved] = pageOrder.splice(fromIdx, 1);
            pageOrder.splice(toIdx, 0, moved);
            renderOrganizerGrid(cacheBust);
          }
          dragSrcPage = null;
        });

        deleteGrid.appendChild(div);
      });

      updateDeleteUI();
    }

    async function loadDeletePages(file) {
      if (deleteSession) {
        closeRemoteSession(deleteSession);
        deleteSession = null;
      }

      setStatus(deleteUploadStatus, "loading", "Analyzing and rendering page thumbnails...");
      setStatus(deleteStatus, "", "");

      const fd = new FormData();
      fd.append("file", file);

      try {
        const res = await fetch("/api/tools/delete-pages/load", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);

        deleteSession = data.session_id;
        pageOrder = Array.from({ length: data.page_count }, (_, i) => i + 1);
        pageRotations = {};
        deleteSelected = new Set();
        deleteUpload.style.display = "none";
        deleteWorkspace.style.display = "block";
        setStatus(deleteUploadStatus, "", "");

        renderOrganizerGrid(Date.now());
      } catch (err) {
        setStatus(deleteUploadStatus, "error", friendlyError(err.message, "Unable to load this PDF."));
      }
    }

    async function runOrganizeRequest(targetOrder, filename, successMsg) {
      if (!targetOrder.length) {
        setStatus(deleteStatus, "error", "Keep at least one page in the document.");
        return;
      }
      setStatus(deleteStatus, "loading", "Building organized PDF...");
      deleteRunBtn.disabled = true;
      if (extractBtn) extractBtn.disabled = true;
      if (saveOrgBtn) saveOrgBtn.disabled = true;

      try {
        const res = await fetch("/api/tools/organize-pdf", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            session_id: deleteSession,
            page_order: targetOrder,
            rotations: pageRotations,
            filename,
          }),
        });

        if (!res.ok) {
          const err = await res.json().catch(() => ({ error: "Organize failed" }));
          throw new Error(err.error);
        }

        await downloadBlob(res, filename);
        setStatusHTML(deleteStatus, "success", `
          <div style="font-weight:500; margin-bottom: 6px;">${escapeHTML(successMsg)}</div>
          <button type="button" class="btn-sm" id="delete-another">Upload Another PDF</button>
        `);
        document.getElementById("delete-another")?.addEventListener("click", () => {
          document.getElementById("delete-reset-btn")?.click();
        });
      } catch (err) {
        setStatus(deleteStatus, "error", friendlyError(err.message, "Could not organize this PDF."));
      } finally {
        if (saveOrgBtn) saveOrgBtn.disabled = false;
        updateDeleteUI();
      }
    }

    bindDropZone(
      deleteDrop,
      deleteInput,
      (files) => {
        if (files[0]) loadDeletePages(files[0]);
      },
      (message) => setStatus(deleteUploadStatus, "error", message),
    );

    document.getElementById("delete-select-all")?.addEventListener("click", () => {
      pageOrder.forEach((p) => deleteSelected.add(p));
      updateDeleteUI();
    });

    document.getElementById("delete-clear-all")?.addEventListener("click", () => {
      deleteSelected.clear();
      updateDeleteUI();
    });

    deleteRunBtn?.addEventListener("click", async () => {
      if (!deleteSelected.size) {
        setStatus(deleteStatus, "error", "Select at least one page to delete.");
        return;
      }
      const remaining = pageOrder.filter((p) => !deleteSelected.has(p));
      if (!remaining.length) {
        setStatus(deleteStatus, "error", "Cannot delete all pages. Keep at least one page.");
        return;
      }

      const hasRotations = Object.values(pageRotations).some((deg) => deg && deg % 360 !== 0);
      const isReordered = pageOrder.some((p, i) => p !== i + 1);

      if (hasRotations || isReordered) {
        await runOrganizeRequest(remaining, "cleaned.pdf", "Selected pages removed with your order & rotations applied.");
        return;
      }

      setStatus(deleteStatus, "loading", "Constructing cleaned PDF...");
      deleteRunBtn.disabled = true;

      try {
        const res = await fetch("/api/tools/delete-pages", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ session_id: deleteSession, delete_pages: [...deleteSelected] }),
        });

        if (!res.ok) {
          const err = await res.json().catch(() => ({ error: "Delete failed" }));
          throw new Error(err.error);
        }

        await downloadBlob(res, "cleaned.pdf");
        deleteSession = null; // /api/tools/delete-pages cleans up session
        setStatusHTML(deleteStatus, "success", `
          <div style="font-weight:500; margin-bottom: 6px;">Pages removed. Your download has started.</div>
          <button type="button" class="btn-sm" id="delete-another">Upload Another PDF</button>
        `);
        document.getElementById("delete-another")?.addEventListener("click", () => {
          document.getElementById("delete-reset-btn")?.click();
        });
      } catch (err) {
        setStatus(deleteStatus, "error", friendlyError(err.message, "Could not delete pages from this PDF."));
      } finally {
        updateDeleteUI();
      }
    });

    extractBtn?.addEventListener("click", async () => {
      const selectedInOrder = pageOrder.filter((p) => deleteSelected.has(p));
      await runOrganizeRequest(selectedInOrder, "extracted_pages.pdf", "Selected pages extracted. Your download has started.");
    });

    saveOrgBtn?.addEventListener("click", async () => {
      await runOrganizeRequest([...pageOrder], "organized.pdf", "Reordered and rotated PDF saved. Your download has started.");
    });

    document.getElementById("delete-reset-btn")?.addEventListener("click", () => {
      if (deleteSession) {
        closeRemoteSession(deleteSession);
        deleteSession = null;
      }
      pageOrder = [];
      pageRotations = {};
      deleteSelected.clear();
      deleteUpload.style.display = "block";
      deleteWorkspace.style.display = "none";
      deleteInput.value = "";
      setStatus(deleteUploadStatus, "", "");
      setStatus(deleteStatus, "", "");
    });

    window.addEventListener("pagehide", () => {
      if (deleteSession) closeRemoteSession(deleteSession, true);
    });
  }

  /* ==========================================================================
     7. Live PDF Text Editor
     ========================================================================== */
  function initializeEditor() {
    let editorSession = null;
    let editorPages = [];
    let currentPage = 1;
    let pendingEdits = [];
    let pendingOverlays = [];
    let selectedSpan = null;
    let editorHasSessionChanges = false;
    let addTextMode = false;
    let draftOverlayPos = null; // { page, x, y }

    const editorDrop = document.getElementById("editor-drop");
    const editorInput = document.getElementById("editor-file-input");
    const editorUploadArea = document.getElementById("editor-upload-area");
    const editorWorkspace = document.getElementById("editor-workspace");
    const pageViewport = document.getElementById("page-viewport");
    const pagePreview = document.getElementById("page-preview");
    const textLayer = document.getElementById("text-layer");
    const overlayLayer = document.getElementById("overlay-layer");
    const pageIndicator = document.getElementById("page-indicator");
    const originalText = document.getElementById("original-text");
    const editText = document.getElementById("edit-text");
    const applyEditBtn = document.getElementById("apply-edit-btn");
    const editList = document.getElementById("edit-list");
    const editorStatus = document.getElementById("editor-status");
    const editorUploadStatus = document.getElementById("editor-upload-status");
    const replaceFindText = document.getElementById("replace-find-text");
    const replaceWithText = document.getElementById("replace-with-text");
    const replaceAllPages = document.getElementById("replace-all-pages");
    const replaceCaseSensitive = document.getElementById("replace-case-sensitive");
    const replaceWholeWord = document.getElementById("replace-whole-word");
    const replaceAllBtn = document.getElementById("replace-all-btn");
    const replaceAllStatus = document.getElementById("replace-all-status");

    // Add New Text Box controls
    const addTextModeBtn = document.getElementById("add-text-mode-btn");
    const editorModeStatus = document.getElementById("editor-mode-status");
    const addTextPanel = document.getElementById("add-text-panel");
    const overlayCoordsHint = document.getElementById("overlay-coords-hint");
    const overlayTextInput = document.getElementById("overlay-text");
    const overlaySizeInput = document.getElementById("overlay-size");
    const overlayColorInput = document.getElementById("overlay-color");
    const addOverlayBtn = document.getElementById("add-overlay-btn");
    const cancelOverlayBtn = document.getElementById("cancel-overlay-btn");

    function updateReplaceButtonLabel() {
      if (!replaceAllBtn) return;
      replaceAllBtn.textContent = replaceAllPages?.checked
        ? "Replace Everywhere"
        : `Replace on Page ${currentPage}`;
    }

    function setAddTextMode(enabled) {
      addTextMode = Boolean(enabled);
      draftOverlayPos = null;
      addTextModeBtn?.classList.toggle("active", addTextMode);
      addTextModeBtn?.setAttribute("aria-pressed", addTextMode ? "true" : "false");
      pageViewport?.classList.toggle("add-text-mode", addTextMode);
      if (addTextPanel) addTextPanel.style.display = addTextMode ? "flex" : "none";
      if (editorModeStatus) {
        editorModeStatus.textContent = addTextMode
          ? "Mode: Click anywhere on page to place a new text box"
          : "Mode: Click text spans to edit inline";
      }
      if (overlayCoordsHint) {
        overlayCoordsHint.textContent = "Click anywhere on the page preview to pick a position.";
      }
      if (addOverlayBtn) addOverlayBtn.disabled = true;
      renderOverlayMarkers();
    }

    function renderOverlayMarkers() {
      if (!overlayLayer) return;
      overlayLayer.innerHTML = "";
      const pageData = editorPages.find((p) => p.page === currentPage);
      const imgW = pagePreview.clientWidth;
      const imgH = pagePreview.clientHeight;
      if (!pageData || !imgW || !imgH) return;

      const sx = imgW / pageData.width;
      const sy = imgH / pageData.height;

      pendingOverlays
        .filter((ov) => ov.page === currentPage)
        .forEach((ov) => {
          const marker = document.createElement("div");
          marker.className = "overlay-marker";
          marker.style.left = `${ov.x * sx}px`;
          marker.style.top = `${ov.y * sy}px`;
          marker.style.color = ov.color || "#000000";
          marker.textContent = ov.text;
          overlayLayer.appendChild(marker);
        });

      if (addTextMode && draftOverlayPos && draftOverlayPos.page === currentPage) {
        const draft = document.createElement("div");
        draft.className = "overlay-marker draft";
        draft.style.left = `${draftOverlayPos.x * sx}px`;
        draft.style.top = `${draftOverlayPos.y * sy}px`;
        draft.textContent = overlayTextInput?.value.trim() || "New text here";
        overlayLayer.appendChild(draft);
      }
    }

    async function loadEditor(file) {
      if (editorSession) {
        closeRemoteSession(editorSession);
        editorSession = null;
      }

      setStatus(editorUploadStatus, "loading", "Analyzing text vectors and rendering viewport...");

      const fd = new FormData();
      fd.append("file", file);

      try {
        const res = await fetch("/api/editor/load", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);

        editorSession = data.session_id;
        editorPages = data.pages;
        currentPage = 1;
        pendingEdits = [];
        pendingOverlays = [];
        selectedSpan = null;
        editorHasSessionChanges = false;
        setAddTextMode(false);

        editorUploadArea.style.display = "none";
        editorWorkspace.style.display = "grid";
        setStatus(editorUploadStatus, "", "");
        setStatus(editorStatus, "", "");
        setStatus(replaceAllStatus, "", "");
        originalText.value = "";
        editText.value = "";
        replaceFindText.value = "";
        replaceWithText.value = "";
        replaceAllPages.checked = true;
        replaceCaseSensitive.checked = false;
        replaceWholeWord.checked = false;
        applyEditBtn.disabled = true;
        updateReplaceButtonLabel();
        renderEditList();
        await showEditorPage(1);
      } catch (err) {
        setStatus(editorUploadStatus, "error", friendlyError(err.message, "Unable to open this PDF in the live editor."));
      }
    }

    editorLoaderRef = loadEditor;

    function renderTextSpans() {
      textLayer.innerHTML = "";
      const pageData = editorPages.find((page) => page.page === currentPage);

      if (!pageData || !pageData.spans.length) {
        textLayer.innerHTML = '<p style="color: var(--muted); font-size: 13px; padding: 12px;">No selectable text detected on this page. Use "+ Add New Text Box" or run PDF OCR first.</p>';
        renderOverlayMarkers();
        return;
      }

      const imgW = pagePreview.clientWidth;
      const imgH = pagePreview.clientHeight;
      if (!imgW || !imgH) return;

      pageData.spans.forEach((span, idx) => {
        const rect = pdfToDisplayRect(span.bbox, pageData.width, pageData.height, imgW, imgH);
        const div = document.createElement("div");
        div.className = "text-span";
        div.tabIndex = 0;
        div.style.cssText = `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;`;
        div.title = span.text;
        div.dataset.idx = idx;
        div.setAttribute("aria-label", `Select text: ${span.text}`);
        div.addEventListener("click", () => selectSpan(span, idx, div));
        div.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            selectSpan(span, idx, div);
          }
        });
        textLayer.appendChild(div);
      });

      renderOverlayMarkers();
    }

    function selectSpan(span, idx, el) {
      if (addTextMode) setAddTextMode(false);
      textLayer.querySelectorAll(".text-span").forEach((item) => item.classList.remove("active"));
      el.classList.add("active");
      selectedSpan = { ...span, idx, page: currentPage };
      originalText.value = span.text;
      editText.value = span.text;
      replaceFindText.value = span.text;
      applyEditBtn.disabled = false;
      editText.focus();
    }

    async function showEditorPage(num) {
      currentPage = num;
      selectedSpan = null;
      draftOverlayPos = null;
      originalText.value = "";
      editText.value = "";
      applyEditBtn.disabled = true;
      if (addOverlayBtn) addOverlayBtn.disabled = true;
      updateReplaceButtonLabel();

      pagePreview.onload = () => renderTextSpans();
      pagePreview.src = `/api/preview/${editorSession}/${num}?t=${Date.now()}`;
      pageIndicator.textContent = `Page ${num} of ${editorPages.length}`;
      document.getElementById("prev-page").disabled = num <= 1;
      document.getElementById("next-page").disabled = num >= editorPages.length;
    }

    function renderEditList() {
      const editRows = pendingEdits.map((edit, index) => `
        <li class="edit-item">
          <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:230px;" title="${escapeHTML(edit.old_text)} &rarr; ${escapeHTML(edit.new_text)}">
            P${edit.page}: <strong>${escapeHTML(edit.old_text)}</strong> &rarr; "${escapeHTML(edit.new_text)}"
          </span>
          <button type="button" class="btn-sm remove-edit-btn" data-i="${index}" style="padding:2px 8px; font-size:11px;">Remove</button>
        </li>`).join("");

      const overlayRows = pendingOverlays.map((ov, index) => `
        <li class="edit-item">
          <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:230px;" title="Add text: ${escapeHTML(ov.text)}">
            P${ov.page} [+Text]: "${escapeHTML(ov.text)}"
          </span>
          <button type="button" class="btn-sm remove-overlay-btn" data-i="${index}" style="padding:2px 8px; font-size:11px;">Remove</button>
        </li>`).join("");

      editList.innerHTML = editRows + overlayRows;

      editList.querySelectorAll(".remove-edit-btn").forEach((button) => {
        button.addEventListener("click", () => {
          pendingEdits.splice(Number(button.dataset.i), 1);
          renderEditList();
        });
      });

      editList.querySelectorAll(".remove-overlay-btn").forEach((button) => {
        button.addEventListener("click", () => {
          pendingOverlays.splice(Number(button.dataset.i), 1);
          renderEditList();
          renderOverlayMarkers();
        });
      });
    }

    bindDropZone(
      editorDrop,
      editorInput,
      (files) => {
        if (files[0]) loadEditor(files[0]);
      },
      (message) => setStatus(editorUploadStatus, "error", message),
    );

    document.getElementById("prev-page")?.addEventListener("click", () => showEditorPage(currentPage - 1));
    document.getElementById("next-page")?.addEventListener("click", () => showEditorPage(currentPage + 1));

    replaceAllPages?.addEventListener("change", updateReplaceButtonLabel);

    addTextModeBtn?.addEventListener("click", () => {
      setAddTextMode(!addTextMode);
    });

    cancelOverlayBtn?.addEventListener("click", () => {
      setAddTextMode(false);
    });

    pageViewport?.addEventListener("click", (event) => {
      if (!addTextMode || !editorSession) return;
      const pageData = editorPages.find((p) => p.page === currentPage);
      if (!pageData) return;

      const rect = pagePreview.getBoundingClientRect();
      if (!rect.width || !rect.height) return;

      const relX = Math.max(0, Math.min(rect.width, event.clientX - rect.left));
      const relY = Math.max(0, Math.min(rect.height, event.clientY - rect.top));
      const pdfX = Number(((relX / rect.width) * pageData.width).toFixed(1));
      const pdfY = Number(((relY / rect.height) * pageData.height).toFixed(1));

      draftOverlayPos = { page: currentPage, x: pdfX, y: pdfY };
      if (overlayCoordsHint) {
        overlayCoordsHint.textContent = `Position selected on Page ${currentPage} (x: ${pdfX}, y: ${pdfY} pt)`;
      }
      if (addOverlayBtn) addOverlayBtn.disabled = false;
      renderOverlayMarkers();
      overlayTextInput?.focus();
    });

    overlayTextInput?.addEventListener("input", () => {
      if (draftOverlayPos) renderOverlayMarkers();
    });

    addOverlayBtn?.addEventListener("click", () => {
      if (!draftOverlayPos) {
        setStatus(editorStatus, "error", "Click on the page preview to pick a position first.");
        return;
      }
      const text = (overlayTextInput?.value || "").trim();
      if (!text) {
        setStatus(editorStatus, "error", "Enter text for the new text box.");
        overlayTextInput?.focus();
        return;
      }

      pendingOverlays.push({
        page: draftOverlayPos.page,
        x: draftOverlayPos.x,
        y: draftOverlayPos.y,
        text,
        size: Number(overlaySizeInput?.value || 14),
        color: overlayColorInput?.value || "#000000",
      });

      if (overlayTextInput) overlayTextInput.value = "";
      draftOverlayPos = null;
      if (addOverlayBtn) addOverlayBtn.disabled = true;
      if (overlayCoordsHint) {
        overlayCoordsHint.textContent = "Text box queued! Click again to place another or click Done.";
      }
      renderEditList();
      renderOverlayMarkers();
      setStatus(editorStatus, "success", "Text box queued. Download when finished.");
    });

    replaceAllBtn?.addEventListener("click", async () => {
      if (!editorSession) {
        setStatus(replaceAllStatus, "error", "Please load a PDF before executing Find & Replace.");
        return;
      }

      const findText = replaceFindText.value.trim();
      if (!findText) {
        setStatus(replaceAllStatus, "error", "Enter the target string to find.");
        replaceFindText.focus();
        return;
      }

      const scope = replaceAllPages?.checked ? "all_pages" : "current_page";
      setStatus(
        replaceAllStatus,
        "loading",
        scope === "all_pages"
          ? "Scanning and replacing across all document pages..."
          : `Scanning and replacing on page ${currentPage}...`,
      );
      replaceAllBtn.disabled = true;

      try {
        const res = await fetch("/api/editor/replace-all", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            session_id: editorSession,
            find_text: findText,
            replace_text: replaceWithText.value,
            case_sensitive: replaceCaseSensitive.checked,
            whole_word: replaceWholeWord.checked,
            scope,
            page_num: currentPage,
          }),
        });

        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Find & Replace failed");

        editorPages = data.pages || editorPages;
        currentPage = Math.min(currentPage, editorPages.length || 1);
        selectedSpan = null;
        originalText.value = "";
        editText.value = "";
        applyEditBtn.disabled = true;
        editorHasSessionChanges = editorHasSessionChanges || data.matches_replaced > 0;

        await showEditorPage(currentPage);

        const matchWord = data.matches_replaced === 1 ? "match" : "matches";
        const pageWord = data.pages_changed === 1 ? "page" : "pages";
        setStatus(
          replaceAllStatus,
          data.matches_replaced ? "success" : "error",
          data.matches_replaced
            ? `${data.matches_replaced} ${matchWord} replaced across ${data.pages_changed} ${pageWord}.`
            : "Target text was not found in the selected scope.",
        );
      } catch (err) {
        setStatus(replaceAllStatus, "error", friendlyError(err.message, "Could not replace text."));
      } finally {
        replaceAllBtn.disabled = false;
      }
    });

    applyEditBtn?.addEventListener("click", () => {
      if (!selectedSpan) return;

      const newText = editText.value;
      if (newText === selectedSpan.text) {
        setStatus(editorStatus, "error", "Please modify text before applying.");
        return;
      }

      pendingEdits.push({
        page: selectedSpan.page,
        bbox: selectedSpan.bbox,
        old_text: selectedSpan.text,
        new_text: newText,
        size: selectedSpan.size,
        flags: selectedSpan.flags,
        font: selectedSpan.font,
        color: selectedSpan.color,
      });

      const pageData = editorPages.find((page) => page.page === selectedSpan.page);
      if (pageData) pageData.spans[selectedSpan.idx].text = newText;

      renderEditList();
      setStatus(editorStatus, "success", "Edit queued. Download when finished.");
      selectedSpan = null;
      originalText.value = "";
      editText.value = "";
      applyEditBtn.disabled = true;
      textLayer.querySelectorAll(".text-span").forEach((span) => span.classList.remove("active"));
    });

    document.getElementById("save-pdf-btn")?.addEventListener("click", async () => {
      if (!pendingEdits.length && !pendingOverlays.length && !editorHasSessionChanges) {
        setStatus(editorStatus, "error", "No edits queued. Select text, add a text box, or use Find & Replace first.");
        return;
      }

      setStatus(editorStatus, "loading", "Synthesizing modified PDF document...");

      try {
        const edits = pendingEdits.map((edit) => ({
          page: edit.page,
          bbox: edit.bbox,
          new_text: edit.new_text,
          size: edit.size,
          flags: edit.flags,
          font: edit.font,
          color: edit.color,
        }));

        const res = await fetch("/api/editor/save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            session_id: editorSession,
            edits,
            overlays: pendingOverlays,
          }),
        });

        if (!res.ok) {
          const err = await res.json().catch(() => ({ error: "Save failed" }));
          throw new Error(err.error);
        }

        await downloadBlob(res, "edited.pdf");
        setStatus(editorStatus, "success", "PDF downloaded. Your session stays active for further edits.");
      } catch (err) {
        setStatus(editorStatus, "error", friendlyError(err.message, "Failed to compile edited PDF."));
      }
    });

    document.getElementById("new-pdf-btn")?.addEventListener("click", () => {
      if (editorSession) {
        closeRemoteSession(editorSession);
        editorSession = null;
      }
      editorPages = [];
      pendingEdits = [];
      pendingOverlays = [];
      selectedSpan = null;
      editorHasSessionChanges = false;
      setAddTextMode(false);
      editorUploadArea.style.display = "block";
      editorWorkspace.style.display = "none";
      editorInput.value = "";
      setStatus(editorStatus, "", "");
      setStatus(editorUploadStatus, "", "");
      setStatus(replaceAllStatus, "", "");
    });

    window.addEventListener("pagehide", () => {
      if (editorSession) closeRemoteSession(editorSession, true);
    });

    window.addEventListener("resize", () => {
      if (editorSession && pagePreview.complete) renderTextSpans();
    });
  }

  /* ==========================================================================
     8. Global Drag & Drop Anywhere Overlay (Editor Context-Aware)
     ========================================================================== */
  function initializeGlobalDragDrop() {
    const overlay = document.getElementById("global-drop-overlay");
    if (!overlay) return;

    let dragCounter = 0;

    const EXTENSION_MAP = {
      pdf: "pdf-to-docx",
      doc: "word-to-pdf",
      docx: "word-to-pdf",
      ppt: "ppt-to-pdf",
      pptx: "ppt-to-pdf",
      png: "image-to-pdf",
      jpg: "image-to-pdf",
      jpeg: "image-to-pdf",
      webp: "image-to-pdf",
      bmp: "image-to-pdf",
    };

    const showOverlay = () => overlay.classList.add("visible");
    const hideOverlay = () => overlay.classList.remove("visible");

    document.addEventListener("dragenter", (e) => {
      if (!e.dataTransfer || ![...e.dataTransfer.types].includes("Files")) return;
      e.preventDefault();
      dragCounter++;
      if (dragCounter === 1) showOverlay();
    });

    document.addEventListener("dragover", (e) => {
      if (!e.dataTransfer || ![...e.dataTransfer.types].includes("Files")) return;
      e.preventDefault();
    });

    document.addEventListener("dragleave", (e) => {
      if (!e.dataTransfer || ![...e.dataTransfer.types].includes("Files")) return;
      e.preventDefault();
      dragCounter--;
      if (dragCounter <= 0) {
        dragCounter = 0;
        hideOverlay();
      }
    });

    document.addEventListener("drop", (e) => {
      if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
      e.preventDefault();
      dragCounter = 0;
      hideOverlay();

      const files = [...e.dataTransfer.files];
      const file = files[0];
      const ext = (file.name.split(".").pop() || "").toLowerCase();

      // Context-aware: if user is viewing #panel-editor and drops a PDF, load directly into Editor
      const editorPanel = document.getElementById("panel-editor");
      if (ext === "pdf" && editorPanel && editorPanel.classList.contains("active") && typeof editorLoaderRef === "function") {
        editorLoaderRef(file);
        return;
      }

      const toolId = EXTENSION_MAP[ext];
      if (!toolId) return;

      const convertPanel = document.getElementById("panel-convert");
      if (convertPanel && !convertPanel.classList.contains("active")) {
        document.querySelectorAll(".nav-pill[data-panel]").forEach((pill) => {
          pill.classList.toggle("active", pill.dataset.panel === "convert");
        });
        document.querySelectorAll(".panel").forEach((panel) => {
          panel.classList.toggle("active", panel.id === "panel-convert");
        });
      }

      const card = document.querySelector(`.tool-card[data-tool="${toolId}"]`);
      if (!card) return;

      card.scrollIntoView({ behavior: "smooth", block: "center" });
      card.style.boxShadow = "0 0 0 2px #38bdf8, 0 0 32px rgba(56, 189, 248, 0.3)";
      setTimeout(() => { card.style.boxShadow = ""; }, 2000);

      const input = card.querySelector('input[type="file"]');
      if (input) {
        const dt = new DataTransfer();
        dt.items.add(file);
        input.files = dt.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });

    overlay.addEventListener("dragover", (e) => e.preventDefault());
    overlay.addEventListener("drop", (e) => e.preventDefault());
  }

  /* ==========================================================================
     9. Command Palette (⌘K / Ctrl+K)
     ========================================================================== */
  function initializeCommandPalette() {
    const palette = document.getElementById("command-palette");
    const badge = document.getElementById("cmd-k-badge");
    if (!palette) return;

    const input = palette.querySelector(".cmd-input");
    const results = palette.querySelector(".cmd-results");
    let activeIndex = -1;

    const COMMANDS = [
      { label: "PDF to Word (DOCX)", keywords: "pdf docx word convert office editable", action: () => scrollToTool("pdf-to-docx"), icon: "doc" },
      { label: "Word to PDF", keywords: "word doc docx pdf convert office", action: () => scrollToTool("word-to-pdf"), icon: "doc" },
      { label: "Compress PDF (Optimize)", keywords: "compress shrink optimize reduce size preset", action: () => scrollToTool("compress-pdf"), icon: "compress" },
      { label: "Merge Multiple PDFs", keywords: "merge combine join concatenate reorder pdf", action: () => scrollToTool("merge-pdf"), icon: "merge" },
      { label: "Split PDF Pages", keywords: "split extract range pages zip separate pdf", action: () => scrollToTool("split-pdf"), icon: "split" },
      { label: "PDF OCR (Searchable PDF / Text)", keywords: "ocr tesseract scan searchable pdf text extract", action: () => scrollToTool("pdf-ocr"), icon: "ocr" },
      { label: "Launch Live PDF Text Editor", keywords: "pdf editor text editor inline edit find replace text box", action: () => switchToPanel("editor"), icon: "edit" },
      { label: "Watermark PDF", keywords: "watermark stamp confidential draft text overlay pdf", action: () => scrollToTool("watermark-pdf"), icon: "doc" },
      { label: "Smart Redact PDF (PII Scrub)", keywords: "redact pii privacy email phone credit card sanitize black out", action: () => scrollToTool("smart-redact"), icon: "shield" },
      { label: "Protect / Unlock PDF (AES-256)", keywords: "protect encrypt lock unlock decrypt password security aes", action: () => scrollToTool("protect-pdf"), icon: "shield" },
      { label: "Organize, Rotate & Delete PDF Pages", keywords: "organize rotate reorder extract delete remove pages thumbnails", action: () => scrollToSection("delete-pages-tool"), icon: "trash" },
      { label: "View Security Architecture", keywords: "security privacy faq ephemeral storage wipe", action: () => scrollToSection("security-faq"), icon: "shield" },
      { label: "Image to PDF", keywords: "image jpg png webp photos scans pdf reorder", action: () => scrollToTool("image-to-pdf"), icon: "img" },
      { label: "PowerPoint to PDF", keywords: "powerpoint ppt pptx slides deck pdf", action: () => scrollToTool("ppt-to-pdf"), icon: "doc" },
      { label: "PDF to PowerPoint", keywords: "pdf powerpoint ppt pptx slides deck", action: () => scrollToTool("pdf-to-ppt"), icon: "doc" },
      { label: "PDF to Images (PNG)", keywords: "pdf images png export zip raster", action: () => scrollToTool("pdf-to-images"), icon: "img" },
      { label: "Image to PowerPoint", keywords: "image powerpoint pptx slideshow gallery reorder", action: () => scrollToTool("image-to-ppt"), icon: "img" },
      { label: "Image OCR (Extract Text)", keywords: "image ocr text scan photo copy", action: () => scrollToTool("image-ocr"), icon: "ocr" },
    ];

    function scrollToTool(toolId) {
      const convertPanel = document.getElementById("panel-convert");
      if (convertPanel && !convertPanel.classList.contains("active")) {
        document.querySelectorAll(".nav-pill[data-panel]").forEach((p) => p.classList.toggle("active", p.dataset.panel === "convert"));
        document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === "panel-convert"));
      }
      // Reset category filter to 'all' if the target card is currently hidden
      const card = document.querySelector(`.tool-card[data-tool="${toolId}"]`);
      if (card && card.style.display === "none") {
        document.querySelector('.category-btn[data-filter="all"]')?.click();
      }
      if (card) {
        card.scrollIntoView({ behavior: "smooth", block: "center" });
        card.style.boxShadow = "0 0 0 2px #38bdf8, 0 0 32px rgba(56, 189, 248, 0.3)";
        setTimeout(() => { card.style.boxShadow = ""; }, 2000);
      }
    }

    function switchToPanel(panel) {
      document.querySelectorAll(".nav-pill[data-panel]").forEach((p) => p.classList.toggle("active", p.dataset.panel === panel));
      document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === `panel-${panel}`));
      const el = document.getElementById(`panel-${panel}`);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    function scrollToSection(id) {
      const convertPanel = document.getElementById("panel-convert");
      if (convertPanel && !convertPanel.classList.contains("active")) {
        document.querySelectorAll(".nav-pill[data-panel]").forEach((p) => p.classList.toggle("active", p.dataset.panel === "convert"));
        document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === "panel-convert"));
      }
      const el = document.getElementById(id);
      if (el && el.style.display === "none") {
        document.querySelector('.category-btn[data-filter="all"]')?.click();
      }
      if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    }

    function getIconSVG(type) {
      const icons = {
        doc: '<svg viewBox="0 0 24 24"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/></svg>',
        compress: '<svg viewBox="0 0 24 24"><path d="M5 4h14v16H5z"/><path d="M9 8h6M9 12h6M9 16h6"/></svg>',
        merge: '<svg viewBox="0 0 24 24"><path d="M8 7h8M8 12h8M8 17h8"/><path d="M5 4h14v16H5z"/></svg>',
        split: '<svg viewBox="0 0 24 24"><path d="M5 4h14v16H5z"/><path d="M12 4v16"/></svg>',
        ocr: '<svg viewBox="0 0 24 24"><path d="M4 5h16v14H4z"/><path d="M8 9h8M8 13h5"/><circle cx="15" cy="15" r="3"/></svg>',
        edit: '<svg viewBox="0 0 24 24"><path d="M11 4H4v16h16v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>',
        trash: '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 11v6M14 11v6M8 7l1-3h6l1 3M7 7l1 14h8l1-14"/></svg>',
        shield: '<svg viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
        img: '<svg viewBox="0 0 24 24"><path d="M4 5h16v14H4z"/><path d="m4 16 4-4 3 3 2-2 7 6"/><circle cx="9" cy="9" r="1.5"/></svg>',
      };
      return icons[type] || icons.doc;
    }

    function render(query) {
      const q = query.toLowerCase();
      const filtered = COMMANDS.filter((cmd) => {
        if (!q) return true;
        return cmd.label.toLowerCase().includes(q) || (cmd.keywords || "").toLowerCase().includes(q);
      });
      activeIndex = filtered.length ? 0 : -1;

      if (!filtered.length) {
        results.innerHTML = '<div class="cmd-empty">No commands match your query.</div>';
        return;
      }

      results.innerHTML = filtered.map((cmd, i) => `
        <div class="cmd-item${i === 0 ? " active" : ""}" data-index="${i}" role="option" aria-selected="${i === 0 ? "true" : "false"}">
          <span class="cmd-item-icon">${getIconSVG(cmd.icon)}</span>
          <span>${escapeHTML(cmd.label)}</span>
          ${i === 0 ? '<span class="cmd-kbd">\u21b5</span>' : ""}
        </div>
      `).join("");

      results.querySelectorAll(".cmd-item").forEach((item, idx) => {
        item.addEventListener("click", () => {
          closePalette();
          filtered[idx].action();
        });
      });
    }

    function updateActive(items) {
      items.forEach((item, i) => {
        const isCurrent = i === activeIndex;
        item.classList.toggle("active", isCurrent);
        item.setAttribute("aria-selected", isCurrent ? "true" : "false");
        if (isCurrent) {
          item.scrollIntoView({ block: "nearest" });
          results.querySelectorAll(".cmd-kbd").forEach((k) => k.remove());
          const kbd = document.createElement("span");
          kbd.className = "cmd-kbd";
          kbd.textContent = "\u21b5";
          item.appendChild(kbd);
        }
      });
    }

    function openPalette() {
      palette.classList.add("visible");
      palette.setAttribute("aria-hidden", "false");
      input.value = "";
      render("");
      requestAnimationFrame(() => input.focus());
    }

    function closePalette() {
      palette.classList.remove("visible");
      palette.setAttribute("aria-hidden", "true");
      input.value = "";
      activeIndex = -1;
    }

    window.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (palette.classList.contains("visible")) closePalette();
        else openPalette();
        return;
      }

      if (!palette.classList.contains("visible")) return;

      if (e.key === "Escape") {
        closePalette();
        return;
      }

      const items = [...results.querySelectorAll(".cmd-item")];
      if (!items.length) return;

      if (e.key === "ArrowDown") {
        e.preventDefault();
        activeIndex = (activeIndex + 1) % items.length;
        updateActive(items);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        activeIndex = (activeIndex - 1 + items.length) % items.length;
        updateActive(items);
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (activeIndex >= 0 && items[activeIndex]) {
          items[activeIndex].click();
        }
      }
    });

    input?.addEventListener("input", () => render(input.value.trim()));

    palette.addEventListener("click", (e) => {
      if (e.target === palette) closePalette();
    });

    badge?.addEventListener("click", openPalette);
  }

  /* ==========================================================================
     10. Security FAQ Accordion
     ========================================================================== */
  function initializeFAQAccordion() {
    document.querySelectorAll(".faq-trigger").forEach((trigger) => {
      trigger.addEventListener("click", () => {
        const item = trigger.closest(".faq-item");
        if (!item) return;

        const isOpen = item.classList.contains("is-open");

        item.parentElement.querySelectorAll(".faq-item").forEach((sibling) => {
          sibling.classList.remove("is-open");
          sibling.querySelector(".faq-trigger")?.setAttribute("aria-expanded", "false");
        });

        if (!isOpen) {
          item.classList.add("is-open");
          trigger.setAttribute("aria-expanded", "true");
        }
      });
    });
  }

  /* ==========================================================================
     11. PWA Service Worker Registration (Network-First)
     ========================================================================== */
  function registerServiceWorker() {
    if ("serviceWorker" in navigator) {
      window.addEventListener("load", () => {
        navigator.serviceWorker.register("/service-worker.js").catch(() => {});
      });
    }
  }

  // Self-initializing sequence
  initializeEntranceAnimations();
  initialize3DCardTilt();
  initializeNavigation();
  initializeToolFilters();
  initializeTools();
  initializeDeletePages();
  initializeEditor();
  initializeGlobalDragDrop();
  initializeCommandPalette();
  initializeFAQAccordion();
  registerServiceWorker();
})();
