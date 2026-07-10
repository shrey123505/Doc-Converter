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
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  })[char]);
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / (1024 ** index);
  return `${value.toFixed(value >= 10 || index === 0 ? 0 : 1)} ${units[index]}`;
}

function friendlyError(message, fallback = "Something went wrong. Please try again.") {
  if (!message) return fallback;
  const normalized = String(message).trim();
  const lower = normalized.toLowerCase();

  if (lower.includes("invalid pdf")) return "Invalid PDF file. Please upload a valid PDF.";
  if (lower.includes("no file")) return "Please choose a file before continuing.";
  if (lower.includes("at least 2")) return "Please add at least two PDF files for this tool.";
  if (lower.includes("valid")) return "That file type is not supported for this tool.";
  if (lower.includes("session expired")) return "This editing session expired. Upload the PDF again.";
  return normalized;
}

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

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function downloadBlob(res, filename) {
  const blob = await res.blob();
  triggerDownload(blob, filename);
  return blob;
}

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
        const text = await xhr.response.text();
        try {
          reject(new Error(JSON.parse(text).error || "Conversion failed"));
        } catch {
          reject(new Error("Conversion failed"));
        }
      } else {
        reject(new Error("Conversion failed"));
      }
    });

    xhr.addEventListener("error", () => reject(new Error("Network error. Please try again.")));
    xhr.send(formData);
  });
}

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
  if (unsupported) return `${unsupported.name} is not supported for this tool.`;
  const tooLarge = files.find((file) => file.size > MAX_UPLOAD_BYTES);
  if (tooLarge) return `${tooLarge.name} is larger than ${formatBytes(MAX_UPLOAD_BYTES)}.`;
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

function initializeTheme() {
  const saved = localStorage.getItem("docconvert-theme");
  const preferred = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  const theme = saved || preferred;
  const toggle = document.getElementById("theme-toggle");
  const label = document.getElementById("theme-label");

  const apply = (value) => {
    document.documentElement.dataset.theme = value;
    localStorage.setItem("docconvert-theme", value);
    toggle?.setAttribute("aria-label", value === "dark" ? "Switch to light theme" : "Switch to dark theme");
    if (label) label.textContent = value === "dark" ? "Dark" : "Light";
  };

  apply(theme);
  toggle?.addEventListener("click", () => {
    apply(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
  });
}

function initializeNavigation() {
  const menuToggle = document.getElementById("menu-toggle");
  const siteNav = document.getElementById("site-nav");
  menuToggle?.addEventListener("click", () => {
    const isOpen = siteNav.classList.toggle("open");
    menuToggle.setAttribute("aria-expanded", String(isOpen));
  });

  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.panel;
      if (!target) return;
      document.querySelectorAll(".nav-btn").forEach((item) => {
        item.classList.toggle("active", item.dataset.panel === target);
        item.setAttribute("aria-selected", item.dataset.panel === target ? "true" : "false");
      });
      document.querySelectorAll(".panel").forEach((panel) => panel.classList.remove("active"));
      document.getElementById(`panel-${target}`)?.classList.add("active");
      siteNav?.classList.remove("open");
      menuToggle?.setAttribute("aria-expanded", "false");
      if (target === "editor") {
        document.getElementById("panel-editor")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
  });
}

