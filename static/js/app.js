/* ── API map ── */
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

/* ── Helpers ── */
function setStatus(el, type, msg) {
  el.className = `status ${type || ""}`;
  el.innerHTML =
    type === "loading" ? `<span class="spinner"></span> ${msg}` : msg;
}

async function downloadBlob(res, filename) {
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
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

function displayToPdfRect(x, y, w, h, pageW, pageH, imgW, imgH) {
  const sx = pageW / imgW;
  const sy = pageH / imgH;
  return { x: x * sx, y: y * sy, w: w * sx, h: h * sy };
}

/* ── Navigation ── */
document.querySelectorAll(".nav-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document
      .querySelectorAll(".nav-btn")
      .forEach((b) => b.classList.remove("active"));
    document
      .querySelectorAll(".panel")
      .forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    document
      .getElementById(`panel-${btn.dataset.panel}`)
      .classList.add("active");
  });
});

/* ── Converter cards ── */
document.querySelectorAll(".tool-card").forEach((card) => {
  const tool = card.dataset.tool;
  const dropZone = card.querySelector(".drop-zone");
  const input = dropZone.querySelector("input");
  const fileList = card.querySelector(".file-list");
  const convertBtn = card.querySelector(".convert-btn");
  const status = card.querySelector(".status");
  let files = [];

  const updateUI = () => {
    fileList.innerHTML = files
      .map(
        (f, i) =>
          `<li><span>${f.name}</span><button type="button" data-i="${i}" class="remove-file">✕</button></li>`,
      )
      .join("");
    fileList.querySelectorAll(".remove-file").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        files.splice(Number(btn.dataset.i), 1);
        updateUI();
      });
    });
    const min = tool === "merge-pdf" ? 2 : 1;
    convertBtn.disabled = files.length < min;
  };

  dropZone.addEventListener("click", () => input.click());
  dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropZone.classList.add("dragover");
  });
  dropZone.addEventListener("dragleave", () =>
    dropZone.classList.remove("dragover"),
  );
  dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZone.classList.remove("dragover");
    const dropped = [...e.dataTransfer.files];
    files =
      dropZone.dataset.multiple === "true"
        ? [...files, ...dropped]
        : dropped.slice(0, 1);
    updateUI();
  });
  input.addEventListener("change", () => {
    files =
      dropZone.dataset.multiple === "true"
        ? [...input.files]
        : [...input.files].slice(0, 1);
    updateUI();
  });

  convertBtn.addEventListener("click", async () => {
    setStatus(status, "loading", "Converting...");
    convertBtn.disabled = true;
    const formData = new FormData();
    const multi = ["image-to-pdf", "image-to-ppt", "merge-pdf"].includes(tool);
    files.forEach((f) => formData.append(multi ? "files" : "file", f));

    if (tool === "pdf-ocr") {
      const mode =
        card.querySelector('input[name="pdf-ocr-mode"]:checked')?.value ||
        "text";
      formData.append("mode", mode);
    }

    try {
      const res = await fetch(API[tool], { method: "POST", body: formData });
      if (!res.ok) {
        const err = await res
          .json()
          .catch(() => ({ error: "Conversion failed" }));
        throw new Error(err.error || "Conversion failed");
      }
      let name = DOWNLOAD_NAMES[tool];
      if (tool === "pdf-ocr") {
        name =
          formData.get("mode") === "pdf" ? "searchable.pdf" : "ocr_text.txt";
      }
      await downloadBlob(res, name);
      setStatus(status, "success", "Done! Download started.");
    } catch (err) {
      setStatus(status, "error", err.message);
    } finally {
      convertBtn.disabled = files.length < (tool === "merge-pdf" ? 2 : 1);
    }
  });
});

/* ══════════════════════════════════════════
   DELETE PDF PAGES
   ══════════════════════════════════════════ */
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
  deleteCountLabel.textContent = `${deleteSelected.size} page${deleteSelected.size !== 1 ? "s" : ""} selected to delete`;
  deleteRunBtn.disabled = deleteSelected.size === 0;
  deleteGrid.querySelectorAll(".page-thumb").forEach((el) => {
    const p = Number(el.dataset.page);
    el.classList.toggle("selected", deleteSelected.has(p));
  });
}

