/* ==========================================================================
   DocConvert.ai — Operational Document Infrastructure & 3D Studio
   Interactive 3D Engine, Stagger Fallback, and Converter Controls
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
    "pdf-ocr": "ocr_result",
    "image-ocr": "ocr_text.txt",
  };

  const MULTI_FILE_TOOLS = new Set(["image-to-pdf", "image-to-ppt", "merge-pdf"]);
  const MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB Limit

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
    if (lower.includes("valid")) return "That file type is not supported for this tool.";
    if (lower.includes("session expired")) return "This editing session expired. Please upload the PDF again.";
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

  // Asynchronous Upload with Percentage Progress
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
          resolve(xhr.response);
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
    dropZone.addEventListener("click", openPicker);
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
      onFiles(selected, "input");
    });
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

    // Fallback: After two rAFs, if no animations are active, reveal all elements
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
     2. 3D Card Tilt & Interactive Spotlight Sheen
     ========================================================================== */
  function initialize3DCardTilt() {
    // On touch mobile devices, bypass mouse-tilt to ensure buttery-smooth native scrolling
    if (window.matchMedia && !window.matchMedia("(hover: hover)").matches) {
      return;
    }

    const cards = document.querySelectorAll(".tool-card");
    const maxTilt = 8; // degrees

    cards.forEach((card) => {
      card.addEventListener("mousemove", (e) => {
        const rect = card.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;

        // Set CSS variables for radial specular spotlight
        card.style.setProperty("--mouse-x", `${x}px`);
        card.style.setProperty("--mouse-y", `${y}px`);

        // Calculate 3D tilt
        const centerX = rect.width / 2;
        const centerY = rect.height / 2;
        const rotX = -((y - centerY) / centerY) * maxTilt;
        const rotY = ((x - centerX) / centerX) * maxTilt;

        card.style.transform = `perspective(1000px) rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg) translateZ(8px) scale3d(1.015, 1.015, 1.015)`;
      });

      card.addEventListener("mouseleave", () => {
        card.style.transform = "perspective(1000px) rotateX(0deg) rotateY(0deg) translateZ(0px) scale3d(1, 1, 1)";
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

    // Tab switching between Converters and Editor panels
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

    // Plain anchor items in the mobile drawer must dismiss it and switch panel if needed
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
        const haystack = wideTool.textContent.toLowerCase();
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
     5. Converters Pipeline
     ========================================================================== */
  function initializeTools() {
    document.querySelectorAll(".tool-card").forEach((card) => {
      const tool = card.dataset.tool;
      const dropZone = card.querySelector(".drop-zone");
      const input = dropZone.querySelector("input");
      const fileList = card.querySelector(".file-list");
      const convertBtn = card.querySelector(".convert-btn");
      const status = card.querySelector(".status");
      let files = [];
      let lastResult = null;

      const requiredCount = () => (tool === "merge-pdf" ? 2 : 1);

      const resetTool = () => {
        files = [];
        lastResult = null;
        input.value = "";
        setStatus(status, "", "");
        updateUI();
      };

      const renderSuccess = (blob, filename) => {
        lastResult = { blob, filename };
        setStatusHTML(status, "success", `
          <div style="font-weight: 500; margin-bottom: 6px;">Done! Your download has started.</div>
          <div style="display: flex; gap: 8px;">
            <button type="button" class="btn-sm download-again">Download Again</button>
            <button type="button" class="btn-sm convert-another">Convert Another</button>
          </div>
        `);
        status.querySelector(".download-again")?.addEventListener("click", () => {
          if (lastResult) triggerDownload(lastResult.blob, lastResult.filename);
        });
        status.querySelector(".convert-another")?.addEventListener("click", resetTool);
      };

      const updateUI = () => {
        dropZone.classList.toggle("has-files", files.length > 0);
        fileList.innerHTML = files.map((file, index) => `
          <li class="file-item">
            <span class="file-name" title="${escapeHTML(file.name)}">
              ${escapeHTML(file.name)}
              <small style="display:block; color: var(--muted);">${formatBytes(file.size)}</small>
            </span>
            <button type="button" data-i="${index}" class="file-remove" aria-label="Remove ${escapeHTML(file.name)}">&#x2715;</button>
          </li>
        `).join("");

        fileList.querySelectorAll(".file-remove").forEach((button) => {
          button.addEventListener("click", (event) => {
            event.stopPropagation();
            files.splice(Number(button.dataset.i), 1);
            if (!files.length) input.value = "";
            updateUI();
          });
        });

        convertBtn.disabled = files.length < requiredCount();
      };

      bindDropZone(
        dropZone,
        input,
        (incomingFiles, source) => {
          files = dropZone.dataset.multiple === "true" && source === "drop"
            ? [...files, ...incomingFiles]
            : incomingFiles.slice(0, 1);
          if (dropZone.dataset.multiple === "true" && source === "input") files = incomingFiles;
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

        setStatus(status, "loading", "Uploading files to memory...", 0);
        convertBtn.disabled = true;

        const formData = new FormData();
        const multi = MULTI_FILE_TOOLS.has(tool);
        files.forEach((file) => formData.append(multi ? "files" : "file", file));

        if (tool === "pdf-ocr") {
          const mode = card.querySelector('input[name="pdf-ocr-mode"]:checked')?.value || "pdf";
          formData.append("mode", mode);
        }

        try {
          const blob = await requestBlobWithProgress(API[tool], formData, (progress) => {
            setStatus(status, "loading", progress < 100 ? `Streaming upload (${progress}%)...` : "Processing on operational engine...", progress);
          });

          let name = DOWNLOAD_NAMES[tool];
          if (tool === "pdf-ocr") name = formData.get("mode") === "text" ? "ocr_text.txt" : "searchable.pdf";
          triggerDownload(blob, name);
          renderSuccess(blob, name);
        } catch (err) {
          setStatus(status, "error", friendlyError(err.message, "Engine processing failed. Please check your document."));
        } finally {
          convertBtn.disabled = files.length < requiredCount();
        }
      });
    });
  }

  /* ==========================================================================
     6. Delete PDF Pages Tool
     ========================================================================== */
  function initializeDeletePages() {
    let deleteSession = null;
    let deletePageCount = 0;
    let deleteSelected = new Set();

    const deleteDrop = document.getElementById("delete-drop");
    const deleteInput = document.getElementById("delete-input");
    const deleteUpload = document.getElementById("delete-upload");
    const deleteWorkspace = document.getElementById("delete-workspace");
    const deleteGrid = document.getElementById("delete-thumb-grid");
    const deleteUploadStatus = document.getElementById("delete-upload-status");
    const deleteStatus = document.getElementById("delete-status");
    const deleteRunBtn = document.getElementById("delete-run-btn");
    const deleteCountLabel = document.getElementById("delete-count-label");

    function updateDeleteUI() {
      deleteCountLabel.textContent = `${deleteSelected.size} page${deleteSelected.size !== 1 ? "s" : ""} marked for deletion`;
      deleteRunBtn.disabled = deleteSelected.size === 0;
      deleteGrid.querySelectorAll(".page-thumb").forEach((el) => {
        const page = Number(el.dataset.page);
        el.classList.toggle("selected", deleteSelected.has(page));
      });
    }

    async function loadDeletePages(file) {
      setStatus(deleteUploadStatus, "loading", "Analyzing and rendering page thumbnails...");
      setStatus(deleteStatus, "", "");

      const fd = new FormData();
      fd.append("file", file);

      try {
        const res = await fetch("/api/tools/delete-pages/load", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);

        deleteSession = data.session_id;
        deletePageCount = data.page_count;
        deleteSelected = new Set();
        deleteUpload.style.display = "none";
        deleteWorkspace.style.display = "block";
        setStatus(deleteUploadStatus, "", "");

        deleteGrid.innerHTML = "";
        for (let page = 1; page <= deletePageCount; page += 1) {
          const div = document.createElement("div");
          div.className = "page-thumb";
          div.dataset.page = page;
          div.tabIndex = 0;
          div.role = "button";
          div.setAttribute("aria-label", `Mark page ${page} for deletion`);
          div.innerHTML = `
            <img src="/api/preview/${deleteSession}/${page}?t=${Date.now()}" alt="Page ${page}" loading="lazy">
            <span class="thumb-label">Page ${page}</span>`;
          const toggle = () => {
            if (deleteSelected.has(page)) deleteSelected.delete(page);
            else deleteSelected.add(page);
            updateDeleteUI();
          };
          div.addEventListener("click", toggle);
          div.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              toggle();
            }
          });
          deleteGrid.appendChild(div);
        }

        updateDeleteUI();
      } catch (err) {
        setStatus(deleteUploadStatus, "error", friendlyError(err.message, "Unable to load this PDF."));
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
      for (let page = 1; page <= deletePageCount; page += 1) deleteSelected.add(page);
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
        setStatusHTML(deleteStatus, "success", `
          <div style="font-weight:500; margin-bottom: 6px;">Pages removed. Your download has started.</div>
          <button type="button" class="btn-sm" id="delete-another">Upload Another PDF</button>
        `);
        document.getElementById("delete-another")?.addEventListener("click", () => {
          document.getElementById("delete-reset-btn").click();
        });
      } catch (err) {
        setStatus(deleteStatus, "error", friendlyError(err.message, "Could not delete pages from this PDF."));
      } finally {
        deleteRunBtn.disabled = deleteSelected.size === 0;
      }
    });

    document.getElementById("delete-reset-btn")?.addEventListener("click", () => {
      deleteSession = null;
      deleteSelected.clear();
      deleteUpload.style.display = "block";
      deleteWorkspace.style.display = "none";
      deleteInput.value = "";
      setStatus(deleteUploadStatus, "", "");
      setStatus(deleteStatus, "", "");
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
    let selectedSpan = null;
    let editorHasSessionChanges = false;

    const editorDrop = document.getElementById("editor-drop");
    const editorInput = document.getElementById("editor-file-input");
    const editorUploadArea = document.getElementById("editor-upload-area");
    const editorWorkspace = document.getElementById("editor-workspace");
    const pagePreview = document.getElementById("page-preview");
    const textLayer = document.getElementById("text-layer");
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

    async function loadEditor(file) {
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
        selectedSpan = null;
        editorHasSessionChanges = false;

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
        renderEditList();
        await showEditorPage(1);
      } catch (err) {
        setStatus(editorUploadStatus, "error", friendlyError(err.message, "Unable to open this PDF in the live editor."));
      }
    }

    function renderTextSpans() {
      textLayer.innerHTML = "";
      const pageData = editorPages.find((page) => page.page === currentPage);

      if (!pageData || !pageData.spans.length) {
        textLayer.innerHTML = '<p style="color: var(--muted); font-size: 13px; padding: 12px;">No selectable text detected on this page. For scanned pages, use Neural OCR.</p>';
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
    }

    function selectSpan(span, idx, el) {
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
      originalText.value = "";
      editText.value = "";
      applyEditBtn.disabled = true;

      pagePreview.onload = () => renderTextSpans();
      pagePreview.src = `/api/preview/${editorSession}/${num}?t=${Date.now()}`;
      pageIndicator.textContent = `Page ${num} of ${editorPages.length}`;
      document.getElementById("prev-page").disabled = num <= 1;
      document.getElementById("next-page").disabled = num >= editorPages.length;
    }

    function renderEditList() {
      editList.innerHTML = pendingEdits.map((edit, index) => `
        <li class="edit-item">
          <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:240px;" title="${escapeHTML(edit.old_text)} &rarr; ${escapeHTML(edit.new_text)}">
            P${edit.page}: <strong>${escapeHTML(edit.old_text)}</strong> &rarr; "${escapeHTML(edit.new_text)}"
          </span>
          <button type="button" class="btn-sm" data-i="${index}" style="padding:2px 8px; font-size:11px;">Remove</button>
        </li>`).join("");

      editList.querySelectorAll("button").forEach((button) => {
        button.addEventListener("click", () => {
          pendingEdits.splice(Number(button.dataset.i), 1);
          renderEditList();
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

    replaceAllBtn?.addEventListener("click", async () => {
      if (!editorSession) {
        setStatus(replaceAllStatus, "error", "Please load a PDF before executing global replace.");
        return;
      }

      const findText = replaceFindText.value.trim();
      if (!findText) {
        setStatus(replaceAllStatus, "error", "Enter the target string to find.");
        replaceFindText.focus();
        return;
      }

      setStatus(replaceAllStatus, "loading", "Scanning and replacing across all document pages...");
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
            scope: "all_pages",
          }),
        });

        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Global replace failed");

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
            : "Target text was not found in the document.",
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
      if (!pendingEdits.length && !editorHasSessionChanges) {
        setStatus(editorStatus, "error", "No edits queued. Select text or use Find & Replace first.");
        return;
      }

      setStatus(editorStatus, "loading", "Synthesizing modified PDF document...");

      try {
        const edits = pendingEdits.map((edit) => ({
          page: edit.page,
          bbox: edit.bbox,
          new_text: edit.new_text,
          size: edit.size,
        }));

        const res = await fetch("/api/editor/save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ session_id: editorSession, edits }),
        });

        if (!res.ok) {
          const err = await res.json().catch(() => ({ error: "Save failed" }));
          throw new Error(err.error);
        }

        await downloadBlob(res, "edited.pdf");
        setStatus(editorStatus, "success", "PDF generated and downloaded successfully.");
      } catch (err) {
        setStatus(editorStatus, "error", friendlyError(err.message, "Failed to compile edited PDF."));
      }
    });

    document.getElementById("new-pdf-btn")?.addEventListener("click", () => {
      editorSession = null;
      editorPages = [];
      pendingEdits = [];
      selectedSpan = null;
      editorHasSessionChanges = false;
      editorUploadArea.style.display = "block";
      editorWorkspace.style.display = "none";
      editorInput.value = "";
      setStatus(editorStatus, "", "");
      setStatus(editorUploadStatus, "", "");
      setStatus(replaceAllStatus, "", "");
    });

    window.addEventListener("resize", () => {
      if (editorSession && pagePreview.complete) renderTextSpans();
    });
  }

  /* ==========================================================================
     8. Global Drag & Drop Anywhere Overlay
     ========================================================================== */
  function initializeGlobalDragDrop() {
    const overlay = document.getElementById('global-drop-overlay');
    if (!overlay) return;

    let dragCounter = 0;

    const EXTENSION_MAP = {
      pdf: 'pdf-to-docx',
      doc: 'word-to-pdf',
      docx: 'word-to-pdf',
      ppt: 'ppt-to-pdf',
      pptx: 'ppt-to-pdf',
      png: 'image-to-pdf',
      jpg: 'image-to-pdf',
      jpeg: 'image-to-pdf',
      webp: 'image-to-pdf',
      bmp: 'image-to-pdf',
    };

    const showOverlay = () => {
      overlay.classList.add('visible');
    };

    const hideOverlay = () => {
      overlay.classList.remove('visible');
    };

    document.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragCounter++;
      if (dragCounter === 1) showOverlay();
    });

    document.addEventListener('dragover', (e) => {
      e.preventDefault();
    });

    document.addEventListener('dragleave', (e) => {
      e.preventDefault();
      dragCounter--;
      if (dragCounter <= 0) {
        dragCounter = 0;
        hideOverlay();
      }
    });

    document.addEventListener('drop', (e) => {
      e.preventDefault();
      dragCounter = 0;
      hideOverlay();

      const files = [...e.dataTransfer.files];
      if (!files.length) return;

      const file = files[0];
      const ext = file.name.split('.').pop().toLowerCase();
      const toolId = EXTENSION_MAP[ext];

      if (!toolId) return;

      // Ensure we're on the converter panel
      const convertPanel = document.getElementById('panel-convert');
      if (convertPanel && !convertPanel.classList.contains('active')) {
        document.querySelectorAll('.nav-pill[data-panel]').forEach((pill) => {
          pill.classList.toggle('active', pill.dataset.panel === 'convert');
        });
        document.querySelectorAll('.panel').forEach((panel) => {
          panel.classList.toggle('active', panel.id === 'panel-convert');
        });
      }

      const card = document.querySelector(`.tool-card[data-tool="${toolId}"]`);
      if (!card) return;

      // Scroll to card with highlight flash
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      card.style.boxShadow = '0 0 0 2px #38bdf8, 0 0 32px rgba(56, 189, 248, 0.3)';
      setTimeout(() => { card.style.boxShadow = ''; }, 2000);

      // Inject file into the tool's file input
      const input = card.querySelector('input[type="file"]');
      if (input) {
        const dt = new DataTransfer();
        dt.items.add(file);
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });

    // Prevent overlay's own drag events from bubbling awkwardly
    overlay.addEventListener('dragover', (e) => e.preventDefault());
    overlay.addEventListener('drop', (e) => e.preventDefault());
  }

  /* ==========================================================================
     9. Command Palette (⌘K / Ctrl+K)
     ========================================================================== */
  function initializeCommandPalette() {
    const palette = document.getElementById('command-palette');
    const badge = document.getElementById('cmd-k-badge');
    if (!palette) return;

    const input = palette.querySelector('.cmd-input');
    const results = palette.querySelector('.cmd-results');
    let activeIndex = -1;

    const COMMANDS = [
      { label: 'PDF to Word (DOCX)', action: () => scrollToTool('pdf-to-docx'), icon: 'doc' },
      { label: 'Word to PDF', action: () => scrollToTool('word-to-pdf'), icon: 'doc' },
      { label: 'Compress PDF (Optimize)', action: () => scrollToTool('compress-pdf'), icon: 'compress' },
      { label: 'Merge Multiple PDFs', action: () => scrollToTool('merge-pdf'), icon: 'merge' },
      { label: 'Split PDF Pages', action: () => scrollToTool('split-pdf'), icon: 'split' },
      { label: 'Neural PDF OCR (Searchable PDF / Text)', action: () => scrollToTool('pdf-ocr'), icon: 'ocr' },
      { label: 'Launch Live PDF Text Editor', action: () => switchToPanel('editor'), icon: 'edit' },
      { label: 'Organize & Delete PDF Pages', action: () => scrollToSection('delete-pages-tool'), icon: 'trash' },
      { label: 'View Security Architecture', action: () => scrollToSection('security-faq'), icon: 'shield' },
      { label: 'Image to PDF', action: () => scrollToTool('image-to-pdf'), icon: 'img' },
      { label: 'PowerPoint to PDF', action: () => scrollToTool('ppt-to-pdf'), icon: 'doc' },
      { label: 'PDF to PowerPoint', action: () => scrollToTool('pdf-to-ppt'), icon: 'doc' },
      { label: 'PDF to Images (PNG)', action: () => scrollToTool('pdf-to-images'), icon: 'img' },
      { label: 'Image to PowerPoint', action: () => scrollToTool('image-to-ppt'), icon: 'img' },
      { label: 'Image OCR (Extract Text)', action: () => scrollToTool('image-ocr'), icon: 'ocr' },
    ];

    function scrollToTool(toolId) {
      const convertPanel = document.getElementById('panel-convert');
      if (convertPanel && !convertPanel.classList.contains('active')) {
        document.querySelectorAll('.nav-pill[data-panel]').forEach((p) => p.classList.toggle('active', p.dataset.panel === 'convert'));
        document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === 'panel-convert'));
      }
      const card = document.querySelector(`.tool-card[data-tool="${toolId}"]`);
      if (card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        card.style.boxShadow = '0 0 0 2px #38bdf8, 0 0 32px rgba(56, 189, 248, 0.3)';
        setTimeout(() => { card.style.boxShadow = ''; }, 2000);
      }
    }

    function switchToPanel(panel) {
      document.querySelectorAll('.nav-pill[data-panel]').forEach((p) => p.classList.toggle('active', p.dataset.panel === panel));
      document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${panel}`));
      const el = document.getElementById(`panel-${panel}`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    function scrollToSection(id) {
      const convertPanel = document.getElementById('panel-convert');
      if (convertPanel && !convertPanel.classList.contains('active')) {
        document.querySelectorAll('.nav-pill[data-panel]').forEach((p) => p.classList.toggle('active', p.dataset.panel === 'convert'));
        document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === 'panel-convert'));
      }
      const el = document.getElementById(id);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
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
      const filtered = COMMANDS.filter((cmd) => {
        const q = query.toLowerCase();
        return !q || cmd.label.toLowerCase().includes(q);
      });
      activeIndex = filtered.length ? 0 : -1;

      if (!filtered.length) {
        results.innerHTML = '<div class="cmd-empty">No commands match your query.</div>';
        return;
      }

      results.innerHTML = filtered.map((cmd, i) => `
        <div class="cmd-item${i === 0 ? ' active' : ''}" data-index="${i}">
          <span class="cmd-item-icon">${getIconSVG(cmd.icon)}</span>
          <span>${escapeHTML(cmd.label)}</span>
          ${i === 0 ? '<span class="cmd-kbd">\u21b5</span>' : ''}
        </div>
      `).join('');

      results.querySelectorAll('.cmd-item').forEach((item, idx) => {
        item.addEventListener('click', () => {
          closePalette();
          filtered[idx].action();
        });
      });
    }

    function updateActive(items) {
      items.forEach((item, i) => {
        item.classList.toggle('active', i === activeIndex);
        if (i === activeIndex) {
          item.scrollIntoView({ block: 'nearest' });
          results.querySelectorAll('.cmd-kbd').forEach((k) => k.remove());
          const kbd = document.createElement('span');
          kbd.className = 'cmd-kbd';
          kbd.textContent = '\u21b5';
          item.appendChild(kbd);
        }
      });
    }

    function openPalette() {
      palette.classList.add('visible');
      input.value = '';
      render('');
      requestAnimationFrame(() => input.focus());
    }

    function closePalette() {
      palette.classList.remove('visible');
      input.value = '';
      activeIndex = -1;
    }

    // Keyboard shortcut: Ctrl+K / Cmd+K
    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        if (palette.classList.contains('visible')) {
          closePalette();
        } else {
          openPalette();
        }
        return;
      }

      if (!palette.classList.contains('visible')) return;

      if (e.key === 'Escape') {
        closePalette();
        return;
      }

      const items = [...results.querySelectorAll('.cmd-item')];
      if (!items.length) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        activeIndex = (activeIndex + 1) % items.length;
        updateActive(items);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        activeIndex = (activeIndex - 1 + items.length) % items.length;
        updateActive(items);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (activeIndex >= 0 && items[activeIndex]) {
          items[activeIndex].click();
        }
      }
    });

    input?.addEventListener('input', () => render(input.value.trim()));

    // Click backdrop to close
    palette.addEventListener('click', (e) => {
      if (e.target === palette) closePalette();
    });

    // Badge click
    badge?.addEventListener('click', openPalette);
  }

  /* ==========================================================================
     10. Security FAQ Accordion
     ========================================================================== */
  function initializeFAQAccordion() {
    document.querySelectorAll('.faq-trigger').forEach((trigger) => {
      trigger.addEventListener('click', () => {
        const item = trigger.closest('.faq-item');
        if (!item) return;

        const isOpen = item.classList.contains('is-open');

        // Close all siblings
        item.parentElement.querySelectorAll('.faq-item').forEach((sibling) => {
          sibling.classList.remove('is-open');
          sibling.querySelector('.faq-trigger')?.setAttribute('aria-expanded', 'false');
        });

        // Toggle current
        if (!isOpen) {
          item.classList.add('is-open');
          trigger.setAttribute('aria-expanded', 'true');
        }
      });
    });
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
})();