function initializeToolFilters() {
  const search = document.getElementById("tool-search");
  const buttons = document.querySelectorAll(".category-btn");
  const cards = document.querySelectorAll(".tool-card");
  const wideTool = document.getElementById("delete-pages-tool");
  const empty = document.getElementById("empty-tools");
  let activeFilter = "all";

  const matchesFilter = (el) => {
    if (activeFilter === "all") return true;
    return (el.dataset.category || "").split(" ").includes(activeFilter);
  };

  const apply = () => {
    const query = (search?.value || "").trim().toLowerCase();
    let visible = 0;

    cards.forEach((card) => {
      const haystack = `${card.textContent} ${card.dataset.keywords || ""}`.toLowerCase();
      const show = matchesFilter(card) && (!query || haystack.includes(query));
      card.hidden = !show;
      if (show) visible += 1;
    });

    if (wideTool) {
      const haystack = wideTool.textContent.toLowerCase();
      const show = matchesFilter(wideTool) && (!query || haystack.includes(query));
      wideTool.hidden = !show;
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
  apply();
}

initializeTheme();
initializeNavigation();
initializeToolFilters();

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
      <div>Done. Your download has started.</div>
      <div class="status-actions">
        <button type="button" class="btn-sm download-again">Download result</button>
        <button type="button" class="btn-sm convert-another">Convert another file</button>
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
      <li>
        <span title="${escapeHTML(file.name)}">
          ${escapeHTML(file.name)}
          <span class="file-detail">${escapeHTML(file.type || "Unknown type")} · ${formatBytes(file.size)}</span>
        </span>
        <button type="button" data-i="${index}" class="remove-file" aria-label="Remove ${escapeHTML(file.name)}">x</button>
      </li>
    `).join("");

    fileList.querySelectorAll(".remove-file").forEach((button) => {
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
        ? "Please add at least two PDF files before merging."
        : "Please choose a file before converting.");
      return;
    }

    const validation = validateFiles(files, input);
    if (validation) {
      setStatus(status, "error", validation);
      return;
    }

    setStatus(status, "loading", "Uploading files...", 0);
    convertBtn.disabled = true;

    const formData = new FormData();
    const multi = MULTI_FILE_TOOLS.has(tool);
    files.forEach((file) => formData.append(multi ? "files" : "file", file));

    if (tool === "pdf-ocr") {
      const mode = card.querySelector('input[name="pdf-ocr-mode"]:checked')?.value || "text";
      formData.append("mode", mode);
    }

    try {
      const blob = await requestBlobWithProgress(API[tool], formData, (progress) => {
        setStatus(status, "loading", progress < 100 ? "Uploading files..." : "Converting on server...", progress);
      });

      let name = DOWNLOAD_NAMES[tool];
      if (tool === "pdf-ocr") name = formData.get("mode") === "pdf" ? "searchable.pdf" : "ocr_text.txt";
      triggerDownload(blob, name);
      renderSuccess(blob, name);
    } catch (err) {
      setStatus(status, "error", friendlyError(err.message, "Conversion failed. Please check your file and try again."));
    } finally {
      convertBtn.disabled = files.length < requiredCount();
    }
  });
});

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
  deleteCountLabel.textContent = `${deleteSelected.size} page${deleteSelected.size !== 1 ? "s" : ""} selected`;
  deleteRunBtn.disabled = deleteSelected.size === 0;
  deleteGrid.querySelectorAll(".page-thumb").forEach((el) => {
    const page = Number(el.dataset.page);
    el.classList.toggle("selected", deleteSelected.has(page));
  });
}

async function loadDeletePages(file) {
  setStatus(deleteUploadStatus, "loading", "Loading preview pages...");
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
      div.setAttribute("aria-label", `Toggle page ${page}`);
      div.innerHTML = `
        <div class="page-thumb-check">x</div>
        <img src="/api/preview/${deleteSession}/${page}?t=${Date.now()}" alt="Page ${page}" loading="lazy">
        <div class="page-thumb-label">Page ${page}</div>`;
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

document.getElementById("delete-select-all").addEventListener("click", () => {
  for (let page = 1; page <= deletePageCount; page += 1) deleteSelected.add(page);
  updateDeleteUI();
});

document.getElementById("delete-clear-all").addEventListener("click", () => {
  deleteSelected.clear();
  updateDeleteUI();
});

deleteRunBtn.addEventListener("click", async () => {
  if (!deleteSelected.size) {
    setStatus(deleteStatus, "error", "Select at least one page to delete.");
    return;
  }

  setStatus(deleteStatus, "loading", "Deleting selected pages...");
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

    await downloadBlob(res, "edited.pdf");
    setStatusHTML(deleteStatus, "success", `
      <div>Pages deleted. Your download has started.</div>
      <div class="status-actions">
        <button type="button" class="btn-sm" id="delete-another">Upload another PDF</button>
      </div>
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

document.getElementById("delete-reset-btn").addEventListener("click", () => {
  deleteSession = null;
  deleteSelected.clear();
  deleteUpload.style.display = "block";
  deleteWorkspace.style.display = "none";
  deleteInput.value = "";
  setStatus(deleteUploadStatus, "", "");
  setStatus(deleteStatus, "", "");
});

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
  setStatus(editorUploadStatus, "loading", "Preparing the PDF editor...");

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
    setStatus(editorUploadStatus, "error", friendlyError(err.message, "Unable to open this PDF in the editor."));
  }
}