async function loadDeletePages(file) {
  setStatus(deleteUploadStatus, "loading", "Loading PDF...");
  const fd = new FormData();
  fd.append("file", file);
  try {
    const res = await fetch("/api/tools/delete-pages/load", {
      method: "POST",
      body: fd,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);

    deleteSession = data.session_id;
    deletePageCount = data.page_count;
    deleteSelected = new Set();
    deleteUpload.style.display = "none";
    deleteWorkspace.style.display = "block";
    deleteUploadStatus.textContent = "";

    deleteGrid.innerHTML = "";
    for (let i = 1; i <= deletePageCount; i++) {
      const div = document.createElement("div");
      div.className = "page-thumb";
      div.dataset.page = i;
      div.innerHTML = `
        <div class="page-thumb-check">✕</div>
        <img src="/api/preview/${deleteSession}/${i}?t=${Date.now()}" alt="Page ${i}" loading="lazy">
        <div class="page-thumb-label">Page ${i}</div>`;
      div.addEventListener("click", () => {
        deleteSelected.has(i)
          ? deleteSelected.delete(i)
          : deleteSelected.add(i);
        updateDeleteUI();
      });
      deleteGrid.appendChild(div);
    }
    updateDeleteUI();
  } catch (err) {
    setStatus(deleteUploadStatus, "error", err.message);
  }
}

deleteDrop.addEventListener("click", () => deleteInput.click());
deleteInput.addEventListener("change", () => {
  if (deleteInput.files[0]) loadDeletePages(deleteInput.files[0]);
});
deleteDrop.addEventListener("dragover", (e) => {
  e.preventDefault();
  deleteDrop.classList.add("dragover");
});
deleteDrop.addEventListener("dragleave", () =>
  deleteDrop.classList.remove("dragover"),
);
deleteDrop.addEventListener("drop", (e) => {
  e.preventDefault();
  deleteDrop.classList.remove("dragover");
  if (e.dataTransfer.files[0]?.name.endsWith(".pdf"))
    loadDeletePages(e.dataTransfer.files[0]);
});

document.getElementById("delete-select-all").addEventListener("click", () => {
  for (let i = 1; i <= deletePageCount; i++) deleteSelected.add(i);
  updateDeleteUI();
});
document.getElementById("delete-clear-all").addEventListener("click", () => {
  deleteSelected.clear();
  updateDeleteUI();
});

deleteRunBtn.addEventListener("click", async () => {
  setStatus(deleteStatus, "loading", "Deleting pages...");
  try {
    const res = await fetch("/api/tools/delete-pages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        session_id: deleteSession,
        delete_pages: [...deleteSelected],
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "Failed" }));
      throw new Error(err.error);
    }
    await downloadBlob(res, "edited.pdf");
    setStatus(deleteStatus, "success", "Download started!");
  } catch (err) {
    setStatus(deleteStatus, "error", err.message);
  }
});

document.getElementById("delete-reset-btn").addEventListener("click", () => {
  deleteSession = null;
  deleteSelected.clear();
  deleteUpload.style.display = "block";
  deleteWorkspace.style.display = "none";
  deleteInput.value = "";
  deleteStatus.textContent = "";
});

/* ══════════════════════════════════════════
   PDF EDITOR — click text to edit
   ══════════════════════════════════════════ */
let editorSession = null;
let editorPages = [];
let currentPage = 1;
let pendingEdits = [];
let selectedSpan = null;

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

async function loadEditor(file) {
  setStatus(editorUploadStatus, "loading", "Loading PDF...");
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

    editorUploadArea.style.display = "none";
    editorWorkspace.style.display = "grid";
    editorUploadStatus.textContent = "";
    originalText.value = "";
    editText.value = "";
    applyEditBtn.disabled = true;
    renderEditList();
    await showEditorPage(1);
  } catch (err) {
    setStatus(editorUploadStatus, "error", err.message);
  }
}