function renderTextSpans() {
  textLayer.innerHTML = "";
  const pageData = editorPages.find((page) => page.page === currentPage);

  if (!pageData || !pageData.spans.length) {
    textLayer.innerHTML = '<p class="empty-text-layer">No selectable text on this page. Try OCR for scanned PDFs.</p>';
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
  textLayer.querySelectorAll(".text-span").forEach((item) => item.classList.remove("selected"));
  el.classList.add("selected");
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
    <li>
      <span title="${escapeHTML(edit.old_text)} -> ${escapeHTML(edit.new_text)}">
        P${edit.page}: "${escapeHTML(edit.old_text)}" -> "${escapeHTML(edit.new_text)}"
      </span>
      <button class="remove-btn" data-i="${index}" aria-label="Remove edit">x</button>
    </li>`).join("");

  editList.querySelectorAll(".remove-btn").forEach((button) => {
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

document.getElementById("prev-page").addEventListener("click", () => showEditorPage(currentPage - 1));
document.getElementById("next-page").addEventListener("click", () => showEditorPage(currentPage + 1));

replaceAllBtn.addEventListener("click", async () => {
  if (!editorSession) {
    setStatus(replaceAllStatus, "error", "Upload a PDF before using Find & Replace All.");
    return;
  }

  const findText = replaceFindText.value.trim();
  if (!findText) {
    setStatus(replaceAllStatus, "error", "Enter the text you want to find.");
    replaceFindText.focus();
    return;
  }

  if (!replaceAllPages.checked) {
    setStatus(replaceAllStatus, "error", "Keep Replace in all pages enabled for this tool.");
    return;
  }

  setStatus(replaceAllStatus, "loading", "Searching and replacing across the PDF...");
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
    if (!res.ok) throw new Error(data.error || "Replace all failed");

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
        : "No matching text was found in this PDF.",
    );
  } catch (err) {
    setStatus(replaceAllStatus, "error", friendlyError(err.message, "Could not replace text in this PDF."));
  } finally {
    replaceAllBtn.disabled = false;
  }
});

applyEditBtn.addEventListener("click", () => {
  if (!selectedSpan) return;

  const newText = editText.value;
  if (newText === selectedSpan.text) {
    setStatus(editorStatus, "error", "Change the selected text before applying an edit.");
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
  setStatus(editorStatus, "success", "Edit added. Download the PDF when you are ready.");
  selectedSpan = null;
  originalText.value = "";
  editText.value = "";
  applyEditBtn.disabled = true;
  textLayer.querySelectorAll(".text-span").forEach((span) => span.classList.remove("selected"));
});

document.getElementById("save-pdf-btn").addEventListener("click", async () => {
  if (!pendingEdits.length && !editorHasSessionChanges) {
    setStatus(editorStatus, "error", "No edits to save. Select text or use Find & Replace All first.");
    return;
  }

  setStatus(editorStatus, "loading", "Saving your edited PDF...");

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
    setStatus(editorStatus, "success", "Edited PDF saved. Your download has started.");
  } catch (err) {
    setStatus(editorStatus, "error", friendlyError(err.message, "Could not save this PDF."));
  }
});

document.getElementById("new-pdf-btn").addEventListener("click", () => {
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