function renderTextSpans() {
  textLayer.innerHTML = "";
  const pageData = editorPages.find((p) => p.page === currentPage);
  if (!pageData || !pageData.spans.length) {
    textLayer.innerHTML =
      '<p style="padding:1rem;color:#8892a8;font-size:0.8rem;">No selectable text on this page. Try OCR for scanned PDFs.</p>';
    return;
  }

  const imgW = pagePreview.clientWidth;
  const imgH = pagePreview.clientHeight;
  if (!imgW || !imgH) return;

  pageData.spans.forEach((span, idx) => {
    const rect = pdfToDisplayRect(
      span.bbox,
      pageData.width,
      pageData.height,
      imgW,
      imgH,
    );
    const div = document.createElement("div");
    div.className = "text-span";
    div.style.cssText = `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;`;
    div.title = span.text;
    div.dataset.idx = idx;
    div.addEventListener("click", () => selectSpan(span, idx, div));
    textLayer.appendChild(div);
  });
}

function selectSpan(span, idx, el) {
  textLayer
    .querySelectorAll(".text-span")
    .forEach((s) => s.classList.remove("selected"));
  el.classList.add("selected");
  selectedSpan = { ...span, idx, page: currentPage };
  originalText.value = span.text;
  editText.value = span.text;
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
  editList.innerHTML = pendingEdits
    .map(
      (e, i) =>
        `<li><span>P${e.page}: "${e.old_text}" → "${e.new_text}"</span>
         <button class="remove-btn" data-i="${i}">✕</button></li>`,
    )
    .join("");
  editList.querySelectorAll(".remove-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      pendingEdits.splice(Number(btn.dataset.i), 1);
      renderEditList();
    });
  });
}

editorDrop.addEventListener("click", () => editorInput.click());
editorInput.addEventListener("change", () => {
  if (editorInput.files[0]) loadEditor(editorInput.files[0]);
});
editorDrop.addEventListener("dragover", (e) => {
  e.preventDefault();
  editorDrop.classList.add("dragover");
});
editorDrop.addEventListener("dragleave", () =>
  editorDrop.classList.remove("dragover"),
);
editorDrop.addEventListener("drop", (e) => {
  e.preventDefault();
  editorDrop.classList.remove("dragover");
  if (e.dataTransfer.files[0]?.name.endsWith(".pdf"))
    loadEditor(e.dataTransfer.files[0]);
});

document
  .getElementById("prev-page")
  .addEventListener("click", () => showEditorPage(currentPage - 1));
document
  .getElementById("next-page")
  .addEventListener("click", () => showEditorPage(currentPage + 1));

applyEditBtn.addEventListener("click", () => {
  if (!selectedSpan) return;
  const newText = editText.value;
  if (newText === selectedSpan.text) return;

  pendingEdits.push({
    page: selectedSpan.page,
    bbox: selectedSpan.bbox,
    old_text: selectedSpan.text,
    new_text: newText,
    size: selectedSpan.size,
  });

  const pageData = editorPages.find((p) => p.page === selectedSpan.page);
  const si = selectedSpan.idx;
  if (pageData) pageData.spans[si].text = newText;

  renderEditList();
  setStatus(editorStatus, "success", "Edit applied. Save when ready.");
  selectedSpan = null;
  originalText.value = "";
  editText.value = "";
  applyEditBtn.disabled = true;
  textLayer
    .querySelectorAll(".text-span")
    .forEach((s) => s.classList.remove("selected"));
});

document.getElementById("save-pdf-btn").addEventListener("click", async () => {
  if (!pendingEdits.length) {
    setStatus(
      editorStatus,
      "error",
      "No edits to save. Click text and apply changes first.",
    );
    return;
  }
  setStatus(editorStatus, "loading", "Saving...");
  try {
    const edits = pendingEdits.map((e) => ({
      page: e.page,
      bbox: e.bbox,
      new_text: e.new_text,
      size: e.size,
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
    setStatus(editorStatus, "success", "PDF saved!");
  } catch (err) {
    setStatus(editorStatus, "error", err.message);
  }
});

document.getElementById("new-pdf-btn").addEventListener("click", () => {
  editorSession = null;
  editorPages = [];
  pendingEdits = [];
  editorUploadArea.style.display = "block";
  editorWorkspace.style.display = "none";
  editorInput.value = "";
  editorStatus.textContent = "";
});

window.addEventListener("resize", () => {
  if (editorSession && pagePreview.complete) renderTextSpans();
});
